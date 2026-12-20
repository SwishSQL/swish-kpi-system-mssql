/**
 * Import preparation: turns the SHORT input sheets (new employees, new KPI
 * definitions, KPI assignments) into the CANONICAL CSV the existing importer
 * (src/lib/importer.ts) already reads. Pure and read-only - nothing here talks
 * to the database or calls the importer. The caller passes in reference data
 * fetched from GET /api/imports/prep-lookups; the person then uploads the
 * prepared file through the existing Import Data screen, which keeps its own
 * validation, permissions and write path unchanged.
 *
 * Rules that come straight from the importer's contract (read, not assumed):
 *  - Employees: an existing Employee ID or email would be UPDATED (even in
 *    "insert" mode the profile is rewritten), so this sheet only accepts new
 *    people. A blank Active means active in the importer, so "Yes" is written
 *    explicitly. Position is left blank: the nightly Menaitech sync fills it.
 *  - KPI Library: "KPI Code" is required and the CSV importer never numbers a
 *    KPI, and updating an existing code overwrites every blank column. So only
 *    NEW codes typed by the person are accepted; nothing is generated here.
 *  - Assignments: the importer needs Emp. ID, KPI Code, Weight and Target.
 *    Everything else is looked up by exact Employee ID / KPI Code. A blank
 *    Threshold is set to the target by the importer; a Project Reference is
 *    rejected unless the KPI's pillar is Operating System Maturity.
 *  - Identifiers stay text: the importer reads CSV through SheetJS, which turns
 *    "00123" into 123 and "2026-01" into a date. Such cells are written as
 *    ="00123", which SheetJS (and Excel) read back as the exact text.
 */
import { parsePillar, pillarLabel } from './companies';
import { validateManagerAssignment, type HNode } from './hierarchy';

export type PrepType = 'employees' | 'kpi_library' | 'assignments';

/** The canonical headers - identical to GET /api/imports/template. */
export const CANONICAL_HEADERS: Record<PrepType, readonly string[]> = {
  employees: ['Employee ID', 'Full Name', 'Work Email', 'Department', 'Position', 'Direct Manager', 'Date of Hiring', 'Active'],
  kpi_library: [
    'KPI Code', 'KPI Name', 'Description', 'Calculation Method', 'Variance Indicator', 'Matrix',
    'Target', 'Threshold', 'Weight', 'Frequency', 'Responsible Department', 'Form of Submission', 'Strategic Pillar',
  ],
  assignments: [
    'Emp. ID', 'Emp. Name', 'Department', 'Position', 'Date of Hiring', 'Perspective', 'KPI Code', 'KPI Name',
    'Variance Indicator', 'Matrix', 'Weight', 'Frequency', 'Target', 'Threshold', 'Form of Submission', 'Project Reference',
  ],
};

/**
 * How each canonical column is written: `id` always as ="text", `text` as
 * ="text" only when SheetJS would otherwise turn it into a number, date or
 * formula, `raw` as is (numbers, ISO dates, Yes, U/D, UNIT/TIME/PERCENTAGE).
 */
type CellKind = 'id' | 'text' | 'raw';
const CELL_KINDS: Record<PrepType, CellKind[]> = {
  employees: ['id', 'text', 'text', 'text', 'text', 'id', 'raw', 'raw'],
  kpi_library: ['id', 'text', 'text', 'text', 'raw', 'raw', 'text', 'text', 'raw', 'text', 'text', 'text', 'raw'],
  assignments: ['id', 'text', 'text', 'text', 'raw', 'text', 'id', 'text', 'raw', 'raw', 'raw', 'text', 'raw', 'raw', 'text', 'text'],
};

interface ShortColumn {
  field: string;
  header: string;
  synonyms: string[];
  required: boolean;
}

/**
 * The short sheets. The KPI sheet keeps "KPI Code": the CSV importer requires
 * it and has no automatic numbering (only the KPI Library screen has one).
 */
export const SHORT_COLUMNS: Record<PrepType, ShortColumn[]> = {
  employees: [
    { field: 'employeeId', header: 'Employee ID', synonyms: ['employee id', 'emp. id', 'emp id'], required: true },
    { field: 'fullName', header: 'Full Name', synonyms: ['full name', 'employee name', 'emp. name', 'name'], required: true },
    { field: 'email', header: 'Work Email', synonyms: ['work email', 'email', 'e-mail'], required: false },
    { field: 'department', header: 'Department', synonyms: ['department', 'dept'], required: false },
    { field: 'directManager', header: 'Direct Manager', synonyms: ['direct manager', 'line manager', 'manager'], required: false },
    { field: 'dateOfHiring', header: 'Date of Hiring', synonyms: ['date of hiring', 'hire date', 'hiring date'], required: false },
  ],
  kpi_library: [
    { field: 'kpiCode', header: 'KPI Code', synonyms: ['kpi code', 'code'], required: false },
    { field: 'kpiName', header: 'KPI Name', synonyms: ['kpi name', 'name'], required: true },
    { field: 'description', header: 'Description', synonyms: ['description'], required: false },
    { field: 'calculationMethod', header: 'Calculation Method', synonyms: ['calculation method', 'calculation'], required: false },
    { field: 'variance', header: 'Variance Indicator', synonyms: ['variance indicator', 'variance', 'direction'], required: false },
    { field: 'matrix', header: 'Matrix', synonyms: ['matrix'], required: false },
    { field: 'target', header: 'Target', synonyms: ['target'], required: false },
    { field: 'threshold', header: 'Threshold', synonyms: ['threshold'], required: false },
    { field: 'frequency', header: 'Frequency', synonyms: ['frequency'], required: false },
    { field: 'responsibleDept', header: 'Responsible Department', synonyms: ['responsible department', 'responsible dept'], required: false },
    { field: 'formOfSubmission', header: 'Form of Submission', synonyms: ['form of submission'], required: false },
    { field: 'strategicPillar', header: 'Strategic Pillar', synonyms: ['strategic pillar', 'pillar'], required: false },
  ],
  assignments: [
    { field: 'employeeId', header: 'Emp. ID', synonyms: ['emp. id', 'emp id', 'employee id'], required: true },
    { field: 'kpiCode', header: 'KPI Code', synonyms: ['kpi code'], required: true },
    { field: 'weight', header: 'Weight', synonyms: ['weight'], required: true },
    { field: 'frequency', header: 'Frequency', synonyms: ['frequency'], required: false },
    { field: 'target', header: 'Target', synonyms: ['target'], required: true },
    { field: 'threshold', header: 'Threshold', synonyms: ['threshold'], required: false },
    { field: 'projectReference', header: 'Project Reference', synonyms: ['project reference', 'project'], required: false },
  ],
};

