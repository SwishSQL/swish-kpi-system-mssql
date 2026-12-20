import { db } from './db';
import { ApiError, type Ctx } from './api';
import { getDueAssignments, configForMonth } from './submissions';
import { currentCompanyMap } from './companyQueries';
import { monthsOfQuarter, quarterOfMonth } from './finance';
import { PILLAR_CODES, pillarLabel, quarterLabel } from './companies';
import { computeCompleteness, type CDueRow, type CSubmission } from './completeness';

/** SQL Server takes at most ~2100 parameters per query; longer id lists read everyone and filter here. */
const MAX_IN = 1500;

export type ScopeKind = 'COMPANY' | 'DEPARTMENTS' | 'TEAM' | 'SELF' | 'NONE';

export interface DashboardScope {
  ids: string[];
  kind: ScopeKind;
  label: string;
  departments: { id: string; name: string }[];
}

/**
 * Who the Dashboard shows - the same people computePerformance()
 * (src/lib/performance.ts, served by /api/performance) puts in view, so the
 * completeness panel and the score below it describe one population:
 *  - everyone: themselves
 *  - a line manager: the people who report straight to them
 *  - a department head: everyone in the departments they run
 *  - dashboards.view_all: every active department
 */
export async function dashboardScope(ctx: Ctx): Promise<DashboardScope> {
  const me = ctx.profile;
  const seeAll = ctx.perms.has('dashboards.view_all');
  const reports = me
    ? await db.employeeProfile.findMany({ where: { directManagerEmployeeId: me.employeeId, isActive: true }, select: { id: true } })
    : [];
  const departments = await db.department.findMany({
    where: seeAll
      ? { isActive: true }
      : { id: { in: ctx.managedDepartmentIds.length ? ctx.managedDepartmentIds : ['-'] }, isActive: true },
    select: { id: true, name: true },
    orderBy: { name: 'asc' },
  });
  const deptEmployees = departments.length
    ? await db.employeeProfile.findMany({
        where: { isActive: true, ...(departments.length <= MAX_IN ? { departmentId: { in: departments.map((d) => d.id) } } : { departmentId: { not: null } }) },
        select: { id: true, departmentId: true },
      })
    : [];
  const deptIds = new Set(departments.map((d) => d.id));
  const ids = new Set<string>([...reports.map((r) => r.id), ...deptEmployees.filter((e) => e.departmentId && deptIds.has(e.departmentId)).map((e) => e.id)]);
  if (me) ids.add(me.id);

  let kind: ScopeKind = 'NONE';
  let label = 'Nobody in view';
  if (seeAll) { kind = 'COMPANY'; label = 'Whole company (every active department)'; }
  else if (departments.length) {
    kind = 'DEPARTMENTS';
    label = `${departments.length === 1 ? departments[0].name : `${departments.length} departments you manage`}${reports.length ? ' and your direct reports' : ''}`;
  } else if (reports.length) { kind = 'TEAM'; label = 'You and your direct reports'; }
  else if (me) { kind = 'SELF'; label = 'Only you'; }
  return { ids: [...ids], kind, label, departments };
}

