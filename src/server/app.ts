import express from 'express';
import helmet from 'helmet';
import firebaseConfig from '../../firebase-applet-config.json';
import { attachRequestId, errorHandler, sendError } from './errors.ts';
import { getFirebaseProjectId, hasFirebaseAdminCredentials } from './firebase-admin.ts';
import type { TokenVerifier } from './middleware/auth.ts';
import {
  createAppRouteLimiters,
  createDistributedLimiter,
  type DistributedRateLimitConfig,
} from './middleware/rate-limit.ts';
import {
  createStorageBackendRegistry,
  type StorageBackend,
  type StorageBackendRegistry,
} from './services/storage.ts';
import organizationsRouter from './routes/organizations.ts';
import contactsRouter from './routes/contacts.ts';
import leadsRouter from './routes/leads.ts';
import propertiesRouter from './routes/properties.ts';
import filesRouter, { getFileSigningSecret } from './routes/files.ts';
import pipelinesRouter from './routes/pipelines.ts';
import opportunitiesRouter from './routes/opportunities.ts';
import routineRouter from './routes/routine.ts';
import financeRouter from './routes/finance.ts';
import dashboardRouter from './routes/dashboard.ts';

function resolveFirebaseAuthOrigins(): string[] {
  const domains = new Set<string>();
  const candidates = [
    process.env.FIREBASE_AUTH_DOMAIN,
    process.env.VITE_FIREBASE_AUTH_DOMAIN,
    firebaseConfig.authDomain,
  ];
  for (const raw of candidates) {
    const cleaned = raw?.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (cleaned) {
      domains.add(`https://${cleaned}`);
    }
  }
  return Array.from(domains);
}

export function buildContentSecurityPolicyDirectives(isProduction: boolean) {
  const firebaseAuthOrigins = resolveFirebaseAuthOrigins();

  return {
    defaultSrc: ["'self'"],
    baseUri: ["'self'"],
    objectSrc: ["'none'"],
    frameAncestors: ["'self'"],
    formAction: ["'self'"],
    scriptSrc: isProduction
      ? ["'self'", 'https://apis.google.com', 'https://www.gstatic.com']
      : ["'self'", "'unsafe-inline'", 'https://apis.google.com', 'https://www.gstatic.com'],
    styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
    fontSrc: ["'self'", 'https://fonts.gstatic.com', 'data:'],
    imgSrc: ["'self'", 'data:', 'blob:', 'https://*.googleusercontent.com', 'https://lh3.googleusercontent.com'],
    connectSrc: [
      "'self'",
      'https://identitytoolkit.googleapis.com',
      'https://securetoken.googleapis.com',
      'https://www.googleapis.com',
      'https://apis.google.com',
      'https://firebaseinstallations.googleapis.com',
      'https://*.firebaseio.com',
      'https://*.firebaseapp.com',
      ...firebaseAuthOrigins,
      ...(!isProduction
        ? ['ws://localhost:3000', 'wss://localhost:3000', 'ws://127.0.0.1:3000', 'wss://127.0.0.1:3000']
        : []),
    ],
    frameSrc: ["'self'", 'https://*.firebaseapp.com', 'https://accounts.google.com', ...firebaseAuthOrigins],
    workerSrc: ["'self'", 'blob:'],
    manifestSrc: ["'self'"],
    upgradeInsecureRequests: isProduction ? [] : null,
  };
}

export function createApiApp(
  options: {
    verifyIdToken?: TokenVerifier;
    storage?: StorageBackend;
    extraStorageBackends?: StorageBackend[];
    rateLimitConfig?: DistributedRateLimitConfig;
  } = {}
) {
  // Validate file signing secret on startup (throws in production if missing/weak)
  getFileSigningSecret();

  const isProduction = process.env.NODE_ENV === 'production';
  const app = express();
  if (options.verifyIdToken) {
    app.locals.verifyIdToken = options.verifyIdToken;
  }

  const storageState = createStorageBackendRegistry({
    primary: options.storage,
    extraBackends: options.extraStorageBackends,
  });
  app.locals.storage = storageState.primary;
  app.locals.storageBackends = storageState.backends as StorageBackendRegistry;
  app.locals.routeLimiters = createAppRouteLimiters(options.rateLimitConfig);

  app.set('trust proxy', 1);
  app.use(attachRequestId);
  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: buildContentSecurityPolicyDirectives(isProduction),
      },
      crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    })
  );

  // Higher payload limits strictly scoped to file upload and CSV lead import endpoints
  app.post('/api/v1/files/upload', express.json({ limit: '15mb' }));
  app.post('/api/v1/lead-imports', express.json({ limit: '5mb' }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/health', (_req, res) => {
    const storageHealth = (app.locals.storage as StorageBackend).getHealthStatus();
    res.json({
      status: 'ok',
      service: 'mediar-crm',
      auth: {
        provider: 'firebase',
        projectId: getFirebaseProjectId(),
        adminCredentialsConfigured: hasFirebaseAdminCredentials(),
      },
      storage: {
        provider: storageHealth.provider,
        configured: storageHealth.configured,
        authMode: storageHealth.authMode,
      },
    });
  });

  const ns = options.rateLimitConfig?.namespace ? `${options.rateLimitConfig.namespace}:` : '';
  const apiLimiter = createDistributedLimiter({
    prefix: `mediar:rl:${ns}global:`,
    windowMs: options.rateLimitConfig?.generalWindowMs ?? 60 * 1000,
    max: options.rateLimitConfig?.generalMax ?? 300,
    message: 'Muitas requisições em sequência. Aguarde alguns segundos.',
  });

  app.use('/api/v1', apiLimiter);
  app.use('/api/v1', organizationsRouter);
  app.use('/api/v1', filesRouter);
  app.use('/api/v1', contactsRouter);
  app.use('/api/v1', leadsRouter);
  app.use('/api/v1', propertiesRouter);
  app.use('/api/v1', pipelinesRouter);
  app.use('/api/v1', opportunitiesRouter);
  app.use('/api/v1', routineRouter);
  app.use('/api/v1', financeRouter);
  app.use('/api/v1', dashboardRouter);

  app.use('/api/v1', (req, res) => {
    sendError(req, res, 404, 'RESOURCE_NOT_FOUND', 'Endpoint não encontrado.');
  });

  app.use(errorHandler);

  return app;
}