// ------------------------------------------------------------ reference data

export interface EmployeeLookups {
  employees: { employeeId: string; fullName: string; isActive: boolean }[];
  /** Employee IDs held by login accounts (User.employeeId). */
  userEmployeeIds: string[];
  /** Login emails, lower-cased. */
  emails: string[];
  departments: { name: string; isActive: boolean }[];
}

export interface KpiLibraryLookups {
  kpiCodes: string[];
  departments: { name: string; isActive: boolean }[];
}

export interface AssignmentLookups {
  year: number;
  employees: {
    employeeId: string;
    fullName: string;
    isActive: boolean;
    department: string | null;
    position: string | null;
    /** YYYY-MM-DD, as the native "current data" template writes it. */
    dateOfHiring: string | null;
    perspective: string | null;
  }[];
  kpis: {
    kpiCode: string;
    kpiName: string;
    isActive: boolean;
    approvalStatus: string;
    varianceIndicator: string;
    matrixType: string;
    frequency: string;
    formOfSubmission: string;
    strategicPillar: string | null;
  }[];
  /** Active assignments of `year` (what the importer would update). */
  existing: { employeeId: string; kpiCode: string; weight: number }[];
}

// -------------------------------------------------------------------- results

export interface PrepIssue {
  /** Row number as in the person's sheet: the header is row 1. 0 = whole sheet. */
  row: number;
  severity: 'error' | 'warning' | 'info';
  column?: string;
  message: string;
}

export interface PrepResult {
  type: PrepType;
  headers: readonly string[];
  /** Canonical rows (plain values), only for rows without errors. */
  rows: string[][];
  /** The source row number of each canonical row. */
  sourceRows: number[];
  issues: PrepIssue[];
  /** Data rows read (blank rows skipped). */
  read: number;
  ready: number;
  blocked: number;
}

// ------------------------------------------------------------------ helpers

