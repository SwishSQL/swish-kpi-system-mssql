import { db } from './db';
import { getDueAssignments, getVacationingEmployeeIds, configForMonth } from './submissions';
import { profilesForQuarter } from './performanceProfiles';
import { isQuarterKey, quarterLabel } from './companies';
import { round2 } from './scoring';

/**
 * Read-only quarterly readiness of each active employee's KPI assignments:
 * who has none, who holds a number other than the policy's five, whose
 * weights do not total 100 in some month, and who has an assignment still
 * waiting on Compliance. The Performance Profile is shown beside each person
 * for reference only - it is not an individual KPI and is never counted as
 * one.
 *
 * Nothing here assigns, reweights, unassigns or changes any record. Shared by
 * the Assignments screen and the Compliance Control Center.
 *
 * Eligibility follows the rules the system already applies, nothing new:
 *  - active employees only;
 *  - what is due in a month is exactly what the Submissions screen asks for
 *    (getDueAssignments: approved KPIs, effective window, vacation excluded);
 *  - a month the person is marked On Vacation is not judged at all, and
 *    someone on vacation for the whole quarter is reported as such, not as
 *    "no KPIs".
 */

/** From 2027 the intended policy is five individual KPIs per eligible employee. */
export const REQUIRED_KPI_COUNT = 5;
export const KPI_COUNT_POLICY_FROM_YEAR = 2027;

/** Same tolerance as employeeFinalScore() (src/lib/scoring.ts) uses for "weights total 100". */
const WEIGHT_EPS = 0.001;

export type ReadinessIssue = 'NO_KPIS' | 'KPI_COUNT' | 'WEIGHT_TOTAL' | 'PENDING_REVIEW';

export const READINESS_ISSUE_LABEL: Record<ReadinessIssue, string> = {
  NO_KPIS: 'No KPI assignments',
  KPI_COUNT: `KPI count is not ${REQUIRED_KPI_COUNT}`,
  WEIGHT_TOTAL: 'Weights not 100% in a month',
  PENDING_REVIEW: 'Assignment pending review',
};

/** "2027-Q1" -> ["2027-01", "2027-02", "2027-03"]. */
export function quarterMonths(quarter: string): string[] {
  const m = /^(\d{4})-Q([1-4])$/.exec(quarter);
  if (!m) throw new Error(`Not a quarter: ${quarter}`);
  const first = (Number(m[2]) - 1) * 3 + 1;
  return [0, 1, 2].map((i) => `${m[1]}-${String(first + i).padStart(2, '0')}`);
}

/** The five-KPI rule is judged from 2027 on; earlier quarters show the counts for information only. */
export function countPolicyApplies(quarter: string): boolean {
  return Number(quarter.slice(0, 4)) >= KPI_COUNT_POLICY_FROM_YEAR;
}

export interface MonthLoad {
  month: string;
  /** Marked On Vacation for this month - nothing is due, nothing is judged. */
  onVacation: boolean;
  /** Distinct KPIs due this month. */
  kpiCount: number;
  /** Their weights summed (the weight a recorded result was scored at, else the assignment's). */
  weightTotal: number;
}

export interface ReadinessEvaluation {
  issues: ReadinessIssue[];
  /** The count is not five, but the quarter is before the policy applies - shown, not flagged. */
  kpiCountInformational: boolean;
  countPolicyApplies: boolean;
  onVacationAllQuarter: boolean;
  kpiCountOffMonths: { month: string; count: number }[];
  weightOffMonths: { month: string; total: number }[];
}

/**
 * The pure rule for one employee and quarter.
 *  - NO_KPIS: nothing due in any month they are not on vacation.
 *  - KPI_COUNT (from 2027): some judged month holds a number of KPIs other
 *    than five (a month with none, between months that have some, included).
 *    Before 2027 the same months are reported as informational only.
 *  - WEIGHT_TOTAL: some judged month with KPIs due does not total 100 - per
 *    month, as the Submissions screen and the weight check judge it, never
 *    the year's sum. A month with nothing due has no weights to judge.
 *  - PENDING_REVIEW: an edit awaiting Compliance, or an assignment of a KPI
 *    whose proposal is still awaiting approval.
 */
