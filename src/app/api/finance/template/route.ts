import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { MONTH_RE } from '@/lib/financeAccess';

export const dynamic = 'force-dynamic';

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  if (!ctx.perms.has('finance.enter') && !ctx.perms.has('finance.targets')) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }
  const month = req.nextUrl.searchParams.get('month') || '';
  const m = MONTH_RE.test(month) ? month : '';
  const companies = await db.company.findMany({ where: { isActive: true }, orderBy: { code: 'asc' } });
  const rows = [
    ['Brand Code', 'Month', 'Sales Target', 'Sales Actual', 'EBITDA Target', 'EBITDA Actual', 'Evidence Reference'],
    ...companies.map((c) => [c.code, m, '', '', '', '', '']),
  ];
  const csv = '\uFEFF' + rows.map((r) => r.join(',')).join('\r\n');
  return new NextResponse(csv, {
    headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="SWiSH_Monthly_Financial_Template.csv"' },
  });
});
