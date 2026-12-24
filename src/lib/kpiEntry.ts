import { Prisma } from '@prisma/client';
import { ApiError, Ctx } from './api';
import { logAudit } from './audit';
import { entryStage, type Stage } from './approvals';
import { recordEdit, recordPassedStages, recordSubmission, trailKpi, type ReviewActor } from './kpiTrail';
import { isOpenKpi, stageAfterEdit } from './kpiWorkflow';
import { computeScore, performanceStatus, weightedScore } from './scoring';
import { configForMonth } from './submissions';

type Tx = Prisma.TransactionClient;

/** A result with what is needed to score and describe it. */
export interface EntrySubmission {
  id: string;
  employeeProfileId: string;
  kpiAssignmentId: string;
  submissionMonth: string;
  cycle: number;
  stage: string;
  submissionStatus: string;
  actualResult: number;
  originalActualResult: number | null;
  calculatedScore: number;
  weightedScore: number;
  performanceStatus: string;
  comment: string;
  version: number;
  targetAtSubmission: number | null;
  thresholdAtSubmission: number | null;
  weightAtSubmission: number | null;
}
export interface EntryAssignment {
  target: number;
  threshold: number;
  weight: number;
  kpi: { kpiCode: string; varianceIndicator: string; matrixType: string };
}

/** The scored columns for an actual value - the same calculation everywhere. */
export function scoredColumns(a: EntryAssignment, actual: number, cfg: { target: number; threshold: number; weight: number }) {
  const variance = a.kpi.varianceIndicator as 'U' | 'D';
  const score = computeScore({ variance, actual, target: cfg.target, matrixType: a.kpi.matrixType as 'UNIT' | 'TIME' | 'PERCENTAGE' });
  return {
    actualResult: actual,
    normalizedActualResult: actual,
    calculatedScore: score,
    weightedScore: weightedScore(score, cfg.weight),
    performanceStatus: performanceStatus(variance, actual, cfg.target, cfg.threshold),
    targetAtSubmission: cfg.target,
    thresholdAtSubmission: cfg.threshold,
    weightAtSubmission: cfg.weight,
  };
}

/**
 * Saves a correction to ONE submitted result. The caller has checked that this
 * person may make it and that a reason was given.
 *
 * Nothing already recorded is reset: earlier approvals keep their names and
 * dates, and the change itself - value before, value after, reason, editor and
 * day - joins the KPI's record for whoever reviews it next. An open KPI stays
 * open until it is resubmitted; a manager correcting a result at their own
 * stage signs it off by doing so, as before; an administrator's edit leaves the
 * stage where it is.
 */
