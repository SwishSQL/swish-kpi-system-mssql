import { NextRequest, NextResponse } from 'next/server';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { db } from '@/lib/db';
import { logAudit } from '@/lib/audit';
import { requireAdminOrHr, loadSettingRows } from '@/lib/performanceProfiles';
import { BASELINE_SETTINGS, currentQuarter, validateSettings } from '@/lib/scorecardPolicy';

export const dynamic = 'force-dynamic';

/**
 * Scorecard Settings - component weights and thresholds per Performance
 * Profile, effective from a quarter. Admin / HR only.
 *   GET  baseline + every saved version (with who saved it)
 *   POST {profile, effectiveQuarter, kpiWeight, kpiThreshold, salesWeight?,
 *         salesThreshold?, ebitdaWeight?, ebitdaThreshold?, note}
 * A saved version applies from its quarter until a later one replaces it.
 * Only the current or a future quarter can be set, so closed quarters keep
 * the weights they were scored with.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requireAdminOrHr(ctx);
  const rows = await db.scorecardPolicy.findMany({ orderBy: [{ profile: 'asc' }, { effectiveQuarter: 'desc' }] });
  const userIds = [...new Set(rows.map((r) => r.setByUserId).filter((x): x is string => !!x))];
  const users = userIds.length
    ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true, email: true } })
    : [];
  const who = new Map(users.map((u) => [u.id, u.fullName || u.email]));
  return NextResponse.json({
    baseline: BASELINE_SETTINGS,
    currentQuarter: currentQuarter(),
    saved: rows.map((r) => ({ ...r, setBy: r.setByUserId ? who.get(r.setByUserId) ?? 'Unknown user' : null })),
  });
});

export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requireAdminOrHr(ctx);
  const body = await req.json().catch(() => ({}));
  const { errors, value } = validateSettings(body ?? {});
  if (!value) throw new ApiError(400, errors.join(' '));
  if (value.effectiveQuarter < currentQuarter()) {
    throw new ApiError(400, `Settings can only take effect from the current quarter (${currentQuarter()}) or later; earlier quarters keep the weights they were scored with.`);
  }
  const note = String(body.note ?? '').trim().slice(0, 1000);
  if (note.length < 3) throw new ApiError(400, 'Give a short reason for the change.');

  const before = (await loadSettingRows()).find((r) => r.profile === value.profile && r.effectiveQuarter === value.effectiveQuarter) ?? null;
  const data = {
    kpiWeight: value.kpiWeight,
    kpiThreshold: value.kpiThreshold,
    salesWeight: value.salesWeight,
    salesThreshold: value.salesThreshold,
    ebitdaWeight: value.ebitdaWeight,
    ebitdaThreshold: value.ebitdaThreshold,
    note,
    setByUserId: ctx.user.id,
  };
  const saved = await db.$transaction(async (tx) => {
    const row = await tx.scorecardPolicy.upsert({
      where: { profile_effectiveQuarter: { profile: value.profile, effectiveQuarter: value.effectiveQuarter } },
      create: { profile: value.profile, effectiveQuarter: value.effectiveQuarter, ...data },
      update: data,
    });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'SCORECARD_SETTINGS_SAVED',
      entityType: 'ScorecardPolicy',
      entityId: row.id,
      oldValues: before,
      newValues: { profile: value.profile, effectiveQuarter: value.effectiveQuarter, ...data, setByUserId: undefined },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
    return row;
  });
  return NextResponse.json({ ok: true, saved });
});

export const DELETE = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requireAdminOrHr(ctx);
  const id = req.nextUrl.searchParams.get('id') ?? '';
  const row = await db.scorecardPolicy.findUnique({ where: { id } });
  if (!row) throw new ApiError(404, 'That saved setting no longer exists.');
  if (row.effectiveQuarter < currentQuarter()) {
    throw new ApiError(400, 'A setting already in force for a past quarter cannot be removed; save a newer quarter instead.');
  }
  await db.$transaction(async (tx) => {
    await tx.scorecardPolicy.delete({ where: { id } });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'SCORECARD_SETTINGS_REMOVED',
      entityType: 'ScorecardPolicy',
      entityId: id,
      oldValues: row,
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });
  return NextResponse.json({ ok: true });
});
