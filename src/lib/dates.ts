/**
 * Workflow dates. Every submission, approval, acknowledgement, rejection and
 * edit is recorded and shown as a calendar day in Kuwait - never with a time of
 * day - and always written the same way: "24 Dec 2026". Browser-safe.
 */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
/** Kuwait is UTC+3 all year. */
const KUWAIT_OFFSET_MS = 3 * 60 * 60 * 1000;

/** The Kuwait calendar day of a moment, as YYYY-MM-DD. */
export function kuwaitDay(at: Date = new Date()): string {
  return new Date(at.getTime() + KUWAIT_OFFSET_MS).toISOString().slice(0, 10);
}

/** A YYYY-MM-DD day as the value of a DATE column. */
export function dayAsDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/**
 * The day a stored value stands for. "2026-12-24" is taken as written; anything
 * with a time is turned into its Kuwait day (a DATE column arrives as midnight
 * UTC, which is the same day in Kuwait). Null when there is no usable date.
 */
export function toDay(v: string | Date | null | undefined): string | null {
  if (!v) return null;
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : kuwaitDay(d);
}

function format(v: string | Date | null | undefined, month: (name: string) => string): string | null {
  const day = toDay(v);
  if (!day) return null;
  const [y, m, d] = day.split('-').map(Number);
  return `${d} ${month(MONTHS[m - 1])} ${y}`;
}

/** "24 Dec 2026" */
export const fmtDay = (v: string | Date | null | undefined) => format(v, (n) => n.slice(0, 3));
/** "24 December 2026" - used in emails, as in the approved layout. */
export const fmtDayLong = (v: string | Date | null | undefined) => format(v, (n) => n);
/** "2026-11" -> "November 2026" */
export function monthName(monthKey: string): string {
  const [y, m] = monthKey.split('-').map(Number);
  return `${MONTHS[m - 1]} ${y}`;
}
/** Whole days from one day to another; never negative, null when either is unknown. */
export function daysApart(a: string | Date | null | undefined, b: string | Date | null | undefined): number | null {
  const x = toDay(a);
  const y = toDay(b);
  if (!x || !y) return null;
  return Math.max(0, Math.round((dayAsDate(y).getTime() - dayAsDate(x).getTime()) / 86_400_000));
}
