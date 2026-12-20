import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';

export const dynamic = 'force-dynamic';

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const periods = await db.submissionPeriod.findMany({
    orderBy: [{ year: 'desc' }, { month: 'desc' }],
    take: 36,
  });
  return NextResponse.json({ periods, canManage: ctx.perms.has('periods.manage') });
});

const optionalDate = z.string().nullable().optional();

const createSchema = z.object({
  month: z.number().int().min(1).max(12),
  year: z.number().int().min(2000).max(2100),
  deadlineAt: optionalDate,
  gracePeriodEndsAt: optionalDate,
  // Approval-stage deadlines: reference dates for reviewers, never a block.
  lineManagerDeadlineAt: optionalDate,
  departmentManagerDeadlineAt: optionalDate,
  complianceDeadlineAt: optionalDate,
});

/** A date sent by the form, or null; a value that is not a date is refused rather than stored as garbage. */
function parsePeriodDate(v: string | null | undefined, label: string): Date | null {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new ApiError(400, `${label} is not a valid date.`);
  return d;
}

export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'periods.manage');
  const body = createSchema.parse(await req.json());

  const existing = await db.submissionPeriod.findUnique({
    where: { year_month: { year: body.year, month: body.month } },
  });
  if (existing) throw new ApiError(409, 'This submission month already exists.');

  const period = await db.submissionPeriod.create({
    data: {
      month: body.month,
      year: body.year,
      status: 'OPEN',
      opensAt: new Date(),
      deadlineAt: parsePeriodDate(body.deadlineAt, 'The submission deadline'),
      gracePeriodEndsAt: parsePeriodDate(body.gracePeriodEndsAt, 'Grace until'),
      lineManagerDeadlineAt: parsePeriodDate(body.lineManagerDeadlineAt, 'The line-manager approval deadline'),
      departmentManagerDeadlineAt: parsePeriodDate(body.departmentManagerDeadlineAt, 'The department-manager approval deadline'),
      complianceDeadlineAt: parsePeriodDate(body.complianceDeadlineAt, 'The compliance review deadline'),
    },
  });
  await logAudit(db, {
    userId: ctx.user.id,
    action: 'PERIOD_CREATED',
    entityType: 'SubmissionPeriod',
    entityId: period.id,
    newValues: body,
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });
  return NextResponse.json({ ok: true, id: period.id });
});
