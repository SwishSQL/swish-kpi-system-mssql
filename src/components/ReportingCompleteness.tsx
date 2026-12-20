'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from './AppContext';
import { api, defaultMonthKey, fmt } from '@/lib/clientApi';
import { PILLARS, pillarLabel } from '@/lib/companies';
import type { CompletenessReport } from '@/lib/completenessData';
import type { Counts, DepartmentLine } from '@/lib/completeness';

const STATUS: Record<string, { label: string; cls: string }> = {
  FINAL: { label: 'Final', cls: 'bg-emerald-100 text-emerald-700' },
  PROVISIONAL: { label: 'Provisional', cls: 'bg-sky-100 text-sky-700' },
  INCOMPLETE: { label: 'Incomplete', cls: 'bg-amber-100 text-amber-800' },
  NO_DATA: { label: 'No data', cls: 'bg-slate-100 text-slate-500' },
};
const SEGMENTS: { key: keyof Counts; label: string; color: string }[] = [
  { key: 'approved', label: 'Approved', color: '#059669' },
  { key: 'awaiting', label: 'Awaiting approval', color: '#6366f1' },
  { key: 'returned', label: 'Returned', color: '#ea580c' },
  { key: 'missing', label: 'Missing', color: '#f59e0b' },
];
const pctText = (v: number | null) => (v === null ? '—' : `${fmt(v, 1)}%`);
const n = (v: number) => v.toLocaleString();

function Tile({ title, value, sub, tone }: { title: string; value: string; sub: React.ReactNode; tone?: string }) {
  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3 py-2.5">
      <div className="text-[11.5px] font-medium text-slate-500">{title}</div>
      <div className={`text-[22px] font-semibold tabular-nums leading-tight ${tone ?? 'text-slate-900'}`}>{value}</div>
      <div className="text-[11px] text-slate-500 leading-snug">{sub}</div>
    </div>
  );
}

/**
 * Reporting completeness - read before the scores below it: how many people a
 * score rests on, out of whom, for which period and scope, and whether it is
 * final. Served by GET /api/dashboard; definitions in src/lib/completeness.ts.
 */
