'use client';

import { useEffect, useMemo, useState } from 'react';
import { api, fmt } from '@/lib/clientApi';
import { fmtDay, monthName } from '@/lib/dates';

/** One id per opened window: the server acts on it once, however often it is sent. */
function newRequestId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

const MIN_COMMENT = 3;
const MAX_FILES = 5;

function Modal({
  title,
  onClose,
  busy,
  wide,
  children,
  footer,
}: {
  title: string;
  onClose: () => void;
  busy: boolean;
  wide?: boolean;
  children: React.ReactNode;
  footer: React.ReactNode;
}) {
  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [busy, onClose]);
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" role="dialog" aria-modal="true" aria-label={title}>
      <div className={`card w-full ${wide ? 'sm:max-w-2xl' : 'sm:max-w-lg'} max-h-[92vh] flex flex-col rounded-b-none sm:rounded-lg`}>
        <div className="flex items-center gap-2 px-5 py-3.5 border-b border-slate-200">
          <h3 className="flex-1 font-bold text-slate-800">{title}</h3>
          <button type="button" className="text-slate-400 hover:text-slate-700 text-lg leading-none" onClick={onClose} disabled={busy} title="Close">✕</button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">{children}</div>
        <div className="flex gap-2 justify-end px-5 py-3 border-t border-slate-200">{footer}</div>
      </div>
    </div>
  );
}

