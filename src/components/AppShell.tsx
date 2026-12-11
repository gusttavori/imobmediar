import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Bell,
  Building,
  CalendarDays,
  Check,
  DollarSign,
  Home,
  Kanban,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  Plus,
  Settings,
  Sun,
  Users,
  UserPlus,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { apiRequest, formatDateTimeBR } from '../lib/api';
import { OfflineIndicator } from './OfflineIndicator';
import { PWAInstallButton } from './PWAInstallButton';
import { Button, Input, Modal, FieldLabel } from './ui';

export type NavKey =
  | 'dashboard'
  | 'leads'
  | 'contacts'
  | 'properties'
  | 'pipeline'
  | 'calendar'
  | 'finance'
  | 'settings';

interface NotificationItem {
  id: string;
  title: string;
  message: string | null;
  readAt: string | null;
  createdAt: string;
}

const NAV_ITEMS: Array<{ key: NavKey; label: string; icon: typeof LayoutDashboard }> = [
  { key: 'dashboard', label: 'Visão Geral', icon: LayoutDashboard },
  { key: 'leads', label: 'Leads', icon: UserPlus },
  { key: 'contacts', label: 'Contatos', icon: Users },
  { key: 'properties', label: 'Imóveis', icon: Home },
  { key: 'pipeline', label: 'Funil', icon: Kanban },
  { key: 'calendar', label: 'Agenda', icon: CalendarDays },
  { key: 'finance', label: 'Fechamento', icon: DollarSign },
  { key: 'settings', label: 'Configurações', icon: Settings },
];

