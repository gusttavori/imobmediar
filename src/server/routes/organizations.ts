import { Router } from 'express';
import crypto from 'node:crypto';
import { and, eq, inArray, isNull, ne } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  organizations,
  organizationMembers,
  organizationInvitations,
  permissions,
  rolePermissions,
  roles,
  users,
} from '../../db/schema.ts';
import {
  requireAuth,
  requireOrgContext,
  requirePermission,
  type AuthenticatedRequest,
} from '../middleware/auth.ts';
import {
  organizationWriteSchema,
  organizationPatchSchema,
  invitationCreateSchema,
  memberUpdatePatchSchema,
  myProfilePatchSchema,
} from '../../contracts/index.ts';
import { provisionOrganization } from '../services/provision.ts';
import { recordAuditLog } from '../services/audit.ts';
import { executeIdempotent } from '../services/idempotency.ts';
import { getRouteLimiter } from '../middleware/rate-limit.ts';
import { sendError } from '../errors.ts';
import { DomainRuleError } from '../../lib/domain-rules.ts';
import { z } from 'zod';

const router = Router();

function isAdminCapability(permCodes: Set<string>, roleName?: string): boolean {
  if (permCodes.has('members.manage') && permCodes.has('settings.manage')) {
    return true;
  }
  return roleName === 'Administrador' && permCodes.has('members.manage');
}

router.get('/auth/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const authUser = req.authUser!;
    const memberships = await db
      .select({
        memberId: organizationMembers.id,
        organizationId: organizations.id,
        organizationName: organizations.name,
        organizationSlug: organizations.slug,
        roleId: roles.id,
        roleName: roles.name,
        status: organizationMembers.status,
      })
      .from(organizationMembers)
      .innerJoin(organizations, eq(organizationMembers.organizationId, organizations.id))
      .innerJoin(roles, eq(organizationMembers.roleId, roles.id))
      .where(
        and(
          eq(organizationMembers.userId, authUser.id),
          eq(organizationMembers.status, 'active'),
          eq(organizations.status, 'active'),
          isNull(organizations.deletedAt)
        )
      );

    const activeOrg =
      memberships.find((m) => m.organizationId === authUser.activeOrganizationId) ??
      memberships[0] ??
      null;

    res.json({
      data: {
        user: authUser,
        organizations: memberships,
        activeOrganization: activeOrg,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/members/me', requireAuth, async (req: AuthenticatedRequest, res) => {
  res.json({ data: req.authUser });
});

router.patch('/members/me', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const body = myProfilePatchSchema.parse(req.body);
    const [updated] = await db
      .update(users)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.phone !== undefined ? { phone: body.phone } : {}),
        ...(body.avatar_url !== undefined ? { avatarUrl: body.avatar_url } : {}),
      })
      .where(eq(users.id, req.authUser!.id))
      .returning();
    res.json({ data: updated });
  } catch (err) {
    next(err);
  }
});

router.get('/organizations', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const rows = await db
      .select({
        id: organizations.id,
        name: organizations.name,
        slug: organizations.slug,
        document: organizations.document,
        email: organizations.email,
        phone: organizations.phone,
        status: organizations.status,
        roleName: roles.name,
        memberId: organizationMembers.id,
      })
      .from(organizationMembers)
      .innerJoin(organizations, eq(organizationMembers.organizationId, organizations.id))
      .innerJoin(roles, eq(organizationMembers.roleId, roles.id))
      .where(
        and(
          eq(organizationMembers.userId, req.authUser!.id),
          eq(organizationMembers.status, 'active'),
          eq(organizations.status, 'active'),
          isNull(organizations.deletedAt)
        )
      );

    res.json({
      data: rows,
      pagination: { page: 1, limit: rows.length || 20, total: rows.length, total_pages: rows.length ? 1 : 0 },
    });
  } catch (err) {
    next(err);
  }
});

const createOrgBodySchema = organizationWriteSchema.extend({
  seed_sample_data: z.boolean().optional(),
});

router.post(
  '/organizations',
  requireAuth,
  (req, res, next) => getRouteLimiter(req, 'orgCreate', { windowMs: 15 * 60 * 1000, max: 10 })(req, res, next),
  async (req: AuthenticatedRequest, res, next) => {
  try {
    const body = createOrgBodySchema.parse(req.body);
    await executeIdempotent(
      req,
      res,
      201,
      async (tx) => {
        const result = await provisionOrganization(
          {
            userId: req.authUser!.id,
            name: body.name,
            slug: body.slug,
            document: body.document,
            email: body.email,
            phone: body.phone,
            seedSampleData: body.seed_sample_data ?? false,
          },
          tx
        );
        return result.organization;
      },
      { scope: 'user' }
    );
  } catch (err) {
    next(err);
  }
});

