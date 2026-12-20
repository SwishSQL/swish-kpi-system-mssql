'use client';

import { useEffect, useRef, useState } from 'react';
import { api, fmt } from '@/lib/clientApi';

/**
 * The two read-only individual-KPI reports on the Submissions page:
 *  - Failed KPIs: each approved result against its own threshold and
 *    direction (Failed by default; Passed / All / Not assessed selectable).
 *  - 100%+ Achievers: approved achievement scores of exactly 100% or above.
 * Data: GET /api/reports/kpi-results (src/lib/kpiResultsReport.ts). Nothing on
 * this screen saves, sends or approves anything.
 */

export type ReportKind = 'failed' | 'achievers';

export interface ReportFilters {
  from: string;
  to: string;
  departmentId: string;
  employeeId: string;
  kpi: string;
  status: string;
  achiever: string;
}

const OUTCOME_BADGE: Record<string, string> = {
  PASSED: 'bg-emerald-100 text-emerald-700',
  FAILED: 'bg-red-100 text-red-700',
  AWAITING_APPROVAL: 'bg-indigo-100 text-indigo-700',
  NOT_SUBMITTED: 'bg-slate-100 text-slate-600',
  RETURNED: 'bg-amber-100 text-amber-700',
  UNVERIFIED: 'bg-amber-100 text-amber-700',
};

const STATUS_OPTIONS: [string, string][] = [
  ['FAILED', 'Failed'],
  ['PASSED', 'Passed'],
  ['ALL', 'All statuses'],
  ['UNASSESSED', 'Not assessed (pending, returned, not submitted)'],
];
const ACHIEVER_OPTIONS: [string, string][] = [
  ['ALL100', '100% or above'],
  ['EXACT100', 'Exactly 100%'],
  ['ABOVE100', 'Above 100%'],
];

const MONTH_RE = /^\d{4}-\d{2}$/;

function quarterOf(month: string): { from: string; to: string } {
  const [y, m] = month.split('-').map(Number);
  const first = Math.floor((m - 1) / 3) * 3 + 1;
  const mm = (n: number) => String(n).padStart(2, '0');
  return { from: `${y}-${mm(first)}`, to: `${y}-${mm(first + 2)}` };
}

/** Query string for both the API call and the shareable page link. */
export function reportParams(kind: ReportKind, f: ReportFilters, extra: Record<string, string> = {}): URLSearchParams {
  const p = new URLSearchParams({ view: kind, from: f.from, to: f.to });
  if (f.departmentId) p.set('departmentId', f.departmentId);
  if (f.employeeId) p.set('employeeId', f.employeeId);
  if (f.kpi) p.set('kpi', f.kpi);
  if (kind === 'failed' && f.status && f.status !== 'FAILED') p.set('status', f.status);
  if (kind === 'achievers' && f.achiever && f.achiever !== 'ALL100') p.set('achiever', f.achiever);
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p;
}

/**
 * Report filters from a page link: from/to, or month / quarter (YYYY-Qn) /
 * year shortcuts, falling back to `fallbackMonth`. Mirrors resolvePeriod() in
 * src/lib/kpiResultsReport.ts (server-only, so not imported here).
 */
export function filtersFromSearch(p: URLSearchParams, fallbackMonth: string, fallbackDept = ''): ReportFilters {
  let from = p.get('from') || p.get('to') || '';
  let to = p.get('to') || p.get('from') || '';
  if (!from) {
    const m = p.get('month');
    const q = /^(\d{4})-?Q([1-4])$/i.exec(p.get('quarter') ?? '');
    const y = p.get('year');
    if (m && MONTH_RE.test(m)) from = to = m;
    else if (q) ({ from, to } = quarterOf(`${q[1]}-${String((Number(q[2]) - 1) * 3 + 1).padStart(2, '0')}`));
    else if (y && /^\d{4}$/.test(y)) {
      from = `${y}-01`;
      to = `${y}-12`;
    } else from = to = fallbackMonth;
  }
  const status = (p.get('status') || 'FAILED').toUpperCase();
  const achiever = (p.get('achiever') || 'ALL100').toUpperCase();
  return {
    from,
    to,
    departmentId: p.get('departmentId') || p.get('department') || fallbackDept,
    employeeId: p.get('employeeId') || '',
    kpi: p.get('kpi') || '',
    status: STATUS_OPTIONS.some(([v]) => v === status) ? status : 'FAILED',
    achiever: ACHIEVER_OPTIONS.some(([v]) => v === achiever) ? achiever : 'ALL100',
  };
}

