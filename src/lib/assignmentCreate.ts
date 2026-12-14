import type { Prisma } from '@prisma/client';
import { ApiError, Ctx } from './api';
import { logAudit } from './audit';
import { defaultEffectiveFrom } from './submissions';
import { assertWeightWithinLimit } from './weights';
import { mayManageEmployee, mayUseKpi, TeamScope } from './teamScope';
import { assertProjectReferenceAllowed } from './projectReference';

export interface AssignmentInput {
  employeeId: string;
  kpiId: string;
  year: number;
  target: number;
  threshold: number;
  weight: number;
  frequency?: string;
  formOfSubmission?: string;
  effectiveFrom?: string;
  effectiveTo?: string;
  // Only for Operating System Maturity KPIs.
  projectReference?: string | null;
}

/**
 * Every rule for assigning one KPI to one person, in one place, so the single
 * form and the bulk upload cannot drift apart. Works on any Prisma client, so a
 * bulk upload can run all its rows inside one transaction and roll the lot back
 * when it is only being validated.
 */
export async function createAssignment(
  tx: Prisma.TransactionClient,
  ctx: Ctx,
  scope: TeamScope,
  body: AssignmentInput
) {
  const [employee, kpi] = await Promise.all([
    tx.employeeProfile.findUnique({ where: { employeeId: body.employeeId } }),
    tx.kpi.findUnique({ where: { id: body.kpiId } }),
  ]);
  if (!employee) throw new ApiError(404, `Employee ${body.employeeId} not found.`);
  if (!kpi) throw new ApiError(404, 'KPI not found.');

  if (!scope.all) {
    if (!mayManageEmployee(scope, employee)) {
      throw new ApiError(403, `You can only assign KPIs to your own team - ${employee.fullName} does not report to you.`);
    }
    if (!mayUseKpi(scope, kpi)) {
      throw new ApiError(403, `${kpi.kpiCode} does not belong to your department or your team's departments.`);
    }
  }
  if (kpi.approvalStatus === 'REJECTED') {
    throw new ApiError(409, `${kpi.kpiCode} was rejected and cannot be assigned.`);
  }

  // Without a start month it is the current month - never back-dated to
  // January, which made a KPI assigned in August show up in every month since.
  const newFrom = body.effectiveFrom ? new Date(body.effectiveFrom) : defaultEffectiveFrom(body.year);
  const newTo = body.effectiveTo ? new Date(body.effectiveTo) : null;
  if (Number.isNaN(newFrom.getTime()) || (newTo && Number.isNaN(newTo.getTime()))) {
    throw new ApiError(400, 'The effective dates are not valid.');
  }
  if (newFrom.getUTCFullYear() !== body.year) {
    throw new ApiError(400, `The start month must fall within ${body.year}.`);
  }
  if (newTo && newTo < newFrom) throw new ApiError(400, 'The end month is before the start month.');

  // A second assignment of the same KPI is only a duplicate if their months
  // overlap. A deactivated one still covers its months when its end is recorded.
  const existing = await tx.kpiAssignment.findFirst({
    where: {
      employeeProfileId: employee.id,
      kpiId: kpi.id,
      year: body.year,
      ...(newTo ? { effectiveFrom: { lte: newTo } } : {}),
      AND: [
        { OR: [{ effectiveTo: null }, { effectiveTo: { gte: newFrom } }] },
        { OR: [{ isActive: true }, { effectiveTo: { not: null } }] },
      ],
    },
  });
  if (existing) {
    throw new ApiError(
      409,
      `An ${body.year} assignment of ${kpi.kpiCode} for ${employee.fullName} already covers some of those months. Edit it instead of creating a duplicate.`
    );
  }

  const projectReference = assertProjectReferenceAllowed(kpi, body.projectReference);

  // One person's weights may not add up to more than 100% in any month.
  await assertWeightWithinLimit(
    employee.id,
    body.year,
    `Assigning ${kpi.kpiCode}`,
    { weight: body.weight, effectiveFrom: newFrom, effectiveTo: newTo, isActive: true },
    tx
  );

  const assignment = await tx.kpiAssignment.create({
    data: {
      employeeProfileId: employee.id,
      kpiId: kpi.id,
      year: body.year,
      target: body.target,
      threshold: body.threshold,
      weight: body.weight,
      frequency: body.frequency || kpi.frequency,
      formOfSubmission: body.formOfSubmission || kpi.formOfSubmission,
      effectiveFrom: newFrom,
      effectiveTo: newTo,
      projectReference,
    },
  });
  // Anyone short of full rights is proposing: the assignment is live, but
  // flagged for Compliance. Rejecting the flag switches it off (oldValues), the
  // same way rejecting an edit reverts it.
  if (!scope.all) {
    await tx.editRequest.create({
      data: {
        entityType: 'KpiAssignment',
        entityId: assignment.id,
        oldValues: JSON.stringify({ isActive: false }),
        newValues: JSON.stringify({ created: true, kpiCode: kpi.kpiCode, weight: body.weight, target: body.target, threshold: body.threshold }),
        requestedByUserId: ctx.user.id,
      },
    });
  }
  await logAudit(tx, {
    userId: ctx.user.id,
    action: 'ASSIGNMENT_CREATED',
    entityType: 'KpiAssignment',
    entityId: assignment.id,
    newValues: body,
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });
  return { assignment, employee, kpi };
}
