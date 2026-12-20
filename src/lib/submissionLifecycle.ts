/**
 * The approval chain of one employee-month, laid out stage by stage for the
 * Submissions screen: Employee -> Line Manager -> Department Manager ->
 * Compliance -> (HR acknowledgement, which the current workflow does not have).
 *
 * Pure: the caller passes what is already recorded (SubmissionApproval, the
 * reporting lines, the period's deadlines, the department's last reminder).
 * Nothing is invented - an unknown approver reads "Not available", a stage the
 * record passed without a sign-off says so, and ageing is only given where
 * both ends of the interval are known.
 */

export type LifecycleStageKey = 'EMPLOYEE' | 'LINE_MANAGER' | 'DEPARTMENT_MANAGER' | 'COMPLIANCE' | 'HR_ACKNOWLEDGEMENT';

export type LifecycleStatus =
  /** Signed off / submitted. */
  | 'DONE'
  /** Where the month is waiting now. */
  | 'CURRENT'
  /** Sent back to the employee for correction. */
  | 'RETURNED'
  /** Not reached yet. */
  | 'WAITING'
  /** Not used for this employee, or passed without its own sign-off. */
  | 'SKIPPED'
  | 'NOT_IN_WORKFLOW';

export interface LifecycleStage {
  key: LifecycleStageKey;
  label: string;
  /** Who is (or was) responsible; "Not available" when the data does not say. */
  responsible: string;
  responsibleKnown: boolean;
  status: LifecycleStatus;
  statusLabel: string;
  /** When this stage was completed (or, for the employee, submitted / returned). ISO. */
  at: string | null;
  /** When the month reached this stage, where known. ISO. */
  enteredAt: string | null;
  /** Days waiting so far (current stage) or days taken (completed stage). */
  ageingDays: number | null;
  /** The period's deadline for this stage, when one is set. ISO. */
  deadline: string | null;
  /** Current stage past its deadline. */
  overdue: boolean;
  /** Completed after its deadline. */
  late: boolean;
  note: string | null;
}

export interface SubmissionLifecycle {
  stages: LifecycleStage[];
  currentKey: LifecycleStageKey | null;
  complete: boolean;
  /** Last submission reminder emailed to the employee's department this month. ISO. */
  lastReminderAt: string | null;
}

type D = Date | string | null | undefined;

export interface LifecycleInput {
  now: Date;
  employeeName: string;
  /** Who pressed Submit (a manager may submit on the employee's behalf). */
  submittedByName: string | null;
  /** Evidence attached but nothing submitted (DRAFT rows only). */
  hasDraft: boolean;
  /** Any KPI sent back to the employee (REJECTED). */
  returnedToEmployee: boolean;
  returnedAt: D;
  /** Any KPI Compliance returned to a manager (REOPENED). */
  reopenedForReview: boolean;
  approval: {
    stage: string;
    submittedAt: D;
    lineManagerAt: D;
    departmentManagerAt: D;
    complianceAt: D;
    lineManagerByName: string | null;
    departmentManagerByName: string | null;
    complianceByName: string | null;
  } | null;
  hasLineManager: boolean;
  lineManagerName: string | null;
  hasDepartmentManager: boolean;
  departmentManagerName: string | null;
  period: {
    opensAt?: D;
    deadlineAt?: D;
    gracePeriodEndsAt?: D;
    lineManagerDeadlineAt?: D;
    departmentManagerDeadlineAt?: D;
    complianceDeadlineAt?: D;
  } | null;
  lastReminderAt: D;
}

const DAY = 24 * 60 * 60 * 1000;

function toDate(d: D): Date | null {
  if (!d) return null;
  const v = d instanceof Date ? d : new Date(d);
  return Number.isNaN(v.getTime()) ? null : v;
}

function iso(d: D): string | null {
  return toDate(d)?.toISOString() ?? null;
}

