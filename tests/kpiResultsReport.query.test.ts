import { describe, it, expect, vi, beforeEach } from 'vitest';

// No database: every read the report makes is stubbed here.
const db = vi.hoisted(() => ({
  employeeProfile: { findMany: vi.fn() },
  submissionApproval: { findMany: vi.fn() },
  kpiSubmission: { findMany: vi.fn() },
}));
vi.mock('@/lib/db', () => ({ db }));

const scope = vi.hoisted(() => ({ ids: null as string[] | null }));
vi.mock('@/lib/access', () => ({
  getVisibleScope: vi.fn(async () => ({ employeeProfileIds: scope.ids })),
}));

const due = vi.hoisted(() => ({ byMonth: {} as Record<string, any[]> }));
vi.mock('@/lib/submissions', async (orig) => ({
  ...(await orig<typeof import('@/lib/submissions')>()),
  getDueAssignments: vi.fn(async (month: string, ids: string[] | null) =>
    (due.byMonth[month] ?? []).filter((a) => ids === null || ids.includes(a.employeeProfileId))
  ),
}));

import { kpiResultsReport } from '@/lib/kpiResultsReport';

const ctx = (over: any = {}) =>
  ({
    user: { id: 'u-admin', systemRole: 'ADMIN' },
    profile: null,
    perms: new Set<string>(['submissions.view_all']),
    hasReports: false,
    managedDepartmentIds: [],
    ip: null,
    ua: null,
    ...over,
  }) as any;

const profile = (id: string, dept = 'd1') => ({
  id,
  employeeId: `E-${id}`,
  fullName: `Name ${id}`,
  departmentId: dept,
  department: { name: dept === 'd1' ? 'Sales' : 'Ops' },
});

const assignment = (id: string, employeeProfileId: string, kpiId: string, variance: 'U' | 'D', target: number, threshold: number) => ({
  id,
  employeeProfileId,
  kpiId,
  target,
  threshold,
  weight: 20,
  projectReference: null,
  effectiveFrom: new Date('2026-01-01'),
  kpi: { kpiCode: kpiId.toUpperCase(), kpiName: `KPI ${kpiId}`, varianceIndicator: variance, matrixType: 'UNIT' },
});

const sub = (kpiAssignmentId: string, over: any) => ({
  id: `s-${kpiAssignmentId}`,
  kpiAssignmentId,
  submissionMonth: '2026-11',
  actualResult: 0,
  normalizedActualResult: 0,
  calculatedScore: 0,
  stage: 'APPROVED',
  submissionStatus: 'LOCKED',
  performanceStatus: 'TARGET_ACHIEVED',
  targetAtSubmission: null,
  thresholdAtSubmission: null,
  weightAtSubmission: null,
  attachments: [],
  ...over,
});

beforeEach(() => {
  scope.ids = null;
  db.employeeProfile.findMany.mockResolvedValue([profile('p1'), profile('p2'), profile('p3', 'd2')]);
  db.submissionApproval.findMany.mockResolvedValue([]);
  due.byMonth = {
    '2026-11': [
      assignment('a1', 'p1', 'k1', 'U', 100, 80), // approved, U, actual below threshold -> FAILED
      assignment('a2', 'p1', 'k2', 'D', 3, 5), // approved, D, actual = threshold -> PASSED
      assignment('a3', 'p2', 'k1', 'U', 100, 80), // pending, below threshold -> AWAITING (not failed)
      assignment('a4', 'p2', 'k2', 'D', 3, 5), // DRAFT (evidence only) -> NOT_SUBMITTED
      assignment('a5', 'p3', 'k1', 'U', 100, 80), // approved 100 -> PASSED, exact 100
      assignment('a6', 'p3', 'k3', 'U', 50, 40), // nothing recorded -> NOT_SUBMITTED
      assignment('a7', 'p3', 'k2', 'D', 3, 5), // rejected -> RETURNED
    ],
  };
  db.kpiSubmission.findMany.mockResolvedValue([
    sub('a1', { actualResult: 70, normalizedActualResult: 70, calculatedScore: 70, performanceStatus: 'BELOW_THRESHOLD', targetAtSubmission: 100, thresholdAtSubmission: 80, attachments: [{ id: 'att1', originalFileName: 'e.pdf' }] }),
    sub('a2', { actualResult: 5, normalizedActualResult: 5, calculatedScore: 60, performanceStatus: 'BETWEEN_TARGET_AND_THRESHOLD' }),
    sub('a3', { actualResult: 10, normalizedActualResult: 10, calculatedScore: 10, stage: 'PENDING_COMPLIANCE', submissionStatus: 'SUBMITTED', performanceStatus: 'BELOW_THRESHOLD' }),
    sub('a4', { stage: 'PENDING_LINE_MANAGER', submissionStatus: 'DRAFT', performanceStatus: 'BELOW_THRESHOLD', attachments: [{ id: 'att4', originalFileName: 'd.pdf' }] }),
    sub('a5', { actualResult: 120, normalizedActualResult: 120, calculatedScore: 100, performanceStatus: 'TARGET_ACHIEVED', targetAtSubmission: 100, thresholdAtSubmission: 80 }),
    sub('a7', { actualResult: 9, normalizedActualResult: 9, calculatedScore: 33, stage: 'PENDING_LINE_MANAGER', submissionStatus: 'REJECTED', performanceStatus: 'BELOW_THRESHOLD' }),
  ]);
});

