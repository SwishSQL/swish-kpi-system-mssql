import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { canAccessProfile } from '@/lib/access';
import { getPeriod, periodIsEditable } from '@/lib/submissions';
import { logAudit } from '@/lib/audit';
import { normalizeManualInput } from '@/lib/scoring';
import { refreshMonthStage, submissionWithContext } from '@/lib/kpiApproval';
import { saveEdit } from '@/lib/kpiEntry';
import { recordCleared, reviewActors, trailKpi } from '@/lib/kpiTrail';
import { editRefusal, isOpenKpi } from '@/lib/kpiWorkflow';
import { authorityOver, monthKey, monthWithinWindow, STAGE_LABEL, Stage } from '@/lib/approvals';

export const dynamic = 'force-dynamic';

const patchSchema = z.object({
  actualResult: z.number().finite().optional(),
  comment: z.string().max(2000).optional(),
  /** Mandatory whenever a submitted number changes. */
  reason: z.string().max(1000).optional(),
});

/**
 * Edits ONE KPI's recorded result, independently of every other KPI the
 * employee holds. Who may do it, and when, is decided by editRefusal(); what is
 * kept of it - both values, the reason, the editor and the day - by saveEdit().
 *
 * An edit never sends a KPI back or removes an approval. Only a rejection
 * restarts the cycle, and only for the rejected KPI.
 */
export const PATCH = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  const body = patchSchema.parse(await req.json());
  if (body.actualResult === undefined && body.comment === undefined) {
    throw new ApiError(400, 'Nothing to change - send an actual result, a comment, or both.');
  }

  const submission = await submissionWithContext(params.id);
  if (!submission) throw new ApiError(404, 'Result not found.');
  const canSubmit = await canAccessProfile(ctx, submission.employeeProfileId, true);
  if (!canSubmit) throw new ApiError(403, 'You cannot change results for this employee.');

  const kpiCode = submission.kpiAssignment.kpi.kpiCode;
  if (submission.submissionStatus === 'DRAFT') {
    throw new ApiError(409, `${kpiCode} has not been submitted yet - enter its result and submit it.`);
  }
  const actor = (await reviewActors(ctx, [submission.employeeProfileId])).get(submission.employeeProfileId)!;
  const withinBacklog = monthWithinWindow(
    submission.submissionMonth,
    monthKey(new Date()),
    actor.authority.levels.length > 0 || actor.isAdmin
  );
  const month = periodIsEditable(await getPeriod(submission.submissionMonth), withinBacklog);
  const refusal = editRefusal(actor, submission, kpiCode, month);
  if (refusal) throw new ApiError(refusal.status, refusal.message);

  const actual = body.actualResult === undefined ? undefined : normalizeManualInput(body.actualResult);
  const reason = (body.reason ?? '').trim();
  if (actual !== undefined && actual !== submission.actualResult && reason.length < 3) {
    throw new ApiError(400, `A reason is required when you change a submitted result (${kpiCode}).`, 'ADJUSTMENT_REASON_REQUIRED');
  }

  const approval = await db.submissionApproval.findUnique({
    where: {
      employeeProfileId_submissionMonth: {
        employeeProfileId: submission.employeeProfileId,
        submissionMonth: submission.submissionMonth,
      },
    },
    select: { id: true },
  });
  let monthStage: Stage | null = null;
  const result = await db.$transaction(async (tx) => {
    const saved = await saveEdit(tx, ctx, actor, submission, submission.kpiAssignment, approval?.id ?? null, {
      actual,
      comment: body.comment,
      reason,
    });
    monthStage = await refreshMonthStage(tx, submission.employeeProfileId, submission.submissionMonth);
    return saved;
  });

  return NextResponse.json({
    ok: true,
    kpiCode,
    stage: result.stage,
    stageLabel: STAGE_LABEL[result.stage],
    open: isOpenKpi(submission),
    score: result.scored?.calculatedScore ?? submission.calculatedScore,
    performanceStatus: result.scored?.performanceStatus ?? submission.performanceStatus,
    monthStage,
  });
});

/**
 * Clears one KPI result: the recorded value, its attachments and its comment,
 * putting the row back to Not started so it can be entered again.
 *
 * This is a correction tool, not a way around the approval chain. An employee
 * cannot clear a result once it has gone up for review - that is the reviewer's
 * copy of the numbers - and an approved month can only be cleared by someone
 * with review authority, whose action is recorded on the chain.
 */
