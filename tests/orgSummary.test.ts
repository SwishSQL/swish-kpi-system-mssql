import { describe, it, expect, vi } from 'vitest';

// orgSummary reuses classifyEmployee from reminders.ts, which imports the db
// client; nothing here touches it.
vi.mock('@/lib/db', () => ({ db: {} }));

import {
  brandLinkSummary,
  chunk,
  departmentQuarterScore,
  profileCounts,
  quarterMonths,
  quarterOfMonth,
  rate,
  tallyDepartmentPeople,
} from '@/lib/orgSummary';
import { brandAt } from '@/lib/companies';

describe('months and quarters', () => {
  it('maps a month to its quarter', () => {
    expect(quarterOfMonth('2026-01')).toBe('2026-Q1');
    expect(quarterOfMonth('2026-03')).toBe('2026-Q1');
    expect(quarterOfMonth('2026-04')).toBe('2026-Q2');
    expect(quarterOfMonth('2026-12')).toBe('2026-Q4');
  });
  it('lists a quarter\'s three months', () => {
    expect(quarterMonths('2026-Q4')).toEqual(['2026-10', '2026-11', '2026-12']);
    expect(quarterMonths('2027-Q1')).toEqual(['2027-01', '2027-02', '2027-03']);
  });
  it('splits id lists under the SQL Server parameter limit', () => {
    const ids = Array.from({ length: 2501 }, (_, i) => `e${i}`);
    const parts = chunk(ids);
    expect(parts.map((p) => p.length)).toEqual([1000, 1000, 501]);
    expect(parts.flat()).toEqual(ids);
    expect(chunk([])).toEqual([]);
  });
  it('rates with one decimal and no division by zero', () => {
    expect(rate(1, 3)).toBe(33.3);
    expect(rate(2, 2)).toBe(100);
    expect(rate(0, 0)).toBeNull();
  });
});

describe('tallyDepartmentPeople - one verdict per person, per department', () => {
  const sub = (kpiAssignmentId: string, submissionStatus: string, stage: string) => ({ kpiAssignmentId, submissionStatus, stage });
  const due = [
    // e1 (dept A): both in and approved
    { id: 'a1', employeeProfileId: 'e1' },
    { id: 'a2', employeeProfileId: 'e1' },
    // e2 (dept A): one of two in
    { id: 'a3', employeeProfileId: 'e2' },
    { id: 'a4', employeeProfileId: 'e2' },
    // e3 (dept A): in, one returned
    { id: 'a5', employeeProfileId: 'e3' },
    // e4 (dept B): in, awaiting review
    { id: 'a6', employeeProfileId: 'e4' },
    // e5 (no department)
    { id: 'a7', employeeProfileId: 'e5' },
  ];
  const subs = [
    sub('a1', 'LOCKED', 'APPROVED'),
    sub('a2', 'LOCKED', 'APPROVED'),
    sub('a3', 'SUBMITTED', 'PENDING_LINE_MANAGER'),
    sub('a5', 'REJECTED', 'PENDING_LINE_MANAGER'),
    sub('a6', 'SUBMITTED', 'PENDING_COMPLIANCE'),
  ];
  const dept = new Map<string, string | null>([['e1', 'A'], ['e2', 'A'], ['e3', 'A'], ['e4', 'B'], ['e5', null]]);
  const t = tallyDepartmentPeople(due, subs, dept);

  it('classifies everyone once and adds up', () => {
    expect(t.get('A')).toEqual({ eligible: 3, submitted: 1, notSubmitted: 1, returned: 1, awaiting: 0, approved: 1, kpisDue: 5 });
    expect(t.get('B')).toEqual({ eligible: 1, submitted: 1, notSubmitted: 0, returned: 0, awaiting: 1, approved: 0, kpisDue: 1 });
    expect(t.get(null)?.notSubmitted).toBe(1);
  });
  it('counts a returned KPI as still owing, like the reminder email', () => {
    const a = t.get('A')!;
    expect(a.submitted).toBe(a.eligible - a.notSubmitted - a.returned);
  });
  it('leaves out people with nothing due (vacation, no KPIs)', () => {
    expect(t.get('C')).toBeUndefined();
  });
});

