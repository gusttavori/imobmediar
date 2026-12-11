import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
} from '@aws-sdk/client-s3';
import {
  createStorageBackendRegistry,
  FilebaseStorageBackend,
  GcsStorageBackend,
  getStorageBackend,
  getStorageBackendForProvider,
  type GcsClientLike,
  type S3ClientLike,
} from './storage.ts';

const SAMPLE_PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'ascii');

test('FilebaseStorageBackend: fails closed when credentials or bucket are missing', async () => {
  const unconfigured = new FilebaseStorageBackend({
    bucketName: '',
    accessKeyId: '',
    secretAccessKey: '',
  });

  assert.equal(unconfigured.providerName, 'filebase');
  assert.equal(unconfigured.isConfigured(), false);
  assert.deepEqual(unconfigured.getHealthStatus(), {
    provider: 'filebase',
    configured: false,
    bucketName: null,
    authMode: 'unconfigured',
    errorCode: 'STORAGE_NOT_CONFIGURED',
  });

  await assert.rejects(
    () =>
      unconfigured.putObject({
        storageKey: `${crypto.randomUUID()}/contrato.pdf`,
        buffer: SAMPLE_PDF,
        contentType: 'application/pdf',
      }),
    (err: { statusCode?: number; code?: string }) =>
      err.statusCode === 503 && err.code === 'STORAGE_NOT_CONFIGURED'
  );
});

test('FilebaseStorageBackend: enforces key validation, private upload, SHA-256 verification, 404, 503, exists and delete', async () => {
  const store = new Map<
    string,
    {
      body: Buffer;
      contentType?: string;
      cacheControl?: string;
      metadata?: Record<string, string>;
    }
  >();
  let simulateOutage = false;

  const mockS3Client: S3ClientLike = {
    async send(command: unknown) {
      if (simulateOutage) {
        throw Object.assign(new Error('Filebase connection reset'), {
          name: 'ServiceUnavailable',
          $metadata: { httpStatusCode: 503 },
        });
      }

      if (command instanceof PutObjectCommand) {
        const input = command.input;
        assert.equal(input.Bucket, 'mediar-files');
        const key = input.Key!;
        const body = Buffer.from(input.Body as Uint8Array);
        store.set(key, {
          body,
          contentType: input.ContentType,
          cacheControl: input.CacheControl,
          metadata: input.Metadata,
        });
        return { ETag: '"mock-etag-1"', $metadata: { httpStatusCode: 200 } };
      }

      if (command instanceof GetObjectCommand) {
        const key = command.input.Key!;
        const entry = store.get(key);
        if (!entry) {
          throw Object.assign(new Error('The specified key does not exist.'), {
            name: 'NoSuchKey',
            $metadata: { httpStatusCode: 404 },
          });
        }
        return {
          $metadata: { httpStatusCode: 200 },
          Body: {
            transformToByteArray: async () => new Uint8Array(entry.body),
          },
        };
      }

      if (command instanceof HeadObjectCommand) {
        const key = command.input.Key!;
        if (!store.has(key)) {
          throw Object.assign(new Error('Not Found'), {
            name: 'NotFound',
            $metadata: { httpStatusCode: 404 },
          });
        }
        return { $metadata: { httpStatusCode: 200 } };
      }

      if (command instanceof DeleteObjectCommand) {
        const key = command.input.Key!;
        store.delete(key);
        return { $metadata: { httpStatusCode: 204 } };
      }

      throw new Error('Unexpected S3 command');
    },
  };

  const filebase = new FilebaseStorageBackend({
    endpoint: 'https://s3.filebase.io',
    region: 'us-east-1',
    bucketName: 'mediar-files',
    accessKeyId: 'test-access-key',
    secretAccessKey: 'test-secret-key',
    client: mockS3Client,
  });

  assert.equal(filebase.isConfigured(), true);
  assert.deepEqual(filebase.getHealthStatus(), {
    provider: 'filebase',
    configured: true,
    bucketName: 'mediar-files',
    authMode: 's3-credentials',
  });

  // Reject path traversal & unprefixed keys
  await assert.rejects(
    () =>
      filebase.putObject({
        storageKey: '../escape/file.pdf',
        buffer: SAMPLE_PDF,
        contentType: 'application/pdf',
      }),
    (err: { statusCode?: number; code?: string }) =>
      err.statusCode === 400 && err.code === 'VALIDATION_ERROR'
  );

  const key = `${crypto.randomUUID()}/proposta.pdf`;
  const putRes = await filebase.putObject({
    storageKey: key,
    buffer: SAMPLE_PDF,
    contentType: 'application/pdf',
    metadata: { organizationId: 'org-1' },
  });

  assert.equal(putRes.provider, 'filebase');
  assert.equal(putRes.storageKey, key);
  assert.equal(putRes.size, SAMPLE_PDF.byteLength);
  assert.equal(putRes.checksumSha256.length, 64);

  const rawSaved = store.get(key)!;
  assert.equal(rawSaved.cacheControl, 'private, no-store');
  assert.equal(rawSaved.contentType, 'application/pdf');
  assert.equal(rawSaved.metadata?.sha256, putRes.checksumSha256);
  assert.equal(rawSaved.metadata?.organizationId, 'org-1');

  assert.equal(await filebase.exists({ storageKey: key }), true);
  assert.equal(await filebase.exists({ storageKey: `${crypto.randomUUID()}/nao-existe.pdf` }), false);

  const downloaded = await filebase.getObject({
    storageKey: key,
    expectedChecksumSha256: putRes.checksumSha256,
  });
  assert.deepEqual(downloaded, SAMPLE_PDF);

  // Checksum mismatch -> 500 STORAGE_INTEGRITY_ERROR
  await assert.rejects(
    () =>
      filebase.getObject({
        storageKey: key,
        expectedChecksumSha256: 'f'.repeat(64),
      }),
    (err: { statusCode?: number; code?: string }) =>
      err.statusCode === 500 && err.code === 'STORAGE_INTEGRITY_ERROR'
  );

  // Missing object -> 404 RESOURCE_NOT_FOUND
  await assert.rejects(
    () => filebase.getObject({ storageKey: `${crypto.randomUUID()}/inexistente.pdf` }),
    (err: { statusCode?: number; code?: string }) =>
      err.statusCode === 404 && err.code === 'RESOURCE_NOT_FOUND'
  );

  // Outage -> 503 STORAGE_UNAVAILABLE
  simulateOutage = true;
  await assert.rejects(
    () => filebase.getObject({ storageKey: key }),
    (err: { statusCode?: number; code?: string }) =>
      err.statusCode === 503 && err.code === 'STORAGE_UNAVAILABLE'
  );
  simulateOutage = false;

  // Delete object + idempotent second delete
  await filebase.deleteObject({ storageKey: key });
  assert.equal(await filebase.exists({ storageKey: key }), false);
  await filebase.deleteObject({ storageKey: key });
});