function Facts({ items }: { items: [string, React.ReactNode][] }) {
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-2.5 rounded-md bg-slate-50 border border-slate-200 px-3.5 py-3">
      {items.map(([label, value]) => (
        <div key={label} className="min-w-0">
          <dt className="text-[11px] text-slate-500">{label}</dt>
          <dd className="text-[13.5px] font-semibold text-slate-800 break-words">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function ErrorBox({ text }: { text: string }) {
  if (!text) return null;
  return <div role="alert" className="rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">{text}</div>;
}

/** Correcting one submitted result: both values and a mandatory reason. */
export function EditKpiDialog({
  row,
  profile,
  isOwner,
  onClose,
  onSaved,
}: {
  row: any;
  profile: any;
  isOwner: boolean;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const sub = row.submission;
  const [actual, setActual] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState<string>(sub.comment ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const value = Number(actual);
  const valid = actual.trim() !== '' && Number.isFinite(value);
  const valueChanged = valid && value !== sub.actualResult;
  const noteChanged = isOwner && note !== (sub.comment ?? '');
  const ready = (valueChanged || noteChanged) && (actual.trim() === '' || valid) && reason.trim().length >= MIN_COMMENT;

  async function save() {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api(`/api/submissions/${sub.id}`, {
        method: 'PATCH',
        body: {
          ...(valueChanged ? { actualResult: value } : {}),
          ...(noteChanged ? { comment: note } : {}),
          ...(!valueChanged && !noteChanged ? {} : { reason: reason.trim() }),
        },
      });
      onSaved(
        res.open
          ? `${res.kpiCode} saved. It is still open - press Resubmit when the correction is complete.`
          : `${res.kpiCode} updated. Your reason is shown to the approvers.`
      );
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <Modal
      title="Edit KPI Submission"
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" disabled={busy || !ready} onClick={save}>{busy ? 'Saving…' : 'Save Changes'}</button>
        </>
      }
    >
      <Facts
        items={[
          ['Employee Name', profile.fullName],
          ['Employee ID', profile.employeeId],
          ['KPI Code', row.kpi.code],
          ['KPI Name', row.kpi.name],
        ]}
      />
      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="label">Original Actual Value</label>
          <div className="input w-full bg-slate-50 text-slate-600">{fmt(sub.actualResult)}</div>
        </div>
        <div>
          <label className="label" htmlFor="edit-actual">Updated Actual Value</label>
          <input
            id="edit-actual"
            type="number"
            step="any"
            inputMode="decimal"
            className="input w-full"
            value={actual}
            onChange={(e) => setActual(e.target.value)}
            autoFocus
          />
        </div>
      </div>
      <div>
        <label className="label" htmlFor="edit-reason">Reason for Editing <span className="text-red-600">*</span></label>
        <textarea
          id="edit-reason"
          className="input w-full"
          rows={3}
          maxLength={1000}
          placeholder="Explain why the value is changed. The approvers who come after you will see this."
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      {isOwner && (
        <div>
          <label className="label" htmlFor="edit-note">Your note on this KPI (optional)</label>
          <textarea id="edit-note" className="input w-full" rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>
      )}
      <ErrorBox text={error} />
    </Modal>
  );
}

/**
 * Rejecting one or several KPIs of one employee: a mandatory comment for each,
 * under that KPI's code and name. Nothing happens until Confirm Rejection, and
 * that stays disabled until every KPI has its own comment.
 */
export function RejectKpisDialog({
  rows,
  profile,
  month,
  onClose,
  onDone,
}: {
  rows: any[];
  profile: any;
  month: string;
  onClose: () => void;
  onDone: (msg: { kind: 'ok' | 'err'; text: string }) => void;
}) {
  const [requestId] = useState(newRequestId);
  const [comments, setComments] = useState<Record<string, string>>({});
  const [files, setFiles] = useState<Record<string, File[]>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const written = rows.filter((r) => (comments[r.submission.id] ?? '').trim().length >= MIN_COMMENT).length;
  const ready = written === rows.length;
  const single = rows.length === 1;

  async function confirmRejection() {
    if (!ready || busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api('/api/submissions/reject', {
        body: { requestId, items: rows.map((r) => ({ id: r.submission.id, comment: comments[r.submission.id].trim() })) },
      });
      const problems: string[] = [];
      for (const r of rows) {
        for (const file of files[r.submission.id] ?? []) {
          const form = new FormData();
          form.append('file', file);
          form.append('kpiAssignmentId', r.assignmentId);
          form.append('month', month);
          form.append('kind', 'REVIEW');
          try {
            await api('/api/attachments', { form });
          } catch (e: any) {
            problems.push(`${r.kpi.code}/${file.name}: ${e.message}`);
          }
        }
      }
      const undelivered = (res.notices ?? []).some((n: any) => n.status !== 'SENT');
      onDone({
        kind: undelivered || problems.length ? 'err' : 'ok',
        text: `${res.message}${problems.length ? ` Attachment problems: ${problems.join(' · ')}` : ''}`,
      });
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <Modal
      title={single ? 'Reject KPI Submission' : `Reject ${rows.length} KPI Submissions`}
      onClose={onClose}
      busy={busy}
      wide={!single}
      footer={
        <>
          {!single && <span className="flex-1 self-center text-[12px] text-slate-500">{written} of {rows.length} comments written</span>}
          <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn-danger" disabled={busy || !ready} onClick={confirmRejection}>
            {busy ? 'Rejecting…' : 'Confirm Rejection'}
          </button>
        </>
      }
    >
      <Facts
        items={[
          ['Employee Name', profile.fullName],
          ['Employee ID', profile.employeeId],
          ...(single ? ([['KPI Code', rows[0].kpi.code], ['KPI Name', rows[0].kpi.name]] as [string, React.ReactNode][]) : []),
        ]}
      />
      {rows.map((r, i) => {
        const id = r.submission.id;
        return (
          <div key={id} className={single ? '' : 'rounded-md border border-slate-200 px-3.5 py-3'}>
            {!single && (
              <div className="mb-2 text-[13.5px] text-slate-800">
                <span className="font-mono font-semibold text-brand-700">{r.kpi.code}</span> <span className="font-semibold">{r.kpi.name}</span>
              </div>
            )}
            <label className="label" htmlFor={`reject-${id}`}>Rejection Reason <span className="text-red-600">*</span></label>
            <textarea
              id={`reject-${id}`}
              className="input w-full"
              rows={single ? 4 : 2}
              maxLength={2000}
              autoFocus={i === 0}
              placeholder={`What has to be corrected in ${r.kpi.code}?`}
              value={comments[id] ?? ''}
              onChange={(e) => setComments((p) => ({ ...p, [id]: e.target.value }))}
            />
            <label className="mt-1.5 inline-flex items-center gap-1.5 text-[12px] text-brand-600 hover:underline cursor-pointer">
              📎 {(files[id] ?? []).length > 0 ? files[id].map((f) => f.name).join(', ') : 'Attach a file (optional)'}
              <input
                type="file"
                multiple
                className="hidden"
                onChange={(e) => {
                  const chosen = Array.from(e.target.files ?? []).slice(0, MAX_FILES);
                  setFiles((p) => ({ ...p, [id]: chosen }));
                }}
              />
            </label>
          </div>
        );
      })}
      <p className="text-[12px] text-slate-500">
        {single ? 'This KPI' : 'Only these KPIs'} will be reopened for correction and {single ? 'its' : 'their'} approval cycle starts again when resubmitted.
        The dates and comments recorded so far stay in the history.
      </p>
      <ErrorBox text={error} />
    </Modal>
  );
}

/**
 * HR acknowledgement of approved results - of one employee, or of everyone
 * eligible in a department at once. Shows exactly what will be acknowledged
 * before anything is recorded.
 */
export function AcknowledgeDialog({
  month,
  employee,
  departments,
  initialDepartmentId,
  onClose,
  onDone,
}: {
  month: string;
  employee?: { id: string; fullName: string; employeeId: string };
  departments?: { id: string; name: string }[];
  initialDepartmentId?: string;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [departmentId, setDepartmentId] = useState(initialDepartmentId ?? '');
  const [info, setInfo] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const query = employee ? `employeeProfileId=${employee.id}` : departmentId ? `departmentId=${departmentId}` : '';

  useEffect(() => {
    setInfo(null);
    setError('');
    if (!query) return;
    let stale = false;
    api(`/api/acknowledgements?month=${month}&${query}`)
      .then((r) => !stale && setInfo(r))
      .catch((e) => !stale && setError(e.message));
    return () => {
      stale = true;
    };
  }, [month, query]);

  const people = useMemo(() => (info?.employees ?? []).filter((p: any) => p.eligible.length > 0), [info]);

  async function acknowledge() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await api('/api/acknowledgements', { body: { month, ...(employee ? { employeeProfileId: employee.id } : { departmentId }) } });
      const who = employee ? employee.fullName : `${res.employees} employee${res.employees === 1 ? '' : 's'}`;
      onDone(`${res.kpis} KPI${res.kpis === 1 ? '' : 's'} of ${who} acknowledged by ${res.byName}.`);
    } catch (e: any) {
      setError(e.message);
      setBusy(false);
    }
  }

  return (
    <Modal
      title={employee ? 'HR Acknowledgement' : 'HR Acknowledgement by Department'}
      onClose={onClose}
      busy={busy}
      footer={
        <>
          <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="button" className="btn-primary" disabled={busy || !info?.eligible} onClick={acknowledge}>
            {busy ? 'Saving…' : info?.eligible ? `Acknowledge ${info.eligible} KPI${info.eligible === 1 ? '' : 's'}` : 'Acknowledge'}
          </button>
        </>
      }
    >
      {employee ? (
        <Facts items={[['Employee Name', employee.fullName], ['Employee ID', employee.employeeId], ['Period', monthName(month)]]} />
      ) : (
        <div>
          <label className="label" htmlFor="ack-dept">Department · {monthName(month)}</label>
          <select id="ack-dept" className="input w-full" value={departmentId} disabled={busy} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">Choose a department…</option>
            {(departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </select>
        </div>
      )}
      {query && !info && !error && <div className="text-sm text-slate-400 text-center py-4">Loading…</div>}
      {info && (
        <>
          <p className="text-[13px] text-slate-700">
            {info.eligible > 0 ? (
              <><b>{info.eligible} approved KPI{info.eligible === 1 ? '' : 's'}</b>{employee ? '' : <> of <b>{people.length} employee{people.length === 1 ? '' : 's'}</b></>} will be acknowledged under your name with today&apos;s date.</>
            ) : (
              'Nothing to acknowledge right now.'
            )}
            {info.acknowledged > 0 && ` ${info.acknowledged} already acknowledged - left as they are.`}
            {info.pending > 0 && ` ${info.pending} not approved by Compliance yet - left out.`}
          </p>
          {people.length > 0 && (
            <ul className="rounded-md border border-slate-200 divide-y divide-slate-100 max-h-64 overflow-y-auto">
              {people.map((p: any) => (
                <li key={p.profileId} className="px-3 py-2 text-[12.5px]">
                  {!employee && <div className="font-medium text-slate-800">{p.fullName} <span className="text-slate-400 font-normal">{p.employeeId}</span></div>}
                  <div className="text-slate-500 font-mono text-[11.5px]">{p.eligible.join(', ')}</div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <ErrorBox text={error} />
    </Modal>
  );
}

const SHORT: Record<string, string> = {
  SUBMISSION: 'Submitted',
  LINE_MANAGER: 'Line manager',
  DEPARTMENT_MANAGER: 'Department manager',
  COMPLIANCE: 'Compliance',
  HR_ACKNOWLEDGEMENT: 'HR',
};

function stageText(s: any): string {
  if (s.status === 'DONE') return fmtDay(s.date) ?? 'Not recorded';
  if (s.status === 'NOT_APPLICABLE') return 'Not Applicable';
  if (s.status === 'NOT_RECORDED') return 'Not recorded';
  return s.status === 'CURRENT' ? 'Pending' : '—';
}

/** The five dates of the current cycle on one line, on the KPI itself. */
export function StageDates({ row }: { row: any }) {
  if (!row.submission || row.submission.submissionStatus === 'DRAFT') return null;
  return (
    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] text-slate-500">
      {row.stages.map((s: any) => (
        <span key={s.key} title={[s.name, s.note].filter(Boolean).join(' - ') || undefined}>
          {SHORT[s.key]}: <b className={`font-medium ${s.status === 'DONE' ? 'text-slate-700' : 'text-slate-400'}`}>{stageText(s)}</b>
          {s.status === 'DONE' && s.name && <span className="text-slate-400"> · {s.name}{s.onBehalf ? ' (on behalf)' : ''}</span>}
        </span>
      ))}
    </div>
  );
}

/** Everything on record for one KPI: the current cycle's stages, then all steps by cycle. */
export function KpiRecord({ row }: { row: any }) {
  const cycles: any[] = row.history ?? [];
  if (cycles.length === 0) return null;
  const several = cycles.length > 1;
  return (
    <div className="md:col-span-2 space-y-2">
      <div className="font-semibold">Approval history</div>
      {cycles.map((c) => (
        <div key={c.cycle} className={`rounded-md border px-3 py-2 ${c.current ? 'border-brand-100 bg-white' : 'border-slate-200 bg-slate-50'}`}>
          {several && (
            <div className="text-[11px] uppercase tracking-wide text-slate-400 mb-1">
              {c.current ? 'Current cycle' : `Previous cycle ${c.cycle}`}
            </div>
          )}
          <ul className="space-y-1">
            {c.lines.map((l: any) => (
              <li key={l.id} className="text-[12px] leading-snug">
                <span className={`font-medium ${l.kind === 'REJECTION' ? 'text-red-700' : l.kind === 'EDIT' ? 'text-amber-700' : 'text-slate-700'} ${l.undone ? 'line-through' : ''}`}>{l.label}</span>
                {l.notApplicable ? (
                  <span className="text-slate-400"> · Not Applicable</span>
                ) : (
                  <>
                    <span className="text-slate-700"> · {l.name ?? 'Name not recorded'}{l.role ? ` (${l.role})` : ''}{l.onBehalf && l.kind === 'STAGE' ? ' on behalf of the employee' : ''}</span>
                    <span className="text-slate-500"> · {fmtDay(l.date) ?? 'Date not recorded'}</span>
                  </>
                )}
                {l.kind === 'EDIT' && l.previousValue !== null && l.newValue !== null && l.previousValue !== l.newValue && (
                  <span className="text-slate-700"> · {fmt(l.previousValue)} → {fmt(l.newValue)}</span>
                )}
                {l.comment && <span className="block text-slate-500 whitespace-pre-wrap">{l.comment}</span>}
                {l.undone && (
                  <span className="block text-slate-400">
                    Undone{l.undone.byName ? ` by ${l.undone.byName}` : ''}{l.undone.date ? ` on ${fmtDay(l.undone.date)}` : ''}{l.undone.note ? ` - ${l.undone.note}` : ''}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

const NOTICE_TEXT: Record<string, { label: string; cls: string }> = {
  SENT: { label: 'Sent', cls: 'bg-emerald-100 text-emerald-700' },
  SENDING: { label: 'Sending', cls: 'bg-slate-100 text-slate-600' },
  PENDING: { label: 'Not sent yet', cls: 'bg-amber-100 text-amber-700' },
  FAILED: { label: 'Failed', cls: 'bg-red-100 text-red-700' },
  NOT_SENT: { label: 'Not sent', cls: 'bg-red-100 text-red-700' },
};

/** Rejection emails of the month and whether they were delivered; an unsent one can be sent again. */
export function RejectionEmails({ notices, onMessage }: { notices: any[]; onMessage: (m: { kind: 'ok' | 'err'; text: string }) => void }) {
  const [busy, setBusy] = useState('');
  const [result, setResult] = useState<Record<string, any>>({});
  if (!notices?.length) return null;
  async function send(id: string) {
    setBusy(id);
    try {
      const res = await api(`/api/rejection-notices/${id}/send`, { body: {} });
      setResult((p) => ({ ...p, [id]: { ...res.notice, canSend: res.notice.status !== 'SENT', sentAt: res.notice.sentAt } }));
      onMessage({ kind: res.ok ? 'ok' : 'err', text: res.message });
    } catch (e: any) {
      onMessage({ kind: 'err', text: e.message });
    } finally {
      setBusy('');
    }
  }
  return (
    <details className="mt-1.5 text-[11.5px] text-slate-500">
      <summary className="cursor-pointer">Rejection emails ({notices.length})</summary>
      <ul className="mt-1 space-y-1">
        {notices.map((x) => {
          const n = { ...x, ...(result[x.id] ?? {}) };
          const t = NOTICE_TEXT[n.status] ?? NOTICE_TEXT.PENDING;
          return (
            <li key={n.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
              <span className={`badge ${t.cls}`}>{t.label}</span>
              <span>
                {n.kpiCodes.join(', ')} · {fmtDay(n.rejectedOn)}
                {n.recipients.length > 0 && ` · to ${n.recipients.map((r: any) => r.name).join(' and ')}`}
                {n.error && ` · ${n.error}`}
              </span>
              {n.canSend && (
                <button type="button" className="text-brand-600 hover:underline" disabled={busy === n.id} onClick={() => send(n.id)}>
                  {busy === n.id ? 'Sending…' : 'Send again'}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </details>
  );
}
