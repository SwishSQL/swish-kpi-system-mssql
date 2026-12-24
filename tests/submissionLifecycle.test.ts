import { describe, it, expect } from 'vitest';
import { buildSubmissionLifecycle, type LifecycleInput, type LifecycleKpi } from '@/lib/submissionLifecycle';
import { TRAIL_STAGES, type StageView } from '@/lib/kpiWorkflow';

const now = new Date('2026-12-20T10:00:00Z');
type Cell = [StageView['status'], (string | null)?, (string | null)?, string?];
const kpi = (cells: Cell[], over: Partial<LifecycleKpi> = {}): LifecycleKpi => ({
  open: false,
  openedOn: null,
  ...over,
  stages: TRAIL_STAGES.map((key, i) => ({
    key, label: key, status: cells[i]?.[0] ?? 'WAITING', name: cells[i]?.[1] ?? null, date: cells[i]?.[2] ?? null, note: cells[i]?.[3] ?? '', role: '', onBehalf: false,
  })),
});
const base = (over: Partial<LifecycleInput> = {}): LifecycleInput => ({
  now, employeeName: 'Employee A', hasDraft: false, dueCount: 1, kpis: [], hasLineManager: true, lineManagerName: 'Line Boss',
  hasDepartmentManager: true, departmentManagerName: 'Dept Head', period: null, lastReminderAt: null, ...over,
});
const byKey = (l: ReturnType<typeof buildSubmissionLifecycle>, key: string) => l.stages.find((s) => s.key === key)!;

describe('submission lifecycle', () => {
  it('nothing submitted: with the employee, overdue only when the period has a deadline', () => {
    const l = buildSubmissionLifecycle(base());
    expect(l.stages.map((s) => s.key)).toEqual(['EMPLOYEE', 'LINE_MANAGER', 'DEPARTMENT_MANAGER', 'COMPLIANCE', 'HR_ACKNOWLEDGEMENT']);
    expect(l.currentKey).toBe('EMPLOYEE');
    expect(byKey(l, 'EMPLOYEE')).toMatchObject({ overdue: false, ageingDays: null });
    const late = byKey(buildSubmissionLifecycle(base({ period: { opensAt: '2026-12-01T00:00:00Z', deadlineAt: '2026-12-15T00:00:00Z' }, hasDraft: true })), 'EMPLOYEE');
    expect(late).toMatchObject({ overdue: true, ageingDays: 19, statusLabel: 'Evidence uploaded, not submitted' });
  });

  it('awaiting the line manager: named owner, ageing from submission, stage deadline', () => {
    const l = buildSubmissionLifecycle(base({
      kpis: [kpi([['DONE', 'Employee A', '2026-12-10'], ['CURRENT']])],
      period: { lineManagerDeadlineAt: '2026-12-18T00:00:00Z' }, lastReminderAt: '2026-12-12T08:00:00Z',
    }));
    expect(l.currentKey).toBe('LINE_MANAGER');
    expect(byKey(l, 'EMPLOYEE')).toMatchObject({ status: 'DONE', at: '2026-12-10' });
    expect(byKey(l, 'LINE_MANAGER')).toMatchObject({ status: 'CURRENT', responsible: 'Line Boss', ageingDays: 10, overdue: true });
    expect(byKey(l, 'COMPLIANCE').status).toBe('WAITING');
    expect(l.lastReminderAt).toBe('2026-12-12');
  });

  it('an unknown approver reads Not available', () => {
    const lm = byKey(buildSubmissionLifecycle(base({ lineManagerName: null, kpis: [kpi([['DONE', 'A', '2026-12-10'], ['CURRENT']])] })), 'LINE_MANAGER');
    expect(lm).toMatchObject({ responsible: 'Not available', responsibleKnown: false, overdue: false });
  });

  it('after Compliance approval every earlier name and date is still there, and HR is next', () => {
    const done: Cell[] = [['DONE', 'Employee A', '2026-12-01'], ['DONE', 'Line Boss', '2026-12-03'], ['DONE', 'Dept Head', '2026-12-04'], ['DONE', 'Comp Officer', '2026-12-09'], ['CURRENT']];
    const l = buildSubmissionLifecycle(base({ kpis: [kpi(done)] }));
    expect(l.complete).toBe(true);
    expect(byKey(l, 'LINE_MANAGER')).toMatchObject({ status: 'DONE', responsible: 'Line Boss', at: '2026-12-03', ageingDays: 2 });
    expect(byKey(l, 'DEPARTMENT_MANAGER')).toMatchObject({ status: 'DONE', responsible: 'Dept Head', at: '2026-12-04', ageingDays: 1 });
    expect(byKey(l, 'COMPLIANCE')).toMatchObject({ status: 'DONE', responsible: 'Comp Officer', at: '2026-12-09', ageingDays: 5 });
    expect(l.currentKey).toBe('HR_ACKNOWLEDGEMENT');
    const acknowledged = buildSubmissionLifecycle(base({ kpis: [kpi([...done.slice(0, 4), ['DONE', 'HR Person', '2026-12-10']])] }));
    expect(byKey(acknowledged, 'HR_ACKNOWLEDGEMENT')).toMatchObject({ status: 'DONE', statusLabel: 'Acknowledged', responsible: 'HR Person', at: '2026-12-10' });
    expect(acknowledged.currentKey).toBeNull();
  });

  it('stages that do not apply or were never recorded say so, without a date', () => {
    const l = buildSubmissionLifecycle(base({ kpis: [kpi([['DONE', 'A', '2026-12-01'], ['NOT_APPLICABLE', null, null, 'No line manager on record'], ['NOT_RECORDED'], ['CURRENT']])] }));
    expect(byKey(l, 'LINE_MANAGER')).toMatchObject({ status: 'NOT_APPLICABLE', statusLabel: 'Not Applicable', at: null });
    expect(byKey(l, 'DEPARTMENT_MANAGER')).toMatchObject({ status: 'NOT_RECORDED', at: null });
    expect(byKey(l, 'COMPLIANCE')).toMatchObject({ status: 'CURRENT', responsibleKnown: false });
  });

  it('one rejected KPI is open while the approved one keeps its dates', () => {
    const l = buildSubmissionLifecycle(base({
      dueCount: 2,
      kpis: [
        kpi([['DONE', 'A', '2026-12-01'], ['DONE', 'Line Boss', '2026-12-03'], ['DONE', 'Dept Head', '2026-12-04'], ['CURRENT']]),
        kpi([['CURRENT']], { open: true, openedOn: '2026-12-15' }),
      ],
    }));
    expect(byKey(l, 'EMPLOYEE')).toMatchObject({ status: 'RETURNED', statusLabel: '1 KPI open for correction', ageingDays: 5, at: '2026-12-01' });
    expect(byKey(l, 'LINE_MANAGER')).toMatchObject({ at: '2026-12-03', responsible: 'Line Boss', done: 1, total: 2 });
    expect(l.complete).toBe(false);
  });
});
