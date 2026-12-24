/**
 * Individual KPI results across a range of months - the read-only data behind
 * the "Failed KPIs" and "100%+ Achievers" reports on the Submissions page, and
 * reused by the Compliance Control Center and the employee Scorecard.
 *
 * Nothing here writes. Every figure is read from what is already recorded:
 *
 *  - Which KPIs belong to an employee-month is getDueAssignments(), the same
 *    rule the Submissions screen, the dashboard and the export use, so a KPI
 *    with history stays visible however the assignment has changed since, and
 *    anyone marked On Vacation for a month is left out of it.
 *  - Pass / fail is the performanceStatus stored when the result was scored
 *    (src/lib/scoring.ts performanceStatus()): each KPI against its own
 *    threshold, in its own direction, equality passing. It is never re-derived
 *    from today's assignment values; where today's values would give another
 *    answer the row carries a note instead of a different outcome.
 *  - Only an APPROVED result can pass or fail. Drafts (evidence uploaded before
 *    submitting, stored with a zero actual), results still in the approval
 *    chain and results sent back are reported as not assessed, never as a
 *    failure or a zero.
 *  - Achievement is the approved calculatedScore. Since the 100% cap new
 *    scores stop at exactly 100; older approved results above 100 are kept as
 *    they were recorded.
 */
import { db } from './db';
import type { Ctx } from './api';
import { getVisibleScope } from './access';
import { getDueAssignments, configForMonth } from './submissions';
import { performanceStatus as scoredStatus, round2, type Variance } from './scoring';
import { STAGE_LABEL, type Stage } from './approvals';

export const MAX_REPORT_MONTHS = 12;
/** SQL Server allows ~2100 parameters per statement; stay well under it. */
const IN_LIMIT = 1500;

export type KpiOutcome =
  | 'PASSED'
  | 'FAILED'
  | 'AWAITING_APPROVAL'
  | 'NOT_SUBMITTED'
  | 'RETURNED'
  /** Approved, but the stored performance status is not one the app writes. */
  | 'UNVERIFIED';

export type ResultStatusFilter = 'FAILED' | 'PASSED' | 'ALL' | 'UNASSESSED';
export type AchieverFilter = 'ALL100' | 'EXACT100' | 'ABOVE100';
export type AchieverCategory = 'EXACT100' | 'ABOVE100';

export const OUTCOME_LABEL: Record<KpiOutcome, string> = {
  PASSED: 'Passed',
  FAILED: 'Failed',
  AWAITING_APPROVAL: 'Awaiting approval',
  NOT_SUBMITTED: 'Not submitted',
  RETURNED: 'Returned / rejected',
  UNVERIFIED: 'Unverified result',
};

export interface KpiResultsOptions {
  mode: 'results' | 'achievers';
  /** First month, YYYY-MM (inclusive). */
  from: string;
  /** Last month, YYYY-MM (inclusive). At most MAX_REPORT_MONTHS months. */
  to: string;
  departmentId?: string | null;
  /** Employee code (EmployeeProfile.employeeId) or profile id. */
  employeeId?: string | null;
  /** KPI id, or text matched against the KPI code and name. */
  kpi?: string | null;
  /** results mode only. Default FAILED. */
  status?: ResultStatusFilter;
  /** achievers mode only. Default ALL100. */
  achiever?: AchieverFilter;
  page?: number;
  pageSize?: number;
}

export interface KpiResultRow {
  key: string;
  month: string;
  employee: { profileId: string; employeeId: string; fullName: string };
  department: { id: string | null; name: string };
  kpi: {
    id: string;
    code: string;
    name: string;
    matrixType: string;
    unitLabel: string;
    direction: string;
    directionLabel: string;
  };
  assignmentId: string;
  projectReference: string | null;
  target: number;
  threshold: number;
  weight: number;
  /**
   * SNAPSHOT: the target/threshold stored with the result when it was scored.
   * CURRENT_ASSIGNMENT: the assignment's value today - results recorded before
   * snapshots existed, and months with nothing submitted yet.
   */
  valuesSource: 'SNAPSHOT' | 'CURRENT_ASSIGNMENT';
  /** Measured actual as submitted; null when nothing has been submitted. */
  actual: number | null;
  /** Approved achievement score (%); null unless the result is approved. */
  achievement: number | null;
  achieverCategory: AchieverCategory | null;
  submissionId: string | null;
  submissionStatus: string | null;
  stage: string | null;
  workflowLabel: string;
  performanceStatus: string | null;
  outcome: KpiOutcome;
  outcomeLabel: string;
  evidenceCount: number;
  /** Open with /api/attachments/{id} (the existing authorized download). */
  evidenceAttachmentId: string | null;
  evidenceFileName: string | null;
  /** A discrepancy or caveat worth showing next to the row; never changes the outcome. */
  note: string | null;
}

