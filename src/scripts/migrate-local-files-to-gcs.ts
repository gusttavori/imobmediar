import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import * as dotenv from 'dotenv';
import { and, eq, isNull } from 'drizzle-orm';
import { db, pool } from '../db/index.ts';
import { files } from '../db/schema.ts';
import {
  assertValidStorageKey,
  createGcsStorageBackend,
  sha256Hex,
  type StorageBackend,
} from '../server/services/storage.ts';

dotenv.config();

export interface MigrationItemResult {
  fileId: string;
  organizationId: string;
  storageKey: string;
  status: 'migrated' | 'already_in_storage' | 'missing_local_file' | 'checksum_mismatch' | 'failed';
  error?: string;
}

export interface MigrationReport {
  scanned: number;
  migrated: number;
  alreadyInStorage: number;
  missingLocalFile: number;
  checksumMismatch: number;
  failed: number;
  dryRun: boolean;
  items: MigrationItemResult[];
}

export async function migrateLocalFilesToGcs(options: {
  sourceDir?: string;
  storage?: StorageBackend;
  organizationId?: string;
  dryRun?: boolean;
  limit?: number;
} = {}): Promise<MigrationReport> {
  const sourceDir = path.resolve(options.sourceDir ?? path.resolve(process.cwd(), '.private_uploads'));
  const storage = options.storage ?? createGcsStorageBackend();
  const dryRun = options.dryRun ?? false;

  if (!storage.isConfigured()) {
    throw new Error(
      'GCS_BUCKET_NAME não configurado. Defina GCS_BUCKET_NAME e credenciais ADC antes de executar a migração.'
    );
  }

  const conditions = [eq(files.storageProvider, 'local_private'), isNull(files.deletedAt)];
  if (options.organizationId) {
    conditions.push(eq(files.organizationId, options.organizationId));
  }

  const query = db
    .select()
    .from(files)
    .where(and(...conditions));

  const pendingRows = options.limit ? await query.limit(options.limit) : await query;

  const report: MigrationReport = {
    scanned: pendingRows.length,
    migrated: 0,
    alreadyInStorage: 0,
    missingLocalFile: 0,
    checksumMismatch: 0,
    failed: 0,
    dryRun,
    items: [],
  };

  for (const row of pendingRows) {
    try {
      const storageKey = assertValidStorageKey(row.storageKey);
      const localPath = path.resolve(sourceDir, storageKey);
      if (!localPath.startsWith(sourceDir + path.sep)) {
        report.failed += 1;
        report.items.push({
          fileId: row.id,
          organizationId: row.organizationId,
          storageKey,
          status: 'failed',
          error: 'Caminho local inválido (path traversal bloqueado).',
        });
        continue;
      }

      // Check if object was already uploaded in a previous interrupted run
      const alreadyExists = await storage.exists({ storageKey });
      if (alreadyExists) {
        try {
          // Verify integrity of remote object before switching DB pointer
          await storage.getObject({
            storageKey,
            expectedChecksumSha256: row.checksumSha256,
          });
          if (!dryRun) {
            await db
              .update(files)
              .set({ storageProvider: storage.providerName, updatedAt: new Date() })
              .where(and(eq(files.id, row.id), eq(files.storageProvider, 'local_private')));
          }
          report.alreadyInStorage += 1;
          report.items.push({
            fileId: row.id,
            organizationId: row.organizationId,
            storageKey,
            status: 'already_in_storage',
          });
          continue;
        } catch (err) {
          // Remote object exists but checksum failed; fall through to re-upload from local source if valid
          console.warn(
            `[storage:migrate] Objeto existente em GCS falhou na verificação de integridade (${row.id}), tentando reenviar da origem local:`,
            err instanceof Error ? err.message : String(err)
          );
        }
      }

      let localBuffer: Buffer;
      try {
        localBuffer = await fs.readFile(localPath);
      } catch (err) {
        const code = (err as { code?: string })?.code;
        if (code === 'ENOENT') {
          report.missingLocalFile += 1;
          report.items.push({
            fileId: row.id,
            organizationId: row.organizationId,
            storageKey,
            status: 'missing_local_file',
            error: 'Arquivo local não encontrado em .private_uploads.',
          });
          continue;
        }
        throw err;
      }

      const localChecksum = sha256Hex(localBuffer);
      if (row.checksumSha256 && localChecksum !== row.checksumSha256) {
        report.checksumMismatch += 1;
        report.items.push({
          fileId: row.id,
          organizationId: row.organizationId,
          storageKey,
          status: 'checksum_mismatch',
          error: 'Checksum local diverge do SHA-256 registrado no banco.',
        });
        continue;
      }

      if (!dryRun) {
        await storage.putObject({
          storageKey,
          buffer: localBuffer,
          contentType: row.mimeType,
          metadata: {
            organizationId: row.organizationId,
            fileId: row.id,
            migratedFrom: 'local_private',
          },
        });

        // Mandatory post-upload integrity verification before updating DB record
        await storage.getObject({
          storageKey,
          expectedChecksumSha256: row.checksumSha256 ?? localChecksum,
        });

        await db
          .update(files)
          .set({
            storageProvider: storage.providerName,
            checksumSha256: row.checksumSha256 ?? localChecksum,
            updatedAt: new Date(),
          })
          .where(and(eq(files.id, row.id), eq(files.storageProvider, 'local_private')));
      }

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
        error: err instanceof Error ? err.message : 'Erro desconhecido ao migrar arquivo.',
      });
    }
  }

  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dryRun = process.argv.includes('--dry-run');
  migrateLocalFilesToGcs({ dryRun })
    .then(async (report) => {
      console.info('[storage:migrate] Relatório:', JSON.stringify(report, null, 2));
      await pool.end();
      process.exit(report.failed > 0 ? 1 : 0);
    })
    .catch(async (err) => {
      console.error('[storage:migrate] Falha:', err instanceof Error ? err.message : err);
      await pool.end();
      process.exit(1);
    });
}
