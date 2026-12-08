export type Variance = 'U' | 'D';

export type PerfStatus =
  | 'TARGET_ACHIEVED'
  | 'BETWEEN_TARGET_AND_THRESHOLD'
  | 'BELOW_THRESHOLD';

export function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function round3(n: number): number {
  return Math.round((n + Number.EPSILON) * 1000) / 1000;
}

/**
 * Percentage KPIs are stored as percentage points (0-100).
 * Manual input is taken literally: 79 -> 79%, 1 -> 1% (never 100%).
 */
export function normalizeManualInput(value: number): number {
  return round2(value);
}

/**
 * Excel import normalization:
 * - Cell explicitly percentage-formatted with raw value 0.90 -> 90
 * - Cell containing plain 90 -> 90
 */
export function normalizeExcelValue(raw: number, isPercentFormatted: boolean): number {
  if (isPercentFormatted) return round2(raw * 100);
  return round2(raw);
}

export type MatrixType = 'UNIT' | 'TIME' | 'PERCENTAGE';

export interface ScoreInput {
  variance: Variance;
  actual: number;
  target: number;
  matrixType?: MatrixType;
}

/**
 * Achievement score (%) - the same two formulas for every matrix. The matrix
 * (unit, percentage, time, KWD...) says how the KPI is measured; it never
 * changes how it is scored, and the result is always a percentage of target.
 *
 *   U (higher is better): Achievement = Actual / Target x 100
 *   D (lower is better):  Achievement = Target / Actual x 100, at most 100
 *
 * U has no upper cap: producing more than asked is extra achievement (1,200
 * orders against 1,000 = 120%, 5 dashboards against 3 = 166.67%).
 * D is capped at 100: for a deadline or a limit (days to deliver, rejection
 * rate, complaints) hitting the target is the best there is, and the ratio
 * explodes as Actual approaches 0 (1 day against 5 would read 500%). Missing
 * the target still scales down (8 days against 5 = 62.5%).
 *
 * Zero cases:
 *   D with Actual = 0: 100 (nothing recorded against a lower-is-better
 *     measure is a perfect result, and Target / 0 is undefined). This covers
 *     Actual = 0 and Target = 0 together.
 *   D with Target = 0 and Actual above 0: 0.
 *   U with Target = 0: 100 for any non-negative Actual.
 *   U with Actual = 0 and Target above 0: 0.
 * A negative or non-numeric result scores 0.
 */
export function computeScore(input: ScoreInput): number {
  let score: number;

  if (input.variance === 'U') {
    if (input.target === 0) {
      score = input.actual >= 0 ? 100 : 0;
    } else {
      score = (input.actual / input.target) * 100;
    }
  } else {
    if (input.actual === 0) {
      score = 100;
    } else if (input.target === 0) {
      score = 0;
    } else {
      score = Math.min(100, (input.target / input.actual) * 100);
    }
  }

  if (!Number.isFinite(score) || score < 0) score = 0;
  return round2(score);
}

/**
 * U: Actual >= Target -> achieved; Actual >= Threshold -> between; else below.
 * D: Actual <= Target -> achieved; Actual <= Threshold -> between; else below.
 */
export function performanceStatus(
  variance: Variance,
  actual: number,
  target: number,
  threshold: number
): PerfStatus {
  if (variance === 'U') {
    if (actual >= target) return 'TARGET_ACHIEVED';
    if (actual >= threshold) return 'BETWEEN_TARGET_AND_THRESHOLD';
    return 'BELOW_THRESHOLD';
  }
  if (actual <= target) return 'TARGET_ACHIEVED';
  if (actual <= threshold) return 'BETWEEN_TARGET_AND_THRESHOLD';
  return 'BELOW_THRESHOLD';
}

/** Weighted Score = Score x Weight. Weight in percentage points (30 = 30%). */
export function weightedScore(score: number, weight: number): number {
  return round3((score * weight) / 100);
}

export interface WeightedItem {
  score: number;
  weight: number;
}

/**
 * Employee final monthly score = sum of weighted scores.
 * weightsValid is false when active assignment weights do not total 100.
 */
export function employeeFinalScore(items: WeightedItem[]): {
  finalScore: number;
  totalWeight: number;
  weightsValid: boolean;
} {
  const totalWeight = round2(items.reduce((s, i) => s + i.weight, 0));
  const finalScore = round2(items.reduce((s, i) => s + weightedScore(i.score, i.weight), 0));
  return { finalScore, totalWeight, weightsValid: Math.abs(totalWeight - 100) < 0.001 };
}

export function distributionBucket(score: number | null): string {
  if (score === null) return 'NOT_SUBMITTED';
  if (score >= 90) return 'EXCELLENT';
  if (score >= 80) return 'GOOD';
  if (score >= 60) return 'NEEDS_IMPROVEMENT';
  return 'CRITICAL';
}