export interface KpiResultsSummary {
  results: {
    /** Every employee-KPI-month in the selected population. */
    total: number;
    failed: number;
    failedEmployees: number;
    passed: number;
    /** awaitingApproval + notSubmitted + returned + unverified. */
    unassessed: number;
    awaitingApproval: number;
    notSubmitted: number;
    returned: number;
    unverified: number;
  };
  achievers: {
    results: number;
    employees: number;
    exact100: number;
    above100: number;
  };
}

export interface KpiResultsReport {
  mode: 'results' | 'achievers';
  from: string;
  to: string;
  months: string[];
  filters: {
    departmentId: string | null;
    employeeId: string | null;
    kpi: string | null;
    status: ResultStatusFilter;
    achiever: AchieverFilter;
    /** The employee the employeeId filter resolved to, if any. */
    employee: { profileId: string; employeeId: string; fullName: string } | null;
  };
  summary: KpiResultsSummary;
  rows: KpiResultRow[];
  pagination: { page: number; pageSize: number; totalRows: number; totalPages: number };
  facets: {
    departments: { id: string; name: string }[];
    employees: { profileId: string; employeeId: string; fullName: string; departmentId: string | null }[];
    kpis: { id: string; code: string; name: string }[];
  };
  generatedAt: string;
}

/** Bad input from the caller (the route turns it into a 400). */
export class KpiReportInputError extends Error {}

// ---------------------------------------------------------------------------
// Pure rules (unit-tested in tests/kpiResultsReport.test.ts)
// ---------------------------------------------------------------------------

const MONTH_RE = /^(\d{4})-(\d{2})$/;

/** Every month from `from` to `to`, inclusive. Throws on bad or over-long ranges. */
export function monthRange(from: string, to: string): string[] {
  const a = MONTH_RE.exec(from);
  const b = MONTH_RE.exec(to);
  if (!a || !b) throw new KpiReportInputError('Months must be given as YYYY-MM.');
  const fm = Number(a[2]);
  const tm = Number(b[2]);
  if (fm < 1 || fm > 12 || tm < 1 || tm > 12) throw new KpiReportInputError('Invalid month.');
  const start = Number(a[1]) * 12 + fm - 1;
  const end = Number(b[1]) * 12 + tm - 1;
  if (end < start) throw new KpiReportInputError('The first month must not be after the last month.');
  if (end - start + 1 > MAX_REPORT_MONTHS) {
    throw new KpiReportInputError(`Choose at most ${MAX_REPORT_MONTHS} months at a time.`);
  }
  const out: string[] = [];
  for (let i = start; i <= end; i++) out.push(`${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`);
  return out;
}

/**
 * Month / quarter / year shortcuts for links: ?month=2026-11, ?quarter=2026-Q4,
 * ?year=2026. Explicit from/to win. Null when nothing usable was given.
 */
export function resolvePeriod(p: {
  from?: string | null;
  to?: string | null;
  month?: string | null;
  quarter?: string | null;
  year?: string | null;
}): { from: string; to: string } | null {
  if (p.from || p.to) {
    const from = p.from || p.to!;
    const to = p.to || p.from!;
    return { from, to };
  }
  if (p.month) return { from: p.month, to: p.month };
  const q = p.quarter ? /^(\d{4})-?Q([1-4])$/i.exec(p.quarter.trim()) : null;
  if (q) {
    const first = (Number(q[2]) - 1) * 3 + 1;
    const mm = (n: number) => String(n).padStart(2, '0');
    return { from: `${q[1]}-${mm(first)}`, to: `${q[1]}-${mm(first + 2)}` };
  }
  if (p.year && /^\d{4}$/.test(p.year.trim())) return { from: `${p.year.trim()}-01`, to: `${p.year.trim()}-12` };
  return null;
}

export interface SubmissionState {
  submissionStatus: string;
  stage: string;
  performanceStatus: string | null;
}

