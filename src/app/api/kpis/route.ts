import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { createKpiWithNextCode } from '@/lib/kpiCode';
import { notifyUsers, userIdsWithPermission } from '@/lib/notify';
import { loadTeamScope } from '@/lib/teamScope';
import { PILLAR_CODES } from '@/lib/companies';
import { applicableAssignmentWhere } from '@/lib/submissions';
import { makeDeptResolver } from '@/lib/kpiDepartments';
import { frequencyLabel, directionLabel } from '@/lib/kpiExceptions';

export const dynamic = 'force-dynamic';

// Admin/HR/Compliance keep seeing the whole company library today, whatever
// permission grants got them there; a department head with none of that sees
// only their own department's KPIs plus anything they proposed themselves.
const BROAD_LIBRARY_ROLES = ['SUPER_ADMIN', 'ADMIN', 'HR_ADMIN', 'COMPLIANCE_SPECIALIST'];

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const canManage = ctx.perms.has('kpi_library.manage');
  const scope = await loadTeamScope(ctx, 'kpi_library.manage');
  const canPropose = !canManage && scope.any;
  // kpi_library.view is granted to a department head too now (so the nav item
  // and the Assignments picker work for them), so it can no longer be read as
  // "sees everything" - only the role or the manage permission mean that here.
  const fullView = canManage || BROAD_LIBRARY_ROLES.includes(ctx.user.systemRole);
  if (!fullView && !canPropose) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }

  const q = req.nextUrl.searchParams.get('q')?.trim() || '';
  const where: Prisma.KpiWhereInput = {
    ...(q
      ? {
          OR: [
            { kpiCode: { contains: q } },
            { kpiName: { contains: q } },
          ],
        }
      : {}),
    // A department head sees only what belongs to their department or what
    // they proposed themselves - never the rest of the company's library.
    ...(!fullView
      ? {
          OR: [
            { responsibleDepartmentId: { in: scope.kpiDepartmentIds } },
            { createdByUserId: ctx.user.id },
          ],
        }
      : {}),
  };

  const monthParam = req.nextUrl.searchParams.get('month') || '';
  const now = new Date();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(monthParam)
    ? monthParam
    : `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

  const [kpis, allDepartments] = await Promise.all([
    db.kpi.findMany({
      where,
      include: { responsibleDepartment: true, _count: { select: { assignments: true } } },
      orderBy: { kpiCode: 'asc' },
      take: 2000,
    }),
    db.department.findMany({ select: { id: true, name: true } }),
  ]);

  // Who holds each KPI in the month on screen, by the same rule the
  // Submissions screen uses, so the library can say whose results it is and
  // link straight to entering them.
  const holderRows = kpis.length
    ? await db.kpiAssignment.findMany({
        where: {
          AND: [applicableAssignmentWhere(month), { kpiId: { in: kpis.map((k) => k.id) }, employee: { isActive: true } }],
        },
        select: { kpiId: true, employee: { select: { id: true, employeeId: true, fullName: true, departmentId: true } } },
      })
    : [];
  const holdersByKpi = new Map<string, { profileId: string; employeeId: string; fullName: string; departmentId: string | null }[]>();
  for (const h of holderRows) {
    const list = holdersByKpi.get(h.kpiId) ?? [];
    if (!list.some((x) => x.profileId === h.employee.id)) {
      list.push({ profileId: h.employee.id, employeeId: h.employee.employeeId, fullName: h.employee.fullName, departmentId: h.employee.departmentId });
    }
    holdersByKpi.set(h.kpiId, list);
  }

  // One KPI, the real departments it belongs to - see src/lib/kpiDepartments.ts.
  // A KPI whose wording names no department is placed with the departments
  // of the people holding it, when anyone does.
  const resolveDepts = makeDeptResolver(allDepartments);
  const deptsOf = (k: (typeof kpis)[number]) => {
    const r = resolveDepts(k);
    if (r.source !== 'none') return r;
    const fromHolders = [...new Set((holdersByKpi.get(k.id) ?? []).map((h) => h.departmentId).filter((x): x is string => !!x))];
    return fromHolders.length ? { ids: fromHolders, source: 'holders' as const } : r;
  };

  // A department head's edit is applied immediately but flagged until
  // Compliance reviews it - see EditRequest in schema.prisma.
  const pendingEdits = await db.editRequest.findMany({
    where: { entityType: 'Kpi', entityId: { in: kpis.map((k) => k.id) }, status: 'PENDING' },
    select: { id: true, entityId: true },
  });
  const pendingEditByKpi = new Map(pendingEdits.map((e) => [e.entityId, e.id]));

  return NextResponse.json({
    month,
    departments: allDepartments,
    canReviewEdits: ctx.perms.has('approvals.approve_compliance'),
    kpis: kpis.map((k) => ({
      ...(() => {
        const d = deptsOf(k);
        return { departmentIds: d.ids, departmentSource: d.source };
      })(),
      holders: (holdersByKpi.get(k.id) ?? []).map(({ departmentId: _d, ...h }) => h),
      id: k.id,
      kpiCode: k.kpiCode,
      kpiName: k.kpiName,
      description: k.description,
      calculationMethod: k.calculationMethod,
      varianceIndicator: k.varianceIndicator,
      matrixType: k.matrixType,
      defaultTarget: k.defaultTarget,
      targetText: k.targetText,
      defaultThreshold: k.defaultThreshold,
      defaultWeight: k.defaultWeight,
      frequency: k.frequency,
      // Display only: equivalent spellings shown as one label; the stored value is untouched.
      frequencyLabel: frequencyLabel(k.frequency),
      direction: directionLabel(k.varianceIndicator),
      responsibleDepartmentId: k.responsibleDepartmentId,
      responsibleDepartmentText: k.responsibleDepartmentText,
      responsibleDepartmentName: k.responsibleDepartment?.name ?? null,
      formOfSubmission: k.formOfSubmission,
      strategicPillar: k.strategicPillar,
      isActive: k.isActive,
      assignmentCount: k._count.assignments,
      approvalStatus: k.approvalStatus,
      rejectionReason: k.rejectionReason,
      createdByUserId: k.createdByUserId,
      isMine: k.createdByUserId === ctx.user.id,
      pendingEditRequestId: pendingEditByKpi.get(k.id) ?? null,
    })),
    canManage,
    canPropose,
    canApprove: ctx.perms.has('kpi_library.approve'),
    // The departments the form offers when proposing a KPI: the ones they run,
    // their own, and those of the people reporting to them.
    managedDepartmentIds: canManage ? ctx.managedDepartmentIds : scope.kpiDepartmentIds,
    // Only these may edit an approved KPI of the department.
    editableDepartmentIds: ctx.managedDepartmentIds,
  });
});

// No kpiCode: it is assigned here (see nextKpiCode), never typed by the caller.
// A code sent anyway is simply dropped by the parse.
const kpiSchema = z.object({
  kpiName: z.string().min(1).max(300),
  description: z.string().max(3000).optional(),
  calculationMethod: z.string().max(2000).optional(),
  varianceIndicator: z.enum(['U', 'D']),
  matrixType: z.enum(['UNIT', 'TIME', 'PERCENTAGE']),
  defaultTarget: z.number().nullable().optional(),
  targetText: z.string().max(300).optional(),
  defaultThreshold: z.number().nullable().optional(),
  defaultWeight: z.number().min(0).max(100).nullable().optional(),
  frequency: z.string().max(50).optional(),
  responsibleDepartmentId: z.string().nullable().optional(),
  formOfSubmission: z.string().max(500).optional(),
  // Every new KPI belongs to exactly one of the three strategic pillars.
  strategicPillar: z.enum(PILLAR_CODES as [string, ...string[]], {
    errorMap: () => ({ message: 'Strategic Pillar is required.' }),
  }),
});

/**
 * Two ways in. Someone with full kpi_library.manage rights creates a KPI the
 * way the library has always worked - it is live immediately. A department
 * head with none of that authority may propose one for their own department;
 * it starts PENDING and cannot be measured against until Compliance or an
 * Admin approves it.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const canManage = ctx.perms.has('kpi_library.manage');
  const scope = await loadTeamScope(ctx, 'kpi_library.manage');
  const canPropose = !canManage && scope.any;
  if (!canManage && !canPropose) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }

  const body = kpiSchema.parse(await req.json());

  if (canPropose) {
    if (!body.responsibleDepartmentId || !scope.kpiDepartmentIds.includes(body.responsibleDepartmentId)) {
      throw new ApiError(
        400,
        "Choose your own department or your team's - a KPI you propose must belong to a department you manage or that your direct reports work in."
      );
    }
  }

  const kpi = await createKpiWithNextCode({
    kpiName: body.kpiName.trim(),
    description: body.description ?? '',
    calculationMethod: body.calculationMethod ?? '',
    varianceIndicator: body.varianceIndicator,
    matrixType: body.matrixType,
    defaultTarget: body.defaultTarget ?? null,
    targetText: body.targetText ?? '',
    defaultThreshold: body.defaultThreshold ?? null,
    defaultWeight: body.defaultWeight ?? null,
    frequency: body.frequency ?? 'Monthly',
    responsibleDepartmentId: body.responsibleDepartmentId ?? null,
    formOfSubmission: body.formOfSubmission ?? '',
    strategicPillar: body.strategicPillar,
    approvalStatus: canPropose ? 'PENDING' : 'APPROVED',
    createdByUserId: ctx.user.id,
  });
  await logAudit(db, {
    userId: ctx.user.id,
    action: 'KPI_CREATED',
    entityType: 'Kpi',
    entityId: kpi.id,
    newValues: { ...body, kpiCode: kpi.kpiCode, approvalStatus: kpi.approvalStatus },
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });

  if (canPropose) {
    const approvers = await userIdsWithPermission('kpi_library.approve');
    await notifyUsers(db, approvers, {
      type: 'KPI_PENDING_APPROVAL',
      title: 'New KPI awaiting approval',
      message: `${ctx.user.fullName} proposed ${kpi.kpiCode} - ${kpi.kpiName}.`,
      entityType: 'Kpi',
      entityId: kpi.id,
      link: '/admin',
    });
  }

  return NextResponse.json({ ok: true, id: kpi.id, kpiCode: kpi.kpiCode, approvalStatus: kpi.approvalStatus });
});
