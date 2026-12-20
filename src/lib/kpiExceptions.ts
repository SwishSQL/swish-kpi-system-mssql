import type { Prisma } from '@prisma/client';
import { db } from './db';
import { applicableAssignmentWhere, parseMonthKey } from './submissions';
import { makeDeptResolver, type DeptRef } from './kpiDepartments';
import { pillarLabel } from './companies';

/**
 * Read-only review checks over the KPI Library: which definitions are not
 * classified, incomplete, unused in a month, possibly duplicated, or carry a
 * target/threshold the current rules would question.
 *
 * Nothing here writes, classifies, merges or corrects anything - every check
 * only reads the library as it stands and reports. Shared by the KPI Library
 * screen and the Compliance Control Center, so both always agree.
 *
 * "Live" below means a definition that is switched on and not rejected:
 * isActive and approvalStatus PENDING or APPROVED. A rejected proposal can
 * never be assigned, so it is not reported as a gap.
 */

export type KpiExceptionType = 'UNCLASSIFIED' | 'MISSING_FIELDS' | 'NOT_ASSIGNED' | 'POTENTIAL_DUPLICATE' | 'INVALID_TARGET';

export const KPI_EXCEPTION_TYPES: KpiExceptionType[] = [
  'UNCLASSIFIED',
  'MISSING_FIELDS',
  'NOT_ASSIGNED',
  'POTENTIAL_DUPLICATE',
  'INVALID_TARGET',
];

export const KPI_EXCEPTION_LABEL: Record<KpiExceptionType, string> = {
  UNCLASSIFIED: 'Unclassified',
  MISSING_FIELDS: 'Missing definition fields',
  NOT_ASSIGNED: 'Not assigned this month',
  POTENTIAL_DUPLICATE: 'Potential duplicates',
  INVALID_TARGET: 'Invalid target / threshold',
};

/** The fields of a definition the checks read. */
export interface KpiDefinition {
  id: string;
  kpiCode: string;
  kpiName: string;
  description: string;
  calculationMethod: string;
  varianceIndicator: string;
  defaultTarget: number | null;
  targetText?: string;
  defaultThreshold: number | null;
  formOfSubmission: string;
  frequency?: string;
  strategicPillar: string | null;
  isActive: boolean;
  approvalStatus: string;
  responsibleDepartmentId?: string | null;
  responsibleDepartmentText?: string;
}

/** Switched on and not rejected - see the note at the top of the file. */
export function isLiveDefinition(k: { isActive: boolean; approvalStatus: string }): boolean {
  return k.isActive && k.approvalStatus !== 'REJECTED';
}

const isBlank = (s: string | null | undefined) => !s || s.trim().length === 0;
const isNum = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n);

/** The definition fields every KPI is expected to carry, in display order. */
export const REQUIRED_DEFINITION_FIELDS: { key: keyof KpiDefinition; label: string }[] = [
  { key: 'description', label: 'Description' },
  { key: 'calculationMethod', label: 'Calculation method' },
  { key: 'defaultTarget', label: 'Default target' },
  { key: 'defaultThreshold', label: 'Default threshold' },
  { key: 'formOfSubmission', label: 'Form of submission' },
];

/**
 * Which of the required definition fields are empty, by label. The target
 * is the number (defaultTarget) - the one assignments pre-fill and scoring
 * reads; a target stated only in prose ("Target per region") still counts
 * as missing here, since nothing can be scored against it.
 */
export function missingDefinitionFields(k: KpiDefinition): string[] {
  const out: string[] = [];
  for (const f of REQUIRED_DEFINITION_FIELDS) {
    const v = k[f.key];
    const missing = f.key === 'defaultTarget' || f.key === 'defaultThreshold' ? !isNum(v as number | null) : isBlank(v as string);
    if (missing) out.push(f.label);
  }
  return out;
}

/** "Higher is better" / "Lower is better" - the same reading of U/D that scoring uses (anything but U scores as D). */
export function directionLabel(varianceIndicator: string | null | undefined): string {
  return varianceIndicator === 'U' ? 'Higher is better' : 'Lower is better';
}

/**
 * The library's target and threshold under the rule the importer already
 * warns on (src/lib/importer.ts): a "higher is better" KPI needs its
 * threshold at or below the target, a "lower is better" one at or above it.
 * A missing target or threshold is reported too. Returns the problems as
 * sentences; empty means valid.
 */
