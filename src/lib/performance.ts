import { db } from '@/lib/db';
import { ApiError, type Ctx } from '@/lib/api';
import { getDueAssignments, configForMonth } from '@/lib/submissions';
import { employeeFinalScore, distributionBucket, round2 } from '@/lib/scoring';

const MAX_MONTHS = 24;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

function monthRange(from: string, to: string): string[] {
  const out: string[] = [];
  let [y, m] = from.split('-').map(Number);
  const [ty, tm] = to.split('-').map(Number);
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`);
    m++;
    if (m === 13) {
      m = 1;
      y++;
    }
    if (out.length > MAX_MONTHS) break;
  }
  return out;
}

/**
 * How a month reads for one person:
 *  - APPROVED  every KPI due is recorded and Compliance approved the month; the
 *              score is final and is the only kind that enters an average.
 *  - PENDING   something is recorded but the month is not final yet (partly
 *              filled in, or still working its way through approval).
 *  - NONE      nothing due, or nothing recorded yet.
 */
export type MonthState = 'APPROVED' | 'PENDING' | 'NONE';
export interface MonthCell {
  month: string;
  state: MonthState;
  score: number | null;
  /** How many KPIs were due that month (0 = nothing applicable). */
  due?: number;
}

export interface Member {
  profileId: string;
  employeeId: string;
  name: string;
  position: string | null;
  departmentId: string | null;
  departmentName: string | null;
  average: number | null;
  monthsCounted: number;
  monthsPending: number;
  monthly: MonthCell[];
}

export function summarize(m: Member[]) {
  const counted = m.filter((x) => x.average !== null);
  const average = counted.length ? round2(counted.reduce((s, x) => s + (x.average ?? 0), 0) / counted.length) : null;
  const bands: Record<string, number> = { EXCELLENT: 0, GOOD: 0, NEEDS_IMPROVEMENT: 0, CRITICAL: 0, NOT_SUBMITTED: 0 };
  for (const x of m) bands[distributionBucket(x.average)]++;
  return {
    average,
    employees: m.length,
    employeesCounted: counted.length,
    bands,
    pendingEmployees: m.filter((x) => x.monthsPending > 0).length,
  };
}

const byScoreDesc = (a: Member, b: Member) =>
  (b.average ?? -1) - (a.average ?? -1) || a.name.localeCompare(b.name);

/**
 * Monthly cells and averages for a list of employees over some months - the
 * same reading computePerformance does, for callers that decide the scope
 * themselves (Scorecard, Rewards & Tiers). Read-only.
 */
export async function buildMembers(ids: string[], months: string[]): Promise<Map<string, Member>> {
  const profiles = ids.length
    ? await db.employeeProfile.findMany({
        where: { id: { in: ids } },
        select: { id: true, employeeId: true, fullName: true, position: true, departmentId: true, department: { select: { name: true } } },
      })
    : [];
  const profileById = new Map(profiles.map((p) => [p.id, p]));

  // ---- monthly scores for all of them, a handful of queries in total --------
  const [dueByMonth, subs, approvals] = await Promise.all([
    Promise.all(months.map((mk) => getDueAssignments(mk, ids))),
    db.kpiSubmission.findMany({
      where: {
        submissionMonth: { in: months },
        employeeProfileId: { in: ids },
        submissionStatus: { not: 'DRAFT' },
      },
      select: {
        employeeProfileId: true,
        kpiAssignmentId: true,
        submissionMonth: true,
        calculatedScore: true,
        targetAtSubmission: true,
        thresholdAtSubmission: true,
        weightAtSubmission: true,
      },
    }),
    db.submissionApproval.findMany({
      where: { submissionMonth: { in: months }, employeeProfileId: { in: ids } },
      select: { employeeProfileId: true, submissionMonth: true, stage: true },
    }),
  ]);

  const subKey = (m: string, assignmentId: string) => `${m}|${assignmentId}`;
  const subMap = new Map(subs.map((s) => [subKey(s.submissionMonth, s.kpiAssignmentId), s]));
  const approved = new Set(
    approvals.filter((a) => a.stage === 'APPROVED').map((a) => `${a.employeeProfileId}|${a.submissionMonth}`)
  );

  const cells = new Map<string, MonthCell[]>(ids.map((id) => [id, []]));
  months.forEach((mk, i) => {
    const byEmp = new Map<string, typeof dueByMonth[number]>();
    for (const a of dueByMonth[i]) {
      const arr = byEmp.get(a.employeeProfileId) ?? [];
      arr.push(a);
      byEmp.set(a.employeeProfileId, arr);
    }
    for (const id of ids) {
      const due = byEmp.get(id) ?? [];
      const recorded = due.filter((a) => subMap.has(subKey(mk, a.id)));
      let cell: MonthCell = { month: mk, state: 'NONE', score: null, due: due.length };
      if (due.length > 0 && recorded.length > 0) {
        const complete = recorded.length === due.length;
        if (complete && approved.has(`${id}|${mk}`)) {
          const { finalScore } = employeeFinalScore(
            due.map((a) => {
              const s = subMap.get(subKey(mk, a.id))!;
              return { score: s.calculatedScore, weight: configForMonth(a, s).weight };
            })
          );
          cell = { month: mk, state: 'APPROVED', score: finalScore, due: due.length };
        } else {
          cell = { month: mk, state: 'PENDING', score: null, due: due.length };
        }
      }
      cells.get(id)!.push(cell);
    }
  });

  const memberOf = (id: string): Member | null => {
    const p = profileById.get(id);
    if (!p) return null;
    const monthly = cells.get(id) ?? [];
    const counted = monthly.filter((c) => c.state === 'APPROVED');
    return {
      profileId: p.id,
      employeeId: p.employeeId,
      name: p.fullName,
      position: p.position,
      departmentId: p.departmentId,
      departmentName: p.department?.name ?? null,
      average: counted.length ? round2(counted.reduce((s, c) => s + (c.score ?? 0), 0) / counted.length) : null,
      monthsCounted: counted.length,
      monthsPending: monthly.filter((c) => c.state === 'PENDING').length,
      monthly,
    };
  };

  const out = new Map<string, Member>();
  for (const id of ids) {
    const m = memberOf(id);
    if (m) out.set(id, m);
  }
  return out;
}

/**
 * computePerformance(ctx, from, to)  (served by GET /api/performance)
 *
 * Average score over a range of months, for the caller and for whoever they
 * look after:
 *  - everyone: their own score
 *  - a line manager: the people who report straight to them
 *  - a department head: everyone in the departments they run
 *  - company-wide viewers (dashboards.view_all): every department
 *
 * A person's average is the mean of their approved monthly final scores in the
 * range; a department's is the mean of its people's averages. Months still in
 * review are shown but never counted, so a number only moves once it is final.
 * This reads nothing the caller could not already see on Submissions - it only
 * summarises it - and needs no schema change.
 */
export async function computePerformance(ctx: Ctx, from: string, to: string) {
  if (!MONTH_RE.test(from) || !MONTH_RE.test(to)) throw new ApiError(400, 'from and to must be months like 2026-03.');
  if (from > to) throw new ApiError(400, 'The first month must not come after the last month.');
  const months = monthRange(from, to);
  if (months.length > MAX_MONTHS) throw new ApiError(400, `Pick at most ${MAX_MONTHS} months at a time.`);

  const me = ctx.profile;
  const seeAllDepartments = ctx.perms.has('dashboards.view_all');

  // ---- who is in view -------------------------------------------------------
  const reports = me
    ? await db.employeeProfile.findMany({
        where: { directManagerEmployeeId: me.employeeId, isActive: true },
        select: { id: true },
      })
    : [];
  const reportIds = new Set(reports.map((r) => r.id));

  const departmentRows = await db.department.findMany({
    where: seeAllDepartments
      ? { isActive: true }
      : { id: { in: ctx.managedDepartmentIds.length ? ctx.managedDepartmentIds : ['-'] }, isActive: true },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  const deptEmployees = departmentRows.length
    ? await db.employeeProfile.findMany({
        where: { departmentId: { in: departmentRows.map((d) => d.id) }, isActive: true },
        select: { id: true },
      })
    : [];

  const scopeIds = new Set<string>([...reportIds, ...deptEmployees.map((e) => e.id)]);
  if (me) scopeIds.add(me.id);
  const ids = [...scopeIds];

  const built = await buildMembers(ids, months);
  const memberOf = (id: string): Member | null => built.get(id) ?? null;

  const mine = me ? memberOf(me.id) : null;
  const teamMembers = [...reportIds].map(memberOf).filter((x): x is Member => !!x).sort(byScoreDesc);
  const departments = departmentRows.map((d) => {
    const members = deptEmployees
      .map((e) => e.id)
      .map(memberOf)
      .filter((x): x is Member => !!x && x.departmentId === d.id)
      .sort(byScoreDesc);
    return { id: d.id, name: d.name, ...summarize(members), members };
  });

  return {
    from,
    to,
    months,
    me: mine,
    team: teamMembers.length ? { ...summarize(teamMembers), members: teamMembers } : null,
    departments,
  };
}

export type PerformanceReport = Awaited<ReturnType<typeof computePerformance>>;