const normHeader = (s: string) => s.replace(/^\uFEFF/, '').replace(/\*/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
const normName = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const lower = (s: string) => s.trim().toLowerCase();

/** Parses CSV / TSV text (RFC 4180 quoting). The delimiter is detected from the first line. */
export function parseDelimited(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const firstLine = src.split(/\r?\n/, 1)[0] ?? '';
  const delim = firstLine.includes('\t') ? '\t' : !firstLine.includes(',') && firstLine.includes(';') ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  while (rows.length && rows[rows.length - 1].every((c) => c.trim() === '')) rows.pop();
  return rows;
}

/** Exactly the importer's isPercentMatrix (kept here so this module stays client-safe). */
export function isPercentMatrix(matrix: string): boolean {
  return /%/.test(matrix) || /score\s*\/\s*100/i.test(matrix);
}

/** Exactly the importer's looksLikeFractionPercent. */
export function looksLikeFractionPercent(target: number, threshold: number | null): boolean {
  const bounds = [target, threshold].filter((v): v is number => v !== null && v !== undefined);
  if (bounds.length === 0) return false;
  return bounds.every((v) => v > 0 && v <= 1) && bounds.some((v) => v < 1);
}

const asPercent = (v: number) => Math.round(v * 10000) / 100;

/**
 * What the importer does to a target / threshold pair before storing it: with
 * a percentage Matrix cell (isPercentMatrix - note the word "PERCENTAGE" is not
 * one) or a pair that looks like fractions, any bound in (0, 1] is scaled to
 * points. Returns the values it would store and messages describing it.
 */
export function importerBounds(matrixCell: string, target: number, threshold: number | null, percentKpi: boolean) {
  const notes: { column: 'Target' | 'Threshold'; message: string }[] = [];
  let t = target;
  let th = threshold;
  if (isPercentMatrix(matrixCell) || looksLikeFractionPercent(t, th)) {
    if (t > 0 && t <= 1) { notes.push({ column: 'Target', message: `The importer reads target ${t} as ${asPercent(t)}%.` }); t = asPercent(t); }
    if (th !== null && th > 0 && th <= 1) { notes.push({ column: 'Threshold', message: `The importer reads threshold ${th} as ${asPercent(th)}%.` }); th = asPercent(th); }
  } else if (percentKpi && th !== null && ((t > 0 && t < 1 && th > 1) || (th > 0 && th < 1 && t > 1))) {
    notes.push({ column: 'Threshold', message: `Target ${t} and threshold ${th} look like different scales (a fraction and points) for a Percentage KPI; the importer stores both as written.` });
  }
  return { target: t, threshold: th, notes };
}

/**
 * A plain number as typed - "25", "0.95", "-3", "90%". Thousands separators
 * and words are refused rather than interpreted. A trailing % is dropped (the
 * number is kept as typed: "90%" -> 90) and reported.
 */
export function readNumber(raw: string): { value: number; text: string; hadPercent: boolean } | null {
  const t = raw.replace(/\s+/g, '');
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(%?)$/.exec(t);
  if (!m) return null;
  const value = Number(m[1]);
  if (!Number.isFinite(value)) return null;
  return { value, text: String(value), hadPercent: m[2] === '%' };
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function ymd(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1900 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/**
 * A calendar date as YYYY-MM-DD. Accepts YYYY-MM-DD (or / .), "15-Jan-2026",
 * "15 January 2026", and day/month/year only when it cannot be read two ways
 * (15/01/2026 is the 15th of January; 05/01/2026 is refused as ambiguous).
 */
export function readDate(raw: string): { date: string | null; ambiguous: boolean } {
  const t = raw.trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(t);
  if (m) return { date: ymd(Number(m[1]), Number(m[2]), Number(m[3])), ambiguous: false };
  m = /^(\d{1,2})[-\s/.]([A-Za-z]{3,9})[-\s/.,]*(\d{4})$/.exec(t);
  if (m) {
    const mon = MONTHS[m[2].slice(0, 3).toLowerCase()];
    return { date: mon ? ymd(Number(m[3]), mon, Number(m[1])) : null, ambiguous: false };
  }
  m = /^([A-Za-z]{3,9})[-\s/.](\d{1,2})[-\s/.,]+(\d{4})$/.exec(t);
  if (m) {
    const mon = MONTHS[m[1].slice(0, 3).toLowerCase()];
    return { date: mon ? ymd(Number(m[3]), mon, Number(m[2])) : null, ambiguous: false };
  }
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/.exec(t);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a > 12 && b <= 12) return { date: ymd(Number(m[3]), b, a), ambiguous: false };
    if (b > 12 && a <= 12) return { date: ymd(Number(m[3]), a, b), ambiguous: false };
    if (a === b) return { date: ymd(Number(m[3]), a, b), ambiguous: false };
    return { date: null, ambiguous: true };
  }
  return { date: null, ambiguous: false };
}

/** The importer's parseVariance accepts anything and falls back to U; here only clear values pass. */
export function readVariance(raw: string): 'U' | 'D' | null {
  const t = raw.trim().toUpperCase();
  if (['U', 'UP', 'HIGHER', 'HIGHER IS BETTER', 'INCREASE'].includes(t)) return 'U';
  if (['D', 'DOWN', 'LOWER', 'LOWER IS BETTER', 'DECREASE'].includes(t)) return 'D';
  return null;
}

/** Matrix words the importer stores without guessing (guessMatrixType's exact branch). */
export function readMatrix(raw: string): 'UNIT' | 'TIME' | 'PERCENTAGE' | null {
  const t = raw.trim().toUpperCase();
  if (t === 'UNIT' || t === 'TIME' || t === 'PERCENTAGE') return t;
  if (t === '%' || t === 'PERCENT') return 'PERCENTAGE';
  return null;
}

/** Owner wording that names two teams - the importer keeps it as text and links no department. */
const isSharedDepartment = (name: string) => /[\/&]|\band\b/i.test(name);

interface Sheet {
  dataRows: { row: number; get: (field: string) => string }[];
  issues: PrepIssue[];
  fatal: boolean;
}

/** Maps the short sheet's header row to fields; unknown columns are reported and ignored. */
function readSheet(type: PrepType, table: string[][]): Sheet {
  const issues: PrepIssue[] = [];
  const cols = SHORT_COLUMNS[type];
  if (table.length === 0) {
    return { dataRows: [], issues: [{ row: 0, severity: 'error', message: 'The sheet is empty: keep the header row and add one row per item.' }], fatal: true };
  }
  const headers = table[0].map(normHeader);
  const index = new Map<string, number>();
  const used = new Set<number>();
  for (const c of cols) {
    const i = headers.findIndex((h, j) => !used.has(j) && c.synonyms.includes(h));
    if (i >= 0) { index.set(c.field, i); used.add(i); }
  }
  let fatal = false;
  for (const c of cols) {
    if (index.has(c.field)) continue;
    if (c.required) {
      issues.push({ row: 1, severity: 'error', column: c.header, message: `Column "${c.header}" is missing. Download the short template and keep its header row.` });
      fatal = true;
    } else if (!(type === 'kpi_library' && c.field === 'kpiCode')) {
      issues.push({ row: 1, severity: 'warning', column: c.header, message: `Column "${c.header}" not found - treated as blank on every row.` });
    }
  }
  headers.forEach((h, j) => {
    if (h && !used.has(j)) issues.push({ row: 1, severity: 'warning', column: table[0][j], message: `Column "${table[0][j].trim()}" is not part of this short sheet and is ignored.` });
  });
  const dataRows: Sheet['dataRows'] = [];
  for (let r = 1; r < table.length; r++) {
    const cells = table[r];
    if (cells.every((c) => (c ?? '').trim() === '')) continue;
    dataRows.push({
      row: r + 1,
      get: (field) => {
        const i = index.get(field);
        return i === undefined ? '' : (cells[i] ?? '').trim();
      },
    });
  }
  if (!fatal && dataRows.length === 0) issues.push({ row: 0, severity: 'error', message: 'No data rows below the header.' });
  return { dataRows, issues, fatal };
}

function finish(type: PrepType, sheet: Sheet, issues: PrepIssue[], out: { row: number; values: string[] }[], blockedRows: Set<number>): PrepResult {
  const ready = out.filter((o) => !blockedRows.has(o.row));
  const all = [...sheet.issues, ...issues].sort((a, b) => a.row - b.row || sevRank(a.severity) - sevRank(b.severity));
  return {
    type,
    headers: CANONICAL_HEADERS[type],
    rows: ready.map((o) => o.values),
    sourceRows: ready.map((o) => o.row),
    issues: all,
    read: sheet.dataRows.length,
    ready: ready.length,
    blocked: sheet.dataRows.length - ready.length,
  };
}
const sevRank = (s: PrepIssue['severity']) => (s === 'error' ? 0 : s === 'warning' ? 1 : 2);

function exactOrCase<T>(value: string, items: T[], key: (t: T) => string): { exact: T | null; caseOnly: T | null } {
  const exact = items.find((i) => key(i) === value) ?? null;
  if (exact) return { exact, caseOnly: null };
  return { exact: null, caseOnly: items.find((i) => key(i).toLowerCase() === value.toLowerCase()) ?? null };
}

// ----------------------------------------------------------------- employees

/**
 * New employees -> canonical Employees CSV. Existing Employee IDs and emails
 * are refused (the importer would update or re-link them). Department must be
 * an existing name, exactly. Direct Manager becomes an Employee ID: an existing
 * one, one from this sheet, or a full name matching exactly one active person.
 */
export function prepareEmployees(table: string[][], lk: EmployeeLookups): PrepResult {
  const sheet = readSheet('employees', table);
  const issues: PrepIssue[] = [];
  const blocked = new Set<number>();
  if (sheet.fatal) return finish('employees', sheet, issues, [], blocked);
  const err = (row: number, column: string, message: string) => { issues.push({ row, severity: 'error', column, message }); blocked.add(row); };
  const warn = (row: number, column: string, message: string) => issues.push({ row, severity: 'warning', column, message });
  const info = (row: number, column: string, message: string) => issues.push({ row, severity: 'info', column, message });

  const takenIds = new Set([...lk.employees.map((e) => e.employeeId), ...lk.userEmployeeIds]);
  const takenIdsLower = new Map([...takenIds].map((id) => [id.toLowerCase(), id]));
  const emails = new Set(lk.emails.map(lower));
  const profileById = new Map(lk.employees.map((e) => [e.employeeId, e]));

  interface Draft { row: number; id: string; name: string; email: string; dept: string; mgrRaw: string; doh: string; mgrId: string }
  const drafts: Draft[] = [];
  const seenIds = new Map<string, number>();
  const seenEmails = new Map<string, number>();

  for (const r of sheet.dataRows) {
    const id = r.get('employeeId');
    const name = r.get('fullName');
    const emailRaw = r.get('email');
    const dept = r.get('department');
    const dohRaw = r.get('dateOfHiring');

    if (!id) err(r.row, 'Employee ID', 'Employee ID is required.');
    else if (takenIds.has(id)) err(r.row, 'Employee ID', `Employee ID ${id} already exists. This sheet is for new employees only - change existing people on the Users screen.`);
    else if (takenIdsLower.has(id.toLowerCase())) err(r.row, 'Employee ID', `Employee ID ${id} differs only in letter case from existing ${takenIdsLower.get(id.toLowerCase())}; the database treats them as the same ID.`);
    else if (seenIds.has(id.toLowerCase())) err(r.row, 'Employee ID', `Employee ID ${id} repeats row ${seenIds.get(id.toLowerCase())}.`);
    if (id && !seenIds.has(id.toLowerCase())) seenIds.set(id.toLowerCase(), r.row);

    if (!name) err(r.row, 'Full Name', 'Full Name is required.');

    let email = '';
    if (!emailRaw) {
      warn(r.row, 'Work Email', 'No work email: no login account is created. The import only accepts this row with "Allow employee profiles without email" ticked.');
    } else {
      email = lower(emailRaw);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) err(r.row, 'Work Email', `"${emailRaw}" is not a valid email address.`);
      else if (emails.has(email)) err(r.row, 'Work Email', `${email} already belongs to an account. This sheet is for new employees only.`);
      else if (seenEmails.has(email)) err(r.row, 'Work Email', `${email} repeats row ${seenEmails.get(email)}.`);
      if (!seenEmails.has(email)) seenEmails.set(email, r.row);
    }

    if (!dept) warn(r.row, 'Department', 'No department: the employee is created without one.');
    else {
      const d = exactOrCase(dept, lk.departments, (x) => x.name);
      if (d.exact) {
        if (!d.exact.isActive) warn(r.row, 'Department', `Department "${dept}" is inactive.`);
      } else if (d.caseOnly) err(r.row, 'Department', `Department "${dept}" does not match exactly - did you mean "${d.caseOnly.name}"?`);
      else err(r.row, 'Department', `"${dept}" is not an existing department. Use the exact name from the Departments screen (the import would otherwise create a new department).`);
    }

    let doh = '';
    if (!dohRaw) warn(r.row, 'Date of Hiring', 'No Date of Hiring: quarterly eligibility rules that depend on it cannot use it.');
    else {
      const d = readDate(dohRaw);
      if (d.date) doh = d.date;
      else err(r.row, 'Date of Hiring', d.ambiguous
        ? `"${dohRaw}" can be read as two dates. Write it as YYYY-MM-DD (for example 2026-01-15).`
        : `"${dohRaw}" is not a date. Write it as YYYY-MM-DD (for example 2026-01-15).`);
    }

    drafts.push({ row: r.row, id, name, email, dept, mgrRaw: r.get('directManager'), doh, mgrId: '' });
  }

  // Direct managers: an existing Employee ID, a new one from this sheet, or a
  // full name that names exactly one active person (existing or new).
  // Rows that would create someone new (an ID already taken is refused above).
  const isNew = (d: Draft) => !!d.id && !takenIds.has(d.id) && !takenIdsLower.has(d.id.toLowerCase());
  const newById = new Map<string, Draft>();
  for (const d of drafts) if (isNew(d) && !newById.has(d.id)) newById.set(d.id, d);
  const people = [
    ...lk.employees.filter((e) => e.isActive).map((e) => ({ id: e.employeeId, name: e.fullName, row: 0 })),
    ...[...newById.values()].filter((d) => d.name).map((d) => ({ id: d.id, name: d.name, row: d.row })),
  ];
  for (const d of drafts) {
    const v = d.mgrRaw;
    if (!v) { info(d.row, 'Direct Manager', 'No direct manager given.'); continue; }
    if (v === d.id) { err(d.row, 'Direct Manager', 'An employee cannot report to themselves.'); continue; }
    const existing = profileById.get(v);
    if (existing) {
      if (!existing.isActive) err(d.row, 'Direct Manager', `Manager ${v} (${existing.fullName}) is inactive.`);
      else d.mgrId = v;
      continue;
    }
    if (newById.has(v)) { d.mgrId = v; continue; }
    const hits = people.filter((p) => normName(p.name) === normName(v));
    if (hits.length === 1) {
      if (hits[0].id === d.id) { err(d.row, 'Direct Manager', 'An employee cannot report to themselves.'); continue; }
      d.mgrId = hits[0].id;
      info(d.row, 'Direct Manager', `"${v}" written as Employee ID ${hits[0].id}${hits[0].row ? ` (row ${hits[0].row} of this sheet)` : ''}.`);
    } else if (hits.length > 1) {
      err(d.row, 'Direct Manager', `"${v}" matches ${hits.length} active employees (${hits.map((h) => h.id).join(', ')}). Use the manager's Employee ID.`);
    } else {
      err(d.row, 'Direct Manager', `"${v}" is not an existing Employee ID or the full name of an active employee.`);
    }
  }

  // Circular reporting among the new rows (A reports to B, B to A).
  const nodes: HNode[] = drafts.filter((d) => d.id).map((d) => ({ employeeId: d.id, directManagerEmployeeId: d.mgrId || null }));
  for (const d of drafts) {
    if (!d.mgrId || !newById.has(d.mgrId) || blocked.has(d.row)) continue;
    const problem = validateManagerAssignment(d.id, d.mgrId, nodes);
    if (problem) err(d.row, 'Direct Manager', problem);
  }

  // A manager row that cannot be imported leaves its reports without a manager.
  for (let changed = true; changed; ) {
    changed = false;
    for (const d of drafts) {
      if (blocked.has(d.row) || !d.mgrId) continue;
      const m = newById.get(d.mgrId);
      if (m && blocked.has(m.row)) {
        err(d.row, 'Direct Manager', `Manager ${d.mgrId} (row ${m.row}) has errors, so this row cannot be linked to them.`);
        changed = true;
      }
    }
  }

  const out = drafts.map((d) => ({ row: d.row, values: [d.id, d.name, d.email, d.dept, '', d.mgrId, d.doh, 'Yes'] }));
  return finish('employees', sheet, issues, out, blocked);
}