export function AppShell({
  activeTab,
  onSelectTab,
  children,
}: {
  activeTab: NavKey;
  onSelectTab: (tab: NavKey) => void;
  children: ReactNode;
}) {
  const { sessionData, switchOrganization, refreshSession, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [newOrgOpen, setNewOrgOpen] = useState(false);
  const [newOrgName, setNewOrgName] = useState('');
  const [creatingOrg, setCreatingOrg] = useState(false);
  const [newOrgError, setNewOrgError] = useState<string | null>(null);
  const newOrgIdempotencyRef = useRef<{ signature: string; key: string } | null>(null);

  const activeOrg = sessionData?.activeOrganization;
  const orgs = sessionData?.organizations ?? [];
  const unreadCount = notifications.filter((n) => !n.readAt).length;

  const loadNotifications = async () => {
    if (!activeOrg) return;
    try {
      const res = await apiRequest<{ data: NotificationItem[] }>('/notifications');
      setNotifications(res.data);
    } catch {
      // ignore background fetch failure
    }
  };

  useEffect(() => {
    void loadNotifications();
  }, [activeOrg?.organizationId]);

  const markAllRead = async () => {
    await apiRequest('/notifications/read-all', { method: 'POST' });
    await loadNotifications();
  };

  const handleCreateNewOrg = async () => {
    if (creatingOrg || !newOrgName.trim()) return;
    const payload = { name: newOrgName.trim(), seed_sample_data: true };
    const signature = JSON.stringify(payload);
    if (!newOrgIdempotencyRef.current || newOrgIdempotencyRef.current.signature !== signature) {
      newOrgIdempotencyRef.current = { signature, key: crypto.randomUUID() };
    }

    setCreatingOrg(true);
    setNewOrgError(null);
    try {
      await apiRequest('/organizations', {
        method: 'POST',
        body: payload,
        idempotencyKey: newOrgIdempotencyRef.current.key,
      });
      newOrgIdempotencyRef.current = null;
      setNewOrgName('');
      setNewOrgOpen(false);
      await refreshSession();
    } catch (err) {
      setNewOrgError(err instanceof Error ? err.message : 'Erro ao criar organização.');
    } finally {
      setCreatingOrg(false);
    }
  };

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col">
      <div className="flex h-16 items-center justify-between border-b border-slate-200 dark:border-slate-800 px-4">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white">
            <Building className="h-4 w-4" />
          </div>
          <div className="leading-tight">
            <span className="block text-sm font-bold text-slate-900 dark:text-white">Mediar</span>
            <span className="block text-[11px] text-slate-500 dark:text-slate-400">CRM Multi-Tenant</span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          className="lg:hidden rounded-md p-1 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          aria-label="Fechar menu"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="border-b border-slate-200 dark:border-slate-800 p-3">
        <label htmlFor="org-switcher" className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
          Organização ativa
        </label>
        <div className="flex items-center gap-1.5">
          <select
            id="org-switcher"
            value={activeOrg?.organizationId ?? ''}
            onChange={(e) => void switchOrganization(e.target.value)}
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 px-2.5 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 focus:outline-none focus:border-blue-500"
          >
            {orgs.map((o) => (
              <option key={o.organizationId} value={o.organizationId}>
                {o.organizationName} ({o.roleName})
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setNewOrgOpen(true)}
            title="Criar outra organização"
            className="shrink-0 rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <nav className="flex-1 space-y-1 p-3 overflow-y-auto" aria-label="Navegação principal">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => {
                onSelectTab(item.key);
                setMobileMenuOpen(false);
              }}
              className={`w-full flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                active
                  ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                  : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/70'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="border-t border-slate-200 dark:border-slate-800 p-3 flex items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-xs font-semibold text-slate-900 dark:text-slate-100">
            {sessionData?.user.name}
          </p>
          <p className="truncate text-[11px] text-slate-500 dark:text-slate-400">
            {activeOrg?.roleName}
          </p>
        </div>
        <button
          type="button"
          onClick={logout}
          className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-red-600"
          title="Sair da conta"
          aria-label="Sair da conta"
        >
          <LogOut className="h-4 w-4" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#F7F9FC] dark:bg-[#0B1220] text-slate-900 dark:text-slate-100 flex flex-col">
      <OfflineIndicator />

      <div className="flex flex-1 min-h-0">
        {/* Desktop Sidebar */}
        <aside className="hidden lg:block w-64 shrink-0 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
          {renderSidebarContent()}
        </aside>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 flex lg:hidden">
            <div
              className="fixed inset-0 bg-slate-950/50"
              onClick={() => setMobileMenuOpen(false)}
            />
            <aside className="relative z-10 w-64 bg-white dark:bg-slate-900 h-full border-r border-slate-200 dark:border-slate-800">
              {renderSidebarContent()}
            </aside>
          </div>
        )}

        {/* Main Workspace */}
        <div className="flex-1 flex flex-col min-w-0">
          <header className="h-16 shrink-0 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 px-4 sm:px-6 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden rounded-lg border border-slate-200 dark:border-slate-700 p-1.5 text-slate-600 dark:text-slate-300"
                aria-label="Abrir menu"
              >
                <Menu className="h-5 w-5" />
              </button>
              <div className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-slate-800 dark:text-slate-200">
                  {activeOrg?.organizationName}
                </span>
                <span>·</span>
                <span>{NAV_ITEMS.find((n) => n.key === activeTab)?.label}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 relative">
              <PWAInstallButton compact />

              <button
                type="button"
                onClick={toggleTheme}
                className="inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700"
                title={theme === 'dark' ? 'Tema claro' : 'Tema escuro'}
                aria-label={theme === 'dark' ? 'Tema claro' : 'Tema escuro'}
              >
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              </button>

              <button
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                className="relative inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 p-2 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700"
                aria-label="Notificações"
              >
                <Bell className="h-4 w-4" />
                {unreadCount > 0 ? (
                  <span
                    data-numeric="true"
                    className="absolute -top-1 -right-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-bold text-white"
                  >
                    {unreadCount}
                  </span>
                ) : null}
              </button>

              {notifOpen && (
                <div className="absolute right-0 top-11 z-40 w-80 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-xl">
                  <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 px-4 py-2.5">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100">
                      Notificações
                    </span>
                    {unreadCount > 0 ? (
                      <button
                        type="button"
                        onClick={markAllRead}
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-blue-600 dark:text-blue-400 hover:underline"
                      >
                        <Check className="h-3 w-3" />
                        Marcar lidas
                      </button>
                    ) : null}
                  </div>
                  <div className="max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
                    {notifications.length === 0 ? (
                      <p className="p-4 text-xs text-slate-500 dark:text-slate-400 text-center">
                        Nenhuma notificação no momento.
                      </p>
                    ) : (
                      notifications.map((n) => (
                        <div
                          key={n.id}
                          className={`px-4 py-3 text-xs ${
                            !n.readAt ? 'bg-blue-50/50 dark:bg-blue-950/20' : ''
                          }`}
                        >
                          <p className="font-semibold text-slate-900 dark:text-slate-100">{n.title}</p>
                          {n.message ? (
                            <p className="mt-0.5 text-slate-600 dark:text-slate-300">{n.message}</p>
                          ) : null}
                          <p className="mt-1 text-[11px] text-slate-400" data-numeric="true">
                            {formatDateTimeBR(n.createdAt)}
                          </p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          </header>

          <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">{children}</main>
        </div>
      </div>

      <Modal
        open={newOrgOpen}
        onClose={() => {
          setNewOrgOpen(false);
          setNewOrgError(null);
          newOrgIdempotencyRef.current = null;
        }}
        title="Nova organização"
        subtitle="Crie outro tenant isolado para gerenciar uma filial ou carteira separada."
      >
        <div className="space-y-4">
          {newOrgError ? (
            <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {newOrgError}
            </div>
          ) : null}
          <div>
            <FieldLabel htmlFor="new-org-input" required>
              Nome da organização
            </FieldLabel>
            <Input
              id="new-org-input"
              placeholder="Ex.: Horizonte Litoral"
              value={newOrgName}
              onChange={(e) => setNewOrgName(e.target.value)}
            />
          </div>
          <div className="flex justify-end gap-2">
            <Button
              variant="secondary"
              onClick={() => {
                setNewOrgOpen(false);
                setNewOrgError(null);
                newOrgIdempotencyRef.current = null;
              }}
            >
              Cancelar
            </Button>
            <Button onClick={handleCreateNewOrg} disabled={creatingOrg || !newOrgName.trim()}>
              {creatingOrg ? 'Criando...' : 'Criar organização'}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
