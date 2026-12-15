import type { Prisma } from '@prisma/client';
import { db } from './db';
import { ApiError } from './api';

/** Tolerance for floating point weights such as 33.33 + 33.33 + 33.34. */
const EPS = 0.01;

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

export interface WeightCandidate {
  /** Set when editing an existing assignment, so it is replaced rather than added. */
  id?: string;
  weight: number;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  /** Whether the assignment is live (or will be, for a new one). */
  isActive: boolean;
}

type Row = {
  id: string;
  weight: number;
  isActive: boolean;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  kpi: { isActive: boolean; approvalStatus: string };
};

/**
 * Does this assignment count toward the person's weights in 1-based `month`
 * of `year`? Same window rule getDueAssignments() uses (see
 * applicableAssignmentWhere in submissions.ts): the month must fall inside
 * [effectiveFrom, effectiveTo], an assignment that has been switched off
 * only counts if it has a recorded end date, and a KPI deactivated in the
 * library no longer counts at all. A rejected KPI never counts.
 */
function countsInMonth(a: Row, year: number, month: number): boolean {
  if (a.kpi.approvalStatus === 'REJECTED' || !a.kpi.isActive) return false;
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0, 23, 59, 59));
  if (a.effectiveFrom > end) return false;
  if (a.effectiveTo && a.effectiveTo < start) return false;
  return a.isActive || a.effectiveTo !== null;
}

/**
 * Refuses a change that would push one employee's KPI weights over 100% in any
 * month from now on.
 *
 * Only months that have not finished are judged: earlier months are history,
 * scored at the weights they had, and an edit made today must not be blocked
 * (or silently reinterpreted) by how an old month reads. A month that is
 * ALREADY over 100% is only refused if this change makes it larger - so
 * someone fixing a bad assignment by lowering a weight, or ending a duplicate,
 * is never stopped by the mess they are cleaning up.
 *
 * Under 100% is deliberately not refused: weights are built up KPI by KPI.
 * Nothing here normalises or rewrites any weight.
 */
export async function assertWeightWithinLimit(
  employeeProfileId: string,
  year: number,
  label: string,
  candidate: WeightCandidate,
  client: Prisma.TransactionClient = db
): Promise<void> {
  const rows: Row[] = await client.kpiAssignment.findMany({
    where: { employeeProfileId, year },
    select: {
      id: true,
      weight: true,
      isActive: true,
      effectiveFrom: true,
      effectiveTo: true,
      kpi: { select: { isActive: true, approvalStatus: true } },
    },
  });

  const now = new Date();
  const firstMonth = now.getUTCFullYear() === year ? now.getUTCMonth() + 1 : now.getUTCFullYear() < year ? 1 : 13;

  const cand: Row = {
    id: candidate.id ?? '__new__',
    weight: candidate.weight,
    isActive: candidate.isActive,
    effectiveFrom: candidate.effectiveFrom,
    effectiveTo: candidate.effectiveTo,
    // The candidate's own KPI was already vetted by the caller.
    kpi: { isActive: true, approvalStatus: 'APPROVED' },
  };

  const over: { month: number; total: number }[] = [];
  for (let month = firstMonth; month <= 12; month++) {
    const others = rows.filter((r) => r.id !== cand.id);
    const before = rows.reduce((s, r) => s + (countsInMonth(r, year, month) ? r.weight : 0), 0);
    const after =
      others.reduce((s, r) => s + (countsInMonth(r, year, month) ? r.weight : 0), 0) +
      (countsInMonth(cand, year, month) ? cand.weight : 0);
    if (after > 100 + EPS && after > before + EPS) over.push({ month, total: after });
  }
  if (over.length === 0) return;

  const first = over[0];
  const months = over.length === 1 ? MONTH_NAMES[first.month - 1] : `${MONTH_NAMES[first.month - 1]} and ${over.length - 1} more month${over.length === 2 ? '' : 's'}`;
  const total = Math.round(first.total * 100) / 100;
  throw new ApiError(
    409,
    `${label} would take this employee's KPI weights to ${total}% in ${months} - the limit is 100%. ` +
      `Lower another KPI's weight, or end one that no longer applies, then try again.`,
    'WEIGHTS_OVER_100'
  );
}
