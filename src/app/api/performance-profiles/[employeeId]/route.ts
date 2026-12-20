import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { isAdminOrHr, requireAdminOrHr, profileAt } from '@/lib/performanceProfiles';
import { PROFILE_LABEL, QUARTER_RE, currentQuarter, isProfileCode } from '@/lib/scorecardPolicy';
import { brandAt } from '@/lib/companies';

export const dynamic = 'force-dynamic';

/**
 * GET    - one employee's detail for the Users screen: identity, department,
 *          brand, reporting manager and the full profile history.
 * DELETE ?quarter= - Admin/HR remove the row that starts in that quarter (a
 *          correction); the quarter then falls back to the earlier row, or to
 *          "not set".
 */
export const GET = wrap(async (req: NextRequest, { params }: { params: { employeeId: string } }) => {
  const ctx = await getCtx(req);
  if (!isAdminOrHr(ctx)) requirePerm(ctx, 'users.view', 'departments.view', 'hierarchy.view');
  const emp = await db.employeeProfile.findUnique({
    where: { employeeId: decodeURIComponent(params.employeeId) },
    select: {
      id: true, employeeId: true, fullName: true, position: true, isActive: true, departmentId: true,
      department: { select: { name: true, departmentManagerEmployeeId: true } },
      directManager: { select: { employeeId: true, fullName: true } },
      performanceProfiles: { orderBy: { effectiveQuarter: 'desc' } },
    },
  });
  if (!emp) throw new ApiError(404, 'Employee not found.');
  const quarter = currentQuarter();
  const [links, companies, setters, deptManager] = await Promise.all([
    emp.departmentId ? db.departmentCompany.findMany({ where: { departmentId: emp.departmentId }, select: { companyId: true, effectiveQuarter: true } }) : [],
    db.company.findMany({ select: { id: true, name: true, companyType: true, parentCompany: { select: { name: true } } } }),
    db.user.findMany({
      where: { id: { in: [...new Set(emp.performanceProfiles.map((p) => p.setByUserId).filter((x): x is string => !!x))] } },
      select: { id: true, fullName: true },
    }),
    emp.department?.departmentManagerEmployeeId
      ? db.employeeProfile.findUnique({ where: { employeeId: emp.department.departmentManagerEmployeeId }, select: { employeeId: true, fullName: true } })
      : null,
  ]);
  const brandId = links.length ? brandAt(links, quarter) : null;
  const brand = brandId ? companies.find((c) => c.id === brandId) ?? null : null;
  const setterName = new Map(setters.map((u) => [u.id, u.fullName]));
  const current = profileAt(emp.performanceProfiles, quarter);
  return NextResponse.json({
    canManage: isAdminOrHr(ctx),
    currentQuarter: quarter,
    employee: {
      employeeId: emp.employeeId,
      fullName: emp.fullName,
      position: emp.position,
      isActive: emp.isActive,
      department: emp.department?.name ?? null,
      departmentManager: deptManager,
      brand: brand ? { name: brand.name, group: brand.parentCompany?.name ?? null } : null,
      reportingManager: emp.directManager,
    },
    current: current && isProfileCode(current.profile)
      ? { code: current.profile, label: PROFILE_LABEL[current.profile], effectiveQuarter: current.effectiveQuarter }
      : null,
    history: emp.performanceProfiles.map((p) => ({
      profile: p.profile,
      label: isProfileCode(p.profile) ? PROFILE_LABEL[p.profile] : p.profile,
      effectiveQuarter: p.effectiveQuarter,
      justification: p.justification,
      setBy: p.setByUserId ? setterName.get(p.setByUserId) ?? 'Unknown user' : null,
      updatedAt: p.updatedAt,
    })),
  });
});

export const DELETE = wrap(async (req: NextRequest, { params }: { params: { employeeId: string } }) => {
  const ctx = await getCtx(req);
  requireAdminOrHr(ctx);
  const quarter = req.nextUrl.searchParams.get('quarter') ?? '';
  if (!QUARTER_RE.test(quarter)) throw new ApiError(400, 'Quarter must look like 2027-Q1.');
  const emp = await db.employeeProfile.findUnique({ where: { employeeId: decodeURIComponent(params.employeeId) }, select: { id: true, employeeId: true } });
  if (!emp) throw new ApiError(404, 'Employee not found.');
  const row = await db.employeePerformanceProfile.findUnique({
    where: { employeeProfileId_effectiveQuarter: { employeeProfileId: emp.id, effectiveQuarter: quarter } },
  });
  if (!row) throw new ApiError(404, 'No profile starts in that quarter.');
  await db.$transaction(async (tx) => {
    await tx.employeePerformanceProfile.delete({ where: { id: row.id } });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'PERFORMANCE_PROFILE_REMOVED',
      entityType: 'EmployeeProfile',
      entityId: emp.id,
      oldValues: { employeeId: emp.employeeId, profile: row.profile, effectiveQuarter: row.effectiveQuarter, justification: row.justification },
      newValues: null,
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });
  return NextResponse.json({ ok: true });
});
