import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { round2 } from '@/lib/scoring';
import { createAssignment } from '@/lib/assignmentCreate';
import { loadTeamScope } from '@/lib/teamScope';
import { notifyUsers, complianceUserIds } from '@/lib/notify';
import { currentCompanyMap } from '@/lib/companyQueries';
import { quarterKey, pillarLabel } from '@/lib/companies';
import { frequencyLabel } from '@/lib/kpiExceptions';

export const dynamic = 'force-dynamic';

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'kpi_assignments.view');
  const scope = await loadTeamScope(ctx, 'kpi_assignments.manage');
  // Whoever is not an administrator sees their own team only: the departments
  // they run and the people reporting straight to them.
  if (!scope.any) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }
  const sp = req.nextUrl.searchParams;
  const year = Number(sp.get('year')) || new Date().getFullYear();
  const departmentId = sp.get('departmentId') || undefined;
  const q = sp.get('q')?.trim() || '';

  const scopeCond = scope.all
    ? {}
    : {
        OR: [
          ...(scope.managedDepartmentIds.length > 0 ? [{ departmentId: { in: scope.managedDepartmentIds } }] : []),
          ...(scope.reportEmployeeIds.size > 0 ? [{ employeeId: { in: [...scope.reportEmployeeIds] } }] : []),
        ],
      };

  const assignments = await db.kpiAssignment.findMany({
    where: {
      year,
      employee: {
        AND: [
          scopeCond,
          ...(departmentId ? [{ departmentId }] : []),
          ...(q ? [{ OR: [{ fullName: { contains: q } }, { employeeId: { contains: q } }] }] : []),
        ],
      },
    },
    include: {
      employee: { include: { department: true } },
      kpi: true,
    },
    orderBy: [{ employee: { fullName: 'asc' } }, { kpi: { kpiCode: 'asc' } }],
    take: 3000,
  });

  // Flag employees whose active weights do not total 100
  const weightByEmployee = new Map<string, number>();
  for (const a of assignments) {
    if (!a.isActive) continue;
    weightByEmployee.set(
      a.employeeProfileId,
      round2((weightByEmployee.get(a.employeeProfileId) ?? 0) + a.weight)
    );
  }

  // The company is never typed on an assignment: it is the employee's own, as
  // of now. The pillar is the KPI's. Both are read here, never stored twice.
  const companyList = await db.company.findMany({ select: { id: true, name: true, code: true } });
  const companyById = new Map(companyList.map((c) => [c.id, c]));
  const currentCompany = await currentCompanyMap(quarterKey(new Date()));

  // How each employee's active weight splits across the three pillars.
  const pillarsByEmployee = new Map<string, Record<string, number>>();
  for (const a of assignments) {
    if (!a.isActive) continue;
    const mix = pillarsByEmployee.get(a.employeeProfileId) ?? {};
    const key = a.kpi.strategicPillar ?? 'NONE';
    mix[key] = round2((mix[key] ?? 0) + a.weight);
    pillarsByEmployee.set(a.employeeProfileId, mix);
  }

  // A department head's edit is applied immediately but flagged until
  // Compliance reviews it - see EditRequest in schema.prisma.
  const pendingEdits = await db.editRequest.findMany({
    where: { entityType: 'KpiAssignment', entityId: { in: assignments.map((a) => a.id) }, status: 'PENDING' },
    select: { id: true, entityId: true },
  });
  const pendingEditByAssignment = new Map(pendingEdits.map((e) => [e.entityId, e.id]));

  return NextResponse.json({
    year,
    canReviewEdits: ctx.perms.has('approvals.approve_compliance'),
    assignments: assignments.map((a) => ({
      id: a.id,
      employeeProfileId: a.employeeProfileId,
      employeeId: a.employee.employeeId,
      employeeName: a.employee.fullName,
      departmentId: a.employee.departmentId ?? null,
      departmentName: a.employee.department?.name ?? null,
      kpiId: a.kpiId,
      kpiCode: a.kpi.kpiCode,
      kpiName: a.kpi.kpiName,
      varianceIndicator: a.kpi.varianceIndicator,
      kpiApprovalStatus: a.kpi.approvalStatus,
      strategicPillar: a.kpi.strategicPillar,
      strategicPillarLabel: pillarLabel(a.kpi.strategicPillar),
      companyId: currentCompany.get(a.employeeProfileId)?.companyId ?? null,
      companyName: companyById.get(currentCompany.get(a.employeeProfileId)?.companyId ?? '')?.name ?? null,
      projectReference: a.projectReference,
      employeePillarWeights: pillarsByEmployee.get(a.employeeProfileId) ?? {},
      target: a.target,
      threshold: a.threshold,
      weight: a.weight,
      frequency: a.frequency,
      // Display only - see frequencyLabel(); the stored value is untouched.
      frequencyLabel: frequencyLabel(a.frequency),
      formOfSubmission: a.formOfSubmission,
      effectiveFrom: a.effectiveFrom,
      effectiveTo: a.effectiveTo,
      isActive: a.isActive,
      employeeWeightTotal: weightByEmployee.get(a.employeeProfileId) ?? 0,
      pendingEditRequestId: pendingEditByAssignment.get(a.id) ?? null,
    })),
    canManage: scope.any,
  });
});

const createSchema = z.object({
  employeeId: z.string().min(1),
  kpiId: z.string().min(1),
  year: z.number().int().min(2000).max(2100),
  target: z.number(),
  threshold: z.number(),
  weight: z.number().min(0).max(100),
  frequency: z.string().max(50).optional(),
  formOfSubmission: z.string().max(500).optional(),
  // Which months this KPI is due in. effectiveFrom defaults to the current
  // month (see defaultEffectiveFrom); effectiveTo left out means
  // "until further notice". getDueAssignments() already filters on both, so
  // a KPI needed for one month only is from/to inside that same month.
  effectiveFrom: z.string().optional(),
  effectiveTo: z.string().optional(),
  // Optional, Operating System Maturity KPIs only.
  projectReference: z.string().max(300).nullable().optional(),
});

/**
 * Full kpi_assignments.manage rights work exactly as they always have: assign
 * anyone to anything. A department head with none of that may still assign,
 * but only their own team to a KPI belonging to their own department - a
 * still-pending proposal included, since setting the assignment up ahead of
 * approval is the point. A rejected KPI can never be newly assigned, for
 * anyone.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const scope = await loadTeamScope(ctx, 'kpi_assignments.manage');
  if (!scope.any) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }
  const body = createSchema.parse(await req.json());
  const { assignment, employee, kpi } = await createAssignment(db, ctx, scope, body);
  if (!scope.all) {
    await notifyUsers(db, await complianceUserIds(), {
      type: 'EDIT_PENDING_COMPLIANCE_REVIEW',
      title: 'Assignment awaiting Compliance review',
      message: `${ctx.user.fullName} assigned ${kpi.kpiCode} to ${employee.fullName}.`,
      entityType: 'KpiAssignment',
      entityId: assignment.id,
      link: '/admin',
    });
  }
  return NextResponse.json({ ok: true, id: assignment.id });
});
