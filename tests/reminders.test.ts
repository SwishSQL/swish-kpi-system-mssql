import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ db: {} }));

import { classifyEmployee, isPending, reminderEmail, periodLabel, DepartmentReminder } from '@/lib/reminders';

const sub = (submissionStatus: string, stage: string) => ({ submissionStatus, stage });

describe('classifyEmployee - one verdict per employee across all due KPIs', () => {
  it('nothing submitted is pending', () => {
    expect(classifyEmployee([undefined, undefined])).toBe('NOT_SUBMITTED');
  });
  it('partially submitted stays pending', () => {
    expect(classifyEmployee([sub('SUBMITTED', 'PENDING_LINE_MANAGER'), undefined])).toBe('NOT_SUBMITTED');
  });
  it('everything in, under review, is not pending', () => {
    const s = classifyEmployee([sub('SUBMITTED', 'PENDING_LINE_MANAGER'), sub('SUBMITTED', 'PENDING_COMPLIANCE')]);
    expect(s).toBe('AWAITING');
    expect(isPending(s)).toBe(false);
  });
  it('everything approved is not pending', () => {
    const s = classifyEmployee([sub('LOCKED', 'APPROVED'), sub('LOCKED', 'APPROVED')]);
    expect(s).toBe('APPROVED');
    expect(isPending(s)).toBe(false);
  });
  it('a KPI sent back makes the employee pending again', () => {
    const s = classifyEmployee([sub('LOCKED', 'APPROVED'), sub('REJECTED', 'PENDING_LINE_MANAGER')]);
    expect(s).toBe('RETURNED');
    expect(isPending(s)).toBe(true);
  });
});

describe('reminderEmail', () => {
  const r: DepartmentReminder = {
    departmentId: 'dep1',
    departmentName: 'CPU',
    monthKey: '2026-11',
    periodLabel: periodLabel('2026-11'),
    eligible: 165,
    submitted: 42,
    pending: [
      { employeeId: 'Msh-1', fullName: 'A <script>', directManagerName: 'Boss', state: 'NOT_SUBMITTED', progress: '1 of 3 KPIs submitted' },
    ],
    rate: 25.45,
    recipient: { name: 'Dept Head', email: 'head@example.com' },
    blockedReason: null,
    lastSentAt: null,
  };

  it('carries the summary, the list and the link', () => {
    const m = reminderEmail(r, 'Dept Head');
    expect(m.subject).toBe('KPI Submission Reminder - CPU - November 2026');
    for (const s of ['Dear Dept Head', '165', '42', '25.45%', 'Msh-1', 'Boss', '1 of 3 KPIs submitted', 'month=2026-11&amp;department=dep1']) {
      expect(m.html).toContain(s);
    }
    expect(m.text).toContain('Employees not submitted: 1');
  });

  it('escapes names in the HTML', () => {
    const m = reminderEmail(r, 'Dept Head');
    expect(m.html).not.toContain('<script>');
    expect(m.html).toContain('A &lt;script&gt;');
  });
});
