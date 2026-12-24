/**
 * The dated workflow of one KPI result: Employee Submission -> Line Manager ->
 * Department Manager -> Compliance -> HR Acknowledgement.
 *
 * Pure rules, no database: what an action records, and how the recorded steps
 * read on screen. A KPI runs through the chain once per cycle; a rejection
 * closes the cycle and the resubmission starts the next one with fresh dates.
 * Nothing here changes who may approve what - that stays in approvals.ts.
 */
import {
  STAGE_LABEL,
  STAGE_ORDER,
  actionableLevel,
  employeeMayEdit,
  type ChainShape,
  type Level,
  type Stage,
} from './approvals';
import { toDay } from './dates';

export type TrailStage = 'SUBMISSION' | 'LINE_MANAGER' | 'DEPARTMENT_MANAGER' | 'COMPLIANCE' | 'HR_ACKNOWLEDGEMENT';

export const TRAIL_STAGES: TrailStage[] = [
  'SUBMISSION',
  'LINE_MANAGER',
  'DEPARTMENT_MANAGER',
  'COMPLIANCE',
  'HR_ACKNOWLEDGEMENT',
];

export const TRAIL_STAGE_LABEL: Record<TrailStage, string> = {
  SUBMISSION: 'Employee Submission',
  LINE_MANAGER: 'Line Manager Approval',
  DEPARTMENT_MANAGER: 'Department Manager Approval',
  COMPLIANCE: 'Compliance Approval',
  HR_ACKNOWLEDGEMENT: 'HR Acknowledgement',
};

/** What the actor really is to this employee, leaving administrator rights aside. */
export interface ActorFacts {
  /** The employee's own direct manager. */
  isDirectManager: boolean;
  /** Anywhere above the employee in the reporting line. */
  hasLineAuthority: boolean;
  /** The manager of the employee's department. */
  isDepartmentManager: boolean;
}

export const NO_FACTS: ActorFacts = { isDirectManager: false, hasLineAuthority: false, isDepartmentManager: false };

/** The review levels that come from the reporting structure, not from being an administrator. */
export function realLevels(f: ActorFacts): Level[] {
  const out: Level[] = [];
  if (f.hasLineAuthority) out.push('LINE_MANAGER');
  if (f.isDepartmentManager) out.push('DEPARTMENT_MANAGER');
  return out;
}

/** How an approver or rejecter is described next to their name. */
export function reviewerRole(level: Level, f: ActorFacts): string {
  if (level === 'COMPLIANCE') return 'Compliance';
  if (level === 'DEPARTMENT_MANAGER' && f.isDepartmentManager) return 'Department Manager';
  if (f.hasLineAuthority) return 'Line Manager';
  if (f.isDepartmentManager) return 'Department Manager';
  return 'Administrator';
}

/** How the person who submitted or edited is described: their relation to the employee. */
export function submitterRole(isOwner: boolean, f: ActorFacts, isAdmin: boolean): string {
  if (isOwner) return 'Employee';
  if (f.isDepartmentManager) return 'Department Manager';
  if (f.hasLineAuthority) return 'Line Manager';
  return isAdmin ? 'Administrator' : 'Compliance';
}

/** May this person correct and resubmit a rejected ("Open") KPI? */
export function mayWorkOnOpenKpi(isOwner: boolean, f: ActorFacts, isAdmin: boolean): boolean {
  return isOwner || f.hasLineAuthority || f.isDepartmentManager || isAdmin;
}

export interface StageCredit {
  stage: 'LINE_MANAGER' | 'DEPARTMENT_MANAGER' | 'COMPLIANCE';
  status: 'DONE' | 'NOT_APPLICABLE';
  role: string;
  note: string;
}

const LEVELS: Level[] = ['LINE_MANAGER', 'DEPARTMENT_MANAGER', 'COMPLIANCE'];

/**
 * What to record for every review stage a KPI passes in one action, going from
 * `from` (null = being submitted) to `to`.
 *
 * The chain has always skipped a manager's own level when they enter or correct
 * the numbers themselves, and let a department manager approve ahead of the
 * line manager. Those stages used to be left blank. Now each one says what
 * happened: signed off by this person on this day - only when they really hold
 * that role - or not applicable, with the reason.
 */
