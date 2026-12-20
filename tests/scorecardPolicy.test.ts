import { describe, it, expect } from 'vitest';
import {
  BASELINE_SETTINGS,
  computeScorecard,
  settingsAt,
  validateSettings,
  mean,
  statusText,
  previousQuarter,
  type ComponentInput,
  type ComponentMonth,
} from '@/lib/scorecardPolicy';
import { TIER_SCHEDULE, rewardFor } from '@/lib/rewardPolicy';

const months = ['2027-01', '2027-02', '2027-03'];
const kpi = (vals: (number | null)[]): ComponentInput => ({
  key: 'KPI',
  required: 3,
  months: vals.map((v, i): ComponentMonth => ({ month: months[i], value: v, state: v === null ? 'PENDING' : 'APPROVED' })),
});
const fin = (key: 'SALES' | 'EBITDA', vals: (number | null)[]): ComponentInput => ({
  key,
  required: 3,
  months: vals.map((v, i): ComponentMonth => ({ month: months[i], value: v, state: v === null ? 'UNPUBLISHED' : 'PUBLISHED' })),
});

describe('quarter means', () => {
  it('uses the equal-weight mean of monthly percentages (shared example)', () => {
    const r = computeScorecard('FINANCIAL_KPI', BASELINE_SETTINGS.FINANCIAL_KPI, [
      kpi([93.2, 94.2, 95.2]),
      fin('SALES', [100, 115, 115]),
      fin('EBITDA', [90, 100, 110]),
    ]);
    const [k, s, e] = r.components;
    expect(k.achievement).toBeCloseTo(94.2, 9);
    expect(s.achievement).toBe(110);
    expect(e.achievement).toBe(100);
    expect(r.total).toBe(105.71);
    expect(r.totalState).toBe('FINAL');
    expect(rewardFor(r.total, r.totalState)).toMatchObject({ tier: 'Tier 3', rewardPct: 180, step: 105 });
  });

  it('is not a ratio of sums: unequal months still weigh one third each', () => {
    expect(mean([50, 150, 100])).toBe(100);
  });

  it('counts a real published 0% and leaves out missing months (provisional, never zero)', () => {
    const r = computeScorecard('FINANCIAL_KPI', BASELINE_SETTINGS.FINANCIAL_KPI, [
      kpi([90, 90, 90]),
      fin('SALES', [0, 120, null]),
      fin('EBITDA', [100, 100, 100]),
    ]);
    expect(r.components[1].achievement).toBe(60);
    expect(r.components[1].state).toBe('PROVISIONAL');
    expect(r.components[1].coverage).toEqual({ counted: 2, required: 3 });
    expect(r.totalState).toBe('PROVISIONAL');
    expect(rewardFor(r.total, r.totalState).outcome).toBe('NOT_DETERMINED');
    expect(statusText(r)).toContain('Sales 2/3');
  });

  it('marks a component with no approved/published month unavailable and gives no total', () => {
    const r = computeScorecard('FINANCIAL_KPI', BASELINE_SETTINGS.FINANCIAL_KPI, [
      kpi([90, 90, 90]),
      fin('SALES', [null, null, null]),
      fin('EBITDA', [100, 100, 100]),
    ]);
    expect(r.components[1].state).toBe('UNAVAILABLE');
    expect(r.components[1].outcome).toBe('UNAVAILABLE');
    expect(r.total).toBeNull();
    expect(r.totalState).toBe('UNAVAILABLE');
  });

  it('does not cap Sales or EBITDA at 100%', () => {
    const r = computeScorecard('FINANCIAL_KPI', BASELINE_SETTINGS.FINANCIAL_KPI, [
      kpi([100, 100, 100]),
      fin('SALES', [130, 130, 130]),
      fin('EBITDA', [125, 125, 125]),
    ]);
    expect(r.components[1].achievement).toBe(130);
    expect(r.total).toBe(5 + 78 + 43.75);
  });
});

