/**
 * Steps that were taken before each KPI had its own dated record.
 *
 * The approval history (ApprovalEvent) has always kept who did what and when,
 * even where the date on the month itself was wiped by a later update. This
 * reads those steps back in order, so an earlier approval shows with its real
 * name and day. Pure and read-only: nothing is written, and nothing is guessed -
 * a step that no event describes is simply absent and reads "Not recorded".
 */
import { STAGE_ORDER, type ChainShape, type Level, type Stage } from './approvals';
import { kuwaitDay } from './dates';
import { reviewerRole, stageCredits, submitterRole, TRAIL_STAGES, type ActorFacts, type TrailRow } from './kpiWorkflow';

export interface OldEvent {
  id: string;
  action: string;
  /** The stage the KPI (or month) was at afterwards. */
  stage: string;
  /** Null for an event about the whole month. */
  kpiSubmissionId: string | null;
  comment: string;
  createdAt: Date;
  actor: OldActor;
}

export interface OldActor {
  name: string;
  /** The employee whose results these are. */
  isOwner: boolean;
  isAdmin: boolean;
  /** What the person is to this employee, from the reporting structure. */
  facts: ActorFacts;
}

const indexOf = (stage: string) => Math.max(0, STAGE_ORDER.indexOf(stage as Stage));
const LEVEL_OF_STEP: Level[] = ['LINE_MANAGER', 'DEPARTMENT_MANAGER', 'COMPLIANCE'];
const NUMBER = '(-?\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)';

/** A result cannot have been part of a submission made before it existed. */
const MARGIN_MS = 60_000;

