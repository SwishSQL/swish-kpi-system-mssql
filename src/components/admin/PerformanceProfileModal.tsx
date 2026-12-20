'use client';

import { useCallback, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/clientApi';
import { useApp } from '@/components/AppContext';

/** Quarters offered when setting a profile: two years back to one year ahead. */
function quarterOptions(current: string) {
  const y = Number(current.slice(0, 4));
  const out: string[] = [];
  for (let yr = y - 2; yr <= y + 1; yr++) for (let q = 1; q <= 4; q++) out.push(`${yr}-Q${q}`);
  return out.reverse();
}

export const PROFILE_BADGE: Record<string, string> = {
  FINANCIAL_KPI: 'bg-indigo-100 text-indigo-700',
  KPI_ONLY: 'bg-teal-100 text-teal-700',
  NONE: 'bg-slate-100 text-slate-500',
};

export function ProfileBadge({ code, label }: { code: string | null; label?: string }) {
  return (
    <span className={`badge ${PROFILE_BADGE[code ?? 'NONE']}`}>
      {label ?? (code === 'FINANCIAL_KPI' ? 'Financial + KPI' : code === 'KPI_ONLY' ? 'KPI Only' : 'Not set')}
    </span>
  );
}

/**
 * One employee's detail and Performance Profile. Admin/HR can set the profile
 * from a quarter on - one person at a time, with a reason. Everyone else sees
 * it read-only.
 */
export default function PerformanceProfileModal({
  employeeId,
  onClose,
  onChanged,
}: {
  employeeId: string;
  onClose: () => void;
  onChanged?: () => void;
}) {
  const { setAdminTab } = useApp();
  const router = useRouter();
  const [data, setData] = useState<any>(null);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [form, setForm] = useState({ profile: '', effectiveQuarter: '', justification: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api(`/api/performance-profiles/${encodeURIComponent(employeeId)}`)
      .then((r) => {
        setData(r);
        setForm((f) => ({ ...f, effectiveQuarter: f.effectiveQuarter || r.currentQuarter }));
      })
      .catch((e) => setErr(e.message));
  }, [employeeId]);
  useEffect(load, [load]);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    setMsg('');
    if (!form.profile) return setErr('Choose Financial + KPI or KPI Only.');
    setBusy(true);
    try {
      const r = await api('/api/performance-profiles', { body: { employeeId, ...form } });
      setMsg(`✔ ${r.message}`);
      setForm({ profile: '', effectiveQuarter: data.currentQuarter, justification: '' });
      load();
      onChanged?.();
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(quarter: string) {
    if (!confirm(`Remove the profile that starts in ${quarter}? That quarter then follows the earlier profile, or "Not set".`)) return;
    setErr('');
    try {
      await api(`/api/performance-profiles/${encodeURIComponent(employeeId)}?quarter=${quarter}`, { method: 'DELETE', body: {} });
      setMsg(`✔ Removed the ${quarter} profile.`);
      load();
      onChanged?.();
    } catch (e: any) {
      setErr(e.message);
    }
  }

  const emp = data?.employee;
  const past = data && form.effectiveQuarter && form.effectiveQuarter < data.currentQuarter;

  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="card w-full sm:max-w-2xl p-5 rounded-b-none sm:rounded-lg max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Employee performance profile">
        <div className="flex items-start justify-between gap-2 mb-4">
          <div>
            <h3 className="font-bold text-slate-800">{emp?.fullName ?? 'Employee'}</h3>
            <p className="text-[11px] text-slate-400 mt-0.5 font-mono">{employeeId}</p>
          </div>
          <button type="button" className="text-slate-400 hover:text-slate-600 p-1" onClick={onClose} aria-label="Close">✕</button>
        </div>

        {err && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700 mb-3">{err}</div>}
        {msg && <div className="text-sm px-3 py-2 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-700 mb-3">{msg}</div>}
        {!data && !err && <div className="text-sm text-slate-400 py-6 text-center">Loading…</div>}

        {data && (
          <div className="space-y-4">
            <div className="grid sm:grid-cols-2 gap-x-6 gap-y-2 text-[13px]">
              <Field label="Employee ID" value={<span className="font-mono">{emp.employeeId}</span>} />
              <Field label="Designation" value={emp.position ?? '—'} />
              <Field label="Department" value={emp.department ?? 'No department'} />
              <Field label="Brand / Group" value={emp.brand ? `${emp.brand.name}${emp.brand.group ? ` · ${emp.brand.group}` : ''}` : 'No brand'} />
              <Field label="Reporting manager" value={emp.reportingManager ? `${emp.reportingManager.fullName} (${emp.reportingManager.employeeId})` : 'None'} />
              <Field label="Department manager" value={emp.departmentManager ? `${emp.departmentManager.fullName} (${emp.departmentManager.employeeId})` : 'None'} />
              <Field
                label={`Performance profile · ${data.currentQuarter}`}
                value={data.current ? <><ProfileBadge code={data.current.code} /> <span className="text-[11px] text-slate-400">from {data.current.effectiveQuarter}</span></> : <ProfileBadge code={null} />}
              />
              <Field label="Status" value={emp.isActive ? 'Active' : 'Inactive'} />
            </div>

            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-secondary btn-xs" onClick={() => router.push(`/scorecard?employeeId=${encodeURIComponent(emp.employeeId)}`)}>Open Scorecard →</button>
              <button type="button" className="btn-secondary btn-xs" onClick={() => { setAdminTab('assignments'); onClose(); }}>Assignments →</button>
            </div>

            <div className="rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-[12px] text-slate-600">
              <b>Financial + KPI</b>: KPI, Sales and EBITDA count on the scorecard. <b>KPI Only</b>: only the KPI component counts; Sales and EBITDA show N/A.
              The profile is chosen per person - not by department, role or position - and does not change what anyone can see or do.
            </div>

            <div>
              <div className="text-[12px] font-semibold text-slate-700 mb-1.5">History</div>
              {data.history.length === 0 ? (
                <div className="text-[12.5px] text-slate-400">No profile has been set. Until one is, the scorecard total is not calculated for this person.</div>
              ) : (
                <div className="table-scroll border border-slate-200 rounded-md">
                  <table className="w-full text-[12.5px]">
                    <thead className="bg-slate-50">
                      <tr>
                        <th className="table-th">From</th>
                        <th className="table-th">Profile</th>
                        <th className="table-th">Reason</th>
                        <th className="table-th">Set by</th>
                        {data.canManage && <th className="table-th" />}
                      </tr>
                    </thead>
                    <tbody>
                      {data.history.map((h: any) => (
                        <tr key={h.effectiveQuarter} className="border-t border-slate-100">
                          <td className="table-td font-mono text-xs">{h.effectiveQuarter}</td>
                          <td className="table-td"><ProfileBadge code={h.profile} label={h.label} /></td>
                          <td className="table-td text-xs">{h.justification || '—'}</td>
                          <td className="table-td text-xs">{h.setBy ?? '—'}<div className="text-[10.5px] text-slate-400">{new Date(h.updatedAt).toLocaleString()}</div></td>
                          {data.canManage && (
                            <td className="table-td text-right"><button type="button" className="text-[11.5px] text-red-600 hover:underline" onClick={() => remove(h.effectiveQuarter)}>Remove</button></td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {data.canManage && (
              <form onSubmit={save} className="rounded-md border border-slate-200 p-3 space-y-3">
                <div className="text-[12px] font-semibold text-slate-700">Set profile</div>
                <div className="flex flex-wrap gap-3">
                  {[['FINANCIAL_KPI', 'Financial + KPI'], ['KPI_ONLY', 'KPI Only']].map(([code, label]) => (
                    <label key={code} className={`flex items-center gap-2 rounded-md border px-3 py-2 text-[13px] cursor-pointer ${form.profile === code ? 'border-brand-500 bg-brand-50' : 'border-slate-200'}`}>
                      <input type="radio" name="profile" value={code} checked={form.profile === code} onChange={() => setForm({ ...form, profile: code })} />
                      {label}
                    </label>
                  ))}
                </div>
                <div className="grid sm:grid-cols-3 gap-3">
                  <div>
                    <label className="label">Effective from</label>
                    <select className="input w-full" value={form.effectiveQuarter} onChange={(e) => setForm({ ...form, effectiveQuarter: e.target.value })}>
                      {quarterOptions(data.currentQuarter).map((q) => <option key={q} value={q}>{q}</option>)}
                    </select>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="label">Business reason *</label>
                    <input className="input w-full" required minLength={3} maxLength={1000} value={form.justification} onChange={(e) => setForm({ ...form, justification: e.target.value })} placeholder="e.g. Accountable for the brand's sales and EBITDA" />
                  </div>
                </div>
                {past && (
                  <div className="text-[12px] text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1.5">
                    {form.effectiveQuarter} is in the past: scorecards from {form.effectiveQuarter} on will read with this profile until a later one starts.
                  </div>
                )}
                <div className="flex justify-end">
                  <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save profile'}</button>
                </div>
              </form>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <div className="text-[10.5px] uppercase tracking-wide text-slate-400">{label}</div>
      <div className="text-slate-700">{value}</div>
    </div>
  );
}
