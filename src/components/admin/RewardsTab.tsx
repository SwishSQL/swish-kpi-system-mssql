'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/clientApi';
import { computeScorecard, validateSettings, type ComponentInput, type ScorecardSettings } from '@/lib/scorecardPolicy';

/**
 * Rewards & Tiers - CONFIDENTIAL, Admin / HR only. The server refuses every
 * other role (src/lib/performanceProfiles.ts requireAdminOrHr); this tab is
 * only shown to Admin / HR as a convenience. Figures are indicative and
 * read-only: derived from the same results as the Scorecard, never stored.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLabel = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const pct = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(2)}%`);
const thisQuarter = () => {
  const d = new Date();
  return `${d.getFullYear()}-Q${Math.ceil((d.getMonth() + 1) / 3)}`;
};
function quarters(from: number, to: number) {
  const y = new Date().getFullYear();
  const out: string[] = [];
  for (let yr = y + to; yr >= y - from; yr--) for (let q = 4; q >= 1; q--) out.push(`${yr}-Q${q}`);
  return out;
}

const OUTCOME_CLS: Record<string, string> = {
  REWARD: 'bg-emerald-100 text-emerald-700',
  NO_REWARD: 'bg-slate-200 text-slate-700',
  CEO_REVIEW: 'bg-violet-100 text-violet-700',
  NOT_DETERMINED: 'bg-slate-100 text-slate-500',
};
const COMP_OUT: Record<string, string> = {
  PASSED: 'bg-emerald-100 text-emerald-700',
  FAILED: 'bg-red-100 text-red-700',
  UNAVAILABLE: 'bg-slate-100 text-slate-500',
  NA: 'bg-slate-100 text-slate-500',
};
const PROFILE_CLS: Record<string, string> = { FINANCIAL_KPI: 'bg-indigo-100 text-indigo-700', KPI_ONLY: 'bg-teal-100 text-teal-700' };

function tierLabel(r: any) {
  if (r.outcome === 'REWARD') return r.tier;
  if (r.outcome === 'NO_REWARD') return 'No tier';
  if (r.outcome === 'CEO_REVIEW') return 'CEO Review';
  return 'Not determined';
}
function rewardLabel(r: any) {
  if (r.outcome === 'REWARD' || r.outcome === 'NO_REWARD') return `${r.rewardPct}%`;
  if (r.outcome === 'CEO_REVIEW') return 'CEO decision pending';
  return 'Unavailable';
}
type Schedule = { score: number; tier: string; reward: number }[];
/** Preview only: the same rule as the server (src/lib/rewardPolicy.ts), using the schedule /api/rewards returned. */
function previewReward(total: number | null, state: string, schedule: Schedule, bounds: { min: number; max: number }) {
  if (total == null || state !== 'FINAL') return { outcome: 'NOT_DETERMINED', tier: null, rewardPct: null };
  const t = Math.round(total * 1e9) / 1e9;
  if (t < bounds.min) return { outcome: 'NO_REWARD', tier: null, rewardPct: 0 };
  if (t > bounds.max) return { outcome: 'CEO_REVIEW', tier: null, rewardPct: null };
  const row = schedule.find((x) => x.score === Math.floor(t));
  return row ? { outcome: 'REWARD', tier: row.tier, rewardPct: row.reward } : { outcome: 'NOT_DETERMINED', tier: null, rewardPct: null };
}

function compCell(v: number | null, state: string) {
  if (state === 'NA') return <span className="text-slate-400">N/A</span>;
  if (v == null) return <span className="text-slate-300">—</span>;
  return <span className={state === 'PROVISIONAL' ? 'text-amber-700' : ''}>{pct(v)}</span>;
}

