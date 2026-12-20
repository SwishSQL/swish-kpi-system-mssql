import { describe, it, expect } from 'vitest';
import { buildSubmissionLifecycle, daysBetween, type LifecycleInput } from '@/lib/submissionLifecycle';

const now = new Date('2026-12-20T10:00:00Z');

const base = (over: Partial<LifecycleInput> = {}): LifecycleInput => ({
  now,
  employeeName: 'Employee A',
  submittedByName: 'Employee A',
  hasDraft: false,
  returnedToEmployee: false,
  returnedAt: null,
  reopenedForReview: false,
  approval: null,
  hasLineManager: true,
  lineManagerName: 'Line Boss',
  hasDepartmentManager: true,
  departmentManagerName: 'Dept Head',
  period: null,
  lastReminderAt: null,
  ...over,
});

const byKey = (l: ReturnType<typeof buildSubmissionLifecycle>, key: string) => l.stages.find((s) => s.key === key)!;

describe('submission lifecycle', () => {
  it('always lists the five stages, HR acknowledgement as not part of the workflow', () => {
    const l = buildSubmissionLifecycle(base());
    expect(l.stages.map((s) => s.key)).toEqual([
      'EMPLOYEE',
      'LINE_MANAGER',
      'DEPARTMENT_MANAGER',
      'COMPLIANCE',
      'HR_ACKNOWLEDGEMENT',
    ]);
    const hr = byKey(l, 'HR_ACKNOWLEDGEMENT');
    expect(hr.status).toBe('NOT_IN_WORKFLOW');
    expect(hr.statusLabel).toBe('Not part of the current workflow');
  });

  it('nothing submitted: with the employee, overdue only when the period has a deadline', () => {
    const noDeadline = buildSubmissionLifecycle(base());
    expect(noDeadline.currentKey).toBe('EMPLOYEE');
    expect(byKey(noDeadline, 'EMPLOYEE').overdue).toBe(false);
    expect(byKey(noDeadline, 'EMPLOYEE').ageingDays).toBeNull();

    const late = buildSubmissionLifecycle(
      base({ period: { opensAt: '2026-12-01T00:00:00Z', deadlineAt: '2026-12-15T00:00:00Z' }, hasDraft: true })
    );
    const e = byKey(late, 'EMPLOYEE');
    expect(e.overdue).toBe(true);
    expect(e.ageingDays).toBe(19);
    expect(e.statusLabel).toBe('Evidence uploaded, not submitted');
  });

  it('awaiting the line manager: named owner, ageing from submission, stage deadline', () => {
    const l = buildSubmissionLifecycle(
      base({
        approval: {
          stage: 'PENDING_LINE_MANAGER',
          submittedAt: '2026-12-10T09:00:00Z',
          lineManagerAt: null,
          departmentManagerAt: null,
          complianceAt: null,
          lineManagerByName: null,
          departmentManagerByName: null,
          complianceByName: null,
        },
        period: { lineManagerDeadlineAt: '2026-12-18T00:00:00Z' },
        lastReminderAt: '2026-12-12T08:00:00Z',
      })
    );
    expect(l.currentKey).toBe('LINE_MANAGER');
    expect(byKey(l, 'EMPLOYEE').status).toBe('DONE');
    const lm = byKey(l, 'LINE_MANAGER');
    expect(lm.status).toBe('CURRENT');
    expect(lm.responsible).toBe('Line Boss');
    expect(lm.ageingDays).toBe(10);
    expect(lm.overdue).toBe(true);
    expect(byKey(l, 'DEPARTMENT_MANAGER').status).toBe('WAITING');
    expect(byKey(l, 'COMPLIANCE').status).toBe('WAITING');
    expect(l.lastReminderAt).toBe('2026-12-12T08:00:00.000Z');
  });

  it('unknown approver reads Not available - never invented', () => {
    const l = buildSubmissionLifecycle(
      base({
        lineManagerName: null,
        approval: {
          stage: 'PENDING_LINE_MANAGER',
          submittedAt: '2026-12-10T09:00:00Z',
          lineManagerAt: null,
          departmentManagerAt: null,
          complianceAt: null,
          lineManagerByName: null,
          departmentManagerByName: null,
          complianceByName: null,
        },
      })
    );
    const lm = byKey(l, 'LINE_MANAGER');
    expect(lm.responsible).toBe('Not available');
    expect(lm.responsibleKnown).toBe(false);
    expect(lm.overdue).toBe(false); // no stage deadline set
  });

  it('approved: every stage done with who and when, days taken per stage', () => {
    const l = buildSubmissionLifecycle(
      base({
        approval: {
          stage: 'APPROVED',
          submittedAt: '2026-12-01T09:00:00Z',
          lineManagerAt: '2026-12-03T09:00:00Z',
          departmentManagerAt: '2026-12-04T09:00:00Z',
          complianceAt: '2026-12-09T09:00:00Z',
          lineManagerByName: 'Line Boss',
          departmentManagerByName: 'Dept Head',
          complianceByName: 'Comp Officer',
        },
      })
    );
    expect(l.complete).toBe(true);
    expect(l.currentKey).toBeNull();
    expect(byKey(l, 'LINE_MANAGER')).toMatchObject({ status: 'DONE', responsible: 'Line Boss', ageingDays: 2 });
    expect(byKey(l, 'DEPARTMENT_MANAGER')).toMatchObject({ status: 'DONE', responsible: 'Dept Head', ageingDays: 1 });
    expect(byKey(l, 'COMPLIANCE')).toMatchObject({ status: 'DONE', responsible: 'Comp Officer', ageingDays: 5 });
  });

  it('a stage with no manager on record is shown as not used; a passed stage without a stamp is not invented', () => {
    const l = buildSubmissionLifecycle(
      base({
        hasLineManager: false,
        lineManagerName: null,
        approval: {
          stage: 'PENDING_COMPLIANCE',
          submittedAt: '2026-12-01T09:00:00Z',
          lineManagerAt: null,
          departmentManagerAt: null,
          complianceAt: null,
          lineManagerByName: null,
          departmentManagerByName: null,
          complianceByName: null,
        },
      })
    );
    expect(byKey(l, 'LINE_MANAGER').status).toBe('SKIPPED');
    expect(byKey(l, 'LINE_MANAGER').statusLabel).toMatch(/no line manager/);
    const dm = byKey(l, 'DEPARTMENT_MANAGER');
    expect(dm.status).toBe('SKIPPED');
    expect(dm.at).toBeNull();
    const c = byKey(l, 'COMPLIANCE');
    expect(c.status).toBe('CURRENT');
    expect(c.responsibleKnown).toBe(false);
    expect(c.ageingDays).toBe(19);
  });

  it('returned to the employee puts the month back with them', () => {
    const l = buildSubmissionLifecycle(
      base({
        returnedToEmployee: true,
        returnedAt: '2026-12-15T09:00:00Z',
        approval: {
          stage: 'PENDING_LINE_MANAGER',
          submittedAt: '2026-12-01T09:00:00Z',
          lineManagerAt: '2026-12-02T09:00:00Z',
          departmentManagerAt: null,
          complianceAt: null,
          lineManagerByName: 'Line Boss',
          departmentManagerByName: null,
          complianceByName: null,
        },
      })
    );
    expect(l.currentKey).toBe('EMPLOYEE');
    expect(byKey(l, 'EMPLOYEE')).toMatchObject({ status: 'RETURNED', ageingDays: 5 });
    expect(byKey(l, 'LINE_MANAGER').note).toMatch(/fresh sign-offs/);
  });

  it('daysBetween', () => {
    expect(daysBetween('2026-12-01T00:00:00Z', '2026-12-03T12:00:00Z')).toBe(2);
    expect(daysBetween(null, now)).toBeNull();
    expect(daysBetween('2026-12-05T00:00:00Z', '2026-12-01T00:00:00Z')).toBe(0);
  });
});
