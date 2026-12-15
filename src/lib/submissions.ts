import { Prisma } from '@prisma/client';
import { db } from './db';
import { computeScore, performanceStatus, weightedScore, Variance, MatrixType } from './scoring';

export function parseMonthKey(monthKey: string): { year: number; month: number } {
  const m = /^(\d{4})-(\d{2})$/.exec(monthKey);
  if (!m) throw new Error('Invalid month format, expected YYYY-MM.');
  const year = Number(m[1]);
  const month = Number(m[2]);
  if (month < 1 || month > 12) throw new Error('Invalid month.');
  return { year, month };
}

export function monthBounds(monthKey: string): { start: Date; end: Date } {
  const { year, month } = parseMonthKey(monthKey);
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 0, 23, 59, 59)),
  };
}

/**
 * Every active assignment is reportable every month.
 *
 * Frequency used to gate this - quarterly KPIs appeared only in Mar/Jun/Sep/Dec
 * - which meant the assignments screen listed three KPIs while the submission
 * screen showed two, with nothing on the page explaining the difference. The
 * owner's call is that frequency describes how often the measure is taken, not
 * which months accept a result, so it no longer hides rows.
 *
 * Kept as a function so the decision has one home if it is ever revisited.
 */
export function isDueInMonth(_frequency: string, _month: number): boolean {
  return true;
}

/**
 * Employees marked away for the whole month - see EmployeeVacation in
 * schema.prisma. Shared by getDueAssignments() (below) and by anything that
 * needs to display the flag itself (the Submissions screen badge, the export's
 * synthetic "On Vacation" row) without re-querying it.
 */
export async function getVacationingEmployeeIds(
  monthKey: string,
  employeeProfileIds: string[] | null
): Promise<Set<string>> {
  const vacations = await db.employeeVacation.findMany({
    where: {
      submissionMonth: monthKey,
      ...(employeeProfileIds ? { employeeProfileId: { in: employeeProfileIds } } : {}),
    },
    select: { employeeProfileId: true },
  });
  return new Set(vacations.map((v) => v.employeeProfileId));
}

/**
 * The database-level rule for "this assignment belongs to this month", shared
 * by every query that lists, counts or filters a month's KPIs, so the employee
 * list, the KPI rows, the weight check, the dashboard and the export can never
 * disagree about which KPIs a month holds.
 *
 * An assignment applies to a month when either:
 *  1. a result is recorded against it for that month - recorded history is
 *     never hidden, whatever has happened to the assignment or the KPI since; or
 *  2. its effective window [effectiveFrom, effectiveTo] overlaps the month, its
 *     KPI is still active in the library, and the assignment either is still
 *     live or has a known end date. A deactivated assignment whose end was
 *     never recorded has no knowable window, so without a result it is shown
 *     nowhere - rather than in every month of the year, which is what put two
 *     KPI sets and 200% weight on one employee. No end date is invented for
 *     it; see scripts/report-assignment-history.sql for listing those rows.
 *     A KPI deactivated in the library is retired: it stays only where a
 *     result was recorded (rule 1) and is no longer asked for in any open
 *     month, whatever window its assignments carry. Reactivating it in the
 *     library brings it back with the windows untouched.
 *     Rule 2 applies only while the employee's month is still open: once it
 *     has been submitted (a SubmissionApproval exists), its KPI set is fixed to
 *     what was submitted - submit refuses a month with any due KPI unanswered,
 *     so every KPI that belonged to it carries a result (rule 1). A KPI with
 *     no result in a submitted month was assigned afterwards, typically a
 *     replacement set back-dated to 1 January, and is not part of that month.
 *
 * Current status alone never decides it: isActive only says whether an open
 * window is still running.
 */
export function applicableAssignmentWhere(monthKey: string): Prisma.KpiAssignmentWhereInput {
  const { year } = parseMonthKey(monthKey);
  const { start, end } = monthBounds(monthKey);
  return {
    // A department head's proposal can be assigned ahead of approval, but is
    // not due for a result until Compliance or an Admin approves it - it
    // starts appearing on its own the moment that happens.
    kpi: { approvalStatus: 'APPROVED' },
    OR: [
      { submissions: { some: { submissionMonth: monthKey } } },
      {
        AND: [
          { year },
          { effectiveFrom: { lte: end } },
          { OR: [{ effectiveTo: null }, { effectiveTo: { gte: start } }] },
          { kpi: { isActive: true } },
          { OR: [{ isActive: true }, { effectiveTo: { not: null } }] },
          { employee: { approvals: { none: { submissionMonth: monthKey } } } },
        ],
      },
    ],
  };
}

