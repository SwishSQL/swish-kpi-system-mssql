import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ db: {} }));

import { computeCompleteness, monthState, completenessStatus, type CompletenessInput, type CSubmission } from '@/lib/completeness';

// Fictional people and KPIs only.

const sub = (submissionStatus: string, stage: string, calculatedScore = 100): CSubmission => ({ submissionStatus, stage, calculatedScore });

function input(over: Partial<CompletenessInput> = {}): CompletenessInput {
  return {
    months: ['2026-11'],
    employees: [
      { id: 'p1', employeeId: 'E1', name: 'Approved Person', departmentId: 'd1', departmentName: 'Dept One' },
      { id: 'p2', employeeId: 'E2', name: 'Awaiting Person', departmentId: 'd1', departmentName: 'Dept One' },
      { id: 'p3', employeeId: 'E3', name: 'Returned Person', departmentId: 'd2', departmentName: 'Dept Two' },
      { id: 'p4', employeeId: 'E4', name: 'Partial Person', departmentId: 'd2', departmentName: 'Dept Two' },
      { id: 'p5', employeeId: 'E5', name: 'Nothing Due', departmentId: 'd2', departmentName: 'Dept Two' },
      { id: 'p6', employeeId: 'E6', name: 'No Department', departmentId: null, departmentName: null },
    ],
    due: [
      { employeeProfileId: 'p1', assignmentId: 'a1', month: '2026-11', kpiCode: 'K1', pillar: null, weight: 60 },
      { employeeProfileId: 'p1', assignmentId: 'a2', month: '2026-11', kpiCode: 'K2', pillar: 'CUSTOMER_EXPERIENCE', weight: 40 },
      { employeeProfileId: 'p2', assignmentId: 'a3', month: '2026-11', kpiCode: 'K1', pillar: null, weight: 100 },
      { employeeProfileId: 'p3', assignmentId: 'a4', month: '2026-11', kpiCode: 'K1', pillar: null, weight: 100 },
      { employeeProfileId: 'p4', assignmentId: 'a5', month: '2026-11', kpiCode: 'K1', pillar: null, weight: 50 },
      { employeeProfileId: 'p4', assignmentId: 'a6', month: '2026-11', kpiCode: 'K3', pillar: null, weight: 50 },
      { employeeProfileId: 'p6', assignmentId: 'a7', month: '2026-11', kpiCode: 'K1', pillar: null, weight: 100 },
    ],
    submissions: new Map([
      ['2026-11|a1', sub('LOCKED', 'APPROVED', 90)],
      ['2026-11|a2', sub('LOCKED', 'APPROVED', 80)],
      ['2026-11|a3', sub('SUBMITTED', 'PENDING_COMPLIANCE', 70)],
      ['2026-11|a4', sub('REJECTED', 'PENDING_LINE_MANAGER', 50)],
      ['2026-11|a5', sub('SUBMITTED', 'PENDING_LINE_MANAGER', 60)],
    ]),
    approvalStage: new Map([
      ['p1|2026-11', 'APPROVED'],
      ['p2|2026-11', 'PENDING_COMPLIANCE'],
      ['p3|2026-11', 'PENDING_LINE_MANAGER'],
    ]),
    pillar: null,
    departmentsInScope: [
      { id: 'd1', name: 'Dept One' },
      { id: 'd2', name: 'Dept Two' },
      { id: 'd3', name: 'Empty Dept' },
    ],
    ...over,
  };
}

describe('monthState', () => {
  it('approves only a complete month whose approval is APPROVED', () => {
    expect(monthState([sub('LOCKED', 'APPROVED')], 'APPROVED')).toBe('APPROVED');
    expect(monthState([sub('LOCKED', 'APPROVED'), undefined], 'APPROVED')).toBe('NOT_SUBMITTED');
    expect(monthState([sub('LOCKED', 'APPROVED')], 'PENDING_COMPLIANCE')).toBe('AWAITING');
    expect(monthState([sub('REOPENED', 'PENDING_LINE_MANAGER')], undefined)).toBe('RETURNED');
    // A reopened period leaves approved results REOPENED but APPROVED: not sent back.
    expect(monthState([sub('REOPENED', 'APPROVED')], 'APPROVED')).toBe('APPROVED');
    expect(monthState([undefined], undefined)).toBe('NOT_SUBMITTED');
  });
});

describe('completenessStatus', () => {
  const c = (o: Partial<Record<'eligible' | 'approved' | 'awaiting' | 'returned' | 'missing', number>>) => ({ eligible: 0, approved: 0, awaiting: 0, returned: 0, missing: 0, partial: 0, ...o });
  it('is final only when every eligible month is approved', () => {
    expect(completenessStatus(c({}))).toBe('NO_DATA');
    expect(completenessStatus(c({ eligible: 3, approved: 3 }))).toBe('FINAL');
    expect(completenessStatus(c({ eligible: 3, approved: 1, awaiting: 2 }))).toBe('PROVISIONAL');
    expect(completenessStatus(c({ eligible: 3, approved: 2, missing: 1 }))).toBe('INCOMPLETE');
    expect(completenessStatus(c({ eligible: 3, approved: 2, returned: 1 }))).toBe('INCOMPLETE');
  });
});

