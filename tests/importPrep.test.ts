import { describe, it, expect } from 'vitest';
import {
  readWorkbook,
  guessType,
  guessMapping,
  asText,
  asDate,
  asBool,
  parseWeightCell,
  parseNumericCell,
  isPercentMatrix as importerIsPercentMatrix,
  looksLikeFractionPercent as importerLooksLikeFraction,
  FIELD_DEFS,
} from '@/lib/importer';
import {
  CANONICAL_HEADERS,
  SHORT_COLUMNS,
  parseDelimited,
  prepareEmployees,
  prepareKpiLibrary,
  prepareAssignments,
  toCanonicalCsv,
  shortTemplateCsv,
  readDate,
  readNumber,
  isPercentMatrix,
  looksLikeFractionPercent,
  importerBounds,
  importOutcome,
  type EmployeeLookups,
  type KpiLibraryLookups,
  type AssignmentLookups,
  type PrepResult,
} from '@/lib/importPrep';

// All fixtures are fictional and in memory - no database, no importer run.

const EMP: EmployeeLookups = {
  employees: [
    { employeeId: '00101', fullName: 'Test Manager One', isActive: true },
    { employeeId: 'T-200', fullName: 'Shared Name', isActive: true },
    { employeeId: 'T-201', fullName: 'Shared Name', isActive: true },
    { employeeId: 'T-300', fullName: 'Former Boss', isActive: false },
  ],
  userEmployeeIds: ['00101', 'T-200', 'T-201', 'T-300', 'ACC-9'],
  emails: ['manager.one@example.test', 'taken@example.test'],
  departments: [
    { name: 'Test Dept A', isActive: true },
    { name: 'Old Dept', isActive: false },
  ],
};

/** Feeds a prepared CSV to the deployed importer's reader and returns the mapped values. */
function readBack(result: PrepResult) {
  const csv = toCanonicalCsv(result);
  const sheets = readWorkbook(Buffer.from(csv, 'utf8'));
  expect(sheets).toHaveLength(1);
  const sheet = sheets[0];
  const type = guessType(sheet.headers);
  const mapping = guessMapping(result.type, sheet.headers);
  return { sheet, type, mapping, csv };
}

const issuesFor = (r: PrepResult, row: number) => r.issues.filter((i) => i.row === row);
const errorsFor = (r: PrepResult, row: number) => issuesFor(r, row).filter((i) => i.severity === 'error');

describe('canonical headers match the importer contract', () => {
  it('maps every importer field for each canonical template, required ones included', () => {
    for (const type of ['employees', 'kpi_library', 'assignments'] as const) {
      const mapping = guessMapping(type, [...CANONICAL_HEADERS[type]]);
      for (const def of FIELD_DEFS[type]) expect(mapping[def.field], `${type}.${def.field}`).toBeTruthy();
      expect(guessType([...CANONICAL_HEADERS[type]])).toBe(type);
    }
  });
  it('short templates carry the reduced columns (KPI Code kept for new KPIs)', () => {
    expect(SHORT_COLUMNS.employees.map((c) => c.header)).toEqual(['Employee ID', 'Full Name', 'Work Email', 'Department', 'Direct Manager', 'Date of Hiring']);
    expect(SHORT_COLUMNS.assignments.map((c) => c.header)).toEqual(['Emp. ID', 'KPI Code', 'Weight', 'Frequency', 'Target', 'Threshold', 'Project Reference']);
    expect(SHORT_COLUMNS.kpi_library.map((c) => c.header)).not.toContain('Weight');
    expect(SHORT_COLUMNS.kpi_library[0].header).toBe('KPI Code');
    expect(shortTemplateCsv('employees').startsWith('\uFEFFEmployee ID,Full Name')).toBe(true);
  });
  it('mirrors the importer percentage helpers exactly', () => {
    for (const m of ['%', 'Score / 100', 'PERCENTAGE', 'Unit', '']) expect(isPercentMatrix(m)).toBe(importerIsPercentMatrix(m));
    for (const [t, th] of [[0.9, 0.8], [1, 1], [90, 80], [0.5, null], [1, null]] as [number, number | null][]) {
      expect(looksLikeFractionPercent(t, th)).toBe(importerLooksLikeFraction(t, th));
    }
  });
});

