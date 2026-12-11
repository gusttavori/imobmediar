import { useEffect, useState } from 'react';
import { ArrowRight, CheckCircle2, Calendar, TrendingUp, Users, Home } from 'lucide-react';
import { apiRequest, formatBRL, formatDateTimeBR } from '../lib/api';
import { Button, Card, StatusText } from '../components/ui';
import type { NavKey } from '../components/AppShell';

interface OverviewData {
  leads: { total: number; newCount: number; qualifiedCount: number; convertedCount: number };
  properties: { total: number; available: number; negotiating: number };
  opportunities: { openCount: number; wonCount: number; openVolume: string };
  transactions: { confirmedCount: number; grossVolume: string; commissionVolume: string };
  pendingActivities: Array<{ id: string; title: string; activityType: string; priority: string; dueAt: string | null }>;
  upcomingVisits: Array<{ id: string; scheduledAt: string; status: string; durationMinutes: number | null }>;
}

interface StageStat {
  stageId: string;
  stageName: string;
  stageType: string;
  count: number;
  volume: string;
}

export function DashboardPage({ onNavigate }: { onNavigate: (tab: NavKey) => void }) {
  const [overview, setOverview] = useState<OverviewData | null>(null);
  const [pipelineStats, setPipelineStats] = useState<StageStat[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      const [ov, pipe] = await Promise.all([
        apiRequest<{ data: OverviewData }>('/dashboard/overview'),
        apiRequest<{ data: StageStat[] }>('/dashboard/pipeline'),
      ]);
      setOverview(ov.data);
      setPipelineStats(pipe.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível carregar o painel.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const completeActivity = async (id: string) => {
    await apiRequest(`/activities/${id}/complete`, { method: 'POST' });
    await load();
  };

  if (loading) {
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-28 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 animate-pulse" />
          ))}
        </div>
      </div>
    );
  }

  if (error || !overview) {
    return (
      <Card className="p-6 text-sm text-red-600 dark:text-red-400">
        {error ?? 'Falha ao carregar métricas.'}
      </Card>
    );
  }

  const maxStageVolume = Math.max(
    1,
    ...pipelineStats.filter((s) => s.stageType === 'open').map((s) => Number(s.volume) || 0)
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Visão Geral</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Resumo operacional de leads, carteira de imóveis, funil e fechamento.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => onNavigate('leads')}>
            Gerenciar Leads
          </Button>
          <Button size="sm" onClick={() => onNavigate('pipeline')}>
            Abrir Funil
            <ArrowRight className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Leads ativos</span>
            <Users className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          </div>
          <p className="text-2xl font-bold font-mono text-slate-900 dark:text-white" data-numeric="true">
            {overview.leads.total}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400" data-numeric="true">
            {overview.leads.newCount} novos · {overview.leads.convertedCount} convertidos
          </p>
        </Card>

        <Card className="p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Carteira de Imóveis</span>
            <Home className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <p className="text-2xl font-bold font-mono text-slate-900 dark:text-white" data-numeric="true">
            {overview.properties.total}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400" data-numeric="true">
            {overview.properties.available} disponíveis · {overview.properties.negotiating} em negociação
          </p>
        </Card>

        <Card className="p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Funil em Aberto</span>
            <TrendingUp className="h-4 w-4 text-blue-600 dark:text-blue-400" />
          </div>
          <p className="text-2xl font-bold font-mono text-slate-900 dark:text-white" data-numeric="true">
            {formatBRL(overview.opportunities.openVolume)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400" data-numeric="true">
            {overview.opportunities.openCount} abertas · {overview.opportunities.wonCount} ganhas
          </p>
        </Card>

        <Card className="p-4 space-y-2">
          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span>Volume Fechado</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
          </div>
          <p className="text-2xl font-bold font-mono text-slate-900 dark:text-white" data-numeric="true">
            {formatBRL(overview.transactions.grossVolume)}
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400" data-numeric="true">
            {overview.transactions.confirmedCount} contratos · Comissão {formatBRL(overview.transactions.commissionVolume)}
          </p>
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <Card className="lg:col-span-7 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Distribuição do Funil por Etapa
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('pipeline')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Ver Kanban
            </button>
          </div>
          <div className="space-y-3">
            {pipelineStats
              .filter((s) => s.stageType === 'open')
              .slice(0, 8)
              .map((stage) => {
                const vol = Number(stage.volume) || 0;
                const pct = Math.min(100, Math.round((vol / maxStageVolume) * 100));
                return (
                  <div key={stage.stageId} className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-700 dark:text-slate-200">
                        {stage.stageName}
                      </span>
                      <span className="font-mono text-slate-600 dark:text-slate-300" data-numeric="true">
                        {stage.count} neg. · {formatBRL(stage.volume)}
                      </span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                      <div
                        className="h-full rounded-full bg-blue-600 dark:bg-blue-500 transition-all"
                        style={{ width: `${Math.max(4, pct)}%` }}
                      />
                    </div>
                  </div>
                );
              })}
          </div>
        </Card>

        <Card className="lg:col-span-5 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Atividades e Próximas Visitas
            </h2>
            <button
              type="button"
              onClick={() => onNavigate('calendar')}
              className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
            >
              Ver Agenda
            </button>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {overview.pendingActivities.length === 0 && overview.upcomingVisits.length === 0 ? (
              <p className="py-6 text-center text-xs text-slate-500 dark:text-slate-400">
                Sem pendências agendadas no momento.
              </p>
            ) : null}

            {overview.pendingActivities.map((act) => (
              <div key={act.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="truncate text-xs font-medium text-slate-900 dark:text-slate-100">
                    {act.title}
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400" data-numeric="true">
                    {act.dueAt ? formatDateTimeBR(act.dueAt) : 'Sem prazo'} · {act.activityType}
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={() => completeActivity(act.id)}>
                  Concluir
                </Button>
              </div>
            ))}

            {overview.upcomingVisits.map((v) => (
              <div key={v.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 min-w-0">
                  <Calendar className="h-3.5 w-3.5 text-blue-600 shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-slate-900 dark:text-slate-100">
                      Visita agendada
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400" data-numeric="true">
                      {formatDateTimeBR(v.scheduledAt)}
                    </p>
                  </div>
                </div>
                <StatusText label="Agendada" tone="blue" />
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