router.post('/organizations/:id/switch', requireAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const orgId = String(req.params.id);
    const [membership] = await db
      .select({ id: organizationMembers.id })
      .from(organizationMembers)
      .innerJoin(organizations, eq(organizationMembers.organizationId, organizations.id))
      .where(
        and(
          eq(organizationMembers.organizationId, orgId),
          eq(organizationMembers.userId, req.authUser!.id),
          eq(organizationMembers.status, 'active'),
          eq(organizations.status, 'active'),
          isNull(organizations.deletedAt)
        )
      );

    if (!membership) {
      sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Você não pertence a uma organização ativa correspondente.');
      return;
    }

    await db
      .update(users)
      .set({ activeOrganizationId: orgId })
      .where(eq(users.id, req.authUser!.id));

    res.json({ data: { activeOrganizationId: orgId } });
  } catch (err) {
    next(err);
  }
});

router.get('/organizations/:id', requireAuth, requireOrgContext, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.params.id !== req.ctx!.organizationId) {
      sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Acesso negado a esta organização.');
      return;
    }
    const [org] = await db
      .select()
      .from(organizations)
      .where(eq(organizations.id, req.ctx!.organizationId));
    res.json({ data: org });
  } catch (err) {
    next(err);
  }
});

router.patch(
  '/organizations/:id',
  requireAuth,
  requireOrgContext,
  requirePermission('settings.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.params.id !== req.ctx!.organizationId) {
        sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Acesso negado a esta organização.');
        return;
      }
      const body = organizationPatchSchema.parse(req.body);
      const updated = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(organizations)
          .set({
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(body.slug !== undefined ? { slug: body.slug } : {}),
            ...(body.document !== undefined ? { document: body.document } : {}),
            ...(body.email !== undefined ? { email: body.email } : {}),
            ...(body.phone !== undefined ? { phone: body.phone } : {}),
            updatedAt: new Date(),
          })
          .where(eq(organizations.id, req.ctx!.organizationId))
          .returning();

        await recordAuditLog(tx, {
          organizationId: req.ctx!.organizationId,
          memberId: req.ctx!.memberId,
          action: 'organization.updated',
          entityType: 'organization',
          entityId: req.ctx!.organizationId,
          newValues: body as Record<string, unknown>,
        });

        return row;
      });
      res.json({ data: updated });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/organizations/:id/roles', requireAuth, requireOrgContext, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.params.id !== req.ctx!.organizationId) {
      sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Acesso negado.');
      return;
    }
    const rows = await db
      .select()
      .from(roles)
      .where(eq(roles.organizationId, req.ctx!.organizationId));
    res.json({ data: rows });
  } catch (err) {
    next(err);
  }
});

router.get('/organizations/:id/members', requireAuth, requireOrgContext, async (req: AuthenticatedRequest, res, next) => {
  try {
    if (req.params.id !== req.ctx!.organizationId) {
      sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Acesso negado.');
      return;
    }
    const rows = await db
      .select({
        id: organizationMembers.id,
        userId: users.id,
        name: users.name,
        email: users.email,
        phone: users.phone,
        avatarUrl: users.avatarUrl,
        roleId: roles.id,
        roleName: roles.name,
        status: organizationMembers.status,
        joinedAt: organizationMembers.joinedAt,
      })
      .from(organizationMembers)
      .innerJoin(users, eq(organizationMembers.userId, users.id))
      .innerJoin(roles, eq(organizationMembers.roleId, roles.id))
      .where(eq(organizationMembers.organizationId, req.ctx!.organizationId));

    const invitations = await db
      .select({
        id: organizationInvitations.id,
        invitedEmail: organizationInvitations.invitedEmail,
        status: organizationInvitations.status,
        expiresAt: organizationInvitations.expiresAt,
        roleName: roles.name,
        createdAt: organizationInvitations.createdAt,
      })
      .from(organizationInvitations)
      .innerJoin(roles, eq(organizationInvitations.roleId, roles.id))
      .where(eq(organizationInvitations.organizationId, req.ctx!.organizationId));

    res.json({
      data: rows,
      invitations,
      pagination: { page: 1, limit: rows.length || 20, total: rows.length, total_pages: rows.length ? 1 : 0 },
    });
  } catch (err) {
    next(err);
  }
});

