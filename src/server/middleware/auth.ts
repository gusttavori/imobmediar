import type { NextFunction, Request, Response } from 'express';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  users,
  organizations,
  organizationMembers,
  roles,
  rolePermissions,
  permissions,
  entityShares,
  opportunityParticipants,
} from '../../db/schema.ts';
import { adminAuth, hasFirebaseAdminCredentials } from '../firebase-admin.ts';
import { sendError } from '../errors.ts';

export interface AuthUser {
  id: string;
  uid: string;
  email: string;
  name: string;
  phone: string | null;
  avatarUrl: string | null;
  activeOrganizationId: string | null;
}

export interface OrgContext {
  userId: string;
  uid: string;
  organizationId: string;
  memberId: string;
  roleId: string;
  roleName: string;
  permissions: Set<string>;
}

export interface AuthenticatedRequest extends Request {
  authUser?: AuthUser;
  ctx?: OrgContext;
}

export interface DecodedAuthToken {
  uid: string;
  email?: string;
  name?: string;
  picture?: string;
}

export type TokenVerifier = (token: string) => Promise<DecodedAuthToken>;

export const defaultVerifyToken: TokenVerifier = async (token: string) => {
  const checkRevoked =
    process.env.FIREBASE_CHECK_REVOKED === 'true' ||
    (process.env.FIREBASE_CHECK_REVOKED !== 'false' && hasFirebaseAdminCredentials());
  const decoded = await adminAuth.verifyIdToken(token, checkRevoked);
  return {
    uid: decoded.uid,
    email: decoded.email,
    name: decoded.name,
    picture: decoded.picture,
  };
};

export function hasOrgWideScope(ctx: OrgContext): boolean {
  return ctx.permissions.has('settings.manage') || ctx.permissions.has('members.manage');
}

export const createRequireAuth =
  (customVerifier?: TokenVerifier) =>
  async (req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void> => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      sendError(req, res, 401, 'AUTH_SESSION_EXPIRED', 'Autenticação necessária.');
      return;
    }

    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      sendError(req, res, 401, 'AUTH_SESSION_EXPIRED', 'Token de sessão ausente.');
      return;
    }

    const verifier =
      customVerifier ??
      (req.app?.locals?.verifyIdToken as TokenVerifier | undefined) ??
      defaultVerifyToken;

    let decoded: DecodedAuthToken;
    try {
      decoded = await verifier(token);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      const msg =
        code === 'auth/id-token-revoked'
          ? 'Sessão revogada. Faça login novamente.'
          : 'Sessão expirada ou inválida.';
      console.error('Firebase token verification failed:', code ?? err);
      sendError(req, res, 401, 'AUTH_SESSION_EXPIRED', msg);
      return;
    }

    try {
      const normalizedEmail = (decoded.email ?? `${decoded.uid}@user.local`).toLowerCase().trim();
      const displayName = (decoded.name ?? normalizedEmail.split('@')[0] ?? 'Corretor').slice(0, 150);

      let [userRow] = await db.select().from(users).where(eq(users.uid, decoded.uid));

      if (userRow) {
        if (userRow.status !== 'active' || userRow.deletedAt) {
          sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Usuário bloqueado ou inativo.');
          return;
        }

        const updates: Partial<typeof users.$inferInsert> = {
          lastLoginAt: new Date(),
        };

        if (userRow.email !== normalizedEmail) {
          const [emailOwner] = await db.select({ id: users.id }).from(users).where(eq(users.email, normalizedEmail));
          if (emailOwner && emailOwner.id !== userRow.id) {
            sendError(
              req,
              res,
              409,
              'RESOURCE_CONFLICT',
              'O e-mail informado já está vinculado a outra conta.'
            );
            return;
          }
          updates.email = normalizedEmail;
        }

        const [updated] = await db
          .update(users)
          .set(updates)
          .where(eq(users.id, userRow.id))
          .returning();
        userRow = updated;
      } else {
        const [emailOwner] = await db
          .select({ id: users.id, uid: users.uid })
          .from(users)
          .where(eq(users.email, normalizedEmail));

        if (emailOwner) {
          sendError(
            req,
            res,
            409,
            'RESOURCE_CONFLICT',
            'Já existe um usuário cadastrado com este e-mail para outro identificador.'
          );
          return;
        }

        const [inserted] = await db
          .insert(users)
          .values({
            uid: decoded.uid,
            email: normalizedEmail,
            name: displayName,
            avatarUrl: decoded.picture ?? null,
            lastLoginAt: new Date(),
          })
          .onConflictDoNothing({ target: users.uid })
          .returning();

        if (inserted) {
          userRow = inserted;
        } else {
          const [raced] = await db.select().from(users).where(eq(users.uid, decoded.uid));
          if (!raced) {
            sendError(req, res, 409, 'RESOURCE_CONFLICT', 'Conflito ao registrar usuário.');
            return;
          }
          if (raced.status !== 'active' || raced.deletedAt) {
            sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Usuário bloqueado ou inativo.');
            return;
          }
          userRow = raced;
        }
      }

      req.authUser = {
        id: userRow.id,
        uid: userRow.uid,
        email: userRow.email,
        name: userRow.name,
        phone: userRow.phone,
        avatarUrl: userRow.avatarUrl,
        activeOrganizationId: userRow.activeOrganizationId,
      };

      next();
    } catch (err) {
      next(err);
    }
  };

