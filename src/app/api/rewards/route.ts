import { NextRequest, NextResponse } from 'next/server';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { buildRegister, registerCounts } from '@/lib/rewardsRegister';
import { requireAdminOrHr, loadSettingRows, settingsForQuarter } from '@/lib/performanceProfiles';
import { BASELINE_SETTINGS, QUARTER_RE, currentQuarter } from '@/lib/scorecardPolicy';
import { TIER_SCHEDULE, TIER_MIN, TIER_MAX } from '@/lib/rewardPolicy';

export const dynamic = 'force-dynamic';

/**
 * GET ?quarter=2027-Q1 - the Employee Score, Tier & Reward register.
 * CONFIDENTIAL: Admin / HR only, enforced here on the server (the sidebar
 * entry is only a convenience). Indicative and read-only.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requireAdminOrHr(ctx);
  const quarter = req.nextUrl.searchParams.get('quarter') || currentQuarter();
  if (!QUARTER_RE.test(quarter)) throw new ApiError(400, 'Quarter must look like 2027-Q1.');

  const rows = await buildRegister(ctx, quarter);
  const settingRows = await loadSettingRows();
  return NextResponse.json({
    quarter,
    settings: settingsForQuarter(settingRows, quarter),
    baseline: BASELINE_SETTINGS,
    schedule: TIER_SCHEDULE,
    scheduleBounds: { min: TIER_MIN, max: TIER_MAX },
    counts: registerCounts(rows),
    rows: rows.map(({ card, ...r }) => ({
      ...r,
      components: card.result.components.map((c) => ({
        key: c.key,
        label: c.label,
        achievement: c.achievement,
        state: c.state,
        coverage: c.coverage,
        weight: c.weight,
        threshold: c.threshold,
        outcome: c.outcome,
        contribution: c.contribution,
        months: c.months,
        note: c.note ?? null,
      })),
      totalWeight: card.result.totalWeight,
      company: card.company ? { name: card.company.name, code: card.company.code } : null,
    })),
  });
});
