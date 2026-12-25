import { useCallback, useEffect, useState } from 'react';
import { getProviders, getRouterState, getStatus, ProviderView, RouterState, Status } from './api';
import ApiCenter from './components/ApiCenter';
import Pill from './components/Pill';
import Workspace from './components/Workspace';

type Page = 'workspace' | 'api';

export default function App() {
  const isPill = typeof window !== 'undefined' && new URLSearchParams(window.location.search).has('pill');
  const [page, setPage] = useState<Page>('workspace');
  const [providers, setProviders] = useState<ProviderView[]>([]);
  const [routerState, setRouterState] = useState<RouterState | null>(null);
  const [status, setStatus] = useState<Status | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [p, rs, st] = await Promise.all([getProviders(), getRouterState(), getStatus()]);
      setProviders(p.providers);
      setRouterState({ ...rs, cooldowns: rs.cooldowns || p.state.cooldowns || [] });
      setStatus(st);
    } catch {
      // server not ready yet
    }
  }, []);

  useEffect(() => {
    if (isPill) return;
    refresh();
    const t = window.setInterval(refresh, 20000);
    return () => window.clearInterval(t);
  }, [refresh, isPill]);

  if (isPill) return <Pill />;

  const configured = status?.configuredProviders ?? providers.filter((p) => p.configured).length;

  return (
    <div className="app2">
      {page === 'workspace' ? (
        <Workspace
          providers={providers}
          routerState={routerState}
          configuredCount={configured}
          onOpenApi={() => setPage('api')}
          onRefresh={refresh}
        />
      ) : (
        <div className="api-wrap">
          <div className="api-bar">
            <button type="button" className="back-btn" onClick={() => setPage('workspace')}>
              → بازگشت به گفتگو
            </button>
          </div>
          <ApiCenter providers={providers} routerState={routerState} onRefresh={refresh} />
        </div>
      )}
    </div>
  );
}
