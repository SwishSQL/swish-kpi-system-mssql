import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { monthBounds } from '@/lib/submissions';
import { shiftMonth } from '@/lib/approvals';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  /** First month the KPI is NO LONGER this person's, "YYYY-MM". */
  effectiveMonth: z.string().regex(/^\d{4}-\d{2}$/),
});

/**
 * Takes a KPI off one employee from a chosen month onwards, keeping everything
 * before it.
 *
 * This is deliberately not "deactivate": the assignment stays active and keeps
 * its history; it simply ends the month before `effectiveMonth`, so earlier
 * months still show it, still score it, and still count it in that person's
 * scorecard, while the KPI is free to be assigned to someone else from that
 * month. Results already recorded in or after the chosen month would be
 * orphaned by it, so those are refused rather than quietly hidden.
 */
export const POST = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  const canManageAny = ctx.perms.has('kpi_assignments.manage');
  const canManageOwnDept = !canManageAny && ctx.managedDepartmentIds.length > 0;
  if (!canManageAny && !canManageOwnDept) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }
  const body = bodySchema.parse(await req.json());

  const assignment = await db.kpiAssignment.findUnique({
    where: { id: params.id },
    include: { employee: true, kpi: true, submissions: { select: { submissionMonth: true, submissionStatus: true } } },
  });
  if (!assignment) throw new ApiError(404, 'Assignment not found.');

  if (canManageOwnDept) {
    if (!assignment.employee.departmentId || !ctx.managedDepartmentIds.includes(assignment.employee.departmentId)) {
      throw new ApiError(403, 'You can only unassign KPIs for someone in a department you manage.');
    }
  }

  const label = `${assignment.kpi.kpiCode} from ${assignment.employee.fullName}`;
  const fromKey = `${assignment.effectiveFrom.getUTCFullYear()}-${String(assignment.effectiveFrom.getUTCMonth() + 1).padStart(2, '0')}`;
  if (body.effectiveMonth <= fromKey) {
    throw new ApiError(
      400,
      `${label} only starts in ${fromKey}, so there is no earlier period to keep. Pick a later month, or delete the assignment if it has no results.`
    );
  }

  const blocking = assignment.submissions
    .filter((s) => s.submissionStatus !== 'DRAFT' && s.submissionMonth >= body.effectiveMonth)
    .map((s) => s.submissionMonth)
    .sort();
  if (blocking.length > 0) {
    throw new ApiError(
      409,
      `${label} already has a recorded result for ${blocking.join(', ')}, so it cannot be unassigned from ${body.effectiveMonth}. Pick a month after the last result (${blocking[blocking.length - 1]}).`,
      'HAS_LATER_RESULTS'
    );
  }

  const newEnd = monthBounds(shiftMonth(body.effectiveMonth, -1)).end;
  if (assignment.effectiveTo && assignment.effectiveTo <= newEnd) {
    throw new ApiError(409, `${label} already ends before ${body.effectiveMonth}.`);
  }

  await db.$transaction(async (tx) => {
    await tx.kpiAssignment.update({ where: { id: assignment.id }, data: { effectiveTo: newEnd } });
    // A draft with no result in a month the KPI no longer applies to is just
    // leftover upload state - drop it so it does not linger as "not started".
    await tx.kpiSubmission.deleteMany({
      where: {
        kpiAssignmentId: assignment.id,
        submissionStatus: 'DRAFT',
        submissionMonth: { gte: body.effectiveMonth },
      },
    });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'ASSIGNMENT_UNASSIGNED',
      entityType: 'KpiAssignment',
      entityId: assignment.id,
      oldValues: { effectiveTo: assignment.effectiveTo },
      newValues: {
        effectiveTo: newEnd,
        effectiveMonth: body.effectiveMonth,
        kpiCode: assignment.kpi.kpiCode,
        employeeId: assignment.employee.employeeId,
      },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });

  return NextResponse.json({
    ok: true,
    message: `${label} from ${body.effectiveMonth}. Earlier months keep it with its scores.`,
    effectiveTo: newEnd,
  });
});
