'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/clientApi';
import { useApp } from '@/components/AppContext';

/**
 * Compliance Control Center - read-only monitoring. Every count is derived on
 * request from existing data (see /api/control-center); nothing is stored,
 * assigned or sent. Compliance monitors and escalates; owners fix in the
 * linked screen.
 */

const SEV: Record<string, { dot: string; badge: string; label: string }> = {
  attention: { dot: 'bg-amber-500', badge: 'bg-amber-100 text-amber-800', label: 'Needs attention' },
  info: { dot: 'bg-sky-500', badge: 'bg-sky-100 text-sky-800', label: 'For information' },
  ok: { dot: 'bg-emerald-500', badge: 'bg-emerald-100 text-emerald-700', label: 'Clear' },
  unavailable: { dot: 'bg-slate-400', badge: 'bg-slate-100 text-slate-500', label: 'Unavailable' },
};

function thisMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function monthOptions() {
  const d = new Date();
  const out: string[] = [];
  for (let i = 0; i < 18; i++) {
    const x = new Date(d.getFullYear(), d.getMonth() - i, 1);
    out.push(`${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;

export default function ControlCenterTab() {
  const { setAdminTab } = useApp();
  const router = useRouter();
  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [only, setOnly] = useState<'all' | 'attention'>('all');
  const [search, setSearch] = useState('');

  useEffect(() => {
    setErr('');
    setLoading(true);
    api(`/api/control-center?month=${month}`)
      .then(setData)
      .catch((e) => { setData(null); setErr(e.message); })
      .finally(() => setLoading(false));
  }, [month]);

  const go = (link: { kind: string; target: string }) => {
    if (link.kind === 'admin') {
      setAdminTab(link.target);
      window.scrollTo({ top: 0 });
    } else router.push(link.target);
  };

  const sections = useMemo(() => (data?.sections ?? []).filter((s: any) => only === 'all' || s.severity === 'attention'), [data, only]);
  const attention = (data?.sections ?? []).filter((s: any) => s.severity === 'attention').length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-[240px]">
          <h2 className="font-semibold text-slate-800">Compliance Control Center</h2>
          <p className="text-[12px] text-slate-500">
            Read-only monitoring across Submissions, Assignments, the KPI Library, Hierarchy, Users, Financial Submissions and the Audit Log. Nothing here is stored, assigned or sent —
            follow the link to the screen where the owner fixes it.
          </p>
        </div>
        <label className="text-[12px] text-slate-500 flex flex-col">
          Month
          <select className="input" value={month} onChange={(e) => setMonth(e.target.value)}>
            {monthOptions().map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select>
        </label>
        <select className="input" value={only} onChange={(e) => setOnly(e.target.value as any)} aria-label="Show">
          <option value="all">All checks</option>
          <option value="attention">Needs attention only</option>
        </select>
      </div>

      {err && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{err}</div>}
      {loading && <div className="text-[12px] text-slate-400">Checking…</div>}

      {data && (
        <div className="text-[12px] text-slate-500">
          {monthLabel(data.month)} · {data.quarter} · <b className="text-amber-700">{attention}</b> of {data.sections.length} checks need attention · read {new Date(data.generatedAt).toLocaleTimeString()}
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
        {sections.map((s: any) => (
          <button
            key={s.key}
            onClick={() => { setOpen(open === s.key ? null : s.key); setSearch(''); }}
            className={`card p-3 text-left transition hover:ring-2 hover:ring-brand-500/30 ${open === s.key ? 'ring-2 ring-brand-500/50' : ''}`}
            aria-expanded={open === s.key}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className={`inline-block h-2.5 w-2.5 rounded-full ${SEV[s.severity].dot}`} />
                <span className="font-semibold text-slate-800 text-[13.5px]">{s.title}</span>
              </div>
              <span className="text-2xl font-bold text-slate-800">{s.severity === 'unavailable' ? '—' : s.count}</span>
            </div>
            <div className="flex items-center gap-2 mt-1">
              <span className={`badge ${SEV[s.severity].badge}`}>{SEV[s.severity].label}</span>
              <span className="text-[11px] text-slate-400">Source: {s.source}</span>
            </div>
            {s.note && <div className="text-[11.5px] text-slate-500 mt-1.5">{s.note}</div>}
          </button>
        ))}
      </div>

      {open && data && (() => {
        const s = data.sections.find((x: any) => x.key === open);
        if (!s) return null;
        const q = search.trim().toLowerCase();
        const items = q ? s.items.filter((i: any) => `${i.who ?? ''} ${i.employeeId ?? ''} ${i.department ?? ''} ${i.status ?? ''}`.toLowerCase().includes(q)) : s.items;
        return (
          <section className="card p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold text-slate-800 flex-1">{s.title}</h3>
              {s.items.length > 0 && <input className="input w-56" placeholder="Filter this list…" value={search} onChange={(e) => setSearch(e.target.value)} />}
              {s.link && <button className="btn-secondary" onClick={() => go(s.link)}>{s.link.label} →</button>}
            </div>
            {s.items.length === 0 ? (
              <div className="text-[12.5px] text-slate-500">{s.severity === 'ok' ? 'Nothing to report.' : s.link ? 'See the linked screen for the list.' : 'No details.'}</div>
            ) : (
              <div className="table-scroll border border-slate-200 rounded-md max-h-[60vh]">
                <table className="w-full text-[12.5px] min-w-[860px]">
                  <thead className="bg-slate-50 sticky top-0">
                    <tr>
                      <th className="table-th">Employee / item</th>
                      <th className="table-th">Department</th>
                      <th className="table-th">Period</th>
                      <th className="table-th">Responsible</th>
                      <th className="table-th">Status</th>
                      <th className="table-th text-right">Age (days)</th>
                      <th className="table-th" />
                    </tr>
                  </thead>
                  <tbody>
                    {items.map((i: any, n: number) => (
                      <tr key={n} className="border-t border-slate-100">
                        <td className="table-td">{i.who ?? '—'}{i.employeeId && <div className="font-mono text-[11px] text-slate-400">{i.employeeId}</div>}</td>
                        <td className="table-td">{i.department ?? '—'}</td>
                        <td className="table-td whitespace-nowrap">{i.period ?? '—'}</td>
                        <td className="table-td">{i.owner ?? '—'}</td>
                        <td className="table-td">{i.status}</td>
                        <td className="table-td text-right">{i.ageDays ?? '—'}</td>
                        <td className="table-td text-right">{i.link && <button className="btn-secondary btn-xs" onClick={() => go(i.link)}>{i.link.label}</button>}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {s.count > s.items.length && s.items.length > 0 && <div className="text-[11px] text-slate-400">Showing the first {s.items.length} of {s.count}. The linked screen has the full list.</div>}
          </section>
        );
      })()}
    </div>
  );
}
