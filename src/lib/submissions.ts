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
 * Active assignments due for the given month, with KPI details. Excludes
 * anyone on vacation that month - see getVacationingEmployeeIds() above. This
 * is the single point every caller (Submissions screen, submit validation,
 * dashboard stats, export) reads "what's due," so marking someone on vacation
 * here is enough to stop requiring and stop counting them everywhere at once.
 */
export async function getDueAssignments(monthKey: string, employeeProfileIds: string[] | null) {
  const { year, month } = parseMonthKey(monthKey);
  const { start, end } = monthBounds(monthKey);
  const [assignments, onVacation] = await Promise.all([
    db.kpiAssignment.findMany({
      where: {
        year,
        effectiveFrom: { lte: end },
        AND: [
          { OR: [{ effectiveTo: null }, { effectiveTo: { gte: start } }] },
          // A deactivated assignment drops out of the months after it, but a month
          // where it already has a recorded result keeps showing it - otherwise
          // deactivating a KPI made last month's scored result vanish from the
          // employee's page and their scorecard.
          { OR: [{ isActive: true }, { submissions: { some: { submissionMonth: monthKey } } }] },
        ],
        ...(employeeProfileIds ? { employeeProfileId: { in: employeeProfileIds } } : {}),
        employee: { isActive: true },
        // A department head's proposal can be assigned ahead of approval, but is
        // not due for a result until Compliance or an Admin approves it - it
        // starts appearing on its own the moment that happens.
        kpi: { isActive: true, approvalStatus: 'APPROVED' },
      },
      include: { kpi: true },
      orderBy: { kpi: { kpiCode: 'asc' } },
    }),
    getVacationingEmployeeIds(monthKey, employeeProfileIds),
  ]);
  return assignments.filter((a) => isDueInMonth(a.frequency, month) && !onVacation.has(a.employeeProfileId));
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
      data: { calculatedScore: score, weightedScore: weighted, performanceStatus: perf },
    });
    rescored.push({ id: s.id });
  }
  return rescored;
}
