import { useEffect, useState, type FormEvent } from 'react';
import { Check, DollarSign, RefreshCw } from 'lucide-react';
import { apiRequest, formatBRL, formatDateBR, LABELS } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Button, Card, Drawer, EmptyState, FieldLabel, Input, Modal, Select, StatusText } from '../components/ui';

interface TransactionItem {
  id: string;
  opportunityId: string;
  propertyId: string | null;
  transactionType: string;
  grossAmount: string;
  commissionTotalAmount: string;
  transactionDate: string;
  contractStartDate: string | null;
  contractEndDate: string | null;
  renewalOfTransactionId: string | null;
  status: string;
  opportunityTitle: string;
  propertyTitle: string | null;
}

interface CommissionItem {
  id: string;
  memberId: string;
  memberName: string;
  calculationType: string;
  percentage: string | null;
  amount: string;
  status: string;
  paymentReference: string | null;
}

export function FinancePage() {
  const { sessionData } = useAuth();
  const orgId = sessionData?.activeOrganization?.organizationId;

  const [transactions, setTransactions] = useState<TransactionItem[]>([]);
  const [members, setMembers] = useState<Array<{ id: string; name: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [selectedTx, setSelectedTx] = useState<TransactionItem | null>(null);
  const [commissions, setCommissions] = useState<CommissionItem[]>([]);
  const [renewTarget, setRenewTarget] = useState<TransactionItem | null>(null);

  const [commForm, setCommForm] = useState({
    member_id: '',
    calculation_type: 'percentage',
    percentage: '50',
    amount: '0.00',
  });

  const [renewForm, setRenewForm] = useState({
    contract_start_date: '',
    contract_end_date: '',
    gross_amount: '',
    commission_total_amount: '',
    transaction_date: new Date().toISOString().slice(0, 10),
  });

  const load = async () => {
    setLoading(true);
    try {
      const [txRes, memRes] = await Promise.all([
        apiRequest<{ data: TransactionItem[] }>('/transactions?limit=50'),
        orgId ? apiRequest<{ data: Array<{ id: string; name: string }> }>(`/organizations/${orgId}/members`) : Promise.resolve({ data: [] }),
      ]);
      setTransactions(txRes.data);
      setMembers(memRes.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar transações.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [orgId]);

  const openCommissions = async (tx: TransactionItem) => {
    setSelectedTx(tx);
    setError(null);
    const res = await apiRequest<{ data: CommissionItem[] }>(`/transactions/${tx.id}/commissions`);
    setCommissions(res.data);
  };

  const handleAddCommission = async (e: FormEvent) => {
    e.preventDefault();
    if (!selectedTx || !commForm.member_id) return;
    setError(null);
    try {
      await apiRequest(`/transactions/${selectedTx.id}/commissions`, {
        method: 'POST',
        body: {
          member_id: commForm.member_id,
          calculation_type: commForm.calculation_type,
          percentage: commForm.calculation_type === 'percentage' ? commForm.percentage : null,
          amount: commForm.calculation_type === 'fixed' ? commForm.amount : '0.00',
        },
      });
      await openCommissions(selectedTx);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao lançar comissão.');
    }
  };

  const handleRenew = async (e: FormEvent) => {
    e.preventDefault();
    if (!renewTarget) return;
    setError(null);
    try {
      await apiRequest(`/transactions/${renewTarget.id}/renew`, {
        method: 'POST',
        idempotent: true,
        body: {
          contract_start_date: renewForm.contract_start_date,
          contract_end_date: renewForm.contract_end_date || null,
          gross_amount: renewForm.gross_amount,
          commission_total_amount: renewForm.commission_total_amount,
          transaction_date: renewForm.transaction_date,
        },
      });
      setRenewTarget(null);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível renovar o contrato.');
    }
  };

  const allocatedTotal = commissions
    .filter((c) => c.status !== 'cancelled')
    .reduce((sum, c) => sum + Number(c.amount), 0);

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-bold text-slate-900 dark:text-white">Fechamento & Comissões</h1>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Contratos fechados de venda e locação, renovações contínuas e rateio auditável de comissões.
        </p>
      </div>

      {error ? (
        <div
          role="alert"
          className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-4 py-2.5 text-xs text-red-700 dark:text-red-300"
        >
          {error}
        </div>
      ) : null}

      {loading ? (
        <Card className="p-8 text-center text-xs text-slate-500">Carregando transações...</Card>
      ) : transactions.length === 0 ? (
        <EmptyState
          title="Nenhuma transação confirmada"
          description="Feche uma oportunidade como ganha no Funil Kanban para gerar a primeira transação."
        />
      ) : (
        <Card className="overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  <th className="py-3 px-4">Negociação / Imóvel</th>
                  <th className="py-3 px-4">Modalidade & Vigência</th>
                  <th className="py-3 px-4">Valor Bruto</th>
                  <th className="py-3 px-4">Teto de Comissão</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4 text-right">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800 text-sm">
                {transactions.map((tx) => (
                  <tr key={tx.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/40">
                    <td className="py-3 px-4">
                      <p className="font-semibold text-slate-900 dark:text-white">{tx.opportunityTitle}</p>
                      <p className="text-xs text-slate-500">{tx.propertyTitle ?? 'Imóvel não especificado'}</p>
                    </td>
                    <td className="py-3 px-4 text-xs">
                      <p className="font-medium">
                        {tx.transactionType === 'sale' ? 'Venda' : 'Locação'}
                        {tx.renewalOfTransactionId ? ' (Renovação)' : ''}
                      </p>
                      <p className="font-mono text-slate-500" data-numeric="true">
                        {tx.contractStartDate
                          ? `${formatDateBR(tx.contractStartDate)} → ${formatDateBR(tx.contractEndDate)}`
                          : formatDateBR(tx.transactionDate)}
                      </p>
                    </td>
                    <td className="py-3 px-4 font-mono font-semibold" data-numeric="true">
                      {formatBRL(tx.grossAmount)}
                    </td>
                    <td className="py-3 px-4 font-mono font-semibold text-blue-600 dark:text-blue-400" data-numeric="true">
                      {formatBRL(tx.commissionTotalAmount)}
                    </td>
                    <td className="py-3 px-4">
                      <StatusText
                        label={tx.status === 'confirmed' ? 'Confirmada' : 'Cancelada'}
                        tone={tx.status === 'confirmed' ? 'green' : 'red'}
                      />
                    </td>
                    <td className="py-3 px-4 text-right space-x-1.5">
                      <Button size="sm" variant="secondary" onClick={() => void openCommissions(tx)}>
                        <DollarSign className="h-3.5 w-3.5" />
                        <span>Comissões</span>
                      </Button>
                      {tx.transactionType === 'rent' && tx.status === 'confirmed' && tx.contractEndDate ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => {
                            const nextStart = new Date(new Date(`${tx.contractEndDate}T12:00:00`).getTime() + 86400_000)
                              .toISOString()
                              .slice(0, 10);
                            setRenewTarget(tx);
                            setRenewForm({
                              contract_start_date: nextStart,
                              contract_end_date: '',
                              gross_amount: tx.grossAmount,
                              commission_total_amount: tx.commissionTotalAmount,
                              transaction_date: new Date().toISOString().slice(0, 10),
                            });
                          }}
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>Renovar</span>
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {/* Commissions Drawer */}
      <Drawer
        open={Boolean(selectedTx)}
        onClose={() => setSelectedTx(null)}
        title="Rateio de Comissões"
        subtitle={
          selectedTx
            ? `${selectedTx.opportunityTitle} · Teto: ${formatBRL(selectedTx.commissionTotalAmount)}`
            : ''
        }
      >
        {selectedTx && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 gap-4 rounded-xl border border-slate-200 dark:border-slate-800 p-4 text-xs">
              <div>
                <p className="text-slate-500">Teto disponível</p>
                <p className="text-base font-bold font-mono" data-numeric="true">
                  {formatBRL(selectedTx.commissionTotalAmount)}
                </p>
              </div>
              <div>
                <p className="text-slate-500">Já alocado</p>
                <p className="text-base font-bold font-mono text-blue-600 dark:text-blue-400" data-numeric="true">
                  {formatBRL(allocatedTotal)}
                </p>
              </div>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 text-xs">
              {commissions.length === 0 ? (
                <p className="p-4 text-slate-500">Nenhuma comissão lançada ainda.</p>
              ) : (
                commissions.map((c) => (
                  <div key={c.id} className="p-3.5 flex items-center justify-between gap-2">
                    <div>
                      <p className="font-semibold text-sm">{c.memberName}</p>
                      <p className="font-mono text-slate-600 dark:text-slate-300" data-numeric="true">
                        {formatBRL(c.amount)}
                        {c.percentage ? ` (${c.percentage}%)` : ' (Fixo)'}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusText
                        label={LABELS.commissionStatus[c.status] ?? c.status}
                        tone={c.status === 'paid' ? 'green' : c.status === 'approved' ? 'blue' : 'amber'}
                      />
                      {c.status === 'pending' && (
                        <Button
                          size="sm"
                          variant="secondary"
                          onClick={async () => {
                            await apiRequest(`/transactions/${selectedTx.id}/commissions/${c.id}/approve`, {
                              method: 'POST',
                            });
                            await openCommissions(selectedTx);
                          }}
                        >
                          Aprovar
                        </Button>
                      )}
                      {c.status === 'approved' && (
                        <Button
                          size="sm"
                          onClick={async () => {
                            await apiRequest(`/transactions/${selectedTx.id}/commissions/${c.id}/pay`, {
                              method: 'POST',
                              body: { paymentReference: `PIX-${Date.now()}` },
                            });
                            await openCommissions(selectedTx);
                          }}
                        >
                          <Check className="h-3.5 w-3.5" />
                          <span>Pagar</span>
                        </Button>
                      )}
                    </div>
                  </div>
                ))
              )}
            </div>

            <form
              onSubmit={handleAddCommission}
              className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3"
            >
              <p className="text-xs font-semibold text-slate-800 dark:text-slate-200">Lançar novo participante</p>
              <div>
                <FieldLabel htmlFor="cm-mem" required>
                  Corretor / Membro
                </FieldLabel>
                <Select
                  id="cm-mem"
                  required
                  value={commForm.member_id}
                  onChange={(e) => setCommForm({ ...commForm, member_id: e.target.value })}
                >
                  <option value="">Selecionar membro...</option>
                  {members.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <FieldLabel htmlFor="cm-type">Cálculo</FieldLabel>
                  <Select
                    id="cm-type"
                    value={commForm.calculation_type}
                    onChange={(e) => setCommForm({ ...commForm, calculation_type: e.target.value })}
                  >
                    <option value="percentage">Percentual sobre teto</option>
                    <option value="fixed">Valor fixo (R$)</option>
                  </Select>
                </div>
                {commForm.calculation_type === 'percentage' ? (
                  <div>
                    <FieldLabel htmlFor="cm-pct">Percentual (%)</FieldLabel>
                    <Input
                      id="cm-pct"
                      value={commForm.percentage}
                      onChange={(e) => setCommForm({ ...commForm, percentage: e.target.value })}
                    />
                  </div>
                ) : (
                  <div>
                    <FieldLabel htmlFor="cm-amt">Valor (R$)</FieldLabel>
                    <Input
                      id="cm-amt"
                      value={commForm.amount}
                      onChange={(e) => setCommForm({ ...commForm, amount: e.target.value })}
                    />
                  </div>
                )}
              </div>
              <Button type="submit" size="sm">
                Adicionar Comissão
              </Button>
            </form>
          </div>
        )}
      </Drawer>

      {/* Renewal Modal */}
      <Modal
        open={Boolean(renewTarget)}
        onClose={() => setRenewTarget(null)}
        title="Renovar Contrato de Locação"
        subtitle="Valida continuidade de datas sem sobreposição de períodos."
      >
        <form onSubmit={handleRenew} className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="rn-start" required>
                Início do novo período
              </FieldLabel>
              <Input
                id="rn-start"
                type="date"
                required
                value={renewForm.contract_start_date}
                onChange={(e) => setRenewForm({ ...renewForm, contract_start_date: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel htmlFor="rn-end">Término do novo período</FieldLabel>
              <Input
                id="rn-end"
                type="date"
                value={renewForm.contract_end_date}
                onChange={(e) => setRenewForm({ ...renewForm, contract_end_date: e.target.value })}
              />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="rn-gross" required>
                Novo aluguel (R$)
              </FieldLabel>
              <Input
                id="rn-gross"
                required
                value={renewForm.gross_amount}
                onChange={(e) => setRenewForm({ ...renewForm, gross_amount: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel htmlFor="rn-comm" required>
                Taxa de renovação (R$)
              </FieldLabel>
              <Input
                id="rn-comm"
                required
                value={renewForm.commission_total_amount}
                onChange={(e) => setRenewForm({ ...renewForm, commission_total_amount: e.target.value })}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setRenewTarget(null)}>
              Cancelar
            </Button>
            <Button type="submit">Confirmar Renovação</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
