import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { approveOne } from '@/lib/kpiReview';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  action: z.enum(['approve', 'reject']),
  ids: z.array(z.string().min(1)).min(1).max(200),
});

/**
 * Approve several KPIs at once.
 *
 * Each KPI is judged on its own, exactly as if it were acted on alone - a row
 * the actor has no authority over, or that is not at a reviewable stage, is
 * reported as failed and the rest still go through. The response lists both so
 * the screen can say precisely what happened to which KPI.
 *
 * Rejecting moved to /api/submissions/reject, where every KPI has its own
 * comment; a page still open from before is told to refresh.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const body = bodySchema.parse(await req.json());
  if (body.action === 'reject') {
    throw new ApiError(409, 'Each rejected KPI now needs its own comment. Refresh the page and reject again.');
  }

  const done: { id: string; kpiCode: string }[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const id of Array.from(new Set(body.ids))) {
    try {
      const r = await approveOne(ctx, id);
      done.push({ id, kpiCode: r.kpiCode });
    } catch (e: any) {
      failed.push({ id, error: e instanceof ApiError ? e.message : 'Unexpected error.' });
    }
  }
  return NextResponse.json({ ok: failed.length === 0, action: body.action, done, failed });
});