router.post(
  '/organizations/:id/invitations',
  requireAuth,
  requireOrgContext,
  requirePermission('members.manage'),
  (req, res, next) => getRouteLimiter(req, 'invitationCreate', { windowMs: 15 * 60 * 1000, max: 25 })(req, res, next),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.params.id !== req.ctx!.organizationId) {
        sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Acesso negado.');
        return;
      }
      const body = invitationCreateSchema.parse(req.body);
      const rawToken = crypto.randomBytes(24).toString('hex');
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');
      const days = body.expires_in_days ?? 7;
      const expiresAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);

      const inv = await db.transaction(async (tx) => {
        const [role] = await tx
          .select({ id: roles.id })
          .from(roles)
          .where(and(eq(roles.id, body.role_id), eq(roles.organizationId, req.ctx!.organizationId)));
        if (!role) {
          throw new DomainRuleError(422, 'VALIDATION_ERROR', 'O papel selecionado não pertence a esta organização.');
        }

        const [created] = await tx
          .insert(organizationInvitations)
          .values({
            organizationId: req.ctx!.organizationId,
            roleId: body.role_id,
            invitedEmail: body.email.toLowerCase().trim(),
            tokenHash,
            invitedBy: req.ctx!.memberId,
            status: 'pending',
            expiresAt,
          })
          .returning();

        await recordAuditLog(tx, {
          organizationId: req.ctx!.organizationId,
          memberId: req.ctx!.memberId,
          action: 'invitation.created',
          entityType: 'organization_invitation',
          entityId: created.id,
          newValues: { invitedEmail: created.invitedEmail, roleId: created.roleId },
        });

        return created;
      });

      res.status(201).json({
        data: {
          id: inv.id,
          invitedEmail: inv.invitedEmail,
          status: inv.status,
          expiresAt: inv.expiresAt,
          inviteToken: rawToken,
        },
      });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/organizations/:id/invitations/:invitationId/revoke',
  requireAuth,
  requireOrgContext,
  requirePermission('members.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.params.id !== req.ctx!.organizationId) {
        sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Acesso negado.');
        return;
      }
      const updated = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(organizationInvitations)
          .set({ status: 'revoked' })
          .where(
            and(
              eq(organizationInvitations.id, String(req.params.invitationId)),
              eq(organizationInvitations.organizationId, req.ctx!.organizationId),
              eq(organizationInvitations.status, 'pending')
            )
          )
          .returning();

        if (row) {
          await recordAuditLog(tx, {
            organizationId: req.ctx!.organizationId,
            memberId: req.ctx!.memberId,
            action: 'invitation.revoked',
            entityType: 'organization_invitation',
            entityId: row.id,
            newValues: { invitedEmail: row.invitedEmail },
          });
        }
        return row;
      });

      if (!updated) {
        sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Convite pendente não encontrado.');
        return;
      }
      res.json({ data: updated });
    } catch (err) {
      next(err);
    }
  }
);

router.post(
  '/invitations/accept',
  requireAuth,
  (req, res, next) => getRouteLimiter(req, 'invitationAccept', { windowMs: 15 * 60 * 1000, max: 15 })(req, res, next),
  async (req: AuthenticatedRequest, res, next) => {
  try {
    const { token } = z.object({ token: z.string().min(10) }).strict().parse(req.body);
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');

    const accepted = await db.transaction(async (tx) => {
      const [inv] = await tx
        .select()
        .from(organizationInvitations)
        .where(eq(organizationInvitations.tokenHash, tokenHash))
        .for('update');

      if (!inv || inv.status !== 'pending' || inv.expiresAt < new Date()) {
        return null;
      }

      if (inv.invitedEmail !== req.authUser!.email.toLowerCase()) {
        return 'EMAIL_MISMATCH' as const;
      }

      const [org] = await tx
        .select({ id: organizations.id, status: organizations.status, deletedAt: organizations.deletedAt })
        .from(organizations)
        .where(eq(organizations.id, inv.organizationId));

      if (!org || org.status !== 'active' || org.deletedAt) {
        return 'ORG_INACTIVE' as const;
      }

      const [role] = await tx
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.id, inv.roleId), eq(roles.organizationId, inv.organizationId)));
      if (!role) {
        throw new DomainRuleError(422, 'VALIDATION_ERROR', 'Papel do convite não encontrado na organização.');
      }

      const [member] = await tx
        .insert(organizationMembers)
        .values({
          organizationId: inv.organizationId,
          userId: req.authUser!.id,
          roleId: inv.roleId,
          status: 'active',
          joinedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [organizationMembers.organizationId, organizationMembers.userId],
          set: { status: 'active', roleId: inv.roleId, joinedAt: new Date() },
        })
        .returning();

      await tx
        .update(organizationInvitations)
        .set({ status: 'accepted', acceptedAt: new Date() })
        .where(eq(organizationInvitations.id, inv.id));

      await tx
        .update(users)
        .set({ activeOrganizationId: inv.organizationId })
        .where(eq(users.id, req.authUser!.id));

      await recordAuditLog(tx, {
        organizationId: inv.organizationId,
        memberId: member.id,
        action: 'invitation.accepted',
        entityType: 'organization_invitation',
        entityId: inv.id,
        newValues: { userId: req.authUser!.id, roleId: inv.roleId },
      });

      return member;
    });

    if (accepted === null) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Convite inválido ou expirado.');
      return;
    }
    if (accepted === 'EMAIL_MISMATCH') {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Este convite pertence a outro endereço de e-mail.');
      return;
    }
    if (accepted === 'ORG_INACTIVE') {
      sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'A organização do convite não está ativa.');
      return;
    }

    res.json({ data: accepted });
  } catch (err) {
    next(err);
  }
});

