import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError, Ctx } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import {
  currentRun,
  findDrift,
  isMenaitechAdmin,
  isMenaitechPaused,
  jobsForMonth,
  menaitechEnabled,
  menaitechTarget,
  setMenaitechPaused,
  startBackgroundRun,
} from '@/lib/menaitech';
import { lastPositionSync, syncPositionsFromMenaitech } from '@/lib/menaitechPositions';

export const dynamic = 'force-dynamic';

/**
 * Menaitech Sync screen API. Locked to MENAITECH_ADMIN_EMAILS on every call,
 * whatever the caller's role or permissions: anyone else gets 404 (the screen
 * does not exist for them) and the attempt is audit-logged.
 */
async function guard(req: NextRequest): Promise<Ctx> {
  const ctx = await getCtx(req);
  if (!isMenaitechAdmin(ctx.user.email)) {
    await logAudit(db, {
      userId: ctx.user.id,
      action: 'MENAITECH_ACCESS_DENIED',
      entityType: 'MenaitechSync',
      entityId: `${req.method} ${req.nextUrl.pathname}`,
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    }).catch(() => {});
    throw new ApiError(404, 'Not found.');
  }
  return ctx;
}

const monthRe = /^\d{4}-\d{2}$/;

export const GET = wrap(async (req: NextRequest) => {
  await guard(req);
  const monthParam = req.nextUrl.searchParams.get('month');

  const monthRows = await db.kpiSubmission.findMany({
    select: { submissionMonth: true },
    distinct: ['submissionMonth'],
    orderBy: { submissionMonth: 'desc' },
  });
  const months = monthRows.map((m) => m.submissionMonth);
  const month = monthParam && monthRe.test(monthParam) ? monthParam : months[0] ?? null;

  let rows: unknown[] = [];
  const counts: Record<string, number> = {};
  if (month) {
    const [subs, logs] = await Promise.all([
      db.kpiSubmission.findMany({
        where: { submissionMonth: month, submissionStatus: { not: 'DRAFT' } },
        select: { employeeProfileId: true, stage: true },
      }),
      db.menaitechSyncLog.findMany({ where: { submissionMonth: month } }),
    ]);
    const byEmp = new Map<string, { total: number; approved: number }>();
    for (const s of subs) {
      const e = byEmp.get(s.employeeProfileId) ?? { total: 0, approved: 0 };
      e.total++;
      if (s.stage === 'APPROVED') e.approved++;
      byEmp.set(s.employeeProfileId, e);
    }
    const logByEmp = new Map(logs.map((l) => [l.employeeProfileId, l]));
    const ids = Array.from(new Set([...byEmp.keys(), ...logByEmp.keys()]));
    const profiles = await db.employeeProfile.findMany({
      where: { id: { in: ids } },
      select: { id: true, employeeId: true, fullName: true, department: { select: { name: true } } },
    });
    const profileById = new Map(profiles.map((p) => [p.id, p]));

    rows = ids
      .map((id) => {
        const p = profileById.get(id);
        const k = byEmp.get(id) ?? { total: 0, approved: 0 };
        const log = logByEmp.get(id);
        // NOT_SYNCED: has approved KPIs Menaitech has never received.
        // WAITING: nothing approved yet, nothing to send.
        const status = log?.status ?? (k.approved > 0 ? 'NOT_SYNCED' : 'WAITING');
        counts[status] = (counts[status] ?? 0) + 1;
        return {
          employeeProfileId: id,
          employeeId: p?.employeeId ?? '?',
          fullName: p?.fullName ?? '(deleted)',
          department: p?.department?.name ?? '',
          kpisApproved: k.approved,
          kpisTotal: k.total,
          status,
          finalScore: log?.finalScore ?? null,
          detail: log?.detail ?? '',
          attempts: log?.attempts ?? 0,
          syncedAt: log?.syncedAt ?? null,
        };
      })
      .sort((a, b) => a.fullName.localeCompare(b.fullName));
  }

  return NextResponse.json({
    enabled: menaitechEnabled(),
    paused: await isMenaitechPaused(),
    target: menaitechTarget(),
    run: currentRun(),
    positions: await lastPositionSync(),
    months,
    month,
    counts,
    rows,
  });
});

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('sync'),
    month: z.string().regex(monthRe),
    // KPI-app employee IDs (= Menaitech employee codes); omit for the whole month.
    employeeIds: z.array(z.string().min(1)).optional(),
  }),
  z.object({ action: z.literal('retry_failed'), month: z.string().regex(monthRe) }),
  // Compare every month with Menaitech and re-sync the employee-months that differ.
  z.object({ action: z.literal('repair') }),
  // Overwrite every KPI employee's position with Menaitech's (dryRun: preview only).
  z.object({ action: z.literal('sync_positions'), dryRun: z.boolean().optional() }),
  z.object({ action: z.literal('pause') }),
  z.object({ action: z.literal('resume') }),
]);

