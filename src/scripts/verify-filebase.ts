import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import * as dotenv from 'dotenv';
import { createFilebaseStorageBackend, sha256Hex } from '../server/services/storage.ts';

dotenv.config();

export async function verifyFilebaseLiveConnection(): Promise<void> {
  const backend = createFilebaseStorageBackend();
  const health = backend.getHealthStatus();

  if (!backend.isConfigured()) {
    throw new Error(
      'Filebase S3 não configurado. Preencha S3_BUCKET_NAME, S3_ACCESS_KEY_ID e S3_SECRET_ACCESS_KEY no arquivo .env.'
    );
  }

  const syntheticOrgId = crypto.randomUUID();
  const testKey = `${syntheticOrgId}/healthcheck-${Date.now()}.txt`;
  const payload = Buffer.from(`mediar-filebase-healthcheck:${new Date().toISOString()}`, 'utf8');
  const expectedSha256 = sha256Hex(payload);

  console.info('[storage:verify-filebase] Iniciando verificação...', {
    provider: health.provider,
    bucketName: health.bucketName,
    authMode: health.authMode,
    testKey,
  });

  try {
    const stored = await backend.putObject({
      storageKey: testKey,
      buffer: payload,
      contentType: 'text/plain',
      metadata: {
        purpose: 'healthcheck',
      },
    });

    if (stored.checksumSha256 !== expectedSha256) {
      throw new Error('Divergência no checksum SHA-256 retornado pelo upload.');
    }

    const exists = await backend.exists({ storageKey: testKey });
    if (!exists) {
      throw new Error('HeadObject retornou falso imediatamente após PutObject.');
    }

    const downloaded = await backend.getObject({
      storageKey: testKey,
      expectedChecksumSha256: expectedSha256,
    });

    if (!downloaded.equals(payload)) {
      throw new Error('Conteúdo baixado diverge do payload enviado.');
    }

    console.info('[storage:verify-filebase] Upload, HeadObject, GetObject e integridade SHA-256 validados com sucesso.');
  } finally {
    if (backend.deleteObject) {
      await backend.deleteObject({ storageKey: testKey }).catch((err) => {
        console.warn(
          '[storage:verify-filebase] Aviso ao remover objeto temporário de teste:',
          err instanceof Error ? err.message : String(err)
        );
      });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  verifyFilebaseLiveConnection()
    .then(() => {
      console.info('[storage:verify-filebase] Limpeza concluída. Integração Filebase pronta para produção.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('[storage:verify-filebase] Falha na verificação:', err instanceof Error ? err.message : err);
      process.exit(1);
    });
}