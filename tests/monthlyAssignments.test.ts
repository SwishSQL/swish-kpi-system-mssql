import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ db: {} }));

import {
  applicableAssignmentWhere,
  dedupeAssignmentsForMonth,
  configForMonth,
  defaultEffectiveTo,
  defaultEffectiveFrom,
  endOnDeactivation,
} from '@/lib/submissions';
import { employeeFinalScore } from '@/lib/scoring';

/**
 * A minimal evaluator for the Prisma filter operators applicableAssignmentWhere
 * uses, so the tests exercise the real filter object rather than a copy of
 * its logic.
 */
type Row = Record<string, any>;
function matches(row: Row, where: any): boolean {
  for (const [key, cond] of Object.entries(where ?? {})) {
    if (key === 'AND') {
      if (!(cond as any[]).every((w) => matches(row, w))) return false;
      continue;
    }
    if (key === 'OR') {
      if (!(cond as any[]).some((w) => matches(row, w))) return false;
      continue;
    }
    const value = row[key];
    if (cond === null) {
      if (value !== null && value !== undefined) return false;
      continue;
    }
    if (typeof cond !== 'object' || cond instanceof Date) {
      if (value !== cond) return false;
      continue;
    }
    const c = cond as any;
    if ('none' in c) {
      if ((value as Row[]).some((r) => matches(r, c.none))) return false;
      continue;
    }
    if ('some' in c) {
      if (!(value as Row[]).some((r) => matches(r, c.some))) return false;
      continue;
    }
    if ('lte' in c || 'gte' in c || 'not' in c) {
      if ('lte' in c && !(value <= c.lte)) return false;
      if ('gte' in c && !(value !== null && value >= c.gte)) return false;
      if ('not' in c && c.not === null && (value === null || value === undefined)) return false;
      continue;
    }
    if (!matches(value, c)) return false; // nested relation, e.g. kpi: {...}
  }
  return true;
}

let seq = 0;
function asg(over: Partial<Row> & { kpiCode: string }): Row {
  const { kpiCode, kpiActive = true, results = [], submittedMonths = [], ...rest } = over as any;
  return {
    id: `a${++seq}`,
    employeeProfileId: 'emp1',
    kpiId: kpiCode,
    year: 2026,
    target: 90,
    threshold: 85,
    weight: 100 / 3,
    isActive: true,
    effectiveFrom: new Date(Date.UTC(2026, 0, 1)),
    effectiveTo: null,
    kpi: { kpiCode, isActive: kpiActive, approvalStatus: 'APPROVED' },
    submissions: (results as string[]).map((m) => ({ submissionMonth: m })),
    // The employee's submitted months (SubmissionApproval rows).
    employee: { approvals: (submittedMonths as string[]).map((m) => ({ submissionMonth: m })) },
    ...rest,
  };
}
const d = (y: number, m: number, day = 1, end = false) =>
  end ? new Date(Date.UTC(y, m - 1, day, 23, 59, 59)) : new Date(Date.UTC(y, m - 1, day));
const shown = (rows: Row[], month: string) =>
  rows.filter((r) => matches(r, applicableAssignmentWhere(month))).map((r) => r.kpi.kpiCode).sort();

