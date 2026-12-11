import { useEffect, useState } from 'react';
import { WifiOff, RefreshCw } from 'lucide-react';
import { useRegisterSW } from 'virtual:pwa-register/react';

export function OfflineIndicator() {
  const [online, setOnline] = useState(() => (typeof navigator !== 'undefined' ? navigator.onLine : true));
  const {
    needRefresh: [needRefresh, setNeedRefresh],
    updateServiceWorker,
  } = useRegisterSW();

  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  if (!online) {
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-2 bg-amber-50 dark:bg-amber-950/70 border-b border-amber-200 dark:border-amber-800 px-4 py-1.5 text-xs font-medium text-amber-800 dark:text-amber-200"
      >
        <WifiOff className="h-3.5 w-3.5" />
        <span>Sem conexão com a internet. Algumas operações autenticadas exigem rede ativa.</span>
      </div>
    );
  }

  if (needRefresh) {
    return (
      <div
        role="status"
        className="flex items-center justify-center gap-3 bg-blue-50 dark:bg-blue-950/70 border-b border-blue-200 dark:border-blue-800 px-4 py-1.5 text-xs font-medium text-blue-800 dark:text-blue-200"
      >
        <span>Nova versão do Mediar CRM disponível.</span>
        <button
          type="button"
          onClick={() => updateServiceWorker(true)}
          className="inline-flex items-center gap-1 rounded bg-blue-600 px-2.5 py-0.5 text-xs font-semibold text-white hover:bg-blue-700"
        >
          <RefreshCw className="h-3 w-3" />
          Atualizar agora
        </button>
        <button
          type="button"
          onClick={() => setNeedRefresh(false)}
          className="text-blue-700 dark:text-blue-300 underline"
        >
          Depois
        </button>
      </div>
    );
  }

  return null;
}
