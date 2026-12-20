import { describe, it, expect } from 'vitest';
import { auditReason, auditPeriod, auditChanges, csvCell, auditCsv, parseDateBound, AUDIT_CSV_HEADERS } from '@/lib/auditView';

// Fictional audit payloads shaped like the ones the routes record.

describe('auditReason', () => {
  it('reads the reason the writer recorded, new values first', () => {
    expect(auditReason({ approvalStatus: 'PENDING' }, { approvalStatus: 'REJECTED', kpiCode: 'K1', reason: 'Duplicate of K2' })).toBe('Duplicate of K2');
    expect(auditReason({ justification: 'Old note' }, { profile: 'KPI_ONLY' })).toBe('Old note');
    expect(auditReason(null, { stage: 'APPROVED' })).toBeNull();
    expect(auditReason('plain text', null)).toBeNull();
    expect(auditReason(null, { reason: '   ' })).toBeNull();
  });
});

describe('auditPeriod', () => {
  it('reads month, quarter or year when recorded', () => {
    expect(auditPeriod(null, { stage: 'APPROVED', month: '2026-11' })).toBe('2026-11');
    expect(auditPeriod(null, { brand: 'X', effectiveQuarter: '2027-Q1' })).toBe('2027-Q1');
    expect(auditPeriod(null, { months: ['2026-01', '2026-02'] })).toBe('2026-01, 2026-02');
    expect(auditPeriod(null, { months: Array.from({ length: 8 }, (_, i) => `2026-0${i + 1}`) })).toContain('(+2)');
    expect(auditPeriod(null, { stage: 'APPROVED' })).toBeNull();
  });
});

describe('auditChanges', () => {
  it('lines up previous and new values field by field', () => {
    const rows = auditChanges({ weight: 20, target: 90 }, { weight: 25, target: 90, note: 'x' });
    expect(rows).toEqual([
      { field: 'weight', before: '20', after: '25', changed: true },
      { field: 'target', before: '90', after: '90', changed: false },
      { field: 'note', before: null, after: 'x', changed: true },
    ]);
  });
  it('does not mark anything changed when only one side was recorded', () => {
    expect(auditChanges(null, { a: 1 })).toEqual([{ field: 'a', before: null, after: '1', changed: false }]);
    expect(auditChanges(null, null)).toEqual([]);
  });
  it('shows non-object values as one row', () => {
    expect(auditChanges(null, 'raw text')).toEqual([{ field: '', before: null, after: 'raw text', changed: true }]);
  });
});

describe('CSV export', () => {
  it('quotes and neutralises formula-like cells', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(csvCell(null)).toBe('');
  });
  it('writes one row per entry with period and reason columns', () => {
    const csv = auditCsv([
      {
        createdAt: new Date(Date.UTC(2026, 10, 3, 8, 5, 9)),
        actorName: 'Test Reviewer',
        actorEmail: 'reviewer@example.test',
        action: 'KPI_REJECTED',
        entityType: 'Kpi',
        entityId: 'k1',
        oldValues: { approvalStatus: 'PENDING' },
        newValues: { approvalStatus: 'REJECTED', reason: 'Too vague', month: '2026-11' },
        ipAddress: null,
      },
    ]);
    const lines = csv.replace(/^\uFEFF/, '').split('\r\n');
    expect(lines[0]).toBe(AUDIT_CSV_HEADERS.join(','));
    expect(lines[1].startsWith('2026-11-03 08:05:09,Test Reviewer,reviewer@example.test,KPI_REJECTED,Kpi,k1,2026-11,Too vague,')).toBe(true);
  });
});

describe('parseDateBound', () => {
  it('accepts ISO instants and plain days', () => {
    expect(parseDateBound(null)).toBeNull();
    expect((parseDateBound('2026-11-03') as Date).toISOString()).toBe('2026-11-03T00:00:00.000Z');
    expect((parseDateBound('2026-11-03', true) as Date).toISOString()).toBe('2026-11-03T23:59:59.999Z');
    expect((parseDateBound('2026-11-02T20:00:00.000Z') as Date).toISOString()).toBe('2026-11-02T20:00:00.000Z');
    expect(parseDateBound('not a date')).toBe('invalid');
  });
});