describe('kpiResultsReport (mocked data)', () => {
  it('failed by default; counts over the whole population; drafts and pending never fail', async () => {
    const r = await kpiResultsReport(ctx(), { mode: 'results', from: '2026-11', to: '2026-11' });
    expect(r.rows.map((x) => x.key)).toEqual(['a1|2026-11']);
    expect(r.rows[0]).toMatchObject({
      outcome: 'FAILED',
      actual: 70,
      achievement: 70,
      valuesSource: 'SNAPSHOT',
      evidenceCount: 1,
      evidenceAttachmentId: 'att1',
      note: null,
    });
    expect(r.summary.results).toMatchObject({
      total: 7,
      failed: 1,
      failedEmployees: 1,
      passed: 2,
      awaitingApproval: 1,
      notSubmitted: 2,
      returned: 1,
      unassessed: 4,
    });

    const all = await kpiResultsReport(ctx(), { mode: 'results', from: '2026-11', to: '2026-11', status: 'ALL' });
    const byKey = Object.fromEntries(all.rows.map((x) => [x.assignmentId, x]));
    expect(byKey.a2.outcome).toBe('PASSED'); // D, equality passes
    expect(byKey.a2.valuesSource).toBe('CURRENT_ASSIGNMENT');
    expect(byKey.a3).toMatchObject({ outcome: 'AWAITING_APPROVAL', achievement: null, performanceStatus: null });
    expect(byKey.a4).toMatchObject({ outcome: 'NOT_SUBMITTED', actual: null, evidenceCount: 1 });
    expect(byKey.a6).toMatchObject({ outcome: 'NOT_SUBMITTED', submissionId: null });
    expect(byKey.a7.outcome).toBe('RETURNED');
  });

  it('achievers: approved scores of 100 and above only', async () => {
    const r = await kpiResultsReport(ctx(), { mode: 'achievers', from: '2026-11', to: '2026-11' });
    expect(r.rows.map((x) => x.assignmentId)).toEqual(['a5']);
    expect(r.rows[0].achieverCategory).toBe('EXACT100');
    expect(r.summary.achievers).toEqual({ results: 1, employees: 1, exact100: 1, above100: 0 });
    const above = await kpiResultsReport(ctx(), { mode: 'achievers', from: '2026-11', to: '2026-11', achiever: 'ABOVE100' });
    expect(above.rows).toHaveLength(0);
  });

  it('department, employee and KPI filters narrow the population', async () => {
    const dept = await kpiResultsReport(ctx(), { mode: 'results', from: '2026-11', to: '2026-11', status: 'ALL', departmentId: 'd2' });
    expect(new Set(dept.rows.map((x) => x.employee.profileId))).toEqual(new Set(['p3']));
    const emp = await kpiResultsReport(ctx(), { mode: 'results', from: '2026-11', to: '2026-11', status: 'ALL', employeeId: 'E-p2' });
    expect(emp.rows.map((x) => x.assignmentId).sort()).toEqual(['a3', 'a4']);
    expect(emp.filters.employee?.profileId).toBe('p2');
    const kpi = await kpiResultsReport(ctx(), { mode: 'results', from: '2026-11', to: '2026-11', status: 'ALL', kpi: 'k2' });
    expect(kpi.rows.map((x) => x.assignmentId).sort()).toEqual(['a2', 'a4', 'a7']);
    expect(kpi.facets.kpis.map((k) => k.code)).toEqual(['K1', 'K2', 'K3']);
  });

  it('stays inside the viewer scope; an employee outside it returns nothing', async () => {
    scope.ids = ['p1'];
    db.employeeProfile.findMany.mockResolvedValue([profile('p1')]);
    const r = await kpiResultsReport(ctx({ user: { id: 'u', systemRole: 'EMPLOYEE' } }), {
      mode: 'results',
      from: '2026-11',
      to: '2026-11',
      status: 'ALL',
    });
    expect(new Set(r.rows.map((x) => x.employee.profileId))).toEqual(new Set(['p1']));
    const other = await kpiResultsReport(ctx({ user: { id: 'u', systemRole: 'EMPLOYEE' } }), {
      mode: 'results',
      from: '2026-11',
      to: '2026-11',
      status: 'ALL',
      employeeId: 'E-p3',
    });
    expect(other.rows).toHaveLength(0);
  });

  it("staff see their own pass/fail only once Compliance has approved the month", async () => {
    scope.ids = ['p1'];
    db.employeeProfile.findMany.mockResolvedValue([profile('p1')]);
    const staff = ctx({ user: { id: 'u1', systemRole: 'EMPLOYEE' }, profile: { id: 'p1', employeeId: 'E-p1' }, perms: new Set(['submissions.view_own']) });
    const hidden = await kpiResultsReport(staff, { mode: 'results', from: '2026-11', to: '2026-11', status: 'ALL' });
    expect(hidden.rows.every((x) => x.outcome === 'AWAITING_APPROVAL' && x.achievement === null)).toBe(true);
    expect(hidden.summary.results.failed).toBe(0);

    db.submissionApproval.findMany.mockResolvedValue([{ submissionMonth: '2026-11' }]);
    const shown = await kpiResultsReport(staff, { mode: 'results', from: '2026-11', to: '2026-11', status: 'ALL' });
    expect(shown.summary.results.failed).toBe(1);
  });

  it('rejects ranges over 12 months', async () => {
    await expect(kpiResultsReport(ctx(), { mode: 'results', from: '2026-01', to: '2027-01' })).rejects.toThrow(/12 months/);
  });
});
