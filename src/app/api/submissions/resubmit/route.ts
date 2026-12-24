import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { canAccessProfile } from '@/lib/access';
import { STAGE_LABEL, type Stage } from '@/lib/approvals';
import { refreshMonthStage } from '@/lib/kpiApproval';
import { resubmitKpi } from '@/lib/kpiEntry';
import { reviewActors } from '@/lib/kpiTrail';
import { mayWorkOnOpenKpi } from '@/lib/kpiWorkflow';
import { complianceUserIds, managerUserIdsFor, notifyUsers, submissionLink } from '@/lib/notify';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ ids: z.array(z.string().min(1)).min(1).max(100) });

/**
 * Resubmits rejected ("Open") KPIs of one employee-month after correction. Only
 * the KPIs named here move: each starts a new approval cycle with new dates,
 * and every other KPI of the month stays exactly where it is.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const ids = [...new Set(bodySchema.parse(await req.json()).ids)];
  const subs = await db.kpiSubmission.findMany({
    where: { id: { in: ids } },
    include: {
      kpiAssignment: { include: { kpi: true } },
      employee: { select: { id: true, employeeId: true, fullName: true, userId: true } },
      _count: { select: { attachments: { where: { kind: 'EVIDENCE' } } } },
    },
  });
  if (subs.length !== ids.length) throw new ApiError(404, 'One of the selected results no longer exists. Refresh and try again.');
  const { employeeProfileId, submissionMonth, employee } = subs[0];
  if (subs.some((s) => s.employeeProfileId !== employeeProfileId || s.submissionMonth !== submissionMonth)) {
    throw new ApiError(400, 'Resubmit the KPIs of one employee and one month at a time.');
  }
  if (!(await canAccessProfile(ctx, employeeProfileId, true))) {
    throw new ApiError(403, 'You cannot submit results for this employee.');
  }
  const actor = (await reviewActors(ctx, [employeeProfileId])).get(employeeProfileId)!;
  if (!mayWorkOnOpenKpi(actor.isOwner, actor.facts, actor.isAdmin)) {
    throw new ApiError(403, 'A rejected KPI is resubmitted by the employee, their line manager or their department manager.');
  }
  const code = (s: (typeof subs)[number]) => s.kpiAssignment.kpi.kpiCode;
  const notOpen = subs.filter((s) => s.submissionStatus !== 'REJECTED');
  if (notOpen.length > 0) throw new ApiError(409, `Already resubmitted: ${notOpen.map(code).join(', ')}. Refresh to see it.`);
  const noEvidence = subs.filter((s) => s._count.attachments === 0);
  if (noEvidence.length > 0) {
    throw new ApiError(400, `Attachment required for: ${noEvidence.map(code).join(', ')}`, 'MISSING_ATTACHMENTS');
  }

  const approval = await db.submissionApproval.findUnique({
    where: { employeeProfileId_submissionMonth: { employeeProfileId, submissionMonth } },
    select: { id: true },
  });
  const stage = await db.$transaction(
    async (tx) => {
      let entered: Stage = 'PENDING_LINE_MANAGER';
      for (const s of subs) entered = await resubmitKpi(tx, ctx, actor, s, code(s), approval?.id ?? null);
      await refreshMonthStage(tx, employeeProfileId, submissionMonth);
      return entered;
    },
    { timeout: 30000 }
  );

  const codes = subs.map(code).join(', ');
  const link = submissionLink(submissionMonth, employeeProfileId);
  const reviewers = new Set(stage === 'PENDING_COMPLIANCE' ? await complianceUserIds() : await managerUserIdsFor(employeeProfileId));
  reviewers.delete(ctx.user.id);
  await notifyUsers(db, [...reviewers], {
    type: 'APPROVAL_PENDING',
    title: 'Corrected KPIs awaiting your approval',
    message: `${employee.fullName} (${employee.employeeId}) - ${submissionMonth}: ${codes} resubmitted by ${ctx.user.fullName}. Stage: ${STAGE_LABEL[stage]}.`,
    entityType: 'EmployeeProfile',
    entityId: employeeProfileId,
    link,
  });
  if (!actor.isOwner && employee.userId) {
    await notifyUsers(db, [employee.userId], {
      type: 'MANAGER_SUBMITTED',
      title: 'KPIs resubmitted on your behalf',
      message: `${ctx.user.fullName} corrected and resubmitted ${codes} for ${submissionMonth}.`,
      entityType: 'EmployeeProfile',
      entityId: employeeProfileId,
      link,
    });
  }
  return NextResponse.json({ ok: true, resubmitted: subs.map((s) => ({ id: s.id, kpiCode: code(s) })), stage, stageLabel: STAGE_LABEL[stage] });
});