export function stageCredits(opts: {
  from: Stage | null;
  to: Stage;
  /** The level signed off, when the action is an approval. */
  approvedAs: Level | null;
  actor: ActorFacts;
  shape: ChainShape;
}): StageCredit[] {
  const { from, to, approvedAs, actor, shape } = opts;
  const start = from === null ? 0 : STAGE_ORDER.indexOf(from);
  const end = STAGE_ORDER.indexOf(to);
  const out: StageCredit[] = [];
  const done = (stage: Level, role: string, note = '') => out.push({ stage, status: 'DONE', role, note });
  const na = (stage: Level, note: string) => out.push({ stage, status: 'NOT_APPLICABLE', role: '', note });
  const own = from === null ? 'Approved by submitting the result' : 'Approved by correcting the result';

  for (let i = start; i < end; i++) {
    const level = LEVELS[i];
    if (approvedAs === level) {
      done(level, reviewerRole(level, actor));
      continue;
    }
    if (level === 'LINE_MANAGER') {
      if (!shape.hasLineManager) na(level, 'No line manager on record');
      else if (actor.isDirectManager) done(level, 'Line Manager', approvedAs ? 'Same person as the department manager' : own);
      else if (!approvedAs && actor.hasLineAuthority && !actor.isDepartmentManager) done(level, 'Line Manager', own);
      else if (actor.isDepartmentManager) {
        na(level, approvedAs ? 'Approved directly by the department manager' : 'Handled directly by the department manager');
      } else na(level, 'Handled by an administrator');
    } else if (level === 'DEPARTMENT_MANAGER') {
      if (!shape.hasDepartmentManager) na(level, 'No separate department manager');
      else if (actor.isDepartmentManager) done(level, 'Department Manager', own);
      else na(level, 'Handled by an administrator');
    }
  }
  return out;
}

/**
 * Where a result goes when a reviewer corrects it while it is under review: a
 * manager's own stage counts as signed off by them (as it always has); nothing
 * ever moves back, and no earlier approval is touched.
 */
export function stageAfterEdit(current: Stage, f: ActorFacts, shape: ChainShape): Stage {
  let next = STAGE_ORDER.indexOf(current);
  if (current === 'PENDING_LINE_MANAGER' && f.hasLineAuthority) next = Math.max(next, 1);
  if ((current === 'PENDING_LINE_MANAGER' || current === 'PENDING_DEPARTMENT_MANAGER') && f.isDepartmentManager) next = 2;
  if (next === 1 && !shape.hasDepartmentManager) next = 2;
  return STAGE_ORDER[next];
}

// ---------------------------------------------------------------------------
// Reading the record back
// ---------------------------------------------------------------------------

export interface TrailRow {
  id: string;
  cycle: number;
  kind: string;
  stage: string;
  status: string;
  userName: string | null;
  userRole: string;
  actionDate: Date | string | null;
  onBehalf: boolean;
  comment: string;
  previousValue: number | null;
  newValue: number | null;
  supersededOn: Date | string | null;
  supersededByName: string | null;
  supersededNote: string;
  createdAt: Date | string;
}

export type StageStatus =
  /** Recorded, with who and when. */
  | 'DONE'
  /** Where the KPI is now. */
  | 'CURRENT'
  /** Not reached yet. */
  | 'WAITING'
  | 'NOT_APPLICABLE'
  /** Passed, but who or when was never recorded. Shown as such, never guessed. */
  | 'NOT_RECORDED';

export interface StageView {
  key: TrailStage;
  label: string;
  status: StageStatus;
  name: string | null;
  role: string;
  /** YYYY-MM-DD */
  date: string | null;
  onBehalf: boolean;
  note: string;
}

/** The result's own state, as far as the workflow is concerned. */
export interface WorkflowSub {
  stage: string;
  submissionStatus: string;
  cycle: number;
}

/** A rejected KPI is "Open": back for correction, whatever run it is on. */
export function isOpenKpi(sub: { submissionStatus: string } | null | undefined): boolean {
  return sub?.submissionStatus === 'REJECTED';
}

const live = (r: TrailRow) => !r.supersededOn;

/**
 * The five stages of the current cycle. `fallback` is the submitter and day on
 * the result itself, used only when no submission step was ever recorded.
 */
export function buildKpiStages(
  sub: WorkflowSub | null,
  shape: ChainShape,
  rows: TrailRow[],
  fallback?: { name: string | null; date: Date | string | null; onBehalf: boolean } | null
): StageView[] {
  const waiting = !sub || sub.submissionStatus === 'DRAFT' || sub.submissionStatus === 'NOT_STARTED' || isOpenKpi(sub);
  const position = waiting ? 0 : STAGE_ORDER.indexOf(sub!.stage as Stage) + 1;
  const current = new Map(
    rows.filter((r) => r.kind === 'STAGE' && live(r) && sub && r.cycle === sub.cycle).map((r) => [r.stage, r])
  );

  return TRAIL_STAGES.map((key, i): StageView => {
    const base = { key, label: TRAIL_STAGE_LABEL[key], name: null, role: '', date: null, onBehalf: false, note: '' };
    const row = current.get(key);
    if (row) {
      return {
        ...base,
        status: row.status === 'NOT_APPLICABLE' ? 'NOT_APPLICABLE' : 'DONE',
        name: row.status === 'NOT_APPLICABLE' ? null : row.userName,
        role: row.userRole,
        date: row.status === 'NOT_APPLICABLE' ? null : toDay(row.actionDate),
        onBehalf: row.onBehalf,
        note: row.comment,
      };
    }
    if (i === position) return { ...base, status: 'CURRENT' };
    if (i < position) {
      if (key === 'SUBMISSION' && fallback && sub!.cycle === 1) {
        return { ...base, status: 'DONE', name: fallback.name, date: toDay(fallback.date), onBehalf: fallback.onBehalf };
      }
      if (key === 'LINE_MANAGER' && !shape.hasLineManager) {
        return { ...base, status: 'NOT_APPLICABLE', note: 'No line manager on record' };
      }
      if (key === 'DEPARTMENT_MANAGER' && !shape.hasDepartmentManager) {
        return { ...base, status: 'NOT_APPLICABLE', note: 'No separate department manager' };
      }
      return { ...base, status: 'NOT_RECORDED' };
    }
    if (key === 'LINE_MANAGER' && !shape.hasLineManager) {
      return { ...base, status: 'NOT_APPLICABLE', note: 'No line manager on record' };
    }
    if (key === 'DEPARTMENT_MANAGER' && !shape.hasDepartmentManager) {
      return { ...base, status: 'NOT_APPLICABLE', note: 'No separate department manager' };
    }
    return { ...base, status: 'WAITING' };
  });
}

