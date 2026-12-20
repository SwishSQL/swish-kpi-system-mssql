import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ db: {} }));

import {
  classifyOutcome,
  thresholdRule,
  outcomeCheck,
  achieverCategory,
  matchesStatus,
  matchesAchiever,
  summarize,
  monthRange,
  resolvePeriod,
  KpiReportInputError,
  type KpiOutcome,
} from '@/lib/kpiResultsReport';
import { performanceStatus } from '@/lib/scoring';

const approved = (performanceStatus: string) => ({ submissionStatus: 'LOCKED', stage: 'APPROVED', performanceStatus });

/** What the app stores at scoring time, then classified - the whole path for one row. */
const scoreAndClassify = (dir: 'U' | 'D', actual: number, target: number, threshold: number) =>
  classifyOutcome(approved(performanceStatus(dir, actual, target, threshold)));

describe('threshold rule - each KPI against its own threshold and direction', () => {
  it('higher is better: below threshold fails, equal passes, above passes', () => {
    expect(thresholdRule('U', 79, 80)).toBe('FAILED');
    expect(thresholdRule('U', 80, 80)).toBe('PASSED');
    expect(thresholdRule('U', 81, 80)).toBe('PASSED');
  });
  it('lower is better: above threshold fails, equal passes, below passes', () => {
    expect(thresholdRule('D', 6, 5)).toBe('FAILED');
    expect(thresholdRule('D', 5, 5)).toBe('PASSED');
    expect(thresholdRule('D', 4, 5)).toBe('PASSED');
  });
  it('unknown direction or non-numeric values give no verdict', () => {
    expect(thresholdRule('X', 1, 1)).toBeNull();
    expect(thresholdRule('U', NaN, 1)).toBeNull();
  });
  it('the stored performance status follows the same rule (U and D, equality passes)', () => {
    // U: target 100, threshold 80
    expect(scoreAndClassify('U', 79.99, 100, 80)).toBe('FAILED');
    expect(scoreAndClassify('U', 80, 100, 80)).toBe('PASSED');
    expect(scoreAndClassify('U', 100, 100, 80)).toBe('PASSED');
    // D: target 3 days, threshold 5 days
    expect(scoreAndClassify('D', 5.01, 3, 5)).toBe('FAILED');
    expect(scoreAndClassify('D', 5, 3, 5)).toBe('PASSED');
    expect(scoreAndClassify('D', 2, 3, 5)).toBe('PASSED');
  });
});

describe('classifyOutcome - only an approved result can pass or fail', () => {
  it('approved below threshold is Failed', () => {
    expect(classifyOutcome(approved('BELOW_THRESHOLD'))).toBe('FAILED');
  });
  it('approved on target or between target and threshold is Passed', () => {
    expect(classifyOutcome(approved('TARGET_ACHIEVED'))).toBe('PASSED');
    expect(classifyOutcome(approved('BETWEEN_TARGET_AND_THRESHOLD'))).toBe('PASSED');
  });
  it('a DRAFT (evidence only, zero actual, BELOW_THRESHOLD) is not submitted - never a failure', () => {
    expect(
      classifyOutcome({ submissionStatus: 'DRAFT', stage: 'PENDING_LINE_MANAGER', performanceStatus: 'BELOW_THRESHOLD' })
    ).toBe('NOT_SUBMITTED');
    expect(classifyOutcome({ submissionStatus: 'DRAFT', stage: 'APPROVED', performanceStatus: 'BELOW_THRESHOLD' })).toBe(
      'NOT_SUBMITTED'
    );
  });
  it('nothing recorded is not submitted', () => {
    expect(classifyOutcome(null)).toBe('NOT_SUBMITTED');
    expect(classifyOutcome(undefined)).toBe('NOT_SUBMITTED');
  });
  it('pending at any review stage is awaiting approval, even when below threshold', () => {
    for (const stage of ['PENDING_LINE_MANAGER', 'PENDING_DEPARTMENT_MANAGER', 'PENDING_COMPLIANCE']) {
      expect(classifyOutcome({ submissionStatus: 'SUBMITTED', stage, performanceStatus: 'BELOW_THRESHOLD' })).toBe(
        'AWAITING_APPROVAL'
      );
      expect(classifyOutcome({ submissionStatus: 'UPDATED', stage, performanceStatus: 'BELOW_THRESHOLD' })).toBe(
        'AWAITING_APPROVAL'
      );
    }
  });
  it('sent back (rejected or reopened) is returned, not failed', () => {
    expect(
      classifyOutcome({ submissionStatus: 'REJECTED', stage: 'PENDING_LINE_MANAGER', performanceStatus: 'BELOW_THRESHOLD' })
    ).toBe('RETURNED');
    expect(
      classifyOutcome({ submissionStatus: 'REOPENED', stage: 'PENDING_DEPARTMENT_MANAGER', performanceStatus: 'BELOW_THRESHOLD' })
    ).toBe('RETURNED');
  });
  it('an approved result in a reopened period stays an approved result', () => {
    expect(classifyOutcome({ submissionStatus: 'REOPENED', stage: 'APPROVED', performanceStatus: 'BELOW_THRESHOLD' })).toBe('FAILED');
    expect(classifyOutcome({ submissionStatus: 'REOPENED', stage: 'APPROVED', performanceStatus: 'TARGET_ACHIEVED' })).toBe('PASSED');
  });
  it('an approved row with an unrecognised status is unverified, not failed', () => {
    expect(classifyOutcome(approved(''))).toBe('UNVERIFIED');
  });
});

