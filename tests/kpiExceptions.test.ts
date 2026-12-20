import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ db: {} }));

import {
  classifyKpiExceptions,
  directionLabel,
  findPotentialDuplicates,
  frequencyLabel,
  isLiveDefinition,
  missingDefinitionFields,
  normalizeKpiName,
  targetIssues,
  type KpiDefinition,
} from '@/lib/kpiExceptions';

const kpi = (over: Partial<KpiDefinition> = {}): KpiDefinition => ({
  id: 'k1',
  kpiCode: 'KPI001',
  kpiName: 'On-time delivery',
  description: 'Orders delivered on time',
  calculationMethod: 'On-time orders / all orders',
  varianceIndicator: 'U',
  defaultTarget: 95,
  defaultThreshold: 90,
  formOfSubmission: 'Report',
  frequency: 'Monthly',
  strategicPillar: 'CUSTOMER_EXPERIENCE',
  isActive: true,
  approvalStatus: 'APPROVED',
  responsibleDepartmentId: null,
  responsibleDepartmentText: '',
  ...over,
});

describe('isLiveDefinition', () => {
  it('is active and not rejected', () => {
    expect(isLiveDefinition({ isActive: true, approvalStatus: 'APPROVED' })).toBe(true);
    expect(isLiveDefinition({ isActive: true, approvalStatus: 'PENDING' })).toBe(true);
    expect(isLiveDefinition({ isActive: true, approvalStatus: 'REJECTED' })).toBe(false);
    expect(isLiveDefinition({ isActive: false, approvalStatus: 'APPROVED' })).toBe(false);
  });
});

describe('missingDefinitionFields', () => {
  it('a complete definition misses nothing', () => {
    expect(missingDefinitionFields(kpi())).toEqual([]);
  });
  it('lists every blank field by label, whitespace counting as blank', () => {
    const m = missingDefinitionFields(
      kpi({ description: '  ', calculationMethod: '', defaultTarget: null, defaultThreshold: null, formOfSubmission: '' })
    );
    expect(m).toEqual(['Description', 'Calculation method', 'Default target', 'Default threshold', 'Form of submission']);
  });
  it('a target written only as prose still has no default target', () => {
    expect(missingDefinitionFields(kpi({ defaultTarget: null, targetText: 'Target per region' }))).toEqual(['Default target']);
  });
  it('zero is a value, not a missing one', () => {
    expect(missingDefinitionFields(kpi({ defaultTarget: 0, defaultThreshold: 0, varianceIndicator: 'D' }))).toEqual([]);
  });
});

describe('targetIssues - the importer rule', () => {
  it('higher is better: threshold at or below target is fine', () => {
    expect(targetIssues({ varianceIndicator: 'U', defaultTarget: 95, defaultThreshold: 90 })).toEqual([]);
    expect(targetIssues({ varianceIndicator: 'U', defaultTarget: 95, defaultThreshold: 95 })).toEqual([]);
  });
  it('higher is better: threshold above target is flagged', () => {
    expect(targetIssues({ varianceIndicator: 'U', defaultTarget: 90, defaultThreshold: 95 })).toEqual([
      'Threshold 95 is above target 90 for a "higher is better" KPI',
    ]);
  });
  it('lower is better: threshold at or above target is fine, below is flagged', () => {
    expect(targetIssues({ varianceIndicator: 'D', defaultTarget: 5, defaultThreshold: 7 })).toEqual([]);
    expect(targetIssues({ varianceIndicator: 'D', defaultTarget: 5, defaultThreshold: 5 })).toEqual([]);
    expect(targetIssues({ varianceIndicator: 'D', defaultTarget: 5, defaultThreshold: 3 })).toEqual([
      'Threshold 3 is below target 5 for a "lower is better" KPI',
    ]);
  });
  it('missing target and threshold are reported; no side check without both', () => {
    expect(targetIssues({ varianceIndicator: 'U', defaultTarget: null, defaultThreshold: null })).toEqual([
      'Target missing',
      'Threshold missing',
    ]);
    expect(targetIssues({ varianceIndicator: 'U', defaultTarget: 10, defaultThreshold: null })).toEqual(['Threshold missing']);
  });
});

describe('directionLabel', () => {
  it('reads U/D the way scoring does', () => {
    expect(directionLabel('U')).toBe('Higher is better');
    expect(directionLabel('D')).toBe('Lower is better');
  });
});

describe('normalizeKpiName and duplicates', () => {
  it('ignores case, spacing and punctuation', () => {
    expect(normalizeKpiName('On-Time  Delivery %')).toBe('on time delivery');
    expect(normalizeKpiName(' on time delivery ')).toBe('on time delivery');
    expect(normalizeKpiName('Customer.Satisfaction (CSAT)')).toBe('customer satisfaction csat');
  });
  it('groups definitions sharing a normalized name, across departments', () => {
    const groups = findPotentialDuplicates([
      { id: 'a', kpiName: 'On-time delivery' },
      { id: 'b', kpiName: 'ON TIME DELIVERY' },
      { id: 'c', kpiName: 'Waste %' },
      { id: 'd', kpiName: '---' },
      { id: 'e', kpiName: '...' },
    ]);
    expect([...groups.keys()]).toEqual(['on time delivery']);
    expect(groups.get('on time delivery')!.map((k) => k.id)).toEqual(['a', 'b']);
  });
});

