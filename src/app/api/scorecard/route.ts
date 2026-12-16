import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { computePerformance } from '@/lib/performance';
import { currentCompanyMap } from '@/lib/companyQueries';
import { monthsOfQuarter, quarterResult, ratio } from '@/lib/finance';

export const dynamic = 'force-dynamic';

/**
 * Quarterly scorecard: three separate percentages and never a combined score.
 *   Sales / EBITDA - the brand of the employee's department for that quarter, from PUBLISHED
 *                    months only. Only percentages leave this route, never an
 *                    amount, whoever asks.
 *   KPI            - the existing approved monthly scores, averaged.
 * Who can be looked at is exactly who computePerformance already shows the
 * caller: themselves, their direct reports, their departments (or everyone).
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const sp = req.nextUrl.searchParams;
  const year = Number(sp.get('year')) || new Date().getFullYear();
  const q = Number(sp.get('quarter')) || Math.ceil((new Date().getMonth() + 1) / 3);
  if (q < 1 || q > 4) throw new ApiError(400, 'Quarter must be 1-4.');
  const quarter = `${year}-Q${q}`;
  const months = monthsOfQuarter(quarter);

  const perf = await computePerformance(ctx, months[0], months[2]);
  const people = new Map<string, any>();
  if (perf.me) people.set(perf.me.profileId, perf.me);
  for (const m of perf.team?.members ?? []) people.set(m.profileId, m);
  for (const d of perf.departments) for (const m of d.members) people.set(m.profileId, m);
  const list = [...people.values()];

  const wantedId = sp.get('employeeId');
  const selected = (wantedId && list.find((p) => p.employeeId === wantedId)) || perf.me || list[0] || null;
  if (wantedId && !list.find((p) => p.employeeId === wantedId)) {
    throw new ApiError(403, 'You cannot view that employee\'s scorecard.');
  }

  // Brand of every listed person for this quarter: their department's brand
  // (history rows, latest <= quarter).
  const ids = list.map((p) => p.profileId);
  const brandOf = ids.length ? await currentCompanyMap(quarter, ids) : new Map<string, { companyId: string }>();
  const companies = await db.company.findMany();
  const cById = new Map(companies.map((c) => [c.id, c]));
  const companyOf = (profileId: string) => {
    const link = brandOf.get(profileId);
    return link ? cById.get(link.companyId) ?? null : null;
  };

  const fin = await db.companyFinance.findMany({ where: { month: { in: months }, status: 'PUBLISHED' } });
  const financeFor = (companyId: string | null) => {
    if (!companyId) return null;
    const rows = fin.filter((r) => r.companyId === companyId);
    return {
      ...quarterResult(rows, quarter),
      // Monthly percentages only - no amounts.
      monthly: months.map((m) => {
        const r = rows.find((x) => x.month === m);
        return { month: m, published: !!r, salesPct: r ? ratio(r.salesActual, r.salesTarget) : null, ebitdaPct: r ? ratio(r.ebitdaActual, r.ebitdaTarget) : null };
      }),
    };
  };

  const kpiOf = (p: any) => {
    const applicable = p.monthly.filter((c: any) => (c.due ?? 0) > 0);
    const partial = p.average != null && (p.monthsPending > 0 || p.monthsCounted < applicable.length);
    return {
      score: p.average,
      status: p.average == null ? 'NO_APPROVED_SCORE' : partial ? 'PROVISIONAL' : 'COMPLETE',
      approvedMonths: p.monthsCounted,
      applicableMonths: applicable.length,
      monthly: p.monthly.map((c: any) => ({ month: c.month, state: c.state, score: c.score, due: c.due ?? 0 })),
    };
  };

  const view = (p: any) => {
    const c = companyOf(p.profileId);
    const f = financeFor(c?.id ?? null);
    return {
      employeeId: p.employeeId, name: p.name, position: p.position, department: p.departmentName,
      company: c ? { id: c.id, code: c.code, name: c.name } : null,
      finance: f,
      kpi: kpiOf(p),
    };
  };

  return NextResponse.json({
    year, quarter: q, quarterKey: quarter, months,
    selected: selected ? view(selected) : null,
    employees: list
      .map((p) => {
        const v = view(p);
        return { employeeId: v.employeeId, name: v.name, department: v.department, company: v.company, salesPct: v.finance?.salesPct ?? null, ebitdaPct: v.finance?.ebitdaPct ?? null, financeState: v.finance?.state ?? null, kpiScore: v.kpi.score, kpiStatus: v.kpi.status };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
    canPickEmployee: list.length > 1,
  });
});
