import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { wrap, getCtx } from '@/lib/api';
import { approveOne } from '@/lib/kpiReview';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ comment: z.string().max(1000).optional() });

/**
 * Signs off ONE KPI. The rules (who may act at which stage, which stages are
 * skipped for this employee, what a rejected KPI means) live in approveOne().
 */
export const POST = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  const body = bodySchema.parse(await req.json().catch(() => ({})));
  return NextResponse.json(await approveOne(ctx, params.id, body.comment ?? ''));
});
