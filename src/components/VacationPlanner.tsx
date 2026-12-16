'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/clientApi';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const label = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;

/**
 * "On Vacation" for a manager's team: everyone they are line manager or
 * department manager of (admins: everyone), for one month or a range,
 * including months ahead. A month marked here means no KPI is due from that
 * person and it does not count against completion - the same mark as the
 * button on each Submissions card.
 */
export default function VacationPlanner({ month, onClose, onChanged }: { month: string; onClose: () => void; onChanged: () => void }) {
  const [from, setFrom] = useState(month);
  const [to, setTo] = useState(month);
  const [q, setQ] = useState('');
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!from || !to) return;
    if (from > to) { setError('The "to" month is before the "from" month.'); return; }
    setError('');
    api(`/api/vacations?from=${from}&to=${to}`)
      .then(setData)
      .catch((e) => { setData(null); setError(e.message); });
  }, [from, to]);
  useEffect(load, [load]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return (data?.employees ?? []).filter(
      (e: any) => !s || e.name.toLowerCase().includes(s) || e.employeeId.toLowerCase().includes(s) || (e.departmentName ?? '').toLowerCase().includes(s)
    );
  }, [data, q]);
  const months: string[] = data?.months ?? [];
  const rangeText = months.length === 1 ? label(months[0]) : months.length ? `${label(months[0])} – ${label(months[months.length - 1])}` : '';

  async function change(e: any, method: 'POST' | 'DELETE', which: string[]) {
    setBusy(e.profileId);
    setOk('');
    setError('');
    try {
      await api('/api/vacations', { method, body: { employeeProfileId: e.profileId, months: which } });
      const what = which.length === 1 ? label(which[0]) : `${label(which[0])} – ${label(which[which.length - 1])}`;
      setOk(method === 'POST' ? `${e.name} is on vacation for ${what}.` : `${e.name}'s vacation for ${what} is cancelled.`);
      load();
      onChanged();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="card w-full sm:max-w-2xl max-h-[92vh] flex flex-col rounded-b-none sm:rounded-lg" onClick={(ev) => ev.stopPropagation()}>
        <div className="p-4 border-b border-slate-200 space-y-3">
          <div className="flex items-start gap-2">
            <div className="flex-1">
              <h3 className="font-bold text-slate-800">🏖 Mark employees On Vacation</h3>
              <p className="text-[12px] text-slate-500">
                No KPI is due from someone on vacation for those months, and they don&apos;t count against completion.
                Results already entered stay saved and come back if the vacation is cancelled.
              </p>
            </div>
            <button className="text-slate-400 hover:text-slate-700 text-lg leading-none" onClick={onClose} title="Close">✕</button>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label className="label">From</label>
              <input type="month" className="input" value={from} max={data?.latestMonth} onChange={(ev) => { if (!ev.target.value) return; setFrom(ev.target.value); if (ev.target.value > to) setTo(ev.target.value); }} />
            </div>
            <div>
              <label className="label">To</label>
              <input type="month" className="input" value={to} min={from} max={data?.latestMonth} onChange={(ev) => ev.target.value && setTo(ev.target.value)} />
            </div>
            <input className="input flex-1 min-w-[160px]" placeholder="Search name, ID or department…" value={q} onChange={(ev) => setQ(ev.target.value)} />
          </div>
          {error && <div className="text-[12.5px] px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{error}</div>}
          {ok && <div className="text-[12.5px] px-3 py-2 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-700">✔ {ok}</div>}
        </div>

        <div className="overflow-y-auto flex-1">
          {!data && !error && <div className="p-6 text-center text-sm text-slate-400">Loading…</div>}
          {data && shown.length === 0 && (
            <div className="p-6 text-center text-sm text-slate-400">
              {data.employees.length === 0 ? 'Nobody reports to you, so there is nobody to mark.' : 'Nobody matches the search.'}
            </div>
          )}
          {shown.map((e: any, i: number) => {
            const all = months.length > 0 && months.every((m) => e.vacationMonths.includes(m));
            const group = e.directReport ? 'Your direct reports' : e.departmentName ?? 'No department';
            const prev = i > 0 ? (shown[i - 1].directReport ? 'Your direct reports' : shown[i - 1].departmentName ?? 'No department') : null;
            return (
              <div key={e.profileId}>
                {group !== prev && (
                  <div className="px-4 py-1.5 bg-slate-50 border-y border-slate-100 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{group}</div>
                )}
                <div className="px-4 py-2.5 flex flex-wrap items-center gap-2 border-b border-slate-100">
                  <div className="flex-1 min-w-[180px]">
                    <div className="text-[13.5px] font-medium text-slate-800">{e.name}</div>
                    <div className="text-[11px] text-slate-400">
                      {e.employeeId}
                      {e.position ? ` · ${e.position}` : ''}
                      {!e.directReport && e.managerName ? ` · reports to ${e.managerName}` : ''}
                    </div>
                    {e.vacationMonths.length > 0 && (
                      <div className="flex flex-wrap gap-1 mt-1">
                        {e.vacationMonths.map((m: string) => (
                          <span key={m} className="badge bg-sky-100 text-sky-700">
                            🏖 {label(m)}
                            {months.length > 1 && (
                              <button
                                className="ml-1 text-sky-500 hover:text-red-600"
                                title={`Cancel ${label(m)} only`}
                                disabled={busy === e.profileId}
                                onClick={() => change(e, 'DELETE', [m])}
                              >
                                ✕
                              </button>
                            )}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                  {all ? (
                    <button className="btn-secondary btn-xs" disabled={busy === e.profileId} onClick={() => change(e, 'DELETE', months)}>
                      {busy === e.profileId ? 'Working…' : 'Cancel vacation'}
                    </button>
                  ) : (
                    <button className="btn-primary btn-xs" disabled={busy === e.profileId || months.length === 0} onClick={() => change(e, 'POST', months)}>
                      {busy === e.profileId ? 'Working…' : `On Vacation · ${rangeText}`}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="px-4 py-2 border-t border-slate-200 text-[11px] text-slate-400">
          Line managers see everyone under them, department managers their department. Vacation can be marked up to 12 months ahead.
        </div>
      </div>
    </div>
  );
}