export async function saveEdit(
  tx: Tx,
  ctx: Ctx,
  actor: ReviewActor,
  sub: EntrySubmission,
  assignment: EntryAssignment,
  approvalId: string | null,
  change: { actual?: number; comment?: string; reason: string }
) {
  const kpiCode = assignment.kpi.kpiCode;
  const stage = sub.stage as Stage;
  const open = isOpenKpi(sub);
  // Scored against the configuration this month was recorded under.
  const scored = change.actual !== undefined ? scoredColumns(assignment, change.actual, configForMonth(assignment, sub)) : null;
  const valueChanged = !!scored && scored.actualResult !== sub.actualResult;
  const newStage = open || actor.isAdmin ? stage : stageAfterEdit(stage, actor.facts, actor.shape);

  const saved = await tx.kpiSubmission.updateMany({
    where: { id: sub.id, version: sub.version },
    data: {
      ...(scored ?? {}),
      ...(change.comment !== undefined ? { comment: change.comment } : {}),
      ...(valueChanged
        ? {
            originalActualResult: sub.originalActualResult ?? sub.actualResult,
            adjustmentReason: change.reason,
            adjustedByUserId: ctx.user.id,
          }
        : {}),
      stage: newStage,
      submissionStatus: open ? 'REJECTED' : newStage === 'APPROVED' && sub.submissionStatus === 'LOCKED' ? 'LOCKED' : 'UPDATED',
      version: { increment: 1 },
    },
  });
  if (saved.count === 0) throw new ApiError(409, `${kpiCode} was modified by someone else. Refresh and try again.`);

  const kpi = trailKpi(sub, kpiCode);
  if (valueChanged || change.reason) {
    await recordEdit(tx, kpi, actor, sub.stage, {
      from: sub.actualResult,
      to: scored?.actualResult ?? sub.actualResult,
      reason: change.reason,
    });
  }
  if (newStage !== stage) await recordPassedStages(tx, kpi, actor, stage, newStage, null);

  if (approvalId) {
    await tx.approvalEvent.create({
      data: {
        approvalId,
        action: 'VALUES_EDITED',
        stage: newStage,
        kpiSubmissionId: sub.id,
        kpiCode,
        userId: ctx.user.id,
        comment: valueChanged
          ? `${kpiCode}: ${sub.actualResult} -> ${scored!.actualResult}. Justification: ${change.reason}`
          : `${kpiCode}: comment updated${change.reason ? `. Justification: ${change.reason}` : ''}`,
      },
    });
  }
  await logAudit(tx, {
    userId: ctx.user.id,
    action: 'KPI_EDITED',
    entityType: 'KpiSubmission',
    entityId: sub.id,
    oldValues: {
      actualResult: sub.actualResult,
      calculatedScore: sub.calculatedScore,
      weightedScore: sub.weightedScore,
      performanceStatus: sub.performanceStatus,
      comment: sub.comment,
      stage,
      version: sub.version,
    },
    newValues: {
      ...(scored
        ? {
            actualResult: scored.actualResult,
            calculatedScore: scored.calculatedScore,
            weightedScore: scored.weightedScore,
            performanceStatus: scored.performanceStatus,
          }
        : {}),
      ...(change.comment !== undefined ? { comment: change.comment } : {}),
      ...(change.reason ? { reason: change.reason } : {}),
      stage: newStage,
      kpiCode,
      month: sub.submissionMonth,
      editedByAdminOverride: actor.isAdmin && stage === 'APPROVED',
    },
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });
  return { stage: newStage, scored, valueChanged, version: sub.version + 1 };
}

/**
 * Puts ONE open KPI back into the approval chain. Its new cycle starts here:
 * the submission is dated today and every stage needs a new sign-off. A manager
 * who resubmits it has reviewed it, so their own level is passed - the rule
 * that has always applied to results a manager enters.
 */
export async function resubmitKpi(
  tx: Tx,
  ctx: Ctx,
  actor: ReviewActor,
  sub: { id: string; employeeProfileId: string; kpiAssignmentId: string; submissionMonth: string; cycle: number },
  kpiCode: string,
  approvalId: string | null
): Promise<Stage> {
  const stage = entryStage({ submitterLevels: actor.authority.levels, ...actor.shape });
  const moved = await tx.kpiSubmission.updateMany({
    where: { id: sub.id, submissionStatus: 'REJECTED', cycle: sub.cycle },
    data: {
      submissionStatus: 'UPDATED',
      stage,
      submittedByUserId: ctx.user.id,
      submittedOnBehalfOfEmployee: !actor.isOwner,
      submittedAt: new Date(),
      lockedAt: null,
      version: { increment: 1 },
    },
  });
  if (moved.count === 0) throw new ApiError(409, `${kpiCode} has already been resubmitted. Refresh to see it.`);
  await recordSubmission(tx, trailKpi(sub, kpiCode), actor, stage);
  if (approvalId) {
    await tx.approvalEvent.create({
      data: {
        approvalId,
        action: 'SUBMITTED',
        stage,
        kpiSubmissionId: sub.id,
        kpiCode,
        userId: ctx.user.id,
        comment: `${kpiCode}: resubmitted after correction${actor.isOwner ? '' : ` by ${actor.name} on behalf of the employee`}.`,
      },
    });
  }
  await logAudit(tx, {
    userId: ctx.user.id,
    action: 'KPI_RESUBMITTED',
    entityType: 'KpiSubmission',
    entityId: sub.id,
    newValues: { kpiCode, month: sub.submissionMonth, cycle: sub.cycle, stage, onBehalf: !actor.isOwner },
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });
  return stage;
}
