import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { canAccessProfile } from '@/lib/access';
import { getDueAssignments, getPeriod, periodIsEditable } from '@/lib/submissions';
import { normalizeManualInput } from '@/lib/scoring';
import { logAudit } from '@/lib/audit';
import { notifyUsers, managerUserIdsFor, complianceUserIds, submissionLink } from '@/lib/notify';
import { rateLimit } from '@/lib/rateLimit';
import { refreshMonthStage } from '@/lib/kpiApproval';
import { resubmitKpi, saveEdit, scoredColumns } from '@/lib/kpiEntry';
import { firstCycleFor, recordSubmission, reviewActors, trailKpi } from '@/lib/kpiTrail';
import { editRefusal, isOpenKpi, mayWorkOnOpenKpi } from '@/lib/kpiWorkflow';
import { entryStage, monthKey, monthWithinWindow, STAGE_LABEL, Stage } from '@/lib/approvals';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  employeeProfileId: z.string().min(1),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  idempotencyKey: z.string().min(8).max(100),
  /** One reason for every changed number, when they do not carry their own. */
  adjustmentReason: z.string().max(1000).optional(),
  entries: z
    .array(
      z.object({
        kpiAssignmentId: z.string().min(1),
        actualResult: z.number().finite(),
        comment: z.string().max(2000).optional(),
        version: z.number().int().optional(),
        /** Why this KPI's submitted number is being changed. */
        reason: z.string().max(1000).optional(),
      })
    )
    .min(1),
});

