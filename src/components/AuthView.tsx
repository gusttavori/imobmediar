import { Building2, CheckCircle2, Moon, ShieldCheck, Sun } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { PWAInstallButton } from './PWAInstallButton';
import { SafeImage } from './ui';

export function AuthView() {
  const { signInWithGoogle, authError, sessionLoading } = useAuth();
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="min-h-screen bg-[#F7F9FC] dark:bg-[#0B1220] text-slate-900 dark:text-slate-100 flex flex-col">
      <header className="border-b border-slate-200 dark:border-slate-800 bg-white/80 dark:bg-slate-900/80 backdrop-blur-sm">
        <div className="mx-auto flex max-w-7xl items-center justify-between px-4 sm:px-6 h-16">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-blue-600 text-white">
              <Building2 className="h-5 w-5" />
            </div>
            <div>
              <span className="text-base font-bold tracking-tight text-slate-900 dark:text-white">
                Mediar
              </span>
              <span className="ml-1.5 text-xs font-medium text-slate-500 dark:text-slate-400">
                CRM Imobiliário
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <PWAInstallButton compact />
            <button
              type="button"
              onClick={toggleTheme}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 transition-colors"
              aria-label={theme === 'dark' ? 'Ativar tema claro' : 'Ativar tema escuro'}
            >
              {theme === 'dark' ? <Sun className="h-3.5 w-3.5" /> : <Moon className="h-3.5 w-3.5" />}
              <span>{theme === 'dark' ? 'Claro' : 'Escuro'}</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-7xl px-4 sm:px-6 py-8 lg:py-12 grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12 items-center">
        <section className="lg:col-span-5 space-y-6">
          <div className="space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400">
              Operação Multi-Tenant para Imobiliárias
            </p>
            <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white leading-tight">
              Da captação ao fechamento em um só ambiente seguro.
            </h1>
            <p className="text-sm sm:text-base text-slate-600 dark:text-slate-300 leading-relaxed">
              Organize contatos, leads com importação CSV, carteira de imóveis com autorizações e
              participação de proprietários, funis Kanban, visitas e comissões por organização.
            </p>
          </div>

          <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 space-y-4">
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                Acesse sua organização
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Entre com sua conta Google corporativa para iniciar ou acessar sua imobiliária.
              </p>
            </div>

            {authError ? (
              <div
                role="alert"
                className="rounded-lg border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-300"
              >
                {authError}
              </div>
            ) : null}

            <button
              type="button"
              onClick={signInWithGoogle}
              disabled={sessionLoading}
              className="w-full inline-flex items-center justify-center gap-3 rounded-lg bg-blue-600 hover:bg-blue-700 dark:bg-blue-500 dark:hover:bg-blue-400 px-4 py-2.5 text-sm font-semibold text-white transition-colors disabled:opacity-60"
            >
              <svg className="h-4 w-4" viewBox="0 0 24 24" aria-hidden="true">
                <path
                  fill="currentColor"
                  d="M21.35 11.1h-9.17v2.73h6.51c-.33 3.81-3.5 5.44-6.5 5.44C8.36 19.27 5 16.25 5 12c0-4.1 3.2-7.27 7.2-7.27c3.09 0 4.9 1.97 4.9 1.97L19 4.72S16.56 2 12.1 2C6.42 2 2.03 6.8 2.03 12c0 5.05 4.13 10 10.22 10c5.35 0 9.25-3.67 9.25-9.09c0-1.15-.15-1.81-.15-1.81Z"
                />
              </svg>
              <span>{sessionLoading ? 'Validando sessão...' : 'Entrar com Google'}</span>
            </button>

            <div className="pt-2 border-t border-slate-100 dark:border-slate-800 flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
              <ShieldCheck className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <span>Isolamento estrito por organização, RBAC granular e trilha de auditoria.</span>
            </div>
          </div>

          <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs text-slate-600 dark:text-slate-300">
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>Autorizações e proprietários (%)</span>
            </li>
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>Conversão idempotente de leads</span>
            </li>
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>Renovações sem sobreposição</span>
            </li>
            <li className="flex items-center gap-2">
              <CheckCircle2 className="h-4 w-4 text-blue-600 dark:text-blue-400 shrink-0" />
              <span>Rateio de comissões auditável</span>
            </li>
          </ul>
        </section>

        <section className="lg:col-span-7 space-y-4">
          <div className="overflow-hidden rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
            <SafeImage
              src="/src/assets/images/hero_modern_residence_1796606646904.jpg"
              alt="Residência contemporânea gerenciada pelo Mediar CRM"
              className="aspect-[16/9] w-full object-cover"
            />
            <div className="p-4 sm:p-5 grid grid-cols-1 sm:grid-cols-3 gap-4 border-t border-slate-200 dark:border-slate-800">
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Captação e Portfólio</p>
                <p className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-white">
                  Venda, Locação e Misto
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Pipeline e Rotina</p>
                <p className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-white">
                  Kanban + Agenda Unificada
                </p>
              </div>
              <div>
                <p className="text-xs text-slate-500 dark:text-slate-400">Fechamento Financeiro</p>
                <p className="mt-0.5 text-sm font-semibold text-slate-900 dark:text-white">
                  Propostas e Comissões
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <SafeImage
                src="/src/assets/images/property_penthouse_living_1796606647746.jpg"
                alt="Cobertura alto padrão"
                className="aspect-[4/3] w-full object-cover"
              />
            </div>
            <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <SafeImage
                src="/src/assets/images/property_garden_house_1796606647148.jpg"
                alt="Casa residencial com jardim"
                className="aspect-[4/3] w-full object-cover"
              />
            </div>
            <div className="overflow-hidden rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900">
              <SafeImage
                src="/src/assets/images/property_commercial_suite_1796606648369.jpg"
                alt="Conjunto comercial corporativo"
                className="aspect-[4/3] w-full object-cover"
              />
            </div>
          </div>
        </section>
      </main>
    </div>
  );
}
