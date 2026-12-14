import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { getVisibleScope } from '@/lib/access';
import { getDueAssignments, configForMonth } from '@/lib/submissions';
import { monthsOfQuarter, quarterResult } from '@/lib/finance';
import { companyAt } from '@/lib/companies';

export const dynamic = 'force-dynamic';

/**
 * Strategic-pillar view of APPROVED results for one quarter, for everyone the
 * caller is allowed to see (same scope as the Submissions screens).
 *
 * Returns the approved KPI rows (employee x KPI x month) with their company,
 * department and pillar so the page can drill Company > Pillar > Department >
 * Employee > KPI without another round trip, plus - for each company - its
 * published Sales / EBITDA percentages. No financial amount is ever returned.
 *
 * Pillar achievement = weighted mean of the KPI scores in that pillar (the
 * assignment weight at submission as the weight), employee by employee, then
 * the mean across employees. Months not approved yet are not counted.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const sp = req.nextUrl.searchParams;
  const year = Number(sp.get('year')) || new Date().getFullYear();
  const q = Number(sp.get('quarter')) || Math.ceil((new Date().getMonth() + 1) / 3);
  if (q < 1 || q > 4) throw new ApiError(400, 'Quarter must be 1-4.');
  const quarter = `${year}-Q${q}`;
  const months = monthsOfQuarter(quarter);

  const scope = await getVisibleScope(ctx, false);
  const ids = scope.employeeProfileIds;

  const dueByMonth = await Promise.all(months.map((m) => getDueAssignments(m, ids)));
  const profileIds = [...new Set(dueByMonth.flat().map((a) => a.employeeProfileId))];

  const [profiles, subs, approvals, links, companies, fin] = await Promise.all([
    db.employeeProfile.findMany({ where: { id: { in: profileIds } }, include: { department: true } }),
    db.kpiSubmission.findMany({
      where: { submissionMonth: { in: months }, employeeProfileId: { in: profileIds }, submissionStatus: { not: 'DRAFT' } },
      select: { id: true, kpiAssignmentId: true, submissionMonth: true, calculatedScore: true, weightAtSubmission: true, targetAtSubmission: true, thresholdAtSubmission: true },
    }),
    db.submissionApproval.findMany({
      where: { submissionMonth: { in: months }, employeeProfileId: { in: profileIds }, stage: 'APPROVED' },
      select: { employeeProfileId: true, submissionMonth: true },
    }),
    db.employeeCompany.findMany({ where: { employeeProfileId: { in: profileIds } } }),
    db.company.findMany(),
    db.companyFinance.findMany({ where: { month: { in: months }, status: 'PUBLISHED' } }),
  ]);
  const pById = new Map(profiles.map((p) => [p.id, p]));
  const cById = new Map(companies.map((c) => [c.id, c]));
  const subByKey = new Map(subs.map((s) => [`${s.submissionMonth}|${s.kpiAssignmentId}`, s]));
  const approved = new Set(approvals.map((a) => `${a.employeeProfileId}|${a.submissionMonth}`));
  const linksBy = new Map<string, typeof links>();
  for (const l of links) linksBy.set(l.employeeProfileId, [...(linksBy.get(l.employeeProfileId) ?? []), l]);

  const rows: any[] = [];
  months.forEach((m, i) => {
    for (const a of dueByMonth[i]) {
      if (!approved.has(`${a.employeeProfileId}|${m}`)) continue;
      const s = subByKey.get(`${m}|${a.id}`);
      if (!s) continue;
      const p = pById.get(a.employeeProfileId);
      if (!p) continue;
      const link = companyAt(linksBy.get(p.id) ?? [], quarter);
      const c = link ? cById.get(link.companyId) : null;
      rows.push({
        employeeId: p.employeeId, name: p.fullName,
        departmentId: p.departmentId, department: p.department?.name ?? null,
        companyId: c?.id ?? null, company: c?.name ?? null,
        pillar: a.kpi.strategicPillar ?? null,
        kpiCode: a.kpi.kpiCode, kpiName: a.kpi.kpiName,
        projectReference: a.projectReference ?? null,
        month: m,
        score: s.calculatedScore,
        weight: configForMonth(a, s).weight,
        target: configForMonth(a, s).target,
        submissionId: s.id,
      });
    }
  });

  const finance = companies
    .filter((c) => c.isActive)
    .map((c) => {
      const r = quarterResult(fin.filter((x) => x.companyId === c.id), quarter);
      return { companyId: c.id, name: c.name, salesPct: r.salesPct, ebitdaPct: r.ebitdaPct, state: r.state, publishedMonths: r.publishedMonths };
    });

  return NextResponse.json({
    year, quarter: q, quarterKey: quarter, months, rows, finance,
    companies: companies.filter((c) => c.isActive).map((c) => ({ id: c.id, name: c.name })),
    unclassifiedKpiRows: rows.filter((r) => !r.pillar).length,
    unassignedCompanyEmployees: new Set(rows.filter((r) => !r.companyId).map((r) => r.employeeId)).size,
  });
});
