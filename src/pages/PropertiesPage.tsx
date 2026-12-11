import { useEffect, useState, type FormEvent } from 'react';
import { Plus, Search, ShieldCheck, Users, Check } from 'lucide-react';
import { apiRequest, formatBRL, formatDateBR, LABELS } from '../lib/api';
import {
  Button,
  Card,
  Drawer,
  EmptyState,
  FieldLabel,
  Input,
  Modal,
  SafeImage,
  Select,
  StatusText,
  Textarea,
} from '../components/ui';

interface PropertyItem {
  id: string;
  code: string;
  title: string;
  description: string | null;
  propertyType: string;
  purpose: string;
  status: string;
  salePrice: string | null;
  rentPrice: string | null;
  city: string | null;
  neighborhood: string | null;
  state: string | null;
  bedrooms: number | null;
  parkingSpaces: number | null;
  builtArea: string | null;
  visibility: string;
  media: Array<{ id: string; staticUrl: string | null; fileId: string | null; isCover: boolean }>;
  authorizations: Array<{
    id: string;
    authorizationType: string;
    status: string;
    validFrom: string | null;
    expiresAt: string | null;
  }>;
}

interface PropertyDetail extends PropertyItem {
  owners: Array<{
    id: string;
    contactId: string;
    contactName: string;
    ownershipPercentage: string | null;
    isPrimary: boolean;
  }>;
}

interface ContactOption {
  id: string;
  name: string;
}

