import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { quarterKey } from '@/lib/companies';
import { currentCompanyMap, departmentBrandLinks, departmentBrandMap } from '@/lib/companyQueries';
import { brandLinkSummary } from '@/lib/orgSummary';

export const dynamic = 'force-dynamic';

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  // Brands (stored as companies). The Users, Departments and Assignments
  // screens need the list for a dropdown/filter.
  const allowed =
    ctx.perms.has('companies.view') || ctx.perms.has('users.view') || ctx.perms.has('kpi_assignments.view') ||
    ctx.perms.has('departments.view');
  if (!allowed) throw new ApiError(403, 'You do not have permission to perform this action.');

  const quarter = quarterKey(new Date());
  const [companies, current, activeEmployees, deptBrand, departments, linksByDept] = await Promise.all([
    db.company.findMany({
      orderBy: [{ companyType: 'asc' }, { name: 'asc' }],
      include: {
        parentCompany: { select: { id: true, name: true, code: true } },
        _count: { select: { finance: true, subsidiaries: true } },
      },
    }),
    currentCompanyMap(quarter),
    db.employeeProfile.count({ where: { isActive: true } }),
    departmentBrandMap(quarter),
    db.department.findMany({
      where: { isActive: true },
      select: { id: true, code: true, name: true, _count: { select: { employees: { where: { isActive: true } } } } },
      orderBy: { name: 'asc' },
    }),
    departmentBrandLinks(),
  ]);
  // Where each department's current link comes from (its effective quarter)
  // and any change already recorded for a later quarter. Read-only.
  const linkOf = new Map(departments.map((d) => [d.id, brandLinkSummary(linksByDept.get(d.id) ?? [], quarter)]));
  const activeIds = new Set(
    (await db.employeeProfile.findMany({ where: { isActive: true }, select: { id: true } })).map((e) => e.id)
  );
  const counts = new Map<string, number>();
  let assigned = 0;
  for (const [pid, link] of current) {
    if (!activeIds.has(pid)) continue;
    assigned++;
    counts.set(link.companyId, (counts.get(link.companyId) ?? 0) + 1);
  }
  const deptsOf = (brandId: string) =>
    departments
      .filter((d) => deptBrand.get(d.id) === brandId)
      .map((d) => ({
        id: d.id,
        name: d.name,
        code: d.code,
        employeeCount: d._count.employees,
        effectiveQuarter: linkOf.get(d.id)?.effectiveQuarter ?? null,
        coversEarlier: linkOf.get(d.id)?.coversEarlier ?? false,
      }));
  return NextResponse.json({
    quarter,
    canManage: ctx.perms.has('companies.manage'),
    notAssigned: activeEmployees - assigned,
    // Active departments that hold active employees but have no brand yet.
    unlinkedDepartments: departments
      .filter((d) => !deptBrand.has(d.id) && d._count.employees > 0)
      .map((d) => ({ id: d.id, name: d.name, employeeCount: d._count.employees })),
    departments: departments.map((d) => {
      const link = linkOf.get(d.id);
      return {
        id: d.id,
        code: d.code,
        name: d.name,
        employeeCount: d._count.employees,
        brandId: deptBrand.get(d.id) ?? null,
        brandEffectiveQuarter: link?.effectiveQuarter ?? null,
        brandCoversEarlier: link?.coversEarlier ?? false,
        brandNext: link?.next ?? null,
        brandHistory: link?.history ?? [],
      };
    }),
    companies: companies.map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      companyType: c.companyType,
      parentCompanyId: c.parentCompanyId,
      parentCompanyName: c.parentCompany?.name ?? null,
      isActive: c.isActive,
      effectiveDate: c.effectiveDate,
      financeRecords: c._count.finance,
      subsidiaryCount: c._count.subsidiaries,
      employeeCount: counts.get(c.id) ?? 0,
      departments: deptsOf(c.id),
    })),
  });
});

const createSchema = z.object({
  code: z.string().min(1).max(30),
  name: z.string().min(1).max(200),
  companyType: z.enum(['PARENT', 'SUBSIDIARY']),
  parentCompanyId: z.string().nullable().optional(),
  effectiveDate: z.string().optional(),
});

export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'companies.manage');
  const body = createSchema.parse(await req.json());
  const code = body.code.trim().toUpperCase();
  const name = body.name.trim();

  const dup = await db.company.findFirst({ where: { OR: [{ code }, { name }] } });
  if (dup) throw new ApiError(409, 'A brand with this code or name already exists.');
  if (body.companyType === 'PARENT' && body.parentCompanyId) {
    throw new ApiError(400, 'The group has no parent of its own.');
  }
  if (body.companyType === 'SUBSIDIARY' && body.parentCompanyId) {
    const parent = await db.company.findUnique({ where: { id: body.parentCompanyId } });
    if (!parent) throw new ApiError(400, 'Group not found.');
  }
  const effectiveDate = body.effectiveDate ? new Date(body.effectiveDate) : new Date();
  if (Number.isNaN(effectiveDate.getTime())) throw new ApiError(400, 'The effective date is not valid.');

  const company = await db.company.create({
    data: {
      code,
      name,
      companyType: body.companyType,
      parentCompanyId: body.companyType === 'SUBSIDIARY' ? body.parentCompanyId || null : null,
      effectiveDate,
    },
  });
  await logAudit(db, {
    userId: ctx.user.id,
    action: 'BRAND_CREATED',
    entityType: 'Company',
    entityId: company.id,
    newValues: { code, name, companyType: body.companyType, parentCompanyId: company.parentCompanyId },
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });
  return NextResponse.json({ ok: true, id: company.id });
});
