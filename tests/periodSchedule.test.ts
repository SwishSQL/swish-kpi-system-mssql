import { describe, it, expect } from 'vitest';
import {
  EDITABLE_DEADLINES,
  SCHEDULE_STEPS,
  calendarDaysBetween,
  fromDateInput,
  isOverdue,
  nextDeadline,
  scheduleWarnings,
  toDateInput,
} from '@/lib/periodSchedule';

// Local-time dates, as the browser builds them.
const at = (y: number, m: number, d: number, h = 23, min = 59) => new Date(y, m - 1, d, h, min, 59);

describe('schedule steps', () => {
  it('lists every stage in order, with HR acknowledgement marked as not in the workflow', () => {
    expect(SCHEDULE_STEPS.map((s) => s.label)).toEqual([
      'Opens',
      'Submission deadline',
      'Grace until',
      'Line-manager approval',
      'Department-manager approval',
      'Compliance review',
      'HR acknowledgement',
      'Locked',
    ]);
    const hr = SCHEDULE_STEPS.find((s) => s.label === 'HR acknowledgement')!;
    expect(hr.key).toBeNull();
    expect(hr.notInWorkflow).toBe('Not part of the current workflow');
  });
  it('edits exactly the five dates the update action accepts', () => {
    expect(EDITABLE_DEADLINES.map((d) => d.key)).toEqual([
      'deadlineAt',
      'gracePeriodEndsAt',
      'lineManagerDeadlineAt',
      'departmentManagerDeadlineAt',
      'complianceDeadlineAt',
    ]);
  });
});

describe('date inputs', () => {
  it('sends the end of the picked day, or null to clear', () => {
    expect(fromDateInput('2026-12-25')).toBe('2026-12-25T23:59:59');
    expect(fromDateInput('')).toBeNull();
    expect(fromDateInput('garbage')).toBeNull();
  });
  it('round-trips a stored date to the same calendar day', () => {
    expect(toDateInput(new Date('2026-12-25T23:59:59'))).toBe('2026-12-25');
    expect(toDateInput(null)).toBe('');
    expect(toDateInput('not a date')).toBe('');
  });
});

describe('scheduleWarnings', () => {
  it('is quiet for a schedule in order or with gaps', () => {
    expect(scheduleWarnings({ status: 'OPEN' })).toEqual([]);
    expect(
      scheduleWarnings({
        status: 'OPEN',
        deadlineAt: at(2026, 12, 25),
        gracePeriodEndsAt: at(2026, 12, 28),
        lineManagerDeadlineAt: at(2027, 1, 3),
        departmentManagerDeadlineAt: at(2027, 1, 6),
        complianceDeadlineAt: at(2027, 1, 10),
      })
    ).toEqual([]);
    expect(scheduleWarnings({ status: 'OPEN', deadlineAt: at(2026, 12, 25), complianceDeadlineAt: at(2027, 1, 10) })).toEqual([]);
  });
  it('flags dates out of order without refusing them', () => {
    const w = scheduleWarnings({
      status: 'OPEN',
      deadlineAt: at(2026, 12, 25),
      gracePeriodEndsAt: at(2026, 12, 20),
      lineManagerDeadlineAt: at(2026, 12, 24),
      departmentManagerDeadlineAt: at(2026, 12, 23),
      complianceDeadlineAt: at(2026, 12, 22),
    });
    expect(w).toEqual([
      'Grace ends before the submission deadline.',
      'Line-manager approval is due before the submission deadline.',
      'Department-manager approval is due before line-manager approval.',
      'Compliance review is due before department-manager approval.',
    ]);
    expect(scheduleWarnings({ status: 'OPEN', gracePeriodEndsAt: at(2026, 12, 28) })).toEqual([
      'A grace period only applies once a submission deadline is set.',
    ]);
  });
});

describe('next date and overdue flags', () => {
  const p = {
    status: 'OPEN',
    opensAt: at(2026, 12, 1, 9, 0),
    deadlineAt: at(2026, 12, 25),
    gracePeriodEndsAt: at(2026, 12, 28),
    lineManagerDeadlineAt: at(2027, 1, 3),
  };
  it('finds the next date still ahead in an open month', () => {
    expect(nextDeadline(p, at(2026, 12, 20, 10, 0))).toMatchObject({ label: 'Submission deadline', days: 5 });
    expect(nextDeadline(p, at(2026, 12, 26, 10, 0))).toMatchObject({ label: 'Grace until', days: 2 });
    expect(nextDeadline(p, at(2027, 1, 3, 10, 0))).toMatchObject({ label: 'Line-manager approval', days: 0 });
    expect(nextDeadline(p, at(2027, 2, 1))).toBeNull();
  });
  it('has nothing pending once a month is closed or locked', () => {
    expect(nextDeadline({ ...p, status: 'LOCKED' }, at(2026, 12, 20))).toBeNull();
    expect(isOverdue({ ...p, status: 'CLOSED' }, 'deadlineAt', at(2027, 2, 1))).toBe(false);
  });
  it('flags a passed date only while the month is open, never the opening date', () => {
    const now = at(2026, 12, 26, 10, 0);
    expect(isOverdue(p, 'deadlineAt', now)).toBe(true);
    expect(isOverdue(p, 'gracePeriodEndsAt', now)).toBe(false);
    expect(isOverdue(p, 'opensAt', now)).toBe(false);
    expect(isOverdue(p, 'complianceDeadlineAt', now)).toBe(false);
  });
  it('counts calendar days', () => {
    expect(calendarDaysBetween(at(2026, 12, 31, 23, 0), at(2027, 1, 1, 1, 0))).toBe(1);
    expect(calendarDaysBetween(at(2026, 12, 31, 1, 0), at(2026, 12, 31, 23, 0))).toBe(0);
  });
});