describe('profiles', () => {
  it('KPI Only: Sales/EBITDA are N/A (not zero) and total = KPI', () => {
    const r = computeScorecard('KPI_ONLY', BASELINE_SETTINGS.KPI_ONLY, [
      kpi([95.3, 95.3, 95.3]),
      fin('SALES', [120, 120, 120]),
      fin('EBITDA', [120, 120, 120]),
    ]);
    expect(r.components[1].state).toBe('NA');
    expect(r.components[1].achievement).toBeNull();
    expect(r.components[2].outcome).toBe('NA');
    expect(r.total).toBeCloseTo(95.3, 9);
    expect(rewardFor(r.total, r.totalState)).toMatchObject({ outcome: 'NO_REWARD', rewardPct: 0 });
  });

  it('profile not set: components shown, no total and never a reward', () => {
    const r = computeScorecard(null, null, [kpi([95, 95, 95]), fin('SALES', [100, 100, 100]), fin('EBITDA', [100, 100, 100])]);
    expect(r.totalState).toBe('PROFILE_NOT_SET');
    expect(r.total).toBeNull();
    expect(r.components[0].achievement).toBe(95);
    expect(r.components[1].achievement).toBe(100);
    expect(rewardFor(r.total, r.totalState).outcome).toBe('NOT_DETERMINED');
  });

  it('two people in one department can have different profiles (no department rule)', () => {
    const inputs = [kpi([95, 95, 95]), fin('SALES', [110, 110, 110]), fin('EBITDA', [100, 100, 100])];
    const a = computeScorecard('FINANCIAL_KPI', BASELINE_SETTINGS.FINANCIAL_KPI, inputs);
    const b = computeScorecard('KPI_ONLY', BASELINE_SETTINGS.KPI_ONLY, inputs);
    expect(a.total).toBe(4.75 + 66 + 35);
    expect(b.total).toBe(95);
  });
});

describe('component thresholds', () => {
  it('equality passes; below fails on its own without zeroing the contribution', () => {
    const r = computeScorecard('FINANCIAL_KPI', BASELINE_SETTINGS.FINANCIAL_KPI, [
      kpi([80, 80, 80]),
      fin('SALES', [97, 97, 97]),
      fin('EBITDA', [100, 100, 100]),
    ]);
    expect(r.components[0].outcome).toBe('FAILED');
    expect(r.components[0].contribution).toBe(4);
    expect(r.components[1].outcome).toBe('PASSED');
    expect(r.failedComponents).toEqual(['KPI']);
  });

  it('KPI 80 / Sales 110 / EBITDA 100 -> 105 -> Tier 3 / 180% despite the KPI failure', () => {
    const r = computeScorecard('FINANCIAL_KPI', BASELINE_SETTINGS.FINANCIAL_KPI, [
      kpi([80, 80, 80]),
      fin('SALES', [110, 110, 110]),
      fin('EBITDA', [100, 100, 100]),
    ]);
    expect(r.total).toBe(105);
    expect(rewardFor(r.total, r.totalState)).toMatchObject({ tier: 'Tier 3', rewardPct: 180 });
    expect(statusText(r)).toBe('Failed: KPI');
  });

  it('106% example: KPI 100 / Sales 110 / EBITDA 100 -> Tier 3 / 200%', () => {
    const r = computeScorecard('FINANCIAL_KPI', BASELINE_SETTINGS.FINANCIAL_KPI, [
      kpi([100, 100, 100]),
      fin('SALES', [110, 110, 110]),
      fin('EBITDA', [100, 100, 100]),
    ]);
    expect(r.total).toBe(106);
    expect(rewardFor(r.total, r.totalState)).toMatchObject({ tier: 'Tier 3', rewardPct: 200 });
  });
});

describe('tier and reward schedule', () => {
  it('maps all 16 whole-number steps exactly', () => {
    expect(TIER_SCHEDULE).toHaveLength(16);
    const expected: [number, string, number][] = [
      [97, 'Tier 1', 70], [98, 'Tier 1', 80], [99, 'Tier 1', 90], [100, 'Tier 1', 100],
      [101, 'Tier 2', 115], [102, 'Tier 2', 130], [103, 'Tier 2', 145], [104, 'Tier 2', 160],
      [105, 'Tier 3', 180], [106, 'Tier 3', 200], [107, 'Tier 3', 220], [108, 'Tier 3', 240],
      [109, 'Tier 4', 270], [110, 'Tier 4', 300], [111, 'Tier 4', 330], [112, 'Tier 4', 360],
    ];
    for (const [score, tier, reward] of expected) {
      expect(rewardFor(score, 'FINAL')).toMatchObject({ outcome: 'REWARD', tier, rewardPct: reward, step: score });
    }
  });

  it('checks the unrounded boundaries before flooring', () => {
    expect(rewardFor(96.99, 'FINAL')).toMatchObject({ outcome: 'NO_REWARD', rewardPct: 0, tier: null });
    expect(rewardFor(97.99, 'FINAL')).toMatchObject({ step: 97, tier: 'Tier 1', rewardPct: 70 });
    expect(rewardFor(100.7, 'FINAL')).toMatchObject({ step: 100, rewardPct: 100 });
    expect(rewardFor(104.99, 'FINAL')).toMatchObject({ step: 104, tier: 'Tier 2', rewardPct: 160 });
    expect(rewardFor(112, 'FINAL')).toMatchObject({ step: 112, tier: 'Tier 4', rewardPct: 360 });
    expect(rewardFor(112.01, 'FINAL')).toMatchObject({ outcome: 'CEO_REVIEW', rewardPct: null, tier: null });
    expect(rewardFor(150, 'FINAL').outcome).toBe('CEO_REVIEW');
  });

  it('never gives a reward (or 0%) for a provisional or missing total', () => {
    expect(rewardFor(105, 'PROVISIONAL')).toMatchObject({ outcome: 'NOT_DETERMINED', rewardPct: null });
    expect(rewardFor(null, 'UNAVAILABLE')).toMatchObject({ outcome: 'NOT_DETERMINED', rewardPct: null });
  });

  it('ignores floating-point noise at the 112 boundary', () => {
    // 4.71 + 66 + 35 style sums can land a hair above the real value
    expect(rewardFor(112.0000000000001, 'FINAL').outcome).toBe('REWARD');
  });
});

