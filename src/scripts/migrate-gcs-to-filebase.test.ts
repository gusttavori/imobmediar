import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { DomainRuleError } from '../lib/domain-rules.ts';
import {
  assertValidStorageKey,
  sha256Hex,
  type StorageBackend,
} from '../server/services/storage.ts';
import {
  migrateGcsFilesToFilebase,
  type PendingGcsFileRow,
} from './migrate-gcs-to-filebase.ts';

function createMockProviderBackend(providerName: string): StorageBackend & {
  objects: Map<string, { buffer: Buffer; contentType: string }>;
} {
  const objects = new Map<string, { buffer: Buffer; contentType: string }>();

  return {
    providerName,
    objects,
    isConfigured: () => true,
    getHealthStatus: () => ({
      provider: providerName,
      configured: true,
      bucketName: `mock-${providerName}`,
      authMode: 'test',
    }),
    async putObject(params) {
      const key = assertValidStorageKey(params.storageKey);
      const checksum = sha256Hex(params.buffer);
      objects.set(key, { buffer: Buffer.from(params.buffer), contentType: params.contentType });
      return {
        provider: providerName,
        storageKey: key,
        size: params.buffer.byteLength,
        checksumSha256: checksum,
      };
    },
    async getObject(params) {
      const key = assertValidStorageKey(params.storageKey);
      const item = objects.get(key);
      if (!item) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Objeto não encontrado.');
      }
      if (params.expectedChecksumSha256 && sha256Hex(item.buffer) !== params.expectedChecksumSha256) {
        throw new DomainRuleError(500, 'STORAGE_INTEGRITY_ERROR', 'Checksum divergente.');
      }
      return Buffer.from(item.buffer);
    },
    async exists(params) {
      const key = assertValidStorageKey(params.storageKey);
      return objects.has(key);
    },
    async deleteObject(params) {
      const key = assertValidStorageKey(params.storageKey);
      objects.delete(key);
    },
  };
}

test('migrateGcsFilesToFilebase: supports dry-run, non-destructive migration, SHA-256 validation, missing source, and idempotent re-runs', async () => {
  const gcs = createMockProviderBackend('gcs');
  const filebase = createMockProviderBackend('filebase');

  const orgId = crypto.randomUUID();
  const validBuf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'ascii');
  const validSha = sha256Hex(validBuf);
  const alreadyBuf = Buffer.from('already-in-filebase-csv,123\n', 'utf8');
  const alreadySha = sha256Hex(alreadyBuf);
  const corruptBuf = Buffer.from('corrupted-gcs-bytes', 'utf8');

  const keyValid = `${orgId}/${crypto.randomUUID()}-contrato.pdf`;
  const keyAlready = `${orgId}/${crypto.randomUUID()}-leads.csv`;
  const keyMissing = `${orgId}/${crypto.randomUUID()}-ausente.pdf`;
  const keyCorrupt = `${orgId}/${crypto.randomUUID()}-corrompido.pdf`;

  await gcs.putObject({ storageKey: keyValid, buffer: validBuf, contentType: 'application/pdf' });
  await gcs.putObject({ storageKey: keyAlready, buffer: alreadyBuf, contentType: 'text/csv' });
  await gcs.putObject({ storageKey: keyCorrupt, buffer: corruptBuf, contentType: 'application/pdf' });

  // Simulate keyAlready already uploaded in Filebase from a previous interrupted run
  await filebase.putObject({ storageKey: keyAlready, buffer: alreadyBuf, contentType: 'text/csv' });

  const dbRows: Array<PendingGcsFileRow & { storageProvider: string }> = [
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      storageKey: keyValid,
      mimeType: 'application/pdf',
      checksumSha256: validSha,
      storageProvider: 'gcs',
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      storageKey: keyAlready,
      mimeType: 'text/csv',
      checksumSha256: alreadySha,
      storageProvider: 'gcs',
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      storageKey: keyMissing,
      mimeType: 'application/pdf',
      checksumSha256: 'a'.repeat(64),
      storageProvider: 'gcs',
    },
    {
      id: crypto.randomUUID(),
      organizationId: orgId,
      storageKey: keyCorrupt,
      mimeType: 'application/pdf',
      checksumSha256: 'b'.repeat(64),
      storageProvider: 'gcs',
    },
  ];

  const fetchPendingRows = async () => dbRows.filter((r) => r.storageProvider === 'gcs');
  const markFileAsMigrated = async (params: {
    fileId: string;
    organizationId: string;
    targetProvider: string;
    checksumSha256: string;
  }) => {
    const row = dbRows.find((r) => r.id === params.fileId && r.organizationId === params.organizationId);
    if (row && row.storageProvider === 'gcs') {
      row.storageProvider = params.targetProvider;
      row.checksumSha256 = params.checksumSha256;
    }
  };

  // 1. Dry-run should not mutate target storage or DB rows
  const dryReport = await migrateGcsFilesToFilebase({
    sourceStorage: gcs,
    targetStorage: filebase,
    dryRun: true,
    fetchPendingRows,
    markFileAsMigrated,
  });

  assert.equal(dryReport.scanned, 4);
  assert.equal(dryReport.migrated, 1);
  assert.equal(dryReport.alreadyInTarget, 1);
  assert.equal(dryReport.missingSourceObject, 1);
  assert.equal(dryReport.checksumMismatch, 1);
  assert.equal(dryReport.failed, 0);
  assert.equal(await filebase.exists({ storageKey: keyValid }), false);
  assert.equal(dbRows.filter((r) => r.storageProvider === 'gcs').length, 4);

  // 2. Real migration
  const realReport = await migrateGcsFilesToFilebase({
    sourceStorage: gcs,
    targetStorage: filebase,
    dryRun: false,
    fetchPendingRows,
    markFileAsMigrated,
  });

  assert.equal(realReport.scanned, 4);
  assert.equal(realReport.migrated, 1);
  assert.equal(realReport.alreadyInTarget, 1);
  assert.equal(realReport.missingSourceObject, 1);
  assert.equal(realReport.checksumMismatch, 1);
  assert.equal(realReport.failed, 0);

  // Target now has keyValid and keyAlready; source GCS still retains original objects (non-destructive)
  assert.equal(await filebase.exists({ storageKey: keyValid }), true);
  assert.equal(await filebase.exists({ storageKey: keyAlready }), true);
  assert.equal(await gcs.exists({ storageKey: keyValid }), true);

  assert.equal(dbRows[0].storageProvider, 'filebase');
  assert.equal(dbRows[1].storageProvider, 'filebase');
  assert.equal(dbRows[2].storageProvider, 'gcs');
  assert.equal(dbRows[3].storageProvider, 'gcs');

  // 3. Re-running migration skips already-migrated records cleanly
  const rerunReport = await migrateGcsFilesToFilebase({
    sourceStorage: gcs,
    targetStorage: filebase,
    dryRun: false,
    fetchPendingRows,
    markFileAsMigrated,
  });

  assert.equal(rerunReport.scanned, 2);
  assert.equal(rerunReport.migrated, 0);
  assert.equal(rerunReport.alreadyInTarget, 0);
  assert.equal(rerunReport.missingSourceObject, 1);
  assert.equal(rerunReport.checksumMismatch, 1);
  assert.equal(rerunReport.failed, 0);
});