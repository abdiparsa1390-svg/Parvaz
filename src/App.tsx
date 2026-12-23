import { useCallback, useEffect, useState } from 'react';
import { getProviders, getRouterState, getStatus, ProviderView, RouterState, Status } from './api';
import ApiCenter from './components/ApiCenter';
import Workspace from './components/Workspace';

type Page = 'workspace' | 'api';

export default function App() {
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
    refresh();
    const t = window.setInterval(refresh, 20000);
    return () => window.clearInterval(t);
  }, [refresh]);

  const configured = status?.configuredProviders ?? providers.filter((p) => p.configured).length;
  const cooldownCount = status?.cooldowns?.length ?? 0;

  return (
    <div className="app">
      <aside className="sidebar">
        <div className="brand">
          <div className="logo">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none">
              <path d="M21.5 3.2 2.8 10.6c-.9.4-.8 1.6.1 1.9l6.6 2.1 2.3 6.5c.3.9 1.5.9 1.9.1l8-17.1c.4-.8-.4-1.5-1.2-1.1Z" fill="currentColor" />
              <path d="m9.5 14.6 9-9.4" stroke="#08101f" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </div>
          <div>
            <div className="brand-name">پرواز</div>
            <div className="brand-sub">Parvaz Agent</div>
          </div>
        </div>

        <nav className="nav">
          <button
            className={`nav-btn ${page === 'workspace' ? 'active' : ''}`}
            onClick={() => setPage('workspace')}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8">
              <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9.1 9.1 0 0 1-3.8-.8L3 21l1.8-4.9A8.1 8.1 0 0 1 4 11.5 8.4 8.4 0 0 1 12.5 3 8.4 8.4 0 0 1 21 11.5Z" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            فضای کار
          </button>
          <button className={`nav-btn ${page === 'api' ? 'active' : ''}`} onClick={() => setPage('api')}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8">
              <circle cx="8" cy="15" r="4" />
              <path d="m11 12 8-8 2 2-2 2 1.5 1.5-2 2L17 10l-2 2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            مرکز API
          </button>
        </nav>

        <div className="side-foot">
          <div className="side-title">وضعیت موتور</div>
          <div className="stat">
            <span>ارائه‌دهنده فعال</span>
            <b>{configured}</b>
          </div>
          <div className="stat">
            <span>مدل آماده پاسخ</span>
            <b>{status?.chatCandidates ?? 0}</b>
          </div>
          <div className="stat">
            <span>در محدودیت نرخ</span>
            <b className={cooldownCount ? 'warn-txt' : ''}>{cooldownCount}</b>
          </div>
          <div className="side-note">مدل‌ها بر اساس قدرت مرتب می‌شوند و در صورت رسیدن به محدودیت، پرواز سریع به مدل بعدی می‌رود.</div>
        </div>
      </aside>

      <main className="main">
        {page === 'workspace' ? (
          <Workspace
            providers={providers}
            routerState={routerState}
            onOpenApi={() => setPage('api')}
            onRefresh={refresh}
          />
        ) : (
          <ApiCenter providers={providers} routerState={routerState} onRefresh={refresh} />
        )}
      </main>
    </div>
  );
}
