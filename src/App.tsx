import { useState } from 'react';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { AuthView } from './components/AuthView';
import { OnboardingView } from './components/OnboardingView';
import { AppShell, type NavKey } from './components/AppShell';
import { DashboardPage } from './pages/DashboardPage';
import { ContactsPage } from './pages/ContactsPage';
import { LeadsPage } from './pages/LeadsPage';
import { PropertiesPage } from './pages/PropertiesPage';
import { PipelinePage } from './pages/PipelinePage';
import { CalendarPage } from './pages/CalendarPage';
import { FinancePage } from './pages/FinancePage';
import { SettingsPage } from './pages/SettingsPage';

function RootRouter() {
  const { firebaseUser, authLoading, sessionData, sessionLoading } = useAuth();
  const [activeTab, setActiveTab] = useState<NavKey>('dashboard');

  if (authLoading || (firebaseUser && sessionLoading && !sessionData)) {
    return (
      <div className="min-h-screen bg-[#F7F9FC] dark:bg-[#0B1220] flex items-center justify-center p-6">
        <div className="text-center space-y-2">
          <div className="mx-auto h-8 w-8 rounded-full border-2 border-blue-600 border-t-transparent animate-spin" />
          <p className="text-xs font-medium text-slate-500 dark:text-slate-400">
            Carregando ambiente seguro...
          </p>
        </div>
      </div>
    );
  }

  if (!firebaseUser) {
    return <AuthView />;
  }

  if (!sessionData || sessionData.organizations.length === 0 || !sessionData.activeOrganization) {
    return <OnboardingView />;
  }

  return (
    <AppShell activeTab={activeTab} onSelectTab={setActiveTab}>
      {activeTab === 'dashboard' && <DashboardPage onNavigate={setActiveTab} />}
      {activeTab === 'leads' && <LeadsPage />}
      {activeTab === 'contacts' && <ContactsPage />}
      {activeTab === 'properties' && <PropertiesPage />}
      {activeTab === 'pipeline' && <PipelinePage />}
      {activeTab === 'calendar' && <CalendarPage />}
      {activeTab === 'finance' && <FinancePage />}
      {activeTab === 'settings' && <SettingsPage />}
    </AppShell>
  );
}

export default function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <RootRouter />
      </AuthProvider>
    </ThemeProvider>
  );
}
