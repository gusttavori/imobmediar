import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  getRedirectResult,
  onAuthStateChanged,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type User,
} from 'firebase/auth';
import { firebaseAuth, googleProvider } from '../lib/firebase';
import { apiRequest, registerTokenGetter } from '../lib/api';

export interface OrgMembership {
  memberId: string;
  organizationId: string;
  organizationName: string;
  organizationSlug: string;
  roleId: string;
  roleName: string;
  status: string;
}

export interface AuthMeData {
  user: {
    id: string;
    uid: string;
    email: string;
    name: string;
    phone: string | null;
    avatarUrl: string | null;
    activeOrganizationId: string | null;
  };
  organizations: OrgMembership[];
  activeOrganization: OrgMembership | null;
}

interface AuthContextValue {
  firebaseUser: User | null;
  authLoading: boolean;
  sessionData: AuthMeData | null;
  sessionLoading: boolean;
  authError: string | null;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  refreshSession: () => Promise<void>;
  switchOrganization: (orgId: string) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function mapFirebaseAuthError(err: unknown): string {
  const code = (err as { code?: string })?.code;
  switch (code) {
    case 'auth/unauthorized-domain':
      return 'Domínio não autorizado no Firebase Authentication. Adicione este domínio em Authentication > Settings > Authorized domains no Console do Firebase.';
    case 'auth/popup-blocked':
      return 'O navegador bloqueou a janela de login. Redirecionando para autenticação...';
    case 'auth/network-request-failed':
      return 'Falha de conexão ao autenticar com o Firebase. Verifique sua internet e tente novamente.';
    case 'auth/operation-not-allowed':
      return 'Login com Google não está habilitado neste projeto Firebase.';
    case 'auth/user-disabled':
      return 'Esta conta foi desativada no Firebase Authentication.';
    default:
      return err instanceof Error ? err.message : 'Não foi possível entrar com o Google.';
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [sessionData, setSessionData] = useState<AuthMeData | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);

  useEffect(() => {
    registerTokenGetter(async () => {
      const current = firebaseAuth.currentUser;
      if (!current) return null;
      return current.getIdToken();
    });
  }, []);

  const refreshSession = useCallback(async () => {
    if (!firebaseAuth.currentUser) {
      setSessionData(null);
      return;
    }
    setSessionLoading(true);
    setAuthError(null);
    try {
      const res = await apiRequest<{ data: AuthMeData }>('/auth/me');
      setSessionData(res.data);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Erro ao carregar sessão.');
      setSessionData(null);
    } finally {
      setSessionLoading(false);
    }
  }, []);

  useEffect(() => {
    void getRedirectResult(firebaseAuth).catch((err) => {
      const code = (err as { code?: string })?.code;
      if (code && code !== 'auth/popup-closed-by-user') {
        setAuthError(mapFirebaseAuthError(err));
      }
    });

    const unsub = onAuthStateChanged(firebaseAuth, (user) => {
      setFirebaseUser(user);
      setAuthLoading(false);
      if (user) {
        void refreshSession();
      } else {
        setSessionData(null);
      }
    });
    return unsub;
  }, [refreshSession]);

  const signInWithGoogle = async () => {
    setAuthError(null);
    try {
      await signInWithPopup(firebaseAuth, googleProvider);
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        return;
      }
      if (code === 'auth/popup-blocked') {
        setAuthError(mapFirebaseAuthError(err));
        await signInWithRedirect(firebaseAuth, googleProvider);
        return;
      }
      setAuthError(mapFirebaseAuthError(err));
    }
  };

  const logout = async () => {
    await signOut(firebaseAuth);
    setSessionData(null);
  };

  const switchOrganization = async (orgId: string) => {
    await apiRequest(`/organizations/${orgId}/switch`, { method: 'POST' });
    await refreshSession();
  };

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        authLoading,
        sessionData,
        sessionLoading,
        authError,
        signInWithGoogle,
        logout,
        refreshSession,
        switchOrganization,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}