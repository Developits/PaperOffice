import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../api/client';

interface Overview {
  pendingApprovals: Array<{
    id: string; applicationId: string; fullName: string; maskedPassport: string;
    nationality: string | null; country: string | null; degree: string | null;
  }>;
  pendingPhoneLinks: Array<{ id: string; existingApplicationId: string; fullName: string }>;
  applications: Array<{
    id: string; fullName: string; status: string; paused: boolean; ownerId: string | null;
    requirements: Array<{ category: string; mandatory: boolean; status: string }>;
  }>;
  conflicts: Array<{
    id: string; studentId: string; fieldKey: string;
    baseValue: string | null; sheetValue: string | null; dbValue: string | null;
  }>;
  quarantined: Array<{ id: string; application_id: string; category: string | null; state: string; last_error_code: string | null }>;
  stuckJobs: Array<{ id: string; state: string; kind: string; last_error_code: string | null }>;
}

export function AdminPage() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [passphrase, setPassphrase] = useState('');
  const [loginError, setLoginError] = useState<string | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<'approvals' | 'students' | 'conflicts' | 'jobs'>('approvals');
  const [busy, setBusy] = useState<string | null>(null);

  const loadOverview = useCallback(async (q = '') => {
    const data = await apiFetch<Overview>(`/api/admin/overview${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    setOverview(data);
  }, []);

  useEffect(() => {
    void apiFetch<{ authenticated: boolean }>('/api/admin/me')
      .then((r) => {
        setAuthenticated(r.authenticated);
        if (r.authenticated) void loadOverview();
      })
      .catch(() => setAuthenticated(false));
  }, [loadOverview]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError(null);
    try {
      await apiFetch('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ passphrase }),
      });
      setPassphrase('');
      setAuthenticated(true);
      await loadOverview();
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : 'LOGIN_FAILED');
    }
  };

  const act = async (key: string, work: () => Promise<unknown>) => {
    setBusy(key);
    try {
      await work();
      await loadOverview(search);
    } finally {
      setBusy(null);
    }
  };

  if (authenticated === null) {
    return <div className="min-h-screen flex items-center justify-center text-sm text-slate-500">Checking session...</div>;
  }

  if (!authenticated) {
    return (
      <div className="min-h-screen flex items-center justify-center p-4">
        <form onSubmit={(e) => void handleLogin(e)} className="max-w-sm w-full bg-white rounded-2xl border border-slate-200 p-6 space-y-4">
          <h1 className="text-lg font-bold text-slate-900">PaperOffice Admin</h1>
          <input
            type="password"
            placeholder="Admin passphrase"
            value={passphrase}
            onChange={(e) => setPassphrase(e.target.value)}
            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
          />
          {loginError && <p className="text-xs text-rose-600">{loginError}</p>}
          <button type="submit" className="w-full py-2.5 rounded-xl bg-slate-900 text-white text-sm font-semibold">
            Sign In
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 pb-12">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-4xl mx-auto px-4 py-3 flex items-center justify-between">
          <h1 className="text-base font-bold text-slate-900">PaperOffice Admin</h1>
          <button
            type="button"
            onClick={() => void act('logout', async () => {
              await apiFetch('/api/admin/logout', { method: 'POST' });
              setAuthenticated(false);
            })}
            className="text-xs font-medium text-slate-600 hover:text-slate-900"
          >
            Sign Out
          </button>
        </div>
        <div className="max-w-4xl mx-auto px-4 pb-2 flex gap-2 overflow-x-auto">
          {(['approvals', 'students', 'conflicts', 'jobs'] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTab(t)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium capitalize ${tab === t ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}
            >
              {t}
            </button>
          ))}
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 pt-5 space-y-4">
        {overview && tab === 'approvals' && (
          <>
            <h2 className="text-xs font-semibold uppercase text-slate-500">Pending Owner Approvals ({overview.pendingApprovals.length})</h2>
            {overview.pendingApprovals.map((a) => (
              <div key={a.id} className="bg-white rounded-xl border border-slate-200 p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-semibold">{a.fullName || a.applicationId} ({a.maskedPassport})</div>
                  <div className="text-xs text-slate-500">{a.nationality ?? '?'} • {a.country ?? '?'} • {a.degree ?? '?'}</div>
                </div>
                <div className="flex gap-2">
                  {(['Mukter', 'Own'] as const).map((ownerCode) => (
                    <button
                      key={ownerCode}
                      type="button"
                      disabled={busy === a.id}
                      onClick={() => void act(a.id, () => apiFetch(`/api/admin/approvals/${a.id}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ ownerCode }),
                      }))}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium disabled:opacity-50"
                    >
                      Assign {ownerCode}
                    </button>
                  ))}
                </div>
              </div>
            ))}

            <h2 className="text-xs font-semibold uppercase text-slate-500 pt-2">Pending Phone Links ({overview.pendingPhoneLinks.length})</h2>
            {overview.pendingPhoneLinks.map((p) => (
              <div key={p.id} className="bg-white rounded-xl border border-slate-200 p-4 flex items-center justify-between gap-3">
                <div className="text-sm font-medium">{p.fullName || p.existingApplicationId}</div>
                <div className="flex gap-2">
                  {(['APPROVE', 'REJECT'] as const).map((decision) => (
                    <button
                      key={decision}
                      type="button"
                      disabled={busy === p.id}
                      onClick={() => void act(p.id, () => apiFetch(`/api/admin/phone-links/${p.id}`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ decision }),
                      }))}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium text-white ${decision === 'APPROVE' ? 'bg-emerald-600' : 'bg-rose-600'}`}
                    >
                      {decision}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </>
        )}

        {overview && tab === 'students' && (
          <div className="space-y-3">
            <input
              type="search"
              placeholder="Search student name or case ID..."
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                void loadOverview(e.target.value);
              }}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm"
            />
            {overview.applications.map((app) => (
              <div key={app.id} className="bg-white rounded-xl border border-slate-200 p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-sm font-semibold">{app.fullName || app.id}</div>
                    <div className="text-xs text-slate-500">{app.status} • {app.ownerId ?? 'No owner'} {app.paused ? '• PAUSED' : ''}</div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      onClick={() => void act(app.id, () => apiFetch(`/api/admin/applications/${app.id}/send-link`, { method: 'POST' }))}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-medium"
                    >
                      Send Link
                    </button>
                    <button
                      type="button"
                      onClick={() => void act(app.id, () => apiFetch(`/api/admin/applications/${app.id}/${app.paused ? 'resume' : 'pause'}`, { method: 'POST' }))}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-medium"
                    >
                      {app.paused ? 'Resume' : 'Pause'}
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {app.requirements.filter((r) => r.mandatory && r.status !== 'SAVED' && r.status !== 'EXEMPT').map((r) => (
                    <button
                      key={r.category}
                      type="button"
                      onClick={() => {
                        const reason = window.prompt(`Reason for waiving ${r.category}:`);
                        if (reason && reason.trim().length >= 3) {
                          void act(`${app.id}:${r.category}`, () => apiFetch(`/api/admin/applications/${app.id}/waive`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ category: r.category, reason }),
                          }));
                        }
                      }}
                      className="px-2 py-1 rounded-md bg-slate-100 hover:bg-amber-100 text-xs text-slate-700"
                    >
                      Waive {r.category}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {overview && tab === 'conflicts' && (
          <div className="space-y-3">
            {overview.conflicts.map((c) => (
              <div key={c.id} className="bg-white rounded-xl border border-slate-200 p-4 space-y-2">
                <div className="text-sm font-semibold">{c.fieldKey} ({c.studentId})</div>
                <div className="text-xs text-slate-600">Base: {c.baseValue ?? '—'} | Sheet: {c.sheetValue ?? '—'} | DB: {c.dbValue ?? '—'}</div>
                <div className="flex gap-2">
                  {(['SHEET', 'DB', 'DISMISS'] as const).map((decision) => (
                    <button
                      key={decision}
                      type="button"
                      onClick={() => void act(c.id, () => apiFetch(`/api/admin/conflicts/${c.id}/resolve`, {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ decision }),
                      }))}
                      className="px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-medium"
                    >
                      Keep {decision}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        {overview && tab === 'jobs' && (
          <div className="space-y-3">
            {overview.stuckJobs.map((j) => (
              <div key={j.id} className="bg-white rounded-xl border border-slate-200 p-4 flex items-center justify-between">
                <div className="text-xs">{j.kind}: {j.id} ({j.state}) {j.last_error_code ?? ''}</div>
                <button
                  type="button"
                  onClick={() => void act(j.id, () => apiFetch(`/api/admin/jobs/${j.id}/retry`, { method: 'POST' }))}
                  className="px-3 py-1 rounded-lg bg-slate-900 text-white text-xs"
                >
                  Retry
                </button>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