describe('computeCompleteness', () => {
  const r = computeCompleteness(input());

  it('separates headcount, eligible and included populations', () => {
    expect(r.headcount).toBe(6);
    expect(r.eligibleEmployees).toBe(5); // E5 has nothing due
    expect(r.includedEmployees).toBe(1);
    expect(r.coverage).toBe(20);
    expect(r.status).toBe('INCOMPLETE');
  });

  it('partitions eligible months into approved, awaiting, returned and missing', () => {
    expect(r.months).toEqual({ eligible: 5, approved: 1, awaiting: 1, returned: 1, missing: 2, partial: 1 });
    expect(r.submissionCompletion).toBe(40);
  });

  it('counts KPI results the way the old dashboard did (submitted / due)', () => {
    expect(r.kpiRows).toEqual({ due: 7, submitted: 5, approved: 2, returned: 1, missing: 2 });
    expect(r.kpiSubmitRate).toBe(71.43);
  });

  it('uses the employee final score for the approved average', () => {
    // 90 x 60% + 80 x 40% = 86
    expect(r.approvedAverage).toBe(86);
    expect(r.averageMethod).toBe('FINAL_SCORE');
    expect(r.employees.find((e) => e.employeeId === 'E1')?.average).toBe(86);
  });

  it('reports department representation and concentration', () => {
    expect(r.departments).toEqual({ inScope: 3, represented: 2, included: 1, largest: { name: 'Dept One', included: 1, share: 100 } });
    const d1 = r.byDepartment.find((d) => d.id === 'd1')!;
    expect(d1).toMatchObject({ headcount: 2, eligibleEmployees: 2, includedEmployees: 1, coverage: 50, average: 86 });
    const none = r.byDepartment.find((d) => d.id === null)!;
    expect(none).toMatchObject({ name: 'No department', eligibleEmployees: 1, includedEmployees: 0, coverage: 0 });
    expect(r.byDepartment.find((d) => d.id === 'd3')).toMatchObject({ headcount: 0, coverage: null });
  });

  it('keeps unclassified KPIs visible as their own line', () => {
    expect(r.pillars).toEqual([
      { pillar: 'CUSTOMER_EXPERIENCE', kpis: 1, rowsDue: 1, rowsApproved: 1 },
      { pillar: 'NONE', kpis: 2, rowsDue: 6, rowsApproved: 1 },
    ]);
  });

  it('narrows to one pillar and reads it like the Strategic pillars card', () => {
    const p = computeCompleteness(input({ pillar: 'CUSTOMER_EXPERIENCE' }));
    expect(p.eligibleEmployees).toBe(1);
    expect(p.includedEmployees).toBe(1);
    expect(p.approvedAverage).toBe(80);
    expect(p.averageMethod).toBe('PILLAR_WEIGHTED');
    expect(p.status).toBe('FINAL');
    const none = computeCompleteness(input({ pillar: 'NONE' }));
    expect(none.eligibleEmployees).toBe(5);
    // E1's unclassified KPI alone: 90.
    expect(none.employees.find((e) => e.employeeId === 'E1')?.average).toBe(90);
  });

  it('averages approved months per person over a quarter, then across people', () => {
    const q = computeCompleteness({
      months: ['2026-10', '2026-11'],
      employees: [{ id: 'p1', employeeId: 'E1', name: 'X', departmentId: 'd1', departmentName: 'Dept One' }],
      due: [
        { employeeProfileId: 'p1', assignmentId: 'a1', month: '2026-10', kpiCode: 'K1', pillar: null, weight: 100 },
        { employeeProfileId: 'p1', assignmentId: 'a1', month: '2026-11', kpiCode: 'K1', pillar: null, weight: 100 },
      ],
      submissions: new Map([
        ['2026-10|a1', sub('LOCKED', 'APPROVED', 80)],
        ['2026-11|a1', sub('SUBMITTED', 'PENDING_COMPLIANCE', 100)],
      ]),
      approvalStage: new Map([['p1|2026-10', 'APPROVED'], ['p1|2026-11', 'PENDING_COMPLIANCE']]),
      pillar: null,
      departmentsInScope: [{ id: 'd1', name: 'Dept One' }],
    });
    expect(q.months).toMatchObject({ eligible: 2, approved: 1, awaiting: 1 });
    expect(q.approvedAverage).toBe(80); // the pending month is not counted
    expect(q.status).toBe('PROVISIONAL');
  });

  it('reports no data when nothing is due', () => {
    const empty = computeCompleteness(input({ due: [] }));
    expect(empty.status).toBe('NO_DATA');
    expect(empty.coverage).toBeNull();
    expect(empty.approvedAverage).toBeNull();
    expect(empty.headcount).toBe(6);
  });
});
