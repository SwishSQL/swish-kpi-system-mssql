import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { validateManagerAssignment, buildChildrenMap, getDescendants } from '@/lib/hierarchy';
import { logAudit } from '@/lib/audit';
import { quarterKey } from '@/lib/companies';
import { profilesForQuarter } from '@/lib/performanceProfiles';

export const dynamic = 'force-dynamic';

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  // Full view, or - for a department head with nothing wider - their own
  // departments only.
  const fullView = ctx.perms.has('hierarchy.view');
  const scoped = !fullView && ctx.managedDepartmentIds.length > 0;
  if (!fullView && !scoped) throw new ApiError(403, 'You do not have permission to perform this action.');
  const managed = new Set(ctx.managedDepartmentIds);
  const fullManage = ctx.perms.has('hierarchy.manage');

  const [employees, departments] = await Promise.all([
    db.employeeProfile.findMany({
      include: { department: true, user: { select: { systemRole: true, isActive: true, email: true } } },
      orderBy: { fullName: 'asc' },
    }),
    db.department.findMany({ where: { isActive: true } }),
  ]);

  const childrenMap = buildChildrenMap(
    employees.filter((e) => e.isActive).map((e) => ({
      employeeId: e.employeeId,
      directManagerEmployeeId: e.directManagerEmployeeId,
    }))
  );
  const byEmployeeId = new Map(employees.map((e) => [e.employeeId, e]));

  // A department head can re-point people inside their department, but not
  // their own line, nor that of any department head (an administrator's call).
  const headIds = new Set(departments.map((d) => d.departmentManagerEmployeeId).filter((x): x is string => !!x));
  const visible = scoped ? employees.filter((e) => e.departmentId && managed.has(e.departmentId)) : employees;

  // Shown alongside the tree, never used to decide anything here: the
  // Performance Profile in force this quarter (absent = not set).
  const quarter = quarterKey(new Date());
  const profiles = await profilesForQuarter(quarter, visible.map((e) => e.id));
  const crossDepartment = (e: (typeof employees)[number]) =>
    e.directManagerEmployeeId ? byEmployeeId.get(e.directManagerEmployeeId)?.departmentId !== e.departmentId : false;

  return NextResponse.json({
    scope: scoped ? 'DEPARTMENT' : 'ALL',
    managedDepartmentIds: scoped ? ctx.managedDepartmentIds : null,
    quarter,
    employees: visible.map((e) => ({
      id: e.id,
      employeeId: e.employeeId,
      fullName: e.fullName,
      email: e.user?.email ?? null,
      position: e.position,
      departmentId: e.departmentId,
      departmentName: e.department?.name ?? null,
      // The head of the employee's department (who approves the department stage).
      departmentManagerEmployeeId: e.department?.departmentManagerEmployeeId ?? null,
      departmentManagerName: e.department?.departmentManagerEmployeeId
        ? byEmployeeId.get(e.department.departmentManagerEmployeeId)?.fullName ?? null
        : null,
      isDepartmentManager: headIds.has(e.employeeId),
      profile: profiles.get(e.id) ?? null,
      directManagerEmployeeId: e.directManagerEmployeeId,
      // Compared live against the manager's current department rather than
      // trusted from the stored flag: either side can be moved afterwards
      // (Users tab, an import) without going back through this screen, which
      // left the badge showing on people whose manager shares their department.
      crossDepartmentOverride: crossDepartment(e),
      isActive: e.isActive,
      canEdit:
        fullManage ||
        (scoped && !headIds.has(e.employeeId) && e.employeeId !== ctx.profile?.employeeId),
      systemRole: e.user?.systemRole ?? null,
      directReports: (childrenMap.get(e.employeeId) ?? []).length,
      totalReports: getDescendants(e.employeeId, childrenMap).size,
    })),
    warnings: {
      employeesWithoutManager: visible
        .filter((e) => e.isActive && !e.directManagerEmployeeId)
        .map((e) => ({ employeeId: e.employeeId, fullName: e.fullName })),
      departmentsWithoutManager: departments
        .filter((d) => !d.departmentManagerEmployeeId && (!scoped || managed.has(d.id)))
        .map((d) => ({ id: d.id, name: d.name })),
      // Reporting lines that cross into another department (allowed with the
      // override, listed so they can be checked).
      crossDepartmentReporting: visible
        .filter((e) => e.isActive && crossDepartment(e))
        .map((e) => ({ employeeId: e.employeeId, fullName: e.fullName })),
    },
    canManage: fullManage || scoped,
  });
});

const actionSchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('set_manager'),
    employeeId: z.string().min(1),
    managerEmployeeId: z.string().nullable(),
    crossDepartmentOverride: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('move_department'),
    employeeId: z.string().min(1),
    departmentId: z.string().nullable(),
  }),
  z.object({
    action: z.literal('set_active'),
    employeeId: z.string().min(1),
    isActive: z.boolean(),
  }),
]);

export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const fullManage = ctx.perms.has('hierarchy.manage');
  const deptHead = !fullManage && ctx.managedDepartmentIds.length > 0;
  if (!fullManage && !deptHead) throw new ApiError(403, 'You do not have permission to perform this action.');
  const body = actionSchema.parse(await req.json());

  const employee = await db.employeeProfile.findUnique({
    where: { employeeId: body.employeeId },
    include: { department: true },
  });
  if (!employee) throw new ApiError(404, 'Employee not found.');

  // A department head's reach: reporting lines inside their own department,
  // nothing else. Moving people between departments and switching accounts
  // off stay with an administrator.
  if (deptHead) {
    if (body.action !== 'set_manager') {
      throw new ApiError(403, 'Only an administrator can move people between departments or deactivate them.');
    }
    if (!employee.departmentId || !ctx.managedDepartmentIds.includes(employee.departmentId)) {
      throw new ApiError(403, 'You can only change reporting lines for someone in a department you manage.');
    }
    if (employee.employeeId === ctx.profile?.employeeId) {
      throw new ApiError(403, 'You cannot change your own reporting line.');
    }
    const heads = await db.department.count({ where: { departmentManagerEmployeeId: employee.employeeId } });
    if (heads > 0) {
      throw new ApiError(403, "A department head's reporting line can only be changed by an administrator.");
    }
  }

  if (body.action === 'set_manager') {
    let manager = null;
    if (body.managerEmployeeId) {
      manager = await db.employeeProfile.findUnique({ where: { employeeId: body.managerEmployeeId } });
      if (!manager || !manager.isActive) throw new ApiError(400, 'Manager employee not found or inactive.');
      if (deptHead && manager.departmentId !== employee.departmentId) {
        throw new ApiError(403, 'You can only choose a manager from the same department.');
      }
    }

    const all = await db.employeeProfile.findMany({
      where: { isActive: true },
      select: { employeeId: true, directManagerEmployeeId: true, departmentId: true },
    });
    const err = validateManagerAssignment(body.employeeId, body.managerEmployeeId, all);
    if (err) throw new ApiError(400, err);

    const crossDept =
      manager && employee.departmentId && manager.departmentId &&
      employee.departmentId !== manager.departmentId;
    if (crossDept && !body.crossDepartmentOverride) {
      throw new ApiError(
        409,
        'Manager belongs to a different department. Confirm the cross-department override to proceed.',
        'CROSS_DEPARTMENT'
      );
    }

    await db.$transaction(async (tx) => {
      await tx.employeeProfile.update({
        where: { id: employee.id },
        data: {
          directManagerEmployeeId: body.managerEmployeeId,
          crossDepartmentOverride: !!crossDept,
        },
      });
      await logAudit(tx, {
        userId: ctx.user.id,
        action: 'HIERARCHY_MANAGER_CHANGED',
        entityType: 'EmployeeProfile',
        entityId: employee.id,
        oldValues: { directManagerEmployeeId: employee.directManagerEmployeeId },
        newValues: { directManagerEmployeeId: body.managerEmployeeId, crossDepartmentOverride: !!crossDept },
        ipAddress: ctx.ip,
        userAgent: ctx.ua,
      });
    });
    return NextResponse.json({ ok: true });
  }

  if (body.action === 'move_department') {
    await db.$transaction(async (tx) => {
      await tx.employeeProfile.update({
        where: { id: employee.id },
        data: { departmentId: body.departmentId },
      });
      await logAudit(tx, {
        userId: ctx.user.id,
        action: 'HIERARCHY_DEPARTMENT_CHANGED',
        entityType: 'EmployeeProfile',
        entityId: employee.id,
        oldValues: { departmentId: employee.departmentId },
        newValues: { departmentId: body.departmentId },
        ipAddress: ctx.ip,
        userAgent: ctx.ua,
      });
    });
    return NextResponse.json({ ok: true });
  }

  // set_active
  await db.$transaction(async (tx) => {
    await tx.employeeProfile.update({
      where: { id: employee.id },
      data: { isActive: body.isActive },
    });
    if (employee.userId) {
      await tx.user.update({ where: { id: employee.userId }, data: { isActive: body.isActive } });
    }
    await logAudit(tx, {
      userId: ctx.user.id,
      action: body.isActive ? 'EMPLOYEE_ACTIVATED' : 'EMPLOYEE_DEACTIVATED',
      entityType: 'EmployeeProfile',
      entityId: employee.id,
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });
  return NextResponse.json({ ok: true });
});
