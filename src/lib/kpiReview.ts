import { db } from './db';
import { ApiError, Ctx } from './api';
import { logAudit } from './audit';
import { notifyUsers, managerUserIdsFor, complianceUserIds, submissionLink } from './notify';
import { refreshMonthStage, refreshMonthStamps, submissionWithContext } from './kpiApproval';
import {
  authorityOver,
  actionableLevel,
  nextStageFor,
  employeeEntryStage,
  returnStageForCompliance,
  getChainShape,
  STAGE_LABEL,
  Stage,
} from './approvals';

/** A KPI that is back with the employee is nobody's to approve until they resubmit. */
export const NOT_REVIEWABLE = ['DRAFT', 'REJECTED'];

function actorOf(ctx: Ctx) {
  return {
    profileId: ctx.profile?.id ?? null,
    employeeId: ctx.profile?.employeeId ?? null,
    systemRole: ctx.user.systemRole,
    perms: ctx.perms,
  };
}

/**
 * Signs off ONE KPI at the level the actor holds for its current stage.
 *
 * Stages that do not apply to this employee (a department manager approving
 * their own department's results has no department stage above them, and a
 * department with no manager has none at all) are skipped, so a KPI never
 * lands on a stage nobody is allowed to act on.
 */
export async function approveOne(ctx: Ctx, submissionId: string, comment = '') {
  const submission = await submissionWithContext(submissionId);
  if (!submission) throw new ApiError(404, 'Result not found.');
  const kpiCode = submission.kpiAssignment.kpi.kpiCode;
  if (submission.submissionStatus === 'DRAFT') {
    throw new ApiError(409, `${kpiCode} has not been submitted yet, so there is nothing to approve.`);
  }
  if (submission.submissionStatus === 'REJECTED') {
    throw new ApiError(
      409,
      `${kpiCode} was sent back to the employee and cannot be approved until they resubmit it.`
    );
  }

  const currentStage = submission.stage as Stage;
  if (currentStage === 'APPROVED') throw new ApiError(409, `${kpiCode} is already fully approved.`);

  const authority = await authorityOver(actorOf(ctx), submission.employeeProfileId);
  const level = actionableLevel(authority.levels, currentStage);
  if (!level) {
    throw new ApiError(
      403,
      `You cannot approve ${kpiCode} at its current stage (${STAGE_LABEL[currentStage]}).`
    );
  }

  const shape = await getChainShape(submission.employeeProfileId);
  const nextStage = nextStageFor(level, shape);
  const approval = await db.submissionApproval.findUnique({
    where: {
      employeeProfileId_submissionMonth: {
        employeeProfileId: submission.employeeProfileId,
        submissionMonth: submission.submissionMonth,
      },
    },
  });

  let monthStage: Stage | null = null;
  await db.$transaction(async (tx) => {
    await tx.kpiSubmission.update({
      where: { id: submission.id },
      data: {
        stage: nextStage,
        // A KPI that has cleared the last gate is finished; locking it is what
        // stops it being edited by anyone but an administrator. A KPI that came
        // back from Compliance (REOPENED) is a normal one again once approved.
        ...(nextStage === 'APPROVED'
          ? { submissionStatus: 'LOCKED', lockedAt: new Date() }
          : submission.submissionStatus === 'REOPENED'
            ? { submissionStatus: 'UPDATED' }
            : {}),
      },
    });

    if (approval) {
      await tx.approvalEvent.create({
        data: {
          approvalId: approval.id,
          action: 'APPROVED',
          stage: nextStage,
          kpiSubmissionId: submission.id,
          kpiCode,
          userId: ctx.user.id,
          comment,
        },
      });
      await refreshMonthStamps(tx, submission.employeeProfileId, submission.submissionMonth, ctx.user.id, level);
      monthStage = await refreshMonthStage(tx, submission.employeeProfileId, submission.submissionMonth);
    }

    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'KPI_APPROVED',
      entityType: 'KpiSubmission',
      entityId: submission.id,
      oldValues: { stage: currentStage },
      newValues: {
        stage: nextStage,
        level,
        kpiCode,
        employeeId: submission.employee.employeeId,
        month: submission.submissionMonth,
      },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });

  // Only tell people when the whole month moves; a per-KPI step would be noise
  // on a month with a dozen of them.
  if (monthStage && monthStage !== approval?.stage) {
    const link = submissionLink(submission.submissionMonth, submission.employeeProfileId);
    if (monthStage === 'APPROVED' && submission.employee.userId) {
      await notifyUsers(db, [submission.employee.userId], {
        type: 'SUBMISSION_APPROVED',
        title: 'Your KPI results are approved',
        message: `Compliance approved your results for ${submission.submissionMonth}. Your scores are now visible.`,
        entityType: 'EmployeeProfile',
        entityId: submission.employeeProfileId,
        link,
      });
    } else if (monthStage !== 'APPROVED') {
      const recipients =
        monthStage === 'PENDING_COMPLIANCE'
          ? await complianceUserIds()
          : await managerUserIdsFor(submission.employeeProfileId);
      await notifyUsers(db, recipients, {
        type: 'APPROVAL_PENDING',
        title: 'Submission awaiting your approval',
        message: `${submission.employee.fullName} (${submission.employee.employeeId}) - ${submission.submissionMonth}. Stage: ${STAGE_LABEL[monthStage]}.`,
        entityType: 'EmployeeProfile',
        entityId: submission.employeeProfileId,
        link,
      });
    }
  }

  return {
    ok: true as const,
    kpiCode,
    stage: nextStage,
    stageLabel: STAGE_LABEL[nextStage],
    monthStage,
    monthStageLabel: monthStage ? STAGE_LABEL[monthStage] : null,
  };
}

