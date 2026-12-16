import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { authorityIn, loadAuthorityContext, monthKey, shiftMonth } from '@/lib/approvals';

export const dynamic = 'force-dynamic';

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
/** How far ahead a vacation can be marked, and how many months one call may cover. */
const MAX_AHEAD = 12;
const MAX_SPAN = 12;

type Ctx = Awaited<ReturnType<typeof getCtx>>;

const actorOf = (ctx: Ctx) => ({
  profileId: ctx.profile?.id ?? null,
  employeeId: ctx.profile?.employeeId ?? null,
  systemRole: ctx.user.systemRole,
  perms: ctx.perms,
});

/** Every month from..to inclusive (at most MAX_SPAN + 1, so callers can tell it was cut). */
function monthsBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let m = from; m <= to && out.length <= MAX_SPAN; m = shiftMonth(m, 1)) out.push(m);
  return out;
}

function checkMonths(months: string[]) {
  const latest = shiftMonth(monthKey(new Date()), MAX_AHEAD);
  const bad = months.find((m) => !MONTH.test(m));
  if (bad) throw new ApiError(400, `"${bad}" is not a month - use YYYY-MM.`);
  const tooFar = months.find((m) => m > latest);
  if (tooFar) throw new ApiError(400, `Vacation can be marked up to ${MAX_AHEAD} months ahead (until ${latest}).`);
}

/**
 * Line managers (anyone above the employee in the reporting line), the
 * employee's department manager, Compliance and administrators. An employee
 * never marks their own (authorityIn gives nobody line or department
 * authority over themselves).
 */
async function requireAuthority(ctx: Ctx, employeeProfileId: string) {
  const profile = await db.employeeProfile.findUnique({
    where: { id: employeeProfileId },
    select: { id: true, employeeId: true, fullName: true },
  });
  if (!profile) throw new ApiError(404, 'Employee not found.');
  const authority = authorityIn(await loadAuthorityContext(), actorOf(ctx), profile.id);
  if (!(authority.levels.length > 0 || authority.isAdmin)) {
    throw new ApiError(403, "Only this employee's line manager, department manager or an administrator can mark vacation.");
  }
  return profile;
}

/**
 * The people the caller may mark on vacation, with the months between from
 * and to (YYYY-MM, at most a year) they are already marked for.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const now = monthKey(new Date());
  const from = req.nextUrl.searchParams.get('from') || now;
  const to = req.nextUrl.searchParams.get('to') || from;
  if (!MONTH.test(from) || !MONTH.test(to) || from > to) throw new ApiError(400, 'Choose a from and to month.');
  const months = monthsBetween(from, to);
  if (months.length > MAX_SPAN) throw new ApiError(400, `Choose at most ${MAX_SPAN} months at a time.`);

  const authCtx = await loadAuthorityContext();
  const actor = actorOf(ctx);
  const ids = [...authCtx.byProfileId.keys()].filter((id) => {
    if (id === ctx.profile?.id) return false;
    const a = authorityIn(authCtx, actor, id);
    return a.levels.length > 0 || a.isAdmin;
  });

  const [profiles, vacations] = await Promise.all([
    db.employeeProfile.findMany({
      where: { id: { in: ids }, isActive: true },
      select: {
        id: true,
        employeeId: true,
        fullName: true,
        position: true,
        directManagerEmployeeId: true,
        department: { select: { name: true } },
      },
    }),
    db.employeeVacation.findMany({
      where: { employeeProfileId: { in: ids }, submissionMonth: { in: months } },
      select: { employeeProfileId: true, submissionMonth: true },
    }),
  ]);
  const managerIds = [...new Set(profiles.map((p) => p.directManagerEmployeeId).filter((x): x is string => !!x))];
  const managers = new Map(
    (await db.employeeProfile.findMany({ where: { employeeId: { in: managerIds } }, select: { employeeId: true, fullName: true } })).map(
      (m) => [m.employeeId, m.fullName]
    )
  );
  const marked = new Map<string, string[]>();
  for (const v of vacations) marked.set(v.employeeProfileId, [...(marked.get(v.employeeProfileId) ?? []), v.submissionMonth]);

  return NextResponse.json({
    from,
    to,
    months,
    latestMonth: shiftMonth(now, MAX_AHEAD),
    employees: profiles
      .map((p) => ({
        profileId: p.id,
        employeeId: p.employeeId,
        name: p.fullName,
        position: p.position,
        departmentName: p.department?.name ?? null,
        managerName: p.directManagerEmployeeId ? managers.get(p.directManagerEmployeeId) ?? null : null,
        directReport: !!ctx.profile && p.directManagerEmployeeId === ctx.profile.employeeId,
        vacationMonths: (marked.get(p.id) ?? []).sort(),
      }))
      .sort(
        (a, b) =>
          Number(b.directReport) - Number(a.directReport) ||
          (a.departmentName ?? '￿').localeCompare(b.departmentName ?? '￿') ||
          a.name.localeCompare(b.name)
      ),
  });
});

// One month (as the Submissions card sends it) or several (the Vacations planner).
const bodySchema = z
  .object({
    employeeProfileId: z.string().min(1),
    month: z.string().optional(),
    months: z.array(z.string()).min(1).max(MAX_SPAN).optional(),
  })
  .refine((b) => !!b.month || !!b.months?.length, 'Choose a month.');

const monthsOf = (b: z.infer<typeof bodySchema>) => [...new Set(b.months ?? [b.month!])].sort();

/**
 * Marks an employee away for whole months, so getDueAssignments() (in
 * src/lib/submissions.ts) stops requiring and stops counting their KPIs for
 * them - see that function for why nothing else needs to know this exists.
 * Allowed even when results are already recorded for a month; they are left
 * untouched and simply stop being displayed/counted while this is set.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const body = bodySchema.parse(await req.json());
  const months = monthsOf(body);
  checkMonths(months);
  const profile = await requireAuthority(ctx, body.employeeProfileId);

  await db.$transaction(async (tx) => {
    for (const month of months) {
      await tx.employeeVacation.upsert({
        where: { employeeProfileId_submissionMonth: { employeeProfileId: profile.id, submissionMonth: month } },
        create: { employeeProfileId: profile.id, submissionMonth: month, markedByUserId: ctx.user.id },
        update: {},
      });
    }
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'VACATION_MARKED',
      entityType: 'EmployeeProfile',
      entityId: profile.id,
      newValues: { employeeId: profile.employeeId, ...(months.length === 1 ? { month: months[0] } : { months }) },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });

  return NextResponse.json({ ok: true, months });
});

export const DELETE = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const body = bodySchema.parse(await req.json());
  const months = monthsOf(body);
  if (months.some((m) => !MONTH.test(m))) throw new ApiError(400, 'Use YYYY-MM months.');
  const profile = await requireAuthority(ctx, body.employeeProfileId);

  await db.$transaction(async (tx) => {
    await tx.employeeVacation.deleteMany({
      where: { employeeProfileId: profile.id, submissionMonth: { in: months } },
    });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'VACATION_UNMARKED',
      entityType: 'EmployeeProfile',
      entityId: profile.id,
      oldValues: { employeeId: profile.employeeId, ...(months.length === 1 ? { month: months[0] } : { months }) },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });

  return NextResponse.json({ ok: true, months });
});