describe('settings', () => {
  it('baseline is 5/60/35 with 85/97/90; KPI Only 100/85', () => {
    expect(BASELINE_SETTINGS.FINANCIAL_KPI).toMatchObject({
      kpi: { weight: 5, threshold: 85 }, sales: { weight: 60, threshold: 97 }, ebitda: { weight: 35, threshold: 90 },
    });
    expect(BASELINE_SETTINGS.KPI_ONLY).toMatchObject({ kpi: { weight: 100, threshold: 85 }, sales: null, ebitda: null });
  });

  it('accepts a changed distribution that totals 100', () => {
    const v = validateSettings({ profile: 'FINANCIAL_KPI', effectiveQuarter: '2027-Q2', kpiWeight: 10, kpiThreshold: 85, salesWeight: 55, salesThreshold: 97, ebitdaWeight: 35, ebitdaThreshold: 90 });
    expect(v.errors).toEqual([]);
    expect(v.value).toMatchObject({ kpiWeight: 10, salesWeight: 55 });
  });

  it('rejects totals other than 100, out-of-range and empty values', () => {
    expect(validateSettings({ profile: 'FINANCIAL_KPI', effectiveQuarter: '2027-Q2', kpiWeight: 10, kpiThreshold: 85, salesWeight: 60, salesThreshold: 97, ebitdaWeight: 35, ebitdaThreshold: 90 }).errors.join()).toMatch(/total exactly 100/);
    expect(validateSettings({ profile: 'FINANCIAL_KPI', effectiveQuarter: '2027-Q2', kpiWeight: 5, kpiThreshold: 185, salesWeight: 60, salesThreshold: 97, ebitdaWeight: 35, ebitdaThreshold: 90 }).errors.join()).toMatch(/between 0% and 100%/);
    expect(validateSettings({ profile: 'FINANCIAL_KPI', effectiveQuarter: '2027-Q2', kpiWeight: '', kpiThreshold: 85, salesWeight: 60, salesThreshold: 97, ebitdaWeight: 35, ebitdaThreshold: 90 }).errors.join()).toMatch(/KPI weight is required/);
    expect(validateSettings({ profile: 'KPI_ONLY', effectiveQuarter: '2027-Q2', kpiWeight: 90, kpiThreshold: 85 }).errors.join()).toMatch(/total exactly 100/);
    expect(validateSettings({ profile: 'KPI_ONLY', effectiveQuarter: '27-Q2', kpiWeight: 100, kpiThreshold: 85 }).errors.join()).toMatch(/Effective quarter/);
  });

  it('a saved change applies from its quarter on and never to earlier quarters', () => {
    const rows = [{ profile: 'FINANCIAL_KPI', effectiveQuarter: '2027-Q2', kpiWeight: 10, salesWeight: 55, ebitdaWeight: 35, kpiThreshold: 85, salesThreshold: 97, ebitdaThreshold: 90 }];
    expect(settingsAt(rows, 'FINANCIAL_KPI', '2027-Q1').source).toBe('BASELINE');
    expect(settingsAt(rows, 'FINANCIAL_KPI', '2027-Q2').kpi.weight).toBe(10);
    expect(settingsAt(rows, 'FINANCIAL_KPI', '2028-Q1').kpi.weight).toBe(10);
    expect(settingsAt(rows, 'KPI_ONLY', '2027-Q3').source).toBe('BASELINE');
  });

  it('weights that do not total 100 give no total', () => {
    const bad = { ...BASELINE_SETTINGS.FINANCIAL_KPI, kpi: { weight: 10, threshold: 85 } };
    const r = computeScorecard('FINANCIAL_KPI', bad, [kpi([90, 90, 90]), fin('SALES', [100, 100, 100]), fin('EBITDA', [100, 100, 100])]);
    expect(r.total).toBeNull();
    expect(r.totalState).toBe('UNAVAILABLE');
  });

  it('previousQuarter wraps the year', () => {
    expect(previousQuarter('2027-Q1')).toBe('2026-Q4');
    expect(previousQuarter('2027-Q3')).toBe('2027-Q2');
  });
});
