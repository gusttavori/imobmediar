import { pathToFileURL } from 'node:url';
import * as dotenv from 'dotenv';
import { and, eq, isNull } from 'drizzle-orm';
import { db, pool } from '../db/index.ts';
import { files } from '../db/schema.ts';
import { DomainRuleError } from '../lib/domain-rules.ts';
import {
  assertValidStorageKey,
  createFilebaseStorageBackend,
  createGcsStorageBackend,
  sha256Hex,
  type StorageBackend,
} from '../server/services/storage.ts';

dotenv.config();

export interface GcsToFilebaseItemResult {
  fileId: string;
  organizationId: string;
  storageKey: string;
  status:
    | 'migrated'
    | 'already_in_target'
    | 'missing_source_object'
    | 'checksum_mismatch'
    | 'failed';
  error?: string;
}

export interface GcsToFilebaseReport {
  scanned: number;
  migrated: number;
  alreadyInTarget: number;
  missingSourceObject: number;
  checksumMismatch: number;
  failed: number;
  dryRun: boolean;
  items: GcsToFilebaseItemResult[];
}

export interface PendingGcsFileRow {
  id: string;
  organizationId: string;
  storageKey: string;
  mimeType: string;
  checksumSha256: string | null;
}

export interface MigrateGcsToFilebaseOptions {
  sourceStorage?: StorageBackend;
  targetStorage?: StorageBackend;
  organizationId?: string;
  dryRun?: boolean;
  limit?: number;
  fetchPendingRows?: (filters: { organizationId?: string; limit?: number }) => Promise<PendingGcsFileRow[]>;
  markFileAsMigrated?: (params: {
    fileId: string;
    organizationId: string;
    targetProvider: string;
    checksumSha256: string;
  }) => Promise<void>;
}

async function defaultFetchPendingRows(filters: {
  organizationId?: string;
  limit?: number;
}): Promise<PendingGcsFileRow[]> {
  const conditions = [eq(files.storageProvider, 'gcs'), isNull(files.deletedAt)];
  if (filters.organizationId) {
    conditions.push(eq(files.organizationId, filters.organizationId));
  }

  const query = db
    .select({
      id: files.id,
      organizationId: files.organizationId,
      storageKey: files.storageKey,
      mimeType: files.mimeType,
      checksumSha256: files.checksumSha256,
    })
    .from(files)
    .where(and(...conditions));

  return filters.limit ? await query.limit(filters.limit) : await query;
}

async function defaultMarkFileAsMigrated(params: {
  fileId: string;
  organizationId: string;
  targetProvider: string;
  checksumSha256: string;
}): Promise<void> {
  await db
    .update(files)
    .set({
      storageProvider: params.targetProvider,
      checksumSha256: params.checksumSha256,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(files.id, params.fileId),
        eq(files.organizationId, params.organizationId),
        eq(files.storageProvider, 'gcs')
      )
    );
}

