import type { Ctx } from '@/lib/api';
import { buildScorecards, scorecardScopeIds, type EmployeeScorecard } from '@/lib/scorecardData';
import { requireAdminOrHr } from '@/lib/performanceProfiles';
import { rewardFor, type RewardResult } from '@/lib/rewardPolicy';

/**
 * Rewards & Tiers register - CONFIDENTIAL, Admin / HR only (role check, not a
 * permission code), within the caller's existing employee scope. Indicative
 * read-only figures derived in memory from the very same scorecard results the
 * Scorecard shows (src/lib/scorecardData.ts); nothing here is stored, approved
 * or paid. The screen and the Excel export both call this one function.
 */
export interface RegisterRow {
  employeeId: string;
  name: string;
  position: string | null;
  departmentId: string;
  department: string;
  profile: { code: string; label: string; effectiveQuarter: string } | null;
  kpi: number | null;
  kpiState: string;
  sales: number | null;
  salesState: string;
  ebitda: number | null;
  ebitdaState: string;
  total: number | null;
  totalState: string;
  reward: RewardResult;
  status: string;
  card: EmployeeScorecard;
}

export async function buildRegister(ctx: Ctx, quarter: string): Promise<RegisterRow[]> {
  requireAdminOrHr(ctx);
  const cards = await buildScorecards(await scorecardScopeIds(ctx), quarter);
  return cards
    .map((c) => {
      const [k, s, e] = c.result.components;
      return {
        employeeId: c.employeeId,
        name: c.name,
        position: c.position,
        departmentId: c.departmentId ?? 'none',
        department: c.departmentName ?? 'No department',
        profile: c.profile,
        kpi: k.achievement,
        kpiState: k.state,
        sales: s.achievement,
        salesState: s.state,
        ebitda: e.achievement,
        ebitdaState: e.state,
        total: c.result.total,
        totalState: c.result.totalState,
        reward: rewardFor(c.result.total, c.result.totalState),
        status: c.status,
        card: c,
      };
    })
    .sort((a, b) => a.department.localeCompare(b.department) || a.name.localeCompare(b.name));
}

/** Short text for the Reward % column when it is not a number. */
export function rewardText(r: RewardResult): string | null {
  if (r.outcome === 'CEO_REVIEW') return 'CEO decision pending';
  if (r.outcome === 'NOT_DETERMINED') return null;
  return null;
}

export function tierText(r: RewardResult): string {
  if (r.outcome === 'REWARD') return r.tier!;
  if (r.outcome === 'NO_REWARD') return 'No tier';
  if (r.outcome === 'CEO_REVIEW') return 'CEO Review';
  return 'Not determined';
}

export function registerCounts(rows: RegisterRow[]) {
  return {
    employees: rows.length,
    reward: rows.filter((r) => r.reward.outcome === 'REWARD').length,
    noReward: rows.filter((r) => r.reward.outcome === 'NO_REWARD').length,
    ceoReview: rows.filter((r) => r.reward.outcome === 'CEO_REVIEW').length,
    notDetermined: rows.filter((r) => r.reward.outcome === 'NOT_DETERMINED').length,
  };
}