/**
 * The outcome of one employee-KPI-month. Only an approved result is assessed;
 * the stored performance status decides pass / fail.
 */
export function classifyOutcome(sub: SubmissionState | null | undefined): KpiOutcome {
  // A DRAFT exists only because evidence was attached before submitting - it
  // carries a placeholder zero actual and BELOW_THRESHOLD, and is not a result.
  if (!sub || sub.submissionStatus === 'DRAFT') return 'NOT_SUBMITTED';
  // The approval stage decides first: reopening a locked period turns its
  // approved results' status to REOPENED while they stay APPROVED (see the
  // periods route) - those are still approved results, not returned ones.
  if (sub.stage !== 'APPROVED') {
    if (sub.submissionStatus === 'REJECTED' || sub.submissionStatus === 'REOPENED') return 'RETURNED';
    return 'AWAITING_APPROVAL';
  }
  if (sub.performanceStatus === 'BELOW_THRESHOLD') return 'FAILED';
  if (sub.performanceStatus === 'TARGET_ACHIEVED' || sub.performanceStatus === 'BETWEEN_TARGET_AND_THRESHOLD') {
    return 'PASSED';
  }
  return 'UNVERIFIED';
}

/**
 * The individual-KPI threshold rule in its plain form: higher is better passes
 * at actual >= threshold, lower is better at actual <= threshold - equality
 * passes either way. Null for an unknown direction or a non-numeric value.
 */
export function thresholdRule(direction: string, actual: number, threshold: number): 'PASSED' | 'FAILED' | null {
  if (!Number.isFinite(actual) || !Number.isFinite(threshold)) return null;
  if (direction === 'U') return actual >= threshold ? 'PASSED' : 'FAILED';
  if (direction === 'D') return actual <= threshold ? 'PASSED' : 'FAILED';
  return null;
}

/**
 * Cross-checks an approved outcome against the values shown beside it.
 * Returns a note when they disagree; the stored outcome always stands.
 */
export function outcomeCheck(input: {
  outcome: KpiOutcome;
  direction: string;
  actual: number;
  target: number;
  threshold: number;
  valuesSource: 'SNAPSHOT' | 'CURRENT_ASSIGNMENT';
}): string | null {
  if (input.outcome !== 'PASSED' && input.outcome !== 'FAILED') return null;
  if (input.direction !== 'U' && input.direction !== 'D') {
    return 'Unknown KPI direction - the stored outcome is shown as recorded.';
  }
  const recheck = scoredStatus(input.direction as Variance, input.actual, input.target, input.threshold);
  const recheckOutcome = recheck === 'BELOW_THRESHOLD' ? 'FAILED' : 'PASSED';
  if (recheckOutcome !== input.outcome) {
    return input.valuesSource === 'CURRENT_ASSIGNMENT'
      ? 'Scored before target/threshold snapshots were kept; the assignment has changed since. The outcome recorded at approval is shown.'
      : 'The recorded outcome differs from these values. The outcome recorded at approval is shown.';
  }
  const beyond = input.direction === 'U' ? input.threshold > input.target : input.threshold < input.target;
  if (beyond) return 'Threshold is set beyond the target; the outcome recorded at approval is shown.';
  return null;
}

/** 100%+ category of an approved achievement score, to two decimals. */
export function achieverCategory(score: number | null | undefined): AchieverCategory | null {
  if (score === null || score === undefined || !Number.isFinite(score)) return null;
  const s = round2(score);
  if (s === 100) return 'EXACT100';
  if (s > 100) return 'ABOVE100';
  return null;
}

export function matchesStatus(outcome: KpiOutcome, filter: ResultStatusFilter): boolean {
  if (filter === 'ALL') return true;
  if (filter === 'FAILED') return outcome === 'FAILED';
  if (filter === 'PASSED') return outcome === 'PASSED';
  return outcome !== 'FAILED' && outcome !== 'PASSED';
}

export function matchesAchiever(category: AchieverCategory | null, filter: AchieverFilter): boolean {
  if (!category) return false;
  if (filter === 'EXACT100') return category === 'EXACT100';
  if (filter === 'ABOVE100') return category === 'ABOVE100';
  return true;
}

