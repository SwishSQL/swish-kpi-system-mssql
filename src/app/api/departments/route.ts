import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { quarterKey, setDepartmentBrand } from '@/lib/companies';
import { departmentBrandMap } from '@/lib/companyQueries';

export const dynamic = 'force-dynamic';

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req); // any authenticated user may list departments (needed for filters)
  const departments = await db.department.findMany({
    orderBy: { name: 'asc' },
    include: { _count: { select: { employees: { where: { isActive: true } } } } },
  });
  const managerIds = departments
    .map((d) => d.departmentManagerEmployeeId)
    .filter((x): x is string => !!x);
  const managers = managerIds.length
    ? await db.employeeProfile.findMany({
        where: { employeeId: { in: managerIds } },
        select: { employeeId: true, fullName: true },
      })
    : [];
  const managerMap = new Map(managers.map((m) => [m.employeeId, m.fullName]));
  const quarter = quarterKey(new Date());
  const [deptBrand, brands] = await Promise.all([
    departmentBrandMap(quarter),
    db.company.findMany({ select: { id: true, code: true, name: true } }),
  ]);
  const brandById = new Map(brands.map((b) => [b.id, b]));
  return NextResponse.json({
    quarter,
    departments: departments.map((d) => ({
      id: d.id,
      code: d.code,
      name: d.name,
      isActive: d.isActive,
      employeeCount: d._count.employees,
      departmentManagerEmployeeId: d.departmentManagerEmployeeId,
      departmentManagerName: d.departmentManagerEmployeeId
        ? managerMap.get(d.departmentManagerEmployeeId) ?? null
        : null,
      // The brand this quarter; every employee of the department is in it.
      brandId: deptBrand.get(d.id) ?? null,
      brandName: brandById.get(deptBrand.get(d.id) ?? '')?.name ?? null,
    })),
    canManage: ctx.perms.has('departments.manage'),
    canManageBrands: ctx.perms.has('companies.manage'),
  });
});

const createSchema = z.object({
  code: z.string().min(1).max(30),
  name: z.string().min(1).max(200),
  departmentManagerEmployeeId: z.string().max(50).nullable().optional(),
  // Brand (company id). Needs companies.manage.
  companyId: z.string().nullable().optional(),
});

export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'departments.manage');
  const body = createSchema.parse(await req.json());

  const dup = await db.department.findFirst({
    where: { OR: [{ code: body.code.trim() }, { name: body.name.trim() }] },
  });
  if (dup) throw new ApiError(409, 'A department with this code or name already exists.');

  if (body.departmentManagerEmployeeId) {
    const mgr = await db.employeeProfile.findUnique({
      where: { employeeId: body.departmentManagerEmployeeId },
    });
    if (!mgr) throw new ApiError(400, 'Department manager employee not found.');
  }
  if (body.companyId) {
    requirePerm(ctx, 'companies.manage');
    const brand = await db.company.findFirst({ where: { id: body.companyId, isActive: true } });
    if (!brand) throw new ApiError(400, 'Pick an active brand.');
  }

  const dept = await db.$transaction(async (tx) => {
    const created = await tx.department.create({
      data: {
        code: body.code.trim(),
        name: body.name.trim(),
        departmentManagerEmployeeId: body.departmentManagerEmployeeId || null,
      },
    });
    if (body.companyId) {
      await setDepartmentBrand(tx, { departmentId: created.id, companyId: body.companyId, effectiveQuarter: quarterKey(new Date()), userId: ctx.user.id });
    }
    return created;
  });
  await logAudit(db, {
    userId: ctx.user.id,
    action: 'DEPARTMENT_CREATED',
    entityType: 'Department',
    entityId: dept.id,
    newValues: body,
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });
  return NextResponse.json({ ok: true, id: dept.id });
});