// --------------------------------------------------------------- KPI library

/**
 * New KPI definitions -> canonical KPI Library CSV. Every row needs a NEW KPI
 * Code typed by the person: the CSV importer does not number KPIs (only the
 * KPI Library screen does), so a row without one is refused with that advice.
 */
export function prepareKpiLibrary(table: string[][], lk: KpiLibraryLookups): PrepResult {
  const sheet = readSheet('kpi_library', table);
  const issues: PrepIssue[] = [];
  const blocked = new Set<number>();
  if (sheet.fatal) return finish('kpi_library', sheet, issues, [], blocked);
  const err = (row: number, column: string, message: string) => { issues.push({ row, severity: 'error', column, message }); blocked.add(row); };
  const warn = (row: number, column: string, message: string) => issues.push({ row, severity: 'warning', column, message });
  const info = (row: number, column: string, message: string) => issues.push({ row, severity: 'info', column, message });

  const codes = new Set(lk.kpiCodes);
  const codesLower = new Map(lk.kpiCodes.map((c) => [c.toLowerCase(), c]));
  const seen = new Map<string, number>();
  const out: { row: number; values: string[] }[] = [];

  for (const r of sheet.dataRows) {
    const code = r.get('kpiCode');
    const name = r.get('kpiName');
    if (!code) {
      err(r.row, 'KPI Code', 'No KPI Code. The CSV importer cannot number a new KPI - create it in the KPI Library screen (which numbers it automatically), or type a new, unused code here.');
    } else if (codes.has(code)) {
      err(r.row, 'KPI Code', `${code} already exists. This sheet only prepares NEW KPIs: an update through the importer would overwrite every blank column of ${code}. Edit it in the KPI Library screen instead.`);
    } else if (codesLower.has(code.toLowerCase())) {
      err(r.row, 'KPI Code', `${code} differs only in letter case from existing ${codesLower.get(code.toLowerCase())}; the database treats them as the same code.`);
    } else if (seen.has(code.toLowerCase())) {
      err(r.row, 'KPI Code', `${code} repeats row ${seen.get(code.toLowerCase())}.`);
    }
    if (code && !seen.has(code.toLowerCase())) seen.set(code.toLowerCase(), r.row);
    if (!name) err(r.row, 'KPI Name', 'KPI Name is required.');

    const pillarRaw = r.get('strategicPillar');
    const pillar = parsePillar(pillarRaw);
    if (!pillarRaw) err(r.row, 'Strategic Pillar', 'Strategic Pillar is required for a new KPI: Grow Profitability, Operating System Maturity or Customer Experience.');
    else if (!pillar) err(r.row, 'Strategic Pillar', `"${pillarRaw}" is not a Strategic Pillar (Grow Profitability, Operating System Maturity, Customer Experience).`);

    const varianceRaw = r.get('variance');
    let variance = '';
    if (!varianceRaw) warn(r.row, 'Variance Indicator', 'No Variance Indicator: the importer stores U (higher is better).');
    else {
      const v = readVariance(varianceRaw);
      if (v) variance = v;
      else err(r.row, 'Variance Indicator', `"${varianceRaw}" is not U (higher is better) or D (lower is better).`);
    }

    const matrixRaw = r.get('matrix');
    let matrix = '';
    if (!matrixRaw) info(r.row, 'Matrix', 'No Matrix: the importer stores Unit.');
    else {
      const m = readMatrix(matrixRaw);
      if (m) matrix = m;
      else err(r.row, 'Matrix', `"${matrixRaw}" is not a Matrix: use Unit, Time or Percentage.`);
    }

    const bound = (field: 'target' | 'threshold', label: string): { text: string; value: number | null } => {
      const raw = r.get(field);
      if (!raw) return { text: '', value: null };
      const n = readNumber(raw);
      if (n) {
        if (n.hadPercent) info(r.row, label, `"${raw}" written as ${n.text}.`);
        return { text: n.text, value: n.value };
      }
      const first = /-?\d+(?:\.\d+)?/.exec(raw);
      if (field === 'target') {
        warn(r.row, label, first
          ? `"${raw}" is kept as the target wording; the importer stores ${Number(first[0])} as the numeric default target.`
          : `"${raw}" is kept as the target wording; there is no numeric default target.`);
      } else {
        warn(r.row, label, first
          ? `"${raw}" is not a number; the importer stores ${Number(first[0])} as the default threshold.`
          : `"${raw}" is not a number; no default threshold is stored.`);
      }
      return { text: raw, value: first ? Number(first[0]) : null };
    };
    const target = bound('target', 'Target');
    const threshold = bound('threshold', 'Threshold');
    if (target.value !== null) {
      for (const x of importerBounds(matrix, target.value, threshold.value, matrix === 'PERCENTAGE').notes) {
        warn(r.row, x.column, x.message.replace('reads target', 'reads the default target').replace('reads threshold', 'reads the default threshold'));
      }
    }

    const frequency = r.get('frequency');
    if (!frequency) info(r.row, 'Frequency', 'No Frequency: the importer stores Monthly.');

    const deptRaw = r.get('responsibleDept');
    if (deptRaw && deptRaw !== '-') {
      if (isSharedDepartment(deptRaw)) info(r.row, 'Responsible Department', `"${deptRaw}" names more than one team: kept as wording, no single department is linked.`);
      else {
        const d = exactOrCase(deptRaw, lk.departments, (x) => x.name);
        if (d.exact) { if (!d.exact.isActive) warn(r.row, 'Responsible Department', `Department "${deptRaw}" is inactive.`); }
        else if (d.caseOnly) err(r.row, 'Responsible Department', `"${deptRaw}" does not match exactly - did you mean "${d.caseOnly.name}"?`);
        else err(r.row, 'Responsible Department', `"${deptRaw}" is not an existing department (the import wizard would create a new one). Use the exact name, or "-" for none.`);
      }
    }

    out.push({
      row: r.row,
      values: [
        code, name, r.get('description'), r.get('calculationMethod'), variance, matrix,
        target.text, threshold.text, '', frequency, deptRaw, r.get('formOfSubmission'),
        pillar ? pillarLabel(pillar) : '',
      ],
    });
  }
  return finish('kpi_library', sheet, issues, out, blocked);
}

