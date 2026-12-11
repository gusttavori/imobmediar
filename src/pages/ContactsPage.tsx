import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Search, Trash2, Edit2, History, Share2 } from 'lucide-react';
import { apiRequest, formatDateTimeBR } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import {
  Button,
  Card,
  Drawer,
  EmptyState,
  FieldLabel,
  Input,
  Modal,
  Select,
  StatusText,
  Textarea,
} from '../components/ui';

interface ContactItem {
  id: string;
  name: string;
  contactType: string;
  document: string | null;
  email: string | null;
  phone: string | null;
  secondaryPhone: string | null;
  notes: string | null;
  visibility: string;
  roles: string[];
  createdAt: string;
}

interface MemberOption {
  id: string;
  name: string;
  roleName: string;
}

const ROLE_OPTIONS = [
  { value: 'client', label: 'Cliente' },
  { value: 'buyer', label: 'Comprador' },
  { value: 'seller', label: 'Vendedor' },
  { value: 'tenant', label: 'Inquilino' },
  { value: 'landlord', label: 'Locador' },
  { value: 'owner', label: 'Proprietário' },
  { value: 'partner', label: 'Parceiro' },
];

export function ContactsPage() {
  const { sessionData } = useAuth();
  const orgId = sessionData?.activeOrganization?.organizationId;
  const [items, setItems] = useState<ContactItem[]>([]);
  const [members, setMembers] = useState<MemberOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<ContactItem | null>(null);
  const [selected, setSelected] = useState<ContactItem | null>(null);
  const [history, setHistory] = useState<Array<{ id: string; kind: string; action: string; description?: string; createdAt: string }>>([]);
  const [shareMemberId, setShareMemberId] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [form, setForm] = useState({
    name: '',
    contact_type: 'person',
    document: '',
    email: '',
    phone: '',
    notes: '',
    visibility: 'organization',
    roles: ['client'] as string[],
  });

  const load = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '50' });
      if (search.trim()) qs.set('search', search.trim());
      if (roleFilter) qs.set('role', roleFilter);
      const res = await apiRequest<{ data: ContactItem[] }>(`/contacts?${qs.toString()}`);
      setItems(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao listar contatos.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [roleFilter]);

  useEffect(() => {
    if (!orgId) return;
    void apiRequest<{ data: MemberOption[] }>(`/organizations/${orgId}/members`)
      .then((res) => setMembers(res.data))
      .catch(() => {});
  }, [orgId]);

  const openCreate = () => {
    setEditing(null);
    setForm({
      name: '',
      contact_type: 'person',
      document: '',
      email: '',
      phone: '',
      notes: '',
      visibility: 'organization',
      roles: ['client'],
    });
    setError(null);
    setModalOpen(true);
  };

  const openEdit = (c: ContactItem) => {
    setEditing(c);
    setForm({
      name: c.name,
      contact_type: c.contactType,
      document: c.document ?? '',
      email: c.email ?? '',
      phone: c.phone ?? '',
      notes: c.notes ?? '',
      visibility: c.visibility,
      roles: c.roles.length > 0 ? c.roles : [],
    });
    setError(null);
    setModalOpen(true);
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const payload = {
        name: form.name.trim(),
        contact_type: form.contact_type,
        document: form.document.trim() || null,
        email: form.email.trim() || null,
        phone: form.phone.trim() || null,
        notes: form.notes.trim() || null,
        visibility: form.visibility,
        roles: form.roles,
      };
      if (editing) {
        await apiRequest(`/contacts/${editing.id}`, { method: 'PATCH', body: payload });
      } else {
        await apiRequest('/contacts', { method: 'POST', body: payload });
      }
      setModalOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar contato.');
    }
  };

  const handleDelete = async (id: string) => {
    await apiRequest(`/contacts/${id}`, { method: 'DELETE' });
    if (selected?.id === id) setSelected(null);
    await load();
  };

  const openDetail = async (c: ContactItem) => {
    setSelected(c);
    try {
      const res = await apiRequest<{ data: typeof history }>(`/contacts/${c.id}/history`);
      setHistory(res.data);
    } catch {
      setHistory([]);
    }
  };

  const handleShare = async () => {
    if (!selected || !shareMemberId) return;
    await apiRequest(`/contacts/${selected.id}/shares`, {
      method: 'POST',
      body: { member_id: shareMemberId, permission_level: 'edit' },
    });
    setShareMemberId('');
    await openDetail(selected);
  };

  const toggleRole = (role: string) => {
    setForm((prev) => ({
      ...prev,
      roles: prev.roles.includes(role) ? prev.roles.filter((r) => r !== role) : [...prev.roles, role],
    }));
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Contatos</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Clientes, proprietários, inquilinos, fiadores e parceiros da organização.
          </p>
        </div>
        <Button onClick={openCreate}>
          <Plus className="h-4 w-4" />
          <span>Novo Contato</span>
        </Button>
      </div>

      <Card className="p-4 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void load()}
            placeholder="Buscar por nome, e-mail ou telefone..."
            className="pl-9"
          />
        </div>
        <Select value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)} className="sm:w-52">
          <option value="">Todos os papéis</option>
          {ROLE_OPTIONS.map((r) => (
            <option key={r.value} value={r.value}>
              {r.label}
            </option>
          ))}
        </Select>
        <Button variant="secondary" onClick={() => void load()}>
          Filtrar
        </Button>
      </Card>

      {error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">{error}</div>
      ) : null}

      {loading ? (
        <Card className="p-8 text-center text-xs text-slate-500">Carregando contatos...</Card>
      ) : items.length === 0 ? (
        <EmptyState
          title="Nenhum contato encontrado"
          description="Cadastre seu primeiro cliente, proprietário ou parceiro para vincular a leads e imóveis."
          action={<Button onClick={openCreate}>Cadastrar Contato</Button>}
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Nome</th>
                  <th className="py-3 px-4">Canal</th>
                  <th className="py-3 px-4">Papéis</th>
                  <th className="py-3 px-4">Visibilidade</th>
                  <th className="py-3 px-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {items.map((c) => (
                  <tr
                    key={c.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 cursor-pointer"
                    onClick={() => void openDetail(c)}
                  >
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{c.name}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {c.contactType === 'company' ? 'Pessoa Jurídica' : 'Pessoa Física'}
                        {c.document ? ` · ${c.document}` : ''}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                      <p>{c.email ?? '—'}</p>
                      <p className="font-mono text-slate-500" data-numeric="true">
                        {c.phone ?? '—'}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                      {c.roles.length > 0
                        ? c.roles.map((r) => ROLE_OPTIONS.find((o) => o.value === r)?.label ?? r).join(' · ')
                        : '—'}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText
                        label={
                          c.visibility === 'organization'
                            ? 'Organização'
                            : c.visibility === 'shared'
                              ? 'Compartilhado'
                              : 'Privado'
                        }
                        tone={c.visibility === 'organization' ? 'blue' : 'neutral'}
                      />
                    </td>
                    <td className="py-3 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          onClick={() => openEdit(c)}
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-blue-600"
                          title="Editar"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDelete(c.id)}
                          className="rounded p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-red-600"
                          title="Arquivar"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? 'Editar Contato' : 'Novo Contato'}
      >
        <form onSubmit={handleSave} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="c-name" required>
                Nome completo / Razão Social
              </FieldLabel>
              <Input
                id="c-name"
                required
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel htmlFor="c-type">Tipo</FieldLabel>
              <Select
                id="c-type"
                value={form.contact_type}
                onChange={(e) => setForm({ ...form, contact_type: e.target.value })}
              >
                <option value="person">Pessoa Física</option>
                <option value="company">Pessoa Jurídica</option>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <FieldLabel htmlFor="c-doc">CPF / CNPJ</FieldLabel>
              <Input
                id="c-doc"
                value={form.document}
                onChange={(e) => setForm({ ...form, document: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel htmlFor="c-email">E-mail</FieldLabel>
              <Input
                id="c-email"
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel htmlFor="c-phone">Telefone</FieldLabel>
              <Input
                id="c-phone"
                value={form.phone}
                onChange={(e) => setForm({ ...form, phone: e.target.value })}
              />
            </div>
          </div>

          <div>
            <FieldLabel>Papéis do contato</FieldLabel>
            <div className="flex flex-wrap gap-2">
              {ROLE_OPTIONS.map((r) => (
                <label
                  key={r.value}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 px-2.5 py-1 text-xs cursor-pointer"
                >
                  <input
                    type="checkbox"
                    checked={form.roles.includes(r.value)}
                    onChange={() => toggleRole(r.value)}
                    className="rounded text-blue-600"
                  />
                  <span>{r.label}</span>
                </label>
              ))}
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="c-vis">Visibilidade</FieldLabel>
            <Select
              id="c-vis"
              value={form.visibility}
              onChange={(e) => setForm({ ...form, visibility: e.target.value })}
            >
              <option value="organization">Visível para toda a organização</option>
              <option value="shared">Compartilhado seletivamente</option>
              <option value="private">Privado ao responsável</option>
            </Select>
          </div>

          <div>
            <FieldLabel htmlFor="c-notes">Observações</FieldLabel>
            <Textarea
              id="c-notes"
              rows={2}
              value={form.notes}
              onChange={(e) => setForm({ ...form, notes: e.target.value })}
            />
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="secondary" type="button" onClick={() => setModalOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit">Salvar Contato</Button>
          </div>
        </form>
      </Modal>

      <Drawer
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        title={selected?.name ?? ''}
        subtitle={`${selected?.email ?? 'Sem e-mail'} · ${selected?.phone ?? 'Sem telefone'}`}
      >
        {selected && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-4 rounded-xl border border-slate-200 dark:border-slate-800 p-4 text-xs">
              <div>
                <p className="text-slate-500">Documento</p>
                <p className="mt-0.5 font-mono font-medium">{selected.document ?? '—'}</p>
              </div>
              <div>
                <p className="text-slate-500">Papéis</p>
                <p className="mt-0.5 font-medium">{selected.roles.join(', ') || '—'}</p>
              </div>
              {selected.notes ? (
                <div className="col-span-2">
                  <p className="text-slate-500">Observações</p>
                  <p className="mt-0.5 text-slate-700 dark:text-slate-200">{selected.notes}</p>
                </div>
              ) : null}
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <Share2 className="h-3.5 w-3.5" />
                <span>Compartilhar acesso com corretor</span>
              </div>
              <div className="flex gap-2">
                <Select value={shareMemberId} onChange={(e) => setShareMemberId(e.target.value)}>
                  <option value="">Selecionar membro...</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.roleName})
                    </option>
                  ))}
                </Select>
                <Button variant="secondary" onClick={handleShare} disabled={!shareMemberId}>
                  Compartilhar
                </Button>
              </div>
            </div>

            <div className="space-y-2">
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-700 dark:text-slate-200">
                <History className="h-3.5 w-3.5" />
                <span>Histórico e Interações</span>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800">
                {history.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500">Sem registros no histórico.</p>
                ) : (
                  history.map((h) => (
                    <div key={h.id} className="p-3 text-xs flex justify-between gap-2">
                      <div>
                        <p className="font-medium text-slate-800 dark:text-slate-200">{h.action}</p>
                        {h.description ? <p className="text-slate-500">{h.description}</p> : null}
                      </div>
                      <span className="text-[11px] text-slate-400 shrink-0" data-numeric="true">
                        {formatDateTimeBR(h.createdAt)}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
