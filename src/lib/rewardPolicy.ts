import { clean, type TotalState } from '@/lib/scorecardPolicy';

/**
 * Tiers and rewards - CONFIDENTIAL, server-side only. Imported by the
 * Rewards & Tiers API routes and never by a client component, so the schedule
 * is not shipped in any browser bundle; the Admin / HR screen receives it from
 * /api/rewards. Never used by the employee Scorecard.
 */

export interface TierStep {
  score: number;
  tier: string;
  reward: number;
}

/** Business-provided schedule (master prompt, section 5B). Reward % of the approved reward base. */
export const TIER_SCHEDULE: TierStep[] = [
  { score: 97, tier: 'Tier 1', reward: 70 },
  { score: 98, tier: 'Tier 1', reward: 80 },
  { score: 99, tier: 'Tier 1', reward: 90 },
  { score: 100, tier: 'Tier 1', reward: 100 },
  { score: 101, tier: 'Tier 2', reward: 115 },
  { score: 102, tier: 'Tier 2', reward: 130 },
  { score: 103, tier: 'Tier 2', reward: 145 },
  { score: 104, tier: 'Tier 2', reward: 160 },
  { score: 105, tier: 'Tier 3', reward: 180 },
  { score: 106, tier: 'Tier 3', reward: 200 },
  { score: 107, tier: 'Tier 3', reward: 220 },
  { score: 108, tier: 'Tier 3', reward: 240 },
  { score: 109, tier: 'Tier 4', reward: 270 },
  { score: 110, tier: 'Tier 4', reward: 300 },
  { score: 111, tier: 'Tier 4', reward: 330 },
  { score: 112, tier: 'Tier 4', reward: 360 },
];
export const TIER_MIN = 97;
export const TIER_MAX = 112;

export type RewardOutcome = 'REWARD' | 'NO_REWARD' | 'CEO_REVIEW' | 'NOT_DETERMINED';

export interface RewardResult {
  outcome: RewardOutcome;
  tier: string | null;
  /** The whole-number schedule step used (floor of the total), when in 97-112. */
  step: number | null;
  /** Reward % of the reward base; 0 for a complete total below 97; null when CEO review or not determined. */
  rewardPct: number | null;
  label: string;
}

/**
 * Tier and reward from a FINAL weighted total. Boundaries are tested on the
 * actual (unrounded) total first; the floor is applied only inside 97-112 and
 * only to pick the schedule step - the total itself is never changed.
 *   < 97        -> no reward (0%)
 *   97 .. 112   -> floor to the step: 97.99 -> 97 -> Tier 1 / 70%
 *   > 112       -> CEO Review, no automatic reward (112.01 included)
 * A provisional or missing total is "not determined", never 0%.
 */
export function rewardFor(total: number | null, totalState: TotalState): RewardResult {
  if (total === null || totalState !== 'FINAL') {
    return { outcome: 'NOT_DETERMINED', tier: null, step: null, rewardPct: null, label: 'Not determined' };
  }
  const t = clean(total);
  if (t < TIER_MIN) return { outcome: 'NO_REWARD', tier: null, step: null, rewardPct: 0, label: 'No tier' };
  if (t > TIER_MAX) return { outcome: 'CEO_REVIEW', tier: null, step: null, rewardPct: null, label: 'CEO Review' };
  const step = Math.floor(t);
  const row = TIER_SCHEDULE.find((s) => s.score === step)!;
  return { outcome: 'REWARD', tier: row.tier, step, rewardPct: row.reward, label: row.tier };
}
