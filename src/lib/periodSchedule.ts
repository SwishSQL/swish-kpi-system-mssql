/**
 * The schedule of a submission month as the Periods tab shows it. Pure and
 * browser-safe: no database, no server imports.
 *
 * Only the submission deadline and grace period gate anything (see
 * periodIsEditable in submissions.ts). The three approval-stage deadlines are
 * reference dates for reviewers - display and overdue flags only, they never
 * block an approval. There is no HR acknowledgement stage in the workflow.
 */

export type PeriodDateKey =
  | 'opensAt'
  | 'deadlineAt'
  | 'gracePeriodEndsAt'
  | 'lineManagerDeadlineAt'
  | 'departmentManagerDeadlineAt'
  | 'complianceDeadlineAt'
  | 'lockedAt';

export type PeriodLike = { status: string } & Partial<Record<PeriodDateKey, string | Date | null>>;

export interface ScheduleStep {
  key: PeriodDateKey | null;
  label: string;
  /** Who the date is for. */
  owner: string;
  /** Shown instead of a date when the step is not part of the workflow at all. */
  notInWorkflow?: string;
}

/** In the order a month runs through them. */
export const SCHEDULE_STEPS: ScheduleStep[] = [
  { key: 'opensAt', label: 'Opens', owner: 'Submission month' },
  { key: 'deadlineAt', label: 'Submission deadline', owner: 'Employees' },
  { key: 'gracePeriodEndsAt', label: 'Grace until', owner: 'Late entries' },
  { key: 'lineManagerDeadlineAt', label: 'Line-manager approval', owner: 'Direct managers' },
  { key: 'departmentManagerDeadlineAt', label: 'Department-manager approval', owner: 'Department managers' },
  { key: 'complianceDeadlineAt', label: 'Compliance review', owner: 'Compliance' },
  { key: null, label: 'HR acknowledgement', owner: 'HR', notInWorkflow: 'Not part of the current workflow' },
  { key: 'lockedAt', label: 'Locked', owner: 'Administrator' },
];

/** The dates an administrator sets in the schedule form (opening and locking happen through the actions). */
export const EDITABLE_DEADLINES: { key: Exclude<PeriodDateKey, 'opensAt' | 'lockedAt'>; label: string; hint: string }[] = [
  { key: 'deadlineAt', label: 'Submission deadline', hint: 'Employees record their results by this date.' },
  { key: 'gracePeriodEndsAt', label: 'Grace until', hint: 'Late entries are still accepted until this date.' },
  { key: 'lineManagerDeadlineAt', label: 'Line-manager approval deadline', hint: 'Reference date for direct managers; never blocks an approval.' },
  { key: 'departmentManagerDeadlineAt', label: 'Department-manager approval deadline', hint: 'Reference date for department managers; never blocks an approval.' },
  { key: 'complianceDeadlineAt', label: 'Compliance review deadline', hint: 'Reference date for Compliance; never blocks an approval.' },
];

export const STATUS_LABEL: Record<string, string> = { OPEN: 'Open', CLOSED: 'Closed', LOCKED: 'Locked' };

function asDate(v: string | Date | null | undefined): Date | null {
  if (!v) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** A stored date as the value of an <input type="date"> (local calendar day); '' when unset. */
export function toDateInput(v: string | Date | null | undefined): string {
  const d = asDate(v);
  if (!d) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** An <input type="date"> value as sent to the API: the end of that day, or null to clear. */
export function fromDateInput(v: string): string | null {
  return /^\d{4}-\d{2}-\d{2}$/.test(v) ? `${v}T23:59:59` : null;
}

/**
 * Dates that run out of order - kept as warnings, never refused: an
 * administrator may have a reason, and the server has never enforced an order.
 */
export function scheduleWarnings(p: PeriodLike): string[] {
  const d = (k: PeriodDateKey) => asDate(p[k]);
  const out: string[] = [];
  const deadline = d('deadlineAt');
  const grace = d('gracePeriodEndsAt');
  const lm = d('lineManagerDeadlineAt');
  const dm = d('departmentManagerDeadlineAt');
  const comp = d('complianceDeadlineAt');
  if (grace && !deadline) out.push('A grace period only applies once a submission deadline is set.');
  if (grace && deadline && grace < deadline) out.push('Grace ends before the submission deadline.');
  if (lm && deadline && lm < deadline) out.push('Line-manager approval is due before the submission deadline.');
  if (dm && lm && dm < lm) out.push('Department-manager approval is due before line-manager approval.');
  if (comp && dm && comp < dm) out.push('Compliance review is due before department-manager approval.');
  else if (comp && !dm && lm && comp < lm) out.push('Compliance review is due before line-manager approval.');
  return out;
}

export interface NextDeadline {
  label: string;
  at: Date;
  /** Days from now, rounded up; 0 = today. */
  days: number;
}

/**
 * The next date still ahead in an open month, for the "what's next" hint.
 * Closed and locked months have nothing pending.
 */
export function nextDeadline(p: PeriodLike, now: Date = new Date()): NextDeadline | null {
  if (p.status !== 'OPEN') return null;
  for (const s of SCHEDULE_STEPS) {
    if (!s.key || s.key === 'opensAt' || s.key === 'lockedAt') continue;
    const at = asDate(p[s.key]);
    if (at && at >= now) return { label: s.label, at, days: calendarDaysBetween(now, at) };
  }
  return null;
}

/** Whole calendar days from a to b (local time): 0 = same day, 1 = tomorrow. */
export function calendarDaysBetween(a: Date, b: Date): number {
  const start = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const end = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((end - start) / 86_400_000);
}

/** Has a set date already passed while the month is still open? */
export function isOverdue(p: PeriodLike, key: PeriodDateKey, now: Date = new Date()): boolean {
  if (p.status !== 'OPEN' || key === 'opensAt' || key === 'lockedAt') return false;
  const at = asDate(p[key]);
  return !!at && at < now;
}
