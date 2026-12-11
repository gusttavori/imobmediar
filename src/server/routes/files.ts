import { Router } from 'express';
import crypto from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { db } from '../../db/index.ts';
import {
  files,
  organizationMembers,
  organizations,
  permissions,
  propertyAuthorizations,
  propertyMedia,
  rolePermissions,
  roles,
  users,
} from '../../db/schema.ts';
import {
  canAccessScopedRecord,
  defaultVerifyToken,
  hasOrgWideScope,
  requireAuth,
  requireOrgContext,
  requirePermission,
  type AuthenticatedRequest,
  type OrgContext,
  type TokenVerifier,
} from '../middleware/auth.ts';
import { sendError } from '../errors.ts';
import { recordAuditLog } from '../services/audit.ts';
import {
  decodeBase64FilePayload,
  getSafeDownloadHeaders,
  validateUploadedFile,
} from '../../lib/file-security.ts';
import { getStorageBackend, getStorageBackendForProvider } from '../services/storage.ts';
import { getRouteLimiter } from '../middleware/rate-limit.ts';

const router = Router();

export function getFileSigningSecret(): string {
  const configured = process.env.FILE_SIGNING_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'FILE_SIGNING_SECRET é obrigatório em produção (mínimo de 16 caracteres) e não pode ser gerado aleatoriamente.'
    );
  }
  return crypto
    .createHash('sha256')
    .update(`mediar-dev-file-signing:${process.env.SQL_DB_NAME ?? 'local'}:${process.cwd()}`)
    .digest('hex');
}

const uploadJsonSchema = z
  .object({
    original_name: z.string().trim().min(1).max(255),
    mime_type: z.string().trim().min(3).max(150),
    content_base64: z.string().min(1),
    visibility: z.enum(['private', 'shared', 'organization']).default('private'),
  })
  .strict();

export function signDownloadToken(
  fileId: string,
  organizationId: string,
  memberId: string,
  expUnix: number
): string {
  return crypto
    .createHmac('sha256', getFileSigningSecret())
    .update(`${fileId}:${organizationId}:${memberId}:${expUnix}`)
    .digest('hex');
}

function sanitizeFileDto(row: typeof files.$inferSelect) {
  return {
    id: row.id,
    organizationId: row.organizationId,
    uploadedBy: row.uploadedBy,
    originalName: row.originalName,
    mimeType: row.mimeType,
    fileSize: row.fileSize,
    checksumSha256: row.checksumSha256,
    visibility: row.visibility,
    status: row.status,
    createdAt: row.createdAt,
  };
}

async function canAccessFile(
  ctx: OrgContext,
  fileRow: typeof files.$inferSelect,
  action: 'view' | 'manage'
): Promise<boolean> {
  if (fileRow.organizationId !== ctx.organizationId || fileRow.deletedAt) {
    return false;
  }

  if (action === 'manage') {
    if (!ctx.permissions.has('files.manage')) {
      return false;
    }
    return hasOrgWideScope(ctx) || fileRow.uploadedBy === ctx.memberId;
  }

  const hasViewPerm =
    ctx.permissions.has('files.manage') ||
    ctx.permissions.has('properties.view') ||
    ctx.permissions.has('leads.view');
  if (!hasViewPerm) {
    return false;
  }

  if (hasOrgWideScope(ctx) || fileRow.uploadedBy === ctx.memberId) {
    return true;
  }

  if (fileRow.visibility === 'private') {
    return false;
  }

  if (fileRow.visibility === 'organization') {
    return true;
  }

  // visibility === 'shared': allow if linked to a property accessible to this member
  if (fileRow.visibility === 'shared') {
    const mediaLinks = await db
      .select({ propertyId: propertyMedia.propertyId })
      .from(propertyMedia)
      .where(and(eq(propertyMedia.organizationId, ctx.organizationId), eq(propertyMedia.fileId, fileRow.id)));
    const authLinks = await db
      .select({ propertyId: propertyAuthorizations.propertyId })
      .from(propertyAuthorizations)
      .where(
        and(
          eq(propertyAuthorizations.organizationId, ctx.organizationId),
          eq(propertyAuthorizations.documentFileId, fileRow.id)
        )
      );

    const linkedPropIds = new Set([...mediaLinks.map((m) => m.propertyId), ...authLinks.map((a) => a.propertyId)]);
    if (linkedPropIds.size === 0) {
      return false;
    }
    const { properties } = await import('../../db/schema.ts');
    for (const propId of linkedPropIds) {
      const [prop] = await db
        .select()
        .from(properties)
        .where(and(eq(properties.id, propId), eq(properties.organizationId, ctx.organizationId), isNull(properties.deletedAt)));
      if (prop && (await canAccessScopedRecord(ctx, 'property', prop, 'view', 'properties.view'))) {
        return true;
      }
    }
  }

  return false;
}