async function loadRolePermissionsMap(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  roleIds: string[]
): Promise<Map<string, Set<string>>> {
  const map = new Map<string, Set<string>>();
  if (roleIds.length === 0) return map;
  const rows = await tx
    .select({ roleId: rolePermissions.roleId, code: permissions.code })
    .from(rolePermissions)
    .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
    .where(inArray(rolePermissions.roleId, roleIds));

  for (const r of rows) {
    const set = map.get(r.roleId) ?? new Set<string>();
    set.add(r.code);
    map.set(r.roleId, set);
  }
  return map;
}

async function syncFallbackActiveOrg(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  userId: string,
  deactivatedOrgId: string
): Promise<void> {
  const [userRow] = await tx
    .select({ id: users.id, activeOrganizationId: users.activeOrganizationId })
    .from(users)
    .where(eq(users.id, userId));

  if (!userRow || userRow.activeOrganizationId !== deactivatedOrgId) {
    return;
  }

  const [fallback] = await tx
    .select({ organizationId: organizationMembers.organizationId })
    .from(organizationMembers)
    .innerJoin(organizations, eq(organizationMembers.organizationId, organizations.id))
    .where(
      and(
        eq(organizationMembers.userId, userId),
        eq(organizationMembers.status, 'active'),
        ne(organizationMembers.organizationId, deactivatedOrgId),
        eq(organizations.status, 'active'),
        isNull(organizations.deletedAt)
      )
    )
    .limit(1);

  await tx
    .update(users)
    .set({ activeOrganizationId: fallback?.organizationId ?? null })
    .where(eq(users.id, userId));
}

router.patch(
  '/organizations/:id/members/:memberId',
  requireAuth,
  requireOrgContext,
  requirePermission('members.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.params.id !== req.ctx!.organizationId) {
        sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Acesso negado.');
        return;
      }
      const orgId = req.ctx!.organizationId;
      const targetMemberId = String(req.params.memberId);
      const body = memberUpdatePatchSchema.parse(req.body);

      const updated = await db.transaction(async (tx) => {
        // Lock organization row to serialize concurrent admin/member role changes
        await tx
          .select({ id: organizations.id })
          .from(organizations)
          .where(eq(organizations.id, orgId))
          .for('update');

        const orgMembers = await tx
          .select({
            id: organizationMembers.id,
            userId: organizationMembers.userId,
            roleId: organizationMembers.roleId,
            status: organizationMembers.status,
            roleName: roles.name,
          })
          .from(organizationMembers)
          .innerJoin(roles, eq(organizationMembers.roleId, roles.id))
          .where(eq(organizationMembers.organizationId, orgId));

        const target = orgMembers.find((m) => m.id === targetMemberId);
        if (!target) {
          throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Membro não encontrado.');
        }

        let nextRoleId = target.roleId;
        let nextRoleName = target.roleName;
        if (body.role_id !== undefined) {
          const [role] = await tx
            .select({ id: roles.id, name: roles.name })
            .from(roles)
            .where(and(eq(roles.id, body.role_id), eq(roles.organizationId, orgId)));
          if (!role) {
            throw new DomainRuleError(422, 'VALIDATION_ERROR', 'O papel informado não pertence à organização.');
          }
          nextRoleId = role.id;
          nextRoleName = role.name;
        }

        const nextStatus = body.status ?? target.status;

        const roleIdsToLoad = Array.from(new Set([...orgMembers.map((m) => m.roleId), nextRoleId]));
        const permMap = await loadRolePermissionsMap(tx, roleIdsToLoad);

        const targetPerms = permMap.get(target.roleId) ?? new Set<string>();
        const nextPerms = permMap.get(nextRoleId) ?? new Set<string>();

        const wasActiveAdmin = target.status === 'active' && isAdminCapability(targetPerms, target.roleName);
        const willBeActiveAdmin = nextStatus === 'active' && isAdminCapability(nextPerms, nextRoleName);

        if (wasActiveAdmin && !willBeActiveAdmin) {
          const otherActiveAdmins = orgMembers.filter((m) => {
            if (m.id === target.id || m.status !== 'active') return false;
            const perms = permMap.get(m.roleId) ?? new Set<string>();
            return isAdminCapability(perms, m.roleName);
          });
          if (otherActiveAdmins.length === 0) {
            throw new DomainRuleError(
              409,
              'RESOURCE_CONFLICT',
              'Não é possível desativar ou rebaixar o último administrador ativo da organização.'
            );
          }
        }

        const [row] = await tx
          .update(organizationMembers)
          .set({
            ...(body.role_id !== undefined ? { roleId: body.role_id } : {}),
            ...(body.status !== undefined ? { status: body.status } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(organizationMembers.id, targetMemberId), eq(organizationMembers.organizationId, orgId)))
          .returning();

        if (nextStatus !== 'active') {
          await syncFallbackActiveOrg(tx, target.userId, orgId);
        }

        await recordAuditLog(tx, {
          organizationId: orgId,
          memberId: req.ctx!.memberId,
          action: 'member.updated',
          entityType: 'organization_member',
          entityId: row.id,
          oldValues: { roleId: target.roleId, status: target.status },
          newValues: body as Record<string, unknown>,
        });

        return row;
      });

      res.json({ data: updated });
    } catch (err) {
      next(err);
    }
  }
);

