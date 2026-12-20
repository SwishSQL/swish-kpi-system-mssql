/**
 * Reporting completeness for the Dashboard: how much of the population behind
 * a score has actually been submitted and approved, so the score is read with
 * its coverage. Pure - the caller (GET /api/dashboard) loads the rows.
 *
 * Definitions, all reused from the existing app rather than invented:
 *  - Due KPIs / eligibility: getDueAssignments() (src/lib/submissions.ts). An
 *    employee is ELIGIBLE for a month when at least one KPI is due to them
 *    (anyone on vacation has none). Headcount is everyone in scope, due or not.
 *  - APPROVED employee-month: every due KPI recorded and the month's
 *    SubmissionApproval stage is APPROVED - the rule computePerformance()
 *    (src/lib/performance.ts) uses before a score may count. Its score is
 *    employeeFinalScore() over the due KPIs.
 *  - Otherwise the month's state is classifyEmployee() (src/lib/reminders.ts),
 *    the same groups the department reminder cards use: RETURNED (a KPI sent
 *    back), NOT_SUBMITTED (a due KPI has no result, partial included) or
 *    AWAITING (everything in, waiting for a reviewer).
 *  - Approved KPI average: mean over included employees of the mean of their
 *    approved monthly scores - the Performance view's company average. With a
 *    pillar filter it is the Strategic pillars card's reading instead: the
 *    weighted mean of the approved KPI scores in that pillar, per employee.
 *  - Status: FINAL when every eligible employee-month is approved; PROVISIONAL
 *    when everything is submitted but some approvals are outstanding;
 *    INCOMPLETE while anything is missing or returned; NO_DATA with nothing due.
 */
import { classifyEmployee, type EmployeeState } from './reminders';
import { employeeFinalScore, round2 } from './scoring';

export interface CEmployee {
  id: string;
  employeeId: string;
  name: string;
  departmentId: string | null;
  departmentName: string | null;
}

export interface CDueRow {
  employeeProfileId: string;
  assignmentId: string;
  month: string;
  kpiCode: string;
  /** Strategic pillar code, or null when the KPI is not classified. */
  pillar: string | null;
  /** The weight the month is scored with (configForMonth). */
  weight: number;
}

export interface CSubmission {
  submissionStatus: string;
  stage: string;
  calculatedScore: number;
}

export interface CompletenessInput {
  months: string[];
  /** Everyone in scope after the population filters (department, brand). */
  employees: CEmployee[];
  /** Due KPI rows for those employees and months, every pillar. */
  due: CDueRow[];
  /** Non-draft results, keyed `${month}|${assignmentId}`. */
  submissions: Map<string, CSubmission>;
  /** SubmissionApproval.stage keyed `${employeeProfileId}|${month}`. */
  approvalStage: Map<string, string>;
  /** null = every pillar; 'NONE' = KPIs not classified; otherwise a pillar code. */
  pillar: string | null;
  /**
   * Departments in the viewer's scope (after the department filter), listed
   * even when nobody in them has KPIs due.
   */
  departmentsInScope: { id: string; name: string }[];
}

export type MonthState = 'APPROVED' | 'AWAITING' | 'RETURNED' | 'NOT_SUBMITTED';
export type CompletenessStatus = 'FINAL' | 'PROVISIONAL' | 'INCOMPLETE' | 'NO_DATA';

export interface Counts {
  /** Employee-months with something due (one per employee for a single month). */
  eligible: number;
  approved: number;
  awaiting: number;
  returned: number;
  missing: number;
  /** Of `missing`: some KPIs in, not all. */
  partial: number;
}

export interface KpiRowCounts {
  due: number;
  /** A non-draft result exists (returned ones included). */
  submitted: number;
  approved: number;
  returned: number;
  missing: number;
}

export interface EmployeeLine {
  profileId: string;
  employeeId: string;
  name: string;
  departmentId: string | null;
  departmentName: string | null;
  months: Counts;
  kpiRows: KpiRowCounts;
  /** Mean of approved monthly scores; null when no month is approved. */
  average: number | null;
}

export interface DepartmentLine {
  id: string | null;
  name: string;
  headcount: number;
  eligibleEmployees: number;
  includedEmployees: number;
  coverage: number | null;
  months: Counts;
  kpiRows: KpiRowCounts;
  average: number | null;
}

export interface PillarLine {
  /** Pillar code or 'NONE'. */
  pillar: string;
  kpis: number;
  rowsDue: number;
  rowsApproved: number;
}

export interface Completeness {
  headcount: number;
  eligibleEmployees: number;
  includedEmployees: number;
  /** included / eligible, percent. */
  coverage: number | null;
  approvedAverage: number | null;
  averageMethod: 'FINAL_SCORE' | 'PILLAR_WEIGHTED';
  months: Counts;
  /** (approved + awaiting) / eligible employee-months, percent: everything in and not sent back. */
  submissionCompletion: number | null;
  kpiRows: KpiRowCounts;
  /** submitted / due KPI rows, percent (the old dashboard's kpiSubmitRate). */
  kpiSubmitRate: number | null;
  departments: {
    /** Departments in scope, plus any a direct report outside them belongs to. */
    inScope: number;
    /** With at least one eligible employee. */
    represented: number;
    /** With at least one employee in the approved score. */
    included: number;
    /** The department with the most included employees, and its share. */
    largest: { name: string; included: number; share: number } | null;
  };
  status: CompletenessStatus;
  pillars: PillarLine[];
  byDepartment: DepartmentLine[];
  employees: EmployeeLine[];
}

