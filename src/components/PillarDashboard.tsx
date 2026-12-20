'use client';

import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/clientApi';
import { PILLARS, pillarLabel } from '@/lib/companies';

const COLORS: Record<string, string> = { GROW_PROFITABILITY: '#008c70', OPERATING_SYSTEM_MATURITY: '#386bd1', CUSTOMER_EXPERIENCE: '#8755bb', NONE: '#94a3b8' };
const SUBS: Record<string, string> = {
  GROW_PROFITABILITY: 'Profitability & cost efficiency',
  OPERATING_SYSTEM_MATURITY: 'Assigned projects & delivery',
  CUSTOMER_EXPERIENCE: 'Customer-facing quality',
  NONE: 'KPIs with no pillar yet',
};
const pf = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(1)}%`);
const MN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

type Row = any;

/** Weighted mean of one employee's KPI scores. */
function weighted(rows: Row[]): number | null {
  const w = rows.reduce((s, r) => s + (r.weight || 0), 0);
  if (!w) return rows.length ? rows.reduce((s, r) => s + r.score, 0) / rows.length : null;
  return rows.reduce((s, r) => s + r.score * (r.weight || 0), 0) / w;
}
/** Mean of the employees' own weighted scores. */
function groupScore(rows: Row[]): { score: number | null; employees: number } {
  const by = new Map<string, Row[]>();
  for (const r of rows) by.set(r.employeeId, [...(by.get(r.employeeId) ?? []), r]);
  const scores = [...by.values()].map(weighted).filter((x): x is number => x != null);
  return { score: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null, employees: by.size };
}

export default function PillarDashboard() {
  const now = new Date();
  const [year, setYear] = useState(now.getFullYear());
  const [quarter, setQuarter] = useState(Math.ceil((now.getMonth() + 1) / 3));
  const [company, setCompany] = useState('');
  const [pillar, setPillar] = useState('');
  const [dept, setDept] = useState('');
  const [emp, setEmp] = useState('');
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');

  useEffect(() => {
    setErr('');
    api(`/api/dashboard/pillars?year=${year}&quarter=${quarter}`).then(setData).catch((e) => { setData(null); setErr(e.message); });
    setPillar(''); setDept(''); setEmp('');
  }, [year, quarter]);

  const rows: Row[] = useMemo(
    () => (data?.rows ?? []).filter((r: Row) => !company || (company === 'none' ? !r.companyId : r.companyId === company)),
    [data, company]
  );
  const pk = (r: Row) => r.pillar ?? 'NONE';

  const cards = useMemo(
    () => [...PILLARS.map((p) => p.code), 'NONE'].map((code) => {
      const rs = rows.filter((r) => pk(r) === code);
      return { code, ...groupScore(rs), kpis: new Set(rs.map((r) => r.kpiCode)).size };
    }).filter((c) => c.code !== 'NONE' || c.employees > 0),
    [rows]
  );

  const inPillar = rows.filter((r) => !pillar || pk(r) === pillar);
  const finRows: any[] = (data?.finance ?? []).filter((f: any) => !company || f.companyId === company);

  // Drill: pillar -> departments -> employees -> KPIs.
  let table: { title: string; head: string[]; body: any[][] } | null = null;
  if (pillar) {
    if (!dept) {
      const by = new Map<string, Row[]>();
      for (const r of inPillar) by.set(r.department ?? '—', [...(by.get(r.department ?? '—') ?? []), r]);
      table = {
        title: `${pillarLabel(pillar === 'NONE' ? null : pillar)} · departments`,
        head: ['Department', 'Employees', 'Achievement'],
        body: [...by.entries()].map(([d, rs]) => { const g = groupScore(rs); return [<button key={d} className="text-teal-700 hover:underline" onClick={() => setDept(d)}>{d}</button>, g.employees, pf(g.score)]; }),
      };
    } else if (!emp) {
      const by = new Map<string, Row[]>();
      for (const r of inPillar.filter((x) => (x.department ?? '—') === dept)) by.set(r.employeeId, [...(by.get(r.employeeId) ?? []), r]);
      table = {
        title: `${dept} · employees`,
        head: ['Employee', 'Brand', 'KPIs', 'Achievement'],
        body: [...by.entries()].map(([id, rs]) => [<button key={id} className="text-teal-700 hover:underline" onClick={() => setEmp(id)}>{rs[0].name}<span className="ml-1 text-[10px] font-mono text-slate-400">{id}</span></button>, rs[0].company ?? 'No brand', new Set(rs.map((x) => x.kpiCode)).size, pf(weighted(rs))]),
      };
    } else {
      const by = new Map<string, Row[]>();
      for (const r of inPillar.filter((x) => x.employeeId === emp)) by.set(r.kpiCode, [...(by.get(r.kpiCode) ?? []), r]);
      table = {
        title: `${inPillar.find((r) => r.employeeId === emp)?.name ?? emp} · KPIs`,
        head: ['KPI', 'Project', 'Weight', ...(data?.months ?? []).map((m: string) => MN[Number(m.slice(5)) - 1]), 'Average'],
        body: [...by.entries()].map(([code, rs]) => [
          <span key={code}><span className="font-mono text-xs text-slate-400">{code}</span> {rs[0].kpiName}</span>,
          rs[0].projectReference ?? '—',
          rs[0].weight,
          ...(data?.months ?? []).map((m: string) => { const x = rs.find((r) => r.month === m); return x ? pf(x.score) : '—'; }),
          pf(rs.reduce((s, r) => s + r.score, 0) / rs.length),
        ]),
      };
    }
  }

  const crumbs = [
    company ? (data?.companies.find((c: any) => c.id === company)?.name ?? 'No brand') : 'All brands',
    pillar ? pillarLabel(pillar === 'NONE' ? null : pillar) : null,
    dept || null,
    emp ? inPillar.find((r) => r.employeeId === emp)?.name ?? emp : null,
  ].filter(Boolean) as string[];

  return (
    <section className="card p-4 space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="mr-auto"><h2 className="font-semibold text-slate-800">Strategic pillars</h2><div className="text-xs text-slate-500">Approved results only · click a pillar to drill down · coverage: see Reporting completeness above</div></div>
        <select className="input" value={year} onChange={(e) => setYear(Number(e.target.value))}>{[year - 2, year - 1, year, year + 1].filter((v, i, a) => a.indexOf(v) === i).map((y) => <option key={y}>{y}</option>)}</select>
        <div className="flex gap-1">{[1, 2, 3, 4].map((n) => <button key={n} className={n === quarter ? 'btn-primary btn-xs' : 'btn-secondary btn-xs'} onClick={() => setQuarter(n)}>Q{n}</button>)}</div>
        <select className="input" value={company} onChange={(e) => { setCompany(e.target.value); setDept(''); setEmp(''); }}>
          <option value="">All brands</option><option value="none">No brand</option>
          {(data?.companies ?? []).map((c: any) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select className="input" value={pillar} onChange={(e) => { setPillar(e.target.value); setDept(''); setEmp(''); }}>
          <option value="">All pillars</option>{PILLARS.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}<option value="NONE">Not classified</option>
        </select>
      </div>
      {err && <div className="text-sm text-red-600">{err}</div>}

      {data && (
        <>
          <div className="grid gap-3 md:grid-cols-3">
            {cards.map((c) => (
              <button key={c.code} onClick={() => { setPillar(pillar === c.code ? '' : c.code); setDept(''); setEmp(''); }}
                className={`text-left card p-4 space-y-1 transition ${pillar === c.code ? 'ring-2 ring-offset-1' : 'hover:shadow-md'}`}
                style={{ borderTop: `3px solid ${COLORS[c.code]}`, ['--tw-ring-color' as any]: COLORS[c.code] }}>
                <div className="font-semibold text-slate-800">{c.code === 'NONE' ? 'Not classified' : pillarLabel(c.code)}</div>
                <div className="text-xs text-slate-500">{SUBS[c.code]}</div>
                <div className="text-3xl font-bold text-slate-900">{pf(c.score)}</div>
                <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden"><div className="h-full" style={{ width: `${Math.max(0, Math.min(c.score ?? 0, 100))}%`, background: COLORS[c.code] }} /></div>
                <div className="text-[11px] text-slate-400">{c.employees} employee(s) · {c.kpis} KPI(s)</div>
                {c.code === 'GROW_PROFITABILITY' && finRows.length > 0 && (
                  <div className="text-[11px] text-slate-500 border-t pt-1 mt-1">
                    {finRows.slice(0, company ? 1 : 3).map((f: any) => (
                      <div key={f.companyId}>{f.name}: Sales {pf(f.salesPct)} · EBITDA {pf(f.ebitdaPct)}{f.state === 'PROVISIONAL' ? ' (provisional)' : ''}</div>
                    ))}
                  </div>
                )}
              </button>
            ))}
            {cards.every((c) => c.score == null) && <div className="text-sm text-slate-500 md:col-span-3">No approved results for this quarter and selection yet.</div>}
          </div>

          {data.unclassifiedKpiRows > 0 && <div className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded px-3 py-2">{data.unclassifiedKpiRows} approved KPI result(s) belong to KPIs with no pillar yet - classify them in the KPI Library.</div>}
          {data.unassignedCompanyEmployees > 0 && <div className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded px-3 py-2">{data.unassignedCompanyEmployees} employee(s) have no brand for this quarter: their department is not linked to a brand yet.</div>}

          {table && (
            <div>
              <div className="flex flex-wrap items-center gap-1 text-xs text-slate-500 mb-1">
                {crumbs.map((c, i) => <span key={i}>{i > 0 && ' › '}{c}</span>)}
                <button className="ml-2 btn-secondary btn-xs" onClick={() => { if (emp) setEmp(''); else if (dept) setDept(''); else setPillar(''); }}>← Back</button>
              </div>
              <div className="font-medium text-sm text-slate-700 mb-1">{table.title}</div>
              <div className="table-scroll"><table className="w-full min-w-[500px]">
                <thead className="bg-slate-50"><tr>{table.head.map((h) => <th key={h} className="table-th">{h}</th>)}</tr></thead>
                <tbody>{table.body.map((r, i) => <tr key={i} className="border-t border-slate-100">{r.map((c, j) => <td key={j} className="table-td text-sm">{c}</td>)}</tr>)}
                  {table.body.length === 0 && <tr><td className="table-td text-slate-400" colSpan={table.head.length}>No approved results here.</td></tr>}</tbody>
              </table></div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