export async function migrateGcsFilesToFilebase(
  options: MigrateGcsToFilebaseOptions = {}
): Promise<GcsToFilebaseReport> {
  const sourceStorage = options.sourceStorage ?? createGcsStorageBackend();
  const targetStorage = options.targetStorage ?? createFilebaseStorageBackend();
  const dryRun = options.dryRun ?? false;
  const fetchPendingRows = options.fetchPendingRows ?? defaultFetchPendingRows;
  const markFileAsMigrated = options.markFileAsMigrated ?? defaultMarkFileAsMigrated;

  if (!targetStorage.isConfigured()) {
    throw new Error(
      'Filebase S3 não configurado. Defina S3_BUCKET_NAME, S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY antes da migração.'
    );
  }

  const pendingRows = await fetchPendingRows({
    organizationId: options.organizationId,
    limit: options.limit,
  });

  if (pendingRows.length > 0 && !sourceStorage.isConfigured()) {
    throw new Error(
      'GCS_BUCKET_NAME não configurado, mas existem registros pendentes com storage_provider = "gcs".'
    );
  }

  const report: GcsToFilebaseReport = {
    scanned: pendingRows.length,
    migrated: 0,
    alreadyInTarget: 0,
    missingSourceObject: 0,
    checksumMismatch: 0,
    failed: 0,
    dryRun,
    items: [],
  };

  for (const row of pendingRows) {
    try {
      const storageKey = assertValidStorageKey(row.storageKey);

      // Idempotency: if object already exists in Filebase with valid SHA-256, just switch DB pointer
      const alreadyExists = await targetStorage.exists({ storageKey });
      if (alreadyExists) {
        try {
          const existingBuffer = await targetStorage.getObject({
            storageKey,
            expectedChecksumSha256: row.checksumSha256,
          });
          const verifiedChecksum = row.checksumSha256 ?? sha256Hex(existingBuffer);

          if (!dryRun) {
            await markFileAsMigrated({
              fileId: row.id,
              organizationId: row.organizationId,
              targetProvider: targetStorage.providerName,
              checksumSha256: verifiedChecksum,
            });
          }

          report.alreadyInTarget += 1;
          report.items.push({
            fileId: row.id,
            organizationId: row.organizationId,
            storageKey,
            status: 'already_in_target',
          });
          continue;
        } catch (err) {
          console.warn(
            `[storage:migrate-filebase] Objeto existente no Filebase falhou na verificação de integridade (${row.id}), tentando reenviar do GCS:`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }

      let sourceBuffer: Buffer;
      try {
        sourceBuffer = await sourceStorage.getObject({
          storageKey,
          expectedChecksumSha256: row.checksumSha256,
        });
      } catch (err) {
        if (err instanceof DomainRuleError && err.code === 'RESOURCE_NOT_FOUND') {
          report.missingSourceObject += 1;
          report.items.push({
            fileId: row.id,
            organizationId: row.organizationId,
            storageKey,
            status: 'missing_source_object',
            error: 'Objeto não encontrado no bucket GCS de origem.',
          });
          continue;
        }
        if (err instanceof DomainRuleError && err.code === 'STORAGE_INTEGRITY_ERROR') {
          report.checksumMismatch += 1;
          report.items.push({
            fileId: row.id,
            organizationId: row.organizationId,
            storageKey,
            status: 'checksum_mismatch',
            error: 'Checksum do objeto no GCS diverge do SHA-256 registrado no banco.',
          });
          continue;
        }
        throw err;
      }

      const verifiedChecksum = row.checksumSha256 ?? sha256Hex(sourceBuffer);

      if (!dryRun) {
        await targetStorage.putObject({
          storageKey,
          buffer: sourceBuffer,
          contentType: row.mimeType,
          metadata: {
            organizationId: row.organizationId,
            fileId: row.id,
            migratedFrom: 'gcs',
          },
        });

        // Mandatory post-upload integrity check before updating PostgreSQL
        await targetStorage.getObject({
          storageKey,
          expectedChecksumSha256: verifiedChecksum,
        });

        await markFileAsMigrated({
          fileId: row.id,
          organizationId: row.organizationId,
          targetProvider: targetStorage.providerName,
          checksumSha256: verifiedChecksum,
        });
      }

      // Non-destructive: source object in GCS is intentionally kept intact
      report.migrated += 1;
      report.items.push({
        fileId: row.id,
        organizationId: row.organizationId,
        storageKey,
        status: 'migrated',
      });
    } catch (err) {
      report.failed += 1;
      report.items.push({
        fileId: row.id,
        organizationId: row.organizationId,
        storageKey: row.storageKey,
        status: 'failed',
        error: err instanceof Error ? err.message : 'Erro desconhecido ao migrar arquivo do GCS para o Filebase.',
      });
    }
  }

  return report;
}

function parseCliArg(prefix: string): string | undefined {
  const arg = process.argv.find((entry) => entry.startsWith(prefix));
  if (!arg) return undefined;
  const value = arg.slice(prefix.length).trim();
  return value.length > 0 ? value : undefined;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dryRun = process.argv.includes('--dry-run');
  const organizationId = parseCliArg('--org=');
  const limitRaw = parseCliArg('--limit=');
  const limit = limitRaw ? Number.parseInt(limitRaw, 10) : undefined;

  if (limit !== undefined && (!Number.isFinite(limit) || limit <= 0)) {
    console.error('[storage:migrate-filebase] Parâmetro --limit inválido.');
    process.exit(1);
  }

  migrateGcsFilesToFilebase({ dryRun, organizationId, limit })
    .then(async (report) => {
      console.info('[storage:migrate-filebase] Relatório:', JSON.stringify(report, null, 2));
      await pool.end();
      process.exit(report.failed > 0 ? 1 : 0);
    })
    .catch(async (err) => {
      console.error('[storage:migrate-filebase] Falha:', err instanceof Error ? err.message : err);
      await pool.end();
      process.exit(1);
    });
}