/**
 * The approval chain of one employee-month, laid out stage by stage for the
 * Submissions screen: Employee -> Line Manager -> Department Manager ->
 * Compliance -> HR Acknowledgement.
 *
 * Built from the dated record of the month's KPIs (kpiWorkflow.ts), so a date
 * shown here is one that was recorded, stays when the month moves on, and
 * covers each KPI's current cycle only. Pure: nothing is invented - an unknown
 * approver reads "Not available", a stage passed before dates were kept reads
 * "Not recorded", and one that does not apply reads "Not Applicable".
 */
import { daysApart, fmtDay, toDay } from './dates';
import type { StageView } from './kpiWorkflow';

export type LifecycleStageKey = 'EMPLOYEE' | 'LINE_MANAGER' | 'DEPARTMENT_MANAGER' | 'COMPLIANCE' | 'HR_ACKNOWLEDGEMENT';

export type LifecycleStatus =
  /** Signed off / submitted for every KPI it applies to. */
  | 'DONE'
  /** Where at least one KPI is waiting now. */
  | 'CURRENT'
  /** Rejected KPIs are open for correction. */
  | 'RETURNED'
  /** Not reached yet. */
  | 'WAITING'
  | 'NOT_APPLICABLE'
  /** Passed, but who or when was never recorded. */
  | 'NOT_RECORDED';

export interface LifecycleStage {
  key: LifecycleStageKey;
  label: string;
  /** Who is (or was) responsible; "Not available" when the data does not say. */
  responsible: string;
  responsibleKnown: boolean;
  status: LifecycleStatus;
  statusLabel: string;
  /** The day this stage was completed - the latest one when KPIs differ. YYYY-MM-DD. */
  at: string | null;
  /** How many of the month's submitted KPIs have this step on record. */
  done: number;
  total: number;
  /** Days waiting so far (current stage) or days taken (completed stage). */
  ageingDays: number | null;
  /** The period's deadline for this stage, when one is set. YYYY-MM-DD. */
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
  /** Everything due is approved by Compliance. */
  complete: boolean;
  /** Last submission reminder emailed to the employee's department this month. YYYY-MM-DD. */
  lastReminderAt: string | null;
}

type D = Date | string | null | undefined;

/** One submitted KPI of the month (drafts and KPIs not started are left out). */
export interface LifecycleKpi {
  stages: StageView[];
  /** Rejected and open for correction. */
  open: boolean;
  /** The day it was rejected. */
  openedOn: D;
}

