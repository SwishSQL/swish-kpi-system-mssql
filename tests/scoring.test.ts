import { describe, it, expect } from 'vitest';
import {
  computeScore,
  performanceStatus,
  weightedScore,
  employeeFinalScore,
  normalizeManualInput,
  normalizeExcelValue,
  distributionBucket,
} from '@/lib/scoring';

describe('percentage normalization', () => {
  it('takes manual input literally (points 0-100)', () => {
    expect(normalizeManualInput(79)).toBe(79);
    expect(normalizeManualInput(98)).toBe(98);
    expect(normalizeManualInput(1)).toBe(1); // 1 means 1%, never 100%
  });
  it('multiplies percent-formatted Excel cells by 100', () => {
    expect(normalizeExcelValue(0.9, true)).toBe(90);
    expect(normalizeExcelValue(0.955, true)).toBe(95.5);
  });
  it('keeps plain Excel numbers as-is', () => {
    expect(normalizeExcelValue(90, false)).toBe(90);
    expect(normalizeExcelValue(1, false)).toBe(1);
  });
});

describe('U scoring (higher is better), Unit/Time matrix', () => {
  it('Actual/Target*100', () => {
    expect(computeScore({ variance: 'U', actual: 79, target: 90 })).toBe(87.78);
  });
  it('is not capped: better than target scores above 100', () => {
    expect(computeScore({ variance: 'U', actual: 120, target: 100 })).toBe(120);
  });
  it('never goes below 0', () => {
    expect(computeScore({ variance: 'U', actual: -5, target: 100 })).toBe(0);
  });
  it('is unaffected by matrixType when it is Unit or Time', () => {
    expect(computeScore({ variance: 'U', actual: 79, target: 90, matrixType: 'UNIT' })).toBe(87.78);
    expect(computeScore({ variance: 'U', actual: 79, target: 90, matrixType: 'TIME' })).toBe(87.78);
  });
});

describe('D scoring (lower is better), Unit/Time matrix', () => {
  it('Target/Actual*100', () => {
    expect(computeScore({ variance: 'D', actual: 6, target: 4 })).toBe(66.67);
  });
  it('zero actual always reads as a perfect result', () => {
    expect(computeScore({ variance: 'D', actual: 0, target: 4 })).toBe(100);
    expect(computeScore({ variance: 'D', actual: 0, target: 4, matrixType: 'TIME' })).toBe(100);
  });
  it('is capped at 100: better than target is still just 100', () => {
    expect(computeScore({ variance: 'D', actual: 1, target: 4 })).toBe(100);
    expect(computeScore({ variance: 'D', actual: 3, target: 5 })).toBe(100);
    expect(computeScore({ variance: 'D', actual: 0.4, target: 98 })).toBe(100);
  });
  it('worse than target scales down: 8 days against 5 = 62.5%', () => {
    expect(computeScore({ variance: 'D', actual: 8, target: 5 })).toBe(62.5);
  });
  it('U stays uncapped: 5 dashboards against 3 = 166.67%', () => {
    expect(computeScore({ variance: 'U', actual: 5, target: 3 })).toBe(166.67);
  });
});

// The matrix says how a KPI is measured, never how it is scored: the paper's
// section 6.4 table, row by row, plus the zero rules.
describe('section 6.4 examples (matrix does not change the formula)', () => {
  const cases: [string, 'U' | 'D', 'UNIT' | 'TIME' | 'PERCENTAGE', number, number, number][] = [
    ['Number of Orders', 'U', 'UNIT', 1000, 1200, 120],
    ['Customer Complaint Rate', 'D', 'PERCENTAGE', 3, 2, 100],
    ['Number of Complaints', 'D', 'UNIT', 100, 80, 100],
    ['Sales Revenue', 'U', 'UNIT', 10000, 9000, 90],
    ['Delivery Time', 'D', 'TIME', 30, 25, 100],
    ['Delivery Time (late)', 'D', 'TIME', 30, 40, 75],
    ['Production Output', 'U', 'UNIT', 500, 450, 90],
  ];
  for (const [name, variance, matrixType, target, actual, expected] of cases) {
    it(name + ' -> ' + expected + '%', () => {
      expect(computeScore({ variance, actual, target, matrixType })).toBe(expected);
    });
  }
  it('a Percentage KPI is scored against its target like any other', () => {
    expect(computeScore({ variance: 'U', actual: 92, target: 95, matrixType: 'PERCENTAGE' })).toBe(96.84);
  });
});

describe('zero values', () => {
  it('D: Actual 0 scores 100, with a target or without one', () => {
    expect(computeScore({ variance: 'D', actual: 0, target: 4 })).toBe(100);
    expect(computeScore({ variance: 'D', actual: 0, target: 0 })).toBe(100);
  });
  it('D: Target 0 with something recorded scores 0', () => {
    expect(computeScore({ variance: 'D', actual: 3, target: 0 })).toBe(0);
  });
  it('U: Actual 0 against a target scores 0; Target 0 scores 100', () => {
    expect(computeScore({ variance: 'U', actual: 0, target: 50 })).toBe(0);
    expect(computeScore({ variance: 'U', actual: 5, target: 0 })).toBe(100);
  });
});

describe('performance status', () => {
  it('U thresholds', () => {
    expect(performanceStatus('U', 95, 90, 80)).toBe('TARGET_ACHIEVED');
    expect(performanceStatus('U', 90, 90, 80)).toBe('TARGET_ACHIEVED');
    expect(performanceStatus('U', 85, 90, 80)).toBe('BETWEEN_TARGET_AND_THRESHOLD');
    expect(performanceStatus('U', 80, 90, 80)).toBe('BETWEEN_TARGET_AND_THRESHOLD');
    expect(performanceStatus('U', 79, 90, 80)).toBe('BELOW_THRESHOLD');
  });
  it('D thresholds', () => {
    expect(performanceStatus('D', 3, 4, 6)).toBe('TARGET_ACHIEVED');
    expect(performanceStatus('D', 4, 4, 6)).toBe('TARGET_ACHIEVED');
    expect(performanceStatus('D', 5, 4, 6)).toBe('BETWEEN_TARGET_AND_THRESHOLD');
    expect(performanceStatus('D', 6, 4, 6)).toBe('BETWEEN_TARGET_AND_THRESHOLD');
    expect(performanceStatus('D', 7, 4, 6)).toBe('BELOW_THRESHOLD');
  });
});

describe('weighted score and final score', () => {
  it('Score x Weight', () => {
    expect(weightedScore(87.78, 30)).toBe(26.334);
  });
  it('final score sums weighted scores and validates weight totals', () => {
    const r = employeeFinalScore([
      { score: 100, weight: 50 },
      { score: 80, weight: 50 },
    ]);
    expect(r.finalScore).toBe(90);
    expect(r.weightsValid).toBe(true);
  });
  it('flags weights not totalling 100', () => {
    const r = employeeFinalScore([
      { score: 100, weight: 40 },
      { score: 80, weight: 30 },
    ]);
    expect(r.weightsValid).toBe(false);
    expect(r.totalWeight).toBe(70);
  });
});

describe('distribution buckets', () => {
  it('classifies correctly', () => {
    expect(distributionBucket(95)).toBe('EXCELLENT');
    expect(distributionBucket(90)).toBe('EXCELLENT');
    expect(distributionBucket(85)).toBe('GOOD');
    expect(distributionBucket(70)).toBe('NEEDS_IMPROVEMENT');
    expect(distributionBucket(50)).toBe('CRITICAL');
    expect(distributionBucket(null)).toBe('NOT_SUBMITTED');
  });
});
