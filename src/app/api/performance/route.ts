import { NextRequest, NextResponse } from 'next/server';
import { wrap, getCtx } from '@/lib/api';
import { computePerformance } from '@/lib/performance';

export const dynamic = 'force-dynamic';

/** GET /api/performance?from=YYYY-MM&to=YYYY-MM - see computePerformance. */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const sp = req.nextUrl.searchParams;
  return NextResponse.json(await computePerformance(ctx, sp.get('from') ?? '', sp.get('to') ?? ''));
});