export const POST = wrap(async (req: NextRequest) => {
  const ctx = await guard(req);
  const body = bodySchema.parse(await req.json());
  const audit = (newValues: unknown) =>
    logAudit(db, {
      userId: ctx.user.id,
      action: 'MENAITECH_SYNC',
      entityType: 'MenaitechSync',
      entityId: 'month' in body ? body.month : body.action,
      newValues,
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });

  if (body.action === 'pause' || body.action === 'resume') {
    await setMenaitechPaused(body.action === 'pause');
    await audit({ action: body.action });
    return NextResponse.json({ ok: true, paused: body.action === 'pause' });
  }

  if (!menaitechEnabled()) {
    throw new ApiError(409, 'Menaitech sync is switched off on the server (MENAITECH_SYNC_ENABLED / MENAITECH_DB_* in .env).');
  }

  if (body.action === 'sync_positions') {
    const result = await syncPositionsFromMenaitech({
      source: body.dryRun ? 'preview from the Menaitech Sync screen' : 'Menaitech Sync screen',
      userId: ctx.user.id,
      dryRun: body.dryRun,
    });
    if (!body.dryRun) await audit({ action: 'sync_positions', changed: result.changed, unchanged: result.unchanged });
    return NextResponse.json({ ok: true, result });
  }

  if (body.action === 'repair') {
    const drift = await findDrift();
    const label = drift.length ? `Fix ${drift.length} month(s) that differed from Menaitech` : 'All months already match Menaitech';
    if (!startBackgroundRun(label, drift)) throw new ApiError(409, 'A sync is already running - wait for it to finish.');
    await audit({ action: 'repair', jobs: drift.length, months: drift.map((d) => `${d.month} ${d.employeeId}: ${d.reason}`) });
    return NextResponse.json({ ok: true, started: drift.length });
  }

  let jobs: { employeeProfileId: string; month: string }[];
  if (body.action === 'retry_failed') {
    const failed = await db.menaitechSyncLog.findMany({
      where: { submissionMonth: body.month, status: { in: ['FAILED', 'SKIPPED'] } },
      select: { employeeProfileId: true },
    });
    jobs = failed.map((f) => ({ employeeProfileId: f.employeeProfileId, month: body.month }));
  } else {
    let profileIds: string[] | undefined;
    if (body.employeeIds) {
      const profiles = await db.employeeProfile.findMany({
        where: { employeeId: { in: body.employeeIds } },
        select: { id: true },
      });
      profileIds = profiles.map((p) => p.id);
    }
    jobs = await jobsForMonth(body.month, profileIds);
  }

  const label =
    body.action === 'retry_failed'
      ? `Retry failed ${body.month}`
      : `Sync ${body.month}${body.employeeIds ? ` (${body.employeeIds.join(', ')})` : ''}`;
  if (!startBackgroundRun(label, jobs)) throw new ApiError(409, 'A sync is already running - wait for it to finish.');
  await audit({ action: body.action, employeeIds: 'employeeIds' in body ? body.employeeIds ?? 'ALL' : undefined, jobs: jobs.length });
  return NextResponse.json({ ok: true, started: jobs.length });
});