const emptyCounts = (): Counts => ({ eligible: 0, approved: 0, awaiting: 0, returned: 0, missing: 0, partial: 0 });
const emptyRows = (): KpiRowCounts => ({ due: 0, submitted: 0, approved: 0, returned: 0, missing: 0 });
const pct = (n: number, d: number) => (d ? round2((n / d) * 100) : null);
const mean = (xs: number[]) => (xs.length ? round2(xs.reduce((a, b) => a + b, 0) / xs.length) : null);

function addCounts(a: Counts, b: Counts) {
  a.eligible += b.eligible; a.approved += b.approved; a.awaiting += b.awaiting;
  a.returned += b.returned; a.missing += b.missing; a.partial += b.partial;
}
function addRows(a: KpiRowCounts, b: KpiRowCounts) {
  a.due += b.due; a.submitted += b.submitted; a.approved += b.approved; a.returned += b.returned; a.missing += b.missing;
}

/** One employee-month: approved under the score's rule, else the reminder cards' group. */
export function monthState(
  states: (CSubmission | undefined)[],
  approvalStage: string | undefined
): MonthState {
  const complete = states.length > 0 && states.every(Boolean);
  if (complete && approvalStage === 'APPROVED') return 'APPROVED';
  const s: EmployeeState = classifyEmployee(states.map((x) => (x ? { submissionStatus: x.submissionStatus, stage: x.stage } : undefined)));
  // Every KPI signed off but the month's own approval is not final yet: still awaiting.
  return s === 'APPROVED' ? 'AWAITING' : s;
}

export function completenessStatus(m: Counts): CompletenessStatus {
  if (m.eligible === 0) return 'NO_DATA';
  if (m.approved === m.eligible) return 'FINAL';
  if (m.missing === 0 && m.returned === 0) return 'PROVISIONAL';
  return 'INCOMPLETE';
}

const pillarMatch = (filter: string | null, pillar: string | null) =>
  filter === null || (filter === 'NONE' ? pillar === null : pillar === filter);

/** Weighted mean of KPI scores, as the Strategic pillars card reads a pillar. */
function weightedMean(rows: { score: number; weight: number }[]): number | null {
  if (!rows.length) return null;
  const w = rows.reduce((s, r) => s + (r.weight || 0), 0);
  if (!w) return rows.reduce((s, r) => s + r.score, 0) / rows.length;
  return rows.reduce((s, r) => s + r.score * (r.weight || 0), 0) / w;
}