/**
 * Sends ONE KPI back, with a mandatory reason.
 *
 *  - A line or department manager rejects it to the EMPLOYEE: the row becomes
 *    REJECTED, editable by them again, and re-enters the chain from the start
 *    when they resubmit.
 *  - Compliance returns it to the MANAGER below it (REOPENED): the manager
 *    corrects or re-confirms it and it travels back up to Compliance.
 *
 * Nothing is deleted. The reason is recorded on the approval history (and read
 * back from there for the person it was sent to); the previous number, scores
 * and attachments stay exactly as they were.
 */
export async function rejectOne(ctx: Ctx, submissionId: string, reason: string) {
  const why = reason.trim();
  if (why.length < 3) {
    throw new ApiError(400, 'A reason is required when rejecting a KPI - the person it goes back to needs to know what to fix.');
  }

  const submission = await submissionWithContext(submissionId);
  if (!submission) throw new ApiError(404, 'Result not found.');
  const kpiCode = submission.kpiAssignment.kpi.kpiCode;
  if (submission.submissionStatus === 'DRAFT') {
    throw new ApiError(409, `${kpiCode} has not been submitted yet, so there is nothing to reject.`);
  }
  if (submission.submissionStatus === 'REJECTED') {
    throw new ApiError(409, `${kpiCode} was already sent back to the employee.`);
  }
  const currentStage = submission.stage as Stage;
  if (currentStage === 'APPROVED') {
    throw new ApiError(409, `${kpiCode} is already approved. An administrator can send it back a stage.`);
  }

  const authority = await authorityOver(actorOf(ctx), submission.employeeProfileId);
  const level = actionableLevel(authority.levels, currentStage);
  if (!level) {
    throw new ApiError(
      403,
      `You cannot reject ${kpiCode} at its current stage (${STAGE_LABEL[currentStage]}).`
    );
  }

  const shape = await getChainShape(submission.employeeProfileId);
  const managerStage = level === 'COMPLIANCE' ? returnStageForCompliance(shape) : null;
  const toManager = managerStage !== null;
  const newStage: Stage = managerStage ?? employeeEntryStage(shape);
  const newStatus = toManager ? 'REOPENED' : 'REJECTED';
  const action = toManager ? 'RETURNED' : 'REJECTED';

  const approval = await db.submissionApproval.findUnique({
    where: {
      employeeProfileId_submissionMonth: {
        employeeProfileId: submission.employeeProfileId,
        submissionMonth: submission.submissionMonth,
      },
    },
  });

  await db.$transaction(async (tx) => {
    await tx.kpiSubmission.update({
      where: { id: submission.id },
      data: { stage: newStage, submissionStatus: newStatus, lockedAt: null },
    });
    if (approval) {
      await tx.approvalEvent.create({
        data: {
          approvalId: approval.id,
          action,
          stage: newStage,
          kpiSubmissionId: submission.id,
          kpiCode,
          userId: ctx.user.id,
          comment: why,
        },
      });
      await refreshMonthStage(tx, submission.employeeProfileId, submission.submissionMonth);
    }
    await logAudit(tx, {
      userId: ctx.user.id,
      action: toManager ? 'KPI_RETURNED' : 'KPI_REJECTED_BY_REVIEWER',
      entityType: 'KpiSubmission',
      entityId: submission.id,
      oldValues: { stage: currentStage, submissionStatus: submission.submissionStatus },
      newValues: {
        stage: newStage,
        submissionStatus: newStatus,
        kpiCode,
        employeeId: submission.employee.employeeId,
        month: submission.submissionMonth,
        reason: why,
      },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });

  const link = submissionLink(submission.submissionMonth, submission.employeeProfileId);
  if (toManager) {
    await notifyUsers(db, await managerUserIdsFor(submission.employeeProfileId), {
      type: 'APPROVAL_PENDING',
      title: 'Compliance returned a KPI to you',
      message: `${kpiCode} for ${submission.employee.fullName} (${submission.submissionMonth}): ${why}`,
      entityType: 'EmployeeProfile',
      entityId: submission.employeeProfileId,
      link,
    });
  } else if (submission.employee.userId) {
    await notifyUsers(db, [submission.employee.userId], {
      type: 'SUBMISSION_REJECTED',
      title: 'A KPI result was sent back to you',
      message: `${kpiCode} (${submission.submissionMonth}) was rejected by ${ctx.user.fullName}: ${why}`,
      entityType: 'EmployeeProfile',
      entityId: submission.employeeProfileId,
      link,
    });
  }

  return {
    ok: true as const,
    kpiCode,
    stage: newStage,
    stageLabel: STAGE_LABEL[newStage],
    submissionStatus: newStatus,
    returnedTo: toManager ? 'MANAGER' : 'EMPLOYEE',
  };
}
