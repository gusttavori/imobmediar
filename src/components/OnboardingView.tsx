import { useRef, useState, type FormEvent } from 'react';
import { Building2, KeyRound, LogOut, Sparkles } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { apiRequest } from '../lib/api';
import { Button, Card, FieldLabel, Input } from './ui';

export function OnboardingView() {
  const { sessionData, refreshSession, logout } = useAuth();
  const [mode, setMode] = useState<'create' | 'invite'>('create');
  const [name, setName] = useState('');
  const [document, setDocument] = useState('');
  const [email, setEmail] = useState(sessionData?.user.email ?? '');
  const [phone, setPhone] = useState('');
  const [seedSample, setSeedSample] = useState(true);
  const [inviteToken, setInviteToken] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const orgIdempotencyRef = useRef<{ signature: string; key: string } | null>(null);

  const handleCreateOrg = async (e: FormEvent) => {
    e.preventDefault();
    if (submitting || !name.trim()) return;

    const payload = {
      name: name.trim(),
      document: document.trim() || null,
      email: email.trim() || null,
      phone: phone.trim() || null,
      seed_sample_data: seedSample,
    };
    const signature = JSON.stringify(payload);
    if (!orgIdempotencyRef.current || orgIdempotencyRef.current.signature !== signature) {
      orgIdempotencyRef.current = { signature, key: crypto.randomUUID() };
    }

    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/organizations', {
        method: 'POST',
        body: payload,
        idempotencyKey: orgIdempotencyRef.current.key,
      });
      orgIdempotencyRef.current = null;
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar organização.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAcceptInvite = async (e: FormEvent) => {
    e.preventDefault();
    if (!inviteToken.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest('/invitations/accept', {
        method: 'POST',
        body: { token: inviteToken.trim() },
      });
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Convite inválido ou expirado.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F7F9FC] dark:bg-[#0B1220] flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-lg space-y-5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Building2 className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-slate-900 dark:text-white">
                Bem-vindo, {sessionData?.user.name ?? 'Corretor'}
              </h1>
              <p className="text-xs text-slate-500 dark:text-slate-400">{sessionData?.user.email}</p>
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={logout}>
            <LogOut className="h-4 w-4" />
            <span>Sair</span>
          </Button>
        </div>

        <Card className="p-6 space-y-5">
          <div className="flex gap-2 border-b border-slate-200 dark:border-slate-800 pb-3">
            <button
              type="button"
              onClick={() => {
                setMode('create');
                setError(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                mode === 'create'
                  ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Criar nova imobiliária</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('invite');
                setError(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                mode === 'invite'
                  ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                  : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              <span>Tenho um token de convite</span>
            </button>
          </div>

          {error ? (
            <div
              role="alert"
              className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300"
            >
              {error}
            </div>
          ) : null}

          {mode === 'create' ? (
            <form onSubmit={handleCreateOrg} className="space-y-4">
              <div>
                <FieldLabel htmlFor="org-name" required>
                  Nome da imobiliária ou equipe
                </FieldLabel>
                <Input
                  id="org-name"
                  required
                  placeholder="Ex.: Horizonte Imóveis"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <FieldLabel htmlFor="org-doc">CNPJ / CRECI</FieldLabel>
                  <Input
                    id="org-doc"
                    placeholder="00.000.000/0001-00"
                    value={document}
                    onChange={(e) => setDocument(e.target.value)}
                  />
                </div>
                <div>
                  <FieldLabel htmlFor="org-phone">Telefone comercial</FieldLabel>
                  <Input
                    id="org-phone"
                    placeholder="(11) 3000-0000"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                  />
                </div>
              </div>

              <div>
                <FieldLabel htmlFor="org-email">E-mail da organização</FieldLabel>
                <Input
                  id="org-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>

              <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 p-3 cursor-pointer">
                <input
                  type="checkbox"
                  checked={seedSample}
                  onChange={(e) => setSeedSample(e.target.checked)}
                  className="mt-0.5 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <div className="text-xs">
                  <span className="font-medium text-slate-900 dark:text-slate-100 block">
                    Incluir carteira inicial de demonstração
                  </span>
                  <span className="text-slate-500 dark:text-slate-400">
                    Cria 3 imóveis, 4 contatos, 3 leads e oportunidades de exemplo no seu banco para avaliação imediata.
                  </span>
                </div>
              </label>

              <Button type="submit" disabled={submitting} className="w-full">
                {submitting ? 'Provisionando ambiente...' : 'Criar organização e entrar'}
              </Button>
            </form>
          ) : (
            <form onSubmit={handleAcceptInvite} className="space-y-4">
              <div>
                <FieldLabel htmlFor="invite-token" required>
                  Token de convite recebido
                </FieldLabel>
                <Input
                  id="invite-token"
                  required
                  placeholder="Cole o token enviado pelo administrador"
                  value={inviteToken}
                  onChange={(e) => setInviteToken(e.target.value)}
                />
              </div>
              <Button type="submit" disabled={submitting} className="w-full">
                {submitting ? 'Validando convite...' : 'Aceitar convite e ingressar'}
              </Button>
            </form>
          )}
        </Card>
      </div>
    </div>
  );
}