// --------------------------------------------------------------- assignments

/**
 * KPI assignments -> canonical Assignments CSV. Emp. ID and KPI Code must
 * match current records exactly; name, department, position, hiring date and
 * perspective (an employee field, not the strategic pillar) come from the
 * employee, and KPI name, direction, matrix and form of submission from the
 * KPI - the same values the native "current data" template writes.
 */
export function prepareAssignments(table: string[][], lk: AssignmentLookups): PrepResult {
  const sheet = readSheet('assignments', table);
  const issues: PrepIssue[] = [];
  const blocked = new Set<number>();
  if (sheet.fatal) return finish('assignments', sheet, issues, [], blocked);
  const err = (row: number, column: string, message: string) => { issues.push({ row, severity: 'error', column, message }); blocked.add(row); };
  const warn = (row: number, column: string, message: string) => issues.push({ row, severity: 'warning', column, message });
  const info = (row: number, column: string, message: string) => issues.push({ row, severity: 'info', column, message });

  const existingKey = new Map(lk.existing.map((e) => [`${e.employeeId}|${e.kpiCode}`, e]));
  const seen = new Map<string, number>();
  const out: { row: number; values: string[] }[] = [];
  const weightsByEmployee = new Map<string, { row: number; kpiCode: string; weight: number }[]>();

  for (const r of sheet.dataRows) {
    const empId = r.get('employeeId');
    const code = r.get('kpiCode');
    const emp = empId ? exactOrCase(empId, lk.employees, (e) => e.employeeId) : null;
    const kpi = code ? exactOrCase(code, lk.kpis, (k) => k.kpiCode) : null;

    if (!empId) err(r.row, 'Emp. ID', 'Emp. ID is required.');
    else if (!emp!.exact) {
      err(r.row, 'Emp. ID', emp!.caseOnly
        ? `Employee ${empId} not found - did you mean ${emp!.caseOnly.employeeId}? IDs must match exactly.`
        : `Employee ${empId} not found. Add new people with the employee sheet first.`);
    } else if (!emp!.exact.isActive) err(r.row, 'Emp. ID', `Employee ${empId} (${emp!.exact.fullName}) is inactive.`);

    if (!code) err(r.row, 'KPI Code', 'KPI Code is required.');
    else if (!kpi!.exact) {
      err(r.row, 'KPI Code', kpi!.caseOnly
        ? `KPI ${code} not found - did you mean ${kpi!.caseOnly.kpiCode}? Codes must match exactly.`
        : `KPI ${code} is not in the KPI Library.`);
    } else if (!kpi!.exact.isActive) err(r.row, 'KPI Code', `KPI ${code} is inactive in the KPI Library.`);
    else if (kpi!.exact.approvalStatus === 'REJECTED') err(r.row, 'KPI Code', `KPI ${code} was rejected and cannot be assigned.`);
    else if (kpi!.exact.approvalStatus !== 'APPROVED') warn(r.row, 'KPI Code', `KPI ${code} is awaiting approval: no result is due for it until it is approved.`);

    if (empId && code) {
      const key = `${empId}|${code}`;
      if (seen.has(key)) err(r.row, 'KPI Code', `${empId} / ${code} repeats row ${seen.get(key)}.`);
      else seen.set(key, r.row);
    }

    const weightRaw = r.get('weight');
    const weight = readNumber(weightRaw);
    if (!weightRaw) err(r.row, 'Weight', 'Weight is required.');
    else if (!weight) err(r.row, 'Weight', `Weight "${weightRaw}" is not a number.`);
    else if (weight.value < 0) err(r.row, 'Weight', 'Weight cannot be negative.');
    else {
      if (weight.hadPercent) info(r.row, 'Weight', `"${weightRaw}" written as ${weight.text}.`);
      if (weight.value === 0) warn(r.row, 'Weight', 'Weight is 0: this KPI will not count towards the score.');
      if (weight.value > 0 && weight.value <= 1) warn(r.row, 'Weight', `The importer reads weight ${weight.value} as ${asPercent(weight.value)}%.`);
      if (weight.value > 100) warn(r.row, 'Weight', `Weight ${weight.value}% is above 100%.`);
    }

    const targetRaw = r.get('target');
    const target = readNumber(targetRaw);
    if (!targetRaw) err(r.row, 'Target', 'Target is required.');
    else if (!target) err(r.row, 'Target', `Target "${targetRaw}" is not a number.`);
    else if (target.hadPercent) info(r.row, 'Target', `"${targetRaw}" written as ${target.text}.`);

    const thresholdRaw = r.get('threshold');
    const threshold = thresholdRaw ? readNumber(thresholdRaw) : null;
    if (!thresholdRaw) warn(r.row, 'Threshold', 'No threshold: the importer sets the threshold equal to the target.');
    else if (!threshold) err(r.row, 'Threshold', `Threshold "${thresholdRaw}" is not a number.`);
    else if (threshold.hadPercent) info(r.row, 'Threshold', `"${thresholdRaw}" written as ${threshold.text}.`);

    const k = kpi?.exact ?? null;
    const e = emp?.exact ?? null;
    const matrix = k?.matrixType ?? '';

    // The importer's own percentage reading and direction check, reported ahead of time.
    if (target && (!thresholdRaw || threshold)) {
      const b = importerBounds(matrix, target.value, threshold ? threshold.value : null, matrix === 'PERCENTAGE');
      for (const x of b.notes) warn(r.row, x.column, x.message);
      const t = b.target;
      const th = b.threshold ?? t;
      if (k?.varianceIndicator === 'U' && th > t) warn(r.row, 'Threshold', `Threshold ${th} is above target ${t} for a "higher is better" KPI.`);
      if (k?.varianceIndicator === 'D' && th < t) warn(r.row, 'Threshold', `Threshold ${th} is below target ${t} for a "lower is better" KPI.`);
    }

    let frequency = r.get('frequency');
    if (!frequency && k) {
      frequency = k.frequency;
      info(r.row, 'Frequency', `No Frequency: the KPI's own frequency (${k.frequency}) is used.`);
    }

    const projectRef = r.get('projectReference');
    if (projectRef && k && k.strategicPillar !== 'OPERATING_SYSTEM_MATURITY') {
      err(r.row, 'Project Reference', `A Project Reference is only for Operating System Maturity KPIs; ${code} is ${pillarLabel(k.strategicPillar)}.`);
    }
    if (projectRef.length > 300) warn(r.row, 'Project Reference', 'The importer keeps the first 300 characters of the Project Reference.');

    if (e && k && existingKey.has(`${empId}|${code}`)) {
      warn(r.row, 'KPI Code', `${empId} already has ${code} for ${lk.year}. "Insert new + update existing" overwrites its weight, target, threshold, frequency and form of submission; "Insert new only" skips this row.`);
    }

    if (e && k && weight && !blocked.has(r.row)) {
      const list = weightsByEmployee.get(empId) ?? [];
      list.push({ row: r.row, kpiCode: code, weight: weight.value > 0 && weight.value <= 1 ? asPercent(weight.value) : weight.value });
      weightsByEmployee.set(empId, list);
    }

    out.push({
      row: r.row,
      values: [
        empId, e?.fullName ?? '', e?.department ?? '', e?.position ?? '', e?.dateOfHiring ?? '', e?.perspective ?? '',
        code, k?.kpiName ?? '', k?.varianceIndicator ?? '', matrix,
        weight ? weight.text : weightRaw, frequency, target ? target.text : targetRaw, threshold ? threshold.text : thresholdRaw,
        k?.formOfSubmission ?? '', projectRef,
      ],
    });
  }

  // Total weight per employee once this sheet is applied to the year's active assignments.
  for (const [empId, rows] of weightsByEmployee) {
    const inSheet = new Set(rows.map((x) => x.kpiCode));
    const kept = lk.existing.filter((x) => x.employeeId === empId && !inSheet.has(x.kpiCode)).reduce((s, x) => s + x.weight, 0);
    const total = Math.round((kept + rows.reduce((s, x) => s + x.weight, 0)) * 100) / 100;
    if (Math.abs(total - 100) > 0.01) {
      warn(rows[0].row, 'Weight', `Weights for ${empId} would total ${total}% (this sheet plus their other active ${lk.year} assignments), not 100%.`);
    }
  }
  return finish('assignments', sheet, issues, out, blocked);
}

