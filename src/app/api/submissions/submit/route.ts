import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { canAccessProfile } from '@/lib/access';
import { getDueAssignments, getPeriod, periodIsEditable } from '@/lib/submissions';
import { computeScore, performanceStatus, weightedScore, normalizeManualInput } from '@/lib/scoring';
import { logAudit } from '@/lib/audit';
import { notifyUsers, managerUserIdsFor, complianceUserIds, submissionLink } from '@/lib/notify';
import { rateLimit } from '@/lib/rateLimit';
import { refreshMonthStage } from '@/lib/kpiApproval';
import {
  authorityOver,
  entryStage,
  getChainShape,
  employeeMayEdit,
  monthKey,
  monthWithinWindow,
  STAGE_LABEL,
  Stage,
} from '@/lib/approvals';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  employeeProfileId: z.string().min(1),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  idempotencyKey: z.string().min(8).max(100),
  /** Required when a reviewer changes a number the employee already submitted. */
  adjustmentReason: z.string().max(1000).optional(),
  entries: z
    .array(
      z.object({
        kpiAssignmentId: z.string().min(1),
        actualResult: z.number().finite(),
        comment: z.string().max(2000).optional(),
        version: z.number().int().optional(),
      })
    )
    .min(1),
});

/**
 * One button per employee: validates ALL due KPIs, requires an actual
 * result and at least one attachment for every KPI, computes scores and
 * saves everything in one transaction. Idempotent and concurrency-safe.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const body = bodySchema.parse(await req.json());

  if (!rateLimit(`submit:${ctx.user.id}`, 30, 60 * 1000)) {
    throw new ApiError(429, 'Too many submissions, slow down.');
  }

  const canSubmit = await canAccessProfile(ctx, body.employeeProfileId, true);
  if (!canSubmit) throw new ApiError(403, 'You cannot submit results for this employee.');

  const profile = await db.employeeProfile.findUnique({
    where: { id: body.employeeProfileId },
    include: { department: true },
  });
  if (!profile || !profile.isActive) throw new ApiError(404, 'Employee not found or inactive.');

  const authority = await authorityOver(
    {
      profileId: ctx.profile?.id ?? null,
      employeeId: ctx.profile?.employeeId ?? null,
      systemRole: ctx.user.systemRole,
      perms: ctx.perms,
    },
    profile.id
  );
  const isReviewer = authority.levels.length > 0;

  if (!monthWithinWindow(body.month, monthKey(new Date()), isReviewer)) {
    throw new ApiError(
      409,
      isReviewer
        ? 'Results can only be entered for the current month and the three months before it.'
        : 'You can only submit for the current month or the one before it.'
    );
  }

  const period = await getPeriod(body.month);
  const editable = periodIsEditable(period, true);
  if (!editable.editable) throw new ApiError(409, editable.reason || 'This month is not editable.');

  const existingApproval = await db.submissionApproval.findUnique({
    where: { employeeProfileId_submissionMonth: { employeeProfileId: profile.id, submissionMonth: body.month } },
  });
  const shape = await getChainShape(profile.id);

  const dueAssignments = await getDueAssignments(body.month, [profile.id]);
  if (dueAssignments.length === 0) throw new ApiError(400, 'No KPIs are due for this employee in this month.');

  const entriesByAssignment = new Map(body.entries.map((e) => [e.kpiAssignmentId, e]));

  // 1) Every due KPI must have an actual result
  const missingResults = dueAssignments.filter((a) => !entriesByAssignment.has(a.id));
  if (missingResults.length > 0) {
    throw new ApiError(
      400,
      `Missing actual results for: ${missingResults.map((a) => a.kpi.kpiCode).join(', ')}`
    );
  }
  // Reject entries that do not belong to this employee/month
  for (const e of body.entries) {
    if (!dueAssignments.some((a) => a.id === e.kpiAssignmentId)) {
      throw new ApiError(400, 'An entry references a KPI that is not due for this employee in this month.');
    }
  }

  // 2) Every KPI must have at least one attachment (uploaded beforehand onto the draft/existing submission)
  const existingSubs = await db.kpiSubmission.findMany({
    where: {
      submissionMonth: body.month,
      kpiAssignmentId: { in: dueAssignments.map((a) => a.id) },
    },
    include: { _count: { select: { attachments: { where: { kind: 'EVIDENCE' } } } } },
  });
  const subByAssignment = new Map(existingSubs.map((s) => [s.kpiAssignmentId, s]));
  const missingAttachments = dueAssignments.filter(
    (a) => (subByAssignment.get(a.id)?._count.attachments ?? 0) === 0
  );
  if (missingAttachments.length > 0) {
    throw new ApiError(
      400,
      `Attachment required for: ${missingAttachments.map((a) => a.kpi.kpiCode).join(', ')}`,
      'MISSING_ATTACHMENTS'
    );
  }

  // The employee keeps control of a KPI until the first reviewer signs it off (or
  // it is sent back to them). Once EVERY submitted KPI has moved past that point
  // there is nothing left for them to change.
  if (!isReviewer) {
    const submitted = existingSubs.filter((s) => s.submissionStatus !== 'DRAFT');
    if (submitted.length > 0 && submitted.every((s) => !employeeMayEdit(s, shape))) {
      throw new ApiError(
        409,
        existingApproval?.stage === 'APPROVED'
          ? 'These results are approved and can no longer be changed.'
          : 'A reviewer has already approved these results, so they can no longer be changed. Ask your manager to send them back if something is wrong.'
      );
    }
  }

  // A reviewer who changes a number the employee already submitted must say why.
  const adjustedCodes = isReviewer
    ? dueAssignments
        .filter((a) => {
          const ex = subByAssignment.get(a.id);
          return (
            ex &&
            ex.submissionStatus !== 'DRAFT' &&
            normalizeManualInput(entriesByAssignment.get(a.id)!.actualResult) !== ex.actualResult
          );
        })
        .map((a) => a.kpi.kpiCode)
    : [];
  const reason = (body.adjustmentReason ?? '').trim();
  if (adjustedCodes.length > 0 && reason.length < 3) {
    throw new ApiError(
      400,
      `A justification is required when you change a submitted result (${adjustedCodes.join(', ')}).`,
      'ADJUSTMENT_REASON_REQUIRED'
    );
  }

  // Idempotency: if this exact request was already processed, return success.
  const alreadyProcessed =
    existingSubs.length > 0 && existingSubs.every((s) => s.idempotencyKey === body.idempotencyKey);
  if (alreadyProcessed && existingSubs.length === dueAssignments.length) {
    return NextResponse.json({ ok: true, idempotent: true });
  }

  const onBehalf = !ctx.profile || ctx.profile.id !== profile.id;
  const belowThresholdCodes: string[] = [];
  const isUpdate = existingSubs.some((s) => s.submissionStatus !== 'DRAFT');

  // Where this month enters the approval chain. A manager who keys the numbers
  // in has effectively reviewed them already, so their own level is skipped.
  // It has to land on every KPI row as well as on the month: approval lives on
  // the individual KPI, and a row left on its default PENDING_LINE_MANAGER
  // while the month said "awaiting compliance" made the month-level button
  // offer an approval the rows could not take - it took two clicks to get
  // through.
  const stage = entryStage({ submitterLevels: authority.levels, ...shape });
  const changeLog: string[] = [];

  await db.$transaction(async (tx) => {
    for (const a of dueAssignments) {
      const entry = entriesByAssignment.get(a.id)!;
      const existing = subByAssignment.get(a.id);

      // Optimistic concurrency: reject when the row changed since the client loaded it.
      if (existing && entry.version !== undefined && existing.version !== entry.version) {
        throw new ApiError(
          409,
          `${a.kpi.kpiCode} was modified by someone else. Refresh and try again.`
        );
      }
      if (existing && existing.submissionStatus === 'LOCKED') {
        if (!isReviewer) continue; // approved KPIs are simply left as they are
        throw new ApiError(409, `${a.kpi.kpiCode} is locked and cannot be edited.`);
      }
      // The employee's own resubmission only touches KPIs still theirs; the ones a
      // reviewer has already signed off are left exactly where they are.
      if (existing && !isReviewer && !employeeMayEdit(existing, shape)) continue;

      const actual = normalizeManualInput(entry.actualResult);
      const score = computeScore({
        variance: a.kpi.varianceIndicator as 'U' | 'D',
        actual,
        target: a.target,
        matrixType: a.kpi.matrixType as 'UNIT' | 'TIME' | 'PERCENTAGE',
      });
      const perf = performanceStatus(a.kpi.varianceIndicator as 'U' | 'D', actual, a.target, a.threshold);
      if (perf === 'BELOW_THRESHOLD') belowThresholdCodes.push(a.kpi.kpiCode);
      const weighted = weightedScore(score, a.weight);

      if (existing && existing.submissionStatus !== 'DRAFT' && existing.actualResult !== actual) {
        changeLog.push(`${a.kpi.kpiCode}: ${existing.actualResult} -> ${actual}`);
      }
      const adjusted = !!existing && existing.submissionStatus !== 'DRAFT' && isReviewer && existing.actualResult !== actual;

      const snapshot = {
        targetAtSubmission: a.target,
        thresholdAtSubmission: a.threshold,
        weightAtSubmission: a.weight,
      };
      if (existing) {
        await tx.kpiSubmission.update({
          where: { id: existing.id },
          data: {
            ...(adjusted
              ? {
                  originalActualResult: existing.originalActualResult ?? existing.actualResult,
                  adjustmentReason: reason,
                  adjustedByUserId: ctx.user.id,
                }
              : {}),
            ...snapshot,
            actualResult: actual,
            normalizedActualResult: actual,
            calculatedScore: score,
            weightedScore: weighted,
            submissionStatus: existing.submissionStatus === 'DRAFT' ? 'SUBMITTED' : 'UPDATED',
            // A fresh set of numbers needs fresh sign-offs - same as the month.
            stage,
            performanceStatus: perf,
            comment: entry.comment ?? existing.comment,
            submittedByUserId: ctx.user.id,
            submittedOnBehalfOfEmployee: onBehalf,
            version: { increment: 1 },
            idempotencyKey: body.idempotencyKey,
            submittedAt: existing.submissionStatus === 'DRAFT' ? new Date() : existing.submittedAt,
          },
        });
      } else {
        await tx.kpiSubmission.create({
          data: {
            employeeProfileId: profile.id,
            kpiAssignmentId: a.id,
            submissionMonth: body.month,
            ...snapshot,
            actualResult: actual,
            normalizedActualResult: actual,
            calculatedScore: score,
            weightedScore: weighted,
            submissionStatus: 'SUBMITTED',
            stage,
            performanceStatus: perf,
            comment: entry.comment ?? '',
            submittedByUserId: ctx.user.id,
            submittedOnBehalfOfEmployee: onBehalf,
            version: 1,
            idempotencyKey: body.idempotencyKey,
          },
        });
      }
    }

    // Open (or re-open) the approval chain for this employee-month.
    const approval = await tx.submissionApproval.upsert({
      where: { employeeProfileId_submissionMonth: { employeeProfileId: profile.id, submissionMonth: body.month } },
      create: {
        employeeProfileId: profile.id,
        submissionMonth: body.month,
        stage,
        submittedByUserId: ctx.user.id,
      },
      update: {
        stage,
        submittedByUserId: ctx.user.id,
        submittedAt: new Date(),
        // A fresh set of numbers needs fresh sign-offs.
        lineManagerUserId: null, lineManagerAt: null,
        departmentManagerUserId: null, departmentManagerAt: null,
        complianceUserId: null, complianceAt: null,
      },
    });
    await refreshMonthStage(tx, profile.id, body.month);
    await tx.approvalEvent.create({
      data: {
        approvalId: approval.id,
        action: isUpdate ? 'VALUES_EDITED' : 'SUBMITTED',
        stage,
        userId: ctx.user.id,
        comment: [
          onBehalf ? `Entered by ${ctx.user.fullName} on behalf of the employee.` : '',
          changeLog.length > 0 ? `Changed: ${changeLog.join('; ')}.` : '',
          adjustedCodes.length > 0 ? `Justification: ${reason}` : '',
        ]
          .filter(Boolean)
          .join(' '),
      },
    });

    await logAudit(tx, {
      userId: ctx.user.id,
      action: isUpdate ? 'SUBMISSION_UPDATED' : 'SUBMISSION_CREATED',
      entityType: 'KpiSubmission',
      entityId: `${profile.employeeId}:${body.month}`,
      newValues: {
        employeeId: profile.employeeId,
        month: body.month,
        kpiCount: dueAssignments.length,
        onBehalf,
        approvalStage: stage,
      },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });

    // Notifications
    const managerIds = await managerUserIdsFor(profile.id);
    if (onBehalf && profile.userId) {
      await notifyUsers(tx, [profile.userId], {
        type: 'MANAGER_SUBMITTED',
        title: 'Results submitted on your behalf',
        message: `${ctx.user.fullName} submitted your KPI results for ${body.month}.`,
        entityType: 'KpiSubmission',
        entityId: profile.id,
        link: submissionLink(body.month, profile.id),
      });
    }
    // The line manager and department manager are told because it is now their
    // turn; compliance is told about every submission company-wide.
    await notifyUsers(tx, managerIds, {
      type: isUpdate ? 'SUBMISSION_UPDATED' : 'SUBMISSION_COMPLETED',
      title: isUpdate ? 'Submission updated - approval needed' : 'Submission awaiting your approval',
      message: `${profile.fullName} (${profile.employeeId}) ${isUpdate ? 'updated' : 'submitted'} KPI results for ${body.month}. Stage: ${STAGE_LABEL[stage]}.`,
      entityType: 'EmployeeProfile',
      entityId: profile.id,
      link: submissionLink(body.month, profile.id),
    });
    const complianceIds = (await complianceUserIds()).filter((id) => !managerIds.includes(id));
    await notifyUsers(tx, complianceIds, {
      type: 'SUBMISSION_COMPLETED',
      title: 'New KPI submission',
      message: `${profile.fullName} (${profile.employeeId}, ${profile.department?.name ?? 'no department'}) submitted results for ${body.month}. Stage: ${STAGE_LABEL[stage]}.`,
      entityType: 'EmployeeProfile',
      entityId: profile.id,
      link: submissionLink(body.month, profile.id),
    });
    if (belowThresholdCodes.length > 0) {
      await notifyUsers(tx, managerIds, {
        type: 'BELOW_THRESHOLD',
        title: 'KPI below threshold',
        message: `${profile.fullName}: below threshold on ${belowThresholdCodes.join(', ')} for ${body.month}.`,
        entityType: 'EmployeeProfile',
        entityId: profile.id,
        link: submissionLink(body.month, profile.id),
      });
    }
  });

  return NextResponse.json({ ok: true });
});
