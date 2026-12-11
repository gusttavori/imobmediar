import { useEffect, useState, type FormEvent } from 'react';
import { Copy, Plus, Trash2, UserPlus } from 'lucide-react';
import { apiRequest, formatDateBR } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Button, Card, FieldLabel, Input, Select, StatusText } from '../components/ui';

interface MemberRow {
  id: string;
  name: string;
  email: string;
  roleId: string;
  roleName: string;
  status: string;
}

interface InvitationRow {
  id: string;
  invitedEmail: string;
  status: string;
  expiresAt: string;
  roleName: string;
}

interface CustomFieldRow {
  id: string;
  entityType: string;
  name: string;
  fieldKey: string;
  fieldType: string;
  isActive: boolean;
}

export function SettingsPage() {
  const { sessionData, refreshSession } = useAuth();
  const orgId = sessionData?.activeOrganization?.organizationId;

  const [members, setMembers] = useState<MemberRow[]>([]);
  const [invitations, setInvitations] = useState<InvitationRow[]>([]);
  const [roles, setRoles] = useState<Array<{ id: string; name: string }>>([]);
  const [customFields, setCustomFields] = useState<CustomFieldRow[]>([]);
  const [lastToken, setLastToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRoleId, setInviteRoleId] = useState('');

  const [cfName, setCfName] = useState('');
  const [cfEntity, setCfEntity] = useState('property');
  const [cfType, setCfType] = useState('text');

  const [profileName, setProfileName] = useState(sessionData?.user.name ?? '');
  const [profilePhone, setProfilePhone] = useState(sessionData?.user.phone ?? '');

  const load = async () => {
    if (!orgId) return;
    try {
      const [mRes, rRes, cfRes] = await Promise.all([
        apiRequest<{ data: MemberRow[]; invitations: InvitationRow[] }>(`/organizations/${orgId}/members`),
        apiRequest<{ data: Array<{ id: string; name: string }> }>(`/organizations/${orgId}/roles`),
        apiRequest<{ data: CustomFieldRow[] }>('/custom-fields'),
      ]);
      setMembers(mRes.data);
      setInvitations(mRes.invitations ?? []);
      setRoles(rRes.data);
      setCustomFields(cfRes.data);
      if (!inviteRoleId && rRes.data.length > 0) {
        const broker = rRes.data.find((r) => r.name === 'Corretor') ?? rRes.data[0];
        setInviteRoleId(broker.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar configurações.');
    }
  };

  useEffect(() => {
    void load();
  }, [orgId]);

  const handleInvite = async (e: FormEvent) => {
    e.preventDefault();
    if (!orgId || !inviteEmail.trim() || !inviteRoleId) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ data: { inviteToken: string } }>(`/organizations/${orgId}/invitations`, {
        method: 'POST',
        body: { email: inviteEmail.trim(), role_id: inviteRoleId },
      });
      setLastToken(res.data.inviteToken);
      setInviteEmail('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar convite.');
    }
  };

  const handleCreateCustomField = async (e: FormEvent) => {
    e.preventDefault();
    if (!cfName.trim()) return;
    setError(null);
    const key = cfName
      .trim()
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_|_$/g, '');
    try {
      await apiRequest('/custom-fields', {
        method: 'POST',
        body: {
          entity_type: cfEntity,
          name: cfName.trim(),
          field_key: key || `campo_${Date.now()}`,
          field_type: cfType,
        },
      });
      setCfName('');
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar campo personalizado.');
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    setNotice(null);
    await apiRequest('/members/me', {
      method: 'PATCH',
      body: { name: profileName.trim(), phone: profilePhone.trim() || null },
    });
    await refreshSession();
    setNotice('Perfil atualizado com sucesso.');
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">Configurações da Organização</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Gerencie equipe, convites por token, campos personalizados e preferências do seu perfil.
        </p>
      </div>

      {error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">{error}</div>
      ) : null}
      {notice ? (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-700">
          {notice}
        </div>
      ) : null}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-7 p-5 space-y-5">
          <h2 className="text-sm font-semibold text-slate-900 dark:text-white flex items-center gap-2">
            <UserPlus className="h-4 w-4 text-blue-600" />
            <span>Equipe & Convites</span>
          </h2>

          <form onSubmit={handleInvite} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <Input
              className="sm:col-span-6"
              type="email"
              required
              placeholder="E-mail do corretor..."
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
            />
            <Select
              className="sm:col-span-4"
              value={inviteRoleId}
              onChange={(e) => setInviteRoleId(e.target.value)}
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </Select>
            <Button type="submit" className="sm:col-span-2">
              Convidar
            </Button>
          </form>

          {lastToken ? (
            <div className="rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 p-3 text-xs space-y-1">
              <p className="font-semibold text-blue-800 dark:text-blue-200">
                Token gerado (compartilhe com o convidado):
              </p>
              <div className="flex items-center justify-between gap-2">
                <code className="font-mono break-all text-blue-900 dark:text-blue-100">{lastToken}</code>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void navigator.clipboard?.writeText(lastToken)}
                >
                  <Copy className="h-3 w-3" />
                </Button>
              </div>
            </div>
          ) : null}

          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {members.map((m) => (
              <div key={m.id} className="py-2.5 flex items-center justify-between">
                <div>
                  <p className="font-semibold text-slate-900 dark:text-white">{m.name}</p>
                  <p className="text-slate-500">
                    {m.email} · {m.roleName}
                  </p>
                </div>
                <StatusText label={m.status === 'active' ? 'Ativo' : 'Inativo'} tone={m.status === 'active' ? 'green' : 'neutral'} />
              </div>
            ))}
          </div>

          {invitations.length > 0 && (
            <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-2">
              <p className="text-xs font-semibold text-slate-600 dark:text-slate-300">Convites recentes</p>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
                {invitations.map((inv) => (
                  <div key={inv.id} className="py-2 flex items-center justify-between">
                    <div>
                      <p className="font-medium">{inv.invitedEmail}</p>
                      <p className="text-slate-500" data-numeric="true">
                        {inv.roleName} · Expira {formatDateBR(inv.expiresAt)}
                      </p>
                    </div>
                    {inv.status === 'pending' ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          await apiRequest(`/organizations/${orgId}/invitations/${inv.id}/revoke`, {
                            method: 'POST',
                          });
                          await load();
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-red-500" />
                      </Button>
                    ) : (
                      <span className="text-slate-400">{inv.status}</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </Card>

        <div className="lg:col-span-5 space-y-6">
          <Card className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Meu Perfil</h2>
            <form onSubmit={handleSaveProfile} className="space-y-3">
              <div>
                <FieldLabel htmlFor="me-name">Nome de exibição</FieldLabel>
                <Input
                  id="me-name"
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                />
              </div>
              <div>
                <FieldLabel htmlFor="me-phone">Telefone / WhatsApp</FieldLabel>
                <Input
                  id="me-phone"
                  value={profilePhone}
                  onChange={(e) => setProfilePhone(e.target.value)}
                />
              </div>
              <Button type="submit" size="sm">
                Atualizar Perfil
              </Button>
            </form>
          </Card>

          <Card className="p-5 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">Campos Personalizados</h2>
            <form onSubmit={handleCreateCustomField} className="space-y-2.5">
              <div className="grid grid-cols-2 gap-2">
                <Select value={cfEntity} onChange={(e) => setCfEntity(e.target.value)}>
                  <option value="property">Imóvel</option>
                  <option value="contact">Contato</option>
                  <option value="lead">Lead</option>
                  <option value="opportunity">Oportunidade</option>
                </Select>
                <Select value={cfType} onChange={(e) => setCfType(e.target.value)}>
                  <option value="text">Texto</option>
                  <option value="number">Número</option>
                  <option value="date">Data</option>
                  <option value="boolean">Sim/Não</option>
                </Select>
              </div>
              <div className="flex gap-2">
                <Input
                  placeholder="Ex.: Matrícula do imóvel"
                  value={cfName}
                  onChange={(e) => setCfName(e.target.value)}
                />
                <Button type="submit" size="sm">
                  <Plus className="h-3.5 w-3.5" />
                </Button>
              </div>
            </form>

            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {customFields.length === 0 ? (
                <p className="text-slate-500">Nenhum campo customizado cadastrado.</p>
              ) : (
                customFields.map((cf) => (
                  <div key={cf.id} className="py-2 flex items-center justify-between">
                    <div>
                      <p className="font-medium">{cf.name}</p>
                      <p className="font-mono text-[11px] text-slate-400">
                        {cf.entityType} · {cf.fieldType}
                      </p>
                    </div>
                    <StatusText label={cf.isActive ? 'Ativo' : 'Inativo'} tone={cf.isActive ? 'green' : 'neutral'} />
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