export function computeCompleteness(input: CompletenessInput): Completeness {
  const { months, employees, due, submissions, approvalStage, pillar } = input;
  const dueByEmpMonth = new Map<string, CDueRow[]>();
  for (const r of due) {
    const k = `${r.employeeProfileId}|${r.month}`;
    const list = dueByEmpMonth.get(k);
    if (list) list.push(r);
    else dueByEmpMonth.set(k, [r]);
  }

  const lines: EmployeeLine[] = [];
  const pillarAgg = new Map<string, { kpis: Set<string>; rowsDue: number; rowsApproved: number }>();
  const pillarRowsApprovedByEmp = new Map<string, { score: number; weight: number }[]>();

  for (const e of employees) {
    const line: EmployeeLine = {
      profileId: e.id, employeeId: e.employeeId, name: e.name,
      departmentId: e.departmentId, departmentName: e.departmentName,
      months: emptyCounts(), kpiRows: emptyRows(), average: null,
    };
    const approvedScores: number[] = [];
    for (const m of months) {
      const all = dueByEmpMonth.get(`${e.id}|${m}`) ?? [];
      if (all.length === 0) continue;
      const inPillar = all.filter((r) => pillarMatch(pillar, r.pillar));
      if (inPillar.length === 0) continue;

      const states = all.map((r) => submissions.get(`${m}|${r.assignmentId}`));
      const state = monthState(states, approvalStage.get(`${e.id}|${m}`));
      line.months.eligible++;
      if (state === 'APPROVED') line.months.approved++;
      else if (state === 'AWAITING') line.months.awaiting++;
      else if (state === 'RETURNED') line.months.returned++;
      else {
        line.months.missing++;
        if (states.some(Boolean)) line.months.partial++;
      }

      for (const r of inPillar) {
        const s = submissions.get(`${m}|${r.assignmentId}`);
        line.kpiRows.due++;
        if (!s) line.kpiRows.missing++;
        else {
          line.kpiRows.submitted++;
          if (s.stage === 'APPROVED') line.kpiRows.approved++;
          if (s.stage !== 'APPROVED' && (s.submissionStatus === 'REJECTED' || s.submissionStatus === 'REOPENED')) line.kpiRows.returned++;
        }
        const key = r.pillar ?? 'NONE';
        const agg = pillarAgg.get(key) ?? { kpis: new Set<string>(), rowsDue: 0, rowsApproved: 0 };
        agg.kpis.add(r.kpiCode);
        agg.rowsDue++;
        if (state === 'APPROVED') agg.rowsApproved++;
        pillarAgg.set(key, agg);
      }

      if (state === 'APPROVED') {
        if (pillar === null) {
          const { finalScore } = employeeFinalScore(all.map((r) => ({ score: submissions.get(`${m}|${r.assignmentId}`)!.calculatedScore, weight: r.weight })));
          approvedScores.push(finalScore);
        } else {
          const list = pillarRowsApprovedByEmp.get(e.id) ?? [];
          for (const r of inPillar) list.push({ score: submissions.get(`${m}|${r.assignmentId}`)!.calculatedScore, weight: r.weight });
          pillarRowsApprovedByEmp.set(e.id, list);
        }
      }
    }
    if (pillar === null) line.average = mean(approvedScores);
    else {
      const w = weightedMean(pillarRowsApprovedByEmp.get(e.id) ?? []);
      line.average = w === null ? null : round2(w);
    }
    lines.push(line);
  }

  const months_ = emptyCounts();
  const rows_ = emptyRows();
  for (const l of lines) { addCounts(months_, l.months); addRows(rows_, l.kpiRows); }
  const eligibleLines = lines.filter((l) => l.months.eligible > 0);
  const included = lines.filter((l) => l.average !== null);

  // Per department (employees without one are grouped under "No department").
  const deptMap = new Map<string, DepartmentLine & { scores: number[] }>();
  for (const d of input.departmentsInScope) {
    deptMap.set(d.id, { id: d.id, name: d.name, headcount: 0, eligibleEmployees: 0, includedEmployees: 0, coverage: null, months: emptyCounts(), kpiRows: emptyRows(), average: null, scores: [] });
  }
  for (const l of lines) {
    const key = l.departmentId ?? '';
    let d = deptMap.get(key);
    if (!d) {
      d = { id: l.departmentId, name: l.departmentName ?? 'No department', headcount: 0, eligibleEmployees: 0, includedEmployees: 0, coverage: null, months: emptyCounts(), kpiRows: emptyRows(), average: null, scores: [] };
      deptMap.set(key, d);
    }
    d.headcount++;
    if (l.months.eligible > 0) d.eligibleEmployees++;
    if (l.average !== null) { d.includedEmployees++; d.scores.push(l.average); }
    addCounts(d.months, l.months);
    addRows(d.kpiRows, l.kpiRows);
  }
  const byDepartment: DepartmentLine[] = [...deptMap.values()]
    .map(({ scores, ...d }) => ({ ...d, coverage: pct(d.includedEmployees, d.eligibleEmployees), average: mean(scores) }))
    .sort((a, b) => (a.coverage ?? 101) - (b.coverage ?? 101) || b.eligibleEmployees - a.eligibleEmployees || a.name.localeCompare(b.name));

  const withIncluded = byDepartment.filter((d) => d.includedEmployees > 0).sort((a, b) => b.includedEmployees - a.includedEmployees);
  const largest = withIncluded.length && included.length
    ? { name: withIncluded[0].name, included: withIncluded[0].includedEmployees, share: round2((withIncluded[0].includedEmployees / included.length) * 100) }
    : null;

  const order = ['GROW_PROFITABILITY', 'OPERATING_SYSTEM_MATURITY', 'CUSTOMER_EXPERIENCE', 'NONE'];
  const pillars: PillarLine[] = [...pillarAgg.entries()]
    .map(([p, a]) => ({ pillar: p, kpis: a.kpis.size, rowsDue: a.rowsDue, rowsApproved: a.rowsApproved }))
    .sort((a, b) => order.indexOf(a.pillar) - order.indexOf(b.pillar));

  return {
    headcount: lines.length,
    eligibleEmployees: eligibleLines.length,
    includedEmployees: included.length,
    coverage: pct(included.length, eligibleLines.length),
    approvedAverage: mean(included.map((l) => l.average!)),
    averageMethod: pillar === null ? 'FINAL_SCORE' : 'PILLAR_WEIGHTED',
    months: months_,
    submissionCompletion: pct(months_.approved + months_.awaiting, months_.eligible),
    kpiRows: rows_,
    kpiSubmitRate: pct(rows_.submitted, rows_.due),
    departments: {
      // Real departments only; people without one are a separate "No department" line.
      inScope: byDepartment.filter((d) => d.id !== null).length,
      represented: byDepartment.filter((d) => d.id !== null && d.eligibleEmployees > 0).length,
      included: withIncluded.filter((d) => d.id !== null).length,
      largest,
    },
    status: completenessStatus(months_),
    pillars,
    byDepartment,
    employees: lines.filter((l) => l.months.eligible > 0),
  };
}
