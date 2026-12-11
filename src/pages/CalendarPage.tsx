import { useEffect, useState, type FormEvent } from 'react';
import { Calendar as CalendarIcon, CheckCircle2, Plus, XCircle } from 'lucide-react';
import { apiRequest, formatDateTimeBR } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { Button, Card, EmptyState, FieldLabel, Input, Modal, Select, StatusText } from '../components/ui';

interface CalendarItem {
  id: string;
  item_type: 'activity' | 'visit';
  title: string;
  subtype: string;
  status: string;
  priority?: string;
  scheduled_at: string;
}

export function CalendarPage() {
  const { sessionData } = useAuth();
  const memberId = sessionData?.activeOrganization?.memberId;

  const [items, setItems] = useState<CalendarItem[]>([]);
  const [contacts, setContacts] = useState<Array<{ id: string; name: string }>>([]);
  const [properties, setProperties] = useState<Array<{ id: string; code: string; title: string }>>([]);
  const [loading, setLoading] = useState(true);
  const [activityModal, setActivityModal] = useState(false);
  const [visitModal, setVisitModal] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [actForm, setActForm] = useState({
    title: '',
    activity_type: 'follow_up',
    priority: 'normal',
    due_at: new Date(Date.now() + 3600_000).toISOString().slice(0, 16),
  });

  const [visitForm, setVisitForm] = useState({
    property_id: '',
    contact_id: '',
    scheduled_at: new Date(Date.now() + 7200_000).toISOString().slice(0, 16),
    duration_minutes: '60',
  });

  const load = async () => {
    setLoading(true);
    try {
      const [cal, cRes, pRes] = await Promise.all([
        apiRequest<{ data: CalendarItem[] }>('/calendar'),
        apiRequest<{ data: Array<{ id: string; name: string }> }>('/contacts?limit=100'),
        apiRequest<{ data: Array<{ id: string; code: string; title: string }> }>('/properties?limit=100'),
      ]);
      setItems(cal.data);
      setContacts(cRes.data);
      setProperties(pRes.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar agenda.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [sessionData?.activeOrganization?.organizationId]);

  const createActivity = async (e: FormEvent) => {
    e.preventDefault();
    if (!memberId) return;
    await apiRequest('/activities', {
      method: 'POST',
      body: {
        title: actForm.title.trim(),
        activity_type: actForm.activity_type,
        priority: actForm.priority,
        due_at: new Date(actForm.due_at).toISOString(),
        responsible_member_id: memberId,
      },
    });
    setActivityModal(false);
    setActForm({ ...actForm, title: '' });
    await load();
  };

  const createVisit = async (e: FormEvent) => {
    e.preventDefault();
    if (!memberId) return;
    await apiRequest('/visits', {
      method: 'POST',
      body: {
        property_id: visitForm.property_id,
        contact_id: visitForm.contact_id,
        responsible_member_id: memberId,
        scheduled_at: new Date(visitForm.scheduled_at).toISOString(),
        duration_minutes: Number(visitForm.duration_minutes) || 60,
      },
    });
    setVisitModal(false);
    await load();
  };

  const completeItem = async (item: CalendarItem) => {
    if (item.item_type === 'activity') {
      await apiRequest(`/activities/${item.id}/complete`, { method: 'POST' });
    } else {
      await apiRequest(`/visits/${item.id}/complete`, { method: 'POST', body: {} });
    }
    await load();
  };

  const cancelVisit = async (id: string) => {
    await apiRequest(`/visits/${id}/cancel`, { method: 'POST', body: { reason: 'Reagendada' } });
    await load();
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">Agenda Unificada</h1>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Atividades comerciais e visitas presenciais consolidadas em ordem cronológica.
          </p>
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={() => setActivityModal(true)}>
            <Plus className="h-4 w-4" />
            <span>Nova Atividade</span>
          </Button>
          <Button onClick={() => setVisitModal(true)}>
            <CalendarIcon className="h-4 w-4" />
            <span>Agendar Visita</span>
          </Button>
        </div>
      </div>

      {error ? (
        <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-700">{error}</div>
      ) : null}

      {loading ? (
        <Card className="p-8 text-center text-xs text-slate-500">Carregando agenda...</Card>
      ) : items.length === 0 ? (
        <EmptyState
          title="Nenhum compromisso agendado"
          description="Crie uma tarefa de acompanhamento ou agende uma visita a um imóvel."
        />
      ) : (
        <Card className="divide-y divide-slate-100 dark:divide-slate-800">
          {items.map((item) => (
            <div key={`${item.item_type}-${item.id}`} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="space-y-1">
                <div className="flex items-center gap-2 text-xs">
                  <span className="font-semibold uppercase tracking-wide text-blue-600 dark:text-blue-400">
                    {item.item_type === 'visit' ? 'Visita' : 'Atividade'}
                  </span>
                  <span className="text-slate-400">·</span>
                  <span className="font-mono text-slate-600 dark:text-slate-300" data-numeric="true">
                    {formatDateTimeBR(item.scheduled_at)}
                  </span>
                </div>
                <p className="text-sm font-semibold text-slate-900 dark:text-white">{item.title}</p>
              </div>

              <div className="flex items-center gap-2">
                {item.status === 'completed' ? (
                  <StatusText label="Concluído" tone="green" />
                ) : item.status === 'cancelled' ? (
                  <StatusText label="Cancelada" tone="red" />
                ) : (
                  <>
                    <Button size="sm" variant="secondary" onClick={() => void completeItem(item)}>
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                      <span>Concluir</span>
                    </Button>
                    {item.item_type === 'visit' && (
                      <Button size="sm" variant="ghost" onClick={() => void cancelVisit(item.id)}>
                        <XCircle className="h-3.5 w-3.5 text-slate-400" />
                      </Button>
                    )}
                  </>
                )}
              </div>
            </div>
          ))}
        </Card>
      )}

      <Modal open={activityModal} onClose={() => setActivityModal(false)} title="Nova Atividade">
        <form onSubmit={createActivity} className="space-y-4">
          <div>
            <FieldLabel htmlFor="act-title" required>
              Título
            </FieldLabel>
            <Input
              id="act-title"
              required
              placeholder="Ex.: Retornar ligação com proposta revisada"
              value={actForm.title}
              onChange={(e) => setActForm({ ...actForm, title: e.target.value })}
            />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="act-type">Tipo</FieldLabel>
              <Select
                id="act-type"
                value={actForm.activity_type}
                onChange={(e) => setActForm({ ...actForm, activity_type: e.target.value })}
              >
                <option value="follow_up">Follow-up</option>
                <option value="call">Ligação</option>
                <option value="meeting">Reunião</option>
                <option value="document">Documentação</option>
                <option value="task">Tarefa</option>
              </Select>
            </div>
            <div>
              <FieldLabel htmlFor="act-due">Data e hora</FieldLabel>
              <Input
                id="act-due"
                type="datetime-local"
                required
                value={actForm.due_at}
                onChange={(e) => setActForm({ ...actForm, due_at: e.target.value })}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setActivityModal(false)}>
              Cancelar
            </Button>
            <Button type="submit">Salvar Atividade</Button>
          </div>
        </form>
      </Modal>

      <Modal open={visitModal} onClose={() => setVisitModal(false)} title="Agendar Visita ao Imóvel">
        <form onSubmit={createVisit} className="space-y-4">
          <div>
            <FieldLabel htmlFor="v-prop" required>
              Imóvel
            </FieldLabel>
            <Select
              id="v-prop"
              required
              value={visitForm.property_id}
              onChange={(e) => setVisitForm({ ...visitForm, property_id: e.target.value })}
            >
              <option value="">Selecionar imóvel...</option>
              {properties.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} · {p.title}
                </option>
              ))}
            </Select>
          </div>
          <div>
            <FieldLabel htmlFor="v-cont" required>
              Contato visitante
            </FieldLabel>
            <Select
              id="v-cont"
              required
              value={visitForm.contact_id}
              onChange={(e) => setVisitForm({ ...visitForm, contact_id: e.target.value })}
            >
              <option value="">Selecionar contato...</option>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <FieldLabel htmlFor="v-when" required>
                Data e hora
              </FieldLabel>
              <Input
                id="v-when"
                type="datetime-local"
                required
                value={visitForm.scheduled_at}
                onChange={(e) => setVisitForm({ ...visitForm, scheduled_at: e.target.value })}
              />
            </div>
            <div>
              <FieldLabel htmlFor="v-dur">Duração (min)</FieldLabel>
              <Input
                id="v-dur"
                type="number"
                value={visitForm.duration_minutes}
                onChange={(e) => setVisitForm({ ...visitForm, duration_minutes: e.target.value })}
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" type="button" onClick={() => setVisitModal(false)}>
              Cancelar
            </Button>
            <Button type="submit">Agendar Visita</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
