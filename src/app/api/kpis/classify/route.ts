import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { wrap, getCtx, requirePerm } from '@/lib/api';
import { classifyKpis } from '@/lib/classifyKpis';

export const dynamic = 'force-dynamic';

const schema = z.object({
  items: z.array(z.object({ kpiCode: z.string().min(1), strategicPillar: z.string() })).min(1).max(2000),
  // Default is a preview: nothing is written until dryRun is false.
  dryRun: z.boolean().default(true),
});

export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'kpi_library.manage');
  const body = schema.parse(await req.json());
  return NextResponse.json(await classifyKpis(ctx, body.items, body.dryRun));
});