router.post(
  '/files/upload',
  requireAuth,
  requireOrgContext,
  requirePermission('files.manage'),
  (req, res, next) => getRouteLimiter(req, 'fileUpload', { windowMs: 5 * 60 * 1000, max: 40 })(req, res, next),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const ctx = req.ctx!;
      const body = uploadJsonSchema.parse(req.body);
      const storage = getStorageBackend(req);

      const buffer = decodeBase64FilePayload(body.content_base64, body.mime_type);
      const validated = validateUploadedFile({
        originalName: body.original_name,
        mimeType: body.mime_type,
        buffer,
      });

      const storageKey = `${ctx.organizationId}/${crypto.randomUUID()}-${validated.safeName}`;
      const stored = await storage.putObject({
        storageKey,
        buffer,
        contentType: validated.mimeType,
        metadata: {
          organizationId: ctx.organizationId,
          uploadedBy: ctx.memberId,
          originalName: validated.safeName,
        },
      });

      let created: typeof files.$inferSelect;
      try {
        [created] = await db.transaction(async (tx) => {
          const [row] = await tx
            .insert(files)
            .values({
              organizationId: ctx.organizationId,
              uploadedBy: ctx.memberId,
              storageProvider: stored.provider,
              storageKey: stored.storageKey,
              originalName: validated.safeName,
              mimeType: validated.mimeType,
              fileSize: stored.size,
              checksumSha256: stored.checksumSha256,
              visibility: body.visibility,
              status: 'available',
            })
            .returning();

          await recordAuditLog(tx, {
            organizationId: ctx.organizationId,
            memberId: ctx.memberId,
            action: 'file.uploaded',
            entityType: 'file',
            entityId: row.id,
            newValues: {
              originalName: row.originalName,
              visibility: row.visibility,
              fileSize: row.fileSize,
              storageProvider: row.storageProvider,
            },
          });

          return [row];
        });
      } catch (dbErr) {
        await storage.deleteObject?.({ storageKey: stored.storageKey }).catch(() => undefined);
        throw dbErr;
      }

      res.status(201).json({ data: sanitizeFileDto(created) });
    } catch (err) {
      next(err);
    }
  }
);

router.get('/files/:id', requireAuth, requireOrgContext, async (req: AuthenticatedRequest, res, next) => {
  try {
    const ctx = req.ctx!;
    const [row] = await db
      .select()
      .from(files)
      .where(
        and(eq(files.id, String(req.params.id)), eq(files.organizationId, ctx.organizationId), isNull(files.deletedAt))
      );
    if (!row) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Arquivo não encontrado.');
      return;
    }

    const allowed = await canAccessFile(ctx, row, 'view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Você não tem permissão para acessar este arquivo.');
      return;
    }

    const exp = Math.floor(Date.now() / 1000) + 300;
    const sig = signDownloadToken(row.id, row.organizationId, ctx.memberId, exp);

    res.json({
      data: {
        ...sanitizeFileDto(row),
        downloadUrl: `/api/v1/files/${row.id}/download?org=${row.organizationId}&member=${ctx.memberId}&exp=${exp}&sig=${sig}`,
      },
    });
  } catch (err) {
    next(err);
  }
});