export const requireAuth = createRequireAuth();

export const requireOrgContext = async (
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  if (!req.authUser) {
    sendError(req, res, 401, 'AUTH_SESSION_EXPIRED', 'Autenticação necessária.');
    return;
  }

  try {
    const memberships = await db
      .select({
        memberId: organizationMembers.id,
        organizationId: organizationMembers.organizationId,
        roleId: organizationMembers.roleId,
        memberStatus: organizationMembers.status,
        orgStatus: organizations.status,
        orgDeletedAt: organizations.deletedAt,
        roleName: roles.name,
      })
      .from(organizationMembers)
      .innerJoin(organizations, eq(organizationMembers.organizationId, organizations.id))
      .innerJoin(roles, eq(organizationMembers.roleId, roles.id))
      .where(
        and(
          eq(organizationMembers.userId, req.authUser.id),
          eq(organizationMembers.status, 'active')
        )
      );

    const activeMemberships = memberships.filter((m) => m.orgStatus === 'active' && !m.orgDeletedAt);

    if (activeMemberships.length === 0) {
      if (req.authUser.activeOrganizationId !== null) {
        await db
          .update(users)
          .set({ activeOrganizationId: null })
          .where(eq(users.id, req.authUser.id));
        req.authUser.activeOrganizationId = null;
      }
      sendError(
        req,
        res,
        403,
        'ORGANIZATION_ACCESS_DENIED',
        'Nenhuma organização ativa vinculada a este usuário.'
      );
      return;
    }

    const chosen =
      activeMemberships.find((m) => m.organizationId === req.authUser!.activeOrganizationId) ??
      activeMemberships[0];

    if (chosen.organizationId !== req.authUser.activeOrganizationId) {
      await db
        .update(users)
        .set({ activeOrganizationId: chosen.organizationId })
        .where(eq(users.id, req.authUser.id));
      req.authUser.activeOrganizationId = chosen.organizationId;
    }

    const permRows = await db
      .select({ code: permissions.code })
      .from(rolePermissions)
      .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
      .where(eq(rolePermissions.roleId, chosen.roleId));

    req.ctx = {
      userId: req.authUser.id,
      uid: req.authUser.uid,
      organizationId: chosen.organizationId,
      memberId: chosen.memberId,
      roleId: chosen.roleId,
      roleName: chosen.roleName,
      permissions: new Set(permRows.map((p) => p.code)),
    };

    next();
  } catch (err) {
    next(err);
  }
};