export function prepare(type: PrepType, table: string[][], lookups: unknown): PrepResult {
  if (type === 'employees') return prepareEmployees(table, lookups as EmployeeLookups);
  if (type === 'kpi_library') return prepareKpiLibrary(table, lookups as KpiLibraryLookups);
  return prepareAssignments(table, lookups as AssignmentLookups);
}

// ------------------------------------------------------------------- output

/** True when SheetJS's CSV reader would turn this text into a number, date, boolean or formula. */
function needsTextGuard(s: string): boolean {
  if (s.startsWith('=')) return true;
  if (s.length > 255) return false; // long prose is never read as a number or date
  return /\d/.test(s) || /^(true|false)$/i.test(s.trim());
}

function csvField(s: string): string {
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One cell as written to the canonical CSV. */
export function canonicalCell(value: string, kind: CellKind): string {
  if (value === '') return '';
  const guarded = kind === 'id' || (kind === 'text' && needsTextGuard(value)) ? `="${value.replace(/"/g, '""')}"` : value;
  return csvField(guarded);
}

/** The canonical CSV (UTF-8 BOM, CRLF) for a preparation result's ready rows. */
export function toCanonicalCsv(result: Pick<PrepResult, 'type' | 'rows'>): string {
  const kinds = CELL_KINDS[result.type];
  const lines = [
    CANONICAL_HEADERS[result.type].map(csvField).join(','),
    ...result.rows.map((r) => r.map((v, i) => canonicalCell(v, kinds[i])).join(',')),
  ];
  return '\uFEFF' + lines.join('\r\n');
}

/** A header-only short template (UTF-8 BOM). */
export function shortTemplateCsv(type: PrepType): string {
  return '\uFEFF' + SHORT_COLUMNS[type].map((c) => c.header).join(',') + '\r\n';
}

// ------------------------------------------------------------ import history

export type ImportOutcome = 'FULL' | 'PARTIAL' | 'FAILED' | 'NOTHING' | 'RUNNING';

/**
 * How an ImportJob ended, from its recorded counts:
 *  FULL     completed, every row imported, no row errors (warnings allowed)
 *  PARTIAL  completed, some rows imported and some failed or were skipped
 *  FAILED   the sheet failed, or rows failed and none were imported
 *  NOTHING  completed with nothing imported and nothing failed (all skipped)
 *  RUNNING  not finished (or interrupted before it recorded a result)
 */
export function importOutcome(job: { status: string; totalRows: number; validRows: number; failedRows: number }): ImportOutcome {
  if (job.status === 'FAILED') return 'FAILED';
  if (job.status !== 'COMPLETED') return 'RUNNING';
  if (job.validRows === 0) return job.failedRows > 0 ? 'FAILED' : 'NOTHING';
  if (job.failedRows > 0 || job.validRows < job.totalRows) return 'PARTIAL';
  return 'FULL';
}
