'use client';

import { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { api } from '@/lib/clientApi';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const pct = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(2)}%`);
const thisQuarter = () => {
  const d = new Date();
  return `${d.getFullYear()}-Q${Math.ceil((d.getMonth() + 1) / 3)}`;
};
function quarterOptions() {
  const y = new Date().getFullYear();
  const out: string[] = [];
  for (let yr = y + 1; yr >= y - 2; yr--) for (let q = 4; q >= 1; q--) out.push(`${yr}-Q${q}`);
  return out;
}

const COLORS: Record<string, string> = { KPI: '#8755bb', SALES: '#008c70', EBITDA: '#386bd1' };
const TOTAL_STATE: Record<string, { label: string; cls: string }> = {
  FINAL: { label: 'Final', cls: 'bg-emerald-100 text-emerald-700' },
  PROVISIONAL: { label: 'Provisional', cls: 'bg-amber-100 text-amber-700' },
  UNAVAILABLE: { label: 'Unavailable', cls: 'bg-slate-100 text-slate-500' },
  PROFILE_NOT_SET: { label: 'Profile not set', cls: 'bg-slate-100 text-slate-500' },
};
const OUTCOME: Record<string, { label: string; cls: string }> = {
  PASSED: { label: 'Passed', cls: 'bg-emerald-100 text-emerald-700' },
  FAILED: { label: 'Failed', cls: 'bg-red-100 text-red-700' },
  UNAVAILABLE: { label: 'Unavailable', cls: 'bg-slate-100 text-slate-500' },
  NA: { label: 'N/A', cls: 'bg-slate-100 text-slate-500' },
};
const PROFILE_CLS: Record<string, string> = { FINANCIAL_KPI: 'bg-indigo-100 text-indigo-700', KPI_ONLY: 'bg-teal-100 text-teal-700' };

function ProfileTag({ p }: { p: { code: string; label: string } | null }) {
  return <span className={`badge ${p ? PROFILE_CLS[p.code] : 'bg-slate-100 text-slate-500'}`}>{p ? p.label : 'Not set'}</span>;
}

function compState(c: any) {
  if (c.state === 'NA') return { label: 'N/A', cls: 'bg-slate-100 text-slate-500' };
  if (c.state === 'COMPLETE') return { label: `Complete ${c.coverage.counted}/${c.coverage.required}`, cls: 'bg-emerald-100 text-emerald-700' };
  if (c.state === 'PROVISIONAL') return { label: `Provisional ${c.coverage.counted}/${c.coverage.required}`, cls: 'bg-amber-100 text-amber-700' };
  return { label: 'Unavailable', cls: 'bg-slate-100 text-slate-500' };
}

function Cell({ v }: { v: { value: number | null; state: string } }) {
  if (v.state === 'NA') return <span className="text-slate-400">N/A</span>;
  if (v.value == null) return <span className="text-slate-300" title="Not available yet">—</span>;
  return <span className={v.state === 'PROVISIONAL' ? 'text-amber-700' : ''} title={v.state === 'PROVISIONAL' ? 'Provisional' : undefined}>{pct(v.value)}</span>;
}

export default function ScorecardPage() {
  return (
    <Suspense fallback={<div className="card p-6 text-sm text-slate-400">Loading…</div>}>
      <Scorecard />
    </Suspense>
  );
}

function Scorecard() {
  const router = useRouter();
  const sp = useSearchParams();
  const quarter = sp.get('quarter') || thisQuarter();
  const departmentId = sp.get('dept') || '';
  const employeeId = sp.get('employeeId') || '';
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');

  const go = (next: { quarter?: string; dept?: string | null; employeeId?: string | null }) => {
    const p = new URLSearchParams();
    p.set('quarter', next.quarter ?? quarter);
    const d = next.dept === undefined ? departmentId : next.dept;
    const e = next.employeeId === undefined ? employeeId : next.employeeId;
    if (d) p.set('dept', d);
    if (e) p.set('employeeId', e);
    router.push(`/scorecard?${p.toString()}`);
  };

  useEffect(() => {
    setErr('');
    setLoading(true);
    const p = new URLSearchParams({ quarter });
    if (employeeId) p.set('employeeId', employeeId);
    else if (departmentId) p.set('departmentId', departmentId);
    api(`/api/scorecard?${p.toString()}`)
      .then((r) => { setData(r); setSearch(''); })
      .catch((e) => { setData(null); setErr(e.message); })
      .finally(() => setLoading(false));
  }, [quarter, departmentId, employeeId]);

  const crumbs = (
    <nav className="flex flex-wrap items-center gap-1.5 text-[13px]" aria-label="Breadcrumb">
      {data?.multiDepartment && data.mode !== 'DIRECTORY' && (
        <>
          <button className="text-brand-600 hover:underline" onClick={() => go({ dept: null, employeeId: null })}>Departments</button>
          <span className="text-slate-300">›</span>
        </>
      )}
      {data?.department && data.canListDepartment && (
        <>
          {data.mode === 'EMPLOYEE' ? (
            <button className="text-brand-600 hover:underline" onClick={() => go({ dept: data.department.id, employeeId: null })}>{data.department.name}</button>
          ) : (
            <span className="font-semibold text-slate-700">{data.department.name}</span>
          )}
          {data.mode === 'EMPLOYEE' && <span className="text-slate-300">›</span>}
        </>
      )}
      {data?.mode === 'EMPLOYEE' && <span className="font-semibold text-slate-700">{data.employee.name}</span>}
      {data?.mode === 'DIRECTORY' && <span className="font-semibold text-slate-700">All departments</span>}
    </nav>
  );

  return (
    <div className="space-y-4 print:space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex-1 min-w-[200px]">{crumbs}</div>
        <label className="text-[12px] text-slate-500 flex items-center gap-1.5">
          Quarter
          <select className="input !text-[13px]" value={quarter} onChange={(e) => go({ quarter: e.target.value })}>
            {quarterOptions().map((q) => <option key={q} value={q}>{q.replace('-', ' ')}</option>)}
          </select>
        </label>
        {data?.mode === 'ROSTER' && (
          <a className="btn-secondary" href={`/api/scorecard/export?quarter=${quarter}&departmentId=${encodeURIComponent(data.department.id)}`}>↓ Export department to Excel</a>
        )}
        {data?.mode === 'EMPLOYEE' && (
          <a className="btn-secondary" href={`/api/scorecard/export?quarter=${quarter}&employeeId=${encodeURIComponent(data.employee.employeeId)}`}>↓ Export employee scorecard</a>
        )}
        {data?.mode === 'EMPLOYEE' && <button className="btn-secondary print:hidden" onClick={() => window.print()}>Print</button>}
      </div>

      {err && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{err}</div>}
      {loading && !data && <div className="card p-6 text-sm text-slate-400">Loading…</div>}
      {data?.mode === 'NONE' && <div className="card p-6 text-sm text-slate-500">There is no scorecard to show for your account.</div>}
      {data?.mode === 'DIRECTORY' && <Directory data={data} onOpen={(id) => go({ dept: id, employeeId: null })} />}
      {data?.mode === 'ROSTER' && (
        <Roster data={data} search={search} setSearch={setSearch} onOpen={(emp) => go({ dept: data.department.id, employeeId: emp })} />
      )}
      {data?.mode === 'EMPLOYEE' && <EmployeeDetail data={data} />}
    </div>
  );
}

function Directory({ data, onOpen }: { data: any; onOpen: (id: string) => void }) {
  const total = data.departments.reduce((s: number, d: any) => s + d.employees, 0);
  return (
    <section className="space-y-3">
      <div>
        <h1 className="text-lg font-bold text-slate-800">Department directory</h1>
        <p className="text-[12.5px] text-slate-500">{data.departments.length} departments · {total} employees you can view for {data.quarter}. Choose a department to open its roster.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {data.departments.map((d: any) => (
          <button key={d.id} onClick={() => onOpen(d.id)} className="card p-4 text-left hover:ring-2 hover:ring-brand-500/30 transition">
            <div className="flex items-start justify-between gap-2">
              <div className="font-semibold text-slate-800">{d.name}</div>
              <span className="text-[12px] text-slate-500 whitespace-nowrap">{d.employees} employee{d.employees === 1 ? '' : 's'}</span>
            </div>
            <div className="text-[11.5px] text-slate-400 mt-0.5">{d.brands.length ? d.brands.join(', ') : 'No brand'}</div>
            <div className="flex flex-wrap gap-1.5 mt-3 text-[11px]">
              <span className="badge bg-emerald-100 text-emerald-700">{d.totals.final} final</span>
              <span className="badge bg-amber-100 text-amber-700">{d.totals.provisional} provisional</span>
              <span className="badge bg-slate-100 text-slate-500">{d.totals.unavailable} unavailable</span>
            </div>
            <div className="flex flex-wrap gap-1.5 mt-1.5 text-[11px]">
              <span className="badge bg-indigo-50 text-indigo-700">{d.profiles.FINANCIAL_KPI} Financial + KPI</span>
              <span className="badge bg-teal-50 text-teal-700">{d.profiles.KPI_ONLY} KPI Only</span>
              {d.profiles.NOT_SET > 0 && <span className="badge bg-slate-100 text-slate-500">{d.profiles.NOT_SET} not set</span>}
            </div>
            <div className="text-[11.5px] text-slate-500 mt-2">KPI result available for {d.kpiApproved} of {d.employees}</div>
          </button>
        ))}
      </div>
    </section>
  );
}

function Roster({ data, search, setSearch, onOpen }: { data: any; search: string; setSearch: (s: string) => void; onOpen: (emp: string) => void }) {
  const PAGE = 50;
  const [page, setPage] = useState(0);
  const rows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return q ? data.rows.filter((r: any) => r.name.toLowerCase().includes(q) || r.employeeId.toLowerCase().includes(q) || (r.position ?? '').toLowerCase().includes(q)) : data.rows;
  }, [data, search]);
  useEffect(() => setPage(0), [search]);
  const shown = rows.slice(page * PAGE, page * PAGE + PAGE);
  const f = data.settings.FINANCIAL_KPI;
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex-1">
          <h1 className="text-lg font-bold text-slate-800">{data.department.name}</h1>
          <p className="text-[12.5px] text-slate-500">{data.rows.length} employee{data.rows.length === 1 ? '' : 's'} · {data.quarter} · Financial + KPI weights KPI {f.kpi.weight}% / Sales {f.sales?.weight}% / EBITDA {f.ebitda?.weight}%; KPI Only: KPI {data.settings.KPI_ONLY.kpi.weight}%</p>
        </div>
        <input className="input w-60" placeholder="Search this department…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search employees in this department" />
      </div>
      <div className="card table-scroll">
        <table className="w-full min-w-[980px]">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Employee ID</th>
              <th className="table-th">Name</th>
              <th className="table-th">Position</th>
              <th className="table-th">Profile</th>
              <th className="table-th text-right">KPI</th>
              <th className="table-th text-right">Sales</th>
              <th className="table-th text-right">EBITDA</th>
              <th className="table-th text-right">Total score</th>
              <th className="table-th">Status</th>
              <th className="table-th" />
            </tr>
          </thead>
          <tbody>
            {shown.map((r: any) => (
              <tr key={r.employeeId} className="border-t border-slate-100 hover:bg-slate-50/60">
                <td className="table-td font-mono text-xs">{r.employeeId}</td>
                <td className="table-td font-medium"><button className="text-brand-700 hover:underline text-left" onClick={() => onOpen(r.employeeId)}>{r.name}</button></td>
                <td className="table-td text-xs">{r.position ?? '—'}</td>
                <td className="table-td"><ProfileTag p={r.profile} /></td>
                <td className="table-td text-right text-sm"><Cell v={r.kpi} /></td>
                <td className="table-td text-right text-sm"><Cell v={r.sales} /></td>
                <td className="table-td text-right text-sm"><Cell v={r.ebitda} /></td>
                <td className="table-td text-right font-semibold">
                  {r.total == null ? <span className="text-slate-300">—</span> : <span className={r.totalState === 'PROVISIONAL' ? 'text-amber-700' : ''}>{pct(r.total)}</span>}
                </td>
                <td className="table-td text-[11.5px] text-slate-600 max-w-[260px]">{r.status}</td>
                <td className="table-td text-right"><button className="btn-secondary btn-xs" onClick={() => onOpen(r.employeeId)}>View</button></td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr><td className="table-td text-center text-slate-400 py-8" colSpan={10}>No employees match.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {rows.length > PAGE && (
        <div className="flex items-center justify-end gap-2 text-[12px] text-slate-500">
          <button className="btn-secondary btn-xs" disabled={page === 0} onClick={() => setPage(page - 1)}>‹ Prev</button>
          <span>Page {page + 1} / {Math.ceil(rows.length / PAGE)}</span>
          <button className="btn-secondary btn-xs" disabled={(page + 1) * PAGE >= rows.length} onClick={() => setPage(page + 1)}>Next ›</button>
        </div>
      )}
      <p className="text-[11.5px] text-slate-400">Blank (—) = not available yet; N/A = not applicable to the profile; amber = provisional (not every month approved / published). The export contains every employee of this department for the quarter, whatever the search.</p>
    </section>
  );
}

function EmployeeDetail({ data }: { data: any }) {
  const e = data.employee;
  const r = e.result;
  const [kpi, sales, ebitda] = r.components;
  const ts = TOTAL_STATE[r.totalState];
  const months: string[] = data.months;
  const from = months[0];
  const to = months[2];

  return (
    <div className="space-y-4">
      {/* 2. Employee header */}
      <div className="rounded-xl p-5 text-white flex flex-wrap items-center justify-between gap-3" style={{ background: 'linear-gradient(120deg,#0b2a3a,#0f766e)' }}>
        <div>
          <div className="text-[11px] uppercase tracking-wide opacity-70">Quarterly employee scorecard</div>
          <h1 className="text-xl font-bold">{e.name}</h1>
          <div className="text-sm opacity-80">{e.employeeId}{e.position ? ` · ${e.position}` : ''} · {e.department ?? 'No department'}</div>
          <div className="text-sm mt-1">Financial scope: <b>{e.company?.name ?? 'No brand (department not linked)'}</b></div>
        </div>
        <div className="text-right space-y-1">
          <div className="text-[11px] uppercase opacity-70">Quarter</div>
          <div className="text-2xl font-bold">{data.quarter.replace('-', ' ')}</div>
          <div className="text-[12px]">Profile: <b>{e.profile ? `${e.profile.label} (from ${e.profile.effectiveQuarter})` : 'Not set'}</b></div>
        </div>
      </div>

      {!e.profile && (
        <div className="text-xs bg-amber-50 border border-amber-200 rounded-md px-3 py-2 text-amber-800">
          <b>No Performance Profile is set for {data.quarter}.</b> The achievements below are shown as they are; the weighted total is not calculated until Admin or HR set this person&apos;s profile (Financial + KPI or KPI Only). Nothing is assumed.
        </div>
      )}

      {/* 3. Quarterly KPI breakdown */}
      <section className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h2 className="font-semibold text-slate-800">Quarterly KPI Breakdown</h2>
            <div className="text-xs text-slate-500">Average of the approved monthly KPI scores; months in review or not submitted are left out, not counted as zero.</div>
          </div>
          <div className="text-right">
            <div className="text-3xl font-bold" style={{ color: COLORS.KPI }}>{pct(kpi.achievement)}</div>
            <span className={`badge ${compState(kpi).cls}`}>{kpi.state === 'UNAVAILABLE' ? kpi.note ?? 'Unavailable' : `${compState(kpi).label} months approved`}</span>
          </div>
        </div>
        <div className="grid gap-2 sm:grid-cols-3">
          {e.kpiMonths.map((m: any) => (
            <div key={m.month} className="border border-slate-100 rounded-lg p-3">
              <div className="flex justify-between items-center">
                <b className="text-sm">{monthLabel(m.month)}</b>
                <span className={`badge ${m.due === 0 ? 'bg-slate-100 text-slate-400' : m.state === 'APPROVED' ? 'bg-emerald-100 text-emerald-700' : m.state === 'PENDING' ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>
                  {m.due === 0 ? 'Not applicable' : m.state === 'APPROVED' ? 'Approved' : m.state === 'PENDING' ? 'In review' : 'Not submitted'}
                </span>
              </div>
              <div className="text-2xl font-bold mt-1">{m.state === 'APPROVED' ? pct(m.score) : '—'}</div>
              <div className="text-[11px] text-slate-400">{m.due ? `${m.due} KPI${m.due === 1 ? '' : 's'} due` : 'No KPI due'}</div>
            </div>
          ))}
        </div>
      </section>

      {/* 4. Overall scorecard */}
      <section className="card p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-slate-800">Overall Scorecard</h2>
            <div className="text-xs text-slate-500">
              {e.profile ? `${e.profile.label}: ` : ''}weighted total = sum of achievement × weight. A component below its threshold fails on its own; it does not change the others.
            </div>
          </div>
          <div className="text-right">
            <div className="text-[11px] uppercase tracking-wide text-slate-400">Weighted total</div>
            <div className="text-4xl font-black text-slate-900">{pct(r.total)}</div>
            <span className={`badge ${ts.cls}`}>{ts.label}</span>
            {data.previous && (
              <div className="text-[11px] text-slate-400 mt-1">
                {data.previous.quarter}: {data.previous.total == null ? 'no total' : `${pct(data.previous.total)} (${TOTAL_STATE[data.previous.totalState].label.toLowerCase()})`}
              </div>
            )}
          </div>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          {r.components.map((c: any) => (
            <article key={c.key} className="rounded-lg border border-slate-200 p-4 space-y-1.5" style={{ borderTop: `3px solid ${COLORS[c.key]}` }}>
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-slate-800">{c.key === 'KPI' ? 'KPI achievement' : `${c.label} achievement`}</h3>
                <span className={`badge ${OUTCOME[c.outcome].cls}`}>{OUTCOME[c.outcome].label}</span>
              </div>
              <div className="text-3xl font-bold text-slate-900">{c.state === 'NA' ? 'N/A' : pct(c.achievement)}</div>
              <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                <div className="h-full" style={{ width: `${Math.max(0, Math.min(c.achievement ?? 0, 100))}%`, background: COLORS[c.key] }} />
              </div>
              <div className="flex justify-between text-[11.5px] text-slate-500">
                <span>Weight <b>{c.weight == null ? (c.state === 'NA' ? 'N/A' : '—') : `${c.weight}%`}</b></span>
                <span>Threshold <b>{c.threshold == null ? (c.state === 'NA' ? 'N/A' : '—') : `${c.threshold}%`}</b></span>
              </div>
              <div className="text-[11px] text-slate-400">{c.state === 'NA' ? c.note : c.achievement == null ? c.note ?? 'Not available yet' : compState(c).label}</div>
            </article>
          ))}
        </div>

        <div className="table-scroll border border-slate-200 rounded-md">
          <table className="w-full text-[13px]">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Component</th>
                <th className="table-th text-right">Achievement</th>
                <th className="table-th text-right">Weight</th>
                <th className="table-th text-right">Threshold</th>
                <th className="table-th">Result</th>
                <th className="table-th">Coverage</th>
                <th className="table-th text-right">Weighted contribution</th>
              </tr>
            </thead>
            <tbody>
              {r.components.map((c: any) => (
                <tr key={c.key} className="border-t border-slate-100">
                  <td className="table-td font-medium">{c.label}</td>
                  <td className="table-td text-right">{c.state === 'NA' ? 'N/A' : pct(c.achievement)}</td>
                  <td className="table-td text-right">{c.weight == null ? (c.state === 'NA' ? 'N/A' : '—') : `${c.weight}%`}</td>
                  <td className="table-td text-right">{c.threshold == null ? (c.state === 'NA' ? 'N/A' : '—') : `${c.threshold}%`}</td>
                  <td className="table-td"><span className={`badge ${OUTCOME[c.outcome].cls}`}>{OUTCOME[c.outcome].label}</span></td>
                  <td className="table-td"><span className={`badge ${compState(c).cls}`}>{compState(c).label}</span></td>
                  <td className="table-td text-right">{c.state === 'NA' ? 'N/A' : pct(c.contribution)}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-slate-200 bg-slate-50/60 font-semibold">
                <td className="table-td">Total</td>
                <td className="table-td" />
                <td className="table-td text-right">{r.totalWeight == null ? '—' : `${r.totalWeight}%`}</td>
                <td className="table-td" />
                <td className="table-td" colSpan={2}><span className={`badge ${ts.cls}`}>{ts.label}</span></td>
                <td className="table-td text-right">{pct(r.total)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        {r.totalState === 'PROVISIONAL' && (
          <p className="text-[11.5px] text-amber-700">Provisional: not every applicable month is approved / published yet, so this is not a final quarter result.</p>
        )}
      </section>

      {/* 5. Monthly financial breakdown */}
      <section className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h2 className="font-semibold text-slate-800">Monthly financial breakdown</h2>
            <div className="text-xs text-slate-500">{e.company ? `${e.company.name} · published achievement percentages only (amounts stay confidential)` : 'The department is not linked to a brand, so there is no financial scope. There is no fallback to group results.'}</div>
          </div>
          {sales.state !== 'NA' && e.company && (
            <div className="flex gap-2 text-[11.5px]">
              <span className={`badge ${compState(sales).cls}`}>Sales {sales.coverage.counted}/3</span>
              <span className={`badge ${compState(ebitda).cls}`}>EBITDA {ebitda.coverage.counted}/3</span>
            </div>
          )}
        </div>
        {sales.state === 'NA' ? (
          <div className="text-[12.5px] text-slate-500">Sales and EBITDA are not applicable to the KPI Only profile.</div>
        ) : e.financeMonths ? (
          <div className="table-scroll border border-slate-200 rounded-md">
            <table className="w-full text-[13px]">
              <thead className="bg-slate-50">
                <tr>
                  <th className="table-th">Metric</th>
                  {months.map((m) => <th key={m} className="table-th text-right">{monthLabel(m)}</th>)}
                  <th className="table-th text-right">Quarter (average)</th>
                </tr>
              </thead>
              <tbody>
                {[sales, ebitda].map((c: any) => (
                  <tr key={c.key} className="border-t border-slate-100">
                    <td className="table-td font-medium" style={{ color: COLORS[c.key] }}>{c.label}</td>
                    {c.months.map((m: any) => (
                      <td key={m.month} className="table-td text-right">
                        {m.state === 'PUBLISHED' ? pct(m.value) : (
                          <span className="text-[11px] text-slate-400">
                            {m.state === 'PENDING' ? 'Awaiting approval' : m.state === 'INVALID' ? 'Target needs review' : m.state === 'UNPUBLISHED' ? 'Not published' : 'Not entered'}
                          </span>
                        )}
                      </td>
                    ))}
                    <td className="table-td text-right font-semibold">{pct(c.achievement)} <span className="text-[10.5px] text-slate-400 font-normal">({c.coverage.counted}/3)</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="text-[12.5px] text-slate-500">No financial scope for this quarter.</div>
        )}
        <p className="text-[11px] text-slate-400 mt-2">
          Quarter = the average of the published monthly percentages, each month counting equally; an unpublished month is left out (never zero) and a real 0% counts. Sales and EBITDA are not capped at 100%.
        </p>
      </section>

      {/* 6. Individual KPI results */}
      <section className="card p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="font-semibold text-slate-800">Individual KPI results</h2>
            <div className="text-xs text-slate-500">Each KPI against its own target and threshold, month by month.</div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Link className="btn-secondary btn-xs" href={`/?view=failed&status=ALL&employeeId=${encodeURIComponent(e.employeeId)}&from=${from}&to=${to}`}>All KPI results →</Link>
            <Link className="btn-secondary btn-xs" href={`/?view=failed&employeeId=${encodeURIComponent(e.employeeId)}&from=${from}&to=${to}`}>Failed KPIs →</Link>
            <Link className="btn-secondary btn-xs" href={`/?view=achievers&employeeId=${encodeURIComponent(e.employeeId)}&from=${from}&to=${to}`}>100%+ KPIs →</Link>
          </div>
        </div>
        <KpiResults employeeId={e.employeeId} from={from} to={to} />
      </section>
    </div>
  );
}

function KpiResults({ employeeId, from, to }: { employeeId: string; from: string; to: string }) {
  const [rows, setRows] = useState<any[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => {
    setRows(null);
    setErr('');
    api(`/api/reports/kpi-results?mode=results&status=ALL&pageSize=1000&employeeId=${encodeURIComponent(employeeId)}&from=${from}&to=${to}`)
      .then((r) => setRows(r.rows ?? []))
      .catch((e) => setErr(e.message));
  }, [employeeId, from, to]);
  if (err) return <div className="text-[12px] text-slate-400 mt-2">{err}</div>;
  if (!rows) return <div className="text-[12px] text-slate-400 mt-2">Loading…</div>;
  if (!rows.length) return <div className="text-[12px] text-slate-400 mt-2">No KPI results for this quarter.</div>;
  const OUT: Record<string, string> = {
    PASSED: 'bg-emerald-100 text-emerald-700', FAILED: 'bg-red-100 text-red-700', AWAITING_APPROVAL: 'bg-amber-100 text-amber-700',
    NOT_SUBMITTED: 'bg-slate-100 text-slate-500', RETURNED: 'bg-orange-100 text-orange-700',
  };
  return (
    <div className="table-scroll border border-slate-200 rounded-md mt-3">
      <table className="w-full text-[12.5px] min-w-[760px]">
        <thead className="bg-slate-50">
          <tr>
            <th className="table-th">Month</th>
            <th className="table-th">KPI</th>
            <th className="table-th">Direction</th>
            <th className="table-th text-right">Target</th>
            <th className="table-th text-right">Threshold</th>
            <th className="table-th text-right">Actual</th>
            <th className="table-th text-right">Score</th>
            <th className="table-th">Result</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((x: any, i: number) => (
            <tr key={x.key ?? i} className="border-t border-slate-100">
              <td className="table-td whitespace-nowrap">{x.month ? monthLabel(x.month) : '—'}</td>
              <td className="table-td"><span className="font-mono text-[11px] text-slate-400 mr-1">{x.kpi.code}</span>{x.kpi.name}</td>
              <td className="table-td text-[11.5px]">{x.kpi.directionLabel}</td>
              <td className="table-td text-right">{x.target ?? '—'}</td>
              <td className="table-td text-right">{x.threshold ?? '—'}</td>
              <td className="table-td text-right">{x.actual ?? '—'}</td>
              <td className="table-td text-right">{x.achievement == null ? '—' : pct(x.achievement)}</td>
              <td className="table-td"><span className={`badge ${OUT[x.outcome] ?? 'bg-slate-100 text-slate-500'}`}>{x.outcomeLabel ?? String(x.outcome ?? '').replace(/_/g, ' ').toLowerCase()}</span></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