export interface LifecycleInput {
  now: Date;
  employeeName: string;
  /** Evidence attached but nothing submitted (DRAFT rows only). */
  hasDraft: boolean;
  /** KPIs due this month, submitted or not. */
  dueCount: number;
  kpis: LifecycleKpi[];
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

const NA = 'Not available';
const plural = (n: number) => `${n} KPI${n === 1 ? '' : 's'}`;
const latest = (days: (string | null)[]) => days.filter((d): d is string => !!d).sort().pop() ?? null;
const earliest = (days: (string | null)[]) => days.filter((d): d is string => !!d).sort()[0] ?? null;

/** "A", "A and B", "A, B and 2 others" - everyone who really acted, once each. */
function people(names: (string | null)[]): string | null {
  const list = [...new Set(names.filter((n): n is string => !!n))];
  if (list.length === 0) return null;
  if (list.length <= 2) return list.join(' and ');
  return `${list.slice(0, 2).join(', ')} and ${list.length - 2} other${list.length === 3 ? '' : 's'}`;
}

export function buildSubmissionLifecycle(input: LifecycleInput): SubmissionLifecycle {
  const { kpis, period } = input;
  const today = toDay(input.now)!;
  const total = kpis.length;
  const open = kpis.filter((k) => k.open);

  const stage = (
    i: number,
    key: LifecycleStageKey,
    label: string,
    opts: { applicable: boolean; expected: string | null; expectedKnown?: boolean; deadlineAt: D; doneLabel: string; currentLabel: string }
  ): LifecycleStage => {
    const views = kpis.map((k) => k.stages[i]);
    const by = (s: string) => views.filter((v) => v.status === s);
    const done = by('DONE');
    const current = kpis.filter((k) => k.stages[i].status === 'CURRENT');
    const at = latest(done.map((v) => v.date));
    const deadline = toDay(opts.deadlineAt);
    const base = {
      key,
      label,
      at,
      done: done.length,
      total,
      ageingDays: null as number | null,
      deadline,
      overdue: false,
      late: !!deadline && !!at && at > deadline,
      note: null as string | null,
    };
    const actors = people(done.map((v) => v.name));
    const notes = [...new Set([...done, ...by('NOT_APPLICABLE')].map((v) => v.note).filter(Boolean))];

    if (current.length > 0) {
      // Waiting since the last recorded step before this one.
      const since = earliest(current.map((k) => (k.open ? toDay(k.openedOn) : latest(k.stages.slice(0, i).map((v) => v.date)))));
      const returned = i === 0 && open.length > 0;
      const waitingFor = opts.expected ?? NA;
      return {
        ...base,
        responsible: done.length > 0 && actors ? actors : waitingFor,
        responsibleKnown: done.length > 0 ? !!actors : (opts.expectedKnown ?? !!opts.expected),
        status: returned ? 'RETURNED' : 'CURRENT',
        statusLabel: returned ? `${plural(open.length)} open for correction` : opts.currentLabel,
        ageingDays: daysApart(since, today),
        overdue: !!deadline && today > deadline,
        note:
          current.length < total
            ? `${current.length} of ${plural(total)} still here${done.length > 0 && opts.expected && i > 0 ? `, with ${opts.expected}` : ''}.`
            : null,
      };
    }
    if (done.length > 0) {
      const before = latest(kpis.map((k) => latest(k.stages.slice(0, i).map((v) => v.date))));
      const partial = done.length < total;
      return {
        ...base,
        responsible: actors ?? NA,
        responsibleKnown: !!actors,
        status: views.some((v) => v.status === 'WAITING') ? 'WAITING' : 'DONE',
        statusLabel: partial ? `${opts.doneLabel} - ${done.length} of ${plural(total)}` : opts.doneLabel,
        ageingDays: i === 0 ? null : daysApart(before, at),
        note:
          i === 0
            ? done.some((v) => v.onBehalf)
              ? 'Submitted on behalf of the employee.'
              : null
            : (notes[0] ? `${notes[0]}.` : null),
      };
    }
    if (total > 0 && by('NOT_APPLICABLE').length === total) {
      return { ...base, responsible: '', responsibleKnown: false, status: 'NOT_APPLICABLE', statusLabel: 'Not Applicable', note: notes[0] ? `${notes[0]}.` : null };
    }
    if (total === 0 && !opts.applicable) {
      return { ...base, responsible: '', responsibleKnown: false, status: 'NOT_APPLICABLE', statusLabel: 'Not Applicable' };
    }
    if (by('NOT_RECORDED').length > 0) {
      return {
        ...base,
        responsible: NA,
        responsibleKnown: false,
        status: 'NOT_RECORDED',
        statusLabel: 'Not recorded',
        note: 'Passed without a recorded name or date.',
      };
    }
    return {
      ...base,
      responsible: opts.expected ?? NA,
      responsibleKnown: opts.expectedKnown ?? !!opts.expected,
      status: 'WAITING',
      statusLabel: 'Not reached yet',
    };
  };

  let employee: LifecycleStage;
  if (total === 0) {
    const deadline = toDay(period?.deadlineAt);
    const grace = toDay(period?.gracePeriodEndsAt);
    employee = {
      key: 'EMPLOYEE',
      label: 'Employee Submission',
      responsible: input.employeeName,
      responsibleKnown: true,
      status: 'CURRENT',
      statusLabel: input.hasDraft ? 'Evidence uploaded, not submitted' : 'Not submitted',
      at: null,
      done: 0,
      total: 0,
      ageingDays: daysApart(period?.opensAt, today),
      deadline,
      overdue: !!deadline && today > deadline,
      late: false,
      note: grace ? `Grace period until ${fmtDay(grace)}.` : null,
    };
  } else {
    employee = stage(0, 'EMPLOYEE', 'Employee Submission', {
      applicable: true,
      expected: input.employeeName,
      deadlineAt: period?.deadlineAt,
      doneLabel: 'Submitted',
      currentLabel: 'Not submitted',
    });
  }

  const stages: LifecycleStage[] = [
    employee,
    stage(1, 'LINE_MANAGER', 'Line Manager Approval', {
      applicable: input.hasLineManager,
      expected: input.hasLineManager ? input.lineManagerName : null,
      deadlineAt: period?.lineManagerDeadlineAt,
      doneLabel: 'Approved',
      currentLabel: 'Awaiting line manager',
    }),
    stage(2, 'DEPARTMENT_MANAGER', 'Department Manager Approval', {
      applicable: input.hasDepartmentManager,
      expected: input.hasDepartmentManager ? input.departmentManagerName : null,
      deadlineAt: period?.departmentManagerDeadlineAt,
      doneLabel: 'Approved',
      currentLabel: 'Awaiting department manager',
    }),
    stage(3, 'COMPLIANCE', 'Compliance Approval', {
      applicable: true,
      // Any user holding the compliance approval permission may sign off - no
      // single owner is recorded until one does.
      expected: 'Compliance team',
      expectedKnown: false,
      deadlineAt: period?.complianceDeadlineAt,
      doneLabel: 'Approved',
      currentLabel: 'Awaiting compliance',
    }),
    stage(4, 'HR_ACKNOWLEDGEMENT', 'HR Acknowledgement', {
      applicable: true,
      expected: 'HR',
      expectedKnown: false,
      deadlineAt: null,
      doneLabel: 'Acknowledged',
      currentLabel: 'Awaiting HR',
    }),
  ];
  const current = stages.find((s) => s.status === 'CURRENT' || s.status === 'RETURNED') ?? null;
  return {
    stages,
    currentKey: current?.key ?? null,
    complete: total > 0 && total >= input.dueCount && kpis.every((k) => ['CURRENT', 'DONE'].includes(k.stages[4].status)),
    lastReminderAt: toDay(input.lastReminderAt),
  };
}
