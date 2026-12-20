import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { isAdminOrHr, requireAdminOrHr, profilesForQuarter } from '@/lib/performanceProfiles';
import { PROFILE_LABEL, QUARTER_RE, currentQuarter, isProfileCode } from '@/lib/scorecardPolicy';

export const dynamic = 'force-dynamic';

/**
 * GET  ?quarter=2027-Q1  - the Performance Profile in force for every active
 *      employee that quarter (absent = not set) plus department counts. A
 *      profile says which scorecard components apply; it is not an access role
 *      and carries no reward data, so anyone who can see Users may read it.
 * POST - Admin/HR set one employee's profile from a quarter on (individually,
 *      with a reason). Re-setting the same quarter corrects that quarter's row;
 *      other quarters keep their history.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  if (!isAdminOrHr(ctx)) requirePerm(ctx, 'users.view', 'departments.view', 'hierarchy.view');
  const quarter = req.nextUrl.searchParams.get('quarter') || currentQuarter();
  if (!QUARTER_RE.test(quarter)) throw new ApiError(400, 'Quarter must look like 2027-Q1.');

  const employees = await db.employeeProfile.findMany({
    where: { isActive: true },
    select: { id: true, employeeId: true, departmentId: true },
  });
  const map = await profilesForQuarter(quarter);
  const profiles = employees.map((e) => {
    const p = map.get(e.id);
    return { employeeId: e.employeeId, employeeProfileId: e.id, departmentId: e.departmentId, code: p?.code ?? null, label: p?.label ?? 'Not set', effectiveQuarter: p?.effectiveQuarter ?? null };
  });
  const byDept = new Map<string, { departmentId: string | null; FINANCIAL_KPI: number; KPI_ONLY: number; NOT_SET: number }>();
  for (const p of profiles) {
    const k = p.departmentId ?? '';
    const row = byDept.get(k) ?? { departmentId: p.departmentId, FINANCIAL_KPI: 0, KPI_ONLY: 0, NOT_SET: 0 };
    row[p.code ?? 'NOT_SET']++;
    byDept.set(k, row);
  }
  return NextResponse.json({
    quarter,
    canManage: isAdminOrHr(ctx),
    profiles,
    totals: {
      FINANCIAL_KPI: profiles.filter((p) => p.code === 'FINANCIAL_KPI').length,
      KPI_ONLY: profiles.filter((p) => p.code === 'KPI_ONLY').length,
      NOT_SET: profiles.filter((p) => !p.code).length,
    },
    departments: [...byDept.values()],
  });
});

const setSchema = z.object({
  employeeId: z.string().min(1),
  profile: z.string(),
  effectiveQuarter: z.string().regex(QUARTER_RE, 'Quarter must look like 2027-Q1'),
  justification: z.string().trim().min(3, 'Give a short business reason').max(1000),
});

export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requireAdminOrHr(ctx);
  const body = setSchema.parse(await req.json());
  if (!isProfileCode(body.profile)) throw new ApiError(400, 'Profile must be Financial + KPI or KPI Only.');
  const emp = await db.employeeProfile.findUnique({ where: { employeeId: body.employeeId }, select: { id: true, employeeId: true, fullName: true } });
  if (!emp) throw new ApiError(404, 'Employee not found.');

  const result = await db.$transaction(async (tx) => {
    const existing = await tx.employeePerformanceProfile.findUnique({
      where: { employeeProfileId_effectiveQuarter: { employeeProfileId: emp.id, effectiveQuarter: body.effectiveQuarter } },
    });
    const row = existing
      ? await tx.employeePerformanceProfile.update({
          where: { id: existing.id },
          data: { profile: body.profile, justification: body.justification, setByUserId: ctx.user.id },
        })
      : await tx.employeePerformanceProfile.create({
          data: {
            employeeProfileId: emp.id,
            profile: body.profile,
            effectiveQuarter: body.effectiveQuarter,
            justification: body.justification,
            setByUserId: ctx.user.id,
          },
        });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'PERFORMANCE_PROFILE_SET',
      entityType: 'EmployeeProfile',
      entityId: emp.id,
      oldValues: existing ? { profile: existing.profile, effectiveQuarter: existing.effectiveQuarter, justification: existing.justification } : null,
      newValues: { employeeId: emp.employeeId, profile: body.profile, effectiveQuarter: body.effectiveQuarter, reason: body.justification },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
    return row;
  });

  return NextResponse.json({
    ok: true,
    message: `${emp.fullName} is ${PROFILE_LABEL[body.profile]} from ${body.effectiveQuarter}.`,
    row: result,
  });
});
