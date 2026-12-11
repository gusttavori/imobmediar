import { cert, getApps, initializeApp, type ServiceAccount } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import firebaseConfig from '../../firebase-applet-config.json';

function resolveServiceAccountFromEnv(): ServiceAccount | null {
  const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
  if (rawJson) {
    const parsed = JSON.parse(rawJson) as {
      project_id?: string;
      projectId?: string;
      client_email?: string;
      clientEmail?: string;
      private_key?: string;
      privateKey?: string;
    };
    const projectId = (parsed.project_id ?? parsed.projectId ?? '').trim();
    const clientEmail = (parsed.client_email ?? parsed.clientEmail ?? '').trim();
    const privateKey = (parsed.private_key ?? parsed.privateKey ?? '').replace(/\\n/g, '\n').trim();

    if (!projectId || !clientEmail || !privateKey) {
      throw new Error(
        'FIREBASE_SERVICE_ACCOUNT_JSON inválido: project_id, client_email e private_key são obrigatórios.'
      );
    }

    return { projectId, clientEmail, privateKey };
  }

  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL?.trim();
  const privateKeyRaw = process.env.FIREBASE_PRIVATE_KEY?.trim();
  if (clientEmail && privateKeyRaw) {
    const projectId = (
      process.env.FIREBASE_PROJECT_ID?.trim() ||
      process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
      firebaseConfig.projectId
    ).trim();
    return {
      projectId,
      clientEmail,
      privateKey: privateKeyRaw.replace(/\\n/g, '\n'),
    };
  }

  return null;
}

const resolvedServiceAccount = resolveServiceAccountFromEnv();
const resolvedProjectId = (
  resolvedServiceAccount?.projectId ||
  process.env.FIREBASE_PROJECT_ID?.trim() ||
  process.env.VITE_FIREBASE_PROJECT_ID?.trim() ||
  firebaseConfig.projectId
).trim();

if (!getApps().length) {
  if (resolvedServiceAccount) {
    initializeApp({
      credential: cert(resolvedServiceAccount),
      projectId: resolvedProjectId,
    });
  } else {
    initializeApp({
      projectId: resolvedProjectId,
    });
  }
}

export function hasFirebaseAdminCredentials(): boolean {
  return Boolean(resolvedServiceAccount || process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim());
}

export function getFirebaseProjectId(): string {
  return resolvedProjectId;
}

export const adminAuth = getAuth();