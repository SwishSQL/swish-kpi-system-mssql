import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { wrap, getCtx } from '@/lib/api';
import { rejectKpis } from '@/lib/kpiReview';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const bodySchema = z.object({
  /** Made once when the rejection window opens; repeating it never rejects or emails twice. */
  requestId: z.string().min(8).max(64),
  items: z.array(z.object({ id: z.string().min(1), comment: z.string().max(2000) })).min(1).max(100),
});

/**
 * Rejects one or several KPIs in a single confirmed action, each with its own
 * mandatory comment. Review files are uploaded afterwards through
 * /api/attachments with kind=REVIEW.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const body = bodySchema.parse(await req.json());
  return NextResponse.json(await rejectKpis(ctx, body.requestId, body.items));
});
