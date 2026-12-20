import { NextRequest, NextResponse } from 'next/server';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { buildScorecards, scorecardScopeIds, rosterRow, scorecardDetail, type EmployeeScorecard } from '@/lib/scorecardData';
import { monthsOfQuarter } from '@/lib/finance';
import { BASELINE_SETTINGS, QUARTER_RE, currentQuarter, previousQuarter } from '@/lib/scorecardPolicy';
import { loadSettingRows, settingsForQuarter } from '@/lib/performanceProfiles';

export const dynamic = 'force-dynamic';

/**
 * Department-first quarterly Scorecard.
 *   ?quarter=2027-Q1                       directory / roster / own view, by scope
 *   ?quarter=..&departmentId=ID|none       one department's roster
 *   ?quarter=..&employeeId=EMP             one person's scorecard
 * Scope is unchanged from before: the caller, their direct reports, the
 * departments they run, or every department with dashboards.view_all. Only
 * achievement percentages leave this route - never financial amounts, never
 * any tier / reward / incentive value (those live in Rewards & Tiers).
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const sp = req.nextUrl.searchParams;
  // Old links used ?year=&quarter=N.
  let quarter = sp.get('quarter') || currentQuarter();
  if (/^[1-4]$/.test(quarter)) quarter = `${sp.get('year') || new Date().getFullYear()}-Q${quarter}`;
  if (!QUARTER_RE.test(quarter)) throw new ApiError(400, 'Quarter must look like 2027-Q1.');
  const months = monthsOfQuarter(quarter);

  const ids = await scorecardScopeIds(ctx);
  const cards = await buildScorecards(ids, quarter);
  const meId = ctx.profile?.id ?? null;
  const others = cards.filter((c) => c.profileId !== meId);

  const deptKey = (c: EmployeeScorecard) => c.departmentId ?? 'none';
  const deptMap = new Map<string, { id: string; name: string; rows: EmployeeScorecard[] }>();
  for (const c of cards) {
    const k = deptKey(c);
    const d = deptMap.get(k) ?? { id: k, name: c.departmentName ?? 'No department', rows: [] };
    d.rows.push(c);
    deptMap.set(k, d);
  }
  const departments = [...deptMap.values()].sort((a, b) => a.name.localeCompare(b.name));

  const settings = settingsForQuarter(await loadSettingRows(), quarter);
  const base = {
    quarter,
    months,
    previousQuarter: previousQuarter(quarter),
    settings,
    baseline: BASELINE_SETTINGS,
    selfEmployeeId: ctx.profile?.employeeId ?? null,
    multiDepartment: departments.length > 1,
    canListDepartment: others.length > 0,
  };

  const employeeView = async (c: EmployeeScorecard) => {
    const pq = previousQuarter(quarter);
    const [prev] = await buildScorecards([c.profileId], pq);
    return NextResponse.json({
      ...base,
      mode: 'EMPLOYEE',
      department: { id: deptKey(c), name: c.departmentName ?? 'No department' },
      employee: scorecardDetail(c),
      previous: prev
        ? { quarter: pq, total: prev.result.total, totalState: prev.result.totalState, kpi: prev.result.components[0].achievement }
        : null,
    });
  };

  const wantedEmp = sp.get('employeeId');
  if (wantedEmp) {
    const c = cards.find((x) => x.employeeId === wantedEmp);
    if (!c) throw new ApiError(403, "You cannot view that employee's scorecard.");
    return employeeView(c);
  }

  const wantedDept = sp.get('departmentId');
  const onlyDept = departments.length === 1 ? departments[0] : null;
  if (wantedDept || (others.length > 0 && onlyDept)) {
    const d = wantedDept ? deptMap.get(wantedDept) : onlyDept;
    if (!d) throw new ApiError(403, 'You cannot view that department.');
    return NextResponse.json({
      ...base,
      mode: 'ROSTER',
      department: { id: d.id, name: d.name },
      rows: d.rows.map(rosterRow).sort((a, b) => a.name.localeCompare(b.name)),
    });
  }

  if (others.length === 0) {
    const own = cards[0];
    if (!own) return NextResponse.json({ ...base, mode: 'NONE' });
    return employeeView(own);
  }

  return NextResponse.json({
    ...base,
    mode: 'DIRECTORY',
    departments: departments.map((d) => ({
      id: d.id,
      name: d.name,
      employees: d.rows.length,
      profiles: {
        FINANCIAL_KPI: d.rows.filter((r) => r.profile?.code === 'FINANCIAL_KPI').length,
        KPI_ONLY: d.rows.filter((r) => r.profile?.code === 'KPI_ONLY').length,
        NOT_SET: d.rows.filter((r) => !r.profile).length,
      },
      totals: {
        final: d.rows.filter((r) => r.result.totalState === 'FINAL').length,
        provisional: d.rows.filter((r) => r.result.totalState === 'PROVISIONAL').length,
        unavailable: d.rows.filter((r) => r.result.totalState === 'UNAVAILABLE' || r.result.totalState === 'PROFILE_NOT_SET').length,
      },
      kpiApproved: d.rows.filter((r) => r.result.components[0].achievement !== null).length,
      brands: [...new Set(d.rows.map((r) => r.company?.name).filter(Boolean))],
    })),
  });
});