export const requirePermission =
  (permissionCode: string) =>
  (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.ctx) {
      sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Contexto de organização ausente.');
      return;
    }
    if (!req.ctx.permissions.has(permissionCode)) {
      sendError(
        req,
        res,
        403,
        'AUTH_FORBIDDEN',
        `Permissão necessária: ${permissionCode}.`
      );
      return;
    }
    next();
  };

function hasRequiredFunctionalPermission(
  ctx: OrgContext,
  entityType: 'contact' | 'lead' | 'property' | 'opportunity',
  requiredLevel: 'view' | 'edit' | 'manage',
  explicitPermission?: string | string[]
): boolean {
  if (explicitPermission) {
    const list = Array.isArray(explicitPermission) ? explicitPermission : [explicitPermission];
    return list.some((p) => ctx.permissions.has(p));
  }

  const pluralMap = {
    contact: 'contacts',
    lead: 'leads',
    property: 'properties',
    opportunity: 'opportunities',
  } as const;
  const prefix = pluralMap[entityType];

  if (requiredLevel === 'view') {
    return ctx.permissions.has(`${prefix}.view`);
  }
  if (requiredLevel === 'edit') {
    if (entityType === 'opportunity') {
      return (
        ctx.permissions.has('opportunities.edit') ||
        ctx.permissions.has('opportunities.move_stage') ||
        ctx.permissions.has('opportunities.win') ||
        ctx.permissions.has('opportunities.lose')
      );
    }
    return ctx.permissions.has(`${prefix}.edit`);
  }
  // manage
  if (entityType === 'opportunity') {
    return ctx.permissions.has('opportunities.edit') || ctx.permissions.has('members.manage');
  }
  return (
    ctx.permissions.has(`${prefix}.delete`) ||
    ctx.permissions.has(`${prefix}.edit`) ||
    ctx.permissions.has('members.manage')
  );
}

export async function canAccessScopedRecord(
  ctx: OrgContext,
  entityType: 'contact' | 'lead' | 'property' | 'opportunity',
  record: {
    visibility?: string;
    responsibleMemberId?: string | null;
    createdBy?: string;
    id: string;
  },
  requiredLevel: 'view' | 'edit' | 'manage' = 'view',
  explicitPermission?: string | string[],
  executor: Pick<typeof db, 'select'> = db
): Promise<boolean> {
  if (!hasRequiredFunctionalPermission(ctx, entityType, requiredLevel, explicitPermission)) {
    return false;
  }

  if (hasOrgWideScope(ctx)) {
    return true;
  }

  if (record.responsibleMemberId === ctx.memberId || record.createdBy === ctx.memberId) {
    return true;
  }

  if (record.visibility === 'organization' && requiredLevel === 'view') {
    return true;
  }

  if (entityType === 'opportunity') {
    const [participant] = await executor
      .select({ participationType: opportunityParticipants.participationType })
      .from(opportunityParticipants)
      .where(
        and(
          eq(opportunityParticipants.organizationId, ctx.organizationId),
          eq(opportunityParticipants.opportunityId, record.id),
          eq(opportunityParticipants.memberId, ctx.memberId)
        )
      );
    if (participant) {
      if (requiredLevel === 'view') {
        return true;
      }
      if (requiredLevel === 'edit' && participant.participationType === 'responsible') {
        return true;
      }
    }
  }

  const colMap = {
    contact: entityShares.contactId,
    lead: entityShares.leadId,
    property: entityShares.propertyId,
    opportunity: entityShares.opportunityId,
  };

  const shares = await executor
    .select({ permissionLevel: entityShares.permissionLevel, expiresAt: entityShares.expiresAt })
    .from(entityShares)
    .where(
      and(
        eq(entityShares.organizationId, ctx.organizationId),
        eq(colMap[entityType], record.id),
        eq(entityShares.memberId, ctx.memberId)
      )
    );

  const now = new Date();
  const validShare = shares.find((s) => !s.expiresAt || s.expiresAt > now);
  if (!validShare) return false;

  const rank: Record<string, number> = { view: 1, edit: 2, manage: 3 };
  return (rank[validShare.permissionLevel] ?? 0) >= rank[requiredLevel];
}