router.get('/files/:id/download', async (req, res, next) => {
  try {
    const id = String(req.params.id);
    const org = typeof req.query.org === 'string' ? req.query.org : '';
    const memberId = typeof req.query.member === 'string' ? req.query.member : '';
    const exp = Number(req.query.exp ?? 0);
    const sig = typeof req.query.sig === 'string' ? req.query.sig : '';

    if (!org || !memberId || !Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Link de download expirado ou inválido.');
      return;
    }

    const expected = signDownloadToken(id, org, memberId, exp);
    if (
      sig.length !== expected.length ||
      !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
    ) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Assinatura de download inválida.');
      return;
    }

    const [memberRow] = await db
      .select({
        memberId: organizationMembers.id,
        userId: users.id,
        uid: users.uid,
        userStatus: users.status,
        userDeletedAt: users.deletedAt,
        memberStatus: organizationMembers.status,
        orgStatus: organizations.status,
        orgDeletedAt: organizations.deletedAt,
        roleId: roles.id,
        roleName: roles.name,
      })
      .from(organizationMembers)
      .innerJoin(users, eq(organizationMembers.userId, users.id))
      .innerJoin(organizations, eq(organizationMembers.organizationId, organizations.id))
      .innerJoin(roles, eq(organizationMembers.roleId, roles.id))
      .where(and(eq(organizationMembers.id, memberId), eq(organizationMembers.organizationId, org)));

    if (
      !memberRow ||
      memberRow.memberStatus !== 'active' ||
      memberRow.userStatus !== 'active' ||
      memberRow.userDeletedAt ||
      memberRow.orgStatus !== 'active' ||
      memberRow.orgDeletedAt
    ) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Membro ou organização sem permissão ativa para download.');
      return;
    }

    // If caller also presents a Bearer token, ensure it belongs to the same user
    const authHeader = req.headers.authorization;
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice('Bearer '.length).trim();
      const verifier = (req.app?.locals?.verifyIdToken as TokenVerifier | undefined) ?? defaultVerifyToken;
      try {
        const decoded = await verifier(token);
        if (decoded.uid !== memberRow.uid) {
          sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Link assinado pertence a outro usuário.');
          return;
        }
      } catch {
        sendError(req, res, 401, 'AUTH_SESSION_EXPIRED', 'Token de sessão inválido.');
        return;
      }
    }

    const permRows = await db
      .select({ code: permissions.code })
      .from(rolePermissions)
      .innerJoin(permissions, eq(rolePermissions.permissionId, permissions.id))
      .where(eq(rolePermissions.roleId, memberRow.roleId));

    const reconstructedCtx: OrgContext = {
      userId: memberRow.userId,
      uid: memberRow.uid,
      organizationId: org,
      memberId: memberRow.memberId,
      roleId: memberRow.roleId,
      roleName: memberRow.roleName,
      permissions: new Set(permRows.map((p) => p.code)),
    };

    const [row] = await db
      .select()
      .from(files)
      .where(and(eq(files.id, id), eq(files.organizationId, org), isNull(files.deletedAt)));
    if (!row) {
      sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Arquivo não encontrado.');
      return;
    }

    const allowed = await canAccessFile(reconstructedCtx, row, 'view');
    if (!allowed) {
      sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem permissão para baixar este arquivo.');
      return;
    }

    const storage = getStorageBackendForProvider(req, row.storageProvider);
    const data = await storage.getObject({
      storageKey: row.storageKey,
      expectedChecksumSha256: row.checksumSha256,
    });

    const forceDownload = req.query.download === '1' || req.query.download === 'true';
    const headers = getSafeDownloadHeaders({
      mimeType: row.mimeType,
      originalName: row.originalName,
      forceDownload,
    });
    for (const [headerName, headerValue] of Object.entries(headers)) {
      res.setHeader(headerName, headerValue);
    }
    res.send(data);
  } catch (err) {
    next(err);
  }
});

router.delete(
  '/files/:id',
  requireAuth,
  requireOrgContext,
  requirePermission('files.manage'),
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const ctx = req.ctx!;
      const id = String(req.params.id);

      const [existing] = await db
        .select()
        .from(files)
        .where(and(eq(files.id, id), eq(files.organizationId, ctx.organizationId), isNull(files.deletedAt)));

      if (!existing) {
        sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Arquivo não encontrado.');
        return;
      }

      const allowed = await canAccessFile(ctx, existing, 'manage');
      if (!allowed) {
        sendError(req, res, 403, 'AUTH_FORBIDDEN', 'Sem permissão para excluir este arquivo.');
        return;
      }

      const [updated] = await db.transaction(async (tx) => {
        const [row] = await tx
          .update(files)
          .set({ deletedAt: new Date(), status: 'deleted', updatedAt: new Date() })
          .where(and(eq(files.id, id), eq(files.organizationId, ctx.organizationId), isNull(files.deletedAt)))
          .returning();

        if (row) {
          await recordAuditLog(tx, {
            organizationId: ctx.organizationId,
            memberId: ctx.memberId,
            action: 'file.deleted',
            entityType: 'file',
            entityId: row.id,
            oldValues: { originalName: row.originalName, visibility: row.visibility },
          });
        }

        return [row];
      });

      res.json({ data: { id: updated.id, deleted: true } });
    } catch (err) {
      next(err);
    }
  }
);

export default router;