export default function RewardsTab() {
  const [quarter, setQuarter] = useState(thisQuarter());
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [dept, setDept] = useState('');
  const [result, setResult] = useState('');
  const [detail, setDetail] = useState<any>(null);

  const load = useCallback(() => {
    setErr('');
    setLoading(true);
    api(`/api/rewards?quarter=${quarter}`)
      .then(setData)
      .catch((e) => { setData(null); setErr(e.message); })
      .finally(() => setLoading(false));
  }, [quarter]);
  useEffect(load, [load]);

  const departments = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of data?.rows ?? []) m.set(r.departmentId, r.department);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [data]);

  const rows: any[] = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.rows ?? []).filter((r: any) => {
      if (dept && r.departmentId !== dept) return false;
      if (q && !(r.name.toLowerCase().includes(q) || r.employeeId.toLowerCase().includes(q) || r.department.toLowerCase().includes(q))) return false;
      if (result) {
        if (result.startsWith('Tier ')) return r.reward.tier === result;
        if (r.reward.outcome !== result) return false;
      }
      return true;
    });
  }, [data, search, dept, result]);

  const groups = useMemo(() => {
    const m = new Map<string, { name: string; rows: any[] }>();
    for (const r of rows) {
      const g: { name: string; rows: any[] } = m.get(r.departmentId) ?? { name: r.department, rows: [] };
      g.rows.push(r);
      m.set(r.departmentId, g);
    }
    return [...m.values()];
  }, [rows]);

  const counts = {
    employees: rows.length,
    reward: rows.filter((r: any) => r.reward.outcome === 'REWARD').length,
    noReward: rows.filter((r: any) => r.reward.outcome === 'NO_REWARD').length,
    ceo: rows.filter((r: any) => r.reward.outcome === 'CEO_REVIEW').length,
    nd: rows.filter((r: any) => r.reward.outcome === 'NOT_DETERMINED').length,
  };

  return (
    <div className="space-y-5">
      <div className="text-xs bg-violet-50 border border-violet-200 rounded-md px-3 py-2 text-violet-900">
        <b>Confidential — Admin and HR only.</b> Tiers and reward percentages are indicative, read-only figures calculated from approved KPI months and published financial months.
        They are not an approved entitlement, a payment or a payroll amount, and they never appear on the employee Scorecard or its exports.
      </div>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="flex-1 min-w-[220px]">
            <h2 className="font-semibold text-slate-800">Employee Score, Tier &amp; Reward Register</h2>
            <p className="text-[12px] text-slate-500">One row per employee, grouped by department. Departments show counts only — never a department tier or reward.</p>
          </div>
          <label className="text-[12px] text-slate-500 flex flex-col">
            Quarter
            <select className="input" value={quarter} onChange={(e) => setQuarter(e.target.value)}>
              {quarters(2, 1).map((q) => <option key={q} value={q}>{q.replace('-', ' ')}</option>)}
            </select>
          </label>
          <div className="flex flex-col items-end">
            <a className={`btn-primary ${!data ? 'pointer-events-none opacity-50' : ''}`} href={`/api/rewards/export?quarter=${quarter}`}>↓ Export all to Excel</a>
            <span className="text-[10.5px] text-slate-400 mt-0.5">Every employee in your scope for {quarter}, whatever the filters</span>
          </div>
        </div>

        <div className="flex flex-wrap gap-2">
          <input className="input w-64" placeholder="Search name, Employee ID or department…" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search the register" />
          <select className="input" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department filter">
            <option value="">All departments</option>
            {departments.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select className="input" value={result} onChange={(e) => setResult(e.target.value)} aria-label="Result filter">
            <option value="">Any result</option>
            <option value="REWARD">Scheduled reward (any tier)</option>
            <option value="Tier 1">Tier 1</option>
            <option value="Tier 2">Tier 2</option>
            <option value="Tier 3">Tier 3</option>
            <option value="Tier 4">Tier 4</option>
            <option value="NO_REWARD">No reward (below 97%)</option>
            <option value="CEO_REVIEW">CEO Review (above 112%)</option>
            <option value="NOT_DETERMINED">Not determined / unavailable</option>
          </select>
          {(search || dept || result) && <button className="btn-secondary" onClick={() => { setSearch(''); setDept(''); setResult(''); }}>Clear</button>}
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
          {[
            ['Employees shown', counts.employees, 'text-slate-800'],
            ['Scheduled reward', counts.reward, 'text-emerald-700'],
            ['No reward', counts.noReward, 'text-slate-700'],
            ['CEO Review', counts.ceo, 'text-violet-700'],
            ['Not determined', counts.nd, 'text-slate-500'],
          ].map(([label, n, cls]) => (
            <div key={label as string} className="card px-3 py-2">
              <div className="text-[11px] text-slate-500">{label}</div>
              <div className={`text-xl font-bold ${cls}`}>{n as number}</div>
            </div>
          ))}
        </div>

        {err && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{err}</div>}
        {loading && !data && <div className="card p-6 text-sm text-slate-400">Calculating…</div>}

        {data && (
          <div className="card table-scroll max-h-[70vh]">
            <table className="w-full min-w-[1100px] text-[13px]">
              <thead className="bg-slate-50 sticky top-0 z-10">
                <tr>
                  <th className="table-th">Employee</th>
                  <th className="table-th">Profile</th>
                  <th className="table-th text-right">KPI</th>
                  <th className="table-th text-right">Sales</th>
                  <th className="table-th text-right">EBITDA</th>
                  <th className="table-th text-right">Weighted total</th>
                  <th className="table-th">Tier</th>
                  <th className="table-th text-right">Reward %</th>
                  <th className="table-th">Component thresholds</th>
                  <th className="table-th" />
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <GroupRows key={g.name} g={g} onDetail={setDetail} />
                ))}
                {groups.length === 0 && (
                  <tr><td className="table-td text-center text-slate-400 py-8" colSpan={10}>No employees match.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-[11px] text-slate-400">
          “Not determined” = profile not set, or a required month is not yet approved / published (provisional totals never get a tier). No reward (0%) only applies to a complete total below 97%.
          A failed component threshold is shown on its own and does not remove a reward the total qualifies for.
        </p>
      </section>

      <SettingsSection quarter={quarter} onSaved={load} schedule={data?.schedule ?? []} bounds={data?.scheduleBounds ?? { min: 97, max: 112 }} />
      <TierSchedule schedule={data?.schedule} />

      {detail && <Details r={detail} quarter={quarter} onClose={() => setDetail(null)} />}
    </div>
  );
}

function GroupRows({ g, onDetail }: { g: { name: string; rows: any[] }; onDetail: (r: any) => void }) {
  return (
    <>
      <tr className="bg-slate-100/80 border-t border-slate-200">
        <td className="table-td font-semibold text-slate-700" colSpan={10}>
          {g.name} <span className="text-[11px] font-normal text-slate-500 ml-1">{g.rows.length} employee{g.rows.length === 1 ? '' : 's'}</span>
        </td>
      </tr>
      {g.rows.map((r) => {
        const failed = r.components.filter((c: any) => c.outcome === 'FAILED').map((c: any) => c.label);
        const unavailable = r.components.filter((c: any) => c.outcome === 'UNAVAILABLE').map((c: any) => c.label);
        return (
          <tr key={r.employeeId} className="border-t border-slate-100 hover:bg-slate-50/60">
            <td className="table-td">
              <div className="font-medium text-slate-800">{r.name}</div>
              <div className="font-mono text-[11px] text-slate-400">{r.employeeId}</div>
            </td>
            <td className="table-td"><span className={`badge ${r.profile ? PROFILE_CLS[r.profile.code] : 'bg-slate-100 text-slate-500'}`}>{r.profile?.label ?? 'Not set'}</span></td>
            <td className="table-td text-right">{compCell(r.kpi, r.kpiState)}</td>
            <td className="table-td text-right">{compCell(r.sales, r.salesState)}</td>
            <td className="table-td text-right">{compCell(r.ebitda, r.ebitdaState)}</td>
            <td className="table-td text-right font-semibold">{r.total == null ? <span className="text-slate-300">—</span> : <span className={r.totalState === 'PROVISIONAL' ? 'text-amber-700' : ''}>{pct(r.total)}</span>}</td>
            <td className="table-td"><span className={`badge ${OUTCOME_CLS[r.reward.outcome]}`}>{tierLabel(r.reward)}</span></td>
            <td className="table-td text-right">{r.reward.outcome === 'NOT_DETERMINED' ? <span className="text-slate-400 text-[12px]">Unavailable</span> : r.reward.outcome === 'CEO_REVIEW' ? <span className="text-violet-700 text-[12px]">CEO decision pending</span> : <b>{r.reward.rewardPct}%</b>}</td>
            <td className="table-td text-[11.5px]">
              {failed.length > 0 && <div className="text-red-700">Failed: {failed.join(', ')}</div>}
              {unavailable.length > 0 && <div className="text-slate-500">Unavailable: {unavailable.join(', ')}</div>}
              {!failed.length && !unavailable.length && (r.profile ? <span className="text-emerald-700">All passed</span> : <span className="text-slate-400">Profile not set</span>)}
            </td>
            <td className="table-td text-right"><button className="btn-secondary btn-xs" onClick={() => onDetail(r)}>Details</button></td>
          </tr>
        );
      })}
    </>
  );
}

function Details({ r, quarter, onClose }: { r: any; quarter: string; onClose: () => void }) {
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="card w-full sm:max-w-3xl p-5 rounded-b-none sm:rounded-lg max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Reward calculation details">
        <div className="flex items-start justify-between gap-2 mb-3">
          <div>
            <div className="text-[11px] uppercase tracking-wide text-violet-700 font-semibold">Confidential · indicative calculation · {quarter}</div>
            <h3 className="text-lg font-bold text-slate-800">{r.name}</h3>
            <div className="text-[12.5px] text-slate-500">{r.employeeId}{r.position ? ` · ${r.position}` : ''} · {r.department}{r.company ? ` · ${r.company.name}` : ''}</div>
            <div className="text-[12.5px] mt-1">Profile: <b>{r.profile ? `${r.profile.label} (from ${r.profile.effectiveQuarter})` : 'Not set'}</b></div>
          </div>
          <button className="btn-secondary btn-xs" onClick={onClose} aria-label="Close">✕</button>
        </div>

        <div className="table-scroll border border-slate-200 rounded-md">
          <table className="w-full text-[12.5px] min-w-[640px]">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Component</th>
                <th className="table-th">Months</th>
                <th className="table-th text-right">Achievement</th>
                <th className="table-th text-right">Weight</th>
                <th className="table-th text-right">Threshold</th>
                <th className="table-th">Result</th>
                <th className="table-th text-right">Contribution</th>
              </tr>
            </thead>
            <tbody>
              {r.components.map((c: any) => (
                <tr key={c.key} className="border-t border-slate-100 align-top">
                  <td className="table-td font-medium">{c.label}</td>
                  <td className="table-td text-[11.5px] text-slate-500">
                    {c.state === 'NA' ? 'Not applicable' : c.months.map((m: any) => (
                      <div key={m.month}>{monthLabel(m.month)}: {m.value != null && (m.state === 'APPROVED' || m.state === 'PUBLISHED') ? pct(m.value) : m.state.toLowerCase().replace('_', ' ')}</div>
                    ))}
                    {c.state !== 'NA' && <div className="text-slate-400">Coverage {c.coverage.counted}/{c.coverage.required}</div>}
                  </td>
                  <td className="table-td text-right">{c.state === 'NA' ? 'N/A' : pct(c.achievement)}</td>
                  <td className="table-td text-right">{c.weight == null ? (c.state === 'NA' ? 'N/A' : '—') : `${c.weight}%`}</td>
                  <td className="table-td text-right">{c.threshold == null ? (c.state === 'NA' ? 'N/A' : '—') : `${c.threshold}%`}</td>
                  <td className="table-td"><span className={`badge ${COMP_OUT[c.outcome]}`}>{c.outcome === 'NA' ? 'N/A' : c.outcome.charAt(0) + c.outcome.slice(1).toLowerCase()}</span></td>
                  <td className="table-td text-right">{c.state === 'NA' ? 'N/A' : pct(c.contribution)}</td>
                </tr>
              ))}
              <tr className="border-t-2 border-slate-200 bg-slate-50 font-semibold">
                <td className="table-td" colSpan={3}>Weighted total ({r.totalState.toLowerCase().replace(/_/g, ' ')})</td>
                <td className="table-td text-right">{r.totalWeight == null ? '—' : `${r.totalWeight}%`}</td>
                <td className="table-td" colSpan={2} />
                <td className="table-td text-right">{r.total == null ? '—' : `${r.total}%`}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="grid sm:grid-cols-3 gap-2 mt-3">
          <div className="border border-slate-200 rounded-md p-3">
            <div className="text-[11px] text-slate-500">Schedule step</div>
            <div className="text-lg font-bold">{r.reward.step != null ? `${r.reward.step}%` : '—'}</div>
            <div className="text-[11px] text-slate-400">{r.reward.step != null ? 'Unrounded total floored to the whole-number step' : r.reward.outcome === 'CEO_REVIEW' ? 'Above 112% - no automatic step' : r.reward.outcome === 'NO_REWARD' ? 'Below 97%' : 'No final total'}</div>
          </div>
          <div className="border border-slate-200 rounded-md p-3">
            <div className="text-[11px] text-slate-500">Tier</div>
            <div className="text-lg font-bold">{tierLabel(r.reward)}</div>
          </div>
          <div className="border border-slate-200 rounded-md p-3">
            <div className="text-[11px] text-slate-500">Reward (% of approved reward base)</div>
            <div className="text-lg font-bold">{rewardLabel(r.reward)}</div>
          </div>
        </div>
        <p className="text-[11px] text-slate-400 mt-3">
          Same inputs, period, profile and precision as the employee Scorecard. A failed component stays visible but does not cancel a reward the total qualifies for. Indicative only — nothing here is saved, approved or paid.
        </p>
      </div>
    </div>
  );
}