describe('status filter and counts', () => {
  const outcomes: KpiOutcome[] = ['PASSED', 'FAILED', 'AWAITING_APPROVAL', 'NOT_SUBMITTED', 'RETURNED', 'UNVERIFIED'];
  it('Failed / Passed / All / Unassessed', () => {
    expect(outcomes.filter((o) => matchesStatus(o, 'FAILED'))).toEqual(['FAILED']);
    expect(outcomes.filter((o) => matchesStatus(o, 'PASSED'))).toEqual(['PASSED']);
    expect(outcomes.filter((o) => matchesStatus(o, 'ALL'))).toEqual(outcomes);
    expect(outcomes.filter((o) => matchesStatus(o, 'UNASSESSED'))).toEqual([
      'AWAITING_APPROVAL',
      'NOT_SUBMITTED',
      'RETURNED',
      'UNVERIFIED',
    ]);
  });
  it('counts failed results, distinct employees with failures, passed and unassessed', () => {
    const row = (profileId: string, outcome: KpiOutcome, achieverCategory: any = null) => ({
      employee: { profileId, employeeId: profileId, fullName: profileId },
      outcome,
      achieverCategory,
    });
    const s = summarize([
      row('a', 'FAILED'),
      row('a', 'FAILED'),
      row('b', 'FAILED'),
      row('b', 'PASSED', 'EXACT100'),
      row('c', 'PASSED', 'ABOVE100'),
      row('c', 'AWAITING_APPROVAL'),
      row('d', 'NOT_SUBMITTED'),
      row('d', 'RETURNED'),
    ]);
    expect(s.results).toMatchObject({
      total: 8,
      failed: 3,
      failedEmployees: 2,
      passed: 2,
      unassessed: 3,
      awaitingApproval: 1,
      notSubmitted: 1,
      returned: 1,
      unverified: 0,
    });
    expect(s.achievers).toEqual({ results: 2, employees: 2, exact100: 1, above100: 1 });
  });
});

describe('100%+ achievers', () => {
  it('exactly 100 and above 100, to two decimals', () => {
    expect(achieverCategory(100)).toBe('EXACT100');
    expect(achieverCategory(99.999)).toBe('EXACT100');
    expect(achieverCategory(100.01)).toBe('ABOVE100');
    expect(achieverCategory(140)).toBe('ABOVE100');
    expect(achieverCategory(99.99)).toBeNull();
    expect(achieverCategory(null)).toBeNull();
  });
  it('filters', () => {
    expect(matchesAchiever('EXACT100', 'ALL100')).toBe(true);
    expect(matchesAchiever('ABOVE100', 'ALL100')).toBe(true);
    expect(matchesAchiever('EXACT100', 'ABOVE100')).toBe(false);
    expect(matchesAchiever('ABOVE100', 'EXACT100')).toBe(false);
    expect(matchesAchiever(null, 'ALL100')).toBe(false);
  });
});

describe('outcomeCheck - flags a disagreement, never changes the outcome', () => {
  it('no note when the stored outcome matches the values shown', () => {
    expect(
      outcomeCheck({ outcome: 'FAILED', direction: 'U', actual: 70, target: 100, threshold: 80, valuesSource: 'SNAPSHOT' })
    ).toBeNull();
    expect(
      outcomeCheck({ outcome: 'PASSED', direction: 'D', actual: 5, target: 3, threshold: 5, valuesSource: 'SNAPSHOT' })
    ).toBeNull();
  });
  it('notes when the current assignment values would give another answer', () => {
    const note = outcomeCheck({
      outcome: 'PASSED',
      direction: 'U',
      actual: 70,
      target: 100,
      threshold: 80,
      valuesSource: 'CURRENT_ASSIGNMENT',
    });
    expect(note).toMatch(/recorded at approval/);
  });
  it('notes a threshold set beyond the target', () => {
    expect(
      outcomeCheck({ outcome: 'PASSED', direction: 'U', actual: 100, target: 100, threshold: 120, valuesSource: 'SNAPSHOT' })
    ).toMatch(/beyond the target/);
  });
  it('ignores rows that are not assessed', () => {
    expect(
      outcomeCheck({ outcome: 'AWAITING_APPROVAL', direction: 'U', actual: 0, target: 100, threshold: 80, valuesSource: 'SNAPSHOT' })
    ).toBeNull();
  });
});

describe('periods', () => {
  it('month range is inclusive and capped at 12 months', () => {
    expect(monthRange('2026-10', '2026-12')).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(monthRange('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02']);
    expect(monthRange('2026-01', '2026-12')).toHaveLength(12);
    expect(() => monthRange('2026-01', '2027-01')).toThrow(KpiReportInputError);
    expect(() => monthRange('2026-12', '2026-10')).toThrow(KpiReportInputError);
    expect(() => monthRange('2026-13', '2026-12')).toThrow(KpiReportInputError);
    expect(() => monthRange('26-1', '2026-12')).toThrow(KpiReportInputError);
  });
  it('month / quarter / year shortcuts', () => {
    expect(resolvePeriod({ month: '2026-11' })).toEqual({ from: '2026-11', to: '2026-11' });
    expect(resolvePeriod({ quarter: '2026-Q4' })).toEqual({ from: '2026-10', to: '2026-12' });
    expect(resolvePeriod({ quarter: '2027q1' })).toEqual({ from: '2027-01', to: '2027-03' });
    expect(resolvePeriod({ year: '2026' })).toEqual({ from: '2026-01', to: '2026-12' });
    expect(resolvePeriod({ from: '2026-10', to: '2026-12', month: '2026-01' })).toEqual({ from: '2026-10', to: '2026-12' });
    expect(resolvePeriod({ from: '2026-10' })).toEqual({ from: '2026-10', to: '2026-10' });
    expect(resolvePeriod({})).toBeNull();
  });
});