describe('importerBounds mirrors the importer scaling', () => {
  it('scales fraction pairs and %-matrix cells only', () => {
    expect(importerBounds('PERCENTAGE', 0.95, 0.9, true)).toMatchObject({ target: 95, threshold: 90 });
    expect(importerBounds('%', 1, null, true)).toMatchObject({ target: 100, threshold: null });
    expect(importerBounds('PERCENTAGE', 95, 0.9, true)).toMatchObject({ target: 95, threshold: 0.9 });
    expect(importerBounds('UNIT', 5, 7, false).notes).toEqual([]);
  });
});

describe('parsing helpers', () => {
  it('parses CSV and tab-separated paste with quotes', () => {
    expect(parseDelimited('\uFEFFA,B\r\n"x, y","q""t"\r\n\r\n')).toEqual([['A', 'B'], ['x, y', 'q"t']]);
    expect(parseDelimited('A\tB\n1\t2')).toEqual([['A', 'B'], ['1', '2']]);
  });
  it('reads dates only when they cannot be read two ways', () => {
    expect(readDate('2026-01-15').date).toBe('2026-01-15');
    expect(readDate('15/01/2026').date).toBe('2026-01-15');
    expect(readDate('1/15/2026').date).toBe('2026-01-15');
    expect(readDate('15-Jan-2026').date).toBe('2026-01-15');
    expect(readDate('05/01/2026')).toEqual({ date: null, ambiguous: true });
    expect(readDate('2026-02-30').date).toBeNull();
  });
  it('reads plain numbers, drops a trailing % and refuses words', () => {
    expect(readNumber('25')).toEqual({ value: 25, text: '25', hadPercent: false });
    expect(readNumber('90%')).toEqual({ value: 90, text: '90', hadPercent: true });
    expect(readNumber('6h')).toBeNull();
    expect(readNumber('1,000')).toBeNull();
  });
});

describe('employees: new people only', () => {
  const sheet = [
    ['Employee ID', 'Full Name', 'Work Email', 'Department', 'Direct Manager', 'Date of Hiring'],
    ['00777', 'New Person', 'New.Person@Example.test', 'Test Dept A', '00101', '2026-01-15'], // 2 ok, leading zeros
    ['00101', 'Dup Existing', 'x@example.test', 'Test Dept A', '', ''], // 3 existing ID
    ['N-1', 'Taken Mail', 'TAKEN@example.test', 'Test Dept A', '', ''], // 4 existing email
    ['N-2', 'Bad Dept', 'n2@example.test', 'test dept a', '', ''], // 5 dept case mismatch
    ['N-3', 'By Name', 'n3@example.test', 'Test Dept A', 'test  manager one', '15/01/2026'], // 6 name -> ID
    ['N-4', 'Ambiguous', 'n4@example.test', 'Test Dept A', 'Shared Name', ''], // 7 ambiguous name
    ['N-5', 'Inactive Boss', 'n5@example.test', 'Test Dept A', 'T-300', ''], // 8 inactive manager
    ['N-6', 'Reports To New', 'n6@example.test', 'Test Dept A', '00777', ''], // 9 manager from this sheet
    ['N-7', 'Cycle A', 'n7@example.test', 'Test Dept A', 'N-8', ''], // 10 cycle
    ['N-8', 'Cycle B', 'n8@example.test', 'Test Dept A', 'N-7', ''], // 11 cycle
    ['N-9', 'Reports To Blocked', 'n9@example.test', 'Test Dept A', 'N-2', ''], // 12 manager row blocked
    ['acc-9', 'Case Only', '', 'Test Dept A', '', ''], // 13 ID differs only in case from an account
    ['N-10', 'Bad Date', 'n10@example.test', 'Unknown Dept', '', '05/01/2026'], // 14 unknown dept + ambiguous date
    ['', '', '', '', '', ''], // blank, skipped
  ];
  const r = prepareEmployees(sheet, EMP);

  it('lets new, fully resolved rows through and blocks the rest by source row', () => {
    expect(r.read).toBe(13);
    expect(r.sourceRows).toEqual([2, 6, 9]);
    expect(r.ready).toBe(3);
    expect(r.blocked).toBe(10);
    expect(errorsFor(r, 3)[0].message).toContain('already exists');
    expect(errorsFor(r, 4)[0].message).toContain('already belongs to an account');
    expect(errorsFor(r, 5)[0].message).toContain('did you mean "Test Dept A"');
    expect(errorsFor(r, 7)[0].message).toContain('matches 2 active employees');
    expect(errorsFor(r, 8)[0].message).toContain('inactive');
    expect(errorsFor(r, 10)[0].message).toContain('Circular');
    expect(errorsFor(r, 11)[0].message).toContain('Circular');
    expect(errorsFor(r, 12)[0].message).toContain('row 5');
    expect(errorsFor(r, 13)[0].message).toContain('letter case');
    expect(errorsFor(r, 14).map((e) => e.column)).toEqual(['Department', 'Date of Hiring']);
  });

  it('writes the manager as an Employee ID, Position blank and Active = Yes', () => {
    expect(r.rows[0]).toEqual(['00777', 'New Person', 'new.person@example.test', 'Test Dept A', '', '00101', '2026-01-15', 'Yes']);
    expect(r.rows[1][5]).toBe('00101');
    expect(r.rows[1][6]).toBe('2026-01-15');
    expect(issuesFor(r, 6).some((i) => i.severity === 'info' && i.message.includes('Employee ID 00101'))).toBe(true);
    expect(r.rows[2][5]).toBe('00777');
  });

  it('round-trips through the deployed importer reader with IDs kept as text', () => {
    const { sheet: s, type, mapping } = readBack(r);
    expect(type).toBe('employees');
    expect(s.rows).toHaveLength(3);
    const first = s.rows[0];
    expect(asText(first[mapping.employeeId])).toBe('00777');
    expect(asText(first[mapping.directManager])).toBe('00101');
    expect(asText(first[mapping.email])).toBe('new.person@example.test');
    expect(asText(first[mapping.department])).toBe('Test Dept A');
    expect(asText(first[mapping.position])).toBe('');
    expect(asDate(first[mapping.dateOfHiring])?.toISOString().slice(0, 10)).toBe('2026-01-15');
    expect(asBool(first[mapping.active], false)).toBe(true);
    expect(asText(s.rows[2][mapping.directManager])).toBe('00777');
  });

  it('refuses a sheet without its required columns', () => {
    const bad = prepareEmployees([['Full Name'], ['Someone']], EMP);
    expect(bad.ready).toBe(0);
    expect(bad.issues.some((i) => i.severity === 'error' && i.column === 'Employee ID')).toBe(true);
  });
});

