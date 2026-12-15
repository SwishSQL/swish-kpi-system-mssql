import { describe, it, expect } from 'vitest';
import { makeDeptResolver, normalizeDeptLabel } from '@/lib/kpiDepartments';

const DEPTS = [
  'Admin', 'BBT Brand Management', 'Business Excellence', 'Business Performance & Analytics', 'Cost Control', 'CPU',
  'CPU - Bakery', 'Customer Experience', 'Digital Commerce', 'ERMG Brand Management', 'Finance & Accounts',
  'Growth Marketing', 'HR', 'Information Systems & Technology', 'PP,CP,JC,SLC Brand Management', 'Procurement',
  'Property Leasing & Development', 'Research & Development', 'Transformation Department', 'Warehouse & Logistics',
  'Yelo Brand Management',
].map((name) => ({ id: name, name }));

const resolve = makeDeptResolver(DEPTS);
const names = (text: string, linked: string | null = null) => resolve({ responsibleDepartmentId: linked, responsibleDepartmentText: text }).ids;

describe('normalizeDeptLabel', () => {
  it('ignores case, punctuation, brackets and a scorecard/department tail', () => {
    expect(normalizeDeptLabel('Admin. Scorecard')).toBe('admin');
    expect(normalizeDeptLabel('Warehouse & Logistics')).toBe('warehouse and logistics');
    expect(normalizeDeptLabel('CPU — Bakery (SWISH Commissary)')).toBe('cpu bakery');
    expect(normalizeDeptLabel('Transformation Department')).toBe('transformation');
  });
});

describe('KPI department resolution', () => {
  it('folds every spelling of one department into that department', () => {
    for (const t of ['HR', 'Human Resources', 'HR Scorecard']) expect(names(t)).toEqual(['HR']);
    for (const t of ['IT', 'IT Support', 'Information & System Technology', 'Information Systems & Technolog'])
      expect(names(t)).toEqual(['Information Systems & Technology']);
    for (const t of ['Warehouse', 'Logistics', 'Warehouse / Logistics', 'Warehouse & Logistics – Picking', 'Warehouse Operations'])
      expect(names(t)).toEqual(['Warehouse & Logistics']);
    expect(names('Admin. Scorecard')).toEqual(['Admin']);
    expect(names('Administration – Government Affairs')).toEqual(['Admin']);
    expect(names('Bus. Performance & Analytics')).toEqual(['Business Performance & Analytics']);
    expect(names('Integrated Business Excellence')).toEqual(['Business Excellence']);
  });

  it('splits a shared label into each department it names', () => {
    expect(names('HR / Finance')).toEqual(['HR', 'Finance & Accounts']);
    expect(names('Central Kitchen / HR')).toEqual(['CPU', 'HR']);
    expect(names('IT / HR / Operations')).toEqual(['Information Systems & Technology', 'HR']);
    expect(names('Finance / Accounting / Data Analysis')).toEqual(['Finance & Accounts']);
  });

  it('keeps department names that contain separators whole', () => {
    expect(names('PP,CP,JC,SLC Brand Management')).toEqual(['PP,CP,JC,SLC Brand Management']);
    expect(names('CPU - Bakery')).toEqual(['CPU - Bakery']);
    expect(names('CPU — Bakery (SWISH Commissary) | Yelo Factory — All Group Positions — Commi-1 / Pizza Maker')).toEqual([
      'CPU - Bakery',
    ]);
  });

  it('lets a linked department win over the text', () => {
    const r = resolve({ responsibleDepartmentId: 'Finance & Accounts', responsibleDepartmentText: 'CPU' });
    expect(r).toEqual({ ids: ['Finance & Accounts'], source: 'linked' });
  });

  it('leaves what it cannot place as no department', () => {
    expect(resolve({ responsibleDepartmentId: null, responsibleDepartmentText: 'Quality / Compliance' })).toEqual({ ids: [], source: 'none' });
    expect(names('')).toEqual([]);
  });
});
