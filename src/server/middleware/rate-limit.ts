import type { Request, RequestHandler } from 'express';
import rateLimit, { ipKeyGenerator, type ClientRateLimitInfo, type Options, type Store } from 'express-rate-limit';
import { Redis } from 'ioredis';
import { pool } from '../../db/index.ts';
import { sendError } from '../errors.ts';
import type { AuthenticatedRequest } from '../middleware/auth.ts';

export interface DistributedRateLimitConfig {
  namespace?: string;
  generalWindowMs?: number;
  generalMax?: number;
  orgCreateWindowMs?: number;
  orgCreateMax?: number;
  invitationAcceptWindowMs?: number;
  invitationAcceptMax?: number;
  invitationCreateWindowMs?: number;
  invitationCreateMax?: number;
  fileUploadWindowMs?: number;
  fileUploadMax?: number;
  leadImportWindowMs?: number;
  leadImportMax?: number;
}

export class PostgresRateLimitStore implements Store {
  readonly localKeys = false;
  readonly prefix: string;
  private windowMs = 60_000;
  private writesSinceCleanup = 0;

  constructor(prefix = 'mediar:rl:') {
    this.prefix = prefix;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private fullKey(key: string): string {
    return `${this.prefix}${key}`.slice(0, 255);
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const dbKey = this.fullKey(key);
    const res = await pool.query<{ hits: number; reset_at: Date }>(
      `SELECT "hits", "reset_at" FROM "rate_limits" WHERE "key" = $1 AND "reset_at" > now()`,
      [dbKey]
    );
    const row = res.rows[0];
    if (!row) return undefined;
    return {
      totalHits: row.hits,
      resetTime: new Date(row.reset_at),
    };
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const dbKey = this.fullKey(key);
    const nextReset = new Date(Date.now() + this.windowMs);

    const res = await pool.query<{ hits: number; reset_at: Date }>(
      `
        INSERT INTO "rate_limits" ("key", "hits", "reset_at", "updated_at")
        VALUES ($1, 1, $2, now())
        ON CONFLICT ("key") DO UPDATE
          SET "hits" = CASE
                WHEN "rate_limits"."reset_at" <= now() THEN 1
                ELSE "rate_limits"."hits" + 1
              END,
              "reset_at" = CASE
                WHEN "rate_limits"."reset_at" <= now() THEN $2
                ELSE "rate_limits"."reset_at"
              END,
              "updated_at" = now()
        RETURNING "hits", "reset_at"
      `,
      [dbKey, nextReset]
    );

    this.writesSinceCleanup += 1;
    if (this.writesSinceCleanup >= 200) {
      this.writesSinceCleanup = 0;
      void pool.query(`DELETE FROM "rate_limits" WHERE "reset_at" <= now()`).catch(() => undefined);
    }

    const row = res.rows[0];
    return {
      totalHits: Number(row?.hits ?? 1),
      resetTime: row?.reset_at ? new Date(row.reset_at) : nextReset,
    };
  }

  async decrement(key: string): Promise<void> {
    const dbKey = this.fullKey(key);
    await pool.query(
      `
        UPDATE "rate_limits"
        SET "hits" = GREATEST("hits" - 1, 0), "updated_at" = now()
        WHERE "key" = $1 AND "reset_at" > now()
      `,
      [dbKey]
    );
  }

  async resetKey(key: string): Promise<void> {
    const dbKey = this.fullKey(key);
    await pool.query(`DELETE FROM "rate_limits" WHERE "key" = $1`, [dbKey]);
  }

  async resetAll(): Promise<void> {
    await pool.query(`DELETE FROM "rate_limits" WHERE "key" LIKE $1`, [`${this.prefix}%`]);
  }
}

const REDIS_INCREMENT_LUA = `
local current = redis.call("INCR", KEYS[1])
if tonumber(current) == 1 then
  redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[1]))
end
local pttl = redis.call("PTTL", KEYS[1])
if tonumber(pttl) < 0 then
  redis.call("PEXPIRE", KEYS[1], tonumber(ARGV[1]))
  pttl = tonumber(ARGV[1])
end
return { current, pttl }
`;

export class RedisRateLimitStore implements Store {
  readonly localKeys = false;
  readonly prefix: string;
  private readonly client: Redis;
  private windowMs = 60_000;