describe('KPI library: new codes only, never generated', () => {
  const LK: KpiLibraryLookups = { kpiCodes: ['KPI001', 'KPI002'], departments: [{ name: 'Test Dept A', isActive: true }] };
  const header = ['KPI Code', 'KPI Name', 'Description', 'Calculation Method', 'Variance Indicator', 'Matrix', 'Target', 'Threshold', 'Frequency', 'Responsible Department', 'Form of Submission', 'Strategic Pillar'];
  const sheet = [
    header,
    ['T-0007', 'New Metric', 'Counts things', 'a / b', 'D', 'Percentage', '95%', '0.9', '', 'Test Dept A', 'Report 2026-01', 'customer experience'], // 2 ok
    ['', 'No Code', '', '', 'U', 'Unit', '10', '8', 'Monthly', '', '', 'Grow Profitability'], // 3 no code
    ['KPI001', 'Existing', '', '', 'U', 'Unit', '10', '8', '', '', '', 'Grow Profitability'], // 4 existing
    ['kpi002', 'Case', '', '', 'U', 'Unit', '10', '8', '', '', '', 'Grow Profitability'], // 5 case-only
    ['T-0008', 'No Pillar', '', '', 'U', 'Unit', '10', '8', '', '', '', ''], // 6 pillar required
    ['T-0009', 'Bad Direction', '', '', 'sideways', 'Bananas', '10', '8', '', 'Nowhere', '', 'Grow Profitability'], // 7 bad values
    ['T-0007', 'Repeat', '', '', 'U', 'Unit', '1', '1', '', '', '', 'Grow Profitability'], // 8 repeat in sheet
    ['00123', 'Shared Owner', '', '', '', '', '>=95% accuracy', '', '', 'Finance / HR', '', 'Operating System Maturity'], // 9 ok
  ];
  const r = prepareKpiLibrary(sheet, LK);

  it('keeps only rows with a new, unused code and a pillar', () => {
    expect(r.sourceRows).toEqual([2, 9]);
    expect(errorsFor(r, 3)[0].message).toContain('KPI Library screen');
    expect(errorsFor(r, 4)[0].message).toContain('already exists');
    expect(errorsFor(r, 5)[0].message).toContain('letter case');
    expect(errorsFor(r, 6)[0].column).toBe('Strategic Pillar');
    expect(errorsFor(r, 7).map((e) => e.column)).toEqual(['Variance Indicator', 'Matrix', 'Responsible Department']);
    expect(errorsFor(r, 8)[0].message).toContain('repeats row 2');
  });

  it('writes the canonical 13 columns with Weight blank and the pillar label', () => {
    expect(r.rows[0]).toEqual(['T-0007', 'New Metric', 'Counts things', 'a / b', 'D', 'PERCENTAGE', '95', '0.9', '', '', 'Test Dept A', 'Report 2026-01', 'Customer Experience']);
    // "PERCENTAGE" is not a percentage Matrix to the importer and 95 / 0.9 is not a fraction pair,
    // so nothing is scaled - the mismatch is reported instead of a scaling that would not happen.
    expect(issuesFor(r, 2).some((i) => i.message.includes('reads the default'))).toBe(false);
    expect(issuesFor(r, 2).some((i) => i.message.includes('different scales'))).toBe(true);
    expect(r.rows[1][6]).toBe('>=95% accuracy');
  });

  it('round-trips through the deployed importer reader', () => {
    const { sheet: s, type, mapping } = readBack(r);
    expect(type).toBe('kpi_library');
    expect(asText(s.rows[0][mapping.kpiCode])).toBe('T-0007');
    expect(asText(s.rows[1][mapping.kpiCode])).toBe('00123');
    expect(asText(s.rows[0][mapping.formOfSubmission])).toBe('Report 2026-01');
    expect(asText(s.rows[0][mapping.strategicPillar])).toBe('Customer Experience');
    expect(asText(s.rows[0][mapping.matrix])).toBe('PERCENTAGE');
    expect(parseNumericCell(s.rows[0][mapping.target]).value).toBe(95);
    expect(asText(s.rows[1][mapping.target])).toBe('>=95% accuracy');
    expect(asText(s.rows[0][mapping.weight])).toBe('');
  });
});