describe('frequencyLabel - display only', () => {
  it('maps equivalent spellings to one label', () => {
    for (const v of ['monthly', 'Monthly', 'MONTHLY', 'Per month', 'per-month', ' Monthly ']) expect(frequencyLabel(v)).toBe('Monthly');
    for (const v of ['Quarterly', 'quarterly', 'QUARTERLY', 'Per Quarter', 'Quaterly']) expect(frequencyLabel(v)).toBe('Quarterly');
    for (const v of ['Semi-Annual', 'semi annual', 'Semiannual', 'Half Yearly', 'Bi-annual']) expect(frequencyLabel(v)).toBe('Semi-Annual');
    for (const v of ['Annual', 'annually', 'Yearly', 'Per year']) expect(frequencyLabel(v)).toBe('Annual');
    expect(frequencyLabel('weekly')).toBe('Weekly');
  });
  it('blank is "Not set"; anything unrecognised is shown as written', () => {
    expect(frequencyLabel('')).toBe('Not set');
    expect(frequencyLabel(null)).toBe('Not set');
    expect(frequencyLabel('Bi-monthly')).toBe('Bi-monthly');
    expect(frequencyLabel('  As needed ')).toBe('As needed');
  });
});

describe('classifyKpiExceptions', () => {
  const library: KpiDefinition[] = [
    kpi({ id: 'ok', kpiCode: 'K1', kpiName: 'Complete and held' }),
    kpi({ id: 'unc', kpiCode: 'K2', kpiName: 'No pillar', strategicPillar: null }),
    kpi({ id: 'miss', kpiCode: 'K3', kpiName: 'Thin', description: '', formOfSubmission: '' }),
    kpi({ id: 'free', kpiCode: 'K4', kpiName: 'Nobody holds me' }),
    kpi({ id: 'dup1', kpiCode: 'K5', kpiName: 'Waste %', responsibleDepartmentText: 'Kitchen' }),
    kpi({ id: 'dup2', kpiCode: 'K6', kpiName: 'waste', responsibleDepartmentText: 'Bakery' }),
    kpi({ id: 'bad', kpiCode: 'K7', kpiName: 'Wrong side', varianceIndicator: 'D', defaultTarget: 5, defaultThreshold: 2 }),
    kpi({ id: 'pend', kpiCode: 'K8', kpiName: 'Proposal', approvalStatus: 'PENDING' }),
    // Not live: never reported, never matched as a duplicate.
    kpi({ id: 'off', kpiCode: 'K9', kpiName: 'Waste', isActive: false, strategicPillar: null }),
    kpi({ id: 'rej', kpiCode: 'K10', kpiName: 'Waste', approvalStatus: 'REJECTED', description: '' }),
  ];
  const held = new Set(['ok', 'unc', 'miss', 'dup1', 'dup2', 'bad']);
  const res = classifyKpiExceptions(library, held, '2026-11', (k) => ({
    ids: k.responsibleDepartmentText ? [k.responsibleDepartmentText] : [],
    names: k.responsibleDepartmentText ? [k.responsibleDepartmentText] : [],
  }));
  const byId = new Map(res.rows.map((r) => [r.kpiId, r]));

  it('checks live definitions only', () => {
    expect(res.liveKpis).toBe(8);
    expect(byId.has('off')).toBe(false);
    expect(byId.has('rej')).toBe(false);
  });

  it('a clean, held KPI is not listed', () => {
    expect(byId.has('ok')).toBe(false);
  });

  it('flags each exception on the right KPI', () => {
    expect(byId.get('unc')!.exceptions).toEqual(['UNCLASSIFIED']);
    expect(byId.get('miss')!.exceptions).toEqual(['MISSING_FIELDS']);
    expect(byId.get('miss')!.missingFields).toEqual(['Description', 'Form of submission']);
    expect(byId.get('free')!.exceptions).toEqual(['NOT_ASSIGNED']);
    expect(byId.get('bad')!.exceptions).toEqual(['INVALID_TARGET']);
    expect(byId.get('bad')!.direction).toBe('Lower is better');
  });

  it('a pending proposal is never "not assigned" - it cannot be due yet', () => {
    expect(byId.has('pend')).toBe(false);
  });

  it('duplicates point at each other with their departments', () => {
    expect(byId.get('dup1')!.exceptions).toEqual(['POTENTIAL_DUPLICATE']);
    expect(byId.get('dup1')!.duplicates).toEqual([{ kpiId: 'dup2', kpiCode: 'K6', kpiName: 'waste', departmentNames: ['Bakery'] }]);
    expect(byId.get('dup2')!.duplicates.map((d) => d.kpiCode)).toEqual(['K5']);
    expect(res.duplicateGroups).toBe(1);
  });

  it('counts match the rows', () => {
    expect(res.counts).toEqual({ UNCLASSIFIED: 1, MISSING_FIELDS: 1, NOT_ASSIGNED: 1, POTENTIAL_DUPLICATE: 2, INVALID_TARGET: 1 });
    expect(res.month).toBe('2026-11');
  });

  it('result is plain JSON', () => {
    expect(JSON.parse(JSON.stringify(res))).toEqual(res);
  });
});
