import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { eq, inArray, like } from 'drizzle-orm';
import { db } from '../db/index.ts';
import {
  auditLogs,
  contacts,
  files,
  idempotencyKeys,
  interactions,
  leadConversions,
  leadImportRows,
  leadImports,
  leadSources,
  leadStatusHistory,
  leads,
  notifications,
  opportunities,
  opportunityContacts,
  opportunityParticipants,
  opportunityProperties,
  opportunityStageHistory,
  organizationInvitations,
  organizationMembers,
  organizations,
  pipelineStages,
  pipelines,
  properties,
  propertyAssignments,
  propertyAuthorizations,
  propertyMedia,
  propertyOwners,
  propertySources,
  rateLimits,
  roles,
  users,
  activities,
  visits,
} from '../db/schema.ts';
import { createApiApp } from './app.ts';
import {
  createInMemoryTestStorageBackend,
  GcsStorageBackend,
  type GcsClientLike,
} from './services/storage.ts';
import { migrateLocalFilesToGcs } from '../scripts/migrate-local-files-to-gcs.ts';
import { provisionOrganization } from './services/provision.ts';

interface FakeTokenPayload {
  uid: string;
  email?: string;
  name?: string;
}

const VALID_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);
const VALID_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'ascii');

const runId = crypto.randomUUID().slice(0, 8);
const tokenMap = new Map<string, FakeTokenPayload>();
const createdOrgIds: string[] = [];
const createdUserIds: string[] = [];
const rlNamespaces: string[] = [];

const sharedStorage = createInMemoryTestStorageBackend();
let server: http.Server;
let baseUrl = '';

function registerToken(payload: FakeTokenPayload): string {
  const token = `p1-token-${payload.uid}-${crypto.randomUUID().slice(0, 6)}`;
  tokenMap.set(token, payload);
  return token;
}

function buildTestVerifier() {
  return async (token: string) => {
    const payload = tokenMap.get(token);
    if (!payload) throw new Error('Invalid test token');
    return payload;
  };
}

