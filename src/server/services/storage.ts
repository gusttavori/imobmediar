import crypto from 'node:crypto';
import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Storage } from '@google-cloud/storage';
import { DomainRuleError } from '../../lib/domain-rules.ts';

export interface PutObjectParams {
  storageKey: string;
  buffer: Buffer;
  contentType: string;
  metadata?: Record<string, string>;
}

export interface StoredObjectResult {
  provider: string;
  storageKey: string;
  size: number;
  checksumSha256: string;
}

export interface StorageHealthStatus {
  provider: string;
  configured: boolean;
  bucketName: string | null;
  authMode: 'adc' | 's3-credentials' | 'unconfigured' | 'test';
  errorCode?: string;
}

export interface StorageBackend {
  readonly providerName: string;
  isConfigured(): boolean;
  getHealthStatus(): StorageHealthStatus;
  putObject(params: PutObjectParams): Promise<StoredObjectResult>;
  getObject(params: { storageKey: string; expectedChecksumSha256?: string | null }): Promise<Buffer>;
  exists(params: { storageKey: string }): Promise<boolean>;
  deleteObject?(params: { storageKey: string }): Promise<void>;
}

export type StorageBackendRegistry = ReadonlyMap<string, StorageBackend>;

export interface StorageRequestLike {
  app?: {
    locals?: {
      storage?: StorageBackend;
      storageBackends?: StorageBackendRegistry;
    };
  };
}

const ORG_PREFIXED_KEY_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^/\\]+$/i;

export function assertValidStorageKey(storageKey: string): string {
  const normalized = storageKey.trim();
  if (
    !normalized ||
    normalized.startsWith('/') ||
    normalized.includes('..') ||
    normalized.includes('\\') ||
    !ORG_PREFIXED_KEY_REGEX.test(normalized)
  ) {
    throw new DomainRuleError(400, 'VALIDATION_ERROR', 'Chave de armazenamento inválida.');
  }
  return normalized;
}

