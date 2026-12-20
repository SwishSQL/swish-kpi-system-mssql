import { classifyEmployee } from '@/lib/reminders';
import { companyAt, type CompanyLink } from '@/lib/companies';
import { round2 } from '@/lib/scoring';

/**
 * Read-only figures for the Brands, Departments and Hierarchy admin tabs.
 * Pure functions over rows the routes have already read - nothing here
 * touches the database, so the same numbers can be tested without one.
 */

/** SQL Server takes at most 2100 parameters per query: split long id lists. */
export function chunk<T>(items: T[], size = 1000): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** "2026-11" -> "2026-Q4". */
export function quarterOfMonth(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) throw new Error(`Not a month: ${month}`);
  return `${m[1]}-Q${Math.floor((Number(m[2]) - 1) / 3) + 1}`;
}

/** "2026-Q4" -> ["2026-10", "2026-11", "2026-12"]. */
export function quarterMonths(quarter: string): string[] {
  const m = /^(\d{4})-Q([1-4])$/.exec(quarter);
  if (!m) throw new Error(`Not a quarter: ${quarter}`);
  const first = (Number(m[2]) - 1) * 3 + 1;
  return [0, 1, 2].map((i) => `${m[1]}-${String(first + i).padStart(2, '0')}`);
}

/** Percentage with one decimal; null when there is nothing to divide by. */
export function rate(part: number, whole: number): number | null {
  if (!whole) return null;
  return Math.round((part / whole) * 1000) / 10;
}

export interface PeopleTally {
  /** People with at least one KPI due in the month (anyone on vacation has none). */
  eligible: number;
  /** Everything in and nothing sent back: awaiting approval + approved. */
  submitted: number;
  notSubmitted: number;
  returned: number;
  awaiting: number;
  approved: number;
  /** KPI rows due in the month across those people. */
  kpisDue: number;
}

export const emptyTally = (): PeopleTally => ({
  eligible: 0, submitted: 0, notSubmitted: 0, returned: 0, awaiting: 0, approved: 0, kpisDue: 0,
});

/**
 * Where each department's people stand for a month - one verdict per person
 * across every KPI due to them, using the same classifyEmployee() the
 * Submissions department cards and the reminder emails use, so the three never
 * disagree. "Submitted" follows the reminder email: everyone not still owing
 * something (not submitted or returned).
 */
export function tallyDepartmentPeople(
  due: { id: string; employeeProfileId: string }[],
  subs: { kpiAssignmentId: string; stage: string; submissionStatus: string }[],
  departmentOf: Map<string, string | null>
): Map<string | null, PeopleTally> {
  const subByAssignment = new Map(subs.map((s) => [s.kpiAssignmentId, s]));
  const dueByEmployee = new Map<string, string[]>();
  for (const a of due) {
    const list = dueByEmployee.get(a.employeeProfileId) ?? [];
    list.push(a.id);
    dueByEmployee.set(a.employeeProfileId, list);
  }
  const out = new Map<string | null, PeopleTally>();
  for (const [pid, ids] of dueByEmployee) {
    if (ids.length === 0) continue;
    const key = departmentOf.get(pid) ?? null;
    const t = out.get(key) ?? emptyTally();
    t.eligible++;
    t.kpisDue += ids.length;
    const state = classifyEmployee(ids.map((id) => subByAssignment.get(id)));
    if (state === 'RETURNED') t.returned++;
    else if (state === 'NOT_SUBMITTED') t.notSubmitted++;
    else if (state === 'APPROVED') t.approved++;
    else t.awaiting++;
    t.submitted = t.awaiting + t.approved;
    out.set(key, t);
  }
  return out;
}

export interface QuarterScore {
  /** Mean of the members' approved quarterly KPI averages; null when nobody has an approved month. */
  average: number | null;
  /** Members whose average counts (at least one approved month). */
  employeesCounted: number;
  /** Members with at least one KPI due in the quarter. */
  employeesWithKpis: number;
  /** Person-months with KPIs due in the quarter. */
  monthsDue: number;
  /** Of those, the person-months Compliance has approved. */
  monthsApproved: number;
  /** True while some due month is not approved yet, so the average can still move. */
  provisional: boolean;
}

/**
 * A department's KPI score for a quarter: the mean of its people's averages,
 * each the mean of their approved monthly final scores (see buildMembers).
 * Months still open or in review are never counted as zero - they only make
 * the figure provisional.
 */
export function departmentQuarterScore(
  members: { average: number | null; monthly: { state: string; due?: number }[] }[]
): QuarterScore {
  let monthsDue = 0;
  let monthsApproved = 0;
  let employeesWithKpis = 0;
  const counted: number[] = [];
  for (const m of members) {
    const dueCells = m.monthly.filter((c) => (c.due ?? 0) > 0);
    if (dueCells.length) employeesWithKpis++;
    monthsDue += dueCells.length;
    monthsApproved += dueCells.filter((c) => c.state === 'APPROVED').length;
    if (m.average !== null) counted.push(m.average);
  }
  const average = counted.length ? round2(counted.reduce((s, x) => s + x, 0) / counted.length) : null;
  return {
    average,
    employeesCounted: counted.length,
    employeesWithKpis,
    monthsDue,
    monthsApproved,
    provisional: average !== null && monthsApproved < monthsDue,
  };
}

export interface ProfileCounts {
  financialKpi: number;
  kpiOnly: number;
  notSet: number;
}

/** Performance Profile counts for a set of employees; anyone without a profile in force is "not set". */
export function profileCounts(employeeIds: string[], profiles: Map<string, { code: string }>): ProfileCounts {
  const out: ProfileCounts = { financialKpi: 0, kpiOnly: 0, notSet: 0 };
  for (const id of employeeIds) {
    const code = profiles.get(id)?.code;
    if (code === 'FINANCIAL_KPI') out.financialKpi++;
    else if (code === 'KPI_ONLY') out.kpiOnly++;
    else out.notSet++;
  }
  return out;
}

export interface BrandLinkSummary {
  /** Same answer as brandAt(): the brand in force, or null for no brand. */
  companyId: string | null;
  /** The quarter the link in force started; null when the department was never linked. */
  effectiveQuarter: string | null;
  /** The department's first link also covers the quarters before it. */
  coversEarlier: boolean;
  /** A change already recorded for a later quarter, if any. */
  next: { companyId: string | null; effectiveQuarter: string } | null;
  /** Every link, oldest first - earlier quarters keep the brand they had. */
  history: { companyId: string | null; effectiveQuarter: string }[];
}

/** A department's brand link in a quarter, with where it came from and what comes next. */
export function brandLinkSummary(links: CompanyLink[], quarter: string): BrandLinkSummary {
  const history = [...links]
    .sort((a, b) => a.effectiveQuarter.localeCompare(b.effectiveQuarter))
    .map((l) => ({ companyId: l.companyId, effectiveQuarter: l.effectiveQuarter }));
  if (history.length === 0) return { companyId: null, effectiveQuarter: null, coversEarlier: false, next: null, history };
  const at = companyAt(links, quarter);
  const inForce = at ?? history[0];
  const next = history.find((l) => l.effectiveQuarter > quarter && l.effectiveQuarter !== inForce.effectiveQuarter) ?? null;
  return {
    companyId: inForce.companyId,
    effectiveQuarter: inForce.effectiveQuarter,
    coversEarlier: !at,
    next,
    history,
  };
}
