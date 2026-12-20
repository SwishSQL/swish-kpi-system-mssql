import { db } from '@/lib/db';
import type { Ctx } from '@/lib/api';
import { buildMembers, type Member } from '@/lib/performance';
import { currentCompanyMap } from '@/lib/companyQueries';
import { monthsOfQuarter, ratio } from '@/lib/finance';
import { profilesForQuarter, loadSettingRows, settingsForQuarter, type EffectiveProfile } from '@/lib/performanceProfiles';
import {
  computeScorecard,
  statusText,
  type ComponentInput,
  type ComponentMonth,
  type ScorecardResult,
} from '@/lib/scorecardPolicy';

/**
 * Builds the quarterly scorecard of each employee from existing data only:
 * approved monthly KPI scores (performance.ts), PUBLISHED monthly brand
 * finance (percentages only - amounts never leave this module), the
 * employee's Performance Profile for the quarter and the scorecard settings
 * in force. Every screen and export calls this, so they cannot disagree.
 * Read-only: no writes, no audit, no caching.
 */

export interface FinanceMonthView {
  month: string;
  /** PUBLISHED | PENDING (submitted, awaiting approval) | UNPUBLISHED (draft/returned) | NONE | INVALID (zero/negative target) */
  status: 'PUBLISHED' | 'PENDING' | 'UNPUBLISHED' | 'NONE' | 'INVALID';
  salesPct: number | null;
  ebitdaPct: number | null;
}

export interface EmployeeScorecard {
  profileId: string;
  employeeId: string;
  name: string;
  position: string | null;
  departmentId: string | null;
  departmentName: string | null;
  company: { id: string; code: string; name: string; type: string } | null;
  profile: EffectiveProfile | null;
  result: ScorecardResult;
  status: string;
  kpiMonths: Member['monthly'];
  financeMonths: FinanceMonthView[] | null;
}

export async function buildScorecards(ids: string[], quarter: string): Promise<EmployeeScorecard[]> {
  if (!ids.length) return [];
  const months = monthsOfQuarter(quarter);
  const [members, brandOf, companies, finRows, profiles, settingRows] = await Promise.all([
    buildMembers(ids, months),
    currentCompanyMap(quarter, ids),
    db.company.findMany({ select: { id: true, code: true, name: true, companyType: true } }),
    db.companyFinance.findMany({
      where: { month: { in: months } },
      select: { companyId: true, month: true, status: true, salesActual: true, salesTarget: true, ebitdaActual: true, ebitdaTarget: true },
    }),
    profilesForQuarter(quarter, ids),
    loadSettingRows(),
  ]);
  const settings = settingsForQuarter(settingRows, quarter);
  const cById = new Map(companies.map((c) => [c.id, c]));

  // Brand finance per company, percentages only.
  const financeCache = new Map<string, FinanceMonthView[]>();
  const financeFor = (companyId: string): FinanceMonthView[] => {
    const hit = financeCache.get(companyId);
    if (hit) return hit;
    const rows = months.map((m): FinanceMonthView => {
      const r = finRows.find((x) => x.companyId === companyId && x.month === m);
      if (!r) return { month: m, status: 'NONE', salesPct: null, ebitdaPct: null };
      if (r.status !== 'PUBLISHED') {
        return { month: m, status: r.status === 'SUBMITTED' ? 'PENDING' : 'UNPUBLISHED', salesPct: null, ebitdaPct: null };
      }
      const salesPct = ratio(r.salesActual, r.salesTarget);
      const ebitdaPct = ratio(r.ebitdaActual, r.ebitdaTarget);
      return { month: m, status: salesPct === null && ebitdaPct === null ? 'INVALID' : 'PUBLISHED', salesPct, ebitdaPct };
    });
    financeCache.set(companyId, rows);
    return rows;
  };

  const finInput = (key: 'SALES' | 'EBITDA', fm: FinanceMonthView[] | null): ComponentInput => {
    if (!fm) {
      return { key, required: 3, months: months.map((m) => ({ month: m, value: null, state: 'NONE' as const })), unavailableReason: 'No brand for this department' };
    }
    const cm: ComponentMonth[] = fm.map((f) => {
      const v = key === 'SALES' ? f.salesPct : f.ebitdaPct;
      if (f.status === 'PUBLISHED' && v !== null) return { month: f.month, value: v, state: 'PUBLISHED' };
      if (f.status === 'PUBLISHED' || f.status === 'INVALID') return { month: f.month, value: null, state: 'INVALID' };
      return { month: f.month, value: null, state: f.status === 'PENDING' ? 'PENDING' : f.status === 'NONE' ? 'NONE' : 'UNPUBLISHED' };
    });
    return { key, required: 3, months: cm, unavailableReason: 'No published month yet' };
  };

  const out: EmployeeScorecard[] = [];
  for (const id of ids) {
    const m = members.get(id);
    if (!m) continue;
    const link = brandOf.get(id);
    const c = link ? cById.get(link.companyId) ?? null : null;
    const fm = c ? financeFor(c.id) : null;
    const kpiMonths: ComponentMonth[] = m.monthly.map((cell) => {
      if ((cell.due ?? 0) === 0) return { month: cell.month, value: null, state: 'NOT_APPLICABLE' };
      if (cell.state === 'APPROVED') return { month: cell.month, value: cell.score, state: 'APPROVED' };
      return { month: cell.month, value: null, state: cell.state === 'PENDING' ? 'PENDING' : 'NONE' };
    });
    const kpiRequired = kpiMonths.filter((x) => x.state !== 'NOT_APPLICABLE').length;
    const profile = profiles.get(id) ?? null;
    const result = computeScorecard(profile?.code ?? null, profile ? settings[profile.code] : null, [
      { key: 'KPI', required: kpiRequired, months: kpiMonths, unavailableReason: kpiRequired ? 'No approved month yet' : 'No KPIs assigned this quarter' },
      finInput('SALES', fm),
      finInput('EBITDA', fm),
    ]);
    out.push({
      profileId: m.profileId,
      employeeId: m.employeeId,
      name: m.name,
      position: m.position,
      departmentId: m.departmentId,
      departmentName: m.departmentName,
      company: c ? { id: c.id, code: c.code, name: c.name, type: c.companyType } : null,
      profile,
      result,
      status: statusText(result),
      kpiMonths: m.monthly,
      financeMonths: fm,
    });
  }
  return out;
}