export interface HistoryLine {
  id: string;
  kind: 'STAGE' | 'REJECTION' | 'EDIT' | 'CLEARED';
  label: string;
  name: string | null;
  role: string;
  date: string | null;
  notApplicable: boolean;
  onBehalf: boolean;
  comment: string;
  previousValue: number | null;
  newValue: number | null;
  /** "Undone by X on 24 Dec 2026" data, when the step was taken back later. */
  undone: { byName: string | null; date: string | null; note: string } | null;
}

export interface HistoryCycle {
  cycle: number;
  current: boolean;
  lines: HistoryLine[];
}

const KIND_LABEL: Record<string, string> = { REJECTION: 'Rejected', EDIT: 'Edited', CLEARED: 'Result cleared' };

/** Everything recorded for the KPI, newest cycle first, each in the order it happened. */
export function buildKpiHistory(rows: TrailRow[], currentCycle: number): HistoryCycle[] {
  const cycles = new Map<number, HistoryLine[]>();
  const order = (r: TrailRow) => new Date(r.createdAt).getTime();
  const rank = (r: TrailRow) => (r.kind === 'STAGE' ? TRAIL_STAGES.indexOf(r.stage as TrailStage) : 9);
  for (const r of [...rows].sort((a, b) => order(a) - order(b) || rank(a) - rank(b))) {
    const list = cycles.get(r.cycle) ?? [];
    list.push({
      id: r.id,
      kind: r.kind as HistoryLine['kind'],
      label: r.kind === 'STAGE' ? TRAIL_STAGE_LABEL[r.stage as TrailStage] ?? r.stage : KIND_LABEL[r.kind] ?? r.kind,
      name: r.userName,
      role: r.userRole,
      date: toDay(r.actionDate),
      notApplicable: r.status === 'NOT_APPLICABLE',
      onBehalf: r.onBehalf,
      comment: r.comment,
      previousValue: r.previousValue,
      newValue: r.newValue,
      undone: r.supersededOn ? { byName: r.supersededByName, date: toDay(r.supersededOn), note: r.supersededNote } : null,
    });
    cycles.set(r.cycle, list);
  }
  return [...cycles.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([cycle, lines]) => ({ cycle, current: cycle === currentCycle, lines }));
}

// ---------------------------------------------------------------------------
// Who may change a result
// ---------------------------------------------------------------------------

export interface EditActor {
  isOwner: boolean;
  isAdmin: boolean;
  facts: ActorFacts;
  authority: { levels: Level[] };
  shape: ChainShape;
}

/**
 * Why this person may not change this result right now - null when they may.
 *
 * A rejected ("Open") KPI belongs to the employee, their line managers and
 * their department manager, and stays correctable even when its month has been
 * closed since: the approver reopened exactly this KPI. Everything else follows
 * the rules that were already there.
 */
export function editRefusal(
  actor: EditActor,
  sub: { stage: string; submissionStatus: string },
  kpiCode: string,
  month: { editable: boolean; reason: string | null }
): { status: number; message: string } | null {
  if (isOpenKpi(sub)) {
    return mayWorkOnOpenKpi(actor.isOwner, actor.facts, actor.isAdmin)
      ? null
      : { status: 403, message: `${kpiCode} is open for correction by the employee, their line manager or their department manager.` };
  }
  if (actor.isAdmin) return null;
  const stage = sub.stage as Stage;
  if (stage === 'APPROVED') {
    return { status: 409, message: `${kpiCode} is approved and can no longer be edited. An administrator can send it back a stage first.` };
  }
  const asOwner = actor.isOwner && employeeMayEdit(sub, actor.shape);
  if (!asOwner && actor.authority.levels.length > 0) {
    if (!actionableLevel(actor.authority.levels, stage)) {
      return { status: 403, message: `${kpiCode} is at ${STAGE_LABEL[stage]} and is not yours to edit at this stage.` };
    }
  } else if (!asOwner) {
    return {
      status: 409,
      message: `${kpiCode} has already been approved by a reviewer (${STAGE_LABEL[stage]}) and can no longer be changed.`,
    };
  }
  if (!month.editable) return { status: 409, message: month.reason || 'This month is not editable.' };
  return null;
}