router.delete(
  '/organizations/:id/members/:memberId',
  requireAuth,
  requireOrgContext,
  requirePermission('members.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      if (req.params.id !== req.ctx!.organizationId) {
        sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Acesso negado.');
        return;
      }
      if (req.params.memberId === req.ctx!.memberId) {
        sendError(req, res, 409, 'RESOURCE_CONFLICT', 'Não é possível remover o próprio acesso.');
        return;
      }
      const orgId = req.ctx!.organizationId;
      const targetMemberId = String(req.params.memberId);

      const updated = await db.transaction(async (tx) => {
        // Serialize concurrent admin removals on the organization
        await tx
          .select({ id: organizations.id })
          .from(organizations)
          .where(eq(organizations.id, orgId))
          .for('update');

        const orgMembers = await tx
          .select({
            id: organizationMembers.id,
            userId: organizationMembers.userId,
            roleId: organizationMembers.roleId,
            status: organizationMembers.status,
            roleName: roles.name,
          })
          .from(organizationMembers)
          .innerJoin(roles, eq(organizationMembers.roleId, roles.id))
          .where(eq(organizationMembers.organizationId, orgId));

        const target = orgMembers.find((m) => m.id === targetMemberId);
        if (!target) {
          throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Membro não encontrado.');
        }

        if (target.status === 'active') {
          const roleIds = Array.from(new Set(orgMembers.map((m) => m.roleId)));
          const permMap = await loadRolePermissionsMap(tx, roleIds);
          const targetPerms = permMap.get(target.roleId) ?? new Set<string>();
          if (isAdminCapability(targetPerms, target.roleName)) {
            const otherActiveAdmins = orgMembers.filter((m) => {
              if (m.id === target.id || m.status !== 'active') return false;
              const perms = permMap.get(m.roleId) ?? new Set<string>();
              return isAdminCapability(perms, m.roleName);
            });
            if (otherActiveAdmins.length === 0) {
              throw new DomainRuleError(
                409,
                'RESOURCE_CONFLICT',
                'Não é possível remover o último administrador ativo da organização.'
              );
            }
          }
        }

        const [row] = await tx
          .update(organizationMembers)
          .set({ status: 'inactive', updatedAt: new Date() })
          .where(and(eq(organizationMembers.id, targetMemberId), eq(organizationMembers.organizationId, orgId)))
          .returning();

        await syncFallbackActiveOrg(tx, target.userId, orgId);

        await recordAuditLog(tx, {
          organizationId: orgId,
          memberId: req.ctx!.memberId,
          action: 'member.removed',
          entityType: 'organization_member',
          entityId: row.id,
          oldValues: { status: target.status, roleId: target.roleId },
          newValues: { status: 'inactive' },
        });

        return row;
      });

      res.json({ data: { id: updated.id, status: updated.status } });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