const NUM_FIELDS = [
  ['kpiWeight', 'kpiThreshold', 'KPI'],
  ['salesWeight', 'salesThreshold', 'Sales'],
  ['ebitdaWeight', 'ebitdaThreshold', 'EBITDA'],
] as const;

function SettingsSection({ quarter, onSaved, schedule, bounds }: { quarter: string; onSaved: () => void; schedule: Schedule; bounds: { min: number; max: number } }) {
  const [info, setInfo] = useState<any>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState<Record<string, string>>({});
  const [example, setExample] = useState({ kpi: '100', sales: '110', ebitda: '100' });

  const load = useCallback(() => {
    api('/api/rewards/settings').then(setInfo).catch((e) => setErr(e.message));
  }, []);
  useEffect(load, [load]);

  const cq: string = info?.currentQuarter ?? thisQuarter();
  const inForce = (profile: 'FINANCIAL_KPI' | 'KPI_ONLY', q: string): ScorecardSettings | null => {
    if (!info) return null;
    const rows = (info.saved as any[]).filter((r) => r.profile === profile && r.effectiveQuarter <= q).sort((a, b) => (a.effectiveQuarter < b.effectiveQuarter ? 1 : -1));
    const r = rows[0];
    if (!r) return info.baseline[profile];
    return {
      profile, effectiveQuarter: r.effectiveQuarter, source: 'SAVED',
      kpi: { weight: r.kpiWeight, threshold: r.kpiThreshold },
      sales: r.salesWeight != null ? { weight: r.salesWeight, threshold: r.salesThreshold } : null,
      ebitda: r.ebitdaWeight != null ? { weight: r.ebitdaWeight, threshold: r.ebitdaThreshold } : null,
      note: r.note,
    };
  };

  const startEdit = (profile: 'FINANCIAL_KPI' | 'KPI_ONLY') => {
    const s = inForce(profile, cq < quarter ? quarter : cq)!;
    setMsg('');
    setErr('');
    setForm({
      profile,
      effectiveQuarter: cq < quarter ? quarter : cq,
      kpiWeight: String(s.kpi.weight),
      kpiThreshold: String(s.kpi.threshold),
      salesWeight: s.sales ? String(s.sales.weight) : '',
      salesThreshold: s.sales ? String(s.sales.threshold) : '',
      ebitdaWeight: s.ebitda ? String(s.ebitda.weight) : '',
      ebitdaThreshold: s.ebitda ? String(s.ebitda.threshold) : '',
      note: '',
    });
  };

  const fin = form.profile === 'FINANCIAL_KPI';
  const check = form.profile ? validateSettings(form as any) : { errors: [], value: null };
  const totalWeight = form.profile
    ? (fin ? ['kpiWeight', 'salesWeight', 'ebitdaWeight'] : ['kpiWeight']).reduce((s, k) => s + (Number(form[k]) || 0), 0)
    : 0;

  // Illustrative preview with the proposed values (nothing saved).
  const preview = useMemo(() => {
    if (!check.value) return null;
    const v = check.value;
    const settings: ScorecardSettings = {
      profile: v.profile as any, effectiveQuarter: v.effectiveQuarter, source: 'SAVED',
      kpi: { weight: v.kpiWeight, threshold: v.kpiThreshold },
      sales: v.salesWeight != null ? { weight: v.salesWeight, threshold: v.salesThreshold! } : null,
      ebitda: v.ebitdaWeight != null ? { weight: v.ebitdaWeight, threshold: v.ebitdaThreshold! } : null,
    };
    const mk = (key: 'KPI' | 'SALES' | 'EBITDA', val: string): ComponentInput => {
      const n = Number(val);
      const ok = val.trim() !== '' && Number.isFinite(n);
      return { key, required: 3, months: ['m1', 'm2', 'm3'].map((m) => ({ month: m, value: ok ? n : null, state: ok ? (key === 'KPI' ? 'APPROVED' : 'PUBLISHED') : 'NONE' })) } as ComponentInput;
    };
    const res = computeScorecard(settings.profile, settings, [mk('KPI', example.kpi), mk('SALES', example.sales), mk('EBITDA', example.ebitda)]);
    return { res, reward: previewReward(res.total, res.totalState, schedule, bounds) };
  }, [check.value, example, schedule]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = async () => {
    setSaving(true);
    setErr('');
    setMsg('');
    try {
      await api('/api/rewards/settings', { method: 'POST', body: JSON.stringify(form) });
      setMsg(`Saved. ${form.profile === 'FINANCIAL_KPI' ? 'Financial + KPI' : 'KPI Only'} settings apply from ${form.effectiveQuarter}.`);
      setForm({});
      load();
      onSaved();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async (id: string) => {
    if (!confirm('Remove this saved setting? The previous version (or the baseline) applies again from that quarter.')) return;
    try {
      await api(`/api/rewards/settings?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
      load();
      onSaved();
    } catch (e: any) {
      setErr(e.message);
    }
  };

  return (
    <section className="card p-4 space-y-3">
      <div>
        <h2 className="font-semibold text-slate-800">Scorecard Settings — component weights and thresholds</h2>
        <p className="text-[12px] text-slate-500">
          Which weights apply depends on each person&apos;s Performance Profile (set under Users). A saved version applies from its effective quarter until a later one replaces it;
          quarters before the current one keep the settings they were scored with. These are separate from the weights of individual KPIs inside the KPI component.
        </p>
      </div>
      {err && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{err}</div>}
      {msg && <div className="text-sm px-3 py-2 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-700">{msg}</div>}

      <div className="grid gap-3 lg:grid-cols-2">
        {(['FINANCIAL_KPI', 'KPI_ONLY'] as const).map((p) => {
          const s = inForce(p, quarter);
          return (
            <div key={p} className="border border-slate-200 rounded-md p-3">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <span className={`badge ${PROFILE_CLS[p]}`}>{p === 'FINANCIAL_KPI' ? 'Financial + KPI' : 'KPI Only'}</span>
                  <span className="text-[11.5px] text-slate-500 ml-2">in force for {quarter}: {s?.source === 'SAVED' ? `saved, from ${s.effectiveQuarter}` : 'business baseline'}</span>
                </div>
                <button className="btn-secondary btn-xs" onClick={() => startEdit(p)}>Change…</button>
              </div>
              {s && (
                <table className="w-full text-[12.5px] mt-2">
                  <thead><tr className="text-slate-500"><th className="text-left font-medium py-1">Component</th><th className="text-right font-medium">Weight</th><th className="text-right font-medium">Threshold</th></tr></thead>
                  <tbody>
                    {[['KPI', s.kpi], ['Sales', s.sales], ['EBITDA', s.ebitda]].map(([l, c]: any) => (
                      <tr key={l} className="border-t border-slate-100"><td className="py-1">{l}</td><td className="text-right">{c ? `${c.weight}%` : 'N/A'}</td><td className="text-right">{c ? `${c.threshold}%` : 'N/A'}</td></tr>
                    ))}
                    <tr className="border-t border-slate-200 font-semibold"><td className="py-1">Total weight</td><td className="text-right">{(s.kpi.weight + (s.sales?.weight ?? 0) + (s.ebitda?.weight ?? 0))}%</td><td className="text-right">—</td></tr>
                  </tbody>
                </table>
              )}
            </div>
          );
        })}
      </div>

      {form.profile && (
        <div className="border border-brand-200 bg-brand-50/30 rounded-md p-3 space-y-3">
          <div className="flex flex-wrap items-center gap-3">
            <b className="text-slate-800">Change {fin ? 'Financial + KPI' : 'KPI Only'} settings</b>
            <label className="text-[12px] text-slate-600 flex items-center gap-1.5">
              Effective from
              <select className="input" value={form.effectiveQuarter} onChange={(e) => setForm({ ...form, effectiveQuarter: e.target.value })}>
                {quarters(0, 2).filter((q) => q >= cq).reverse().map((q) => <option key={q} value={q}>{q.replace('-', ' ')}</option>)}
              </select>
            </label>
          </div>
          <div className="grid gap-2 sm:grid-cols-3">
            {NUM_FIELDS.map(([w, t, label]) => {
              const na = !fin && label !== 'KPI';
              return (
                <div key={label} className="border border-slate-200 bg-white rounded-md p-2">
                  <div className="text-[12px] font-semibold text-slate-700 mb-1">{label}</div>
                  {na ? (
                    <div className="text-[12px] text-slate-400">N/A for KPI Only</div>
                  ) : (
                    <div className="flex gap-2">
                      <label className="text-[11px] text-slate-500 flex-1">Weight %<input className="input w-full" inputMode="decimal" value={form[w]} onChange={(e) => setForm({ ...form, [w]: e.target.value })} /></label>
                      <label className="text-[11px] text-slate-500 flex-1">Threshold %<input className="input w-full" inputMode="decimal" value={form[t]} onChange={(e) => setForm({ ...form, [t]: e.target.value })} /></label>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
          <div className={`text-[12.5px] font-semibold ${Math.abs(totalWeight - 100) < 1e-9 ? 'text-emerald-700' : 'text-red-700'}`}>Total weight: {totalWeight}% {Math.abs(totalWeight - 100) < 1e-9 ? '✓' : '(must be exactly 100%)'}</div>
          {check.errors.length > 0 && (
            <ul className="text-[12px] text-red-700 list-disc pl-5">{check.errors.map((e) => <li key={e}>{e}</li>)}</ul>
          )}

          <div className="border border-slate-200 bg-white rounded-md p-2">
            <div className="text-[12px] font-semibold text-slate-700">Preview with example achievements (illustrative, not saved)</div>
            <div className="flex flex-wrap gap-2 mt-1">
              {(['kpi', 'sales', 'ebitda'] as const).map((k) => (
                <label key={k} className="text-[11px] text-slate-500">{k === 'kpi' ? 'KPI' : k === 'sales' ? 'Sales' : 'EBITDA'} %
                  <input className="input w-24 block" inputMode="decimal" disabled={!fin && k !== 'kpi'} value={!fin && k !== 'kpi' ? '' : example[k]} onChange={(e) => setExample({ ...example, [k]: e.target.value })} />
                </label>
              ))}
            </div>
            {preview ? (
              <div className="text-[12px] mt-2 space-y-0.5">
                {preview.res.components.filter((c) => c.state !== 'NA').map((c) => (
                  <div key={c.key}>{c.label}: {pct(c.achievement)} × {c.weight}% = <b>{pct(c.contribution)}</b> · threshold {c.threshold}% → <span className={c.outcome === 'FAILED' ? 'text-red-700' : 'text-emerald-700'}>{c.outcome.toLowerCase()}</span></div>
                ))}
                <div className="font-semibold">Weighted total {pct(preview.res.total)} → {tierLabel(preview.reward)} · reward {rewardLabel(preview.reward)}</div>
              </div>
            ) : (
              <div className="text-[12px] text-slate-400 mt-2">Fix the settings above to see the preview — an invalid configuration never produces a total.</div>
            )}
          </div>

          <label className="text-[12px] text-slate-600 block">Reason for the change (kept in the Audit Log)
            <textarea className="input w-full" rows={2} maxLength={1000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </label>
          <div className="flex gap-2">
            <button className="btn-primary" disabled={saving || !check.value || (form.note ?? '').trim().length < 3} onClick={save}>{saving ? 'Saving…' : 'Save settings'}</button>
            <button className="btn-secondary" onClick={() => setForm({})}>Cancel</button>
          </div>
        </div>
      )}

      {info && info.saved.length > 0 && (
        <div className="table-scroll border border-slate-200 rounded-md">
          <table className="w-full text-[12px] min-w-[760px]">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Profile</th>
                <th className="table-th">From</th>
                <th className="table-th">KPI</th>
                <th className="table-th">Sales</th>
                <th className="table-th">EBITDA</th>
                <th className="table-th">Reason</th>
                <th className="table-th">Saved by</th>
                <th className="table-th" />
              </tr>
            </thead>
            <tbody>
              {info.saved.map((r: any) => (
                <tr key={r.id} className="border-t border-slate-100">
                  <td className="table-td">{r.profile === 'FINANCIAL_KPI' ? 'Financial + KPI' : 'KPI Only'}</td>
                  <td className="table-td">{r.effectiveQuarter}</td>
                  <td className="table-td">{r.kpiWeight}% / {r.kpiThreshold}%</td>
                  <td className="table-td">{r.salesWeight == null ? 'N/A' : `${r.salesWeight}% / ${r.salesThreshold}%`}</td>
                  <td className="table-td">{r.ebitdaWeight == null ? 'N/A' : `${r.ebitdaWeight}% / ${r.ebitdaThreshold}%`}</td>
                  <td className="table-td max-w-[240px]">{r.note}</td>
                  <td className="table-td">{r.setBy ?? '—'}<div className="text-[10.5px] text-slate-400">{new Date(r.updatedAt).toLocaleString()}</div></td>
                  <td className="table-td text-right">{r.effectiveQuarter >= cq && <button className="btn-secondary btn-xs" onClick={() => remove(r.id)}>Remove</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="text-[10.5px] text-slate-400 px-2 py-1">Weight / threshold per component.</div>
        </div>
      )}
    </section>
  );
}

function TierSchedule({ schedule }: { schedule?: { score: number; tier: string; reward: number }[] }) {
  if (!schedule) return null;
  return (
    <section className="card p-4">
      <h2 className="font-semibold text-slate-800">Tier and reward schedule</h2>
      <p className="text-[12px] text-slate-500 mb-2">
        Reward = % of the approved reward base (not the score, not a payroll amount). The unrounded total is checked against 97% and 112% first, then floored to the whole-number step:
        96.99% → no reward; 97.99% → 97% → 70%; 112.00% → 360%; 112.01% → CEO Review (no automatic reward).
      </p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {['Tier 1', 'Tier 2', 'Tier 3', 'Tier 4'].map((t) => (
          <table key={t} className="text-[12.5px] border border-slate-200 rounded-md overflow-hidden">
            <thead className="bg-slate-50"><tr><th className="table-th" colSpan={2}>{t}</th></tr><tr className="text-slate-500"><th className="text-left px-3 font-medium">Scorecard</th><th className="text-right px-3 font-medium">Reward</th></tr></thead>
            <tbody>
              {schedule.filter((s) => s.tier === t).map((s) => (
                <tr key={s.score} className="border-t border-slate-100"><td className="px-3 py-1">{s.score}%</td><td className="px-3 py-1 text-right font-semibold">{s.reward}%</td></tr>
              ))}
            </tbody>
          </table>
        ))}
      </div>
      <div className="text-[12px] text-slate-500 mt-2">Below 97%: no tier, 0% reward. Above 112%: CEO Review — management decides.</div>
    </section>
  );
}