describe('assignments: exact Employee ID and KPI Code lookups', () => {
  const LK: AssignmentLookups = {
    year: 2026,
    employees: [
      { employeeId: '00042', fullName: 'Test Employee', isActive: true, department: 'Test Dept A', position: 'Analyst', dateOfHiring: '2025-03-01', perspective: 'Operational' },
      { employeeId: 'GONE-1', fullName: 'Left Already', isActive: false, department: null, position: null, dateOfHiring: null, perspective: null },
    ],
    kpis: [
      { kpiCode: 'KPI010', kpiName: 'Accuracy', isActive: true, approvalStatus: 'APPROVED', varianceIndicator: 'U', matrixType: 'PERCENTAGE', frequency: 'Quarterly', formOfSubmission: 'Report', strategicPillar: null },
      { kpiCode: 'KPI020', kpiName: 'Project delivery', isActive: true, approvalStatus: 'APPROVED', varianceIndicator: 'D', matrixType: 'TIME', frequency: 'Monthly', formOfSubmission: 'Plan', strategicPillar: 'OPERATING_SYSTEM_MATURITY' },
      { kpiCode: 'KPI030', kpiName: 'Retired', isActive: false, approvalStatus: 'APPROVED', varianceIndicator: 'U', matrixType: 'UNIT', frequency: 'Monthly', formOfSubmission: '', strategicPillar: null },
    ],
    existing: [{ employeeId: '00042', kpiCode: 'KPI099', weight: 40 }],
  };
  const header = ['Emp. ID', 'KPI Code', 'Weight', 'Frequency', 'Target', 'Threshold', 'Project Reference'];
  const sheet = [
    header,
    ['00042', 'KPI010', '30', '', '0.95', '', ''], // 2 ok: frequency from KPI, threshold blank warning, fraction warning
    ['00042', 'KPI020', '30%', 'Monthly', '5', '7', 'PRJ-2026-01'], // 3 ok with project ref
    ['00042', 'KPI010', '10', '', '90', '80', 'PRJ-X'], // 4 repeat + project ref on a non-OSM KPI
    ['42', 'KPI010', '10', '', '90', '80', ''], // 5 unknown employee (no zero padding is guessed)
    ['GONE-1', 'kpi010', '10', '', '90', '80', ''], // 6 inactive employee + case-only KPI
    ['00042', 'KPI030', '', '', 'abc', '', ''], // 7 inactive KPI, missing weight, bad target
  ];
  const r = prepareAssignments(sheet, LK);

  it('blocks unknown, inactive, repeated and invalid rows', () => {
    expect(r.sourceRows).toEqual([2, 3]);
    expect(errorsFor(r, 4).map((e) => e.column)).toEqual(['KPI Code', 'Project Reference']);
    expect(errorsFor(r, 5)[0].message).toContain('Employee 42 not found');
    expect(errorsFor(r, 6).map((e) => e.message).join(' ')).toContain('inactive');
    expect(errorsFor(r, 6).map((e) => e.message).join(' ')).toContain('did you mean KPI010');
    expect(errorsFor(r, 7).map((e) => e.column)).toEqual(['KPI Code', 'Weight', 'Target']);
  });

  it('fills the 16 canonical columns from the current records', () => {
    expect(r.rows[0]).toEqual(['00042', 'Test Employee', 'Test Dept A', 'Analyst', '2025-03-01', 'Operational', 'KPI010', 'Accuracy', 'U', 'PERCENTAGE', '30', 'Quarterly', '0.95', '', 'Report', '']);
    expect(r.rows[1][10]).toBe('30');
    expect(r.rows[1][15]).toBe('PRJ-2026-01');
    const w2 = issuesFor(r, 2).map((i) => i.message).join(' | ');
    expect(w2).toContain('threshold equal to the target');
    expect(w2).toContain('reads target 0.95 as 95%');
    expect(w2).toContain("KPI's own frequency (Quarterly)");
    // 30 + 30 in the sheet plus the 40 already assigned = 100: no weight warning.
    expect(r.issues.some((i) => i.message.includes('would total'))).toBe(false);
  });

  it('round-trips through the deployed importer reader and its numeric parsers', () => {
    const { sheet: s, type, mapping } = readBack(r);
    expect(type).toBe('assignments');
    const [a, b] = s.rows;
    expect(asText(a[mapping.employeeId])).toBe('00042');
    expect(asText(a[mapping.kpiCode])).toBe('KPI010');
    expect(asText(a[mapping.variance])).toBe('U');
    expect(asText(a[mapping.perspective])).toBe('Operational');
    expect(parseWeightCell(a[mapping.weight]).value).toBe(30);
    expect(parseNumericCell(a[mapping.target]).value).toBe(0.95);
    expect(parseNumericCell(a[mapping.threshold]).value).toBeNull();
    expect(asText(a[mapping.frequency])).toBe('Quarterly');
    expect(asText(b[mapping.projectReference])).toBe('PRJ-2026-01');
    expect(parseNumericCell(b[mapping.threshold]).value).toBe(7);
  });

  it('warns when the weights would not total 100', () => {
    const r2 = prepareAssignments([header, ['00042', 'KPI010', '50', '', '90', '80', '']], LK);
    expect(r2.ready).toBe(1);
    expect(r2.issues.some((i) => i.severity === 'warning' && i.message.includes('would total 90%'))).toBe(true);
  });
});

