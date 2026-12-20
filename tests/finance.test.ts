import { describe, it, expect } from 'vitest';
import { ratio, monthsOfQuarter, quarterOfMonth, quarterResult, submitProblems, draftProblems } from '../src/lib/finance';

const m = (month: string, status: string, st: number, sa: number | null, et: number, ea: number | null) => ({
  month, status, salesTarget: st, salesActual: sa, ebitdaTarget: et, ebitdaActual: ea,
});

describe('finance', () => {
  it('ratio guards', () => {
    expect(ratio(90, 100)).toBe(90);
    expect(ratio(150, 100)).toBe(150);
    expect(ratio(10, 0)).toBeNull();
    expect(ratio(10, -5)).toBeNull();
    expect(ratio(null, 100)).toBeNull();
    expect(ratio(-20, 100)).toBe(-20);
  });
  it('quarters', () => {
    expect(monthsOfQuarter('2026-Q4')).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(quarterOfMonth('2027-02')).toBe('2027-Q1');
    expect(monthsOfQuarter('bad')).toEqual([]);
  });
  it('quarter = equal-weight average of the published monthly percentages, not a ratio of sums', () => {
    const rows = [
      m('2026-10', 'PUBLISHED', 100, 50, 10, 5),
      m('2026-11', 'PUBLISHED', 900, 900, 90, 90),
      m('2026-12', 'DRAFT', 1000, 1, 100, 1),
    ];
    const r = quarterResult(rows, '2026-Q4');
    expect(r.salesPct).toBe(75); // (50% + 100%) / 2; the ratio of sums would be 95
    expect(r.ebitdaPct).toBe(75);
    expect(r.publishedMonths).toBe(2);
    expect(r.state).toBe('PROVISIONAL');
  });
  it('counts a published 0%, is not capped, and skips a month with no valid target', () => {
    const rows = [
      m('2026-10', 'PUBLISHED', 100, 0, 10, 15),
      m('2026-11', 'PUBLISHED', 100, 130, 0, 5),
      m('2026-12', 'PUBLISHED', 100, 115, 10, 12),
    ];
    const r = quarterResult(rows, '2026-Q4');
    expect(r.salesPct).toBe(81.67); // (0 + 130 + 115) / 3
    expect(r.ebitdaPct).toBe(135); // (150 + 120) / 2 - November's zero target is left out
    expect(r.state).toBe('FINAL');
  });
  it('final needs 3 published months, none is NONE', () => {
    const three = ['2026-10', '2026-11', '2026-12'].map((x) => m(x, 'PUBLISHED', 10, 10, 1, 1));
    expect(quarterResult(three, '2026-Q4').state).toBe('FINAL');
    expect(quarterResult([m('2026-10', 'SUBMITTED', 10, 10, 1, 1)], '2026-Q4')).toMatchObject({ state: 'NONE', salesPct: null });
    expect(quarterResult(three, '2027-Q1').state).toBe('NONE');
  });
  it('validation', () => {
    expect(submitProblems({ salesTarget: 1, salesActual: 1, ebitdaTarget: 1, ebitdaActual: -5, evidence: 'r' })).toEqual([]);
    expect(submitProblems({ salesTarget: 0, salesActual: null, ebitdaTarget: -1, ebitdaActual: null, evidence: '' }).length).toBe(5);
    expect(draftProblems({ salesTarget: -1, salesActual: null, ebitdaTarget: null, ebitdaActual: -3 }).length).toBe(1);
  });
});