describe('applicableAssignmentWhere - historical monthly assignment', () => {
  // June: A,B,C. July: D,E,F. August: G,H,I - each set closed when replaced.
  const plan = [
    ...['A', 'B', 'C'].map((k) => asg({ kpiCode: k, effectiveFrom: d(2026, 6), effectiveTo: d(2026, 6, 30, true), isActive: false })),
    ...['D', 'E', 'F'].map((k) => asg({ kpiCode: k, effectiveFrom: d(2026, 7), effectiveTo: d(2026, 7, 31, true), isActive: false })),
    ...['G', 'H', 'I'].map((k) => asg({ kpiCode: k, effectiveFrom: d(2026, 8) })),
  ];

  it('shows only the set applicable to each month', () => {
    expect(shown(plan, '2026-06')).toEqual(['A', 'B', 'C']);
    expect(shown(plan, '2026-07')).toEqual(['D', 'E', 'F']);
    expect(shown(plan, '2026-08')).toEqual(['G', 'H', 'I']);
  });

  it('does not show an August assignment in June or July', () => {
    expect(shown(plan, '2026-06')).not.toContain('G');
    expect(shown(plan, '2026-07')).not.toContain('G');
  });

  it('keeps a deactivated KPI visible in its own months, without a result', () => {
    expect(shown(plan, '2026-06')).toContain('A'); // isActive false, no result
  });

  it('stops asking for a KPI deactivated in the library, keeping only its recorded results', () => {
    // Ranged assignment, KPI retired in the library: no open month asks for it any more...
    const rows = [
      asg({ kpiCode: 'X', kpiActive: false, effectiveFrom: d(2026, 3), effectiveTo: d(2026, 5, 31, true), results: ['2026-03'] }),
    ];
    expect(shown(rows, '2026-04')).toEqual([]);
    expect(shown(rows, '2026-06')).toEqual([]);
    // ...but a month that holds its result keeps it.
    expect(shown(rows, '2026-03')).toEqual(['X']);
  });

  it('stops asking for an open-ended live assignment once its KPI is deactivated in the library', () => {
    const rows = [asg({ kpiCode: 'Y', kpiActive: false })];
    expect(shown(rows, '2026-11')).toEqual([]);
  });

  it('shows a KPI held across several months in every one of them', () => {
    const rows = [asg({ kpiCode: 'M', effectiveFrom: d(2026, 5), effectiveTo: d(2026, 8, 31, true) })];
    expect(['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09'].map((m) => shown(rows, m).length)).toEqual([
      0, 1, 1, 1, 1, 0,
    ]);
  });

  it('never hides a month that holds a recorded result, whatever the status', () => {
    const rows = [asg({ kpiCode: 'R', isActive: false, effectiveTo: d(2026, 1, 31, true), results: ['2026-03'] })];
    expect(shown(rows, '2026-03')).toEqual(['R']);
  });

  it('does not spread a deactivated assignment with no end date across the year', () => {
    // Legacy row: switched off, end never recorded - only its result months.
    const rows = [asg({ kpiCode: 'L', isActive: false, results: ['2026-06'] })];
    expect(shown(rows, '2026-06')).toEqual(['L']);
    expect(shown(rows, '2026-08')).toEqual([]);
  });

  it('keeps a submitted month to the KPIs it was submitted with (KPI469-471 vs a later 806-808 set)', () => {
    const submitted = ['2026-07'];
    const rows = [
      ...['KPI469', 'KPI470', 'KPI471'].map((k) => asg({ kpiCode: k, results: ['2026-07'], submittedMonths: submitted })),
      // Assigned later, back-dated to 1 January, no July result.
      ...['KPI806', 'KPI807', 'KPI808'].map((k) => asg({ kpiCode: k, submittedMonths: submitted })),
    ];
    expect(shown(rows, '2026-07')).toEqual(['KPI469', 'KPI470', 'KPI471']);
    // A month not yet submitted still follows the assignment windows.
    expect(shown(rows, '2026-08')).toEqual(['KPI469', 'KPI470', 'KPI471', 'KPI806', 'KPI807', 'KPI808']);
  });

  it('shows every assigned KPI in a month not yet submitted, results or not', () => {
    const rows = [
      asg({ kpiCode: 'KPI226', weight: 25 }),
      asg({ kpiCode: 'KPI426', weight: 50 }),
      asg({ kpiCode: 'KPI999', weight: 25 }),
    ];
    expect(shown(rows, '2026-07')).toEqual(['KPI226', 'KPI426', 'KPI999']);
  });

  it('reproduces the reported case: an old set closed, a new one started, 3/3 at 100%', () => {
    const old = (
      [
        ['KPI679', 40],
        ['KPI680', 30],
        ['KPI681', 30],
      ] as const
    ).map(([k, w]) => asg({ kpiCode: k, weight: w, effectiveTo: d(2026, 7, 31, true), isActive: false }));
    const cur = [
      asg({ kpiCode: 'KPI685', weight: 40, effectiveFrom: d(2026, 8), results: ['2026-08'] }),
      asg({ kpiCode: 'KPI686', weight: 40, effectiveFrom: d(2026, 8), results: ['2026-08'] }),
      asg({ kpiCode: 'KPI687', weight: 20, effectiveFrom: d(2026, 8), results: ['2026-08'] }),
    ];
    const aug = [...old, ...cur].filter((r) => matches(r, applicableAssignmentWhere('2026-08')));
    expect(aug.map((r) => r.kpi.kpiCode).sort()).toEqual(['KPI685', 'KPI686', 'KPI687']);
    const submitted = aug.filter((r) => r.submissions.some((s: Row) => s.submissionMonth === '2026-08'));
    expect(`${submitted.length}/${aug.length}`).toBe('3/3');
    const { totalWeight, weightsValid } = employeeFinalScore(aug.map((r) => ({ score: 0, weight: r.weight })));
    expect(totalWeight).toBe(100);
    expect(weightsValid).toBe(true);
    expect(shown([...old, ...cur], '2026-07')).toEqual(['KPI679', 'KPI680', 'KPI681']);
  });

  it('flags a genuine weight inconsistency instead of normalising it', () => {
    const rows = [asg({ kpiCode: 'P', weight: 60 }), asg({ kpiCode: 'Q', weight: 60 })];
    const { totalWeight, weightsValid } = employeeFinalScore(rows.map((r) => ({ score: 0, weight: r.weight })));
    expect(totalWeight).toBe(120);
    expect(weightsValid).toBe(false);
  });

  it('excludes KPIs still awaiting approval', () => {
    const rows = [asg({ kpiCode: 'N', kpi: { kpiCode: 'N', isActive: true, approvalStatus: 'PENDING' } })];
    expect(shown(rows, '2026-08')).toEqual([]);
  });
});