export function evaluateReadiness(input: {
  quarter: string;
  months: MonthLoad[];
  pendingEditCount: number;
  pendingKpiApprovalCount: number;
}): ReadinessEvaluation {
  const policy = countPolicyApplies(input.quarter);
  const judged = input.months.filter((m) => !m.onVacation);
  const issues: ReadinessIssue[] = [];
  const onVacationAllQuarter = input.months.length > 0 && judged.length === 0;

  const noKpis = judged.length > 0 && judged.every((m) => m.kpiCount === 0);
  if (noKpis) issues.push('NO_KPIS');

  const kpiCountOffMonths = noKpis
    ? []
    : judged.filter((m) => m.kpiCount !== REQUIRED_KPI_COUNT).map((m) => ({ month: m.month, count: m.kpiCount }));
  if (kpiCountOffMonths.length && policy) issues.push('KPI_COUNT');

  const weightOffMonths = judged
    .filter((m) => m.kpiCount > 0 && Math.abs(round2(m.weightTotal) - 100) >= WEIGHT_EPS)
    .map((m) => ({ month: m.month, total: round2(m.weightTotal) }));
  if (weightOffMonths.length) issues.push('WEIGHT_TOTAL');

  if (input.pendingEditCount > 0 || input.pendingKpiApprovalCount > 0) issues.push('PENDING_REVIEW');

  return {
    issues,
    kpiCountInformational: !policy && kpiCountOffMonths.length > 0,
    countPolicyApplies: policy,
    onVacationAllQuarter,
    kpiCountOffMonths,
    weightOffMonths,
  };
}

/**
 * One month's due rows (already one per employee and KPI) tallied per
 * employee: which KPIs and their total weight.
 */
export function tallyMonth(rows: { employeeProfileId: string; kpiId: string; weight: number }[]): Map<string, { kpiIds: Set<string>; weight: number }> {
  const out = new Map<string, { kpiIds: Set<string>; weight: number }>();
  for (const r of rows) {
    const t = out.get(r.employeeProfileId) ?? { kpiIds: new Set<string>(), weight: 0 };
    t.kpiIds.add(r.kpiId);
    t.weight += r.weight;
    out.set(r.employeeProfileId, t);
  }
  for (const t of out.values()) t.weight = round2(t.weight);
  return out;
}

export interface ReadinessRow {
  employeeProfileId: string;
  employeeId: string;
  fullName: string;
  position: string | null;
  departmentId: string | null;
  departmentName: string | null;
  /** For reference only; null = not set for this quarter. */
  profile: { code: string; label: string; effectiveQuarter: string } | null;
  profileLabel: string;
  months: MonthLoad[];
  /** Distinct KPIs due in any month of the quarter. */
  distinctKpis: number;
  pendingEditCount: number;
  pendingKpiApprovalCount: number;
  issues: ReadinessIssue[];
  kpiCountInformational: boolean;
  onVacationAllQuarter: boolean;
  kpiCountOffMonths: { month: string; count: number }[];
  weightOffMonths: { month: string; total: number }[];
}

export interface ReadinessCounts {
  employees: number;
  /** No issue and not away all quarter. */
  ready: number;
  noKpis: number;
  kpiCount: number;
  kpiCountInformational: number;
  weightTotal: number;
  pendingReview: number;
  onVacationAllQuarter: number;
  profileSet: number;
  profileNotSet: number;
}