export function sha256Hex(buffer: Buffer): string {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

// ============================================================================
// Google Cloud Storage (GCS) Backend (preserved for historical reads/migration)
// ============================================================================

export interface GcsFileLike {
  save(
    data: Buffer,
    options?: {
      resumable?: boolean;
      validation?: string | boolean;
      metadata?: {
        contentType?: string;
        cacheControl?: string;
        metadata?: Record<string, string>;
      };
    }
  ): Promise<void>;
  download(): Promise<[Buffer]>;
  exists(): Promise<[boolean]>;
  delete(options?: { ignoreNotFound?: boolean }): Promise<unknown>;
}

export interface GcsBucketLike {
  file(name: string): GcsFileLike;
}

export interface GcsClientLike {
  bucket(name: string): GcsBucketLike;
}

export class GcsStorageBackend implements StorageBackend {
  readonly providerName = 'gcs';
  private readonly bucketName: string | null;
  private readonly client: GcsClientLike | null;

  constructor(options: { bucketName?: string | null; client?: GcsClientLike } = {}) {
    const rawBucket = options.bucketName !== undefined ? options.bucketName : process.env.GCS_BUCKET_NAME;
    const trimmed = rawBucket?.trim() ?? '';
    this.bucketName = trimmed.length > 0 ? trimmed : null;

    if (options.client) {
      this.client = options.client;
    } else if (this.bucketName) {
      // Application Default Credentials (ADC) — never embed JSON keys in source
      this.client = new Storage() as unknown as GcsClientLike;
    } else {
      this.client = null;
    }
  }

  isConfigured(): boolean {
    return Boolean(this.bucketName && this.client);
  }

  getHealthStatus(): StorageHealthStatus {
    if (!this.isConfigured()) {
      return {
        provider: this.providerName,
        configured: false,
        bucketName: null,
        authMode: 'unconfigured',
        errorCode: 'STORAGE_NOT_CONFIGURED',
      };
    }
    return {
      provider: this.providerName,
      configured: true,
      bucketName: this.bucketName,
      authMode: 'adc',
    };
  }

  private getBucket(): GcsBucketLike {
    if (!this.bucketName || !this.client) {
      throw new DomainRuleError(
        503,
        'STORAGE_NOT_CONFIGURED',
        'Armazenamento em Google Cloud Storage não configurado (defina GCS_BUCKET_NAME e credenciais ADC).'
      );
    }
    return this.client.bucket(this.bucketName);
  }

  private mapStorageError(err: unknown, operation: string): DomainRuleError {
    if (err instanceof DomainRuleError) {
      return err;
    }
    const statusCode = (err as { code?: number | string })?.code;
    if (statusCode === 404 || statusCode === 'ENOENT') {
      return new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Objeto não encontrado no armazenamento.');
    }
    console.error(`[storage:gcs] Falha durante ${operation}:`, {
      code: statusCode ?? 'UNKNOWN',
      message: err instanceof Error ? err.message : 'Erro desconhecido',
    });
    return new DomainRuleError(
      503,
      'STORAGE_UNAVAILABLE',
      'Serviço de armazenamento temporariamente indisponível.'
    );
  }

  async putObject(params: PutObjectParams): Promise<StoredObjectResult> {
    const key = assertValidStorageKey(params.storageKey);
    const bucket = this.getBucket();
    const checksum = sha256Hex(params.buffer);

    try {
      await bucket.file(key).save(params.buffer, {
        resumable: false,
        validation: 'crc32c',
        metadata: {
          contentType: params.contentType,
          cacheControl: 'private, no-store',
          metadata: {
            ...(params.metadata ?? {}),
            sha256: checksum,
          },
        },
      });
      return {
        provider: this.providerName,
        storageKey: key,
        size: params.buffer.byteLength,
        checksumSha256: checksum,
      };
    } catch (err) {
      throw this.mapStorageError(err, 'putObject');
    }
  }

  async getObject(params: { storageKey: string; expectedChecksumSha256?: string | null }): Promise<Buffer> {
    const key = assertValidStorageKey(params.storageKey);
    const bucket = this.getBucket();

    try {
      const [exists] = await bucket.file(key).exists();
      if (!exists) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Arquivo não encontrado no Google Cloud Storage.');
      }
      const [buffer] = await bucket.file(key).download();
      if (params.expectedChecksumSha256) {
        const actual = sha256Hex(buffer);
        if (actual !== params.expectedChecksumSha256) {
          throw new DomainRuleError(
            500,
            'STORAGE_INTEGRITY_ERROR',
            'Falha na verificação de integridade (checksum SHA-256) do arquivo.'
          );
        }
      }
      return buffer;
    } catch (err) {
      throw this.mapStorageError(err, 'getObject');
    }
  }

  async exists(params: { storageKey: string }): Promise<boolean> {
    const key = assertValidStorageKey(params.storageKey);
    const bucket = this.getBucket();
    try {
      const [found] = await bucket.file(key).exists();
      return Boolean(found);
    } catch (err) {
      throw this.mapStorageError(err, 'exists');
    }
  }

  async deleteObject(params: { storageKey: string }): Promise<void> {
    const key = assertValidStorageKey(params.storageKey);
    const bucket = this.getBucket();
    try {
      await bucket.file(key).delete({ ignoreNotFound: true });
    } catch (err) {
      throw this.mapStorageError(err, 'deleteObject');
    }
  }
}

// ============================================================================
// Filebase (S3-compatible) Storage Backend
// ============================================================================

export interface S3BodyLike {
  transformToByteArray?: () => Promise<Uint8Array>;
  [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array | Buffer | string>;
}

export interface S3ClientLike {
  send(command: unknown): Promise<{
    ETag?: string;
    Body?: S3BodyLike;
    $metadata?: { httpStatusCode?: number };
  }>;
}

export interface FilebaseBackendOptions {
  endpoint?: string | null;
  region?: string | null;
  bucketName?: string | null;
  accessKeyId?: string | null;
  secretAccessKey?: string | null;
  client?: S3ClientLike;
}

const DEFAULT_FILEBASE_ENDPOINT = 'https://s3.filebase.io';
const DEFAULT_FILEBASE_REGION = 'us-east-1';

function isS3NotFoundError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    return false;
  }
  const candidate = err as {
    name?: string;
    code?: number | string;
    Code?: string;
    $metadata?: { httpStatusCode?: number };
  };
  return (
    candidate.name === 'NotFound' ||
    candidate.name === 'NoSuchKey' ||
    candidate.Code === 'NoSuchKey' ||
    candidate.Code === 'NotFound' ||
    candidate.code === 404 ||
    candidate.code === 'ENOENT' ||
    candidate.$metadata?.httpStatusCode === 404
  );
}

