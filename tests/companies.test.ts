import { describe, it, expect } from 'vitest';
import { brandAt, companyAt, quarterKey, quarterStart, parsePillar, isQuarterKey, pillarLabel, shiftQuarter } from '../src/lib/companies';

describe('quarters', () => {
  it('maps dates to quarters', () => {
    expect(quarterKey(new Date(Date.UTC(2027, 0, 1)))).toBe('2027-Q1');
    expect(quarterKey(new Date(Date.UTC(2026, 11, 31)))).toBe('2026-Q4');
    expect(quarterKey(new Date(Date.UTC(2026, 5, 30)))).toBe('2026-Q2');
  });
  it('validates and starts quarters', () => {
    expect(isQuarterKey('2027-Q3')).toBe(true);
    expect(isQuarterKey('2027-Q5')).toBe(false);
    expect(quarterStart('2027-Q3').toISOString()).toBe('2027-07-01T00:00:00.000Z');
  });
});

describe('company at a quarter', () => {
  const links = [
    { companyId: 'SWISH', effectiveQuarter: '2026-Q1' },
    { companyId: 'MISHMASH', effectiveQuarter: '2026-Q4' },
  ];
  it('uses the latest assignment not after the quarter', () => {
    expect(companyAt(links, '2026-Q2')?.companyId).toBe('SWISH');
    expect(companyAt(links, '2026-Q4')?.companyId).toBe('MISHMASH');
    expect(companyAt(links, '2027-Q2')?.companyId).toBe('MISHMASH');
  });
  it('is null before any assignment - never defaults to a company', () => {
    expect(companyAt(links, '2025-Q4')).toBeNull();
    expect(companyAt([], '2026-Q1')).toBeNull();
  });
});

describe('department brand at a quarter', () => {
  const links = [
    { companyId: 'SWISH', effectiveQuarter: '2026-Q4' },
    { companyId: 'MISHMASH', effectiveQuarter: '2027-Q2' },
  ];
  it('uses the latest link not after the quarter', () => {
    expect(brandAt(links, '2026-Q4')).toBe('SWISH');
    expect(brandAt(links, '2027-Q1')).toBe('SWISH');
    expect(brandAt(links, '2027-Q2')).toBe('MISHMASH');
    expect(brandAt(links, '2028-Q1')).toBe('MISHMASH');
  });
  it('gives quarters before the first link that first brand', () => {
    expect(brandAt(links, '2026-Q1')).toBe('SWISH');
    expect(brandAt(links, '2020-Q3')).toBe('SWISH');
  });
  it('is null with no link, or after the brand was removed', () => {
    expect(brandAt([], '2026-Q4')).toBeNull();
    const removed = [...links, { companyId: null, effectiveQuarter: '2027-Q3' }];
    expect(brandAt(removed, '2027-Q2')).toBe('MISHMASH');
    expect(brandAt(removed, '2027-Q3')).toBeNull();
  });
});

describe('shifting quarters', () => {
  it('crosses year ends both ways', () => {
    expect(shiftQuarter('2026-Q4', 1)).toBe('2027-Q1');
    expect(shiftQuarter('2027-Q1', -1)).toBe('2026-Q4');
    expect(shiftQuarter('2026-Q4', -4)).toBe('2025-Q4');
    expect(shiftQuarter('2026-Q2', 0)).toBe('2026-Q2');
  });
});

describe('pillars', () => {
  it('accepts code or label, any case', () => {
    expect(parsePillar('Grow Profitability')).toBe('GROW_PROFITABILITY');
    expect(parsePillar('operating system maturity')).toBe('OPERATING_SYSTEM_MATURITY');
    expect(parsePillar('CUSTOMER_EXPERIENCE')).toBe('CUSTOMER_EXPERIENCE');
    expect(parsePillar('Growth')).toBeNull();
    expect(parsePillar('')).toBeNull();
  });
  it('labels unclassified', () => {
    expect(pillarLabel(null)).toBe('Not classified');
  });
});
