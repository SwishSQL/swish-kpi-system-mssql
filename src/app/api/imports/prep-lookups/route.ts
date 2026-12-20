import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';

export const dynamic = 'force-dynamic';

/**
 * GET /api/imports/prep-lookups?type=employees|kpi_library|assignments[&year=YYYY]
 *
 * Read-only reference data for the Import preparation screen
 * (src/components/admin/ImportPrep.tsx, logic in src/lib/importPrep.ts): the
 * exact Employee IDs, emails, department names and KPI codes the short sheets
 * are checked against, matched there by exact text. Same permission as the
 * Import Data tab. Nothing is written - not even an audit row - and the
 * importer is never called from here.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'imports.run');
  const sp = req.nextUrl.searchParams;
  const type = sp.get('type');

  if (type === 'employees') {
    const [profiles, users, departments] = await Promise.all([
      db.employeeProfile.findMany({ select: { employeeId: true, fullName: true, isActive: true } }),
      // Every account, active or not: an email or Employee ID held by any of
      // them would be updated or re-linked by the importer, not created.
      db.user.findMany({ select: { employeeId: true, email: true } }),
      db.department.findMany({ select: { name: true, isActive: true }, orderBy: { name: 'asc' } }),
    ]);
    return NextResponse.json({
      type,
      employees: profiles,
      userEmployeeIds: users.map((u) => u.employeeId),
      emails: users.map((u) => u.email.toLowerCase()),
      departments,
    });
  }

  if (type === 'kpi_library') {
    const [kpis, departments] = await Promise.all([
      db.kpi.findMany({ select: { kpiCode: true } }),
      db.department.findMany({ select: { name: true, isActive: true }, orderBy: { name: 'asc' } }),
    ]);
    return NextResponse.json({ type, kpiCodes: kpis.map((k) => k.kpiCode), departments });
  }

  if (type === 'assignments') {
    const year = Number(sp.get('year')) || new Date().getFullYear();
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw new ApiError(400, 'year must be between 2000 and 2100.');
    const [profiles, kpis, existing] = await Promise.all([
      db.employeeProfile.findMany({
        select: {
          employeeId: true, fullName: true, isActive: true, position: true, perspective: true, dateOfHiring: true,
          department: { select: { name: true } },
        },
      }),
      db.kpi.findMany({
        select: {
          kpiCode: true, kpiName: true, isActive: true, approvalStatus: true, varianceIndicator: true,
          matrixType: true, frequency: true, formOfSubmission: true, strategicPillar: true,
        },
      }),
      // What the importer itself matches for an update: active assignments of the year.
      db.kpiAssignment.findMany({
        where: { year, isActive: true },
        select: { weight: true, employee: { select: { employeeId: true } }, kpi: { select: { kpiCode: true } } },
      }),
    ]);
    return NextResponse.json({
      type,
      year,
      employees: profiles.map((p) => ({
        employeeId: p.employeeId,
        fullName: p.fullName,
        isActive: p.isActive,
        department: p.department?.name ?? null,
        position: p.position,
        // Same form as the native "current data" template.
        dateOfHiring: p.dateOfHiring ? p.dateOfHiring.toISOString().slice(0, 10) : null,
        perspective: p.perspective,
      })),
      kpis,
      existing: existing.map((a) => ({ employeeId: a.employee.employeeId, kpiCode: a.kpi.kpiCode, weight: a.weight })),
    });
  }

  throw new ApiError(400, 'type must be employees, kpi_library or assignments.');
});