async function readS3BodyToBuffer(body: S3BodyLike | undefined): Promise<Buffer> {
  if (!body) {
    throw new DomainRuleError(503, 'STORAGE_UNAVAILABLE', 'Resposta vazia recebida do armazenamento Filebase.');
  }
  if (typeof body.transformToByteArray === 'function') {
    const bytes = await body.transformToByteArray();
    return Buffer.from(bytes);
  }
  if (typeof body[Symbol.asyncIterator] === 'function') {
    const chunks: Buffer[] = [];
    for await (const chunk of body as AsyncIterable<Uint8Array | Buffer | string>) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks);
  }
  throw new DomainRuleError(503, 'STORAGE_UNAVAILABLE', 'Formato de stream inválido recebido do Filebase.');
}

export class FilebaseStorageBackend implements StorageBackend {
  readonly providerName = 'filebase';
  private readonly endpoint: string;
  private readonly region: string;
  private readonly bucketName: string | null;
  private readonly client: S3ClientLike | null;

  constructor(options: FilebaseBackendOptions = {}) {
    const rawEndpoint = options.endpoint !== undefined ? options.endpoint : process.env.S3_ENDPOINT;
    const rawRegion = options.region !== undefined ? options.region : process.env.S3_REGION;
    const rawBucket = options.bucketName !== undefined ? options.bucketName : process.env.S3_BUCKET_NAME;
    const rawAccessKey = options.accessKeyId !== undefined ? options.accessKeyId : process.env.S3_ACCESS_KEY_ID;
    const rawSecretKey =
      options.secretAccessKey !== undefined ? options.secretAccessKey : process.env.S3_SECRET_ACCESS_KEY;

    const trimmedEndpoint = rawEndpoint?.trim() ?? '';
    const trimmedRegion = rawRegion?.trim() ?? '';
    const trimmedBucket = rawBucket?.trim() ?? '';
    const trimmedAccessKey = rawAccessKey?.trim() ?? '';
    const trimmedSecretKey = rawSecretKey?.trim() ?? '';

    this.endpoint = trimmedEndpoint.length > 0 ? trimmedEndpoint : DEFAULT_FILEBASE_ENDPOINT;
    this.region = trimmedRegion.length > 0 ? trimmedRegion : DEFAULT_FILEBASE_REGION;
    this.bucketName = trimmedBucket.length > 0 ? trimmedBucket : null;

    if (options.client && this.bucketName) {
      this.client = options.client;
    } else if (this.bucketName && trimmedAccessKey.length > 0 && trimmedSecretKey.length > 0) {
      this.client = new S3Client({
        endpoint: this.endpoint,
        region: this.region,
        forcePathStyle: true,
        credentials: {
          accessKeyId: trimmedAccessKey,
          secretAccessKey: trimmedSecretKey,
        },
      }) as unknown as S3ClientLike;
    } else {
      this.client = null;
    }
  }

  isConfigured(): boolean {
    return Boolean(this.bucketName && this.client);
  }

  getHealthStatus(): StorageHealthStatus {
    if (!this.isConfigured()) {
      return {
        provider: this.providerName,
        configured: false,
        bucketName: null,
        authMode: 'unconfigured',
        errorCode: 'STORAGE_NOT_CONFIGURED',
      };
    }
    return {
      provider: this.providerName,
      configured: true,
      bucketName: this.bucketName,
      authMode: 's3-credentials',
    };
  }

  private getConfiguredContext(): { bucketName: string; client: S3ClientLike } {
    if (!this.bucketName || !this.client) {
      throw new DomainRuleError(
        503,
        'STORAGE_NOT_CONFIGURED',
        'Armazenamento Filebase S3 não configurado (defina S3_BUCKET_NAME, S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY).'
      );
    }
    return { bucketName: this.bucketName, client: this.client };
  }

  private mapStorageError(err: unknown, operation: string): DomainRuleError {
    if (err instanceof DomainRuleError) {
      return err;
    }
    if (isS3NotFoundError(err)) {
      return new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Objeto não encontrado no armazenamento Filebase.');
    }
    const candidate = err as {
      name?: string;
      code?: number | string;
      $metadata?: { httpStatusCode?: number };
    };
    console.error(`[storage:filebase] Falha durante ${operation}:`, {
      name: candidate?.name ?? 'Error',
      code: candidate?.code ?? candidate?.$metadata?.httpStatusCode ?? 'UNKNOWN',
      message: err instanceof Error ? err.message : 'Erro desconhecido',
    });
    return new DomainRuleError(
      503,
      'STORAGE_UNAVAILABLE',
      'Serviço de armazenamento temporariamente indisponível.'
    );
  }