/** Counts over one population (rows before the status / achievement filter). */
export function summarize(rows: Pick<KpiResultRow, 'outcome' | 'achieverCategory' | 'employee'>[]): KpiResultsSummary {
  const r = {
    total: rows.length,
    failed: 0,
    failedEmployees: 0,
    passed: 0,
    unassessed: 0,
    awaitingApproval: 0,
    notSubmitted: 0,
    returned: 0,
    unverified: 0,
  };
  const failedPeople = new Set<string>();
  const achieverPeople = new Set<string>();
  const a = { results: 0, employees: 0, exact100: 0, above100: 0 };
  for (const row of rows) {
    if (row.outcome === 'FAILED') {
      r.failed++;
      failedPeople.add(row.employee.profileId);
    } else if (row.outcome === 'PASSED') r.passed++;
    else if (row.outcome === 'AWAITING_APPROVAL') r.awaitingApproval++;
    else if (row.outcome === 'NOT_SUBMITTED') r.notSubmitted++;
    else if (row.outcome === 'RETURNED') r.returned++;
    else r.unverified++;
    if (row.achieverCategory) {
      a.results++;
      achieverPeople.add(row.employee.profileId);
      if (row.achieverCategory === 'EXACT100') a.exact100++;
      else a.above100++;
    }
  }
  r.failedEmployees = failedPeople.size;
  r.unassessed = r.awaitingApproval + r.notSubmitted + r.returned + r.unverified;
  a.employees = achieverPeople.size;
  return { results: r, achievers: a };
}

const UNIT_LABEL: Record<string, string> = { UNIT: 'Unit', TIME: 'Time', PERCENTAGE: 'Percentage' };

export function directionLabel(direction: string): string {
  if (direction === 'U') return 'Higher is better';
  if (direction === 'D') return 'Lower is better';
  return 'Unknown';
}

function workflowLabel(sub: { submissionStatus: string; stage: string } | null): string {
  if (!sub) return 'Not submitted';
  if (sub.submissionStatus === 'DRAFT') return 'Evidence uploaded, not submitted';
  if (sub.submissionStatus === 'REJECTED') return 'Open - rejected, to be corrected';
  if (sub.submissionStatus === 'REOPENED') return 'Reopened for review';
  return STAGE_LABEL[sub.stage as Stage] ?? sub.stage;
}

function chunks<T>(items: T[], size = IN_LIMIT): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// ---------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------