/**
 * Who a caller may see on the Scorecard - unchanged from before: themselves,
 * their direct reports, the departments they run, or every department with
 * dashboards.view_all. Active employees only.
 */
export async function scorecardScopeIds(ctx: Ctx): Promise<string[]> {
  const me = ctx.profile;
  const seeAll = ctx.perms.has('dashboards.view_all');
  const ids = new Set<string>();
  if (me) ids.add(me.id);
  const [reports, deptEmployees] = await Promise.all([
    me ? db.employeeProfile.findMany({ where: { directManagerEmployeeId: me.employeeId, isActive: true }, select: { id: true } }) : [],
    seeAll || ctx.managedDepartmentIds.length
      ? db.employeeProfile.findMany({
          where: {
            isActive: true,
            ...(seeAll ? {} : { departmentId: { in: ctx.managedDepartmentIds } }),
            department: { isActive: true },
          },
          select: { id: true },
        })
      : [],
  ]);
  for (const r of reports) ids.add(r.id);
  for (const r of deptEmployees) ids.add(r.id);
  return [...ids];
}

/** Every active employee - the population of Rewards & Tiers (Admin/HR only). */
export async function allActiveEmployeeIds(): Promise<string[]> {
  const rows = await db.employeeProfile.findMany({ where: { isActive: true }, select: { id: true } });
  return rows.map((r) => r.id);
}

/** One roster / export row (performance only - no incentive fields). */
export function rosterRow(c: EmployeeScorecard) {
  const [k, s, e] = c.result.components;
  return {
    employeeId: c.employeeId,
    name: c.name,
    position: c.position,
    department: c.departmentName,
    profile: c.profile ? { code: c.profile.code, label: c.profile.label } : null,
    kpi: { value: k.achievement, state: k.state },
    sales: { value: s.achievement, state: s.state },
    ebitda: { value: e.achievement, state: e.state },
    total: c.result.total,
    totalState: c.result.totalState,
    status: c.status,
  };
}

/** The employee detail payload of the Scorecard (performance only). */
export function scorecardDetail(c: EmployeeScorecard) {
  return {
    employeeId: c.employeeId,
    name: c.name,
    position: c.position,
    department: c.departmentName,
    company: c.company,
    profile: c.profile,
    result: c.result,
    status: c.status,
    kpiMonths: c.kpiMonths,
    financeMonths: c.financeMonths,
  };
}
