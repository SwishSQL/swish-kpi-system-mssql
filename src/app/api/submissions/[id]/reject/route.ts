import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { wrap, getCtx } from '@/lib/api';
import { rejectKpis } from '@/lib/kpiReview';
import { newId } from '@/lib/kpiTrail';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const bodySchema = z.object({
  reason: z.string().max(2000),
  requestId: z.string().min(8).max(64).optional(),
});

/** Rejects ONE KPI with a mandatory comment - the same action as rejecting several (see rejectKpis). */
export const POST = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  const body = bodySchema.parse(await req.json());
  return NextResponse.json(await rejectKpis(ctx, body.requestId ?? newId(), [{ id: params.id, comment: body.reason }]));
});
