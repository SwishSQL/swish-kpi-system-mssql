import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { parsePillar, pillarLabel } from '@/lib/companies';

export const dynamic = 'force-dynamic';

const schema = z.object({
  items: z.array(z.object({ kpiCode: z.string().min(1), strategicPillar: z.string() })).min(1).max(2000),
  // Default is a preview: nothing is written until dryRun is false.
  dryRun: z.boolean().default(true),
});

/**
 * Classifies EXISTING KPIs by their code - no KPI is created, copied or given a
 * new code, and assignments, results and scores are untouched. Reports what it
 * would change, which codes it does not know and which pillars it cannot read,
 * and writes only when dryRun is false (one audit entry per KPI changed).
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'kpi_library.manage');
  const body = schema.parse(await req.json());

  const codes = [...new Set(body.items.map((i) => i.kpiCode.trim()))];
  const kpis = await db.kpi.findMany({ where: { kpiCode: { in: codes } }, select: { id: true, kpiCode: true, strategicPillar: true } });
  const byCode = new Map(kpis.map((k) => [k.kpiCode.toUpperCase(), k]));

  const toChange: { id: string; kpiCode: string; from: string | null; to: string }[] = [];
  const unchanged: string[] = [];
  const unknownCodes: string[] = [];
  const invalidPillar: { kpiCode: string; value: string }[] = [];
  const conflicting: string[] = [];
  const seen = new Map<string, string>();

  for (const it of body.items) {
    const code = it.kpiCode.trim();
    const kpi = byCode.get(code.toUpperCase());
    if (!kpi) { unknownCodes.push(code); continue; }
    const pillar = parsePillar(it.strategicPillar);
    if (!pillar) { invalidPillar.push({ kpiCode: kpi.kpiCode, value: it.strategicPillar }); continue; }
    const prev = seen.get(kpi.kpiCode);
    if (prev && prev !== pillar) { conflicting.push(kpi.kpiCode); continue; }
    if (prev) continue;
    seen.set(kpi.kpiCode, pillar);
    if (kpi.strategicPillar === pillar) unchanged.push(kpi.kpiCode);
    else toChange.push({ id: kpi.id, kpiCode: kpi.kpiCode, from: kpi.strategicPillar, to: pillar });
  }

  if (!body.dryRun && toChange.length) {
    await db.$transaction(async (tx) => {
      for (const c of toChange) {
        await tx.kpi.update({ where: { id: c.id }, data: { strategicPillar: c.to } });
        await logAudit(tx, {
          userId: ctx.user.id,
          action: 'KPI_PILLAR_CLASSIFIED',
          entityType: 'Kpi',
          entityId: c.id,
          oldValues: { strategicPillar: c.from },
          newValues: { strategicPillar: c.to, kpiCode: c.kpiCode },
          ipAddress: ctx.ip,
          userAgent: ctx.ua,
        });
      }
    });
  }

  return NextResponse.json({
    ok: true,
    dryRun: body.dryRun,
    applied: body.dryRun ? 0 : toChange.length,
    wouldChange: toChange.map((c) => ({ kpiCode: c.kpiCode, from: pillarLabel(c.from), to: pillarLabel(c.to) })),
    unchanged,
    unknownCodes,
    invalidPillar,
    conflicting,
  });
});
