import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ db: {} }));
vi.mock('@/lib/performanceProfiles', () => ({ profilesForQuarter: async () => new Map() }));

import {
  countPolicyApplies,
  evaluateReadiness,
  quarterMonths,
  summarizeReadiness,
  tallyMonth,
  type MonthLoad,
} from '@/lib/assignmentReadiness';

const m = (month: string, kpiCount: number, weightTotal: number, onVacation = false): MonthLoad => ({ month, kpiCount, weightTotal, onVacation });
const q27 = (a: [number, number], b: [number, number], c: [number, number]) => [m('2027-01', ...a), m('2027-02', ...b), m('2027-03', ...c)];

describe('quarterMonths / countPolicyApplies', () => {
  it('lists the three months of a quarter', () => {
    expect(quarterMonths('2027-Q1')).toEqual(['2027-01', '2027-02', '2027-03']);
    expect(quarterMonths('2026-Q4')).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(() => quarterMonths('2026-13')).toThrow();
  });
  it('the five-KPI rule applies from 2027 only', () => {
    expect(countPolicyApplies('2026-Q4')).toBe(false);
    expect(countPolicyApplies('2027-Q1')).toBe(true);
  });
});

describe('evaluateReadiness', () => {
  const none = { pendingEditCount: 0, pendingKpiApprovalCount: 0 };

  it('five KPIs at 100% every month is ready', () => {
    const r = evaluateReadiness({ quarter: '2027-Q1', months: q27([5, 100], [5, 100], [5, 100]), ...none });
    expect(r.issues).toEqual([]);
    expect(r.kpiCountInformational).toBe(false);
  });

  it('nothing due in any month is NO_KPIS only, not also a count or weight problem', () => {
    const r = evaluateReadiness({ quarter: '2027-Q1', months: q27([0, 0], [0, 0], [0, 0]), ...none });
    expect(r.issues).toEqual(['NO_KPIS']);
    expect(r.kpiCountOffMonths).toEqual([]);
  });

  it('from 2027 a month with a count other than five is flagged, a gap month included', () => {
    const r = evaluateReadiness({ quarter: '2027-Q1', months: q27([5, 100], [4, 100], [0, 0]), ...none });
    expect(r.issues).toEqual(['KPI_COUNT']);
    expect(r.kpiCountOffMonths).toEqual([
      { month: '2027-02', count: 4 },
      { month: '2027-03', count: 0 },
    ]);
  });

  it('before 2027 the same count is informational, not an issue', () => {
    const months = [m('2026-10', 3, 100), m('2026-11', 3, 100), m('2026-12', 3, 100)];
    const r = evaluateReadiness({ quarter: '2026-Q4', months, ...none });
    expect(r.issues).toEqual([]);
    expect(r.kpiCountInformational).toBe(true);
    expect(r.countPolicyApplies).toBe(false);
  });

  it('weights are judged per month, not summed over the quarter', () => {
    const r = evaluateReadiness({ quarter: '2027-Q1', months: q27([5, 100], [5, 90], [5, 100]), ...none });
    expect(r.issues).toEqual(['WEIGHT_TOTAL']);
    expect(r.weightOffMonths).toEqual([{ month: '2027-02', total: 90 }]);
  });

  it('weights within rounding of 100 are fine (33.33 + 33.33 + 33.34)', () => {
    const r = evaluateReadiness({ quarter: '2026-Q1', months: [m('2026-01', 3, 33.33 + 33.33 + 33.34), m('2026-02', 3, 100), m('2026-03', 3, 100)], ...none });
    expect(r.issues).toEqual([]);
  });

  it('a month with nothing due has no weights to judge', () => {
    const r = evaluateReadiness({ quarter: '2026-Q1', months: [m('2026-01', 2, 100), m('2026-02', 0, 0), m('2026-03', 2, 100)], ...none });
    expect(r.issues).toEqual([]);
    expect(r.kpiCountInformational).toBe(true);
  });

  it('vacation months are not judged; away all quarter is not "no KPIs"', () => {
    const away = evaluateReadiness({ quarter: '2027-Q1', months: q27([0, 0], [0, 0], [0, 0]).map((x) => ({ ...x, onVacation: true })), ...none });
    expect(away.issues).toEqual([]);
    expect(away.onVacationAllQuarter).toBe(true);

    const partly = evaluateReadiness({
      quarter: '2027-Q1',
      months: [m('2027-01', 0, 0, true), m('2027-02', 5, 100), m('2027-03', 5, 100)],
      ...none,
    });
    expect(partly.issues).toEqual([]);
    expect(partly.onVacationAllQuarter).toBe(false);
  });

  it('an open edit or a KPI awaiting approval is pending review', () => {
    const months = q27([5, 100], [5, 100], [5, 100]);
    expect(evaluateReadiness({ quarter: '2027-Q1', months, pendingEditCount: 1, pendingKpiApprovalCount: 0 }).issues).toEqual(['PENDING_REVIEW']);
    expect(evaluateReadiness({ quarter: '2027-Q1', months, pendingEditCount: 0, pendingKpiApprovalCount: 2 }).issues).toEqual(['PENDING_REVIEW']);
  });

  it('several issues at once are all reported', () => {
    const r = evaluateReadiness({ quarter: '2027-Q1', months: q27([4, 80], [4, 80], [4, 80]), pendingEditCount: 1, pendingKpiApprovalCount: 0 });
    expect(r.issues).toEqual(['KPI_COUNT', 'WEIGHT_TOTAL', 'PENDING_REVIEW']);
  });
});

describe('tallyMonth', () => {
  it('counts distinct KPIs and sums weight per employee', () => {
    const t = tallyMonth([
      { employeeProfileId: 'e1', kpiId: 'a', weight: 33.33 },
      { employeeProfileId: 'e1', kpiId: 'b', weight: 33.33 },
      { employeeProfileId: 'e1', kpiId: 'c', weight: 33.34 },
      { employeeProfileId: 'e2', kpiId: 'a', weight: 50 },
    ]);
    expect(t.get('e1')!.kpiIds.size).toBe(3);
    expect(t.get('e1')!.weight).toBe(100);
    expect(t.get('e2')!.weight).toBe(50);
    expect(t.has('e3')).toBe(false);
  });
});

describe('summarizeReadiness', () => {
  it('counts each check, readiness and profile coverage', () => {
    const c = summarizeReadiness([
      { issues: [], kpiCountInformational: false, onVacationAllQuarter: false, profile: { code: 'KPI_ONLY', label: 'KPI Only', effectiveQuarter: '2027-Q1' } },
      { issues: ['NO_KPIS'], kpiCountInformational: false, onVacationAllQuarter: false, profile: null },
      { issues: ['KPI_COUNT', 'WEIGHT_TOTAL'], kpiCountInformational: false, onVacationAllQuarter: false, profile: null },
      { issues: ['PENDING_REVIEW'], kpiCountInformational: false, onVacationAllQuarter: false, profile: null },
      { issues: [], kpiCountInformational: true, onVacationAllQuarter: false, profile: null },
      { issues: [], kpiCountInformational: false, onVacationAllQuarter: true, profile: null },
    ]);
    expect(c).toEqual({
      employees: 6,
      ready: 2,
      noKpis: 1,
      kpiCount: 1,
      kpiCountInformational: 1,
      weightTotal: 1,
      pendingReview: 1,
      onVacationAllQuarter: 1,
      profileSet: 1,
      profileNotSet: 5,
    });
  });
});
