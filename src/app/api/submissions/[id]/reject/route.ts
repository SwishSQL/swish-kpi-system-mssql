import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { wrap, getCtx } from '@/lib/api';
import { rejectOne } from '@/lib/kpiReview';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({ reason: z.string().min(1).max(2000) });

/**
 * Sends ONE KPI back with a mandatory reason: to the employee when a manager
 * rejects it, to the manager below when Compliance does (see rejectOne()).
 * Review attachments are uploaded afterwards through /api/attachments with
 * kind=REVIEW.
 */
export const POST = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  const body = bodySchema.parse(await req.json());
  return NextResponse.json(await rejectOne(ctx, params.id, body.reason));
});
