import { useEffect, useState, type FormEvent } from 'react';
import { Award, Plus, XCircle, FileText, ArrowRight } from 'lucide-react';
import { apiRequest, formatBRL, formatDateBR, LABELS } from '../lib/api';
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

interface Pipeline {
  id: string;
  name: string;
  operationType: string;
  stages: Array<{ id: string; name: string; position: number; stageType: string; color: string | null }>;
}

interface OpportunityItem {
  id: string;
  pipelineId: string;
  stageId: string;
  title: string;
  operationType: string;
  estimatedValue: string | null;
  probability: number;
  expectedCloseDate: string | null;
  status: string;
  lostReason: string | null;
  contacts: Array<{ contactId: string; contactName: string }>;
  properties: Array<{ propertyId: string; propertyTitle: string; propertyCode: string }>;
}

interface ProposalItem {
  id: string;
  proposalType: string;
  amount: string;
  status: string;
  validUntil: string | null;
  conditions: string | null;
}

export function PipelinePage() {
  const { sessionData } = useAuth();
  const memberId = sessionData?.activeOrganization?.memberId;

  const [pipelines, setPipelines] = useState<Pipeline[]>([]);
  const [activePipelineId, setActivePipelineId] = useState('');
  const [opportunities, setOpportunities] = useState<OpportunityItem[]>([]);
  const [properties, setProperties] = useState<Array<{ id: string; code: string; title: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [winTarget, setWinTarget] = useState<OpportunityItem | null>(null);
  const [loseTarget, setLoseTarget] = useState<OpportunityItem | null>(null);
  const [detail, setDetail] = useState<OpportunityItem | null>(null);
  const [proposals, setProposals] = useState<ProposalItem[]>([]);

  const [createForm, setCreateForm] = useState({
    title: '',
    operation_type: 'buy',
    stage_id: '',
    estimated_value: '',
    property_id: '',
  });

  const [winForm, setWinForm] = useState({
    transaction_type: 'sale',
    gross_amount: '',
    commission_total_amount: '',
    transaction_date: new Date().toISOString().slice(0, 10),
    contract_start_date: '',
    contract_end_date: '',
    property_id: '',
  });

  const [loseReason, setLoseReason] = useState('');
  const [proposalAmount, setProposalAmount] = useState('');
  const [proposalConditions, setProposalConditions] = useState('');

  const loadAll = async (pipelineIdOverride?: string) => {
    setLoading(true);
    setError(null);
    try {
      const [pipeRes, propRes] = await Promise.all([
        apiRequest<{ data: Pipeline[] }>('/pipelines'),
        apiRequest<{ data: Array<{ id: string; code: string; title: string }> }>('/properties?limit=100'),
      ]);
      setPipelines(pipeRes.data);
      setProperties(propRes.data);

      const chosenId = pipelineIdOverride || activePipelineId || pipeRes.data[0]?.id || '';
      setActivePipelineId(chosenId);

      if (chosenId) {
        const oppRes = await apiRequest<{ data: OpportunityItem[] }>(
          `/opportunities?pipeline_id=${chosenId}&limit=100`
        );
        setOpportunities(oppRes.data);
      } else {
        setOpportunities([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar funil.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [sessionData?.activeOrganization?.organizationId]);

  const activePipeline = pipelines.find((p) => p.id === activePipelineId);

  const handleSelectPipeline = async (id: string) => {
    setActivePipelineId(id);
    const oppRes = await apiRequest<{ data: OpportunityItem[] }>(`/opportunities?pipeline_id=${id}&limit=100`);
    setOpportunities(oppRes.data);
  };

  const handleCreateOpp = async (e: FormEvent) => {
    e.preventDefault();
    if (!activePipeline || !memberId) return;
    setError(null);
    try {
      const openStage =
        createForm.stage_id || activePipeline.stages.find((s) => s.stageType === 'open')?.id || '';
      await apiRequest('/opportunities', {
        method: 'POST',
        body: {
          pipeline_id: activePipeline.id,
          stage_id: openStage,
          title: createForm.title.trim(),
          operation_type: createForm.operation_type,
          estimated_value: createForm.estimated_value.trim() || null,
          responsible_member_id: memberId,
          property_ids: createForm.property_id ? [createForm.property_id] : [],
        },
      });
      setCreateOpen(false);
      setCreateForm({ title: '', operation_type: 'buy', stage_id: '', estimated_value: '', property_id: '' });
      await handleSelectPipeline(activePipeline.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao criar oportunidade.');
    }
  };

  const handleMoveStage = async (oppId: string, nextStageId: string) => {
    setError(null);
    const targetStage = activePipeline?.stages.find((s) => s.id === nextStageId);
    const opp = opportunities.find((o) => o.id === oppId);
    if (!opp || !targetStage) return;

    if (targetStage.stageType === 'won') {
      openWinModal(opp);
      return;
    }
    if (targetStage.stageType === 'lost') {
      setLoseTarget(opp);
      setLoseReason('');
      return;
    }

    try {
      await apiRequest(`/opportunities/${oppId}/move-stage`, {
        method: 'POST',
        body: { stage_id: nextStageId },
      });
      await handleSelectPipeline(activePipeline!.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao mover oportunidade.');
    }
  };

  const openWinModal = (opp: OpportunityItem) => {
    const isRent = opp.operationType === 'rent';
    const val = opp.estimatedValue ?? '500000.00';
    const comm = isRent ? val : (Number(val) * 0.05).toFixed(2);
    setWinTarget(opp);
    setWinForm({
      transaction_type: isRent ? 'rent' : 'sale',
      gross_amount: val,
      commission_total_amount: comm,
      transaction_date: new Date().toISOString().slice(0, 10),
      contract_start_date: isRent ? new Date().toISOString().slice(0, 10) : '',
      contract_end_date: '',
      property_id: opp.properties[0]?.propertyId ?? '',
    });
  };

  const handleWin = async (e: FormEvent) => {
    e.preventDefault();
    if (!winTarget) return;
    setError(null);
    try {
      await apiRequest(`/opportunities/${winTarget.id}/win`, {
        method: 'POST',
        idempotent: true,
        body: {
          transaction: {
            transaction_type: winForm.transaction_type,
            gross_amount: winForm.gross_amount.trim(),
            commission_total_amount: winForm.commission_total_amount.trim(),
            transaction_date: winForm.transaction_date,
            contract_start_date: winForm.contract_start_date || null,
            contract_end_date: winForm.contract_end_date || null,
            property_id: winForm.property_id || null,
          },
        },
      });
      setWinTarget(null);
      await handleSelectPipeline(activePipeline!.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao fechar oportunidade.');
    }
  };

  const handleLose = async (e: FormEvent) => {
    e.preventDefault();
    if (!loseTarget || !activePipeline) return;
    const lostStage = activePipeline.stages.find((s) => s.stageType === 'lost');
    if (!lostStage) return;
    setError(null);
    try {
      await apiRequest(`/opportunities/${loseTarget.id}/lose`, {
        method: 'POST',
        body: { stage_id: lostStage.id, lost_reason: loseReason.trim() },
      });
      setLoseTarget(null);
      await handleSelectPipeline(activePipeline.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao encerrar oportunidade.');
    }
  };

  const openDetail = async (opp: OpportunityItem) => {
    setDetail(opp);
    const res = await apiRequest<{ data: ProposalItem[] }>(`/proposals?opportunity_id=${opp.id}`);
    setProposals(res.data);
  };

  const handleCreateProposal = async (e: FormEvent) => {
    e.preventDefault();
    if (!detail || !proposalAmount.trim()) return;
    await apiRequest('/proposals', {
      method: 'POST',
      body: {
        opportunity_id: detail.id,
        property_id: detail.properties[0]?.propertyId ?? null,
        contact_id: detail.contacts[0]?.contactId ?? null,
        proposal_type: detail.operationType === 'rent' ? 'rent' : detail.operationType === 'sell' ? 'sell' : 'buy',
        amount: proposalAmount.trim(),
        conditions: proposalConditions.trim() || null,
      },
    });
    setProposalAmount('');
    setProposalConditions('');
    await openDetail(detail);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Funil de Oportunidades</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Mova negociações por etapa, emita propostas e registre fechamentos financeiros.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Select
            aria-label="Selecionar funil"
            value={activePipelineId}
            onChange={(e) => void handleSelectPipeline(e.target.value)}
            className="w-56"
          >
            {pipelines.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <Button onClick={() => setCreateOpen(true)} disabled={!activePipeline}>
            <Plus className="h-4 w-4" />
            <span>Nova Oportunidade</span>
          </Button>
        </div>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      ) : null}

      {loading || !activePipeline ? (
        <Card className="p-8 text-center text-xs text-slate-500">Carregando quadro Kanban...</Card>
      ) : (
        <div className="flex gap-4 overflow-x-auto pb-4">
          {activePipeline.stages.map((stage) => {
            const stageOpps = opportunities.filter((o) => o.stageId === stage.id);
            const stageTotal = stageOpps.reduce((sum, o) => sum + (Number(o.estimatedValue) || 0), 0);
            return (
              <div
                key={stage.id}
                className="w-80 shrink-0 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex flex-col"
              >
                <div className="p-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: stage.color ?? '#2563EB' }}
                    />
                    <h2 className="truncate text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">
                      {stage.name}
                    </h2>
                  </div>
                  <span className="font-mono text-xs font-semibold text-slate-500" data-numeric="true">
                    {stageOpps.length}
                  </span>
                </div>
                <div className="px-3.5 py-2 border-b border-slate-200/70 dark:border-slate-800 text-[11px] font-mono text-slate-500" data-numeric="true">
                  {formatBRL(stageTotal)}
                </div>

                <div className="p-3 space-y-3 flex-1">
                  {stageOpps.length === 0 ? (
                    <p className="py-8 text-center text-xs text-slate-400">Sem oportunidades nesta etapa</p>
                  ) : (
                    stageOpps.map((opp) => (
                      <Card key={opp.id} className="p-3.5 space-y-2.5">
                        <div
                          className="cursor-pointer space-y-1"
                          onClick={() => void openDetail(opp)}
                        >
                          <p className="text-sm font-semibold text-slate-900 dark:text-white leading-snug hover:text-blue-600">
                            {opp.title}
                          </p>
                          <p className="text-xs font-mono font-bold text-slate-700 dark:text-slate-200" data-numeric="true">
                            {formatBRL(opp.estimatedValue)}
                          </p>
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {opp.contacts[0]?.contactName ?? 'Sem contato'} ·{' '}
                            {opp.properties[0]?.propertyCode ?? 'Sem imóvel'}
                          </p>
                        </div>

                        {opp.status === 'open' ? (
                          <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                            <Select
                              aria-label={`Mover etapa de ${opp.title}`}
                              value={opp.stageId}
                              onChange={(e) => void handleMoveStage(opp.id, e.target.value)}
                              className="text-xs py-1"
                            >
                              {activePipeline.stages.map((s) => (
                                <option key={s.id} value={s.id}>
                                  Etapa: {s.name}
                                </option>
                              ))}
                            </Select>
                            <div className="flex gap-1.5">
                              <Button size="sm" className="flex-1" onClick={() => openWinModal(opp)}>
                                <Award className="h-3.5 w-3.5" />
                                <span>Ganhar</span>
                              </Button>
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  setLoseTarget(opp);
                                  setLoseReason('');
                                }}
                              >
                                <XCircle className="h-3.5 w-3.5 text-red-500" />
                              </Button>
                            </div>
                          </div>
                        ) : (
                          <div className="pt-1">
                            <StatusText
                              label={opp.status === 'won' ? 'Negócio ganho' : 'Perdido'}
                              tone={opp.status === 'won' ? 'green' : 'red'}
                            />
                          </div>
                        )}
                      </Card>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create Opportunity Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Nova Oportunidade">
        <form onSubmit={handleCreateOpp} className="space-y-4">
          <div>
            <FieldLabel htmlFor="opp-title" required>
              Título da negociação
            </FieldLabel>
            <Input
              id="opp-title"
              required
              placeholder="Ex.: Compra Apartamento Jardins — João"
              value={createForm.title}
              onChange={(e) => setCreateForm({ ...createForm, title: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="opp-op">Modalidade</FieldLabel>
              <Select
                id="opp-op"
                value={createForm.operation_type}
                onChange={(e) => setCreateForm({ ...createForm, operation_type: e.target.value })}
              >
                <option value="buy">Compra</option>
                <option value="sell">Venda / Captação</option>
                <option value="rent">Locação</option>
              </Select>
            </div>
            <div>
              <FieldLabel htmlFor="opp-val">Valor estimado (R$)</FieldLabel>
              <Input
                id="opp-val"
                placeholder="950000.00"
                value={createForm.estimated_value}
                onChange={(e) => setCreateForm({ ...createForm, estimated_value: e.target.value })}
              />
            </div>
          </div>
          <div>
            <FieldLabel htmlFor="opp-prop">Imóvel vinculado</FieldLabel>
            <Select
              id="opp-prop"
              value={createForm.property_id}
              onChange={(e) => setCreateForm({ ...createForm, property_id: e.target.value })}
            >
              <option value="">Opcional...</option>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.title}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setCreateOpen(false)}>
              Cancelar
            </Button>
            <Button type="submit">Criar Oportunidade</Button>
          </div>
        </form>
      </Modal>

      {/* Win Modal */}
      <Modal
        open={Boolean(winTarget)}
        onClose={() => setWinTarget(null)}
        title="Registrar Fechamento (Ganho)"
        subtitle="Gera transação confirmada e habilita rateio de comissões."
      >
        <form onSubmit={handleWin} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="w-type">Tipo de transação</FieldLabel>
              <Select
                id="w-type"
                value={winForm.transaction_type}
                onChange={(e) => setWinForm({ ...winForm, transaction_type: e.target.value })}
              >
                <option value="sale">Venda</option>
                <option value="rent">Locação</option>
              </Select>
            </div>
            <div>
              <FieldLabel htmlFor="w-date" required>
                Data da transação
              </FieldLabel>
              <Input
                id="w-date"
                type="date"
                required
                value={winForm.transaction_date}
                onChange={(e) => setWinForm({ ...winForm, transaction_date: e.target.value })}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="w-gross" required>
                Valor bruto (R$)
              </FieldLabel>
              <Input
                id="w-gross"
                required
                value={winForm.gross_amount}
                onChange={(e) => setWinForm({ ...winForm, gross_amount: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel htmlFor="w-comm" required>
                Comissão total (R$)
              </FieldLabel>
              <Input
                id="w-comm"
                required
                value={winForm.commission_total_amount}
                onChange={(e) => setWinForm({ ...winForm, commission_total_amount: e.target.value })}
              />
            </div>
          </div>
          {winForm.transaction_type === 'rent' && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <FieldLabel htmlFor="w-start">Início do contrato</FieldLabel>
                <Input
                  id="w-start"
                  type="date"
                  value={winForm.contract_start_date}
                  onChange={(e) => setWinForm({ ...winForm, contract_start_date: e.target.value })}
                />
              </div>
              <div>
                <FieldLabel htmlFor="w-end">Fim do contrato</FieldLabel>
                <Input
                  id="w-end"
                  type="date"
                  value={winForm.contract_end_date}
                  onChange={(e) => setWinForm({ ...winForm, contract_end_date: e.target.value })}
                />
              </div>
            </div>
          )}
          <div>
            <FieldLabel htmlFor="w-prop">Imóvel da transação (autorização será validada)</FieldLabel>
            <Select
              id="w-prop"
              value={winForm.property_id}
              onChange={(e) => setWinForm({ ...winForm, property_id: e.target.value })}
            >
              <option value="">Sem imóvel específico</option>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.title}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setWinTarget(null)}>
              Cancelar
            </Button>
            <Button type="submit">Confirmar Ganho</Button>
          </div>
        </form>
      </Modal>

      {/* Lose Modal */}
      <Modal
        open={Boolean(loseTarget)}
        onClose={() => setLoseTarget(null)}
        title="Marcar como Perdida"
      >
        <form onSubmit={handleLose} className="space-y-4">
          <div>
            <FieldLabel htmlFor="lose-reason" required>
              Motivo da perda
            </FieldLabel>
            <Textarea
              id="lose-reason"
              required
              rows={3}
              placeholder="Ex.: Cliente optou por outro imóvel / financiamento não aprovado"
              value={loseReason}
              onChange={(e) => setLoseReason(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setLoseTarget(null)}>
              Cancelar
            </Button>
            <Button type="submit" variant="danger">
              Confirmar Perda
            </Button>
          </div>
        </form>
      </Modal>

      {/* Detail + Proposals Drawer */}
      <Drawer
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={detail?.title ?? ''}
        subtitle={detail ? `${formatBRL(detail.estimatedValue)} · Probabilidade ${detail.probability}%` : ''}
      >
        {detail && (
          <div className="space-y-6">
            <div className="space-y-3">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5" />
                <span>Propostas Comerciais</span>
              </h3>

              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 text-xs">
                {proposals.length === 0 ? (
                  <p className="p-4 text-slate-500">Nenhuma proposta emitida para esta oportunidade.</p>
                ) : (
                  proposals.map((pr) => (
                    <div key={pr.id} className="p-3 flex items-center justify-between gap-2">
                      <div>
                        <p className="font-mono font-bold text-sm" data-numeric="true">
                          {formatBRL(pr.amount)}
                        </p>
                        <p className="text-slate-500">
                          {LABELS.proposalStatus[pr.status] ?? pr.status}
                          {pr.validUntil ? ` · Válida até ${formatDateBR(pr.validUntil)}` : ''}
                        </p>
                      </div>
                      <div className="flex gap-1">
                        {pr.status === 'draft' && (
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={async () => {
                              await apiRequest(`/proposals/${pr.id}/send`, { method: 'POST' });
                              await openDetail(detail);
                            }}
                          >
                            Enviar <ArrowRight className="h-3 w-3" />
                          </Button>
                        )}
                        {pr.status === 'sent' && (
                          <>
                            <Button
                              size="sm"
                              onClick={async () => {
                                await apiRequest(`/proposals/${pr.id}/accept`, { method: 'POST' });
                                await openDetail(detail);
                              }}
                            >
                              Aceitar
                            </Button>
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={async () => {
                                await apiRequest(`/proposals/${pr.id}/reject`, { method: 'POST' });
                                await openDetail(detail);
                              }}
                            >
                              Recusar
                            </Button>
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>

              <form onSubmit={handleCreateProposal} className="rounded-xl border border-slate-200 dark:border-slate-800 p-3 space-y-3">
                <p className="text-xs font-medium">Nova proposta</p>
                <div className="flex gap-2">
                  <Input
                    placeholder="Valor (ex.: 1400000.00)"
                    value={proposalAmount}
                    onChange={(e) => setProposalAmount(e.target.value)}
                  />
                  <Button type="submit" size="sm" disabled={!proposalAmount.trim()}>
                    Emitir
                  </Button>
                </div>
                <Input
                  placeholder="Condições de pagamento..."
                  value={proposalConditions}
                  onChange={(e) => setProposalConditions(e.target.value)}
                />
              </form>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