async function api<T = Record<string, unknown>>(
  method: string,
  urlPath: string,
  token: string,
  body?: unknown,
  headers: Record<string, string> = {},
  targetBaseUrl = baseUrl
): Promise<{ status: number; json: T | null; text: string; headers: Headers }> {
  const res = await fetch(`${targetBaseUrl}${urlPath}`, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json: T | null = null;
  try {
    json = JSON.parse(text) as T;
  } catch {
    json = null;
  }
  return { status: res.status, json, text, headers: res.headers };
}

async function createTestUser(label: string) {
  const uid = `p1_${runId}_${label}_${crypto.randomUUID().slice(0, 6)}`;
  const email = `${uid}@mediar-p1.test`;
  const [user] = await db
    .insert(users)
    .values({
      uid,
      email,
      name: `P1 ${label}`,
      status: 'active',
    })
    .returning();
  createdUserIds.push(user.id);
  const token = registerToken({ uid, email, name: user.name });
  return { user, token };
}

test.before(async () => {
  const ns = `p1_${runId}`;
  rlNamespaces.push(ns);
  const app = createApiApp({
    verifyIdToken: buildTestVerifier(),
    storage: sharedStorage,
    rateLimitConfig: {
      namespace: ns,
      generalMax: 500,
    },
  });

  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      assert.ok(addr && typeof addr === 'object');
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  // Also track any orgs created through POST /api/v1/organizations by our test users
  if (createdUserIds.length > 0) {
    const memberOrgs = await db
      .select({ orgId: organizationMembers.organizationId })
      .from(organizationMembers)
      .where(inArray(organizationMembers.userId, createdUserIds));
    for (const m of memberOrgs) {
      if (!createdOrgIds.includes(m.orgId)) {
        createdOrgIds.push(m.orgId);
      }
    }
    await db.update(users).set({ activeOrganizationId: null }).where(inArray(users.id, createdUserIds));
    await db.delete(idempotencyKeys).where(inArray(idempotencyKeys.userId, createdUserIds));
  }

  if (createdOrgIds.length > 0) {
    await db.delete(auditLogs).where(inArray(auditLogs.organizationId, createdOrgIds));
    await db.delete(notifications).where(inArray(notifications.organizationId, createdOrgIds));
    await db.delete(idempotencyKeys).where(inArray(idempotencyKeys.organizationId, createdOrgIds));
    await db.delete(interactions).where(inArray(interactions.organizationId, createdOrgIds));
    await db.delete(visits).where(inArray(visits.organizationId, createdOrgIds));
    await db.delete(activities).where(inArray(activities.organizationId, createdOrgIds));
    await db.delete(opportunityStageHistory).where(inArray(opportunityStageHistory.organizationId, createdOrgIds));
    await db.delete(leadConversions).where(inArray(leadConversions.organizationId, createdOrgIds));
    await db.delete(opportunityParticipants).where(inArray(opportunityParticipants.organizationId, createdOrgIds));
    await db.delete(opportunityProperties).where(inArray(opportunityProperties.organizationId, createdOrgIds));
    await db.delete(opportunityContacts).where(inArray(opportunityContacts.organizationId, createdOrgIds));
    await db.delete(opportunities).where(inArray(opportunities.organizationId, createdOrgIds));
    await db.delete(leadImportRows).where(inArray(leadImportRows.organizationId, createdOrgIds));
    await db.delete(leadStatusHistory).where(inArray(leadStatusHistory.organizationId, createdOrgIds));
    await db.delete(leads).where(inArray(leads.organizationId, createdOrgIds));
    await db.delete(leadImports).where(inArray(leadImports.organizationId, createdOrgIds));
    await db.delete(leadSources).where(inArray(leadSources.organizationId, createdOrgIds));
    await db.delete(propertyMedia).where(inArray(propertyMedia.organizationId, createdOrgIds));
    await db.delete(propertyAssignments).where(inArray(propertyAssignments.organizationId, createdOrgIds));
    await db.delete(propertyAuthorizations).where(inArray(propertyAuthorizations.organizationId, createdOrgIds));
    await db.delete(propertySources).where(inArray(propertySources.organizationId, createdOrgIds));
    await db.delete(propertyOwners).where(inArray(propertyOwners.organizationId, createdOrgIds));
    await db.delete(properties).where(inArray(properties.organizationId, createdOrgIds));
    await db.delete(files).where(inArray(files.organizationId, createdOrgIds));
    await db.delete(contacts).where(inArray(contacts.organizationId, createdOrgIds));
    await db.delete(pipelineStages).where(inArray(pipelineStages.organizationId, createdOrgIds));
    await db.delete(pipelines).where(inArray(pipelines.organizationId, createdOrgIds));
    await db.delete(organizationInvitations).where(inArray(organizationInvitations.organizationId, createdOrgIds));
    await db.delete(organizationMembers).where(inArray(organizationMembers.organizationId, createdOrgIds));
    await db.delete(roles).where(inArray(roles.organizationId, createdOrgIds));
    await db.delete(organizations).where(inArray(organizations.id, createdOrgIds));
  }

  for (const ns of rlNamespaces) {
    await db.delete(rateLimits).where(like(rateLimits.key, `mediar:rl:${ns}:%`));
  }

  if (createdUserIds.length > 0) {
    await db.delete(users).where(inArray(users.id, createdUserIds));
  }
});

test('P0-01.1: GcsStorageBackend handles private uploads, checksum verification, 404, 503 unavailability, and missing config', async () => {
  // Missing bucket config -> fail closed with 503 STORAGE_NOT_CONFIGURED
  const unconfigured = new GcsStorageBackend({ bucketName: '' });
  assert.equal(unconfigured.isConfigured(), false);
  assert.equal(unconfigured.getHealthStatus().errorCode, 'STORAGE_NOT_CONFIGURED');
  await assert.rejects(
    () =>
      unconfigured.putObject({
        storageKey: `${crypto.randomUUID()}/doc.pdf`,
        buffer: VALID_PDF,
        contentType: 'application/pdf',
      }),
    (err: { statusCode?: number; code?: string }) =>
      err.statusCode === 503 && err.code === 'STORAGE_NOT_CONFIGURED'
  );

  // Stubbed GCS SDK client verifying private save flags & error translation
  const store = new Map<string, { buf: Buffer; options: unknown }>();
  let failReads = false;
  const fakeClient: GcsClientLike = {
    bucket: () => ({
      file: (name: string) => ({
        save: async (buf, opts) => {
          store.set(name, { buf, options: opts });
        },
        exists: async () => {
          if (failReads) throw Object.assign(new Error('GCS network timeout'), { code: 503 });
          return [store.has(name)];
        },
        download: async () => {
          if (failReads) throw Object.assign(new Error('GCS network timeout'), { code: 503 });
          const entry = store.get(name);
          if (!entry) throw Object.assign(new Error('Not found'), { code: 404 });
          return [entry.buf];
        },
        delete: async () => {
          store.delete(name);
        },
      }),
    }),
  };

  const gcs = new GcsStorageBackend({ bucketName: 'mediar-private-test', client: fakeClient });
  assert.equal(gcs.isConfigured(), true);
  assert.equal(gcs.getHealthStatus().authMode, 'adc');

  const key = `${crypto.randomUUID()}/planta.png`;
  const saved = await gcs.putObject({ storageKey: key, buffer: VALID_PNG, contentType: 'image/png' });
  assert.equal(saved.provider, 'gcs');

  const rawOpts = store.get(key)?.options as { resumable?: boolean; validation?: string; metadata?: { cacheControl?: string } };
  assert.equal(rawOpts.resumable, false);
  assert.equal(rawOpts.validation, 'crc32c');
  assert.equal(rawOpts.metadata?.cacheControl, 'private, no-store');

  const downloaded = await gcs.getObject({ storageKey: key, expectedChecksumSha256: saved.checksumSha256 });
  assert.deepEqual(downloaded, VALID_PNG);

  // Checksum mismatch -> 500 STORAGE_INTEGRITY_ERROR
  await assert.rejects(
    () => gcs.getObject({ storageKey: key, expectedChecksumSha256: '0'.repeat(64) }),
    (err: { statusCode?: number; code?: string }) =>
      err.statusCode === 500 && err.code === 'STORAGE_INTEGRITY_ERROR'
  );

  // Missing object -> 404 RESOURCE_NOT_FOUND
  await assert.rejects(
    () => gcs.getObject({ storageKey: `${crypto.randomUUID()}/missing.png` }),
    (err: { statusCode?: number; code?: string }) =>
      err.statusCode === 404 && err.code === 'RESOURCE_NOT_FOUND'
  );

  // GCS unavailable -> 503 STORAGE_UNAVAILABLE
  failReads = true;
  await assert.rejects(
    () => gcs.getObject({ storageKey: key }),
    (err: { statusCode?: number; code?: string }) =>
      err.statusCode === 503 && err.code === 'STORAGE_UNAVAILABLE'
  );
});

test('P0-01.2 & P0-02: Durable storage survives server restart, enforces org/auth/checksum/503, blocks spoofed/malicious uploads, sets safe Content-Disposition, and migrates legacy local files idempotently', async () => {
  const adminA = await createTestUser('st_a');
  const outsider = await createTestUser('st_b');

  const orgA = await provisionOrganization({
    userId: adminA.user.id,
    name: `StorageOrg A ${runId}`,
    slug: `storageorg-a-${runId}`,
  });
  const orgB = await provisionOrganization({
    userId: outsider.user.id,
    name: `StorageOrg B ${runId}`,
    slug: `storageorg-b-${runId}`,
  });
  createdOrgIds.push(orgA.organization.id, orgB.organization.id);

  // 1. Upload valid PDF -> persisted in durable storage (no .private_uploads created)
  const pdfUp = await api<{ data: { id: string; checksumSha256: string } }>('POST', '/api/v1/files/upload', adminA.token, {
    original_name: 'autorizacao-exclusiva.pdf',
    mime_type: 'application/pdf',
    content_base64: VALID_PDF.toString('base64'),
    visibility: 'private',
  });
  assert.equal(pdfUp.status, 201);
  const pdfId = pdfUp.json!.data.id;

  const [pdfDb] = await db.select().from(files).where(eq(files.id, pdfId));
  assert.equal(pdfDb.storageProvider, 'gcs');
  assert.ok(pdfDb.storageKey.startsWith(`${orgA.organization.id}/`));
  assert.equal(await sharedStorage.exists({ storageKey: pdfDb.storageKey }), true);

  // Cross-org access denied
  assert.equal((await api('GET', `/api/v1/files/${pdfId}`, outsider.token)).status, 404);

  // Get signed download URL
  const metaRes = await api<{ data: { downloadUrl: string } }>('GET', `/api/v1/files/${pdfId}`, adminA.token);
  assert.equal(metaRes.status, 200);
  const dlUrl = metaRes.json!.data.downloadUrl;

  // Download returns Content-Disposition: attachment + nosniff + sandbox CSP
  const dlRes = await api('GET', dlUrl, adminA.token);
  assert.equal(dlRes.status, 200);
  assert.match(dlRes.headers.get('content-disposition') ?? '', /^attachment;/);
  assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(dlRes.headers.get('content-security-policy'), "default-src 'none'; sandbox");

  // Simulate server restart: spin up a fresh Express app instance pointing to the same durable storage & DB
  const app2 = createApiApp({
    verifyIdToken: buildTestVerifier(),
    storage: sharedStorage,
    rateLimitConfig: { namespace: `p1_r2_${runId}` },
  });
  rlNamespaces.push(`p1_r2_${runId}`);
  const server2 = await new Promise<http.Server>((resolve) => {
    const s = app2.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const addr2 = server2.address() as { port: number };
    const dlAfterRestart = await api('GET', dlUrl, adminA.token, undefined, {}, `http://127.0.0.1:${addr2.port}`);
    assert.equal(dlAfterRestart.status, 200);
    assert.equal(dlAfterRestart.text, VALID_PDF.toString('ascii'));
  } finally {
    await new Promise<void>((resolve) => server2.close(() => resolve()));
  }

  // Storage unavailable -> 503 STORAGE_UNAVAILABLE
  sharedStorage.setAvailable(false);
  try {
    const outageRes = await api('GET', dlUrl, adminA.token);
    assert.equal(outageRes.status, 503);
  } finally {
    sharedStorage.setAvailable(true);
  }

  // Corrupted file in storage -> 500 STORAGE_INTEGRITY_ERROR
  const originalStored = sharedStorage.objects.get(pdfDb.storageKey)!;
  sharedStorage.objects.set(pdfDb.storageKey, {
    ...originalStored,
    buffer: Buffer.from('corrupted-bytes'),
  });
  assert.equal((await api('GET', dlUrl, adminA.token)).status, 500);
  sharedStorage.objects.set(pdfDb.storageKey, originalStored);

  // Missing file in storage -> 404 RESOURCE_NOT_FOUND
  sharedStorage.objects.delete(pdfDb.storageKey);
  assert.equal((await api('GET', dlUrl, adminA.token)).status, 404);

  // Security validation on API upload (spoofed MIME, HTML disguised as JPEG/TXT/CSV)
  assert.equal(
    (
      await api('POST', '/api/v1/files/upload', adminA.token, {
        original_name: 'fake.jpg',
        mime_type: 'image/jpeg',
        content_base64: Buffer.from('<script>alert(1)</script>').toString('base64'),
      })
    ).status,
    422
  );
  assert.equal(
    (
      await api('POST', '/api/v1/files/upload', adminA.token, {
        original_name: 'xss.txt',
        mime_type: 'text/plain',
        content_base64: Buffer.from('<html><script>alert(1)</script></html>').toString('base64'),
      })
    ).status,
    422
  );
  assert.equal(
    (
      await api('POST', '/api/v1/lead-imports', adminA.token, {
        file_name: 'malicious.csv',
        csv_content: 'title,email\n<script>alert(1)</script>,a@b.com',
        mapping: { title: 'title', email: 'email' },
      })
    ).status,
    422
  );

  // Valid CSV lead import stores CSV in durable GCS storage (not local_private)
  const validImport = await api<{ data: { fileId: string } }>('POST', '/api/v1/lead-imports', adminA.token, {
    file_name: 'leads-validos.csv',
    csv_content: 'title,email,name\nApartamento Centro,comprador@imob.test,Carlos',
    mapping: { title: 'title', email: 'email', name: 'name' },
  });
  assert.equal(validImport.status, 201);
  const [importFileRow] = await db.select().from(files).where(eq(files.id, validImport.json!.data.fileId));
  assert.equal(importFileRow.storageProvider, 'gcs');

  // Legacy local_private migration utility test (non-destructive & idempotent)
  const tmpUploads = await fs.mkdtemp(path.join(os.tmpdir(), 'mediar-legacy-'));
  try {
    const legacyOrgDir = path.join(tmpUploads, orgA.organization.id);
    await fs.mkdir(legacyOrgDir, { recursive: true });
    const legacyKey = `${orgA.organization.id}/${crypto.randomUUID()}-legado.png`;
    const legacyFullPath = path.join(tmpUploads, legacyKey);
    await fs.writeFile(legacyFullPath, VALID_PNG);
    const legacyChecksum = crypto.createHash('sha256').update(VALID_PNG).digest('hex');

    const [legacyRow] = await db
      .insert(files)
      .values({
        organizationId: orgA.organization.id,
        uploadedBy: orgA.member.id,
        storageProvider: 'local_private',
        storageKey: legacyKey,
        originalName: 'legado.png',
        mimeType: 'image/png',
        fileSize: VALID_PNG.byteLength,
        checksumSha256: legacyChecksum,
        visibility: 'private',
      })
      .returning();

    // Dry run should NOT modify DB
    const dryReport = await migrateLocalFilesToGcs({
      sourceDir: tmpUploads,
      storage: sharedStorage,
      organizationId: orgA.organization.id,
      dryRun: true,
    });
    assert.equal(dryReport.migrated, 1);
    const [afterDry] = await db.select().from(files).where(eq(files.id, legacyRow.id));
    assert.equal(afterDry.storageProvider, 'local_private');

    // Real migration uploads, verifies checksum, switches provider to 'gcs', preserves local source
    const migReport = await migrateLocalFilesToGcs({
      sourceDir: tmpUploads,
      storage: sharedStorage,
      organizationId: orgA.organization.id,
    });
    assert.equal(migReport.migrated, 1);
    assert.equal(migReport.failed, 0);
    const [afterMig] = await db.select().from(files).where(eq(files.id, legacyRow.id));
    assert.equal(afterMig.storageProvider, 'gcs');
    assert.equal(await sharedStorage.exists({ storageKey: legacyKey }), true);
    // Non-destructive: local source still exists until explicit operator cleanup
    await fs.access(legacyFullPath);

    // Re-running migration is idempotent (0 scanned / 0 duplicated)
    const rerun = await migrateLocalFilesToGcs({
      sourceDir: tmpUploads,
      storage: sharedStorage,
      organizationId: orgA.organization.id,
    });
    assert.equal(rerun.scanned, 0);
    assert.equal(rerun.migrated, 0);
  } finally {
    await fs.rm(tmpUploads, { recursive: true, force: true });
  }
});

test('P0-03 & P0-04: Strict PATCH /settings validation, 1MB body limit enforcement, and opportunityPatchSchema contract', async () => {
  const admin = await createTestUser('set_adm');
  const prov = await provisionOrganization({
    userId: admin.user.id,
    name: `SettingsOrg ${runId}`,
    slug: `settingsorg-${runId}`,
    seedSampleData: true,
  });
  createdOrgIds.push(prov.organization.id);

  // Valid PATCH /settings
  const validSettings = await api<{ data: Record<string, unknown> }>('PATCH', '/api/v1/settings', admin.token, {
    requirePropertyAuthorizationToPublish: false,
    leadExpirationDays: 45,
    dateFormat: 'dd/MM/yyyy',
  });
  assert.equal(validSettings.status, 200);
  assert.equal(validSettings.json!.data.requirePropertyAuthorizationToPublish, false);
  assert.equal(validSettings.json!.data.leadExpirationDays, 45);
  assert.equal(validSettings.json!.data.currency, 'BRL');

  // Unknown key rejected with 400
  const unknownKeyRes = await api('PATCH', '/api/v1/settings', admin.token, {
    arbitraryInjectedFlag: true,
    status: 'suspended',
  });
  assert.equal(unknownKeyRes.status, 400);

  // Raw prototype pollution payload rejected with 400
  const protoRes = await fetch(`${baseUrl}/api/v1/settings`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${admin.token}`,
      'Content-Type': 'application/json',
    },
    body: '{"__proto__":{"polluted":true}}',
  });
  assert.equal(protoRes.status, 400);

  // Invalid type rejected with 400
  assert.equal(
    (await api('PATCH', '/api/v1/settings', admin.token, { requirePropertyAuthorizationToPublish: 'yes' })).status,
    400
  );

  // Oversized JSON payload > 1MB on PATCH /settings rejected with 413
  const bigPayload = JSON.stringify({ timezone: 'America/Sao_Paulo', bloat: 'x'.repeat(1_200_000) });
  const bigRes = await fetch(`${baseUrl}/api/v1/settings`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${admin.token}`,
      'Content-Type': 'application/json',
    },
    body: bigPayload,
  });
  assert.equal(bigRes.status, 413);

  // P0-04: PATCH /opportunities/:id rejects stage_id and pipeline_id, while POST /move-stage works
  const [opp] = await db
    .select()
    .from(opportunities)
    .where(eq(opportunities.organizationId, prov.organization.id));
  assert.ok(opp);

  const orgStages = await db
    .select()
    .from(pipelineStages)
    .where(eq(pipelineStages.pipelineId, opp.pipelineId));
  const otherOpenStage = orgStages.find((s) => s.id !== opp.stageId && s.stageType === 'open');
  assert.ok(otherOpenStage);

  const patchStageAttempt = await api('PATCH', `/api/v1/opportunities/${opp.id}`, admin.token, {
    stage_id: otherOpenStage.id,
  });
  assert.equal(patchStageAttempt.status, 400);

  const patchPipelineAttempt = await api('PATCH', `/api/v1/opportunities/${opp.id}`, admin.token, {
    pipeline_id: opp.pipelineId,
  });
  assert.equal(patchPipelineAttempt.status, 400);

  // Confirm DB stage did not mutate
  const [oppAfterRejectedPatch] = await db.select().from(opportunities).where(eq(opportunities.id, opp.id));
  assert.equal(oppAfterRejectedPatch.stageId, opp.stageId);

  // Legitimate PATCH title works
  const validOppPatch = await api('PATCH', `/api/v1/opportunities/${opp.id}`, admin.token, {
    title: 'Oportunidade Atualizada Fase 1',
  });
  assert.equal(validOppPatch.status, 200);

  // Dedicated move-stage works and persists
  const moveRes = await api('POST', `/api/v1/opportunities/${opp.id}/move-stage`, admin.token, {
    stage_id: otherOpenStage.id,
    notes: 'Avanço validado',
  });
  assert.equal(moveRes.status, 200);
  const [oppAfterMove] = await db.select().from(opportunities).where(eq(opportunities.id, opp.id));
  assert.equal(oppAfterMove.stageId, otherOpenStage.id);
});

