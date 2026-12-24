import { Prisma } from '@prisma/client';
import { db } from './db';
import type { Ctx } from './api';
import { authorityIn, loadAuthorityContext, type ActorAuthority, type AuthorityContext, type ChainShape, type Level, type Stage } from './approvals';
import { dayAsDate, kuwaitDay } from './dates';
import { stageCredits, submitterRole, type ActorFacts, type TrailStage } from './kpiWorkflow';

type Tx = Prisma.TransactionClient;

/** The KPI a step belongs to. */
export interface TrailKpi {
  id: string;
  employeeProfileId: string;
  kpiAssignmentId: string;
  kpiCode: string;
  submissionMonth: string;
  cycle: number;
}

/** Who is acting, and what they really are to this employee. */
export interface ReviewActor {
  userId: string;
  name: string;
  isOwner: boolean;
  isAdmin: boolean;
  facts: ActorFacts;
  authority: ActorAuthority;
  shape: ChainShape;
}

export function actorOf(ctx: Ctx) {
  return {
    profileId: ctx.profile?.id ?? null,
    employeeId: ctx.profile?.employeeId ?? null,
    systemRole: ctx.user.systemRole,
    perms: ctx.perms,
  };
}

/** The manager roles a person really holds over an employee - administrator rights left aside. */
export function factsFor(
  context: AuthorityContext,
  person: { id: string | null; employeeId: string | null } | null,
  employee: { id: string; employeeId: string; directManagerEmployeeId: string | null }
): ActorFacts {
  const none = new Set<string>();
  const real = person
    ? authorityIn(context, { profileId: person.id, employeeId: person.employeeId, systemRole: 'EMPLOYEE', perms: none }, employee.id).levels
    : [];
  return {
    isDirectManager: !!person?.employeeId && person.id !== employee.id && employee.directManagerEmployeeId === person.employeeId,
    hasLineAuthority: real.includes('LINE_MANAGER'),
    isDepartmentManager: real.includes('DEPARTMENT_MANAGER'),
  };
}

/**
 * The acting person's authority over each of these employees - from the same
 * rules as before (approvals.ts) - together with the manager roles they really
 * hold, so a step is recorded under the right one.
 */
export async function reviewActors(
  ctx: Ctx,
  employeeProfileIds: string[],
  known?: AuthorityContext
): Promise<Map<string, ReviewActor>> {
  const ids = [...new Set(employeeProfileIds)];
  const [context, profiles] = await Promise.all([
    known ?? loadAuthorityContext(),
    db.employeeProfile.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        employeeId: true,
        directManagerEmployeeId: true,
        department: { select: { departmentManagerEmployeeId: true } },
      },
    }),
  ]);
  const actor = actorOf(ctx);
  const out = new Map<string, ReviewActor>();
  for (const p of profiles) {
    const isOwner = !!actor.profileId && actor.profileId === p.id;
    const deptManager = p.department?.departmentManagerEmployeeId ?? null;
    out.set(p.id, {
      userId: ctx.user.id,
      name: ctx.user.fullName,
      isOwner,
      isAdmin: actor.systemRole === 'SUPER_ADMIN' || actor.systemRole === 'ADMIN',
      facts: factsFor(context, { id: actor.profileId, employeeId: actor.employeeId }, p),
      authority: authorityIn(context, actor, p.id),
      shape: {
        hasLineManager: !!p.directManagerEmployeeId,
        hasDepartmentManager: !!deptManager && deptManager !== p.employeeId,
      },
    });
  }
  return out;
}

const stageKey = (submissionId: string, cycle: number, stage: string) => `S:${submissionId}:${cycle}:${stage}`;

function common(kpi: TrailKpi) {
  return {
    employeeProfileId: kpi.employeeProfileId,
    kpiSubmissionId: kpi.id,
    kpiAssignmentId: kpi.kpiAssignmentId,
    kpiCode: kpi.kpiCode,
    submissionMonth: kpi.submissionMonth,
    cycle: kpi.cycle,
  };
}

/** Records one stage of the current cycle - once. A step already on record is left exactly as it is. */
async function recordStage(
  tx: Tx,
  kpi: TrailKpi,
  s: { stage: TrailStage; status?: 'DONE' | 'NOT_APPLICABLE'; actor: ReviewActor; role: string; onBehalf?: boolean; note?: string }
) {
  const dedupeKey = stageKey(kpi.id, kpi.cycle, s.stage);
  if (await tx.kpiTrailEntry.findUnique({ where: { dedupeKey }, select: { id: true } })) return;
  const na = s.status === 'NOT_APPLICABLE';
  await tx.kpiTrailEntry.create({
    data: {
      ...common(kpi),
      kind: 'STAGE',
      stage: s.stage,
      status: s.status ?? 'DONE',
      userId: na ? null : s.actor.userId,
      userName: na ? null : s.actor.name,
      userRole: s.role,
      actionDate: na ? null : dayAsDate(kuwaitDay()),
      onBehalf: s.onBehalf ?? false,
      comment: s.note ?? '',
      dedupeKey,
    },
  });
}

/** The submission step, plus every review stage the submission passes on its way in. */
export async function recordSubmission(tx: Tx, kpi: TrailKpi, actor: ReviewActor, entry: Stage) {
  await recordStage(tx, kpi, {
    stage: 'SUBMISSION',
    actor,
    role: submitterRole(actor.isOwner, actor.facts, actor.isAdmin),
    onBehalf: !actor.isOwner,
  });
  await recordPassedStages(tx, kpi, actor, null, entry, null);
}

