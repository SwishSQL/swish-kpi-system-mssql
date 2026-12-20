'use client';

/**
 * The approval chain of one employee-month on the Submissions screen:
 * Employee -> Line Manager -> Department Manager -> Compliance -> (HR
 * acknowledgement, not part of the current workflow). Built server-side by
 * buildSubmissionLifecycle() in src/lib/submissionLifecycle.ts from records
 * that already exist. Display only - no action lives here.
 */

const fmtDate = (iso: string | null) =>
  iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null;

const STATUS_STYLE: Record<string, { box: string; badge: string }> = {
  DONE: { box: 'border-emerald-200 bg-emerald-50/50', badge: 'bg-emerald-100 text-emerald-700' },
  CURRENT: { box: 'border-indigo-300 bg-indigo-50/60 ring-1 ring-indigo-200', badge: 'bg-indigo-100 text-indigo-700' },
  RETURNED: { box: 'border-red-300 bg-red-50/60 ring-1 ring-red-200', badge: 'bg-red-100 text-red-700' },
  WAITING: { box: 'border-slate-200 bg-white', badge: 'bg-slate-100 text-slate-500' },
  SKIPPED: { box: 'border-slate-200 bg-slate-50', badge: 'bg-slate-100 text-slate-500' },
  NOT_IN_WORKFLOW: { box: 'border-dashed border-slate-300 bg-white', badge: 'bg-slate-50 text-slate-400' },
};

export default function SubmissionLifecycle({ workflow }: { workflow: any }) {
  if (!workflow?.stages) return null;
  return (
    <div className="mt-2">
      <div className="grid gap-1.5 sm:grid-cols-5">
        {workflow.stages.map((s: any, i: number) => {
          const st = STATUS_STYLE[s.status] ?? STATUS_STYLE.WAITING;
          const when = fmtDate(s.at);
          const deadline = fmtDate(s.deadline);
          return (
            <div key={s.key} className={`rounded-md border px-2 py-1.5 text-[11px] leading-snug ${st.box}`}>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[9.5px] uppercase tracking-wide text-slate-400">Stage {i + 1}</span>
                {s.overdue && <span className="badge !px-1.5 !py-0 bg-red-100 text-red-700">Overdue</span>}
                {s.late && <span className="badge !px-1.5 !py-0 bg-amber-100 text-amber-700">After deadline</span>}
              </div>
              <div className="font-semibold text-slate-700">{s.label}</div>
              <span className={`badge !px-1.5 !py-0 mt-0.5 ${st.badge}`}>{s.statusLabel}</span>
              {s.status !== 'NOT_IN_WORKFLOW' && (
                <div className={`mt-1 truncate ${s.responsibleKnown ? 'text-slate-600' : 'text-slate-400'}`} title={s.responsible}>
                  {s.responsible}
                </div>
              )}
              {when && (
                <div className="text-slate-500">
                  {s.status === 'RETURNED' ? 'Returned' : s.key === 'EMPLOYEE' ? 'Submitted' : 'Signed off'} {when}
                </div>
              )}
              {s.ageingDays !== null && s.ageingDays !== undefined && (
                <div className="text-slate-500">
                  {s.status === 'DONE'
                    ? `Took ${s.ageingDays} day${s.ageingDays === 1 ? '' : 's'}`
                    : s.key === 'EMPLOYEE' && s.status === 'CURRENT'
                      ? `Open ${s.ageingDays} day${s.ageingDays === 1 ? '' : 's'}`
                      : `Waiting ${s.ageingDays} day${s.ageingDays === 1 ? '' : 's'}`}
                </div>
              )}
              {deadline && <div className={s.overdue ? 'text-red-600' : 'text-slate-400'}>Deadline {deadline}</div>}
              {s.note && <div className="mt-0.5 text-[10px] text-slate-400">{s.note}</div>}
            </div>
          );
        })}
      </div>
      <div className="mt-1 text-[11px] text-slate-400">
        {workflow.lastReminderAt
          ? `Last submission reminder to this department: ${new Date(workflow.lastReminderAt).toLocaleString()}`
          : 'No submission reminder sent to this department for this month.'}
        {' · '}Stage deadlines show only where the period has them.
      </div>
    </div>
  );
}