test('P0-05: POST /api/v1/organizations enforces user-scoped idempotency on sequential replay, concurrent race, payload conflict, and cross-user isolation', async () => {
  const userA = await createTestUser('idem_a');
  const userB = await createTestUser('idem_b');

  // Missing Idempotency-Key -> 400
  const missingKey = await api('POST', '/api/v1/organizations', userA.token, {
    name: `Sem Chave ${runId}`,
  });
  assert.equal(missingKey.status, 400);

  // Sequential replay with same key & body -> single organization created, consistent 201 response
  const key1 = `org-create-${runId}-1`;
  const payload1 = { name: `Imobiliaria Unica ${runId}`, seed_sample_data: false };
  const first = await api<{ data: { id: string; name: string } }>('POST', '/api/v1/organizations', userA.token, payload1, {
    'Idempotency-Key': key1,
  });
  assert.equal(first.status, 201);
  const createdOrgId = first.json!.data.id;

  const second = await api<{ data: { id: string; name: string } }>('POST', '/api/v1/organizations', userA.token, payload1, {
    'Idempotency-Key': key1,
  });
  assert.equal(second.status, 201);
  assert.equal(second.json!.data.id, createdOrgId);

  // Same key with different payload -> 409 IDEMPOTENCY_CONFLICT
  const conflictPayload = await api(
    'POST',
    '/api/v1/organizations',
    userA.token,
    { name: `Outro Nome ${runId}`, seed_sample_data: false },
    { 'Idempotency-Key': key1 }
  );
  assert.equal(conflictPayload.status, 409);

  // Concurrent requests with the same Idempotency-Key -> exactly 1 org created
  const concurrentKey = `org-race-${runId}`;
  const racePayload = { name: `Corrida Segura ${runId}`, seed_sample_data: false };
  const [r1, r2] = await Promise.all([
    api<{ data: { id: string } }>('POST', '/api/v1/organizations', userA.token, racePayload, {
      'Idempotency-Key': concurrentKey,
    }),
    api<{ data: { id: string } }>('POST', '/api/v1/organizations', userA.token, racePayload, {
      'Idempotency-Key': concurrentKey,
    }),
  ]);
  const statuses = [r1.status, r2.status].sort((a, b) => a - b);
  assert.ok(
    (statuses[0] === 201 && statuses[1] === 409) || (statuses[0] === 201 && statuses[1] === 201),
    `Unexpected concurrent statuses: ${statuses.join(', ')}`
  );

  const raceRows = await db
    .select()
    .from(organizations)
    .where(eq(organizations.name, racePayload.name));
  assert.equal(raceRows.length, 1);

  // Retry after concurrent race returns identical 201 replay
  const retryAfterRace = await api<{ data: { id: string } }>(
    'POST',
    '/api/v1/organizations',
    userA.token,
    racePayload,
    { 'Idempotency-Key': concurrentKey }
  );
  assert.equal(retryAfterRace.status, 201);
  assert.equal(retryAfterRace.json!.data.id, raceRows[0].id);

  // Different Idempotency-Key creates a second distinct org
  const key2 = `org-create-${runId}-2`;
  const secondOrg = await api<{ data: { id: string } }>(
    'POST',
    '/api/v1/organizations',
    userA.token,
    { name: `Segunda Filial ${runId}`, seed_sample_data: false },
    { 'Idempotency-Key': key2 }
  );
  assert.equal(secondOrg.status, 201);
  assert.notEqual(secondOrg.json!.data.id, createdOrgId);

  // Same key used by User B -> isolated, creates User B's own organization
  const userBOrg = await api<{ data: { id: string } }>(
    'POST',
    '/api/v1/organizations',
    userB.token,
    payload1,
    { 'Idempotency-Key': key1 }
  );
  assert.equal(userBOrg.status, 201);
  assert.notEqual(userBOrg.json!.data.id, createdOrgId);

  // Retry after a failed/aborted previous attempt reclaims the key cleanly and creates 1 org
  const retryFailedKey = `org-failed-${runId}`;
  const retryFailedPayload = { name: `Recuperada Pos Falha ${runId}`, seed_sample_data: false };
  const bodyCanon = JSON.stringify({
    body: { name: retryFailedPayload.name, seed_sample_data: false },
    path: 'POST:/api/v1/organizations',
  });
  const reqHash = crypto.createHash('sha256').update(bodyCanon).digest('hex');
  await db.insert(idempotencyKeys).values({
    organizationId: null,
    userId: userB.user.id,
    scope: 'user',
    idempotencyKey: retryFailedKey,
    requestHash: reqHash,
    status: 'failed',
    createdAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
  });
  const recovered = await api<{ data: { id: string } }>(
    'POST',
    '/api/v1/organizations',
    userB.token,
    retryFailedPayload,
    { 'Idempotency-Key': retryFailedKey }
  );
  assert.equal(recovered.status, 201);
  const recoveredReplay = await api<{ data: { id: string } }>(
    'POST',
    '/api/v1/organizations',
    userB.token,
    retryFailedPayload,
    { 'Idempotency-Key': retryFailedKey }
  );
  assert.equal(recoveredReplay.status, 201);
  assert.equal(recoveredReplay.json!.data.id, recovered.json!.data.id);
});

