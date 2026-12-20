'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/clientApi';

const STATUS: Record<string, { label: string; cls: string }> = {
  PUBLISHED: { label: 'Published', cls: 'bg-emerald-100 text-emerald-700' },
  SUBMITTED: { label: 'Awaiting approval', cls: 'bg-amber-100 text-amber-700' },
  REJECTED: { label: 'Returned', cls: 'bg-red-100 text-red-700' },
  DRAFT: { label: 'Draft', cls: 'bg-slate-200 text-slate-600' },
};

const nf = (v: number | null | undefined) =>
  v == null ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 3 });
const pf = (v: number | null | undefined) => (v == null ? '—' : `${v.toFixed(1)}%`);

function thisMonth() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

function statusOf(r: any) {
  if (!r) return { label: 'Not entered', cls: 'bg-slate-100 text-slate-500' };
  if (r.status === 'DRAFT' && (r.salesActual == null || r.ebitdaActual == null)) {
    return { label: 'Actuals pending', cls: 'bg-slate-200 text-slate-600' };
  }
  return STATUS[r.status] ?? STATUS.DRAFT;
}

const ratio = (a: string, t: string) => {
  const A = a.trim() === '' ? null : Number(a);
  const T = t.trim() === '' ? null : Number(t);
  if (A == null || T == null || !Number.isFinite(A) || !Number.isFinite(T) || T <= 0) return null;
  return (A / T) * 100;
};