export function replayOldEvents(
  sub: { id: string; createdAt: Date },
  kpiCode: string,
  shape: ChainShape,
  events: OldEvent[]
): { rows: TrailRow[]; cycle: number } {
  const rows: TrailRow[] = [];
  /** The step on record for each stage of the running cycle. */
  let live = new Map<string, TrailRow>();
  let cycle = 1;
  /** Index into STAGE_ORDER of the stage the KPI is waiting at; null = with the employee. */
  let at: number | null = null;

  const row = (e: OldEvent, kind: string, stage: string, over: Partial<TrailRow> = {}): TrailRow => ({
    id: `${e.id}:${sub.id}:${kind}:${stage}`,
    cycle,
    kind,
    stage,
    status: 'DONE',
    userName: e.actor.name,
    userRole: '',
    actionDate: kuwaitDay(e.createdAt),
    onBehalf: false,
    comment: '',
    previousValue: null,
    newValue: null,
    supersededOn: null,
    supersededByName: null,
    supersededNote: '',
    createdAt: e.createdAt,
    ...over,
  });
  const undo = (r: TrailRow, e: OldEvent, note: string) => {
    r.supersededOn = kuwaitDay(e.createdAt);
    r.supersededByName = e.actor.name;
    r.supersededNote = note;
  };
  const record = (e: OldEvent, stage: string, over: Partial<TrailRow>, again: boolean) => {
    const before = live.get(stage);
    if (before) {
      if (!again) return;
      // Approved a second time after an update: the first one stays in the history.
      if (before.status === 'DONE') undo(before, e, 'Approved again after the results were updated');
      else rows.splice(rows.indexOf(before), 1);
    }
    const r = row(e, 'STAGE', stage, over);
    rows.push(r);
    live.set(stage, r);
  };
  const pass = (e: OldEvent, from: number | null, to: number, approvedAs: Level | null) => {
    // A stage that was signed off existed then, whatever the reporting structure is today.
    const shapeThen = { ...shape, hasDepartmentManager: shape.hasDepartmentManager || approvedAs === 'DEPARTMENT_MANAGER' };
    for (const c of stageCredits({
      from: from === null ? null : STAGE_ORDER[from],
      to: STAGE_ORDER[to],
      approvedAs,
      actor: e.actor.facts,
      shape: shapeThen,
    })) {
      const na = c.status === 'NOT_APPLICABLE';
      record(
        e,
        c.stage,
        { status: c.status, userRole: c.role, comment: c.note, ...(na ? { userName: null, actionDate: null } : {}) },
        !na && approvedAs !== null
      );
    }
  };

  const mine = events
    .filter((e) => (e.kpiSubmissionId ? e.kpiSubmissionId === sub.id : sub.createdAt.getTime() <= e.createdAt.getTime() + MARGIN_MS))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());

  for (const e of mine) {
    const to = indexOf(e.stage);
    const { facts, isOwner, isAdmin } = e.actor;
    if (e.action === 'SUBMITTED' || e.action === 'VALUES_EDITED') {
      if (/^Cleared /.test(e.comment)) continue;
      const change = new RegExp(`(?:^|[\\s;])${kpiCode}: ${NUMBER} -> ${NUMBER}`, 'i').exec(e.comment);
      if (at === 3 && !e.kpiSubmissionId && !change) continue; // the month was updated around an approved KPI
      if (!live.has('SUBMISSION') && (at === null || e.action === 'SUBMITTED')) {
        record(e, 'SUBMISSION', { userRole: submitterRole(isOwner, facts, isAdmin), onBehalf: !isOwner }, false);
        pass(e, null, to, null);
        at = to;
      } else if (isOwner && at !== null && at > to) {
        continue; // the employee's own update never reached a KPI already signed off
      } else {
        if (at !== null && to > at) pass(e, at, to, null);
        at = to;
      }
      if (change && Number(change[1]) !== Number(change[2])) {
        const why = /Justification: ([\s\S]*)$/.exec(e.comment);
        rows.push(
          row(e, 'EDIT', 'SUBMISSION', {
            userRole: submitterRole(isOwner, facts, isAdmin),
            onBehalf: !isOwner,
            previousValue: Number(change[1]),
            newValue: Number(change[2]),
            comment: why ? why[1].trim() : '',
          })
        );
      }
    } else if (e.action === 'APPROVED') {
      if (at === 3) continue;
      if (to === 0) continue;
      // Reaching Compliance means the department manager's level signed off,
      // unless the employee only has a line manager and it was not waiting there.
      const lineOnly = shape.hasLineManager && !shape.hasDepartmentManager;
      const level: Level = to === 2 && at !== 1 && lineOnly ? 'LINE_MANAGER' : LEVEL_OF_STEP[to - 1];
      const from: number = Math.min(at ?? 0, to - 1);
      pass(e, from, to, level);
      at = to;
    } else if (e.action === 'REJECTED' || e.action === 'RETURNED') {
      const byCompliance = e.action === 'RETURNED' || at === 2;
      rows.push(
        row(e, 'REJECTION', TRAIL_STAGES[(at ?? 0) + 1] ?? 'COMPLIANCE', {
          userRole: byCompliance ? 'Compliance' : reviewerRole(at === 1 ? 'DEPARTMENT_MANAGER' : 'LINE_MANAGER', facts),
          comment: e.comment,
        })
      );
      if (e.action === 'REJECTED') {
        cycle++;
        live = new Map();
        at = null;
      } else {
        // Compliance used to hand a KPI back to the manager: same cycle, and
        // the levels above that point have to sign again.
        for (const s of TRAIL_STAGES.slice(to + 1, 4)) {
          const r = live.get(s);
          if (r) undo(r, e, 'Returned by Compliance');
          live.delete(s);
        }
        at = to;
      }
    } else if (e.action === 'REVERTED') {
      for (const s of TRAIL_STAGES.slice(to + 1)) {
        const r = live.get(s);
        if (r) undo(r, e, e.comment.replace(/\.$/, ''));
        live.delete(s);
      }
      at = to;
    }
  }
  return { rows, cycle };
}

/**
 * The old steps and the KPI's own record as one: cycles are numbered through,
 * and a step the record already has is not shown twice. While the KPI waits at
 * a stage, an old sign-off for that stage or a later one no longer counts.
 */
export function joinRecord(
  sub: { stage: string; submissionStatus: string; cycle: number },
  old: { rows: TrailRow[]; cycle: number },
  own: TrailRow[]
): { rows: TrailRow[]; cycle: number } {
  const shift = old.cycle - 1;
  const current = new Set(own.filter((r) => r.kind === 'STAGE' && r.cycle === 1 && !r.supersededOn).map((r) => r.stage));
  const waitingAt = TRAIL_STAGES.slice(sub.submissionStatus === 'REJECTED' ? 0 : indexOf(sub.stage) + 1);
  const earlier = old.rows
    .map((r) => {
      if (r.kind !== 'STAGE' || r.cycle !== old.cycle || r.supersededOn || sub.cycle !== 1) return r;
      return (waitingAt as string[]).includes(r.stage)
        ? { ...r, supersededOn: r.actionDate ?? r.createdAt, supersededNote: 'The results were updated afterwards' }
        : r;
    })
    .filter((r) => !(r.kind === 'STAGE' && r.cycle === old.cycle && !r.supersededOn && current.has(r.stage)));
  return { rows: [...earlier, ...own.map((r) => (shift ? { ...r, cycle: r.cycle + shift } : r))], cycle: sub.cycle + shift };
}