test('P0-06: Strict CSP header (no wildcard) and distributed PostgreSQL rate limiting across two independent app instances', async () => {
  const user = await createTestUser('rl_user');
  const sharedNs = `dist_${runId}`;
  rlNamespaces.push(sharedNs);

  const appA = createApiApp({
    verifyIdToken: buildTestVerifier(),
    storage: sharedStorage,
    rateLimitConfig: {
      namespace: sharedNs,
      generalMax: 100,
      orgCreateMax: 3,
      orgCreateWindowMs: 60_000,
      invitationCreateMax: 2,
      invitationCreateWindowMs: 60_000,
    },
  });
  const appB = createApiApp({
    verifyIdToken: buildTestVerifier(),
    storage: sharedStorage,
    rateLimitConfig: {
      namespace: sharedNs,
      generalMax: 100,
      orgCreateMax: 3,
      orgCreateWindowMs: 60_000,
      invitationCreateMax: 2,
      invitationCreateWindowMs: 60_000,
    },
  });

  const sA = await new Promise<http.Server>((resolve) => {
    const s = appA.listen(0, '127.0.0.1', () => resolve(s));
  });
  const sB = await new Promise<http.Server>((resolve) => {
    const s = appB.listen(0, '127.0.0.1', () => resolve(s));
  });

  try {
    const urlA = `http://127.0.0.1:${(sA.address() as { port: number }).port}`;
    const urlB = `http://127.0.0.1:${(sB.address() as { port: number }).port}`;

    // Verify CSP header
    const healthRes = await api('GET', '/api/health', '', undefined, {}, urlA);
    assert.equal(healthRes.status, 200);
    const csp = healthRes.headers.get('content-security-policy') ?? '';
    assert.ok(csp.includes("default-src 'self'"), `Missing default-src 'self' in CSP: ${csp}`);
    assert.ok(csp.includes("object-src 'none'"), `Missing object-src 'none' in CSP: ${csp}`);
    assert.ok(csp.includes('https://identitytoolkit.googleapis.com'), 'Missing Firebase Auth connect-src in CSP');
    assert.ok(csp.includes('https://fonts.googleapis.com'), 'Missing Google Fonts style-src in CSP');
    assert.ok(!/[\s;]\*(?:[\s;]|$)/.test(csp), `CSP must not contain wildcard *: ${csp}`);

    // Distributed rate limiting across Instance A & Instance B (limit = 3)
    const c1 = await api(
      'POST',
      '/api/v1/organizations',
      user.token,
      { name: `Dist1 ${runId}` },
      { 'Idempotency-Key': `dist-k1-${runId}` },
      urlA
    );
    assert.equal(c1.status, 201);

    const c2 = await api(
      'POST',
      '/api/v1/organizations',
      user.token,
      { name: `Dist2 ${runId}` },
      { 'Idempotency-Key': `dist-k2-${runId}` },
      urlB
    );
    assert.equal(c2.status, 201);

    const c3 = await api(
      'POST',
      '/api/v1/organizations',
      user.token,
      { name: `Dist3 ${runId}` },
      { 'Idempotency-Key': `dist-k3-${runId}` },
      urlA
    );
    assert.equal(c3.status, 201);

    // 4th call on Instance B MUST be blocked with 429 because counter is shared in PostgreSQL rate_limits
    const c4Blocked = await api(
      'POST',
      '/api/v1/organizations',
      user.token,
      { name: `Dist4 ${runId}` },
      { 'Idempotency-Key': `dist-k4-${runId}` },
      urlB
    );
    assert.equal(c4Blocked.status, 429);

    // Verify counter was persisted in rate_limits table
    const persistedCounters = await db
      .select()
      .from(rateLimits)
      .where(like(rateLimits.key, `mediar:rl:${sharedNs}:orgCreate:%`));
    assert.equal(persistedCounters.length, 1);
    assert.ok(persistedCounters[0].hits >= 4);

    // Verify invitation creation endpoint also enforces its own strict distributed limiter across A & B (max=2)
    const orgId = (c1.json as { data: { id: string } }).data.id;
    const switchOk = await api('POST', `/api/v1/organizations/${orgId}/switch`, user.token, undefined, {}, urlA);
    assert.equal(switchOk.status, 200);

    const inv1 = await api(
      'POST',
      `/api/v1/organizations/${orgId}/invitations`,
      user.token,
      { email: `convite1-${runId}@test.dev`, role_id: crypto.randomUUID() },
      {},
      urlA
    );
    assert.equal(inv1.status, 422);

    const inv2 = await api(
      'POST',
      `/api/v1/organizations/${orgId}/invitations`,
      user.token,
      { email: `convite2-${runId}@test.dev`, role_id: crypto.randomUUID() },
      {},
      urlB
    );
    assert.equal(inv2.status, 422);

    const inv3Blocked = await api(
      'POST',
      `/api/v1/organizations/${orgId}/invitations`,
      user.token,
      { email: `convite3-${runId}@test.dev`, role_id: crypto.randomUUID() },
      {},
      urlA
    );
    assert.equal(inv3Blocked.status, 429);
  } finally {
    await Promise.all([
      new Promise<void>((resolve) => sA.close(() => resolve())),
      new Promise<void>((resolve) => sB.close(() => resolve())),
    ]);
  }
});