export default function FinanceTab() {
  // Actuals are entered month by month; targets are set apart, for a whole year.
  const [view, setView] = useState<'actuals' | 'targets'>('actuals');
  const [month, setMonth] = useState(thisMonth());
  const [data, setData] = useState<any>(null);
  const [msg, setMsg] = useState('');
  const [ok, setOk] = useState('');
  const [edit, setEdit] = useState<any>(null);
  const [form, setForm] = useState<any>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [history, setHistory] = useState<any[] | null>(null);
  const [imp, setImp] = useState<any>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(() => {
    setMsg('');
    api(`/api/finance?month=${month}`).then(setData).catch((e) => { setData(null); setMsg(e.message); });
  }, [month]);
  useEffect(load, [load]);

  const can = data?.can ?? { targets: false, enter: false, approve: false };

  function open(c: any) {
    const r = c.record;
    setErr('');
    setHistory(null);
    setEdit(c);
    setForm({
      salesActual: r?.salesActual ?? '',
      ebitdaActual: r?.ebitdaActual ?? '',
      evidence: r?.evidence ?? '', note: r?.status === 'REJECTED' ? '' : r?.note ?? '',
    });
    if (r?.id) api(`/api/finance/events?id=${r.id}`).then((x) => setHistory(x.events)).catch(() => {});
  }

  const numOrNull = (v: any) => (String(v).trim() === '' ? null : Number(v));

  async function save(submit: boolean) {
    setBusy(true); setErr('');
    try {
      await api('/api/finance/save', {
        method: 'POST',
        body: {
          companyId: edit.companyId, month,
          salesActual: numOrNull(form.salesActual),
          ebitdaActual: numOrNull(form.ebitdaActual),
          evidence: form.evidence, note: form.note, submit,
        },
      });
      setEdit(null);
      setOk(submit ? 'Submitted for approval.' : 'Draft saved.');
      load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  async function review(decision: 'PUBLISH' | 'RETURN') {
    setBusy(true); setErr('');
    try {
      await api('/api/finance/review', { method: 'POST', body: { id: edit.record.id, decision, note: form.note } });
      setEdit(null);
      setOk(decision === 'PUBLISH' ? 'Published - the percentage now feeds the quarterly scorecards.' : 'Returned for correction.');
      load();
    } catch (e: any) { setErr(e.message); } finally { setBusy(false); }
  }

  async function upload(file: File, dryRun: boolean) {
    setBusy(true);
    try {
      const f = new FormData();
      f.append('file', file);
      f.append('dryRun', String(dryRun));
      const r = await api('/api/finance/import', { form: f });
      setImp({ ...r, file });
      if (!dryRun) { setOk(`Imported as drafts: ${r.created} new, ${r.updated} updated.`); load(); }
    } catch (e: any) { setImp({ error: e.message }); } finally { setBusy(false); }
  }

  const r = edit?.record;
  const submitted = r?.status === 'SUBMITTED';
  const published = r?.status === 'PUBLISHED';
  const sp = ratio(String(form.salesActual ?? ''), String(r?.salesTarget ?? ''));
  const ep = ratio(String(form.ebitdaActual ?? ''), String(r?.ebitdaTarget ?? ''));
  const targetsMissing = r?.salesTarget == null || r?.ebitdaTarget == null;

  const companies: any[] = data?.companies ?? [];
  const count = (s: string) => companies.filter((c) => c.record?.status === s).length;

  return (
    <div className="space-y-4">
      <div className="flex gap-1 border-b border-slate-200">
        {(
          [
            ['actuals', 'Monthly actuals'],
            ['targets', 'Targets'],
          ] as const
        ).map(([v, label]) => (
          <button
            key={v}
            type="button"
            onClick={() => setView(v)}
            className={`px-3 py-1.5 text-[13px] font-semibold border-b-2 -mb-px ${
              view === v ? 'border-brand-600 text-brand-700' : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {view === 'targets' ? (
        <TargetsGrid onSaved={load} />
      ) : (
      <>
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-slate-500">Reporting month</label>
        <input type="month" className="input" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        <span className="badge bg-blue-100 text-blue-700">Confidential · amounts visible to finance only</span>
        <div className="flex-1" />
        {(can.enter || can.targets) && (
          <>
            <a className="btn-secondary" href={`/api/finance/template?month=${month}`}>↓ Monthly template</a>
            <input ref={fileRef} type="file" accept=".csv,.xlsx,.xls" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) upload(f, true); }} />
            <button className="btn-secondary" onClick={() => fileRef.current?.click()}>⬆ Upload filled template</button>
          </>
        )}
      </div>

      {msg && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{msg}</div>}
      {ok && <div className="text-sm px-3 py-2 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-700" onClick={() => setOk('')}>✔ {ok}</div>}

      {data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {[
              ['Brands', companies.length],
              ['Published', count('PUBLISHED')],
              ['Awaiting approval', count('SUBMITTED')],
              ['Other / pending', companies.length - count('PUBLISHED') - count('SUBMITTED')],
            ].map(([t, n]) => (
              <div key={t as string} className="card p-3">
                <div className="text-xs text-slate-500">{t}</div>
                <div className="text-2xl font-bold text-slate-800">{n}</div>
              </div>
            ))}
          </div>

          <div className="text-xs text-slate-500 bg-blue-50 border border-blue-100 rounded-md px-3 py-2">
            Enter each brand&apos;s monthly Sales and EBITDA <b>actuals</b> here. The <b>targets</b> they are measured
            against are set apart, for the whole year, under <b>Targets</b>. Only <b>published</b> months count towards a
            scorecard, and the group is entered as its own reporting scope (it is not the sum of its brands).
          </div>

          <div className="card table-scroll">
            <table className="w-full min-w-[900px]">
              <thead className="bg-slate-50">
                <tr>
                  {['Brand', 'Sales target', 'Sales actual', 'Sales %', 'EBITDA target', 'EBITDA actual', 'EBITDA %', 'Status', ''].map((h) => (
                    <th key={h} className="table-th">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {companies.map((c) => {
                  const s = statusOf(c.record);
                  return (
                    <tr key={c.companyId} className="border-t border-slate-100">
                      <td className="table-td"><div className="font-medium">{c.name}</div><div className="text-[10px] font-mono text-slate-400">{c.code}</div></td>
                      <td className="table-td">{nf(c.record?.salesTarget)}</td>
                      <td className="table-td">{nf(c.record?.salesActual)}</td>
                      <td className="table-td">{pf(c.record?.salesPct)}</td>
                      <td className="table-td">{nf(c.record?.ebitdaTarget)}</td>
                      <td className="table-td">{nf(c.record?.ebitdaActual)}</td>
                      <td className="table-td">{pf(c.record?.ebitdaPct)}</td>
                      <td className="table-td"><span className={`badge ${s.cls}`}>{s.label}</span></td>
                      <td className="table-td whitespace-nowrap">
                        <button className="btn-primary btn-xs" onClick={() => open(c)}>
                          {c.record?.status === 'SUBMITTED' ? (can.approve ? 'Review' : 'View') : c.record?.status === 'PUBLISHED' ? (can.enter ? 'View / revise' : 'View') : can.enter ? 'Enter actuals' : 'View'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {companies.length === 0 && <tr><td colSpan={9} className="table-td text-center text-slate-400">No active brands yet - add them on the Brands page.</td></tr>}
              </tbody>
            </table>
          </div>

          <div>
            <h3 className="font-semibold text-slate-700 mb-2 text-sm">Quarter-to-date coverage · {data.quarter}</h3>
            <div className="card table-scroll">
              <table className="w-full min-w-[600px]">
                <thead className="bg-slate-50"><tr>{['Brand', 'Months published', 'Sales achievement', 'EBITDA achievement', 'Status'].map((h) => <th key={h} className="table-th">{h}</th>)}</tr></thead>
                <tbody>
                  {companies.map((c) => (
                    <tr key={c.companyId} className="border-t border-slate-100">
                      <td className="table-td">{c.name}</td>
                      <td className="table-td">{c.quarter.publishedMonths}/3</td>
                      <td className="table-td">{pf(c.quarter.salesPct)}</td>
                      <td className="table-td">{pf(c.quarter.ebitdaPct)}</td>
                      <td className="table-td">
                        <span className={`badge ${c.quarter.state === 'FINAL' ? 'bg-emerald-100 text-emerald-700' : c.quarter.state === 'PROVISIONAL' ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>
                          {c.quarter.state === 'FINAL' ? 'Final' : c.quarter.state === 'PROVISIONAL' ? 'Provisional' : 'Not published'}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-[11px] text-slate-400 mt-1">
              Quarterly achievement = the average of the published monthly achievement percentages, each month counting equally (an unpublished month is left out, never zero). Not capped at 100%.
            </p>
          </div>
        </>
      )}
      </>
      )}

      {edit && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && setEdit(null)}>
          <div className="bg-white w-full sm:max-w-lg rounded-t-xl sm:rounded-xl p-5 space-y-3 max-h-[92vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between">
              <div>
                <h3 className="font-bold text-slate-800">{edit.name} · {month}</h3>
                <div className="text-xs text-slate-400">{edit.code} · amounts in KWD</div>
              </div>
              <span className={`badge ${statusOf(r).cls}`}>{statusOf(r).label}</span>
            </div>
            {published && can.enter && <div className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded px-3 py-2">Saving a revision withdraws this month&apos;s percentage from the scorecard until it is approved again.</div>}
            {submitted && <div className="text-xs bg-blue-50 border border-blue-100 text-blue-800 rounded px-3 py-2">Check the supporting report, then approve and publish or return it with a reason.</div>}
            {r?.status === 'REJECTED' && r.note && <div className="text-xs bg-red-50 border border-red-200 text-red-700 rounded px-3 py-2">Returned: {r.note}</div>}

            {(() => {
              const lock = !can.enter || submitted;
              const f = (k: string, label: string) => (
                <div><label className="label">{label}</label>
                  <input className="input w-full" type="number" step="any" disabled={lock} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} /></div>
              );
              const t = (v: number | null | undefined, label: string) => (
                <div><label className="label">{label}</label>
                  <div className="input w-full bg-slate-50 text-slate-600" title="Set under Targets">{nf(v)}</div></div>
              );
              return (
                <div className="grid grid-cols-2 gap-3">
                  {t(r?.salesTarget, 'Sales target')}{f('salesActual', 'Sales actual')}
                  {t(r?.ebitdaTarget, 'EBITDA target')}{f('ebitdaActual', 'EBITDA actual')}
                  {targetsMissing && (
                    <div className="col-span-2 text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded px-3 py-2">
                      The targets for this month are not set yet. Actuals can be saved as a draft, but the month can only be
                      submitted once its targets are in, under <b>Targets</b>.
                    </div>
                  )}
                  <div className="card p-2"><div className="text-[11px] text-slate-500">Sales achievement</div><div className="text-xl font-bold">{pf(sp)}</div></div>
                  <div className="card p-2"><div className="text-[11px] text-slate-500">EBITDA achievement</div><div className="text-xl font-bold">{pf(ep)}</div></div>
                  <div className="col-span-2"><label className="label">Supporting financial report / reference</label>
                    <input className="input w-full" maxLength={1000} disabled={lock} value={form.evidence} onChange={(e) => setForm({ ...form, evidence: e.target.value })} /></div>
                  {(!lock || (submitted && can.approve)) && (
                    <div className="col-span-2"><label className="label">{submitted ? 'Reason (required to return)' : 'Comment'}</label>
                      <input className="input w-full" maxLength={1000} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></div>
                  )}
                </div>
              );
            })()}
            <p className="text-[11px] text-slate-400">Targets must be above zero to submit. A negative EBITDA actual is accepted; a zero or negative EBITDA target needs an approved alternative scoring rule.</p>
            {err && <div className="text-sm text-red-600">{err}</div>}

            <div className="flex flex-wrap gap-2 justify-end">
              <button className="btn-secondary" disabled={busy} onClick={() => setEdit(null)}>Close</button>
              {submitted && can.approve && (
                <>
                  <button className="btn-danger" disabled={busy} onClick={() => review('RETURN')}>Return</button>
                  <button className="btn-primary" disabled={busy} onClick={() => review('PUBLISH')}>Approve &amp; publish</button>
                </>
              )}
              {!submitted && can.enter && (
                <>
                  <button className="btn-secondary" disabled={busy} onClick={() => save(false)}>Save draft</button>
                  <button className="btn-primary" disabled={busy} onClick={() => save(true)}>Submit for approval</button>
                </>
              )}
            </div>

            {history && history.length > 0 && (
              <div className="border-t pt-2">
                <div className="text-xs font-semibold text-slate-600 mb-1">History</div>
                <ul className="text-[11px] text-slate-500 space-y-0.5">
                  {history.map((h) => (
                    <li key={h.id}>{new Date(h.at).toLocaleString()} · <b>{h.action.replace(/_/g, ' ').toLowerCase()}</b> · {h.by}{h.note ? ` - ${h.note}` : ''}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}

      {imp && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4" onClick={() => !busy && setImp(null)}>
          <div className="bg-white w-full max-w-md rounded-xl p-5 space-y-3" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">Monthly financial import</h3>
            {imp.error ? (
              <div className="text-sm text-red-600">{imp.error}</div>
            ) : (
              <>
                <div className="text-sm">{imp.dryRun ? 'Preview - nothing is saved yet.' : 'Done.'} <b>{imp.created}</b> new, <b>{imp.updated}</b> updated, <b>{imp.errors.length}</b> skipped.</div>
                {imp.errors.length > 0 && (
                  <ul className="text-xs text-red-600 max-h-40 overflow-y-auto space-y-0.5">
                    {imp.errors.slice(0, 50).map((e: any, i: number) => <li key={i}>Row {e.row}: {e.error}</li>)}
                  </ul>
                )}
                <p className="text-[11px] text-slate-400">
                  Rows load as drafts and still need to be submitted and approved. Blank cells keep the value already saved.
                  Target columns need the Set brand targets permission, actual columns Enter brand actuals.
                </p>
              </>
            )}
            <div className="flex gap-2 justify-end">
              <button className="btn-secondary" onClick={() => setImp(null)}>Close</button>
              {imp.dryRun && !imp.error && imp.created + imp.updated > 0 && (
                <button className="btn-primary" disabled={busy} onClick={() => upload(imp.file, false)}>Import {imp.created + imp.updated} row(s)</button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * A year of targets at once: one row per brand and metric, one column per
 * month. Only changed cells are sent. A month waiting for approval or in a
 * locked period cannot change; changing a published month withdraws it.
 */
function TargetsGrid({ onSaved }: { onSaved: () => void }) {
  const [year, setYear] = useState(new Date().getFullYear());
  const [data, setData] = useState<any>(null);
  // Edited cells: "companyId|month|salesTarget" -> the text typed.
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const [ok, setOk] = useState('');
  const [skipped, setSkipped] = useState<string[]>([]);

  const load = useCallback(() => {
    setMsg('');
    api(`/api/finance/targets?year=${year}`)
      .then((r) => { setData(r); setDraft({}); })
      .catch((e) => { setData(null); setMsg(e.message); });
  }, [year]);
  useEffect(load, [load]);

  const canSet = !!data?.canSet;
  const locked = new Set<string>(data?.lockedMonths ?? []);
  const key = (companyId: string, month: string, k: string) => `${companyId}|${month}|${k}`;
  const original = (cell: any, k: 'salesTarget' | 'ebitdaTarget') => (cell[k] == null ? '' : String(cell[k]));
  const shown = (companyId: string, cell: any, k: 'salesTarget' | 'ebitdaTarget') =>
    draft[key(companyId, cell.month, k)] ?? original(cell, k);

  const changes = useMemo(() => {
    type Cell = { companyId: string; month: string; salesTarget?: number | null; ebitdaTarget?: number | null };
    const out = new Map<string, Cell>();
    for (const b of data?.brands ?? []) {
      for (const cell of b.months) {
        for (const k of ['salesTarget', 'ebitdaTarget'] as const) {
          const v = draft[key(b.companyId, cell.month, k)];
          if (v === undefined || v.trim() === original(cell, k)) continue;
          const id = `${b.companyId}|${cell.month}`;
          const row: Cell = out.get(id) ?? { companyId: b.companyId, month: cell.month };
          row[k] = v.trim() === '' ? null : Number(v);
          out.set(id, row);
        }
      }
    }
    return [...out.values()];
  }, [data, draft]);
  const invalid = changes.some((c) => [c.salesTarget, c.ebitdaTarget].some((v) => v != null && !Number.isFinite(v)));
  const withdrawing = changes.filter((c) => {
    const cell = data?.brands.find((b: any) => b.companyId === c.companyId)?.months.find((m: any) => m.month === c.month);
    return cell?.status === 'PUBLISHED';
  }).length;

  async function save() {
    setBusy(true); setMsg(''); setOk(''); setSkipped([]);
    try {
      const r = await api('/api/finance/targets', { body: { cells: changes } });
      setOk(`${r.saved} month${r.saved === 1 ? '' : 's'} of targets saved${r.withdrawn ? `; ${r.withdrawn} published month${r.withdrawn === 1 ? ' was' : 's were'} withdrawn for re-approval` : ''}.`);
      setSkipped((r.skipped ?? []).map((x: any) => x.error));
      load();
      onSaved();
    } catch (e: any) { setMsg(e.message); } finally { setBusy(false); }
  }

  const total = (b: any, k: 'salesTarget' | 'ebitdaTarget') => {
    let sum = 0;
    let any = false;
    for (const cell of b.months) {
      const v = shown(b.companyId, cell, k);
      if (v.trim() !== '' && Number.isFinite(Number(v))) { sum += Number(v); any = true; }
    }
    return any ? sum : null;
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-slate-500">Year</label>
        <select className="input" value={year} onChange={(e) => setYear(Number(e.target.value))}>
          {[-1, 0, 1].map((d) => new Date().getFullYear() + d).map((y) => <option key={y} value={y}>{y}</option>)}
        </select>
        <span className="badge bg-blue-100 text-blue-700">Confidential · amounts visible to finance only</span>
        <div className="flex-1" />
        {canSet && (
          <>
            {changes.length > 0 && <span className="text-[12px] text-slate-500">{changes.length} month{changes.length === 1 ? '' : 's'} changed</span>}
            {changes.length > 0 && <button className="btn-secondary" disabled={busy} onClick={() => setDraft({})}>Discard</button>}
            <button className="btn-primary" disabled={busy || changes.length === 0 || invalid} onClick={save}>{busy ? 'Saving…' : 'Save targets'}</button>
          </>
        )}
      </div>

      {msg && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{msg}</div>}
      {ok && <div className="text-sm px-3 py-2 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-700">✔ {ok}</div>}
      {skipped.length > 0 && (
        <ul className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-md px-3 py-2 space-y-0.5">
          {skipped.map((e, i) => <li key={i}>Not saved - {e}</li>)}
        </ul>
      )}
      {withdrawing > 0 && (
        <div className="text-xs bg-amber-50 border border-amber-200 text-amber-800 rounded px-3 py-2">
          {withdrawing} of the changed months {withdrawing === 1 ? 'is' : 'are'} published. Saving withdraws {withdrawing === 1 ? 'its' : 'their'} percentage
          from the scorecard until the month is approved again.
        </div>
      )}

      <div className="text-xs text-slate-500 bg-blue-50 border border-blue-100 rounded-md px-3 py-2">
        Set each brand&apos;s monthly Sales and EBITDA targets for the year. The actuals are entered month by month under
        <b> Monthly actuals</b> and measured against these. {canSet ? 'Empty a cell to clear a target.' : 'You can see the targets; setting them needs the Set brand targets permission.'}
      </div>

      {data && (
        <div className="card table-scroll">
          <table className="w-full min-w-[1250px]">
            <thead className="bg-slate-50">
              <tr>
                <th className="table-th">Brand</th>
                <th className="table-th">Target</th>
                {data.months.map((m: string, i: number) => (
                  <th key={m} className="table-th text-right" title={locked.has(m) ? 'Period locked' : ''}>
                    {MONTH_SHORT[i]}{locked.has(m) ? ' 🔒' : ''}
                  </th>
                ))}
                <th className="table-th text-right">Year</th>
              </tr>
            </thead>
            <tbody>
              {data.brands.map((b: any) =>
                (['salesTarget', 'ebitdaTarget'] as const).map((k, idx) => (
                  <tr key={`${b.companyId}-${k}`} className={idx === 0 ? 'border-t border-slate-200' : ''}>
                    {idx === 0 && (
                      <td className="table-td align-top" rowSpan={2}>
                        <div className="font-medium">{b.name}</div>
                        <div className="text-[10px] font-mono text-slate-400">{b.code}</div>
                      </td>
                    )}
                    <td className="table-td text-xs text-slate-500 whitespace-nowrap">{k === 'salesTarget' ? 'Sales' : 'EBITDA'}</td>
                    {b.months.map((cell: any) => {
                      const waiting = cell.status === 'SUBMITTED';
                      const published = cell.status === 'PUBLISHED';
                      const disabled = !canSet || waiting || locked.has(cell.month);
                      const v = shown(b.companyId, cell, k);
                      const changed = draft[key(b.companyId, cell.month, k)] !== undefined && v.trim() !== original(cell, k);
                      return (
                        <td key={cell.month} className="px-1 py-1">
                          <input
                            className={`input !py-0.5 !px-1.5 !text-xs w-[84px] text-right ${changed ? '!border-brand-500 bg-brand-50' : published ? '!border-emerald-300' : ''}`}
                            type="number"
                            step="any"
                            disabled={disabled}
                            title={waiting ? 'Waiting for approval - cannot change' : published ? 'Published - changing it withdraws the month until re-approved' : ''}
                            value={v}
                            onChange={(e) => setDraft({ ...draft, [key(b.companyId, cell.month, k)]: e.target.value })}
                          />
                        </td>
                      );
                    })}
                    <td className="table-td text-right text-xs font-semibold text-slate-700">{nf(total(b, k))}</td>
                  </tr>
                ))
              )}
              {data.brands.length === 0 && (
                <tr><td colSpan={15} className="table-td text-center text-slate-400">No active brands yet - add them on the Brands page.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-[11px] text-slate-400">
        Green outline: the month is published. Greyed out: waiting for approval, or the period is locked. Amounts in KWD.
      </p>
    </div>
  );
}