export async function kpiResultsReport(ctx: Ctx, opts: KpiResultsOptions): Promise<KpiResultsReport> {
  const months = monthRange(opts.from, opts.to);
  const status: ResultStatusFilter = opts.status ?? 'FAILED';
  const achiever: AchieverFilter = opts.achiever ?? 'ALL100';
  const departmentId = opts.departmentId?.trim() || null;
  const employeeFilter = opts.employeeId?.trim() || null;
  const kpiFilter = opts.kpi?.trim() || null;
  const pageSize = Number.isFinite(opts.pageSize)
    ? Math.min(1000, Math.max(10, Math.floor(opts.pageSize!)))
    : 100;

  // Who the viewer may see - exactly the Submissions screen's scope.
  const scope = await getVisibleScope(ctx, false);
  const profileSelect = {
    id: true,
    employeeId: true,
    fullName: true,
    departmentId: true,
    department: { select: { name: true } },
  } as const;
  const visible =
    scope.employeeProfileIds === null
      ? await db.employeeProfile.findMany({ where: { isActive: true }, select: profileSelect })
      : (
          await Promise.all(
            chunks(scope.employeeProfileIds).map((ids) =>
              db.employeeProfile.findMany({ where: { isActive: true, id: { in: ids } }, select: profileSelect })
            )
          )
        ).flat();

  const departmentsMap = new Map<string, string>();
  for (const p of visible) if (p.departmentId) departmentsMap.set(p.departmentId, p.department?.name ?? 'Unknown');
  const inDepartment = departmentId ? visible.filter((p) => p.departmentId === departmentId) : visible;
  const resolvedEmployee = employeeFilter
    ? visible.find((p) => p.employeeId === employeeFilter) ?? visible.find((p) => p.id === employeeFilter) ?? null
    : null;
  const population = employeeFilter
    ? inDepartment.filter((p) => p.id === resolvedEmployee?.id)
    : inDepartment;
  const profileById = new Map(visible.map((p) => [p.id, p]));

  // Pass null (no IN list) when the viewer sees everyone and nothing narrows it.
  const ids: string[] | null =
    scope.employeeProfileIds === null && !departmentId && !employeeFilter ? null : population.map((p) => p.id);

  // Scores of one's own month stay hidden from staff until Compliance has
  // approved the whole month - the Submissions screen's rule.
  const isAdmin = ctx.user.systemRole === 'ADMIN' || ctx.user.systemRole === 'SUPER_ADMIN';
  const ownProfileId = ctx.profile?.id ?? null;
  const maskOwn =
    !!ownProfileId && !isAdmin && !ctx.perms.has('approvals.approve_compliance') && profileById.has(ownProfileId);
  const ownApprovedMonths = new Set<string>();
  if (maskOwn) {
    const own = await db.submissionApproval.findMany({
      where: { employeeProfileId: ownProfileId!, submissionMonth: { in: months }, stage: 'APPROVED' },
      select: { submissionMonth: true },
    });
    for (const a of own) ownApprovedMonths.add(a.submissionMonth);
  }

  type Due = Awaited<ReturnType<typeof getDueAssignments>>[number];
  type Sub = {
    id: string;
    kpiAssignmentId: string;
    submissionMonth: string;
    actualResult: number;
    normalizedActualResult: number;
    calculatedScore: number;
    stage: string;
    submissionStatus: string;
    performanceStatus: string;
    targetAtSubmission: number | null;
    thresholdAtSubmission: number | null;
    weightAtSubmission: number | null;
    attachments: { id: string; originalFileName: string }[];
  };

  const loadMonth = async (month: string): Promise<{ month: string; due: Due[]; subs: Sub[] }> => {
    if (ids !== null && ids.length === 0) return { month, due: [], subs: [] };
    const due = ids === null
      ? await getDueAssignments(month, null)
      : (await Promise.all(chunks(ids).map((c) => getDueAssignments(month, c)))).flat();
    const subs = (
      await Promise.all(
        chunks(due.map((a) => a.id)).map((c) =>
          db.kpiSubmission.findMany({
            where: { submissionMonth: month, kpiAssignmentId: { in: c } },
            select: {
              id: true,
              kpiAssignmentId: true,
              submissionMonth: true,
              actualResult: true,
              normalizedActualResult: true,
              calculatedScore: true,
              stage: true,
              submissionStatus: true,
              performanceStatus: true,
              targetAtSubmission: true,
              thresholdAtSubmission: true,
              weightAtSubmission: true,
              // Never the file bytes - just enough to link the existing download.
              attachments: {
                where: { kind: 'EVIDENCE' },
                select: { id: true, originalFileName: true },
                orderBy: { uploadedAt: 'asc' },
              },
            },
          })
        )
      )
    ).flat();
    return { month, due, subs };
  };

  // A few months at a time: each one is a handful of queries.
  const loaded: { month: string; due: Due[]; subs: Sub[] }[] = [];
  for (let i = 0; i < months.length; i += 3) {
    loaded.push(...(await Promise.all(months.slice(i, i + 3).map(loadMonth))));
  }

  const allRows: KpiResultRow[] = [];
  const kpiFacet = new Map<string, { id: string; code: string; name: string }>();
  const kpiNeedle = kpiFilter?.toLowerCase() ?? null;

  for (const { month, due, subs } of loaded) {
    const subByAssignment = new Map(subs.map((s) => [s.kpiAssignmentId, s]));
    for (const a of due) {
      const profile = profileById.get(a.employeeProfileId);
      if (!profile) continue; // outside the viewer's scope
      kpiFacet.set(a.kpiId, { id: a.kpiId, code: a.kpi.kpiCode, name: a.kpi.kpiName });
      if (
        kpiNeedle &&
        a.kpiId !== kpiFilter &&
        !a.kpi.kpiCode.toLowerCase().includes(kpiNeedle) &&
        !a.kpi.kpiName.toLowerCase().includes(kpiNeedle)
      ) {
        continue;
      }

      const sub = subByAssignment.get(a.id) ?? null;
      const submitted = !!sub && sub.submissionStatus !== 'DRAFT';
      // A draft was never scored, so it has no values of its own to show.
      const scored = submitted ? sub : null;
      const cfg = configForMonth(a, scored);
      const valuesSource: KpiResultRow['valuesSource'] =
        scored && scored.targetAtSubmission !== null && scored.thresholdAtSubmission !== null
          ? 'SNAPSHOT'
          : 'CURRENT_ASSIGNMENT';
      let outcome = classifyOutcome(sub);
      const hidden = maskOwn && a.employeeProfileId === ownProfileId && !ownApprovedMonths.has(month);
      const approved = submitted && sub!.stage === 'APPROVED' && !hidden;
      let note: string | null = null;
      if (hidden && (outcome === 'PASSED' || outcome === 'FAILED' || outcome === 'UNVERIFIED')) {
        outcome = 'AWAITING_APPROVAL';
        note = 'Your result is shown once Compliance approves the whole month.';
      } else if (approved) {
        note = outcomeCheck({
          outcome,
          direction: a.kpi.varianceIndicator,
          actual: sub!.normalizedActualResult,
          target: cfg.target,
          threshold: cfg.threshold,
          valuesSource,
        });
      }
      const achievement = approved ? sub!.calculatedScore : null;
      const evidence = sub?.attachments ?? [];

      allRows.push({
        key: `${a.id}|${month}`,
        month,
        employee: { profileId: profile.id, employeeId: profile.employeeId, fullName: profile.fullName },
        department: { id: profile.departmentId, name: profile.department?.name ?? 'No department' },
        kpi: {
          id: a.kpiId,
          code: a.kpi.kpiCode,
          name: a.kpi.kpiName,
          matrixType: a.kpi.matrixType,
          unitLabel: UNIT_LABEL[a.kpi.matrixType] ?? a.kpi.matrixType,
          direction: a.kpi.varianceIndicator,
          directionLabel: directionLabel(a.kpi.varianceIndicator),
        },
        assignmentId: a.id,
        projectReference: a.projectReference,
        target: cfg.target,
        threshold: cfg.threshold,
        weight: cfg.weight,
        valuesSource,
        actual: submitted ? sub!.actualResult : null,
        achievement,
        achieverCategory: approved && outcome !== 'UNVERIFIED' ? achieverCategory(achievement) : null,
        submissionId: sub?.id ?? null,
        submissionStatus: sub?.submissionStatus ?? null,
        stage: submitted ? sub!.stage : null,
        workflowLabel: workflowLabel(sub),
        performanceStatus: approved ? sub!.performanceStatus : null,
        outcome,
        outcomeLabel: OUTCOME_LABEL[outcome],
        evidenceCount: evidence.length,
        evidenceAttachmentId: evidence[0]?.id ?? null,
        evidenceFileName: evidence[0]?.originalFileName ?? null,
        note,
      });
    }
  }

  const summary = summarize(allRows);
  const filtered =
    opts.mode === 'achievers'
      ? allRows.filter((r) => matchesAchiever(r.achieverCategory, achiever))
      : allRows.filter((r) => matchesStatus(r.outcome, status));
  filtered.sort(
    (x, y) =>
      x.department.name.localeCompare(y.department.name) ||
      x.employee.fullName.localeCompare(y.employee.fullName) ||
      x.month.localeCompare(y.month) ||
      x.kpi.code.localeCompare(y.kpi.code)
  );

  const totalRows = filtered.length;
  const totalPages = Math.max(1, Math.ceil(totalRows / pageSize));
  const page = Math.min(Math.max(1, Number.isFinite(opts.page) ? Math.floor(opts.page!) : 1), totalPages);

  return {
    mode: opts.mode,
    from: months[0],
    to: months[months.length - 1],
    months,
    filters: {
      departmentId,
      employeeId: employeeFilter,
      kpi: kpiFilter,
      status,
      achiever,
      employee: resolvedEmployee
        ? { profileId: resolvedEmployee.id, employeeId: resolvedEmployee.employeeId, fullName: resolvedEmployee.fullName }
        : null,
    },
    summary,
    rows: filtered.slice((page - 1) * pageSize, page * pageSize),
    pagination: { page, pageSize, totalRows, totalPages },
    facets: {
      departments: [...departmentsMap.entries()]
        .map(([id, name]) => ({ id, name }))
        .sort((x, y) => x.name.localeCompare(y.name)),
      employees: inDepartment
        .map((p) => ({ profileId: p.id, employeeId: p.employeeId, fullName: p.fullName, departmentId: p.departmentId }))
        .sort((x, y) => x.fullName.localeCompare(y.fullName)),
      kpis: [...kpiFacet.values()].sort((x, y) => x.code.localeCompare(y.code)),
    },
    generatedAt: new Date().toISOString(),
  };
}