function value(n: number | null | undefined, matrixType?: string) {
  if (n === null || n === undefined) return '—';
  return `${fmt(n)}${matrixType === 'PERCENTAGE' ? '%' : ''}`;
}

export default function KpiResultsReport({
  kind,
  initial,
  topbarMonth,
  onOpenRecord,
}: {
  kind: ReportKind;
  initial: ReportFilters;
  /** The month picked in the top bar; followed until the range is set here or by a link. */
  topbarMonth: string;
  onOpenRecord: (row: any) => void;
}) {
  const [f, setF] = useState<ReportFilters>(initial);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(100);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const seq = useRef(0);

  // Follow the top-bar month until the reader (or a deep link) picks a range here.
  const followTopbar = useRef(initial.from === topbarMonth && initial.to === topbarMonth);
  useEffect(() => {
    if (!followTopbar.current || !MONTH_RE.test(topbarMonth)) return;
    setF((p) => (p.from === topbarMonth && p.to === topbarMonth ? p : { ...p, from: topbarMonth, to: topbarMonth }));
  }, [topbarMonth]);

  const set = (patch: Partial<ReportFilters>) => {
    if ('from' in patch || 'to' in patch) followTopbar.current = false;
    setF((p) => ({ ...p, ...patch }));
    setPage(1);
  };

  useEffect(() => {
    setPage(1);
  }, [kind]);

  useEffect(() => {
    const n = ++seq.current;
    if (!MONTH_RE.test(f.from) || !MONTH_RE.test(f.to)) {
      setError('Choose the months as YYYY-MM.');
      setLoading(false);
      return;
    }
    setLoading(true);
    const qs = reportParams(kind, f, { page: String(page), pageSize: String(pageSize) });
    if (kind === 'failed' && !qs.has('status')) qs.set('status', 'FAILED');
    // Keep the address bar a shareable link to exactly this view.
    try {
      window.history.replaceState(window.history.state, '', `${window.location.pathname}?${reportParams(kind, f)}`);
    } catch {
      /* ignore */
    }
    api(`/api/reports/kpi-results?${qs}`)
      .then((res) => {
        if (n !== seq.current) return;
        setData(res);
        setError('');
      })
      .catch((e) => {
        if (n === seq.current) setError(e.message);
      })
      .finally(() => {
        if (n === seq.current) setLoading(false);
      });
  }, [kind, f, page, pageSize]);

  const s = data?.summary;
  const rows: any[] = data?.rows ?? [];
  const facets = data?.facets ?? { departments: [], employees: [], kpis: [] };
  const employeeKnown = !f.employeeId || facets.employees.some((e: any) => e.employeeId === f.employeeId);
  const kpiKnown = !f.kpi || facets.kpis.some((k: any) => k.id === f.kpi);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0">
          <h2 className="text-[15px] sm:text-lg font-bold text-slate-800">
            {kind === 'failed' ? 'Failed KPIs' : '100%+ KPI Achievers'}
          </h2>
          <p className="text-[12px] text-slate-500">
            {kind === 'failed'
              ? 'Individual KPI threshold outcomes by employee, KPI and month.'
              : 'Approved individual KPI achievement scores of exactly 100% and above.'}
          </p>
        </div>
        <span className="badge bg-teal-100 text-teal-700">Read-only</span>
      </div>

      {/* Filters */}
      <div className="card p-3">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[11px] text-slate-500">
            <span className="label !mb-0.5">From</span>
            <input
              type="month"
              className="input !py-1 text-xs w-[9.5rem]"
              value={f.from}
              onChange={(e) => e.target.value && set({ from: e.target.value })}
            />
          </label>
          <label className="text-[11px] text-slate-500">
            <span className="label !mb-0.5">To</span>
            <input
              type="month"
              className="input !py-1 text-xs w-[9.5rem]"
              value={f.to}
              onChange={(e) => e.target.value && set({ to: e.target.value })}
            />
          </label>
          <div className="flex gap-1 pb-0.5">
            <button type="button" className="btn-secondary btn-xs" onClick={() => set({ from: f.to, to: f.to })} title="Only the last month of the range">
              Month
            </button>
            <button type="button" className="btn-secondary btn-xs" onClick={() => set(quarterOf(f.to))} title="The quarter holding the last month">
              Quarter
            </button>
            <button
              type="button"
              className="btn-secondary btn-xs"
              onClick={() => set({ from: `${f.to.slice(0, 4)}-01`, to: `${f.to.slice(0, 4)}-12` })}
              title="January to December of that year"
            >
              Year
            </button>
          </div>
          <label className="text-[11px] text-slate-500 min-w-0">
            <span className="label !mb-0.5">Department</span>
            <select
              className="input !py-1 text-xs max-w-[13rem]"
              value={f.departmentId}
              onChange={(e) => set({ departmentId: e.target.value, employeeId: '' })}
            >
              <option value="">All departments</option>
              {facets.departments.map((d: any) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
              {f.departmentId && !facets.departments.some((d: any) => d.id === f.departmentId) && (
                <option value={f.departmentId}>Selected department</option>
              )}
            </select>
          </label>
          <label className="text-[11px] text-slate-500 min-w-0">
            <span className="label !mb-0.5">Employee</span>
            <select
              className="input !py-1 text-xs max-w-[15rem]"
              value={f.employeeId}
              onChange={(e) => set({ employeeId: e.target.value })}
            >
              <option value="">All employees</option>
              {facets.employees.map((e: any) => (
                <option key={e.profileId} value={e.employeeId}>{e.fullName} · {e.employeeId}</option>
              ))}
              {!employeeKnown && (
                <option value={f.employeeId}>
                  {data?.filters?.employee ? `${data.filters.employee.fullName} · ${data.filters.employee.employeeId}` : f.employeeId}
                </option>
              )}
            </select>
          </label>
          <label className="text-[11px] text-slate-500 min-w-0">
            <span className="label !mb-0.5">KPI</span>
            <select className="input !py-1 text-xs max-w-[15rem]" value={f.kpi} onChange={(e) => set({ kpi: e.target.value })}>
              <option value="">All KPIs</option>
              {facets.kpis.map((k: any) => (
                <option key={k.id} value={k.id}>{k.code} · {k.name}</option>
              ))}
              {!kpiKnown && <option value={f.kpi}>{f.kpi}</option>}
            </select>
          </label>
          {kind === 'failed' ? (
            <label className="text-[11px] text-slate-500">
              <span className="label !mb-0.5">Status</span>
              <select className="input !py-1 text-xs" value={f.status} onChange={(e) => set({ status: e.target.value })}>
                {STATUS_OPTIONS.map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </label>
          ) : (
            <label className="text-[11px] text-slate-500">
              <span className="label !mb-0.5">Achievement</span>
              <select className="input !py-1 text-xs" value={f.achiever} onChange={(e) => set({ achiever: e.target.value })}>
                {ACHIEVER_OPTIONS.map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="mt-1.5 text-[11px] text-slate-400">
          One row per employee, KPI and reporting month - months are never merged into a quarterly verdict. Up to 12 months at a time.
        </div>
      </div>

      {error && <div className="rounded-md bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2">{error}</div>}

      {/* Counts over the selected population (period, department, employee, KPI) */}
      {s && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
          {kind === 'failed' ? (
            <>
              <Metric label="Failed KPIs" value={s.results.failed} hint="Approved results below their threshold" cls="text-red-700" />
              <Metric label="Employees with failures" value={s.results.failedEmployees} hint="Distinct employees" cls="text-red-700" />
              <Metric label="Passed KPIs" value={s.results.passed} hint="Approved results at or past their threshold" cls="text-emerald-700" />
              <Metric
                label="Not assessed"
                value={s.results.unassessed}
                hint={`${s.results.awaitingApproval} awaiting approval · ${s.results.returned} returned · ${s.results.notSubmitted} not submitted${s.results.unverified ? ` · ${s.results.unverified} unverified` : ''}`}
                cls="text-amber-700"
              />
            </>
          ) : (
            <>
              <Metric label="KPI results at 100%+" value={s.achievers.results} hint="Approved results" cls="text-emerald-700" />
              <Metric label="Employees at 100%+" value={s.achievers.employees} hint="Distinct employees" cls="text-emerald-700" />
              <Metric label="Exactly 100%" value={s.achievers.exact100} hint="Approved scores of 100%" cls="text-slate-800" />
              <Metric label="Above 100%" value={s.achievers.above100} hint="Approved before the 100% cap" cls="text-indigo-700" />
            </>
          )}
        </div>
      )}

      <div className="card overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-slate-100 text-[12px] text-slate-500">
          <span className="font-semibold text-slate-700">
            {kind === 'failed' ? 'Employee KPI results' : 'Employee achievement results'}
          </span>
          {data && (
            <span>
              {data.pagination.totalRows} row{data.pagination.totalRows === 1 ? '' : 's'} · {data.from === data.to ? data.from : `${data.from} to ${data.to}`}
            </span>
          )}
          <div className="flex-1" />
          {loading && <span className="text-slate-400">Loading…</span>}
        </div>

        {!loading && rows.length === 0 && !error && (
          <div className="p-8 text-center text-sm text-slate-400">
            {kind === 'failed' ? 'No KPI results match these filters.' : 'No approved KPI results of 100% or above match these filters.'}
          </div>
        )}

        {rows.length > 0 && (
          <div className="table-scroll">
            <table className="w-full min-w-[960px]">
              <thead className="bg-slate-50 border-b border-slate-200">
                <tr>
                  <th className="table-th">Employee</th>
                  <th className="table-th">Department</th>
                  <th className="table-th">KPI</th>
                  <th className="table-th">Month</th>
                  {kind === 'failed' && <th className="table-th">Direction</th>}
                  <th className="table-th text-right">Target</th>
                  {kind === 'failed' && <th className="table-th text-right">Threshold</th>}
                  <th className="table-th text-right">Actual</th>
                  <th className="table-th text-right">{kind === 'failed' ? 'Achievement' : 'Approved achievement'}</th>
                  {kind === 'failed' && <th className="table-th">Workflow</th>}
                  <th className="table-th">{kind === 'failed' ? 'Outcome' : 'Category'}</th>
                  <th className="table-th">Evidence</th>
                  <th className="table-th" />
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r: any) => (
                  <tr key={r.key} className="align-top hover:bg-slate-50/60">
                    <td className="table-td">
                      <div className="font-medium text-slate-800">{r.employee.fullName}</div>
                      <div className="text-[11px] text-slate-400">{r.employee.employeeId}</div>
                    </td>
                    <td className="table-td text-[12px]">{r.department.name}</td>
                    <td className="table-td">
                      <div className="font-medium text-slate-800">{r.kpi.name}</div>
                      <div className="text-[11px] text-slate-400">
                        {r.kpi.code} · {r.kpi.unitLabel}
                        {r.projectReference ? ` · ${r.projectReference}` : ''}
                      </div>
                    </td>
                    <td className="table-td whitespace-nowrap text-[12px]">{r.month}</td>
                    {kind === 'failed' && (
                      <td className="table-td whitespace-nowrap text-[12px]">
                        {r.kpi.direction === 'U' ? '↑ ' : r.kpi.direction === 'D' ? '↓ ' : ''}
                        {r.kpi.directionLabel}
                      </td>
                    )}
                    <td className="table-td text-right tabular-nums">
                      {value(r.target, r.kpi.matrixType)}
                      {kind === 'achievers' && r.valuesSource === 'CURRENT_ASSIGNMENT' && (
                        <div className="text-[10px] text-slate-400 whitespace-nowrap">current assignment value</div>
                      )}
                    </td>
                    {kind === 'failed' && (
                      <td className="table-td text-right tabular-nums">
                        {value(r.threshold, r.kpi.matrixType)}
                        {r.valuesSource === 'CURRENT_ASSIGNMENT' && (
                          <div className="text-[10px] text-slate-400 whitespace-nowrap">current assignment value</div>
                        )}
                      </td>
                    )}
                    <td className="table-td text-right tabular-nums">{value(r.actual, r.kpi.matrixType)}</td>
                    <td className="table-td text-right tabular-nums font-semibold">
                      {r.achievement === null ? <span className="text-slate-300 font-normal">—</span> : `${fmt(r.achievement)}%`}
                    </td>
                    {kind === 'failed' && <td className="table-td text-[12px] text-slate-600">{r.workflowLabel}</td>}
                    <td className="table-td">
                      {kind === 'failed' ? (
                        <span className={`badge ${OUTCOME_BADGE[r.outcome] ?? 'bg-slate-100 text-slate-600'}`}>{r.outcomeLabel}</span>
                      ) : (
                        <span className="badge bg-emerald-100 text-emerald-700">
                          {r.achieverCategory === 'EXACT100' ? 'Exactly 100%' : 'Above 100%'}
                        </span>
                      )}
                      {r.note && (
                        <div className="mt-0.5 max-w-[14rem] text-[10.5px] leading-tight text-amber-700" title={r.note}>
                          ⚠ {r.note}
                        </div>
                      )}
                    </td>
                    <td className="table-td whitespace-nowrap text-[12px]">
                      {r.evidenceAttachmentId ? (
                        <a
                          className="text-brand-600 hover:underline"
                          href={`/api/attachments/${r.evidenceAttachmentId}?mode=view`}
                          target="_blank"
                          rel="noreferrer"
                          title={r.evidenceFileName ?? 'Evidence'}
                        >
                          📎 {r.evidenceCount} file{r.evidenceCount === 1 ? '' : 's'}
                        </a>
                      ) : (
                        <span className="text-slate-300">None</span>
                      )}
                    </td>
                    <td className="table-td">
                      <button
                        type="button"
                        className="text-[12px] text-brand-600 hover:underline whitespace-nowrap"
                        onClick={() => onOpenRecord(r)}
                        title="Open this employee's month on the Submissions screen"
                      >
                        Open ›
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {data && data.pagination.totalRows > 0 && (
          <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-t border-slate-100 text-xs text-slate-500">
            <label className="flex items-center gap-1.5">
              <span>Per page</span>
              <select
                className="input !py-1 !px-2 text-xs w-auto"
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
              >
                {[50, 100, 250, 500].map((n) => (
                  <option key={n} value={n}>{n}</option>
                ))}
              </select>
            </label>
            <div className="flex-1" />
            <span>
              Page {data.pagination.page} of {data.pagination.totalPages}
            </span>
            <button
              className="btn-secondary !py-1 !px-2.5 text-xs"
              disabled={data.pagination.page <= 1}
              onClick={() => setPage(data.pagination.page - 1)}
            >
              ‹ Prev
            </button>
            <button
              className="btn-secondary !py-1 !px-2.5 text-xs"
              disabled={data.pagination.page >= data.pagination.totalPages}
              onClick={() => setPage(data.pagination.page + 1)}
            >
              Next ›
            </button>
          </div>
        )}
      </div>

      <div className="rounded-md bg-slate-50 border border-slate-200 text-[12px] text-slate-600 px-3 py-2 space-y-1">
        {kind === 'failed' ? (
          <>
            <div>
              Each KPI is judged against its <b>own</b> threshold and direction, as recorded when the result was scored:
              higher is better passes at actual ≥ threshold, lower is better at actual ≤ threshold - equality passes. Meeting
              the threshold does not necessarily mean meeting the target.
            </div>
            <div>
              Only approved results can pass or fail. Results awaiting approval, returned, not submitted (including evidence
              uploaded without a submitted result) are not assessed - never counted as a failure or a zero. A failed KPI
              does not change its score, other KPIs, or the overall score.
            </div>
            <div>
              &ldquo;Current assignment value&rdquo; marks a target/threshold read from today&apos;s assignment because the
              result was recorded before values were stored with each result.
            </div>
          </>
        ) : (
          <>
            <div>
              Uses the approved achievement score of each KPI result - not the raw actual or the threshold outcome. Since the
              100% cap, new scores stop at exactly 100%; scores above 100% are older approved results kept as recorded.
            </div>
            <div>Pending, returned and missing results are not counted, whatever their provisional value.</div>
          </>
        )}
      </div>
    </div>
  );
}

function Metric({ label, value, hint, cls }: { label: string; value: number; hint: string; cls: string }) {
  return (
    <div className="card p-3">
      <div className="text-[11px] font-medium uppercase tracking-wide text-slate-400">{label}</div>
      <div className={`text-2xl font-bold tabular-nums ${cls}`}>{value}</div>
      <div className="text-[11px] text-slate-400 leading-tight">{hint}</div>
    </div>
  );
}
