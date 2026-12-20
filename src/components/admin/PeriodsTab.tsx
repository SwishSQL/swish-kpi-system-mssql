'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, monthKeyNow } from '@/lib/clientApi';
import {
  EDITABLE_DEADLINES,
  SCHEDULE_STEPS,
  STATUS_LABEL,
  fromDateInput,
  isOverdue,
  nextDeadline,
  scheduleWarnings,
  toDateInput,
  type PeriodDateKey,
} from '@/lib/periodSchedule';

const STATUS_BADGE: Record<string, string> = {
  OPEN: 'bg-emerald-100 text-emerald-700',
  CLOSED: 'bg-amber-100 text-amber-700',
  LOCKED: 'bg-slate-200 text-slate-600',
};

const MONTH_NAMES = Array.from({ length: 12 }, (_, i) =>
  new Date(Date.UTC(2000, i, 1)).toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })
);

type DeadlineKey = (typeof EDITABLE_DEADLINES)[number]['key'];
type DeadlineDraft = Record<DeadlineKey, string>;

const emptyDraft = (): DeadlineDraft => ({
  deadlineAt: '',
  gracePeriodEndsAt: '',
  lineManagerDeadlineAt: '',
  departmentManagerDeadlineAt: '',
  complianceDeadlineAt: '',
});

function periodKey(p: { year: number; month: number }) {
  return `${p.year}-${String(p.month).padStart(2, '0')}`;
}

function periodName(p: { year: number; month: number }) {
  return `${MONTH_NAMES[p.month - 1]} ${p.year}`;
}