export function PropertiesPage() {
  const [items, setItems] = useState<PropertyItem[]>([]);
  const [contacts, setContacts] = useState<ContactOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [cityFilter, setCityFilter] = useState('');
  const [purposeFilter, setPurposeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [detail, setDetail] = useState<PropertyDetail | null>(null);

  const [form, setForm] = useState({
    code: '',
    title: '',
    property_type: 'apartment',
    purpose: 'sale',
    sale_price: '',
    rent_price: '',
    city: '',
    neighborhood: '',
    state: 'SP',
    bedrooms: '3',
    parking_spaces: '2',
    built_area: '110',
    description: '',
    visibility: 'organization',
  });

  const [authForm, setAuthForm] = useState({
    authorization_type: 'sale',
    status: 'authorized',
    valid_from: new Date().toISOString().slice(0, 10),
    expires_at: '',
    notes: '',
  });

  const [ownerContactId, setOwnerContactId] = useState('');
  const [ownerPct, setOwnerPct] = useState('100.00');

  const load = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '50' });
      if (search.trim()) qs.set('search', search.trim());
      if (cityFilter.trim()) qs.set('city', cityFilter.trim());
      if (purposeFilter) qs.set('purpose', purposeFilter);
      if (statusFilter) qs.set('status', statusFilter);
      const res = await apiRequest<{ data: PropertyItem[] }>(`/properties?${qs.toString()}`);
      setItems(res.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao listar imóveis.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    void apiRequest<{ data: ContactOption[] }>('/contacts?limit=100')
      .then((res) => setContacts(res.data))
      .catch(() => {});
  }, [purposeFilter, statusFilter]);

  const openDetail = async (id: string) => {
    setError(null);
    const res = await apiRequest<{ data: PropertyDetail }>(`/properties/${id}`);
    setDetail(res.data);
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/properties', {
        method: 'POST',
        body: {
          code: form.code.trim(),
          title: form.title.trim(),
          property_type: form.property_type,
          purpose: form.purpose,
          sale_price: form.sale_price.trim() || null,
          rent_price: form.rent_price.trim() || null,
          city: form.city.trim() || null,
          neighborhood: form.neighborhood.trim() || null,
          state: form.state.trim().toUpperCase() || null,
          bedrooms: form.bedrooms ? Number(form.bedrooms) : null,
          parking_spaces: form.parking_spaces ? Number(form.parking_spaces) : null,
          built_area: form.built_area ? Number(form.built_area) : null,
          description: form.description.trim() || null,
          visibility: form.visibility,
        },
      });
      setCreateOpen(false);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao cadastrar imóvel.');
    }
  };

  const handlePublish = async (prop: PropertyItem) => {
    setError(null);
    try {
      await apiRequest(`/properties/${prop.id}`, {
        method: 'PATCH',
        body: { status: 'available' },
      });
      await load();
      if (detail?.id === prop.id) await openDetail(prop.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Autorização necessária para publicar imóvel.');
    }
  };

  const handleAddAuthorization = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    setError(null);
    try {
      await apiRequest(`/properties/${detail.id}/authorizations`, {
        method: 'POST',
        body: {
          authorization_type: authForm.authorization_type,
          status: authForm.status,
          valid_from: authForm.valid_from || null,
          expires_at: authForm.expires_at || null,
          notes: authForm.notes.trim() || null,
        },
      });
      await Promise.all([openDetail(detail.id), load()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao registrar autorização.');
    }
  };

  const handleAddOwner = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail || !ownerContactId) return;
    setError(null);
    try {
      const nextOwners = [
        ...detail.owners.map((o) => ({
          contact_id: o.contactId,
          ownership_percentage: o.ownershipPercentage,
          is_primary: o.isPrimary,
        })),
        {
          contact_id: ownerContactId,
          ownership_percentage: ownerPct || null,
          is_primary: detail.owners.length === 0,
        },
      ];
      await apiRequest(`/properties/${detail.id}/owners`, {
        method: 'PUT',
        body: { owners: nextOwners },
      });
      setOwnerContactId('');
      await openDetail(detail.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao atualizar proprietários.');
    }
  };

  const statusTone = (status: string) => {
    if (status === 'available') return 'green' as const;
    if (status === 'negotiating' || status === 'reserved') return 'blue' as const;
    if (status === 'sold' || status === 'rented') return 'amber' as const;
    return 'neutral' as const;
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Carteira de Imóveis</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Controle proprietários (%), autorizações comerciais vigentes e disponibilidade.
          </p>
        </div>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus className="h-4 w-4" />
          <span>Novo Imóvel</span>
        </Button>
      </div>

      <Card className="p-4 grid grid-cols-1 sm:grid-cols-12 gap-3">
        <div className="relative sm:col-span-4">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void load()}
            placeholder="Código, título ou bairro..."
            className="pl-9"
          />
        </div>
        <Input
          className="sm:col-span-3"
          placeholder="Cidade (ex.: São Paulo)"
          value={cityFilter}
          onChange={(e) => setCityFilter(e.target.value)}
        />
        <Select className="sm:col-span-2" value={purposeFilter} onChange={(e) => setPurposeFilter(e.target.value)}>
          <option value="">Finalidade</option>
          <option value="sale">Venda</option>
          <option value="rent">Locação</option>
          <option value="sale_and_rent">Venda e Locação</option>
        </Select>
        <Select className="sm:col-span-2" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">Status</option>
          <option value="draft">Rascunho</option>
          <option value="available">Disponível</option>
          <option value="negotiating">Em negociação</option>
          <option value="sold">Vendido</option>
          <option value="rented">Alugado</option>
        </Select>
        <Button variant="secondary" className="sm:col-span-1" onClick={() => void load()}>
          Buscar
        </Button>
      </Card>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      ) : null}

      {loading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-72 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <EmptyState
          title="Nenhum imóvel encontrado"
          description="Cadastre o primeiro imóvel da sua imobiliária ou ajuste os filtros."
          action={<Button onClick={() => setCreateOpen(true)}>Cadastrar Imóvel</Button>}
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {items.map((prop) => {
            const cover = prop.media?.[0]?.staticUrl ?? null;
            return (
              <Card key={prop.id} className="overflow-hidden flex flex-col">
                <div className="relative cursor-pointer" onClick={() => void openDetail(prop.id)}>
                  <SafeImage
                    src={cover}
                    alt={prop.title}
                    className="aspect-[4/3] w-full object-cover"
                  />
                </div>
                <div className="p-4 flex-1 flex flex-col justify-between space-y-3">
                  <div>
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-mono font-semibold text-slate-500" data-numeric="true">
                        {prop.code}
                      </span>
                      <StatusText
                        label={LABELS.propertyStatus[prop.status] ?? prop.status}
                        tone={statusTone(prop.status)}
                      />
                    </div>
                    <h3
                      className="mt-1 text-sm font-semibold text-slate-900 dark:text-white cursor-pointer hover:text-blue-600"
                      onClick={() => void openDetail(prop.id)}
                    >
                      {prop.title}
                    </h3>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      {[prop.neighborhood, prop.city, prop.state].filter(Boolean).join(', ') || 'Endereço não informado'}
                    </p>
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                    <div className="text-xs">
                      <p className="font-mono font-bold text-slate-900 dark:text-white" data-numeric="true">
                        {prop.salePrice ? formatBRL(prop.salePrice) : formatBRL(prop.rentPrice)}
                      </p>
                      <p className="text-[11px] text-slate-500" data-numeric="true">
                        {LABELS.propertyPurpose[prop.purpose]} · {prop.builtArea ? `${prop.builtArea} m²` : '—'}
                      </p>
                    </div>
                    {prop.status === 'draft' ? (
                      <Button size="sm" variant="secondary" onClick={() => void handlePublish(prop)}>
                        Publicar
                      </Button>
                    ) : (
                      <Button size="sm" variant="ghost" onClick={() => void openDetail(prop.id)}>
                        Detalhes
                      </Button>
                    )}
                  </div>
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Create Property Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Novo Imóvel" maxWidth="max-w-2xl">
        <form onSubmit={handleCreate} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <FieldLabel htmlFor="p-code" required>
                Código
              </FieldLabel>
              <Input
                id="p-code"
                required
                placeholder="AP-0204"
                value={form.code}
                onChange={(e) => setForm({ ...form, code: e.target.value })}
              />
            </div>
            <div className="sm:col-span-2">
              <FieldLabel htmlFor="p-title" required>
                Título do anúncio
              </FieldLabel>
              <Input
                id="p-title"
                required
                placeholder="Cobertura Duplex com Terraço"
                value={form.title}
                onChange={(e) => setForm({ ...form, title: e.target.value })}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <FieldLabel htmlFor="p-type">Tipo</FieldLabel>
              <Select
                id="p-type"
                value={form.property_type}
                onChange={(e) => setForm({ ...form, property_type: e.target.value })}
              >
                <option value="apartment">Apartamento</option>
                <option value="house">Casa</option>
                <option value="penthouse">Cobertura</option>
                <option value="commercial">Comercial</option>
                <option value="land">Terreno</option>
              </Select>
            </div>
            <div>
              <FieldLabel htmlFor="p-purpose">Finalidade</FieldLabel>
              <Select
                id="p-purpose"
                value={form.purpose}
                onChange={(e) => setForm({ ...form, purpose: e.target.value })}
              >
                <option value="sale">Venda</option>
                <option value="rent">Locação</option>
                <option value="sale_and_rent">Venda e Locação</option>
              </Select>
            </div>
            <div>
              <FieldLabel htmlFor="p-vis">Visibilidade</FieldLabel>
              <Select
                id="p-vis"
                value={form.visibility}
                onChange={(e) => setForm({ ...form, visibility: e.target.value })}
              >
                <option value="organization">Organização</option>
                <option value="shared">Compartilhado</option>
                <option value="private">Privado</option>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="p-sale">Valor de venda (R$)</FieldLabel>
              <Input
                id="p-sale"
                placeholder="1250000.00"
                value={form.sale_price}
                onChange={(e) => setForm({ ...form, sale_price: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel htmlFor="p-rent">Valor de locação (R$/mês)</FieldLabel>
              <Input
                id="p-rent"
                placeholder="6500.00"
                value={form.rent_price}
                onChange={(e) => setForm({ ...form, rent_price: e.target.value })}
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <FieldLabel htmlFor="p-city">Cidade</FieldLabel>
              <Input
                id="p-city"
                placeholder="São Paulo"
                value={form.city}
                onChange={(e) => setForm({ ...form, city: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel htmlFor="p-neigh">Bairro</FieldLabel>
              <Input
                id="p-neigh"
                placeholder="Jardins"
                value={form.neighborhood}
                onChange={(e) => setForm({ ...form, neighborhood: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel htmlFor="p-uf">UF</FieldLabel>
              <Input
                id="p-uf"
                maxLength={2}
                value={form.state}
                onChange={(e) => setForm({ ...form, state: e.target.value.toUpperCase() })}
              />
            </div>
          </div>

          <div>
            <FieldLabel htmlFor="p-desc">Descrição</FieldLabel>
            <Textarea
              id="p-desc"
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>

          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setCreateOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit">Salvar como Rascunho</Button>
          </div>
        </form>
      </Modal>

      {/* Property Detail Drawer */}
      <Drawer
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={detail ? `${detail.code} · ${detail.title}` : ''}
        subtitle={
          detail
            ? `${[detail.neighborhood, detail.city, detail.state].filter(Boolean).join(', ')} · ${
                LABELS.propertyStatus[detail.status] ?? detail.status
              }`
            : ''
        }
      >
        {detail && (
          <div className="space-y-6">
            <div className="flex items-center justify-between rounded-xl border border-slate-200 dark:border-slate-800 p-4">
              <div>
                <p className="text-xs text-slate-500">Valor Principal</p>
                <p className="text-lg font-bold font-mono text-slate-900 dark:text-white" data-numeric="true">
                  {detail.salePrice ? formatBRL(detail.salePrice) : formatBRL(detail.rentPrice)}
                </p>
              </div>
              {detail.status === 'draft' ? (
                <Button onClick={() => void handlePublish(detail)}>
                  <Check className="h-4 w-4" />
                  <span>Disponibilizar no Catálogo</span>
                </Button>
              ) : (
                <StatusText label={LABELS.propertyStatus[detail.status] ?? detail.status} tone={statusTone(detail.status)} />
              )}
            </div>

            {/* Authorizations */}
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <ShieldCheck className="h-3.5 w-3.5" />
                <span>Autorizações Comerciais</span>
              </h3>

              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 text-xs">
                {detail.authorizations.length === 0 ? (
                  <p className="p-3 text-slate-500">Nenhuma autorização cadastrada.</p>
                ) : (
                  detail.authorizations.map((a) => (
                    <div key={a.id} className="p-3 flex items-center justify-between">
                      <div>
                        <p className="font-semibold">
                          {LABELS.propertyPurpose[a.authorizationType] ?? a.authorizationType}
                        </p>
                        <p className="text-slate-500" data-numeric="true">
                          Vigência: {formatDateBR(a.validFrom)} até {formatDateBR(a.expiresAt)}
                        </p>
                      </div>
                      <StatusText
                        label={a.status === 'authorized' ? 'Autorizada' : a.status}
                        tone={a.status === 'authorized' ? 'green' : 'amber'}
                      />
                    </div>
                  ))
                )}
              </div>

              <form
                onSubmit={handleAddAuthorization}
                className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-3"
              >
                <p className="text-xs font-medium text-slate-700 dark:text-slate-200">Registrar autorização</p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <Select
                    value={authForm.authorization_type}
                    onChange={(e) => setAuthForm({ ...authForm, authorization_type: e.target.value })}
                  >
                    <option value="sale">Venda</option>
                    <option value="rent">Locação</option>
                    <option value="sale_and_rent">Venda e Locação</option>
                    <option value="publication">Divulgação</option>
                  </Select>
                  <Select
                    value={authForm.status}
                    onChange={(e) => setAuthForm({ ...authForm, status: e.target.value })}
                  >
                    <option value="authorized">Autorizada</option>
                    <option value="pending">Pendente</option>
                    <option value="not_required">Dispensada</option>
                  </Select>
                  <Input
                    type="date"
                    value={authForm.valid_from}
                    onChange={(e) => setAuthForm({ ...authForm, valid_from: e.target.value })}
                  />
                  <Input
                    type="date"
                    value={authForm.expires_at}
                    onChange={(e) => setAuthForm({ ...authForm, expires_at: e.target.value })}
                  />
                </div>
                <Button size="sm" type="submit" variant="secondary">
                  Salvar Autorização
                </Button>
              </form>
            </div>

            {/* Owners */}
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <Users className="h-3.5 w-3.5" />
                <span>Proprietários (teto 100%)</span>
              </h3>

              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 text-xs">
                {detail.owners.length === 0 ? (
                  <p className="p-3 text-slate-500">Nenhum proprietário vinculado.</p>
                ) : (
                  detail.owners.map((o) => (
                    <div key={o.id} className="p-3 flex items-center justify-between">
                      <div>
                        <p className="font-semibold">{o.contactName}</p>
                        <p className="text-slate-500">{o.isPrimary ? 'Principal' : 'Coproprietário'}</p>
                      </div>
                      <span className="font-mono font-semibold" data-numeric="true">
                        {o.ownershipPercentage ? `${o.ownershipPercentage}%` : '—'}
                      </span>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={handleAddOwner} className="flex flex-col sm:flex-row gap-2">
                <Select value={ownerContactId} onChange={(e) => setOwnerContactId(e.target.value)}>
                  <option value="">Selecionar contato...</option>
                  {contacts.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </Select>
                <Input
                  className="sm:w-32"
                  placeholder="50.00"
                  value={ownerPct}
                  onChange={(e) => setOwnerPct(e.target.value)}
                />
                <Button type="submit" size="sm" variant="secondary" disabled={!ownerContactId}>
                  Vincular
                </Button>
              </form>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