describe('canonical cells survive the importer reader', () => {
  it('keeps text that SheetJS would otherwise turn into numbers, dates or formulas', () => {
    const tricky = ['000123', '1E3', '2026-01', 'May 2026', '=SUM(A1)', 'a, "quoted" b', 'TRUE', '(12)'];
    const result = { type: 'employees' as const, rows: tricky.map((t) => [t, t, '', '', '', '', '', 'Yes']) };
    const sheets = readWorkbook(Buffer.from(toCanonicalCsv(result), 'utf8'));
    const mapping = guessMapping('employees', sheets[0].headers);
    sheets[0].rows.forEach((row, i) => {
      expect(asText(row[mapping.employeeId])).toBe(tricky[i]);
      expect(asText(row[mapping.fullName])).toBe(tricky[i]);
    });
  });
});

describe('import history outcome', () => {
  it('distinguishes full, partial, failed and nothing-imported jobs from recorded counts', () => {
    expect(importOutcome({ status: 'COMPLETED', totalRows: 10, validRows: 10, failedRows: 0 })).toBe('FULL');
    expect(importOutcome({ status: 'COMPLETED', totalRows: 10, validRows: 7, failedRows: 3 })).toBe('PARTIAL');
    expect(importOutcome({ status: 'COMPLETED', totalRows: 10, validRows: 7, failedRows: 0 })).toBe('PARTIAL');
    expect(importOutcome({ status: 'COMPLETED', totalRows: 10, validRows: 10, failedRows: 1 })).toBe('PARTIAL');
    expect(importOutcome({ status: 'COMPLETED', totalRows: 10, validRows: 0, failedRows: 10 })).toBe('FAILED');
    expect(importOutcome({ status: 'FAILED', totalRows: 10, validRows: 0, failedRows: 0 })).toBe('FAILED');
    expect(importOutcome({ status: 'COMPLETED', totalRows: 4, validRows: 0, failedRows: 0 })).toBe('NOTHING');
    expect(importOutcome({ status: 'RUNNING', totalRows: 4, validRows: 0, failedRows: 0 })).toBe('RUNNING');
  });
});