describe('departmentQuarterScore', () => {
  const cell = (state: string, due = 3) => ({ state, due });
  it('is the mean of the members\' approved averages, provisional while months are open', () => {
    const s = departmentQuarterScore([
      { average: 90, monthly: [cell('APPROVED'), cell('APPROVED'), cell('PENDING')] },
      { average: 80, monthly: [cell('APPROVED'), cell('NONE'), cell('NONE')] },
      { average: null, monthly: [cell('PENDING'), cell('NONE'), cell('NONE')] },
      // nothing due at all: not counted anywhere
      { average: null, monthly: [cell('NONE', 0), cell('NONE', 0), cell('NONE', 0)] },
    ]);
    expect(s.average).toBe(85);
    expect(s.employeesCounted).toBe(2);
    expect(s.employeesWithKpis).toBe(3);
    expect(s.monthsDue).toBe(9);
    expect(s.monthsApproved).toBe(3);
    expect(s.provisional).toBe(true);
  });
  it('is final once every due month is approved', () => {
    const s = departmentQuarterScore([
      { average: 100, monthly: [cell('APPROVED'), cell('APPROVED'), cell('NONE', 0)] },
    ]);
    expect(s).toMatchObject({ average: 100, provisional: false, monthsDue: 2, monthsApproved: 2 });
  });
  it('has no score - not zero - when nothing is approved', () => {
    const s = departmentQuarterScore([{ average: null, monthly: [cell('PENDING')] }]);
    expect(s.average).toBeNull();
    expect(s.provisional).toBe(false);
  });
});

describe('profileCounts', () => {
  it('counts profiles in force; anyone without one is not set', () => {
    const profiles = new Map([
      ['e1', { code: 'FINANCIAL_KPI' }],
      ['e2', { code: 'KPI_ONLY' }],
      ['e3', { code: 'KPI_ONLY' }],
      ['other', { code: 'FINANCIAL_KPI' }],
    ]);
    expect(profileCounts(['e1', 'e2', 'e3', 'e4'], profiles)).toEqual({ financialKpi: 1, kpiOnly: 2, notSet: 1 });
  });
});

describe('brandLinkSummary', () => {
  const links = [
    { companyId: 'SWISH', effectiveQuarter: '2026-Q1' },
    { companyId: 'MISHMASH', effectiveQuarter: '2026-Q4' },
    { companyId: null, effectiveQuarter: '2027-Q2' },
  ];
  it('always agrees with brandAt', () => {
    for (const q of ['2025-Q3', '2026-Q1', '2026-Q3', '2026-Q4', '2027-Q1', '2027-Q2', '2028-Q1']) {
      expect(brandLinkSummary(links, q).companyId).toBe(brandAt(links, q));
    }
  });
  it('gives the quarter the link in force started and the next recorded change', () => {
    expect(brandLinkSummary(links, '2026-Q3')).toMatchObject({
      companyId: 'SWISH',
      effectiveQuarter: '2026-Q1',
      coversEarlier: false,
      next: { companyId: 'MISHMASH', effectiveQuarter: '2026-Q4' },
    });
    expect(brandLinkSummary(links, '2027-Q1').next).toEqual({ companyId: null, effectiveQuarter: '2027-Q2' });
    expect(brandLinkSummary(links, '2027-Q3').next).toBeNull();
  });
  it('marks a first link that also covers the quarters before it', () => {
    const s = brandLinkSummary(links, '2025-Q2');
    expect(s).toMatchObject({ companyId: 'SWISH', effectiveQuarter: '2026-Q1', coversEarlier: true });
    expect(s.next).toEqual({ companyId: 'MISHMASH', effectiveQuarter: '2026-Q4' });
  });
  it('keeps the whole history, oldest first', () => {
    expect(brandLinkSummary([...links].reverse(), '2026-Q4').history.map((h) => h.effectiveQuarter)).toEqual(['2026-Q1', '2026-Q4', '2027-Q2']);
  });
  it('is empty for a department never linked', () => {
    expect(brandLinkSummary([], '2026-Q4')).toEqual({ companyId: null, effectiveQuarter: null, coversEarlier: false, next: null, history: [] });
  });
});