/**
 * One row per employee and KPI for a month. Two assignment records of the same
 * KPI can overlap a month (a re-assignment that didn't close the old one); the
 * one carrying that month's result wins, otherwise the most recent start.
 */
export function dedupeAssignmentsForMonth<
  T extends { employeeProfileId: string; kpiId: string; effectiveFrom: Date; id: string },
>(assignments: T[], withResult: Set<string>): T[] {
  const best = new Map<string, T>();
  for (const a of assignments) {
    const key = `${a.employeeProfileId}|${a.kpiId}`;
    const cur = best.get(key);
    if (!cur) {
      best.set(key, a);
      continue;
    }
    const aHas = withResult.has(a.id);
    const curHas = withResult.has(cur.id);
    if ((aHas && !curHas) || (aHas === curHas && a.effectiveFrom > cur.effectiveFrom)) best.set(key, a);
  }
  return assignments.filter((a) => best.get(`${a.employeeProfileId}|${a.kpiId}`) === a);
}

/**
 * Target/threshold/weight as they stood for a recorded result - the snapshot
 * taken when it was scored - falling back to the assignment's current values
 * for results recorded before snapshots existed, and for months not yet
 * submitted. Editing an assignment later therefore never rewrites how an
 * earlier month reads.
 */
export function configForMonth(
  a: { target: number; threshold: number; weight: number },
  sub: { targetAtSubmission?: number | null; thresholdAtSubmission?: number | null; weightAtSubmission?: number | null } | null | undefined
): { target: number; threshold: number; weight: number } {
  return {
    target: sub?.targetAtSubmission ?? a.target,
    threshold: sub?.thresholdAtSubmission ?? a.threshold,
    weight: sub?.weightAtSubmission ?? a.weight,
  };
}

/**
 * Assignments applicable to the given month (see applicableAssignmentWhere),
 * with KPI details. Excludes anyone on vacation that month - see
 * getVacationingEmployeeIds() above. This is the single point every caller
 * (Submissions screen, submit validation, dashboard stats, export) reads
 * "what's due," so marking someone on vacation here is enough to stop
 * requiring and stop counting them everywhere at once.
 */
export async function getDueAssignments(monthKey: string, employeeProfileIds: string[] | null) {
  const { month } = parseMonthKey(monthKey);
  const [assignments, onVacation] = await Promise.all([
    db.kpiAssignment.findMany({
      where: {
        AND: [
          applicableAssignmentWhere(monthKey),
          {
            ...(employeeProfileIds ? { employeeProfileId: { in: employeeProfileIds } } : {}),
            employee: { isActive: true },
          },
        ],
      },
      include: {
        kpi: true,
        submissions: { where: { submissionMonth: monthKey }, select: { id: true } },
      },
      orderBy: { kpi: { kpiCode: 'asc' } },
    }),
    getVacationingEmployeeIds(monthKey, employeeProfileIds),
  ]);
  const withResult = new Set(assignments.filter((a) => a.submissions.length > 0).map((a) => a.id));
  return dedupeAssignmentsForMonth(assignments, withResult)
    .filter((a) => isDueInMonth(a.frequency, month) && !onVacation.has(a.employeeProfileId))
    .map(({ submissions: _s, ...a }) => a);
}

/**
 * The end date recorded when an open-ended assignment is deactivated without
 * one being given: the last moment of the month before `now`. The current
 * month is the one it stops applying to; any result already recorded for it
 * keeps it visible there regardless (rule 1 above). Never before the start,
 * so an assignment switched off in the month it began simply applies nowhere.
 */
export function defaultEffectiveTo(effectiveFrom: Date, now = new Date()): Date {
  const endOfPrevMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0, 23, 59, 59));
  return endOfPrevMonth < effectiveFrom ? new Date(effectiveFrom.getTime() - 1000) : endOfPrevMonth;
}

