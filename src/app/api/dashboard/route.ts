import { NextRequest, NextResponse } from 'next/server';
import { wrap, getCtx } from '@/lib/api';
import { loadCompleteness } from '@/lib/completenessData';

export const dynamic = 'force-dynamic';

/**
 * GET /api/dashboard?month=YYYY-MM | quarter=YYYY-Qn
 *     [&departmentId=…][&brandId=…|none][&pillar=CODE|NONE]
 *
 * Reporting completeness for the Dashboard's "Reporting completeness" panel:
 * eligible employees, who is in the approved score, approval and submission
 * coverage, pending / returned / missing months, department representation and
 * a Final / Provisional / Incomplete status - always with numerator,
 * denominator, period and scope. Read-only.
 *
 * This route used to compute month completion and KPI submit rates for a
 * dashboard that no longer called it; the same definitions are kept (KPI
 * results submitted / due, due KPIs from getDueAssignments, approval from the
 * month's SubmissionApproval), now over the Dashboard's own visibility - the
 * people /api/performance shows - so the panel and the score below it share
 * one population. See src/lib/completeness.ts for every definition.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const sp = req.nextUrl.searchParams;
  return NextResponse.json(
    await loadCompleteness(ctx, {
      month: sp.get('month'),
      quarter: sp.get('quarter'),
      departmentId: sp.get('departmentId'),
      brandId: sp.get('brandId'),
      pillar: sp.get('pillar'),
    })
  );
});
