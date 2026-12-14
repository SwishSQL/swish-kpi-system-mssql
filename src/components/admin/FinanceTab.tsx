'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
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

  const can = data?.can ?? { enter: false, approve: false };

  function open(c: any) {
    const r = c.record;
    setErr('');
    setHistory(null);
    setEdit(c);
    setForm({
      salesTarget: r?.salesTarget ?? '', salesActual: r?.salesActual ?? '',
      ebitdaTarget: r?.ebitdaTarget ?? '', ebitdaActual: r?.ebitdaActual ?? '',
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
          salesTarget: numOrNull(form.salesTarget), salesActual: numOrNull(form.salesActual),
          ebitdaTarget: numOrNull(form.ebitdaTarget), ebitdaActual: numOrNull(form.ebitdaActual),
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
  const sp = ratio(String(form.salesActual ?? ''), String(form.salesTarget ?? ''));
  const ep = ratio(String(form.ebitdaActual ?? ''), String(form.ebitdaTarget ?? ''));

  const companies: any[] = data?.companies ?? [];
  const count = (s: string) => companies.filter((c) => c.record?.status === s).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-xs text-slate-500">Reporting month</label>
        <input type="month" className="input" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        <span className="badge bg-blue-100 text-blue-700">Confidential · amounts visible to finance only</span>
        <div className="flex-1" />
        {can.enter && (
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
              ['Companies', companies.length],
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
            Enter each company&apos;s monthly Sales and EBITDA target and actual. Targets can be saved before the actuals arrive.
            Only <b>published</b> months count towards a scorecard, and a company group is entered as its own reporting scope
            (it is not the sum of its subsidiaries).
          </div>

          <div className="card table-scroll">
            <table className="w-full min-w-[900px]">
              <thead className="bg-slate-50">
                <tr>
                  {['Company', 'Sales target', 'Sales actual', 'Sales %', 'EBITDA target', 'EBITDA actual', 'EBITDA %', 'Status', ''].map((h) => (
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
                          {c.record?.status === 'SUBMITTED' ? (can.approve ? 'Review' : 'View') : c.record?.status === 'PUBLISHED' ? (can.enter ? 'View / revise' : 'View') : can.enter ? 'Enter' : 'View'}
                        </button>
                      </td>
                    </tr>
                  );
                })}
                {companies.length === 0 && <tr><td colSpan={9} className="table-td text-center text-slate-400">No active companies yet - add them on the Companies page.</td></tr>}
              </tbody>
            </table>
          </div>

          <div>
            <h3 className="font-semibold text-slate-700 mb-2 text-sm">Quarter-to-date coverage · {data.quarter}</h3>
            <div className="card table-scroll">
              <table className="w-full min-w-[600px]">
                <thead className="bg-slate-50"><tr>{['Company', 'Months published', 'Sales achievement', 'EBITDA achievement', 'Status'].map((h) => <th key={h} className="table-th">{h}</th>)}</tr></thead>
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
              Quarterly achievement = sum of published monthly actuals ÷ sum of their matching targets. Monthly percentages are never averaged.
            </p>
          </div>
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
              return (
                <div className="grid grid-cols-2 gap-3">
                  {f('salesTarget', 'Sales target')}{f('salesActual', 'Sales actual')}
                  {f('ebitdaTarget', 'EBITDA target')}{f('ebitdaActual', 'EBITDA actual')}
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
                  <button className="btn-secondary" disabled={busy} onClick={() => save(false)}>Save draft / targets</button>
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
                <p className="text-[11px] text-slate-400">Rows load as drafts and still need to be submitted and approved. Blank cells keep the value already saved.</p>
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
