'use client';

import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/clientApi';

const pf = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(1)}%`);
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;

function Card({ title, sub, value, color, status, tone }: { title: string; sub: string; value: number | null; color: string; status: string; tone: 'good' | 'warn' | 'none' }) {
  const cls = tone === 'good' ? 'bg-emerald-100 text-emerald-700' : tone === 'warn' ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500';
  return (
    <article className="card p-4 space-y-2" style={{ borderTop: `3px solid ${color}` }}>
      <div className="flex items-center justify-between">
        <h2 className="font-semibold text-slate-800">{title}</h2>
        <span className={`badge ${cls}`}>{status}</span>
      </div>
      <p className="text-xs text-slate-500">{sub}</p>
      <div className="text-4xl font-bold text-slate-900">{pf(value)}</div>
      <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
        <div className="h-full" style={{ width: `${Math.max(0, Math.min(value ?? 0, 100))}%`, background: color }} />
      </div>
      <div className="flex justify-between text-[11px] text-slate-400"><span>Achievement</span><span>100% benchmark</span></div>
    </article>
  );
}

export default function ScorecardPage() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [quarter, setQuarter] = useState(Math.ceil((now.getMonth() + 1) / 3));
  const [empId, setEmpId] = useState('');
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [companyFilter, setCompanyFilter] = useState('');
  const [deptFilter, setDeptFilter] = useState('');

  useEffect(() => {
    setErr('');
    api(`/api/scorecard?year=${year}&quarter=${quarter}${empId ? `&employeeId=${encodeURIComponent(empId)}` : ''}`)
      .then(setData)
      .catch((e) => { setData(null); setErr(e.message); });
  }, [year, quarter, empId]);

  const s = data?.selected;
  const fin = s?.finance;
  const finStatus = !s?.company ? 'No brand' : !fin || fin.state === 'NONE' ? 'Not published' : fin.state === 'PROVISIONAL' ? 'Provisional' : fin.salesPct != null && fin.salesPct >= 100 ? 'Target achieved' : 'Below target';
  const tone = (v: number | null | undefined, st: string): 'good' | 'warn' | 'none' =>
    v == null ? 'none' : st === 'Provisional' ? 'warn' : v >= 100 ? 'good' : 'warn';
  const ebitdaStatus = !s?.company ? finStatus : !fin || fin.state === 'NONE' ? 'Not published' : fin.state === 'PROVISIONAL' ? 'Provisional' : fin.ebitdaPct != null && fin.ebitdaPct >= 100 ? 'Target achieved' : 'Below target';
  const kpiStatus = !s ? '' : s.kpi.status === 'NO_APPROVED_SCORE' ? 'No approved score' : s.kpi.status === 'PROVISIONAL' ? 'Provisional' : s.kpi.score >= 100 ? 'Target achieved' : 'Below target';

  const years = useMemo(() => { const y = now.getFullYear(); return [y - 2, y - 1, y, y + 1]; }, []); // eslint-disable-line

  const rows = useMemo(
    () =>
      (data?.employees ?? []).filter(
        (e: any) =>
          (!companyFilter || (companyFilter === 'none' ? !e.company : e.company?.id === companyFilter)) &&
          (!deptFilter || (e.department ?? '') === deptFilter)
      ),
    [data, companyFilter, deptFilter]
  );
  const deptOptions = useMemo(
    () => [...new Set<string>((data?.employees ?? []).map((e: any) => e.department ?? ''))].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b))),
    [data]
  );
  // The team list department by department, each with its average: KPI is the
  // mean of the approved individual scores; Sales/EBITDA follow the brand, so
  // they are shown when the whole department shares one.
  const deptGroups = useMemo(() => {
    const by = new Map<string, any[]>();
    for (const e of rows) {
      const k = e.department ?? '';
      by.set(k, [...(by.get(k) ?? []), e]);
    }
    const avg = (xs: (number | null)[]) => {
      const v = xs.filter((x): x is number => x != null);
      return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
    };
    return [...by.entries()]
      .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
      .map(([name, people]) => {
        const brands = new Set(people.map((e) => e.company?.id ?? ''));
        const one = brands.size === 1 ? people[0] : null;
        return {
          name,
          people: [...people].sort((a, b) => a.name.localeCompare(b.name)),
          brand: one ? one.company?.name ?? 'No brand' : 'Several brands',
          salesPct: one ? one.salesPct : null,
          ebitdaPct: one ? one.ebitdaPct : null,
          kpiAvg: avg(people.map((e) => e.kpiScore)),
          scored: people.filter((e) => e.kpiScore != null).length,
        };
      });
  }, [rows]);
  const companyOptions = useMemo(() => {
    const m = new Map<string, string>();
    for (const e of data?.employees ?? []) if (e.company) m.set(e.company.id, e.company.name);
    return [...m.entries()];
  }, [data]);

  function download() {
    if (!s) return;
    const head = ['Quarter', 'Employee ID', 'Employee', 'Brand', 'Department', 'Sales achievement %', 'EBITDA achievement %', 'Financial status', 'Published financial months', 'KPI achievement %', 'KPI status'];
    const row = [data.quarterKey, s.employeeId, s.name, s.company?.name ?? 'No brand', s.department ?? '', fin?.salesPct ?? '', fin?.ebitdaPct ?? '', fin?.state ?? 'NONE', fin?.publishedMonths ?? 0, s.kpi.score ?? '', s.kpi.status];
    const csv = '\uFEFF' + [head, row].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `SWiSH_Scorecard_${data.quarterKey}_${s.employeeId}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  return (
    <div className="space-y-4 max-w-6xl">
      <div className="flex flex-wrap items-end gap-3 card p-3">
        <div><label className="label">Year</label>
          <select className="input" value={year} onChange={(e) => setYear(Number(e.target.value))}>{years.map((y) => <option key={y}>{y}</option>)}</select></div>
        <div><label className="label">Quarter</label>
          <div className="flex gap-1">{[1, 2, 3, 4].map((n) => (
            <button key={n} className={n === quarter ? 'btn-primary btn-xs' : 'btn-secondary btn-xs'} onClick={() => setQuarter(n)}>Q{n}</button>
          ))}</div></div>
        {data?.canPickEmployee && (
          <div className="min-w-[220px] flex-1 sm:flex-none"><label className="label">View employee</label>
            <select className="input w-full" value={s?.employeeId ?? ''} onChange={(e) => setEmpId(e.target.value)}>
              {[...new Set<string>(data.employees.map((e: any) => e.department ?? ''))]
                .sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b)))
                .map((d) => (
                  <optgroup key={d || '_none'} label={d || 'No department'}>
                    {data.employees
                      .filter((e: any) => (e.department ?? '') === d)
                      .map((e: any) => <option key={e.employeeId} value={e.employeeId}>{e.name} · {e.company?.name ?? 'No brand'}</option>)}
                  </optgroup>
                ))}
            </select></div>
        )}
        <div className="flex-1" />
        {s && data && (
          <div className="text-xs text-slate-500 text-right">Reporting period<div className="font-semibold text-slate-700">{monthLabel(data.months[0])} – {monthLabel(data.months[2])}</div></div>
        )}
        <button className="btn-secondary" disabled={!s} onClick={download}>↓ Download scorecard</button>
        <button className="btn-secondary" onClick={() => window.print()}>Print</button>
      </div>

      {err && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{err}</div>}
      {data && !s && <div className="card p-6 text-sm text-slate-500">No employee to show.</div>}

      {s && (
        <>
          <div className="rounded-xl p-5 text-white flex flex-wrap items-center justify-between gap-3" style={{ background: 'linear-gradient(120deg,#0b2a3a,#0f766e)' }}>
            <div>
              <div className="text-[11px] uppercase tracking-wide opacity-70">Quarterly employee scorecard</div>
              <h1 className="text-xl font-bold">{s.name}</h1>
              <div className="text-sm opacity-80">{s.department ?? ''} · {s.employeeId}{s.position ? ` · ${s.position}` : ''}</div>
              <div className="text-sm mt-1 font-semibold">Financial scope: {s.company?.name ?? 'No brand (department not linked)'}</div>
            </div>
            <div className="text-right"><div className="text-[11px] uppercase opacity-70">Selected quarter</div><div className="text-2xl font-bold">Q{quarter} {year}</div></div>
          </div>

          <div className="flex items-baseline gap-2"><h2 className="font-semibold text-slate-700">Performance measures</h2><span className="text-xs text-slate-400">Achievement percentages only</span></div>
          <div className="grid gap-3 md:grid-cols-3">
            <Card title="Sales Target" sub={`${s.company?.name ?? 'No brand'} sales achievement`} value={fin?.salesPct ?? null} color="#008c70" status={finStatus} tone={tone(fin?.salesPct, finStatus)} />
            <Card title="EBITDA Target" sub={`${s.company?.name ?? 'No brand'} EBITDA achievement`} value={fin?.ebitdaPct ?? null} color="#386bd1" status={ebitdaStatus} tone={tone(fin?.ebitdaPct, ebitdaStatus)} />
            <Card title="KPI Target" sub="Individual quarterly KPI achievement" value={s.kpi.score} color="#8755bb" status={kpiStatus} tone={tone(s.kpi.score, kpiStatus)} />
          </div>

          <div className="text-xs bg-slate-50 border border-slate-200 rounded-md px-3 py-2 text-slate-600">
            <b>Confidential financial data.</b> Sales and EBITDA target and actual amounts are never shown on a scorecard. Financial achievement follows the
            brand of the employee&apos;s department for the selected quarter; the KPI score stays individual. There is no fallback to group results when a brand has no data.
          </div>
          {s.kpi.status === 'PROVISIONAL' && (
            <div className="text-xs bg-amber-50 border border-amber-200 rounded-md px-3 py-2 text-amber-800">
              <b>Provisional KPI score.</b> {s.kpi.approvedMonths} of {s.kpi.applicableMonths} applicable months are approved. Months still in review are excluded, not counted as zero.
            </div>
          )}

          {s.company && (
            <section className="card p-4">
              <div className="flex items-center justify-between mb-2">
                <div><h2 className="font-semibold text-slate-800">Monthly financial breakdown</h2><div className="text-xs text-slate-500">{s.company.name} · published achievement percentages only</div></div>
                <span className={`badge ${fin?.publishedMonths === 3 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>{fin?.publishedMonths ?? 0}/3 months published</span>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                {(fin?.monthly ?? []).map((m: any) => (
                  <div key={m.month} className="border border-slate-100 rounded-lg p-3">
                    <div className="flex justify-between"><b>{monthLabel(m.month)}</b><span className={`badge ${m.published ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>{m.published ? 'Published' : 'Not published'}</span></div>
                    <div className="flex gap-6 mt-2 text-sm"><div><div className="text-[11px] text-slate-400">Sales</div><b style={{ color: '#008c70' }}>{pf(m.published ? m.salesPct : null)}</b></div><div><div className="text-[11px] text-slate-400">EBITDA</div><b style={{ color: '#386bd1' }}>{pf(m.published ? m.ebitdaPct : null)}</b></div></div>
                  </div>
                ))}
              </div>
              <p className="text-[11px] text-slate-400 mt-2">
                {fin?.state === 'FINAL' ? 'Complete quarter. ' : fin?.state === 'PROVISIONAL' ? 'Provisional quarter-to-date result: unpublished months are left out of both sides. ' : 'No published financial result for this quarter. '}
                Quarterly achievement = sum of published monthly actuals ÷ sum of their matching targets; monthly percentages are not averaged.
              </p>
            </section>
          )}

          <div className="grid gap-3 lg:grid-cols-2">
            <section className="card p-4">
              <h2 className="font-semibold text-slate-800">Quarterly KPI breakdown</h2>
              <div className="text-xs text-slate-500 mb-2">Existing KPI calculation and approval rules</div>
              <div className="grid gap-2 sm:grid-cols-3">
                {s.kpi.monthly.map((m: any) => (
                  <div key={m.month} className="border border-slate-100 rounded-lg p-3">
                    <b className="text-sm">{monthLabel(m.month)}</b>
                    <div className="text-2xl font-bold mt-1">{pf(m.score)}</div>
                    <div className="text-[11px] text-slate-400">{m.due === 0 ? 'Not applicable' : m.state === 'APPROVED' ? 'Approved' : m.state === 'PENDING' ? 'In review' : 'Not submitted'}</div>
                  </div>
                ))}
              </div>
              <div className="flex justify-between border-t mt-3 pt-2 text-sm"><span>Quarter KPI score</span><b>{pf(s.kpi.score)}</b></div>
              <p className="text-[11px] text-slate-400">Average of the approved monthly scores. Missing months are not zero.</p>
            </section>
            <section className="card p-4 text-sm space-y-2">
              <h2 className="font-semibold text-slate-800">Calculation rules</h2>
              <div><b>Sales Target</b><div className="text-xs text-slate-500">Sum of published monthly actuals ÷ sum of their matching monthly targets × 100.</div></div>
              <div><b>EBITDA Target</b><div className="text-xs text-slate-500">The same, for EBITDA.</div></div>
              <div><b>KPI Target</b><div className="text-xs text-slate-500">Approved individual KPI performance for the quarter, with the existing weights and scoring rules.</div></div>
              <div className="text-xs text-slate-400">No combined score or extra weighting is applied.</div>
            </section>
          </div>
        </>
      )}

      {data?.canPickEmployee && (
        <section className="card">
          <div className="p-4 flex flex-wrap items-center gap-2">
            <div className="flex-1"><h2 className="font-semibold text-slate-800">Employee scorecards by department</h2><div className="text-xs text-slate-500">Select an employee to open their quarterly scorecard. Each department shows its average KPI score.</div></div>
            <select className="input" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
              <option value="">All departments</option>
              {deptOptions.map((d) => <option key={d || '_none'} value={d}>{d || 'No department'}</option>)}
            </select>
            <select className="input" value={companyFilter} onChange={(e) => setCompanyFilter(e.target.value)}>
              <option value="">All brands</option><option value="none">No brand</option>
              {companyOptions.map(([id, n]) => <option key={id} value={id}>{n}</option>)}
            </select>
          </div>
          <div className="table-scroll"><table className="w-full min-w-[700px]">
            <thead className="bg-slate-50"><tr>{['Employee', 'Brand', 'Sales', 'EBITDA', 'KPI', 'KPI status'].map((h) => <th key={h} className="table-th">{h}</th>)}</tr></thead>
            {deptGroups.map((g) => (
              <tbody key={g.name || '_none'}>
                <tr className="bg-slate-50/80 border-t-2 border-slate-200">
                  <td className="px-3 py-2">
                    <div className="text-[13px] font-semibold text-slate-800">{g.name || 'No department'}</div>
                    <div className="text-[11px] text-slate-500">{g.people.length} employee{g.people.length === 1 ? '' : 's'} · {g.scored} with a KPI score</div>
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-600">{g.brand}</td>
                  <td className="px-3 py-2 text-[13px] font-semibold">{pf(g.salesPct)}</td>
                  <td className="px-3 py-2 text-[13px] font-semibold">{pf(g.ebitdaPct)}</td>
                  <td className="px-3 py-2 text-[13px] font-semibold" title="Average of the employees' quarter KPI scores; employees without an approved score are left out">{pf(g.kpiAvg)}</td>
                  <td className="px-3 py-2 text-[11px] text-slate-400">Department average</td>
                </tr>
                {g.people.map((e: any) => (
                  <tr key={e.employeeId} className="border-t border-slate-100">
                    <td className="table-td pl-6"><button className="text-teal-700 hover:underline text-left" onClick={() => { setEmpId(e.employeeId); window.scrollTo({ top: 0, behavior: 'smooth' }); }}>{e.name}</button><div className="text-[10px] font-mono text-slate-400">{e.employeeId}</div></td>
                    <td className="table-td text-xs">{e.company?.name ?? <span className="badge bg-amber-100 text-amber-700">No brand</span>}</td>
                    <td className="table-td">{pf(e.salesPct)}</td><td className="table-td">{pf(e.ebitdaPct)}</td><td className="table-td">{pf(e.kpiScore)}</td>
                    <td className="table-td text-xs">{e.kpiStatus === 'NO_APPROVED_SCORE' ? 'No approved score' : e.kpiStatus === 'PROVISIONAL' ? 'Provisional' : 'Complete'}</td>
                  </tr>
                ))}
              </tbody>
            ))}
            {deptGroups.length === 0 && <tbody><tr><td colSpan={6} className="table-td text-center text-slate-400">No employees match.</td></tr></tbody>}
          </table></div>
        </section>
      )}
    </div>
  );
}