describe('dedupeAssignmentsForMonth', () => {
  it('keeps one row per employee and KPI, preferring the one with the month result', () => {
    const a = { id: 'old', employeeProfileId: 'e', kpiId: 'k', effectiveFrom: d(2026, 1) };
    const b = { id: 'new', employeeProfileId: 'e', kpiId: 'k', effectiveFrom: d(2026, 8) };
    expect(dedupeAssignmentsForMonth([a, b], new Set()).map((x) => x.id)).toEqual(['new']);
    expect(dedupeAssignmentsForMonth([a, b], new Set(['old'])).map((x) => x.id)).toEqual(['old']);
  });
});

describe('configForMonth', () => {
  const current = { target: 95, threshold: 90, weight: 50 };
  it('reads a recorded month from its snapshot, unaffected by later edits', () => {
    expect(configForMonth(current, { targetAtSubmission: 90, thresholdAtSubmission: 85, weightAtSubmission: 40 })).toEqual({
      target: 90,
      threshold: 85,
      weight: 40,
    });
  });
  it('falls back to the assignment for results without a snapshot and unsubmitted months', () => {
    expect(configForMonth(current, { targetAtSubmission: null })).toEqual(current);
    expect(configForMonth(current, null)).toEqual(current);
  });
});

describe('default effective dates', () => {
  const now = new Date(Date.UTC(2026, 11, 6));
  it('starts a new assignment this month, not in January', () => {
    expect(defaultEffectiveFrom(2026, now).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(defaultEffectiveFrom(2027, now).toISOString()).toBe('2027-01-01T00:00:00.000Z');
  });
  it('ends a deactivated assignment at the close of the previous month', () => {
    expect(defaultEffectiveTo(d(2026, 1), now).toISOString()).toBe('2026-11-30T23:59:59.000Z');
  });
  it('never ends before it started', () => {
    const to = defaultEffectiveTo(d(2026, 12), now);
    expect(to < d(2026, 12)).toBe(true);
    expect(to.getTime()).toBe(d(2026, 12).getTime() - 1000);
  });
});

describe('endOnDeactivation', () => {
  const now = new Date(Date.UTC(2026, 11, 15));
  it('cuts a ranged assignment that runs past last month, so it stops showing after it is switched off', () => {
    // "Dec - Sep" style range running into next year: ends with November.
    expect(endOnDeactivation(d(2025, 12, 31), d(2027, 9, 30, true), now).toISOString()).toBe('2026-11-30T23:59:59.000Z');
  });
  it('keeps an end that already comes sooner', () => {
    const end = d(2026, 9, 30, true);
    expect(endOnDeactivation(d(2025, 12, 31), end, now)).toBe(end);
  });
  it('gives an open-ended assignment the close of last month, as before', () => {
    expect(endOnDeactivation(d(2026, 1), null, now).toISOString()).toBe('2026-11-30T23:59:59.000Z');
  });
  it('makes an assignment switched off in its first month apply nowhere', () => {
    const rows = [asg({ kpiCode: 'Z', isActive: false, effectiveFrom: d(2026, 12), effectiveTo: endOnDeactivation(d(2026, 12), d(2027, 2, 28, true), now) })];
    expect(shown(rows, '2026-12')).toEqual([]);
  });
});