/**
 * One button per employee: every KPI not submitted yet needs an actual result
 * and at least one attachment, and goes in together, in one transaction.
 * KPIs already in review or approved are left alone unless their own value was
 * changed. Idempotent and concurrency-safe.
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

  const actor = (await reviewActors(ctx, [profile.id])).get(profile.id)!;
  const isReviewer = actor.authority.levels.length > 0;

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

  const dueAssignments = await getDueAssignments(body.month, [profile.id]);
  if (dueAssignments.length === 0) throw new ApiError(400, 'No KPIs are due for this employee in this month.');

  const entriesByAssignment = new Map(body.entries.map((e) => [e.kpiAssignmentId, e]));

  // Reject entries that do not belong to this employee/month
  for (const e of body.entries) {
    if (!dueAssignments.some((a) => a.id === e.kpiAssignmentId)) {
      throw new ApiError(400, 'An entry references a KPI that is not due for this employee in this month.');
    }
  }

  const existingSubs = await db.kpiSubmission.findMany({
    where: {
      submissionMonth: body.month,
      kpiAssignmentId: { in: dueAssignments.map((a) => a.id) },
    },
    include: { _count: { select: { attachments: { where: { kind: 'EVIDENCE' } } } } },
  });
  const subByAssignment = new Map(existingSubs.map((s) => [s.kpiAssignmentId, s]));

  // Idempotency: if this exact request was already processed, return success.
  if (existingSubs.some((s) => s.idempotencyKey === body.idempotencyKey)) {
    return NextResponse.json({ ok: true, idempotent: true });
  }

  // What pressing Submit means for each KPI:
  //   first   - never submitted: it enters the approval chain;
  //   again   - rejected and open: it goes back in, starting a new cycle;
  //   edited  - in review with a different number or comment: corrected in place;
  //   (none)  - in review or approved and unchanged: not touched at all, so its
  //             approvals and their dates stay exactly as they are.
  type Existing = (typeof existingSubs)[number];
  const first: { a: (typeof dueAssignments)[number]; existing: Existing | null }[] = [];
  const again: { a: (typeof dueAssignments)[number]; existing: Existing }[] = [];
  const edited: { a: (typeof dueAssignments)[number]; existing: Existing }[] = [];
  const mayCorrect = mayWorkOnOpenKpi(actor.isOwner, actor.facts, actor.isAdmin);
  for (const a of dueAssignments) {
    const existing = subByAssignment.get(a.id) ?? null;
    const entry = entriesByAssignment.get(a.id);
    if (!existing || existing.submissionStatus === 'DRAFT') {
      first.push({ a, existing });
      continue;
    }
    if (!entry) continue;
    if (isOpenKpi(existing)) {
      if (mayCorrect) again.push({ a, existing });
      continue;
    }
    const changed =
      normalizeManualInput(entry.actualResult) !== existing.actualResult ||
      (entry.comment !== undefined && entry.comment !== existing.comment);
    if (!changed) continue;
    const refusal = editRefusal(actor, existing, a.kpi.kpiCode, editable);
    if (refusal) throw new ApiError(refusal.status, refusal.message);
    edited.push({ a, existing });
  }
  if (first.length + again.length + edited.length === 0) {
    throw new ApiError(
      409,
      existingApproval?.stage === 'APPROVED'
        ? 'These results are approved and can no longer be changed.'
        : 'Nothing to submit - every KPI is already in review and none of the values changed.'
    );
  }

  // 1) Every KPI being submitted for the first time must have an actual result
  const missingResults = first.filter(({ a }) => !entriesByAssignment.has(a.id));
  if (missingResults.length > 0) {
    throw new ApiError(400, `Missing actual results for: ${missingResults.map(({ a }) => a.kpi.kpiCode).join(', ')}`);
  }

  // 2) ... and, like a resubmitted one, at least one attachment (uploaded beforehand)
  const missingAttachments = [...first, ...again].filter(({ existing }) => (existing?._count.attachments ?? 0) === 0);
  if (missingAttachments.length > 0) {
    throw new ApiError(
      400,
      `Attachment required for: ${missingAttachments.map(({ a }) => a.kpi.kpiCode).join(', ')}`,
      'MISSING_ATTACHMENTS'
    );
  }

  // 3) Changing a number that was already submitted needs a reason for each KPI.
  const reasonFor = (assignmentId: string) =>
    (entriesByAssignment.get(assignmentId)?.reason ?? body.adjustmentReason ?? '').trim();
  const unexplained = [...again, ...edited].filter(
    ({ a, existing }) =>
      normalizeManualInput(entriesByAssignment.get(a.id)!.actualResult) !== existing.actualResult && reasonFor(a.id).length < 3
  );
  if (unexplained.length > 0) {
    throw new ApiError(
      400,
      `A reason is required when you change a submitted result (${unexplained.map(({ a }) => a.kpi.kpiCode).join(', ')}).`,
      'ADJUSTMENT_REASON_REQUIRED'
    );
  }

  // Optimistic concurrency: reject when a row changed since the client loaded it.
  for (const { a, existing } of [...first, ...again, ...edited]) {
    const entry = entriesByAssignment.get(a.id)!;
    if (existing && entry.version !== undefined && existing.version !== entry.version) {
      throw new ApiError(409, `${a.kpi.kpiCode} was modified by someone else. Refresh and try again.`);
    }
  }

  const onBehalf = !actor.isOwner;
  const belowThresholdCodes: string[] = [];
  const isUpdate = first.length === 0;

  // Where a submission enters the approval chain. A manager who keys the
  // numbers in has effectively reviewed them already, so their own level is
  // skipped (and recorded as theirs - see recordSubmission).
  const stage = entryStage({ submitterLevels: actor.authority.levels, ...actor.shape });
  let monthStage: Stage = stage;

  await db.$transaction(async (tx) => {
    // The month's own record is opened once and never emptied again: the
    // sign-offs on it are earlier people's, not this submission's to remove.
    const approval =
      existingApproval ??
      (await tx.submissionApproval.create({
        data: { employeeProfileId: profile.id, submissionMonth: body.month, stage, submittedByUserId: ctx.user.id },
      }));

    for (const { a, existing } of first) {
      const entry = entriesByAssignment.get(a.id)!;
      const scored = scoredColumns(a, normalizeManualInput(entry.actualResult), a);
      if (scored.performanceStatus === 'BELOW_THRESHOLD') belowThresholdCodes.push(a.kpi.kpiCode);
      const data = {
        ...scored,
        submissionStatus: 'SUBMITTED',
        stage,
        comment: entry.comment ?? existing?.comment ?? '',
        submittedByUserId: ctx.user.id,
        submittedOnBehalfOfEmployee: onBehalf,
        idempotencyKey: body.idempotencyKey,
        submittedAt: new Date(),
      };
      const saved = existing
        ? await tx.kpiSubmission.update({ where: { id: existing.id }, data: { ...data, version: { increment: 1 } } })
        : await tx.kpiSubmission.create({
            data: {
              employeeProfileId: profile.id,
              kpiAssignmentId: a.id,
              submissionMonth: body.month,
              ...data,
              version: 1,
              cycle: await firstCycleFor(tx, a.id, body.month),
            },
          });
      await recordSubmission(tx, trailKpi(saved, a.kpi.kpiCode), actor, stage);
    }

    for (const { a, existing } of [...again, ...edited]) {
      const entry = entriesByAssignment.get(a.id)!;
      const actual = normalizeManualInput(entry.actualResult);
      const comment = entry.comment !== undefined && entry.comment !== existing.comment ? entry.comment : undefined;
      if (actual !== existing.actualResult || comment !== undefined) {
        const r = await saveEdit(tx, ctx, actor, existing, a, approval.id, {
          ...(actual !== existing.actualResult ? { actual } : {}),
          comment,
          reason: actual !== existing.actualResult ? reasonFor(a.id) : '',
        });
        if (r.scored?.performanceStatus === 'BELOW_THRESHOLD') belowThresholdCodes.push(a.kpi.kpiCode);
      }
    }
    for (const { a, existing } of again) await resubmitKpi(tx, ctx, actor, existing, a.kpi.kpiCode, approval.id);

    if (first.length > 0) {
      await tx.approvalEvent.create({
        data: {
          approvalId: approval.id,
          action: 'SUBMITTED',
          stage,
          userId: ctx.user.id,
          comment: onBehalf ? `Entered by ${ctx.user.fullName} on behalf of the employee.` : '',
        },
      });
    }
    monthStage = (await refreshMonthStage(tx, profile.id, body.month)) ?? stage;

    await logAudit(tx, {
      userId: ctx.user.id,
      action: isUpdate ? 'SUBMISSION_UPDATED' : 'SUBMISSION_CREATED',
      entityType: 'KpiSubmission',
      entityId: `${profile.employeeId}:${body.month}`,
      newValues: {
        employeeId: profile.employeeId,
        month: body.month,
        kpiCount: first.length,
        ...(again.length ? { resubmitted: again.map(({ a }) => a.kpi.kpiCode) } : {}),
        ...(edited.length ? { edited: edited.map(({ a }) => a.kpi.kpiCode) } : {}),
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
      message: `${profile.fullName} (${profile.employeeId}) ${isUpdate ? 'updated' : 'submitted'} KPI results for ${body.month}. Stage: ${STAGE_LABEL[monthStage]}.`,
      entityType: 'EmployeeProfile',
      entityId: profile.id,
      link: submissionLink(body.month, profile.id),
    });
    const complianceIds = (await complianceUserIds()).filter((id) => !managerIds.includes(id));
    await notifyUsers(tx, complianceIds, {
      type: 'SUBMISSION_COMPLETED',
      title: 'New KPI submission',
      message: `${profile.fullName} (${profile.employeeId}, ${profile.department?.name ?? 'no department'}) submitted results for ${body.month}. Stage: ${STAGE_LABEL[monthStage]}.`,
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