  async putObject(params: PutObjectParams): Promise<StoredObjectResult> {
    const key = assertValidStorageKey(params.storageKey);
    const { bucketName, client } = this.getConfiguredContext();
    const checksum = sha256Hex(params.buffer);

    try {
      const response = await client.send(
        new PutObjectCommand({
          Bucket: bucketName,
          Key: key,
          Body: params.buffer,
          ContentLength: params.buffer.byteLength,
          ContentType: params.contentType,
          CacheControl: 'private, no-store',
          Metadata: {
            ...(params.metadata ?? {}),
            sha256: checksum,
          },
        })
      );

      const status = response?.$metadata?.httpStatusCode;
      if (status !== undefined && (status < 200 || status >= 300)) {
        throw new DomainRuleError(
          503,
          'STORAGE_UNAVAILABLE',
          'Filebase não confirmou a gravação do objeto.'
        );
      }

      return {
        provider: this.providerName,
        storageKey: key,
        size: params.buffer.byteLength,
        checksumSha256: checksum,
      };
    } catch (err) {
      throw this.mapStorageError(err, 'putObject');
    }
  }

  async getObject(params: { storageKey: string; expectedChecksumSha256?: string | null }): Promise<Buffer> {
    const key = assertValidStorageKey(params.storageKey);
    const { bucketName, client } = this.getConfiguredContext();

    try {
      const response = await client.send(
        new GetObjectCommand({
          Bucket: bucketName,
          Key: key,
        })
      );
      const buffer = await readS3BodyToBuffer(response.Body);
      if (params.expectedChecksumSha256) {
        const actual = sha256Hex(buffer);
        if (actual !== params.expectedChecksumSha256) {
          throw new DomainRuleError(
            500,
            'STORAGE_INTEGRITY_ERROR',
            'Falha na verificação de integridade (checksum SHA-256) do arquivo.'
          );
        }
      }
      return buffer;
    } catch (err) {
      throw this.mapStorageError(err, 'getObject');
    }
  }

  async exists(params: { storageKey: string }): Promise<boolean> {
    const key = assertValidStorageKey(params.storageKey);
    const { bucketName, client } = this.getConfiguredContext();

    try {
      await client.send(
        new HeadObjectCommand({
          Bucket: bucketName,
          Key: key,
        })
      );
      return true;
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return false;
      }
      throw this.mapStorageError(err, 'exists');
    }
  }

  async deleteObject(params: { storageKey: string }): Promise<void> {
    const key = assertValidStorageKey(params.storageKey);
    const { bucketName, client } = this.getConfiguredContext();

    try {
      await client.send(
        new DeleteObjectCommand({
          Bucket: bucketName,
          Key: key,
        })
      );
    } catch (err) {
      if (isS3NotFoundError(err)) {
        return;
      }
      throw this.mapStorageError(err, 'deleteObject');
    }
  }
}

// ============================================================================
// Factories & Multi-Provider Registry
// ============================================================================

export function createGcsStorageBackend(): StorageBackend {
  return new GcsStorageBackend();
}

export function createFilebaseStorageBackend(): StorageBackend {
  return new FilebaseStorageBackend();
}

export function createPrimaryStorageBackend(): StorageBackend {
  const configuredProvider = process.env.FILE_STORAGE_PROVIDER?.trim().toLowerCase();
  if (configuredProvider === 'gcs') {
    return createGcsStorageBackend();
  }
  return createFilebaseStorageBackend();
}

export function createStorageBackendRegistry(options: {
  primary?: StorageBackend;
  extraBackends?: StorageBackend[];
} = {}): {
  primary: StorageBackend;
  backends: StorageBackendRegistry;
} {
  const primary = options.primary ?? createPrimaryStorageBackend();
  const map = new Map<string, StorageBackend>();

  map.set(primary.providerName, primary);

  const candidates: StorageBackend[] = options.extraBackends ?? [
    primary.providerName === 'filebase' ? primary : createFilebaseStorageBackend(),
    primary.providerName === 'gcs' ? primary : createGcsStorageBackend(),
  ];

  for (const backend of candidates) {
    if (!map.has(backend.providerName) && backend.isConfigured()) {
      map.set(backend.providerName, backend);
    }
  }

  return { primary, backends: map };
}

const defaultStorageState = createStorageBackendRegistry();

export function getStorageBackend(req?: StorageRequestLike): StorageBackend {
  return req?.app?.locals?.storage ?? defaultStorageState.primary;
}