export interface CompletenessQuery {
  month?: string | null;
  quarter?: string | null;
  departmentId?: string | null;
  /** A brand id, or 'none' for employees whose department has no brand. */
  brandId?: string | null;
  /** A pillar code, or 'NONE' for KPIs not classified. */
  pillar?: string | null;
}

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export async function loadCompleteness(ctx: Ctx, q: CompletenessQuery) {
  // ---- period: one month or one quarter, so a brand (set per quarter) is unambiguous
  let kind: 'month' | 'quarter';
  let key: string;
  let months: string[];
  let label: string;
  if (q.quarter) {
    if (!/^\d{4}-Q[1-4]$/.test(q.quarter)) throw new ApiError(400, 'quarter must look like 2026-Q4.');
    kind = 'quarter'; key = q.quarter; months = monthsOfQuarter(q.quarter); label = quarterLabel(q.quarter);
  } else {
    if (!q.month || !/^\d{4}-(0[1-9]|1[0-2])$/.test(q.month)) throw new ApiError(400, 'month=YYYY-MM or quarter=YYYY-Qn is required.');
    kind = 'month'; key = q.month; months = [q.month]; label = `${MONTH_NAMES[Number(q.month.slice(5)) - 1]} ${q.month.slice(0, 4)}`;
  }
  const quarter = quarterOfMonth(months[0]);
  const pillar = q.pillar || null;
  if (pillar && pillar !== 'NONE' && !PILLAR_CODES.includes(pillar)) throw new ApiError(400, 'Unknown strategic pillar.');

  const scope = await dashboardScope(ctx);
  const [profiles, brands, brandOf] = await Promise.all([
    scope.ids.length
      ? db.employeeProfile.findMany({
          where: scope.ids.length <= MAX_IN ? { id: { in: scope.ids } } : {},
          select: { id: true, employeeId: true, fullName: true, departmentId: true, department: { select: { name: true } } },
          orderBy: { fullName: 'asc' },
        })
      : Promise.resolve([]),
    db.company.findMany({ where: { isActive: true }, select: { id: true, name: true }, orderBy: { name: 'asc' } }),
    currentCompanyMap(quarter, scope.ids),
  ]);
  const scopeSet = new Set(scope.ids);
  const inScope = profiles.filter((p) => scopeSet.has(p.id));

  // Filter options come from the unfiltered scope, so a filter can always be undone.
  const deptOptions = new Map(scope.departments.map((d) => [d.id, d.name]));
  for (const p of inScope) if (p.departmentId && p.department) deptOptions.set(p.departmentId, p.department.name);

  const population = inScope.filter((p) => {
    if (q.departmentId && p.departmentId !== q.departmentId) return false;
    if (q.brandId) {
      const b = brandOf.get(p.id)?.companyId ?? null;
      if (q.brandId === 'none' ? b !== null : b !== q.brandId) return false;
    }
    return true;
  });
  const ids = population.map((p) => p.id);
  const idSet = new Set(ids);
  const listed = ids.length <= MAX_IN ? ids : null;

  const [dueByMonth, subs, approvals] = ids.length
    ? await Promise.all([
        Promise.all(months.map((m) => getDueAssignments(m, listed))),
        db.kpiSubmission.findMany({
          where: { submissionMonth: { in: months }, submissionStatus: { not: 'DRAFT' }, ...(listed ? { employeeProfileId: { in: listed } } : {}) },
          select: {
            employeeProfileId: true, kpiAssignmentId: true, submissionMonth: true, submissionStatus: true, stage: true,
            calculatedScore: true, weightAtSubmission: true, targetAtSubmission: true, thresholdAtSubmission: true,
          },
        }),
        db.submissionApproval.findMany({
          where: { submissionMonth: { in: months }, ...(listed ? { employeeProfileId: { in: listed } } : {}) },
          select: { employeeProfileId: true, submissionMonth: true, stage: true },
        }),
      ])
    : [months.map(() => []), [], []];

  const subByKey = new Map<string, (typeof subs)[number]>();
  for (const s of subs) if (idSet.has(s.employeeProfileId)) subByKey.set(`${s.submissionMonth}|${s.kpiAssignmentId}`, s);
  const submissions = new Map<string, CSubmission>(
    [...subByKey.entries()].map(([k, s]) => [k, { submissionStatus: s.submissionStatus, stage: s.stage, calculatedScore: s.calculatedScore }])
  );
  const approvalStage = new Map<string, string>();
  for (const a of approvals) if (idSet.has(a.employeeProfileId)) approvalStage.set(`${a.employeeProfileId}|${a.submissionMonth}`, a.stage);

  const due: CDueRow[] = [];
  months.forEach((m, i) => {
    for (const a of dueByMonth[i]) {
      if (!idSet.has(a.employeeProfileId)) continue;
      due.push({
        employeeProfileId: a.employeeProfileId,
        assignmentId: a.id,
        month: m,
        kpiCode: a.kpi.kpiCode,
        pillar: a.kpi.strategicPillar ?? null,
        weight: configForMonth(a, subByKey.get(`${m}|${a.id}`)).weight,
      });
    }
  });

  const completeness = computeCompleteness({
    months,
    employees: population.map((p) => ({ id: p.id, employeeId: p.employeeId, name: p.fullName, departmentId: p.departmentId, departmentName: p.department?.name ?? null })),
    due,
    submissions,
    approvalStage,
    pillar,
    departmentsInScope: scope.departments.filter((d) => !q.departmentId || d.id === q.departmentId),
  });

  const brandName = q.brandId === 'none' ? 'No brand' : q.brandId ? brands.find((b) => b.id === q.brandId)?.name ?? 'Unknown brand' : 'All brands';
  return {
    period: { kind, key, months, label, quarter },
    scope: { kind: scope.kind, label: scope.label },
    filters: {
      departmentId: q.departmentId || null,
      departmentName: q.departmentId ? deptOptions.get(q.departmentId) ?? 'Unknown department' : 'All departments',
      brandId: q.brandId || null,
      brandName,
      pillar,
      pillarName: pillar === null ? 'All pillars' : pillar === 'NONE' ? 'Not classified' : pillarLabel(pillar),
    },
    options: {
      brands,
      departments: [...deptOptions.entries()].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name)),
    },
    completeness,
  };
}

export type CompletenessReport = Awaited<ReturnType<typeof loadCompleteness>>;