export function summarizeReadiness(rows: Pick<ReadinessRow, 'issues' | 'kpiCountInformational' | 'onVacationAllQuarter' | 'profile'>[]): ReadinessCounts {
  const c: ReadinessCounts = {
    employees: rows.length,
    ready: 0,
    noKpis: 0,
    kpiCount: 0,
    kpiCountInformational: 0,
    weightTotal: 0,
    pendingReview: 0,
    onVacationAllQuarter: 0,
    profileSet: 0,
    profileNotSet: 0,
  };
  for (const r of rows) {
    if (r.issues.length === 0 && !r.onVacationAllQuarter) c.ready++;
    if (r.issues.includes('NO_KPIS')) c.noKpis++;
    if (r.issues.includes('KPI_COUNT')) c.kpiCount++;
    if (r.kpiCountInformational) c.kpiCountInformational++;
    if (r.issues.includes('WEIGHT_TOTAL')) c.weightTotal++;
    if (r.issues.includes('PENDING_REVIEW')) c.pendingReview++;
    if (r.onVacationAllQuarter) c.onVacationAllQuarter++;
    if (r.profile) c.profileSet++;
    else c.profileNotSet++;
  }
  return c;
}

export interface AssignmentReadinessResult {
  quarter: string;
  quarterLabel: string;
  months: string[];
  requiredKpiCount: number;
  policyFromYear: number;
  countPolicyApplies: boolean;
  counts: ReadinessCounts;
  rows: ReadinessRow[];
}

/** Keeps every `in (...)` list well under SQL Server's ~2100 parameter limit. */
const IN_LIMIT = 1500;

/**
 * Readiness for every active employee (or the given ones) in a quarter
 * ("2027-Q1"). The caller decides who may be seen - pass the ids of the
 * caller's scope; left out, every active employee is checked. Read-only.
 */
