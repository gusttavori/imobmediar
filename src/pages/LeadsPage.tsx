import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { ArrowRightCircle, FileUp, MessageSquarePlus, Plus, RefreshCw, Search, XCircle } from 'lucide-react';
import { apiRequest, formatBRL, formatDateTimeBR, LABELS } from '../lib/api';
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

interface LeadItem {
  id: string;
  title: string;
  description: string | null;
  contactId: string | null;
  sourceId: string | null;
  operationType: string | null;
  propertyType: string | null;
  minPrice: string | null;
  maxPrice: string | null;
  status: string;
  priority: string;
  responsibleMemberId: string | null;
  createdAt: string;
}

interface LeadSource {
  id: string;
  name: string;
  sourceType: string;
}

interface Pipeline {
  id: string;
  name: string;
  operationType: string;
  stages: Array<{ id: string; name: string; stageType: string }>;
}

interface ImportBatch {
  id: string;
  fileName: string;
  totalRows: number;
  importedRows: number;
  failedRows: number;
  status: string;
  createdAt: string;
}

export function LeadsPage() {
  const { sessionData } = useAuth();
  const orgId = sessionData?.activeOrganization?.organizationId;
  const memberId = sessionData?.activeOrganization?.memberId;

  const [leads, setLeads] = useState<LeadItem[]>([]);
  const [sources, setSources] = useState<LeadSource[]>([]);
  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [imports, setImports] = useState<ImportBatch[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [convertTarget, setConvertTarget] = useState<LeadItem | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [selectedLead, setSelectedLead] = useState<LeadItem | null>(null);
  const [interactions, setInteractions] = useState<Array<{ id: string; interactionType: string; description: string; occurredAt: string }>>([]);
  const [interactionNote, setInteractionNote] = useState('');

  const [form, setForm] = useState({
    title: '',
    description: '',
    operation_type: 'buy',
    property_type: 'apartment',
    max_price: '',
    priority: 'normal',
    source_id: '',
  });

  const [convertForm, setConvertForm] = useState({
    pipeline_id: '',
    stage_id: '',
    title: '',
    operation_type: 'buy',
    estimated_value: '',
  });

  const [csvName, setCsvName] = useState('leads.csv');
  const [csvText, setCsvText] = useState('titulo,nome,email,telefone,operacao,orcamento\n');
  const [importing, setImporting] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '50' });
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter) qs.set('status', statusFilter);
      const [leadRes, srcRes, pipeRes] = await Promise.all([
        apiRequest<{ data: LeadItem[] }>(`/leads?${qs.toString()}`),
        apiRequest<{ data: LeadSource[] }>('/lead-sources'),
        apiRequest<{ data: Pipeline[] }>('/pipelines'),
      ]);
      setLeads(leadRes.data);
      setSources(srcRes.data);
      setPipelines(pipeRes.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar leads.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [statusFilter, orgId]);

  const loadImports = async () => {
    try {
      const res = await apiRequest<{ data: ImportBatch[] }>('/lead-imports');
      setImports(res.data);
    } catch {
      // ignore if user lacks import permission
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await apiRequest('/leads', {
        method: 'POST',
        body: {
          title: form.title.trim(),
          description: form.description.trim() || null,
          operation_type: form.operation_type,
          property_type: form.property_type,
          max_price: form.max_price.trim() || null,
          priority: form.priority,
          source_id: form.source_id || null,
        },
      });
      setCreateOpen(false);
      setForm({
        title: '',
        description: '',
        operation_type: 'buy',
        property_type: 'apartment',
        max_price: '',
        priority: 'normal',
        source_id: '',
      });
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar lead.');
    }
  };

  const openConvert = (lead: LeadItem) => {
    const op = lead.operationType === 'rent' ? 'rent' : lead.operationType === 'sell' ? 'sell' : 'buy';
    const matchingPipe = pipelines.find((p) => p.operationType === op) ?? pipelines[0];
    const openStage = matchingPipe?.stages.find((s) => s.stageType === 'open');
    setConvertTarget(lead);
    setConvertForm({
      pipeline_id: matchingPipe?.id ?? '',
      stage_id: openStage?.id ?? '',
      title: lead.title,
      operation_type: op,
      estimated_value: lead.maxPrice ?? lead.minPrice ?? '',
    });
  };

  const handleConvert = async (e: FormEvent) => {
    e.preventDefault();
    if (!convertTarget || !memberId) return;
    setError(null);
    try {
      await apiRequest(`/leads/${convertTarget.id}/convert`, {
        method: 'POST',
        idempotent: true,
        body: {
          pipeline_id: convertForm.pipeline_id,
          stage_id: convertForm.stage_id,
          title: convertForm.title.trim(),
          operation_type: convertForm.operation_type,
          estimated_value: convertForm.estimated_value.trim() || null,
          responsible_member_id: memberId,
        },
      });
      setConvertTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Falha ao converter lead.');
    }
  };

  const handleDiscard = async (lead: LeadItem) => {
    await apiRequest(`/leads/${lead.id}/discard`, {
      method: 'POST',
      body: { reason: 'Sem aderência no momento' },
    });
    await load();
  };

  const handleCsvUpload = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setCsvName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  const runCsvImport = async (e: FormEvent) => {
    e.preventDefault();
    setImporting(true);
    setError(null);
    try {
      await apiRequest('/lead-imports', {
        method: 'POST',
        body: {
          file_name: csvName || 'leads.csv',
          csv_content: csvText,
          mapping: {
            title: 'titulo',
            contact_name: 'nome',
            contact_email: 'email',
            contact_phone: 'telefone',
            operation_type: 'operacao',
            max_price: 'orcamento',
          },
        },
      });
      await Promise.all([load(), loadImports()]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro na importação CSV.');
    } finally {
      setImporting(false);
    }
  };

  const openDetail = async (lead: LeadItem) => {
    setSelectedLead(lead);
    const res = await apiRequest<{ data: typeof interactions }>(`/leads/${lead.id}/interactions`);
    setInteractions(res.data);
  };

  const addInteraction = async () => {
    if (!selectedLead || !interactionNote.trim()) return;
    await apiRequest('/interactions', {
      method: 'POST',
      body: {
        lead_id: selectedLead.id,
        contact_id: selectedLead.contactId,
        interaction_type: 'whatsapp',
        description: interactionNote.trim(),
      },
    });
    setInteractionNote('');
    await openDetail(selectedLead);
  };

  const statusTone = (status: string) => {
    if (status === 'converted') return 'green' as const;
    if (status === 'qualified') return 'blue' as const;
    if (status === 'discarded') return 'red' as const;
    if (status === 'contacted') return 'amber' as const;
    return 'neutral' as const;
  };

  const selectedPipe = pipelines.find((p) => p.id === convertForm.pipeline_id);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Leads & Captação</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Qualifique contatos interessados, importe lotes via CSV e converta em oportunidades.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            onClick={() => {
              setImportOpen(true);
              void loadImports();
            }}
          >
            <FileUp className="h-4 w-4" />
            <span>Importar CSV</span>
          </Button>
          <Button onClick={() => setCreateOpen(true)}>
            <Plus className="h-4 w-4" />
            <span>Novo Lead</span>
          </Button>
        </div>
      </div>

      <Card className="p-4 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-2.5" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && void load()}
            placeholder="Buscar leads..."
            className="pl-9"
          />
        </div>
        <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)} className="sm:w-48">
          <option value="">Todos os status</option>
          <option value="new">Novo</option>
          <option value="contacted">Contatado</option>
          <option value="qualified">Qualificado</option>
          <option value="converted">Convertido</option>
          <option value="discarded">Descartado</option>
        </Select>
        <Button variant="secondary" onClick={() => void load()}>
          Filtrar
        </Button>
      </Card>

      {error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">{error}</div>
      ) : null}

      {loading ? (
        <Card className="p-8 text-center text-xs text-slate-500">Carregando leads...</Card>
      ) : leads.length === 0 ? (
        <EmptyState
          title="Nenhum lead encontrado"
          description="Adicione um lead manualmente ou importe sua planilha CSV."
          action={<Button onClick={() => setCreateOpen(true)}>Novo Lead</Button>}
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Lead / Interesse</th>
                  <th className="py-3 px-4">Operação & Orçamento</th>
                  <th className="py-3 px-4">Prioridade</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {leads.map((l) => (
                  <tr
                    key={l.id}
                    className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40 cursor-pointer"
                    onClick={() => void openDetail(l)}
                  >
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900 dark:text-slate-100">{l.title}</p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        {sources.find((s) => s.id === l.sourceId)?.name ?? 'Origem direta'} ·{' '}
                        <span data-numeric="true">{formatDateTimeBR(l.createdAt)}</span>
                      </p>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        {LABELS.operationType[l.operationType ?? 'buy'] ?? 'Compra'}
                      </span>
                      <p className="font-mono text-slate-500" data-numeric="true">
                        {l.maxPrice ? `Até ${formatBRL(l.maxPrice)}` : 'Orçamento aberto'}
                      </p>
                    </td>
                    <td className="py-3 px-4 text-xs text-slate-600 dark:text-slate-300">
                      {LABELS.priority[l.priority] ?? l.priority}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText
                        label={LABELS.leadStatus[l.status] ?? l.status}
                        tone={statusTone(l.status)}
                      />
                    </td>
                    <td className="py-3 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                      {l.status !== 'converted' && l.status !== 'discarded' ? (
                        <div className="inline-flex items-center gap-1.5">
                          <Button size="sm" onClick={() => openConvert(l)}>
                            <ArrowRightCircle className="h-3.5 w-3.5" />
                            <span>Converter</span>
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => void handleDiscard(l)}>
                            <XCircle className="h-3.5 w-3.5 text-slate-400" />
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Create Lead Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Novo Lead">
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <FieldLabel htmlFor="l-title" required>
              Título do interesse
            </FieldLabel>
            <Input
              id="l-title"
              required
              placeholder="Ex.: Apartamento 3 dormitórios em Pinheiros"
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <FieldLabel htmlFor="l-op">Operação</FieldLabel>
              <Select
                id="l-op"
                value={form.operation_type}
                onChange={(e) => setForm({ ...form, operation_type: e.target.value })}
              >
                <option value="buy">Compra</option>
                <option value="rent">Locação</option>
                <option value="sell">Captação / Venda</option>
              </Select>
            </div>
            <div>
              <FieldLabel htmlFor="l-prio">Prioridade</FieldLabel>
              <Select
                id="l-prio"
                value={form.priority}
                onChange={(e) => setForm({ ...form, priority: e.target.value })}
              >
                <option value="low">Baixa</option>
                <option value="normal">Normal</option>
                <option value="high">Alta</option>
                <option value="urgent">Urgente</option>
              </Select>
            </div>
            <div>
              <FieldLabel htmlFor="l-max">Orçamento máximo</FieldLabel>
              <Input
                id="l-max"
                placeholder="950000.00"
                value={form.max_price}
                onChange={(e) => setForm({ ...form, max_price: e.target.value })}
              />
            </div>
          </div>
          <div>
            <FieldLabel htmlFor="l-src">Origem</FieldLabel>
            <Select
              id="l-src"
              value={form.source_id}
              onChange={(e) => setForm({ ...form, source_id: e.target.value })}
            >
              <option value="">Selecionar origem...</option>
              {sources.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <FieldLabel htmlFor="l-desc">Descrição</FieldLabel>
            <Textarea
              id="l-desc"
              rows={2}
              value={form.description}
              onChange={(e) => setForm({ ...form, description: e.target.value })}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setCreateOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit">Criar Lead</Button>
          </div>
        </form>
      </Modal>

      {/* Convert Modal */}
      <Modal
        open={Boolean(convertTarget)}
        onClose={() => setConvertTarget(null)}
        title="Converter Lead em Oportunidade"
        subtitle="Operação atômica e idempotente: preserva vínculo com o lead original."
      >
        <form onSubmit={handleConvert} className="space-y-4">
          <div>
            <FieldLabel htmlFor="cv-title" required>
              Título da Oportunidade
            </FieldLabel>
            <Input
              id="cv-title"
              required
              value={convertForm.title}
              onChange={(e) => setConvertForm({ ...convertForm, title: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="cv-pipe" required>
                Funil
              </FieldLabel>
              <Select
                id="cv-pipe"
                value={convertForm.pipeline_id}
                onChange={(e) => {
                  const pipe = pipelines.find((p) => p.id === e.target.value);
                  const firstOpen = pipe?.stages.find((s) => s.stageType === 'open');
                  setConvertForm({
                    ...convertForm,
                    pipeline_id: e.target.value,
                    stage_id: firstOpen?.id ?? '',
                  });
                }}
              >
                {pipelines.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </Select>
            </div>
            <div>
              <FieldLabel htmlFor="cv-stage" required>
                Etapa inicial
              </FieldLabel>
              <Select
                id="cv-stage"
                value={convertForm.stage_id}
                onChange={(e) => setConvertForm({ ...convertForm, stage_id: e.target.value })}
              >
                {(selectedPipe?.stages ?? [])
                  .filter((s) => s.stageType === 'open')
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </Select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="cv-op">Modalidade</FieldLabel>
              <Select
                id="cv-op"
                value={convertForm.operation_type}
                onChange={(e) => setConvertForm({ ...convertForm, operation_type: e.target.value })}
              >
                <option value="buy">Compra</option>
                <option value="sell">Venda / Captação</option>
                <option value="rent">Locação</option>
              </Select>
            </div>
            <div>
              <FieldLabel htmlFor="cv-val">Valor estimado (R$)</FieldLabel>
              <Input
                id="cv-val"
                placeholder="850000.00"
                value={convertForm.estimated_value}
                onChange={(e) => setConvertForm({ ...convertForm, estimated_value: e.target.value })}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setConvertTarget(null)}>
              Cancelar
            </Button>
            <Button type="submit">Confirmar Conversão</Button>
          </div>
        </form>
      </Modal>

      {/* CSV Import Modal */}
      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Importação de Leads via CSV"
        subtitle="Colunas esperadas: titulo, nome, email, telefone, operacao (buy/rent/sell), orcamento."
        maxWidth="max-w-2xl"
      >
        <form onSubmit={runCsvImport} className="space-y-4">
          <div className="flex items-center justify-between gap-3">
            <input type="file" accept=".csv,text/csv" onChange={handleCsvUpload} className="text-xs" />
            <Button type="submit" disabled={importing}>
              {importing ? 'Processando...' : 'Executar Importação'}
            </Button>
          </div>
          <Textarea
            rows={5}
            className="font-mono text-xs"
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
          />
        </form>

        {imports.length > 0 && (
          <div className="mt-5 border-t border-slate-200 dark:border-slate-800 pt-4 space-y-2">
            <h3 className="text-xs font-semibold text-slate-700 dark:text-slate-200">Lotes recentes</h3>
            <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
              {imports.map((b) => (
                <div key={b.id} className="py-2 flex items-center justify-between">
                  <div>
                    <p className="font-medium">{b.fileName}</p>
                    <p className="text-slate-500" data-numeric="true">
                      {b.importedRows} importados · {b.failedRows} falhas · Total {b.totalRows}
                    </p>
                  </div>
                  {b.failedRows > 0 ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        await apiRequest(`/lead-imports/${b.id}/retry`, { method: 'POST' });
                        await Promise.all([load(), loadImports()]);
                      }}
                    >
                      <RefreshCw className="h-3 w-3" />
                      <span>Reprocessar</span>
                    </Button>
                  ) : (
                    <StatusText label="Concluído" tone="green" />
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </Modal>

      {/* Lead Detail Drawer */}
      <Drawer
        open={Boolean(selectedLead)}
        onClose={() => setSelectedLead(null)}
        title={selectedLead?.title ?? ''}
        subtitle={selectedLead ? LABELS.leadStatus[selectedLead.status] : ''}
      >
        {selectedLead && (
          <div className="space-y-5">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 text-xs space-y-2">
              <p className="text-slate-500">Descrição</p>
              <p className="text-slate-800 dark:text-slate-200">{selectedLead.description ?? 'Sem descrição.'}</p>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                <MessageSquarePlus className="h-3.5 w-3.5" />
                <span>Registrar Interação (append-only)</span>
              </p>
              <div className="flex gap-2">
                <Input
                  placeholder="Ex.: Retorno via WhatsApp, cliente solicitou visita..."
                  value={interactionNote}
                  onChange={(e) => setInteractionNote(e.target.value)}
                />
                <Button onClick={addInteraction} disabled={!interactionNote.trim()}>
                  Registrar
                </Button>
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 mt-3">
                {interactions.length === 0 ? (
                  <p className="p-4 text-xs text-slate-500">Nenhuma interação registrada.</p>
                ) : (
                  interactions.map((i) => (
                    <div key={i.id} className="p-3 text-xs flex justify-between gap-2">
                      <div>
                        <span className="font-semibold uppercase text-[10px] text-blue-600">{i.interactionType}</span>
                        <p className="mt-0.5 text-slate-800 dark:text-slate-200">{i.description}</p>
                      </div>
                      <span className="text-[11px] text-slate-400 shrink-0" data-numeric="true">
                        {formatDateTimeBR(i.occurredAt)}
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