/** Whole days from a to b (never negative); null when either end is unknown. */
export function daysBetween(a: D, b: D): number | null {
  const x = toDate(a);
  const y = toDate(b);
  if (!x || !y) return null;
  return Math.max(0, Math.floor((y.getTime() - x.getTime()) / DAY));
}

const STAGE_INDEX: Record<string, number> = {
  PENDING_LINE_MANAGER: 1,
  PENDING_DEPARTMENT_MANAGER: 2,
  PENDING_COMPLIANCE: 3,
  APPROVED: 4,
};

export function buildSubmissionLifecycle(input: LifecycleInput): SubmissionLifecycle {
  const { now, approval, period } = input;
  const NA = 'Not available';

  // Where the month is now: 0 = with the employee, 1-3 = a review stage,
  // 4 = approved by Compliance (nothing further in the current workflow).
  const currentIdx =
    !approval || input.returnedToEmployee ? 0 : STAGE_INDEX[approval.stage] ?? 1;

  // ---- Employee -----------------------------------------------------------
  const empDeadline = toDate(period?.deadlineAt);
  const grace = toDate(period?.gracePeriodEndsAt);
  const graceNote = grace ? `Grace period until ${grace.toISOString().slice(0, 10)}.` : null;
  let employee: LifecycleStage;
  if (!approval) {
    employee = {
      key: 'EMPLOYEE',
      label: 'Employee',
      responsible: input.employeeName,
      responsibleKnown: true,
      status: 'CURRENT',
      statusLabel: input.hasDraft ? 'Evidence uploaded, not submitted' : 'Not submitted',
      at: null,
      enteredAt: iso(period?.opensAt),
      ageingDays: daysBetween(period?.opensAt, now),
      deadline: iso(empDeadline),
      overdue: !!empDeadline && now > empDeadline,
      late: false,
      note: graceNote,
    };
  } else if (input.returnedToEmployee) {
    employee = {
      key: 'EMPLOYEE',
      label: 'Employee',
      responsible: input.employeeName,
      responsibleKnown: true,
      status: 'RETURNED',
      statusLabel: 'Returned for correction',
      at: iso(input.returnedAt),
      enteredAt: iso(input.returnedAt),
      ageingDays: daysBetween(input.returnedAt, now),
      deadline: iso(empDeadline),
      overdue: !!empDeadline && now > empDeadline,
      late: false,
      note: `First submitted ${iso(approval.submittedAt)?.slice(0, 10) ?? 'on an unknown date'}.`,
    };
  } else {
    const submittedAt = toDate(approval.submittedAt);
    const onBehalf =
      input.submittedByName && input.submittedByName.trim().toLowerCase() !== input.employeeName.trim().toLowerCase();
    employee = {
      key: 'EMPLOYEE',
      label: 'Employee',
      responsible: input.employeeName,
      responsibleKnown: true,
      status: 'DONE',
      statusLabel: 'Submitted',
      at: iso(submittedAt),
      enteredAt: iso(period?.opensAt),
      ageingDays: null,
      deadline: iso(empDeadline),
      overdue: false,
      late: !!empDeadline && !!submittedAt && submittedAt > empDeadline,
      note: onBehalf ? `Submitted by ${input.submittedByName} on the employee's behalf.` : null,
    };
  }

  // ---- Review stages ------------------------------------------------------
  const review = (
    idx: 1 | 2 | 3,
    key: LifecycleStageKey,
    label: string,
    applicable: boolean,
    notApplicableText: string,
    expected: string | null,
    stampAt: D,
    stampBy: string | null,
    enteredAt: D,
    deadlineAt: D,
    waitingLabel: string
  ): LifecycleStage => {
    const stamp = toDate(stampAt);
    const deadline = toDate(deadlineAt);
    const base = {
      key,
      label,
      at: null as string | null,
      enteredAt: null as string | null,
      ageingDays: null as number | null,
      deadline: iso(deadline),
      overdue: false,
      late: false,
      note: null as string | null,
    };
    if (stamp) {
      return {
        ...base,
        responsible: stampBy ?? NA,
        responsibleKnown: !!stampBy,
        status: 'DONE',
        statusLabel: 'Approved',
        at: stamp.toISOString(),
        enteredAt: iso(enteredAt),
        ageingDays: daysBetween(enteredAt, stamp),
        late: !!deadline && stamp > deadline,
        note:
          idx > currentIdx
            ? 'Signed off before a KPI was sent back; a resubmission needs fresh sign-offs.'
            : null,
      };
    }
    if (!applicable && idx !== currentIdx) {
      return { ...base, responsible: 'Not applicable', responsibleKnown: false, status: 'SKIPPED', statusLabel: notApplicableText };
    }
    if (idx < currentIdx) {
      // No stamp, yet the month is past this stage: results entered by a
      // manager, a department manager approving early, or a month recorded
      // before sign-off times were kept. Which one is not recorded, so no
      // approver or date is shown.
      return {
        ...base,
        responsible: NA,
        responsibleKnown: false,
        status: 'SKIPPED',
        statusLabel: 'No sign-off recorded',
        note: 'The month moved past this stage without a recorded sign-off at this level.',
      };
    }
    if (idx === currentIdx) {
      return {
        ...base,
        responsible: expected ?? NA,
        responsibleKnown: !!expected,
        status: 'CURRENT',
        statusLabel: waitingLabel,
        enteredAt: iso(enteredAt),
        ageingDays: daysBetween(enteredAt, now),
        overdue: !!deadline && now > deadline,
        note: input.reopenedForReview ? 'Returned by Compliance for another review.' : null,
      };
    }
    return {
      ...base,
      responsible: expected ?? NA,
      responsibleKnown: !!expected,
      status: 'WAITING',
      statusLabel: 'Not reached yet',
    };
  };

  const a = approval;
  const lineManager = review(
    1,
    'LINE_MANAGER',
    'Line Manager',
    input.hasLineManager,
    'Not used - no line manager on record',
    input.hasLineManager ? input.lineManagerName : null,
    a?.lineManagerAt,
    a?.lineManagerByName ?? null,
    a?.submittedAt,
    period?.lineManagerDeadlineAt,
    'Awaiting line manager'
  );
  const departmentManager = review(
    2,
    'DEPARTMENT_MANAGER',
    'Department Manager',
    input.hasDepartmentManager,
    'Not used - no separate department manager',
    input.hasDepartmentManager ? input.departmentManagerName : null,
    a?.departmentManagerAt,
    a?.departmentManagerByName ?? null,
    a?.lineManagerAt ?? a?.submittedAt,
    period?.departmentManagerDeadlineAt,
    'Awaiting department manager'
  );
  const compliance = review(
    3,
    'COMPLIANCE',
    'Compliance',
    true,
    '',
    // Any user holding the compliance approval permission may sign off - no
    // single owner is recorded until one does.
    'Compliance team (any compliance approver)',
    a?.complianceAt,
    a?.complianceByName ?? null,
    a?.departmentManagerAt ?? a?.lineManagerAt ?? a?.submittedAt,
    period?.complianceDeadlineAt,
    'Awaiting compliance'
  );
  if (compliance.status === 'CURRENT' || compliance.status === 'WAITING') compliance.responsibleKnown = false;

  const hr: LifecycleStage = {
    key: 'HR_ACKNOWLEDGEMENT',
    label: 'HR Acknowledgement',
    responsible: '—',
    responsibleKnown: false,
    status: 'NOT_IN_WORKFLOW',
    statusLabel: 'Not part of the current workflow',
    at: null,
    enteredAt: null,
    ageingDays: null,
    deadline: null,
    overdue: false,
    late: false,
    note: null,
  };

  const stages = [employee, lineManager, departmentManager, compliance, hr];
  const current = stages.find((s) => s.status === 'CURRENT' || s.status === 'RETURNED') ?? null;
  return {
    stages,
    currentKey: current?.key ?? null,
    complete: currentIdx === 4,
    lastReminderAt: iso(input.lastReminderAt),
  };
}