export async function assignmentReadiness(opts: { quarter: string; employeeProfileIds?: string[] }): Promise<AssignmentReadinessResult> {
  if (!isQuarterKey(opts.quarter)) throw new Error(`Not a quarter: ${opts.quarter}`);
  const quarter = opts.quarter;
  const months = quarterMonths(quarter);
  const policy = countPolicyApplies(quarter);
  const base = {
    quarter,
    quarterLabel: quarterLabel(quarter),
    months,
    requiredKpiCount: REQUIRED_KPI_COUNT,
    policyFromYear: KPI_COUNT_POLICY_FROM_YEAR,
    countPolicyApplies: policy,
  };

  const wanted = opts.employeeProfileIds ? new Set(opts.employeeProfileIds) : null;
  if (wanted && wanted.size === 0) return { ...base, counts: summarizeReadiness([]), rows: [] };
  // A short list goes into the queries; a long one is applied in memory.
  const idList = wanted && wanted.size <= IN_LIMIT ? [...wanted] : null;
  const keep = (id: string) => !wanted || wanted.has(id);

  const employees = (
    await db.employeeProfile.findMany({
      where: { isActive: true, ...(idList ? { id: { in: idList } } : {}) },
      select: {
        id: true,
        employeeId: true,
        fullName: true,
        position: true,
        departmentId: true,
        department: { select: { name: true } },
      },
      orderBy: { fullName: 'asc' },
    })
  ).filter((e) => keep(e.id));
  if (employees.length === 0) return { ...base, counts: summarizeReadiness([]), rows: [] };
  const empIds = employees.map((e) => e.id);
  const empIdList = empIds.length <= IN_LIMIT ? empIds : null;

  // Month by month, exactly what the Submissions screen asks for.
  const perMonth = await Promise.all(
    months.map(async (month) => {
      const [due, vacation, subs] = await Promise.all([
        getDueAssignments(month, empIdList),
        getVacationingEmployeeIds(month, empIdList),
        db.kpiSubmission.findMany({
          where: { submissionMonth: month, ...(empIdList ? { employeeProfileId: { in: empIdList } } : {}) },
          select: { kpiAssignmentId: true, weightAtSubmission: true },
        }),
      ]);
      const subByAssignment = new Map(subs.map((s) => [s.kpiAssignmentId, s]));
      const tally = tallyMonth(
        due.map((a) => ({
          employeeProfileId: a.employeeProfileId,
          kpiId: a.kpiId,
          weight: configForMonth(a, subByAssignment.get(a.id)).weight,
        }))
      );
      return { month, tally, vacation };
    })
  );

  // Anything awaiting review on an assignment that touches the quarter: a
  // department head's edit flagged for Compliance (EditRequest, the same
  // flag the assignments list shows), or a KPI whose proposal is not yet
  // approved. Open edit requests are few, so they are read whole and
  // matched here rather than listed by id.
  const year = Number(quarter.slice(0, 4));
  const qStart = new Date(Date.UTC(year, Number(months[0].slice(5)) - 1, 1));
  const qEnd = new Date(Date.UTC(year, Number(months[2].slice(5)), 0, 23, 59, 59));
  const [quarterAssignments, openEdits, profiles] = await Promise.all([
    db.kpiAssignment.findMany({
      where: {
        year,
        effectiveFrom: { lte: qEnd },
        OR: [{ effectiveTo: null }, { effectiveTo: { gte: qStart } }],
        employee: { isActive: true },
        ...(empIdList ? { employeeProfileId: { in: empIdList } } : {}),
      },
      select: { id: true, employeeProfileId: true, isActive: true, kpi: { select: { approvalStatus: true, isActive: true } } },
    }),
    db.editRequest.findMany({
      where: { entityType: 'KpiAssignment', status: 'PENDING' },
      select: { entityId: true },
    }),
    profilesForQuarter(quarter, empIds),
  ]);
  const editedAssignmentIds = new Set(openEdits.map((e) => e.entityId));
  const pendingEdits = new Map<string, number>();
  const pendingKpiApprovals = new Map<string, number>();
  for (const a of quarterAssignments) {
    if (!keep(a.employeeProfileId)) continue;
    if (editedAssignmentIds.has(a.id)) pendingEdits.set(a.employeeProfileId, (pendingEdits.get(a.employeeProfileId) ?? 0) + 1);
    if (a.isActive && a.kpi.isActive && a.kpi.approvalStatus === 'PENDING') {
      pendingKpiApprovals.set(a.employeeProfileId, (pendingKpiApprovals.get(a.employeeProfileId) ?? 0) + 1);
    }
  }

  const rows: ReadinessRow[] = employees.map((e) => {
    const loads: MonthLoad[] = perMonth.map(({ month, tally, vacation }) => {
      const t = tally.get(e.id);
      return { month, onVacation: vacation.has(e.id), kpiCount: t?.kpiIds.size ?? 0, weightTotal: t?.weight ?? 0 };
    });
    const distinct = new Set<string>();
    for (const { tally } of perMonth) for (const k of tally.get(e.id)?.kpiIds ?? []) distinct.add(k);
    const pendingEditCount = pendingEdits.get(e.id) ?? 0;
    const pendingKpiApprovalCount = pendingKpiApprovals.get(e.id) ?? 0;
    const ev = evaluateReadiness({ quarter, months: loads, pendingEditCount, pendingKpiApprovalCount });
    const p = profiles.get(e.id) ?? null;
    return {
      employeeProfileId: e.id,
      employeeId: e.employeeId,
      fullName: e.fullName,
      position: e.position,
      departmentId: e.departmentId,
      departmentName: e.department?.name ?? null,
      profile: p ? { code: p.code, label: p.label, effectiveQuarter: p.effectiveQuarter } : null,
      profileLabel: p ? p.label : 'Not set',
      months: loads,
      distinctKpis: distinct.size,
      pendingEditCount,
      pendingKpiApprovalCount,
      issues: ev.issues,
      kpiCountInformational: ev.kpiCountInformational,
      onVacationAllQuarter: ev.onVacationAllQuarter,
      kpiCountOffMonths: ev.kpiCountOffMonths,
      weightOffMonths: ev.weightOffMonths,
    };
  });

  return { ...base, counts: summarizeReadiness(rows), rows };
}
