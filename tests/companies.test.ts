import { describe, it, expect } from 'vitest';
import { companyAt, quarterKey, quarterStart, parsePillar, isQuarterKey, pillarLabel } from '../src/lib/companies';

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
