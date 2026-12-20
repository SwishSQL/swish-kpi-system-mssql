import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { notifyUsers, submissionLink } from '@/lib/notify';

export const dynamic = 'force-dynamic';

const optionalDate = z.string().nullable().optional();

const patchSchema = z.object({
  action: z.enum(['open', 'close', 'lock', 'reopen', 'update']),
  // Each date: a value sets it, null clears it, absent leaves it alone.
  deadlineAt: optionalDate,
  gracePeriodEndsAt: optionalDate,
  // Approval-stage deadlines: reference dates for reviewers (display and
  // overdue flags only) - they never block an approval.
  lineManagerDeadlineAt: optionalDate,
  departmentManagerDeadlineAt: optionalDate,
  complianceDeadlineAt: optionalDate,
});

const DATE_FIELDS = [
  ['deadlineAt', 'The submission deadline'],
  ['gracePeriodEndsAt', 'Grace until'],
  ['lineManagerDeadlineAt', 'The line-manager approval deadline'],
  ['departmentManagerDeadlineAt', 'The department-manager approval deadline'],
  ['complianceDeadlineAt', 'The compliance review deadline'],
] as const;
type DateField = (typeof DATE_FIELDS)[number][0];

/** undefined = leave alone, null = clear, otherwise the date; a value that is not a date is refused. */
function parsePeriodDate(v: string | null | undefined, label: string): Date | null | undefined {
  if (v === undefined) return undefined;
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new ApiError(400, `${label} is not a valid date.`);
  return d;
}

export const PATCH = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'periods.manage');
  const body = patchSchema.parse(await req.json());

  const period = await db.submissionPeriod.findUnique({ where: { id: params.id } });
  if (!period) throw new ApiError(404, 'Period not found.');
  const monthKey = `${period.year}-${String(period.month).padStart(2, '0')}`;
  // Parsed before the transaction so a bad date changes nothing.
  const dates: Partial<Record<DateField, Date | null>> = {};
  for (const [key, label] of DATE_FIELDS) {
    const v = parsePeriodDate(body[key], label);
    if (v !== undefined) dates[key] = v;
  }

  await db.$transaction(async (tx) => {
    if (body.action === 'open') {
      await tx.submissionPeriod.update({
        where: { id: period.id },
        data: { status: 'OPEN', opensAt: period.opensAt ?? new Date() },
      });
    } else if (body.action === 'close') {
      await tx.submissionPeriod.update({ where: { id: period.id }, data: { status: 'CLOSED' } });
    } else if (body.action === 'lock') {
      await tx.submissionPeriod.update({
        where: { id: period.id },
        data: { status: 'LOCKED', lockedAt: new Date() },
      });
      await tx.kpiSubmission.updateMany({
        where: { submissionMonth: monthKey, submissionStatus: { in: ['SUBMITTED', 'UPDATED', 'REOPENED'] } },
        data: { submissionStatus: 'LOCKED', lockedAt: new Date() },
      });
    } else if (body.action === 'reopen') {
      await tx.submissionPeriod.update({
        where: { id: period.id },
        data: { status: 'OPEN', reopenedAt: new Date(), lockedAt: null },
      });
      await tx.kpiSubmission.updateMany({
        where: { submissionMonth: monthKey, submissionStatus: 'LOCKED' },
        data: { submissionStatus: 'REOPENED', lockedAt: null },
      });
    }
    if (Object.keys(dates).length > 0) {
      await tx.submissionPeriod.update({ where: { id: period.id }, data: dates });
    }
    await logAudit(tx, {
      userId: ctx.user.id,
      action: `PERIOD_${body.action.toUpperCase()}`,
      entityType: 'SubmissionPeriod',
      entityId: period.id,
      // The dates being changed are recorded with what they were before.
      oldValues: {
        status: period.status,
        ...Object.fromEntries(Object.keys(dates).map((k) => [k, period[k as DateField]])),
      },
      newValues: body,
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });

    if (body.action === 'lock' || body.action === 'reopen') {
      const affected = await tx.kpiSubmission.findMany({
        where: { submissionMonth: monthKey },
        select: { employee: { select: { userId: true } } },
        distinct: ['employeeProfileId'],
      });
      const userIds = affected.map((a) => a.employee.userId).filter((x): x is string => !!x);
      await notifyUsers(tx, userIds, {
        type: body.action === 'lock' ? 'PERIOD_LOCKED' : 'SUBMISSION_REOPENED',
        title: body.action === 'lock' ? `Period ${monthKey} locked` : `Period ${monthKey} reopened`,
        message:
          body.action === 'lock'
            ? `The submission month ${monthKey} has been locked. Results can no longer be edited.`
            : `The submission month ${monthKey} has been reopened for edits.`,
        entityType: 'SubmissionPeriod',
        entityId: period.id,
        link: submissionLink(monthKey),
      });
    }
  });

  return NextResponse.json({ ok: true });
});
