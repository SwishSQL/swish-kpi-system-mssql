import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { requireFinanceAccess, MONTH_RE } from '@/lib/financeAccess';
import { ratio, quarterOfMonth, quarterResult } from '@/lib/finance';
import { monthsOfQuarter } from '@/lib/finance';

export const dynamic = 'force-dynamic';

/**
 * Confidential: amounts for one month, every active company. Needs a finance
 * permission. Also returns the quarter-to-date coverage for the same month.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requireFinanceAccess(ctx);
  const month = req.nextUrl.searchParams.get('month') || '';
  if (!MONTH_RE.test(month)) throw new ApiError(400, 'Choose a month.');
  const quarter = quarterOfMonth(month);
  const [companies, rows] = await Promise.all([
    db.company.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),
    db.companyFinance.findMany({ where: { month: { in: monthsOfQuarter(quarter) } } }),
  ]);
  const byKey = new Map(rows.map((r) => [`${r.companyId}|${r.month}`, r]));
  const out = companies.map((c) => {
    const r = byKey.get(`${c.id}|${month}`);
    const q = quarterResult(rows.filter((x) => x.companyId === c.id), quarter);
    return {
      companyId: c.id,
      code: c.code,
      name: c.name,
      record: r
        ? {
            id: r.id,
            status: r.status,
            salesTarget: r.salesTarget,
            salesActual: r.salesActual,
            ebitdaTarget: r.ebitdaTarget,
            ebitdaActual: r.ebitdaActual,
            salesPct: ratio(r.salesActual, r.salesTarget),
            ebitdaPct: ratio(r.ebitdaActual, r.ebitdaTarget),
            evidence: r.evidence,
            note: r.note,
            publishedAt: r.publishedAt,
            updatedAt: r.updatedAt,
          }
        : null,
      quarter: q,
    };
  });
  return NextResponse.json({
    month,
    quarter,
    companies: out,
    can: {
      targets: ctx.perms.has('finance.targets'),
      enter: ctx.perms.has('finance.enter'),
      approve: ctx.perms.has('finance.approve'),
    },
  });
});
