'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/clientApi';

export const fmtWhen = (d: string | Date) =>
  new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function Overlay({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div
        className="bg-white w-full sm:max-w-2xl rounded-t-xl sm:rounded-xl shadow-xl max-h-[92vh] overflow-y-auto"
        onClick={(e) => e.stopPropagation()}
      >
        {children}
      </div>
    </div>
  );
}

function Row({ label, value, cls = '' }: { label: string; value: React.ReactNode; cls?: string }) {
  return (
    <div className="flex justify-between gap-4 py-1.5 border-b border-slate-100 text-[13px]">
      <span className="text-slate-500">{label}</span>
      <span className={`text-right font-medium text-slate-800 ${cls}`}>{value}</span>
    </div>
  );
}

/**
 * One department: confirm (department, recipient, period, pending), optional
 * email preview, then send. Everything shown is read fresh from the server
 * when the dialog opens.
 */
export function DepartmentReminderDialog({
  month,
  departmentId,
  onClose,
  onSent,
}: {
  month: string;
  departmentId: string;
  onClose: () => void;
  onSent: (msg: string) => void;
}) {
  const [info, setInfo] = useState<any>(null);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/api/reminders', { body: { action: 'preview', month, departmentId } })
      .then(setInfo)
      .catch((e) => setError(e.message));
  }, [month, departmentId]);

  async function send() {
    setBusy(true);
    setError('');
    try {
      const res = await api('/api/reminders', {
        body: { action: 'send', month, departmentId, force: !!info?.sentRecently },
      });
      onSent(`✔ Reminder sent to ${res.recipient.name} (${res.recipient.email}) for ${res.pendingCount} pending employee${res.pendingCount === 1 ? '' : 's'} in ${res.departmentName}.`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  const blocked = info?.blockedReason || (info && !info.mailEnabled ? 'Email is not set up on this server yet.' : '');

  return (
    <Overlay onClose={() => !busy && onClose()}>
      <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200">
        <h3 className="font-semibold text-slate-800">Confirm Submission Reminder</h3>
        <button className="text-slate-400 hover:text-slate-700 text-lg leading-none" onClick={onClose} disabled={busy}>
          ✕
        </button>
      </div>
      <div className="px-5 py-4">
        {!info && !error && <div className="text-sm text-slate-400">Checking the latest submissions…</div>}
        {info && (
          <>
            <Row label="Department" value={info.departmentName} />
            <Row label="Recipient" value={info.recipient ? `${info.recipient.name} · ${info.recipient.email}` : 'Department manager not available'} cls={info.recipient ? '' : 'text-red-600'} />
            <Row label="Reporting period" value={info.period} />
            <Row
              label="Pending employees"
              value={`${info.pendingCount} of ${info.eligible} (${info.rate}% submitted)`}
              cls={info.pendingCount > 0 ? 'text-amber-700' : ''}
            />
            {info.lastSentAt && <Row label="Last reminder" value={fmtWhen(info.lastSentAt)} />}
            <p className="text-[13px] text-slate-600 mt-3">
              The reminder will include the list of employees who have not completed their KPI submissions.
            </p>
            {info.sentRecently && !blocked && (
              <div className="mt-3 text-[13px] rounded-md bg-amber-50 border border-amber-200 text-amber-800 px-3 py-2">
                A reminder for this department was already sent {fmtWhen(info.lastSentAt)}. Sending again will email the manager a second time.
              </div>
            )}
            {blocked && (
              <div className="mt-3 text-[13px] rounded-md bg-slate-50 border border-slate-200 text-slate-700 px-3 py-2">{blocked}</div>
            )}
            {preview && (
              <iframe
                title="Email preview"
                className="mt-3 w-full h-[520px] rounded-md border border-slate-200"
                sandbox=""
                srcDoc={info.html}
              />
            )}
          </>
        )}
        {error && <div className="mt-3 text-[13px] rounded-md bg-red-50 border border-red-200 text-red-700 px-3 py-2">{error}</div>}
      </div>
      <div className="flex flex-wrap gap-2 justify-end px-5 py-3 border-t border-slate-200">
        <button className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        {info && (
          <button className="btn-secondary" onClick={() => setPreview((v) => !v)} disabled={busy}>
            {preview ? 'Hide preview' : 'Preview Email'}
          </button>
        )}
        <button className="btn-primary" onClick={send} disabled={busy || !info || !!blocked}>
          {busy ? 'Sending…' : info?.sentRecently ? 'Send again' : 'Send Reminder'}
        </button>
      </div>
    </Overlay>
  );
}

/** Every department with someone pending: the plan first, then one email per department manager. */
export function AllRemindersDialog({
  month,
  onClose,
  onSent,
}: {
  month: string;
  onClose: () => void;
  onSent: (msg: string) => void;
}) {
  const [plan, setPlan] = useState<any>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api('/api/reminders', { body: { action: 'plan_all', month } })
      .then(setPlan)
      .catch((e) => setError(e.message));
  }, [month]);

  async function send() {
    setBusy(true);
    setError('');
    try {
      const res = await api('/api/reminders', { body: { action: 'send_all', month } });
      const failed = res.failed.length ? ` ${res.failed.length} failed: ${res.failed.map((f: any) => `${f.departmentName} (${f.error})`).join('; ')}.` : '';
      onSent(`${res.failed.length ? '' : '✔ '}Sent ${res.sent} reminder${res.sent === 1 ? '' : 's'}.${failed}${res.skipped.length ? ` ${res.skipped.length} department(s) skipped.` : ''}`);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Overlay onClose={() => !busy && onClose()}>
      <div className="flex items-center justify-between px-5 py-3 border-b border-slate-200">
        <h3 className="font-semibold text-slate-800">Send All Reminders · {month}</h3>
        <button className="text-slate-400 hover:text-slate-700 text-lg leading-none" onClick={onClose} disabled={busy}>
          ✕
        </button>
      </div>
      <div className="px-5 py-4 space-y-3">
        {!plan && !error && <div className="text-sm text-slate-400">Checking the latest submissions…</div>}
        {plan && (
          <>
            <div>
              <div className="text-[12px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                Will be emailed · {plan.toSend.length}
              </div>
              {plan.toSend.length === 0 && <div className="text-[13px] text-slate-500">No department has anyone pending with a manager to email.</div>}
              {plan.toSend.map((d: any) => (
                <Row
                  key={d.departmentId}
                  label={d.departmentName}
                  value={
                    <>
                      {d.recipient.name} · {d.pendingCount} pending
                      {d.sentRecently && <span className="ml-1 text-amber-700">(reminded {fmtWhen(d.lastSentAt)})</span>}
                    </>
                  }
                />
              ))}
            </div>
            {plan.skipped.length > 0 && (
              <div>
                <div className="text-[12px] font-semibold uppercase tracking-wide text-slate-500 mb-1">Skipped · {plan.skipped.length}</div>
                {plan.skipped.map((d: any) => (
                  <Row key={d.departmentId} label={d.departmentName} value={d.blockedReason} cls="text-slate-500 font-normal" />
                ))}
              </div>
            )}
            <p className="text-[12px] text-slate-500">Departments where everyone has completed their submission are left out automatically.</p>
            {!plan.mailEnabled && (
              <div className="text-[13px] rounded-md bg-slate-50 border border-slate-200 text-slate-700 px-3 py-2">Email is not set up on this server yet.</div>
            )}
          </>
        )}
        {error && <div className="text-[13px] rounded-md bg-red-50 border border-red-200 text-red-700 px-3 py-2">{error}</div>}
      </div>
      <div className="flex gap-2 justify-end px-5 py-3 border-t border-slate-200">
        <button className="btn-secondary" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="btn-primary" onClick={send} disabled={busy || !plan || !plan.mailEnabled || plan.toSend.length === 0}>
          {busy ? 'Sending…' : `Send ${plan?.toSend.length ?? ''} Reminder${plan?.toSend.length === 1 ? '' : 's'}`}
        </button>
      </div>
    </Overlay>
  );
}
