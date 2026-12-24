import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { recordAcknowledgements, trailKpi } from '@/lib/kpiTrail';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * The results HR can still acknowledge: approved by Compliance, and without an
 * acknowledgement in their current cycle. Everything else - in review, open for
 * correction, already acknowledged - is only counted.
 */
async function loadMonth(month: string, who: { employeeProfileId?: string; departmentId?: string }) {
  const subs = await db.kpiSubmission.findMany({
    where: {
      submissionMonth: month,
      submissionStatus: { not: 'DRAFT' },
      ...(who.employeeProfileId ? { employeeProfileId: who.employeeProfileId } : {}),
      employee: { isActive: true, ...(who.departmentId ? { departmentId: who.departmentId } : {}) },
    },
    select: {
      id: true, employeeProfileId: true, kpiAssignmentId: true, submissionMonth: true, cycle: true, stage: true,
      kpiAssignment: { select: { kpi: { select: { kpiCode: true, kpiName: true } } } },
      employee: { select: { employeeId: true, fullName: true } },
    },
    orderBy: [{ employee: { fullName: 'asc' } }],
  });
  const acknowledged = await db.kpiTrailEntry.findMany({
    where: {
      submissionMonth: month, stage: 'HR_ACKNOWLEDGEMENT', kind: 'STAGE', supersededOn: null,
      ...(who.employeeProfileId ? { employeeProfileId: who.employeeProfileId } : {}),
    },
    select: { kpiSubmissionId: true, cycle: true },
  });
  const have = new Set(acknowledged.map((a) => `${a.kpiSubmissionId}:${a.cycle}`));
  const state = (s: (typeof subs)[number]) =>
    s.stage !== 'APPROVED' ? 'PENDING' : have.has(`${s.id}:${s.cycle}`) ? 'ACKNOWLEDGED' : 'ELIGIBLE';
  return subs.map((s) => ({ ...s, state: state(s) }));
}

/** What an acknowledgement would cover. GET ?month=YYYY-MM & (departmentId | employeeProfileId) */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'submissions.hr_acknowledge');
  const sp = req.nextUrl.searchParams;
  const month = sp.get('month') ?? '';
  const departmentId = sp.get('departmentId') || undefined;
  const employeeProfileId = sp.get('employeeProfileId') || undefined;
  if (!MONTH.test(month)) throw new ApiError(400, 'month=YYYY-MM is required.');
  if (!departmentId && !employeeProfileId) throw new ApiError(400, 'Choose an employee or a department.');

  const rows = await loadMonth(month, { departmentId, employeeProfileId });
  const people = new Map<string, { profileId: string; employeeId: string; fullName: string; eligible: string[]; acknowledged: number; pending: number }>();
  for (const r of rows) {
    const p = people.get(r.employeeProfileId) ?? {
      profileId: r.employeeProfileId, employeeId: r.employee.employeeId, fullName: r.employee.fullName, eligible: [], acknowledged: 0, pending: 0,
    };
    if (r.state === 'ELIGIBLE') p.eligible.push(r.kpiAssignment.kpi.kpiCode);
    else if (r.state === 'ACKNOWLEDGED') p.acknowledged++;
    else p.pending++;
    people.set(r.employeeProfileId, p);
  }
  const count = (s: string) => rows.filter((r) => r.state === s).length;
  return NextResponse.json({
    month,
    eligible: count('ELIGIBLE'),
    acknowledged: count('ACKNOWLEDGED'),
    pending: count('PENDING'),
    employees: [...people.values()],
  });
});

const bodySchema = z
  .object({
    month: z.string().regex(MONTH),
    employeeProfileId: z.string().min(1).optional(),
    departmentId: z.string().min(1).optional(),
  })
  .refine((b) => !!b.employeeProfileId !== !!b.departmentId, 'Choose either one employee or one department.');

/**
 * Records the HR acknowledgement - of one employee's approved results, or of
 * every eligible result in a department at once - with the HR representative's
 * name and today's date. Results that are not eligible are left out, and an
 * acknowledgement already on record is never replaced.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'submissions.hr_acknowledge');
  const body = bodySchema.parse(await req.json());
  const rows = await loadMonth(body.month, body);
  const eligible = rows.filter((r) => r.state === 'ELIGIBLE');
  if (eligible.length === 0) {
    throw new ApiError(
      409,
      rows.some((r) => r.state === 'ACKNOWLEDGED')
        ? 'Everything approved so far is already acknowledged.'
        : 'Nothing to acknowledge yet - only results approved by Compliance can be acknowledged.'
    );
  }
  const people = new Set(eligible.map((r) => r.employeeProfileId));
  try {
    await db.$transaction(
      async (tx) => {
        await recordAcknowledgements(
          tx,
          eligible.map((r) => trailKpi(r, r.kpiAssignment.kpi.kpiCode)),
          { userId: ctx.user.id, name: ctx.user.fullName }
        );
        await logAudit(tx, {
          userId: ctx.user.id,
          action: 'HR_ACKNOWLEDGED',
          entityType: body.departmentId ? 'Department' : 'EmployeeProfile',
          entityId: body.departmentId ?? body.employeeProfileId,
          newValues: {
            month: body.month,
            scope: body.departmentId ? 'DEPARTMENT' : 'EMPLOYEE',
            employees: people.size,
            kpis: eligible.map((r) => `${r.employee.employeeId}:${r.kpiAssignment.kpi.kpiCode}`),
          },
          ipAddress: ctx.ip,
          userAgent: ctx.ua,
        });
      },
      { timeout: 30000 }
    );
  } catch (e: any) {
    if (e?.code === 'P2002') throw new ApiError(409, 'Some of these were acknowledged a moment ago. Refresh to see them.');
    throw e;
  }
  return NextResponse.json({ ok: true, kpis: eligible.length, employees: people.size, byName: ctx.user.fullName });
});