/** Every review stage passed between two points of the chain. */
export async function recordPassedStages(
  tx: Tx,
  kpi: TrailKpi,
  actor: ReviewActor,
  from: Stage | null,
  to: Stage,
  approvedAs: Level | null
) {
  for (const c of stageCredits({ from, to, approvedAs, actor: actor.facts, shape: actor.shape })) {
    await recordStage(tx, kpi, { stage: c.stage, status: c.status, actor, role: c.role, note: c.note });
  }
}

/** A changed actual value: before, after, who, when and why. */
export async function recordEdit(
  tx: Tx,
  kpi: TrailKpi,
  actor: ReviewActor,
  atStage: string,
  change: { from: number; to: number; reason: string }
) {
  const id = newId();
  await tx.kpiTrailEntry.create({
    data: {
      id,
      ...common(kpi),
      kind: 'EDIT',
      stage: atStage,
      userId: actor.userId,
      userName: actor.name,
      userRole: submitterRole(actor.isOwner, actor.facts, actor.isAdmin),
      actionDate: dayAsDate(kuwaitDay()),
      onBehalf: !actor.isOwner,
      comment: change.reason,
      previousValue: change.from,
      newValue: change.to,
      dedupeKey: id,
    },
  });
}

/** A rejection closes the cycle it happened in; its dates stay where they are. */
export async function recordRejection(tx: Tx, kpi: TrailKpi, actor: ReviewActor, atStage: string, role: string, comment: string) {
  await tx.kpiTrailEntry.create({
    data: {
      ...common(kpi),
      kind: 'REJECTION',
      stage: atStage,
      userId: actor.userId,
      userName: actor.name,
      userRole: role,
      actionDate: dayAsDate(kuwaitDay()),
      comment,
      // One rejection closes one cycle, so a second one for it cannot be written.
      dedupeKey: `R:${kpi.id}:${kpi.cycle}`,
    },
  });
}

/** The result was cleared; what was recorded about it stays. */
export async function recordCleared(tx: Tx, kpi: TrailKpi, by: { userId: string; name: string }, value: number) {
  const id = newId();
  await tx.kpiTrailEntry.create({
    data: {
      id,
      ...common(kpi),
      kind: 'CLEARED',
      stage: 'SUBMISSION',
      userId: by.userId,
      userName: by.name,
      actionDate: dayAsDate(kuwaitDay()),
      previousValue: value,
      dedupeKey: id,
    },
  });
}

/** An administrator took steps back: they are marked as undone, never removed. */
export async function supersedeStages(tx: Tx, kpi: TrailKpi, stages: TrailStage[], byName: string, note: string) {
  const rows = await tx.kpiTrailEntry.findMany({
    where: { dedupeKey: { in: stages.map((s) => stageKey(kpi.id, kpi.cycle, s)) } },
    select: { id: true },
  });
  for (const r of rows) {
    await tx.kpiTrailEntry.update({
      where: { id: r.id },
      data: { supersededOn: dayAsDate(kuwaitDay()), supersededByName: byName, supersededNote: note.slice(0, 900), dedupeKey: `X:${r.id}` },
    });
  }
}

/**
 * The cycle a brand-new result starts on: 1, or the next one when an earlier
 * result for the same KPI and month was cleared, so its history is not mixed up
 * with the new entry.
 */
export async function firstCycleFor(tx: Tx, kpiAssignmentId: string, submissionMonth: string): Promise<number> {
  const last = await tx.kpiTrailEntry.aggregate({ where: { kpiAssignmentId, submissionMonth }, _max: { cycle: true } });
  return (last._max.cycle ?? 0) + 1;
}

/**
 * HR acknowledgement of approved results. The caller has already left out the
 * ones that carry one; the unique key makes sure none can be written twice.
 */
export async function recordAcknowledgements(tx: Tx, kpis: TrailKpi[], by: { userId: string; name: string }) {
  const day = dayAsDate(kuwaitDay());
  // SQL Server allows about 2100 parameters in one statement.
  for (let i = 0; i < kpis.length; i += 80) {
    await tx.kpiTrailEntry.createMany({
      data: kpis.slice(i, i + 80).map((kpi) => ({
        ...common(kpi),
        kind: 'STAGE',
        stage: 'HR_ACKNOWLEDGEMENT',
        userId: by.userId,
        userName: by.name,
        userRole: 'HR',
        actionDate: day,
        dedupeKey: stageKey(kpi.id, kpi.cycle, 'HR_ACKNOWLEDGEMENT'),
      })),
    });
  }
}

/** Shape of the KPI every record function takes, from a loaded result. */
export function trailKpi(
  sub: { id: string; employeeProfileId: string; kpiAssignmentId: string; submissionMonth: string; cycle: number },
  kpiCode: string
): TrailKpi {
  return {
    id: sub.id,
    employeeProfileId: sub.employeeProfileId,
    kpiAssignmentId: sub.kpiAssignmentId,
    kpiCode,
    submissionMonth: sub.submissionMonth,
    cycle: sub.cycle,
  };
}

export function newId(): string {
  return globalThis.crypto.randomUUID();
}