function fmtDate(v: string | null | undefined, withTime = false) {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return withTime
    ? d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

/** The draft as stored values, so the schedule warnings can read it like a period. */
function draftAsPeriod(status: string, d: DeadlineDraft) {
  const out: Record<string, string | null> = { status };
  for (const { key } of EDITABLE_DEADLINES) out[key] = fromDateInput(d[key]);
  return out as any;
}

export default function PeriodsTab() {
  const [periods, setPeriods] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const [ok, setOk] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [form, setForm] = useState<{ month: number; year: number } & DeadlineDraft>({
    month: new Date().getMonth() + 1,
    year: new Date().getFullYear(),
    ...emptyDraft(),
  });
  const [showStageDeadlines, setShowStageDeadlines] = useState(false);
  // The period whose schedule is being edited, with its working values.
  const [editing, setEditing] = useState<{ period: any; draft: DeadlineDraft; error: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api('/api/periods')
      .then((r) => { setPeriods(r.periods); setLoaded(true); })
      .catch((e) => setMsg(e.message));
  }, []);
  useEffect(load, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setMsg(''); setOk('');
    try {
      await api('/api/periods', {
        body: {
          month: Number(form.month),
          year: Number(form.year),
          deadlineAt: fromDateInput(form.deadlineAt),
          gracePeriodEndsAt: fromDateInput(form.gracePeriodEndsAt),
          lineManagerDeadlineAt: fromDateInput(form.lineManagerDeadlineAt),
          departmentManagerDeadlineAt: fromDateInput(form.departmentManagerDeadlineAt),
          complianceDeadlineAt: fromDateInput(form.complianceDeadlineAt),
        },
      });
      setOk(`✔ ${MONTH_NAMES[form.month - 1]} ${form.year} opened.`);
      setForm({ ...form, ...emptyDraft() });
      load();
    } catch (err: any) {
      setMsg(err.message);
    }
  }

  async function action(id: string, action: string) {
    setMsg(''); setOk('');
    try {
      await api(`/api/periods/${id}`, { method: 'PATCH', body: { action } });
      load();
    } catch (err: any) {
      setMsg(err.message);
    }
  }

  function openSchedule(p: any) {
    const draft = emptyDraft();
    for (const { key } of EDITABLE_DEADLINES) draft[key] = toDateInput(p[key]);
    setEditing({ period: p, draft, error: '' });
  }

  async function saveSchedule(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    // Only the dates that actually changed are sent, so the Audit Log shows
    // exactly what moved.
    const changes: Record<string, string | null> = {};
    for (const { key } of EDITABLE_DEADLINES) {
      if (editing.draft[key] !== toDateInput(editing.period[key])) changes[key] = fromDateInput(editing.draft[key]);
    }
    if (Object.keys(changes).length === 0) { setEditing(null); return; }
    setBusy(true);
    try {
      await api(`/api/periods/${editing.period.id}`, { method: 'PATCH', body: { action: 'update', ...changes } });
      setOk(`✔ Schedule for ${periodName(editing.period)} saved.`);
      setMsg('');
      setEditing(null);
      load();
    } catch (err: any) {
      setEditing({ ...editing, error: err.message });
    } finally {
      setBusy(false);
    }
  }

  const thisMonth = useMemo(() => periods.find((p) => periodKey(p) === monthKeyNow()) ?? null, [periods]);
  const openCount = periods.filter((p) => p.status === 'OPEN').length;
  const lockedCount = periods.filter((p) => p.status === 'LOCKED').length;
  const upcoming = useMemo(() => {
    // The soonest date still ahead in any open month.
    let best: { period: any; next: NonNullable<ReturnType<typeof nextDeadline>> } | null = null;
    for (const p of periods) {
      const n = nextDeadline(p);
      if (n && (!best || n.at < best.next.at)) best = { period: p, next: n };
    }
    return best;
  }, [periods]);
  const formWarnings = scheduleWarnings(draftAsPeriod('OPEN', form));

  const dateCell = (p: any, key: PeriodDateKey, withTime = false) => {
    const shown = fmtDate(p[key], withTime);
    if (!shown) return <span className="text-slate-400 italic">Not configured</span>;
    const late = isOverdue(p, key);
    return (
      <span className={late ? 'text-red-700' : ''} title={late ? 'This date has passed while the month is still open.' : undefined}>
        {shown}{late && <span className="badge bg-red-50 text-red-700 ml-1">passed</span>}
      </span>
    );
  };

  return (
    <div className="space-y-3">
      {msg && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{msg}</div>}
      {ok && <div className="text-sm px-3 py-2 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-700" onClick={() => setOk('')}>{ok}</div>}

      {/* At a glance */}
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="card p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">This month</div>
          {thisMonth ? (
            <>
              <div className="mt-1 flex items-center gap-2">
                <span className="font-semibold text-slate-800">{periodName(thisMonth)}</span>
                <span className={`badge ${STATUS_BADGE[thisMonth.status] ?? 'bg-slate-100 text-slate-600'}`}>{STATUS_LABEL[thisMonth.status] ?? thisMonth.status}</span>
              </div>
              <div className="text-[12px] text-slate-500 mt-0.5">
                Submission deadline: {fmtDate(thisMonth.deadlineAt) ?? 'not configured'}
              </div>
            </>
          ) : (
            <div className="mt-1 text-sm text-slate-500">{loaded ? 'Not opened yet.' : 'Loading…'}</div>
          )}
        </div>
        <div className="card p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Next date</div>
          {upcoming ? (
            <>
              <div className="mt-1 font-semibold text-slate-800">{upcoming.next.label}</div>
              <div className="text-[12px] text-slate-500 mt-0.5">
                {periodName(upcoming.period)} · {fmtDate(upcoming.next.at.toISOString())} ·{' '}
                {upcoming.next.days === 0 ? 'today' : upcoming.next.days === 1 ? 'tomorrow' : `in ${upcoming.next.days} days`}
              </div>
            </>
          ) : (
            <div className="mt-1 text-sm text-slate-500">No upcoming date set on an open month.</div>
          )}
        </div>
        <div className="card p-3">
          <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Months on record</div>
          <div className="mt-1 text-sm text-slate-700">
            <b>{openCount}</b> open · <b>{periods.length - openCount - lockedCount}</b> closed · <b>{lockedCount}</b> locked
          </div>
          <div className="text-[12px] text-slate-500 mt-0.5">Showing the latest {periods.length} month{periods.length === 1 ? '' : 's'}.</div>
        </div>
      </div>

      {/* How a month runs */}
      <div className="card p-3">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-2">How a submission month runs</div>
        <ol className="flex flex-wrap gap-1.5">
          {SCHEDULE_STEPS.map((s, i) => (
            <li
              key={s.label}
              className={`flex items-center gap-1.5 rounded-md border px-2 py-1 text-[12px] ${s.notInWorkflow ? 'border-dashed border-slate-200 text-slate-400' : 'border-slate-200 text-slate-600 bg-slate-50'}`}
              title={s.notInWorkflow ?? s.owner}
            >
              <span className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[10px] font-bold ${s.notInWorkflow ? 'bg-slate-100 text-slate-400' : 'bg-brand-100 text-brand-700'}`}>{i + 1}</span>
              <span>{s.label}</span>
              {s.notInWorkflow && <span className="italic">· not part of the current workflow</span>}
            </li>
          ))}
        </ol>
        <p className="text-[11.5px] text-slate-500 mt-2">
          Only the submission deadline and grace period decide whether results can still be entered. The approval
          deadlines are reference dates for reviewers and are flagged when passed; they never block an approval.
          Locking makes every result of the month read-only.
        </p>
      </div>

      <form onSubmit={create} className="card p-4 space-y-3">
        <div className="flex flex-wrap items-end gap-3">
          <div>
            <label className="label">Month</label>
            <select className="input" value={form.month} onChange={(e) => setForm({ ...form, month: Number(e.target.value) })}>
              {MONTH_NAMES.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
            </select>
          </div>
          <div><label className="label">Year</label><input className="input w-24" type="number" value={form.year} onChange={(e) => setForm({ ...form, year: Number(e.target.value) })} /></div>
          <div><label className="label">Submission deadline</label><input className="input" type="date" value={form.deadlineAt} onChange={(e) => setForm({ ...form, deadlineAt: e.target.value })} /></div>
          <div><label className="label">Grace until</label><input className="input" type="date" value={form.gracePeriodEndsAt} onChange={(e) => setForm({ ...form, gracePeriodEndsAt: e.target.value })} /></div>
          <button className="btn-primary">Open Month</button>
        </div>
        <button type="button" className="text-[12px] text-brand-600 hover:underline" onClick={() => setShowStageDeadlines((v) => !v)}>
          {showStageDeadlines ? '▾' : '▸'} Approval deadlines (optional)
        </button>
        {showStageDeadlines && (
          <div className="flex flex-wrap items-end gap-3">
            <div><label className="label">Line-manager approval</label><input className="input" type="date" value={form.lineManagerDeadlineAt} onChange={(e) => setForm({ ...form, lineManagerDeadlineAt: e.target.value })} /></div>
            <div><label className="label">Department-manager approval</label><input className="input" type="date" value={form.departmentManagerDeadlineAt} onChange={(e) => setForm({ ...form, departmentManagerDeadlineAt: e.target.value })} /></div>
            <div><label className="label">Compliance review</label><input className="input" type="date" value={form.complianceDeadlineAt} onChange={(e) => setForm({ ...form, complianceDeadlineAt: e.target.value })} /></div>
          </div>
        )}
        {formWarnings.length > 0 && (
          <ul className="text-[12px] text-amber-700 list-disc pl-5">{formWarnings.map((w) => <li key={w}>{w}</li>)}</ul>
        )}
      </form>

      {/* Mobile cards */}
      <div className="md:hidden space-y-2">
        {periods.map((p) => (
          <div key={p.id} className="card p-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="font-semibold text-sm text-slate-800">{periodName(p)}</div>
                <div className="text-[11px] text-slate-400 font-mono">{periodKey(p)}</div>
              </div>
              <span className={`badge ${STATUS_BADGE[p.status] ?? ''}`}>{STATUS_LABEL[p.status] ?? p.status}</span>
            </div>
            <div className="mt-2">
              {SCHEDULE_STEPS.map((s) => (
                <div key={s.label} className="field">
                  <span className="field-label">{s.label}</span>
                  <span className="field-value text-xs">
                    {s.key ? dateCell(p, s.key, s.key === 'lockedAt') : <span className="text-slate-400 italic">{s.notInWorkflow}</span>}
                  </span>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap gap-1.5 mt-2.5">
              <button className="btn-secondary btn-xs" onClick={() => openSchedule(p)}>Edit schedule</button>
              <PeriodActions p={p} onAction={action} />
            </div>
          </div>
        ))}
        {loaded && periods.length === 0 && <div className="card p-6 text-center text-sm text-slate-400">No submission months yet. Open one above.</div>}
      </div>

      {/* Desktop table */}
      <div className="hidden md:block card table-scroll">
        <table className="w-full min-w-[1100px]">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Period</th>
              <th className="table-th">Status</th>
              <th className="table-th">Opens</th>
              <th className="table-th">Submission deadline</th>
              <th className="table-th">Grace until</th>
              <th className="table-th">Approval deadlines</th>
              <th className="table-th">HR acknowledgement</th>
              <th className="table-th">Locked at</th>
              <th className="table-th">Actions</th>
            </tr>
          </thead>
          <tbody>
            {periods.map((p) => (
              <tr key={p.id} className="border-t border-slate-100 align-top">
                <td className="table-td">
                  <div className="font-semibold">{periodName(p)}</div>
                  <div className="text-[11px] text-slate-400 font-mono">{periodKey(p)}</div>
                </td>
                <td className="table-td"><span className={`badge ${STATUS_BADGE[p.status] ?? ''}`}>{STATUS_LABEL[p.status] ?? p.status}</span></td>
                <td className="table-td text-xs">{dateCell(p, 'opensAt')}</td>
                <td className="table-td text-xs">{dateCell(p, 'deadlineAt')}</td>
                <td className="table-td text-xs">{dateCell(p, 'gracePeriodEndsAt')}</td>
                <td className="table-td text-xs">
                  <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
                    <span className="text-slate-400">Line manager</span><span>{dateCell(p, 'lineManagerDeadlineAt')}</span>
                    <span className="text-slate-400">Dept. manager</span><span>{dateCell(p, 'departmentManagerDeadlineAt')}</span>
                    <span className="text-slate-400">Compliance</span><span>{dateCell(p, 'complianceDeadlineAt')}</span>
                  </div>
                </td>
                <td className="table-td text-xs text-slate-400 italic max-w-[130px]">Not part of the current workflow</td>
                <td className="table-td text-xs">{p.lockedAt ? fmtDate(p.lockedAt, true) : <span className="text-slate-400">—</span>}</td>
                <td className="table-td whitespace-nowrap">
                  <button className="btn-secondary btn-xs mr-1" onClick={() => openSchedule(p)}>Edit schedule</button>
                  <PeriodActions p={p} onAction={action} />
                </td>
              </tr>
            ))}
            {loaded && periods.length === 0 && (
              <tr><td colSpan={9} className="table-td text-center text-slate-400 py-8">No submission months yet. Open one above.</td></tr>
            )}
          </tbody>
        </table>
      </div>

      {editing && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && setEditing(null)}>
          <form
            onSubmit={saveSchedule}
            onClick={(e) => e.stopPropagation()}
            className="card w-full sm:max-w-lg p-5 space-y-3 rounded-b-none sm:rounded-lg max-h-[90vh] overflow-y-auto"
          >
            <div>
              <h3 className="font-bold text-slate-800">Schedule · {periodName(editing.period)}</h3>
              <p className="text-[12px] text-slate-500 mt-0.5">
                <span className={`badge ${STATUS_BADGE[editing.period.status] ?? ''} mr-1`}>{STATUS_LABEL[editing.period.status] ?? editing.period.status}</span>
                Opened {fmtDate(editing.period.opensAt) ?? '—'}
                {editing.period.lockedAt ? ` · locked ${fmtDate(editing.period.lockedAt, true)}` : ''}.
                Leave a date empty for “Not configured”.
              </p>
            </div>

            {EDITABLE_DEADLINES.map(({ key, label, hint }) => (
              <div key={key}>
                <label className="label">{label}</label>
                <div className="flex gap-2">
                  <input
                    className="input flex-1"
                    type="date"
                    value={editing.draft[key]}
                    onChange={(e) => setEditing({ ...editing, draft: { ...editing.draft, [key]: e.target.value } })}
                  />
                  {editing.draft[key] && (
                    <button type="button" className="btn-secondary btn-xs" onClick={() => setEditing({ ...editing, draft: { ...editing.draft, [key]: '' } })}>
                      Clear
                    </button>
                  )}
                </div>
                <p className="text-[11px] text-slate-400 mt-0.5">{hint}</p>
              </div>
            ))}

            <div className="text-[11.5px] text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
              HR acknowledgement: not part of the current workflow. Opening, closing, locking and reopening stay on the
              buttons in the list.
            </div>

            {(() => {
              const warnings = scheduleWarnings(draftAsPeriod(editing.period.status, editing.draft));
              return warnings.length > 0 ? (
                <ul className="text-[12px] text-amber-700 list-disc pl-5">{warnings.map((w) => <li key={w}>{w}</li>)}</ul>
              ) : null;
            })()}
            {editing.error && <div className="rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">{editing.error}</div>}

            <div className="flex gap-2 justify-end pt-1">
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Schedule'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

/** Open / Close / Lock / Reopen - unchanged from before. */
function PeriodActions({ p, onAction }: { p: any; onAction: (id: string, action: string) => void }) {
  return (
    <>
      {p.status !== 'OPEN' && <button className="btn-primary btn-xs mr-1" onClick={() => onAction(p.id, p.status === 'LOCKED' ? 'reopen' : 'open')}>{p.status === 'LOCKED' ? 'Reopen' : 'Open'}</button>}
      {p.status === 'OPEN' && <button className="btn-secondary btn-xs mr-1" onClick={() => onAction(p.id, 'close')}>Close</button>}
      {p.status !== 'LOCKED' && <button className="btn-danger btn-xs" onClick={() => confirm(`Lock ${p.year}-${p.month}? All submissions become read-only.`) && onAction(p.id, 'lock')}>Lock</button>}
    </>
  );
}