test('Multi-provider registry resolves primary and historical providers without silent fallback', () => {
  const mockS3: S3ClientLike = {
    async send() {
      return { $metadata: { httpStatusCode: 200 } };
    },
  };
  const mockGcs: GcsClientLike = {
    bucket: () => ({
      file: () => ({
        save: async () => undefined,
        download: async () => [Buffer.alloc(0)],
        exists: async () => [false],
        delete: async () => undefined,
      }),
    }),
  };

  const filebase = new FilebaseStorageBackend({
    bucketName: 'mediar-files',
    accessKeyId: 'ak',
    secretAccessKey: 'sk',
    client: mockS3,
  });
  const gcs = new GcsStorageBackend({
    bucketName: 'legacy-gcs-bucket',
    client: mockGcs,
  });

  const registry = createStorageBackendRegistry({
    primary: filebase,
    extraBackends: [gcs],
  });

  const fakeReq = {
    app: {
      locals: {
        storage: registry.primary,
        storageBackends: registry.backends,
      },
    },
  };

  assert.equal(getStorageBackend(fakeReq), filebase);
  assert.equal(getStorageBackendForProvider(fakeReq, 'filebase'), filebase);
  assert.equal(getStorageBackendForProvider(fakeReq, 'gcs'), gcs);

  // Unknown or unconfigured provider MUST NOT silently fall back to primary
  assert.throws(
    () => getStorageBackendForProvider(fakeReq, 'local_private'),
    (err: { statusCode?: number; code?: string }) =>
      err.statusCode === 503 && err.code === 'STORAGE_UNAVAILABLE'
  );
});