export default function ReportingCompleteness() {
  const { refreshKey } = useApp();
  const latest = defaultMonthKey();
  const [kind, setKind] = useState<'month' | 'quarter'>('month');
  const [month, setMonth] = useState(latest);
  const [year, setYear] = useState(Number(latest.slice(0, 4)));
  const [quarter, setQuarter] = useState(Math.ceil(Number(latest.slice(5)) / 3));
  const [brandId, setBrandId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [pillar, setPillar] = useState('');
  const [data, setData] = useState<CompletenessReport | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [showDepts, setShowDepts] = useState(false);
  const [openDept, setOpenDept] = useState<string | null>(null);
  const seq = useRef(0);

  const query = useMemo(() => {
    const p = new URLSearchParams();
    if (kind === 'month') p.set('month', month);
    else p.set('quarter', `${year}-Q${quarter}`);
    if (brandId) p.set('brandId', brandId);
    if (departmentId) p.set('departmentId', departmentId);
    if (pillar) p.set('pillar', pillar);
    return p.toString();
  }, [kind, month, year, quarter, brandId, departmentId, pillar]);

  useEffect(() => {
    const mine = ++seq.current;
    setLoading(true);
    api(`/api/dashboard?${query}`)
      .then((r) => { if (mine === seq.current) { setData(r); setError(''); setOpenDept(null); } })
      .catch((e) => mine === seq.current && setError(e.message))
      .finally(() => mine === seq.current && setLoading(false));
  }, [query, refreshKey]);

  const c = data?.completeness;
  const unit = data?.period.kind === 'quarter' ? 'employee-months' : 'employees';
  const status = STATUS[c?.status ?? 'NO_DATA'];
  const noneLine = c?.pillars.find((p) => p.pillar === 'NONE');
  const rowsDueAll = c?.pillars.reduce((s, p) => s + p.rowsDue, 0) ?? 0;
  const deptLines: DepartmentLine[] = (c?.byDepartment ?? []).filter((d) => d.headcount > 0);
  const drill = openDept !== null ? c?.employees.filter((e) => (e.departmentId ?? '') === openDept) ?? [] : [];

  const filtersBar = (
    <div className="flex flex-wrap items-end gap-2">
      <div className="flex rounded-full bg-slate-200/70 p-0.5 text-[12px]">
        {(['month', 'quarter'] as const).map((k) => (
          <button key={k} type="button" onClick={() => setKind(k)}
            className={`rounded-full px-2.5 py-0.5 font-medium ${kind === k ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500'}`}>
            {k === 'month' ? 'Month' : 'Quarter'}
          </button>
        ))}
      </div>
      {kind === 'month' ? (
        <input type="month" className="input !py-1 text-[13px]" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
      ) : (
        <>
          <select className="input !py-1 text-[13px]" value={year} onChange={(e) => setYear(Number(e.target.value))}>
            {[year - 2, year - 1, year, year + 1].map((y) => <option key={y}>{y}</option>)}
          </select>
          <div className="flex gap-1">
            {[1, 2, 3, 4].map((q) => (
              <button key={q} type="button" className={q === quarter ? 'btn-primary btn-xs' : 'btn-secondary btn-xs'} onClick={() => setQuarter(q)}>Q{q}</button>
            ))}
          </div>
        </>
      )}
      <select className="input !py-1 text-[13px]" value={brandId} onChange={(e) => setBrandId(e.target.value)} aria-label="Brand">
        <option value="">All brands</option>
        <option value="none">No brand</option>
        {(data?.options.brands ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
      </select>
      {(data?.options.departments.length ?? 0) > 1 && (
        <select className="input !py-1 text-[13px] max-w-[220px]" value={departmentId} onChange={(e) => setDepartmentId(e.target.value)} aria-label="Department">
          <option value="">All departments</option>
          {data!.options.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
      )}
      <select className="input !py-1 text-[13px]" value={pillar} onChange={(e) => setPillar(e.target.value)} aria-label="Strategic pillar">
        <option value="">All pillars</option>
        {PILLARS.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
        <option value="NONE">Not classified</option>
      </select>
    </div>
  );

  return (
    <section className={`card p-4 space-y-3 transition-opacity ${loading && data ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h2 className="font-semibold text-slate-800">Reporting completeness</h2>
            {c && <span className={`badge ${status.cls}`}>{status.label}</span>}
          </div>
          <div className="text-xs text-slate-500">Read this before the scores below: who a score rests on, out of whom, and whether it is final.</div>
        </div>
        {filtersBar}
      </div>

      {error && <div className="text-sm text-red-600">{error}</div>}
      {!data && !error && <div className="h-28 animate-pulse rounded-xl bg-slate-100" />}

      {data && c && (
        <>
          <div className="text-[12px] text-slate-600 bg-slate-50 rounded-lg px-3 py-1.5">
            <b>{data.period.label}</b> · Scope: {data.scope.label} · {data.filters.brandName} · {data.filters.departmentName} · {data.filters.pillarName}
            <span className="text-slate-400"> · headcount {n(c.headcount)} · eligible {n(c.eligibleEmployees)}</span>
          </div>

          {/* Coverage bar: every eligible employee(-month), by where it stands. */}
          <div>
            <div className="flex h-3.5 overflow-hidden rounded-full bg-slate-100" role="img" aria-label="Eligible population by status">
              {c.months.eligible > 0 && SEGMENTS.map((s) => (
                <div key={s.key} title={`${s.label}: ${c.months[s.key]}`} style={{ width: `${(c.months[s.key] / c.months.eligible) * 100}%`, background: s.color }} />
              ))}
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] text-slate-600">
              {SEGMENTS.map((s) => (
                <span key={s.key} className="inline-flex items-center gap-1.5">
                  <i className="inline-block h-2 w-2 rounded-full" style={{ background: s.color }} />
                  {s.label} <b className="tabular-nums">{n(c.months[s.key])}</b>
                </span>
              ))}
              <span className="ml-auto text-slate-500">
                {n(c.months.approved)} approved / {n(c.months.eligible)} eligible {unit} · {pctText(c.months.eligible ? (c.months.approved / c.months.eligible) * 100 : null)}
              </span>
            </div>
          </div>

          <div className="grid gap-2 sm:grid-cols-2 md:grid-cols-3 xl:grid-cols-5">
            <Tile
              title="Approved KPI average"
              value={pctText(c.approvedAverage)}
              tone={c.status === 'FINAL' ? 'text-emerald-700' : 'text-slate-900'}
              sub={<>
                {c.approvedAverage === null ? 'Nothing approved yet' : `${n(c.includedEmployees)} employee(s), approved months only`}
                {c.approvedAverage !== null && c.status !== 'FINAL' && <span className="font-medium text-amber-700"> · {status.label.toLowerCase()}, not final</span>}
                {c.averageMethod === 'PILLAR_WEIGHTED' && <span className="block text-slate-400">weighted KPI scores in this pillar</span>}
              </>}
            />
            <Tile title="Eligible employees" value={n(c.eligibleEmployees)} sub={`of ${n(c.headcount)} headcount · at least one KPI due in ${data.period.label}`} />
            <Tile title="Included in approved score" value={n(c.includedEmployees)} sub={`of ${n(c.eligibleEmployees)} eligible employees`} />
            <Tile
              title="Approval coverage"
              value={pctText(c.coverage)}
              tone={c.coverage !== null && c.coverage < 100 ? 'text-amber-700' : undefined}
              sub={`${n(c.includedEmployees)} of ${n(c.eligibleEmployees)} eligible employees in the approved score`}
            />
            <Tile
              title="Submission completion"
              value={pctText(c.submissionCompletion)}
              sub={<>{n(c.months.approved + c.months.awaiting)} of {n(c.months.eligible)} {unit} fully submitted (returned excluded) · KPI results {n(c.kpiRows.submitted)} of {n(c.kpiRows.due)}</>}
            />
            <Tile title="Pending approvals" value={n(c.months.awaiting)} tone={c.months.awaiting ? 'text-indigo-700' : undefined} sub={`of ${n(c.months.eligible)} eligible ${unit}: everything in, waiting for a reviewer`} />
            <Tile title="Returned submissions" value={n(c.months.returned)} tone={c.months.returned ? 'text-orange-700' : undefined} sub={`of ${n(c.months.eligible)} eligible ${unit}: a KPI sent back for correction (${n(c.kpiRows.returned)} KPI results)`} />
            <Tile title="Missing submissions" value={n(c.months.missing)} tone={c.months.missing ? 'text-amber-700' : undefined} sub={`of ${n(c.months.eligible)} eligible ${unit}: a due KPI not submitted${c.months.partial ? ` (${n(c.months.partial)} partly)` : ''}`} />
            <Tile
              title="Departments included"
              value={`${n(c.departments.included)} / ${n(c.departments.represented)}`}
              sub={`with an approved employee / with KPIs due · ${n(c.departments.inScope)} department(s) in scope`}
            />
            <Tile
              title="Result status"
              value={status.label}
              tone={c.status === 'FINAL' ? 'text-emerald-700' : c.status === 'INCOMPLETE' ? 'text-amber-700' : c.status === 'PROVISIONAL' ? 'text-sky-700' : 'text-slate-400'}
              sub="Final: all approved · Provisional: all submitted, approvals pending · Incomplete: missing or returned"
            />
          </div>

          {c.status === 'INCOMPLETE' && c.approvedAverage !== null && (
            <div className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded px-3 py-2">
              The approved average covers {n(c.includedEmployees)} of {n(c.eligibleEmployees)} eligible employees for {data.period.label} ({data.scope.label}).
              {' '}{n(c.months.missing)} {unit} are still missing and {n(c.months.returned)} were returned, so it is not a final result for this scope.
            </div>
          )}
          {c.status === 'PROVISIONAL' && (
            <div className="text-xs bg-sky-50 border border-sky-200 text-sky-800 rounded px-3 py-2">
              Everything is submitted; {n(c.months.awaiting)} {unit} still await approval. The approved average may still change.
            </div>
          )}
          {c.departments.largest && c.departments.represented > 1 && c.departments.largest.share >= 50 && c.includedEmployees < c.eligibleEmployees && (
            <div className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded px-3 py-2">
              <b>Limited representation:</b> {n(c.departments.largest.included)} of the {n(c.includedEmployees)} employees in the approved score
              ({fmt(c.departments.largest.share, 1)}%) are from {c.departments.largest.name}; {n(c.departments.included)} of {n(c.departments.represented)} departments with KPIs due are represented.
            </div>
          )}

          {c.pillars.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-slate-600">
              <span className="text-slate-500">Due KPI results by strategic pillar:</span>
              {c.pillars.map((p) => (
                <span key={p.pillar} className={`rounded-full px-2 py-0.5 ${p.pillar === 'NONE' ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200' : 'bg-slate-100'}`}>
                  {p.pillar === 'NONE' ? 'Not classified' : pillarLabel(p.pillar)}: {n(p.rowsDue)} due · {n(p.rowsApproved)} approved · {n(p.kpis)} KPI(s)
                </span>
              ))}
            </div>
          )}
          {noneLine && noneLine.rowsDue > 0 && (
            <div className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded px-3 py-2">
              {n(noneLine.rowsDue)} of {n(rowsDueAll)} due KPI results ({n(noneLine.kpis)} KPIs) belong to KPIs with no strategic pillar. They are shown as
              &quot;Not classified&quot; and are not assigned to a pillar here - classify them in the KPI Library.
            </div>
          )}

          {deptLines.length > 1 && (
            <div>
              <button type="button" className="text-[12.5px] text-brand-600 hover:underline" onClick={() => setShowDepts(!showDepts)}>
                {showDepts ? 'Hide' : 'Show'} departments ({deptLines.length}) - lowest coverage first
              </button>
              {showDepts && (
                <div className="table-scroll mt-2 border border-slate-100 rounded">
                  <table className="w-full min-w-[760px] text-sm">
                    <thead className="bg-slate-50">
                      <tr>
                        {['Department', 'Headcount', 'Eligible', 'In approved score', 'Coverage', 'Awaiting', 'Returned', 'Missing', 'Approved avg.'].map((h) => <th key={h} className="table-th">{h}</th>)}
                      </tr>
                    </thead>
                    <tbody>
                      {deptLines.map((d) => {
                        const key = d.id ?? '';
                        return (
                          <tr key={key} className={`border-t border-slate-100 ${openDept === key ? 'bg-brand-50/40' : ''}`}>
                            <td className="table-td">
                              {d.eligibleEmployees > 0 ? (
                                <button type="button" className="text-teal-700 hover:underline text-left" onClick={() => setOpenDept(openDept === key ? null : key)}>{d.name}</button>
                              ) : <span className="text-slate-500">{d.name}</span>}
                            </td>
                            <td className="table-td tabular-nums">{n(d.headcount)}</td>
                            <td className="table-td tabular-nums">{n(d.eligibleEmployees)}</td>
                            <td className="table-td tabular-nums">{n(d.includedEmployees)}</td>
                            <td className="table-td tabular-nums">{d.coverage === null ? '—' : `${n(d.includedEmployees)}/${n(d.eligibleEmployees)} · ${pctText(d.coverage)}`}</td>
                            <td className="table-td tabular-nums">{n(d.months.awaiting)}</td>
                            <td className="table-td tabular-nums">{n(d.months.returned)}</td>
                            <td className="table-td tabular-nums">{n(d.months.missing)}</td>
                            <td className="table-td tabular-nums">{pctText(d.average)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              {showDepts && openDept !== null && (
                <div className="mt-2">
                  <div className="text-xs font-semibold text-slate-600 mb-1">
                    {deptLines.find((d) => (d.id ?? '') === openDept)?.name} · employees with KPIs due ({drill.length})
                  </div>
                  <div className="table-scroll border border-slate-100 rounded max-h-80 overflow-y-auto">
                    <table className="w-full min-w-[720px] text-sm">
                      <thead className="bg-slate-50 sticky top-0">
                        <tr>
                          {['Employee', `${unit === 'employees' ? 'Month' : 'Months'} due`, 'Approved', 'Awaiting', 'Returned', 'Missing', 'KPI results', 'Approved avg.'].map((h) => <th key={h} className="table-th">{h}</th>)}
                        </tr>
                      </thead>
                      <tbody>
                        {drill.map((e) => (
                          <tr key={e.profileId} className="border-t border-slate-100">
                            <td className="table-td">{e.name} <span className="ml-1 font-mono text-[10px] text-slate-400">{e.employeeId}</span></td>
                            <td className="table-td tabular-nums">{e.months.eligible}</td>
                            <td className="table-td tabular-nums">{e.months.approved}</td>
                            <td className="table-td tabular-nums">{e.months.awaiting}</td>
                            <td className="table-td tabular-nums">{e.months.returned}</td>
                            <td className="table-td tabular-nums">{e.months.missing}{e.months.partial ? ` (${e.months.partial} partly)` : ''}</td>
                            <td className="table-td tabular-nums">{e.kpiRows.submitted} / {e.kpiRows.due}</td>
                            <td className="table-td tabular-nums">{pctText(e.average)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