export function getStorageBackendForProvider(
  req: StorageRequestLike | undefined,
  providerName: string
): StorageBackend {
  const normalizedProvider = providerName.trim().toLowerCase();
  if (!normalizedProvider) {
    throw new DomainRuleError(
      503,
      'STORAGE_NOT_CONFIGURED',
      'Provedor de armazenamento do arquivo não identificado.'
    );
  }

  const registry = req?.app?.locals?.storageBackends;
  if (registry) {
    const registered = registry.get(normalizedProvider);
    if (!registered || !registered.isConfigured()) {
      throw new DomainRuleError(
        503,
        'STORAGE_UNAVAILABLE',
        `Provedor de armazenamento "${normalizedProvider}" não está configurado neste ambiente.`
      );
    }
    return registered;
  }

  const primary = req?.app?.locals?.storage;
  if (primary) {
    if (primary.providerName === normalizedProvider) {
      if (!primary.isConfigured()) {
        throw new DomainRuleError(
          503,
          'STORAGE_UNAVAILABLE',
          `Provedor de armazenamento "${normalizedProvider}" não está configurado neste ambiente.`
        );
      }
      return primary;
    }
    throw new DomainRuleError(
      503,
      'STORAGE_UNAVAILABLE',
      `Provedor de armazenamento "${normalizedProvider}" não está registrado neste ambiente.`
    );
  }

  const fallbackRegistered = defaultStorageState.backends.get(normalizedProvider);
  if (!fallbackRegistered || !fallbackRegistered.isConfigured()) {
    throw new DomainRuleError(
      503,
      'STORAGE_UNAVAILABLE',
      `Provedor de armazenamento "${normalizedProvider}" não está configurado neste ambiente.`
    );
  }
  return fallbackRegistered;
}

// ============================================================================
// In-Memory Test Backend
// ============================================================================

export function createInMemoryTestStorageBackend(initialAvailable = true): StorageBackend & {
  objects: Map<string, { buffer: Buffer; contentType: string; metadata?: Record<string, string> }>;
  setAvailable: (available: boolean) => void;
} {
  const objects = new Map<string, { buffer: Buffer; contentType: string; metadata?: Record<string, string> }>();
  let available = initialAvailable;

  return {
    providerName: 'gcs',
    objects,
    setAvailable(next: boolean) {
      available = next;
    },
    isConfigured() {
      return true;
    },
    getHealthStatus() {
      return {
        provider: 'gcs',
        configured: true,
        bucketName: 'test-in-memory-bucket',
        authMode: 'test',
      };
    },
    async putObject(params) {
      if (!available) {
        throw new DomainRuleError(503, 'STORAGE_UNAVAILABLE', 'Serviço de armazenamento temporariamente indisponível.');
      }
      const key = assertValidStorageKey(params.storageKey);
      const checksum = sha256Hex(params.buffer);
      objects.set(key, {
        buffer: Buffer.from(params.buffer),
        contentType: params.contentType,
        metadata: params.metadata,
      });
      return {
        provider: 'gcs',
        storageKey: key,
        size: params.buffer.byteLength,
        checksumSha256: checksum,
      };
    },
    async getObject(params) {
      if (!available) {
        throw new DomainRuleError(503, 'STORAGE_UNAVAILABLE', 'Serviço de armazenamento temporariamente indisponível.');
      }
      const key = assertValidStorageKey(params.storageKey);
      const entry = objects.get(key);
      if (!entry) {
        throw new DomainRuleError(404, 'RESOURCE_NOT_FOUND', 'Arquivo não encontrado no armazenamento.');
      }
      if (params.expectedChecksumSha256) {
        const actual = sha256Hex(entry.buffer);
        if (actual !== params.expectedChecksumSha256) {
          throw new DomainRuleError(
            500,
            'STORAGE_INTEGRITY_ERROR',
            'Falha na verificação de integridade (checksum SHA-256) do arquivo.'
          );
        }
      }
      return Buffer.from(entry.buffer);
    },
    async exists(params) {
      if (!available) {
        throw new DomainRuleError(503, 'STORAGE_UNAVAILABLE', 'Serviço de armazenamento temporariamente indisponível.');
      }
      const key = assertValidStorageKey(params.storageKey);
      return objects.has(key);
    },
    async deleteObject(params) {
      if (!available) {
        throw new DomainRuleError(503, 'STORAGE_UNAVAILABLE', 'Serviço de armazenamento temporariamente indisponível.');
      }
      const key = assertValidStorageKey(params.storageKey);
      objects.delete(key);
    },
  };
}