import crypto from 'node:crypto';
import type { Response } from 'express';
import { and, eq, isNull } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { idempotencyKeys } from '../../db/schema.ts';
import type { AuthenticatedRequest } from '../middleware/auth.ts';
import { sendError } from '../errors.ts';

export type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

const STALE_PROCESSING_MS = 2 * 60 * 1000;
const KEY_TTL_MS = 24 * 60 * 60 * 1000;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value !== null && typeof value === 'object') {
    if (value instanceof Date) {
      return value.toISOString();
    }
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(value as Record<string, unknown>).sort()) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) {
        sorted[k] = canonicalize(v);
      }
    }
    return sorted;
  }
  return value;
}

export async function executeIdempotent<T>(
  req: AuthenticatedRequest,
  res: Response,
  successStatus: number,
  handler: (tx: DbTransaction) => Promise<T>,
  options: { scope?: 'org' | 'user' } = {}
): Promise<void> {
  const scope = options.scope ?? 'org';
  const key = req.header('Idempotency-Key')?.trim();
  if (!key || key.length < 8 || key.length > 255) {
    sendError(
      req,
      res,
      400,
      'VALIDATION_ERROR',
      'Header Idempotency-Key obrigatório (8 a 255 caracteres).'
    );
    return;
  }

  let orgId: string | null = null;
  let userId: string;

  if (scope === 'org') {
    if (!req.ctx) {
      sendError(req, res, 403, 'ORGANIZATION_ACCESS_DENIED', 'Contexto de organização ausente.');
      return;
    }
    orgId = req.ctx.organizationId;
    userId = req.ctx.userId;
  } else {
    if (!req.authUser) {
      sendError(req, res, 401, 'AUTH_REQUIRED', 'Usuário autenticado obrigatório.');
      return;
    }
    orgId = null;
    userId = req.authUser.id;
  }

  const normalizedPath = `${req.method}:${req.baseUrl ?? ''}${req.path}`;
  const requestHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalize({ path: normalizedPath, body: req.body ?? {} })))
    .digest('hex');

  const now = new Date();
  const expiresAt = new Date(now.getTime() + KEY_TTL_MS);

  // Atomically claim or inspect/reclaim the idempotency record
  const claimResult = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(idempotencyKeys)
      .values({
        organizationId: orgId,
        userId,
        scope,
        idempotencyKey: key,
        requestHash,
        status: 'processing',
        createdAt: now,
        expiresAt,
      })
      .onConflictDoNothing()
      .returning();

    if (inserted) {
      return { kind: 'claimed' as const, id: inserted.id };
    }

    const matchCondition =
      orgId === null
        ? and(
            isNull(idempotencyKeys.organizationId),
            eq(idempotencyKeys.scope, 'user'),
            eq(idempotencyKeys.userId, userId),
            eq(idempotencyKeys.idempotencyKey, key)
          )
        : and(
            eq(idempotencyKeys.organizationId, orgId),
            eq(idempotencyKeys.userId, userId),
            eq(idempotencyKeys.idempotencyKey, key)
          );

    const [rec] = await tx
      .select()
      .from(idempotencyKeys)
      .where(matchCondition)
      .for('update');

    if (!rec) {
      return { kind: 'conflict' as const, message: 'Conflito concorrente na chave de idempotência.' };
    }

    const isExpired = rec.expiresAt <= now;
    if (!isExpired && rec.requestHash !== requestHash) {
      return {
        kind: 'conflict' as const,
        message: 'Idempotency-Key já utilizada com corpo de requisição diferente.',
      };
    }

    if (!isExpired && rec.status === 'completed' && rec.responseBody) {
      return {
        kind: 'replay' as const,
        status: rec.responseStatus ?? successStatus,
        body: rec.responseBody,
      };
    }

    const isStaleProcessing =
      rec.status === 'processing' && now.getTime() - rec.createdAt.getTime() > STALE_PROCESSING_MS;

    if (!isExpired && rec.status === 'processing' && !isStaleProcessing) {
      return {
        kind: 'conflict' as const,
        message: 'Requisição idêntica ainda em processamento.',
      };
    }

    // Reclaim expired, failed, or stale processing key
    const [reclaimed] = await tx
      .update(idempotencyKeys)
      .set({
        requestHash,
        status: 'processing',
        responseStatus: null,
        responseBody: null,
        createdAt: now,
        expiresAt,
      })
      .where(eq(idempotencyKeys.id, rec.id))
      .returning();

    return { kind: 'claimed' as const, id: reclaimed.id };
  });

  if (claimResult.kind === 'conflict') {
    sendError(req, res, 409, 'IDEMPOTENCY_CONFLICT', claimResult.message);
    return;
  }

  if (claimResult.kind === 'replay') {
    res.status(claimResult.status).json(claimResult.body);
    return;
  }

  try {
    const responseBody = await db.transaction(async (tx) => {
      const payload = await handler(tx);
      const body = { data: payload } as Record<string, unknown>;
      await tx
        .update(idempotencyKeys)
        .set({
          status: 'completed',
          responseStatus: successStatus,
          responseBody: body,
        })
        .where(eq(idempotencyKeys.id, claimResult.id));
      return body;
    });

    res.status(successStatus).json(responseBody);
  } catch (err) {
    try {
      await db
        .update(idempotencyKeys)
        .set({ status: 'failed' })
        .where(eq(idempotencyKeys.id, claimResult.id));
    } catch {
      // Best-effort cleanup so retries are not blocked
    }
    throw err;
  }
}