export function targetIssues(k: { varianceIndicator: string; defaultTarget: number | null; defaultThreshold: number | null }): string[] {
  const out: string[] = [];
  const hasTarget = isNum(k.defaultTarget);
  const hasThreshold = isNum(k.defaultThreshold);
  if (!hasTarget) out.push('Target missing');
  if (!hasThreshold) out.push('Threshold missing');
  if (hasTarget && hasThreshold) {
    const t = k.defaultTarget as number;
    const th = k.defaultThreshold as number;
    if (k.varianceIndicator === 'U' && th > t) {
      out.push(`Threshold ${th} is above target ${t} for a "higher is better" KPI`);
    } else if (k.varianceIndicator !== 'U' && th < t) {
      out.push(`Threshold ${th} is below target ${t} for a "lower is better" KPI`);
    }
  }
  return out;
}

/**
 * A KPI name reduced for duplicate matching: lower case, every run of
 * punctuation or spacing turned into one space, trimmed. "On-Time Delivery %"
 * and "on time  delivery" both become "on time delivery".
 */
export function normalizeKpiName(name: string | null | undefined): string {
  return (name ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/**
 * Groups of definitions sharing one normalized name - across departments
 * too, since the same measure is often written up by more than one. Only
 * groups of two or more are returned, keyed by the normalized name, members
 * in the order given. Review only: nothing is merged.
 */
export function findPotentialDuplicates<T extends { id: string; kpiName: string }>(kpis: T[]): Map<string, T[]> {
  const byName = new Map<string, T[]>();
  for (const k of kpis) {
    const key = normalizeKpiName(k.kpiName);
    if (!key) continue;
    const list = byName.get(key) ?? [];
    list.push(k);
    byName.set(key, list);
  }
  for (const [key, list] of byName) if (list.length < 2) byName.delete(key);
  return byName;
}

/**
 * One display label for the frequency spellings the library holds
 * ("monthly", "MONTHLY", "Per month", "Quaterly", "Half yearly", ...).
 * DISPLAY ONLY - the stored value is never rewritten. Anything not
 * recognised is shown as written, never guessed; blank is "Not set".
 */
export function frequencyLabel(raw: string | null | undefined): string {
  const t = (raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
  if (!t) return 'Not set';
  const compact = t.replace(/\s+/g, '');
  const is = (...forms: string[]) => forms.some((f) => compact === f.replace(/\s+/g, ''));
  if (is('monthly', 'month', 'per month', 'every month', 'once a month', 'once per month', 'mthly', 'monthy', 'm')) return 'Monthly';
  if (is('quarterly', 'quarter', 'per quarter', 'every quarter', 'once a quarter', 'qtrly', 'quaterly', 'quartely', 'q', 'every 3 months', '3 months')) return 'Quarterly';
  if (
    is(
      'semi annual', 'semi annually', 'semiannual', 'semiannually', 'half yearly', 'half year', 'halfyearly',
      'bi annual', 'bi annually', 'biannual', 'biannually', 'twice a year', 'every 6 months', '6 months'
    )
  )
    return 'Semi-Annual';
  if (is('annual', 'annually', 'yearly', 'year', 'per year', 'every year', 'once a year', 'y')) return 'Annual';
  if (is('weekly', 'week', 'per week', 'every week', 'once a week')) return 'Weekly';
  if (is('daily', 'day', 'per day', 'every day')) return 'Daily';
  return (raw ?? '').trim();
}

export interface KpiExceptionRow {
  kpiId: string;
  kpiCode: string;
  kpiName: string;
  approvalStatus: string;
  strategicPillar: string | null;
  strategicPillarLabel: string;
  responsibleDepartmentText: string;
  departmentIds: string[];
  departmentNames: string[];
  varianceIndicator: string;
  direction: string;
  defaultTarget: number | null;
  defaultThreshold: number | null;
  frequencyLabel: string;
  exceptions: KpiExceptionType[];
  missingFields: string[];
  targetIssues: string[];
  /** Other live definitions with the same normalized name. */
  duplicates: { kpiId: string; kpiCode: string; kpiName: string; departmentNames: string[] }[];
}

export interface KpiExceptionsResult {
  month: string;
  /** Live definitions checked (switched on, not rejected). */
  liveKpis: number;
  counts: Record<KpiExceptionType, number>;
  duplicateGroups: number;
  /** Only definitions with at least one exception. */
  rows: KpiExceptionRow[];
}

/**
 * The pure core: every check over a set of definitions. `heldKpiIds` are
 * the KPIs someone holds in the month (see kpiExceptions below); `resolveDepts`
 * places a KPI in its departments for display.
 */
export function classifyKpiExceptions(
  kpis: KpiDefinition[],
  heldKpiIds: Set<string>,
  month: string,
  resolveDepts: (k: KpiDefinition) => { ids: string[]; names: string[] } = () => ({ ids: [], names: [] })
): KpiExceptionsResult {
  const live = kpis.filter(isLiveDefinition);
  const groups = findPotentialDuplicates(live);
  const groupOf = new Map<string, KpiDefinition[]>();
  for (const list of groups.values()) for (const k of list) groupOf.set(k.id, list);

  const counts: Record<KpiExceptionType, number> = {
    UNCLASSIFIED: 0,
    MISSING_FIELDS: 0,
    NOT_ASSIGNED: 0,
    POTENTIAL_DUPLICATE: 0,
    INVALID_TARGET: 0,
  };
  const deptCache = new Map<string, { ids: string[]; names: string[] }>();
  const deptsOf = (k: KpiDefinition) => {
    let d = deptCache.get(k.id);
    if (!d) {
      d = resolveDepts(k);
      deptCache.set(k.id, d);
    }
    return d;
  };

  const rows: KpiExceptionRow[] = [];
  for (const k of live) {
    const exceptions: KpiExceptionType[] = [];
    if (!k.strategicPillar) exceptions.push('UNCLASSIFIED');
    const missing = missingDefinitionFields(k);
    if (missing.length) exceptions.push('MISSING_FIELDS');
    // A proposal still awaiting approval cannot be due for anyone yet, so
    // "nobody holds it" says nothing about it - only approved KPIs count.
    if (k.approvalStatus === 'APPROVED' && !heldKpiIds.has(k.id)) exceptions.push('NOT_ASSIGNED');
    const group = groupOf.get(k.id);
    if (group) exceptions.push('POTENTIAL_DUPLICATE');
    const issues = targetIssues(k);
    if (issues.length) exceptions.push('INVALID_TARGET');
    for (const e of exceptions) counts[e]++;
    if (!exceptions.length) continue;
    const d = deptsOf(k);
    rows.push({
      kpiId: k.id,
      kpiCode: k.kpiCode,
      kpiName: k.kpiName,
      approvalStatus: k.approvalStatus,
      strategicPillar: k.strategicPillar,
      strategicPillarLabel: pillarLabel(k.strategicPillar),
      responsibleDepartmentText: k.responsibleDepartmentText ?? '',
      departmentIds: d.ids,
      departmentNames: d.names,
      varianceIndicator: k.varianceIndicator,
      direction: directionLabel(k.varianceIndicator),
      defaultTarget: k.defaultTarget,
      defaultThreshold: k.defaultThreshold,
      frequencyLabel: frequencyLabel(k.frequency),
      exceptions,
      missingFields: missing,
      targetIssues: issues,
      duplicates: (group ?? [])
        .filter((o) => o.id !== k.id)
        .map((o) => ({ kpiId: o.id, kpiCode: o.kpiCode, kpiName: o.kpiName, departmentNames: deptsOf(o).names })),
    });
  }
  return { month, liveKpis: live.length, counts, duplicateGroups: groups.size, rows };
}

/**
 * The KPI Library's exception checks for a month (YYYY-MM). `kpiWhere`
 * narrows the library to what the caller may see (a department head's own
 * departments); left out, the whole library is checked. "Not assigned"
 * uses the same rule as the library's "Held by" column and the Submissions
 * screen (applicableAssignmentWhere), counting active employees only.
 * Read-only.
 */
export async function kpiExceptions(opts: { month: string; kpiWhere?: Prisma.KpiWhereInput }): Promise<KpiExceptionsResult> {
  parseMonthKey(opts.month); // throws on a malformed month
  const [kpis, departments, held] = await Promise.all([
    db.kpi.findMany({
      where: { AND: [{ isActive: true }, { approvalStatus: { not: 'REJECTED' } }, ...(opts.kpiWhere ? [opts.kpiWhere] : [])] },
      select: {
        id: true,
        kpiCode: true,
        kpiName: true,
        description: true,
        calculationMethod: true,
        varianceIndicator: true,
        defaultTarget: true,
        targetText: true,
        defaultThreshold: true,
        formOfSubmission: true,
        frequency: true,
        strategicPillar: true,
        isActive: true,
        approvalStatus: true,
        responsibleDepartmentId: true,
        responsibleDepartmentText: true,
      },
      orderBy: { kpiCode: 'asc' },
    }),
    db.department.findMany({ select: { id: true, name: true } }),
    // Every KPI anyone active holds in the month - no list of ids in the
    // query, so the parameter limit never comes into it.
    db.kpiAssignment.findMany({
      where: { AND: [applicableAssignmentWhere(opts.month), { employee: { isActive: true } }] },
      select: { kpiId: true },
    }),
  ]);
  const resolve = makeDeptResolver(departments as DeptRef[]);
  const nameOf = new Map(departments.map((d) => [d.id, d.name]));
  return classifyKpiExceptions(kpis, new Set(held.map((h) => h.kpiId)), opts.month, (k) => {
    const r = resolve({ responsibleDepartmentId: k.responsibleDepartmentId ?? null, responsibleDepartmentText: k.responsibleDepartmentText ?? '' });
    return { ids: r.ids, names: r.ids.map((id) => nameOf.get(id) ?? 'Unknown department') };
  });
}