/**
 * The end an assignment gets when it is switched off: the last moment of the
 * month before `now` (see defaultEffectiveTo), or its own end if that already
 * comes sooner. Only an open-ended assignment used to be given an end, so a
 * ranged one ("Dec - Sep") kept its whole range after being deactivated and
 * went on showing in every open month of it.
 */
export function endOnDeactivation(effectiveFrom: Date, effectiveTo: Date | null, now = new Date()): Date {
  const cut = defaultEffectiveTo(effectiveFrom, now);
  return effectiveTo && effectiveTo <= cut ? effectiveTo : cut;
}

/**
 * Start date for a new assignment with none given: the first of the current
 * month for this year's plan, 1 January for any other year's. It used to be
 * 1 January always, which back-dated every mid-year assignment into months it
 * never covered.
 */
export function defaultEffectiveFrom(year: number, now = new Date()): Date {
  return year === now.getUTCFullYear()
    ? new Date(Date.UTC(year, now.getUTCMonth(), 1))
    : new Date(Date.UTC(year, 0, 1));
}

export async function getPeriod(monthKey: string) {
  const { year, month } = parseMonthKey(monthKey);
  return db.submissionPeriod.findUnique({ where: { year_month: { year, month } } });
}

export function periodIsEditable(
  period: { status: string; gracePeriodEndsAt: Date | null; deadlineAt: Date | null } | null,
  withinBacklog = false
): {
  editable: boolean;
  reason: string | null;
} {
  // A month inside the actor's catch-up window stays open even when the period
  // was never opened or has since been closed; only an explicit lock is final.
  if (period?.status === 'LOCKED') return { editable: false, reason: 'This submission month is locked.' };
  if (!period) {
    return withinBacklog
      ? { editable: true, reason: 'Catching up on a month that was never opened.' }
      : { editable: false, reason: 'This submission month has not been opened yet.' };
  }
  if (period.status === 'CLOSED') {
    return withinBacklog
      ? { editable: true, reason: 'This month is closed - submitting as a late entry.' }
      : { editable: false, reason: 'This submission month is closed.' };
  }
  if (period.deadlineAt && new Date() > period.deadlineAt) {
    if (period.gracePeriodEndsAt && new Date() <= period.gracePeriodEndsAt) {
      return { editable: true, reason: 'Deadline passed - submitting within the grace period.' };
    }
    if (period.gracePeriodEndsAt && new Date() > period.gracePeriodEndsAt) {
      return { editable: false, reason: 'The deadline and grace period for this month have passed.' };
    }
  }
  return { editable: true, reason: null };
}

/**
 * Recomputes calculatedScore/weightedScore/performanceStatus for every
 * KpiSubmission on this assignment that hasn't reached APPROVED yet, against
 * the given target/threshold/weight - a correction to the number, not a
 * resubmission, so version and stage are left untouched and approved/locked
 * history is never rewritten. Shared by the assignment PATCH handler (target/
 * threshold edited) and by rejecting a department head's pending edit request
 * (target/threshold reverted) - both need the identical recompute.
 */
export async function rescoreOpenSubmissions(
  tx: Prisma.TransactionClient,
  assignment: { id: string; kpi: { varianceIndicator: Variance; matrixType: MatrixType } },
  values: { target: number; threshold: number; weight: number }
): Promise<{ id: string }[]> {
  const open = await tx.kpiSubmission.findMany({
    where: { kpiAssignmentId: assignment.id, stage: { not: 'APPROVED' } },
  });
  const rescored: { id: string }[] = [];
  for (const s of open) {
    const score = computeScore({
      variance: assignment.kpi.varianceIndicator,
      actual: s.normalizedActualResult,
      target: values.target,
      matrixType: assignment.kpi.matrixType,
    });
    const perf = performanceStatus(
      assignment.kpi.varianceIndicator,
      s.normalizedActualResult,
      values.target,
      values.threshold
    );
    const weighted = weightedScore(score, values.weight);
    await tx.kpiSubmission.update({
      where: { id: s.id },
      data: {
        calculatedScore: score,
        weightedScore: weighted,
        performanceStatus: perf,
        targetAtSubmission: values.target,
        thresholdAtSubmission: values.threshold,
        weightAtSubmission: values.weight,
      },
    });
    rescored.push({ id: s.id });
  }
  return rescored;
}