export const DELETE = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);

  const submission = await db.kpiSubmission.findUnique({
    where: { id: params.id },
    include: {
      kpiAssignment: { include: { kpi: true } },
      employee: { select: { id: true, employeeId: true, fullName: true } },
      _count: { select: { attachments: true } },
    },
  });
  if (!submission) throw new ApiError(404, 'Submission not found.');

  const canSubmit = await canAccessProfile(ctx, submission.employeeProfileId, true);
  if (!canSubmit) throw new ApiError(403, 'You cannot change results for this employee.');

  if (submission.submissionStatus === 'LOCKED') {
    throw new ApiError(409, 'This result is locked and cannot be cleared.');
  }

  const period = await getPeriod(submission.submissionMonth);
  const authority = await authorityOver(
    {
      profileId: ctx.profile?.id ?? null,
      employeeId: ctx.profile?.employeeId ?? null,
      systemRole: ctx.user.systemRole,
      perms: ctx.perms,
    },
    submission.employeeProfileId
  );
  const isReviewer = authority.levels.length > 0 || authority.isAdmin;

  const withinBacklog = monthWithinWindow(submission.submissionMonth, monthKey(new Date()), isReviewer);
  const editable = periodIsEditable(period, withinBacklog);
  if (!editable.editable) throw new ApiError(409, editable.reason || 'This month is not editable.');

  const approval = await db.submissionApproval.findUnique({
    where: {
      employeeProfileId_submissionMonth: {
        employeeProfileId: submission.employeeProfileId,
        submissionMonth: submission.submissionMonth,
      },
    },
  });
  if (approval && !isReviewer) {
    throw new ApiError(
      409,
      approval.stage === 'APPROVED'
        ? 'These results are approved and can no longer be cleared.'
        : `These results are already under review (${STAGE_LABEL[approval.stage as Stage]}) and can no longer be cleared.`
    );
  }

  // Anything else recorded for this employee-month decides whether the approval
  // chain still has something to review.
  const siblingCount = await db.kpiSubmission.count({
    where: {
      employeeProfileId: submission.employeeProfileId,
      submissionMonth: submission.submissionMonth,
      id: { not: submission.id },
      submissionStatus: { not: 'DRAFT' },
    },
  });

  await db.$transaction(async (tx) => {
    // What was recorded about it - who submitted, approved, edited - stays.
    if (submission.submissionStatus !== 'DRAFT') {
      await recordCleared(
        tx,
        trailKpi(submission, submission.kpiAssignment.kpi.kpiCode),
        { userId: ctx.user.id, name: ctx.user.fullName },
        submission.actualResult
      );
    }
    // Attachments go with it - the schema cascades them.
    await tx.kpiSubmission.delete({ where: { id: submission.id } });

    if (approval) {
      if (siblingCount === 0) {
        // Nothing left to sign off, so the chain closes rather than sitting
        // open on an empty month.
        await tx.submissionApproval.delete({ where: { id: approval.id } });
      } else {
        await tx.approvalEvent.create({
          data: {
            approvalId: approval.id,
            action: 'VALUES_EDITED',
            stage: approval.stage,
            userId: ctx.user.id,
            comment: `Cleared ${submission.kpiAssignment.kpi.kpiCode} (${submission.actualResult}).`,
          },
        });
      }
    }

    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'SUBMISSION_CLEARED',
      entityType: 'KpiSubmission',
      entityId: submission.id,
      oldValues: {
        employeeId: submission.employee.employeeId,
        employeeName: submission.employee.fullName,
        month: submission.submissionMonth,
        kpiCode: submission.kpiAssignment.kpi.kpiCode,
        kpiName: submission.kpiAssignment.kpi.kpiName,
        actualResult: submission.actualResult,
        calculatedScore: submission.calculatedScore,
        submissionStatus: submission.submissionStatus,
        attachments: submission._count.attachments,
        approvalStage: approval?.stage ?? null,
      },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });

  return NextResponse.json({
    ok: true,
    cleared: submission.kpiAssignment.kpi.kpiCode,
    approvalClosed: !!approval && siblingCount === 0,
  });
});