  constructor(redisUrl: string, prefix = 'mediar:rl:') {
    this.prefix = prefix;
    this.client = new Redis(redisUrl, {
      maxRetriesPerRequest: 2,
      enableReadyCheck: true,
      lazyConnect: false,
    });
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  private fullKey(key: string): string {
    return `${this.prefix}${key}`.slice(0, 255);
  }

  async get(key: string): Promise<ClientRateLimitInfo | undefined> {
    const rKey = this.fullKey(key);
    const [rawHits, pttl] = await Promise.all([this.client.get(rKey), this.client.pttl(rKey)]);
    if (rawHits === null || pttl < 0) return undefined;
    return {
      totalHits: Number(rawHits),
      resetTime: new Date(Date.now() + pttl),
    };
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const rKey = this.fullKey(key);
    const res = (await this.client.eval(REDIS_INCREMENT_LUA, 1, rKey, String(this.windowMs))) as [number, number];
    const hits = Number(res[0] ?? 1);
    const pttl = Math.max(Number(res[1] ?? this.windowMs), 0);
    return {
      totalHits: hits,
      resetTime: new Date(Date.now() + pttl),
    };
  }

  async decrement(key: string): Promise<void> {
    await this.client.decr(this.fullKey(key));
  }

  async resetKey(key: string): Promise<void> {
    await this.client.del(this.fullKey(key));
  }

  async shutdown(): Promise<void> {
    await this.client.quit();
  }
}

export function createDistributedStore(prefix: string): Store {
  const redisUrl = process.env.REDIS_URL?.trim();
  if (redisUrl) {
    return new RedisRateLimitStore(redisUrl, prefix);
  }
  return new PostgresRateLimitStore(prefix);
}

export function buildRateLimitKey(req: Request): string {
  const authReq = req as AuthenticatedRequest;
  if (authReq.ctx?.organizationId && authReq.authUser?.id) {
    return `org:${authReq.ctx.organizationId}:user:${authReq.authUser.id}`;
  }
  if (authReq.authUser?.id) {
    return `user:${authReq.authUser.id}`;
  }
  return `ip:${ipKeyGenerator(req.ip || '0.0.0.0')}`;
}

export function createDistributedLimiter(options: {
  prefix: string;
  windowMs: number;
  max: number;
  message?: string;
}): RequestHandler {
  const store = createDistributedStore(options.prefix);
  return rateLimit({
    windowMs: options.windowMs,
    max: options.max,
    standardHeaders: true,
    legacyHeaders: false,
    store,
    keyGenerator: buildRateLimitKey,
    passOnStoreError: false,
    handler: (req, res) => {
      sendError(
        req,
        res,
        429,
        'RATE_LIMIT_EXCEEDED',
        options.message ?? 'Muitas requisições em sequência. Aguarde antes de tentar novamente.'
      );
    },
  });
}

export function getRouteLimiter(
  req: Request,
  name: 'orgCreate' | 'invitationAccept' | 'invitationCreate' | 'fileUpload' | 'leadImport',
  fallback: { windowMs: number; max: number }
): RequestHandler {
  const appLimiters = req.app?.locals?.routeLimiters as Record<string, RequestHandler> | undefined;
  if (appLimiters && appLimiters[name]) {
    return appLimiters[name];
  }
  // Fallback created once per name on app locals or module cache if route used standalone
  if (!fallbackLimiters[name]) {
    fallbackLimiters[name] = createDistributedLimiter({
      prefix: `mediar:rl:${name}:`,
      windowMs: fallback.windowMs,
      max: fallback.max,
    });
  }
  return fallbackLimiters[name];
}

const fallbackLimiters: Record<string, RequestHandler> = {};

export function createAppRouteLimiters(config: DistributedRateLimitConfig = {}): Record<string, RequestHandler> {
  const ns = config.namespace ? `${config.namespace}:` : '';
  return {
    orgCreate: createDistributedLimiter({
      prefix: `mediar:rl:${ns}orgCreate:`,
      windowMs: config.orgCreateWindowMs ?? 15 * 60 * 1000,
      max: config.orgCreateMax ?? 10,
      message: 'Limite de criação de organizações excedido. Aguarde alguns minutos.',
    }),
    invitationAccept: createDistributedLimiter({
      prefix: `mediar:rl:${ns}invitationAccept:`,
      windowMs: config.invitationAcceptWindowMs ?? 15 * 60 * 1000,
      max: config.invitationAcceptMax ?? 15,
      message: 'Muitas tentativas de aceite de convite. Aguarde alguns minutos.',
    }),
    invitationCreate: createDistributedLimiter({
      prefix: `mediar:rl:${ns}invitationCreate:`,
      windowMs: config.invitationCreateWindowMs ?? 15 * 60 * 1000,
      max: config.invitationCreateMax ?? 25,
      message: 'Limite de emissão de convites atingido. Aguarde alguns minutos.',
    }),
    fileUpload: createDistributedLimiter({
      prefix: `mediar:rl:${ns}fileUpload:`,
      windowMs: config.fileUploadWindowMs ?? 5 * 60 * 1000,
      max: config.fileUploadMax ?? 40,
      message: 'Limite temporário de uploads atingido. Aguarde alguns instantes.',
    }),
    leadImport: createDistributedLimiter({
      prefix: `mediar:rl:${ns}leadImport:`,
      windowMs: config.leadImportWindowMs ?? 5 * 60 * 1000,
      max: config.leadImportMax ?? 20,
      message: 'Limite temporário de importações atingido. Aguarde alguns instantes.',
    }),
  };
}
