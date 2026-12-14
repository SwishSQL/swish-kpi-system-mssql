import { db } from '@/lib/db';
import type { Ctx } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { parsePillar, pillarLabel } from '@/lib/companies';

/**
 * Classifies EXISTING KPIs by their code - nothing is created or renamed.
 * Preview by default; writes (one audit entry per KPI) only when dryRun is false.
 */
export async function classifyKpis(ctx: Ctx, items: { kpiCode: string; strategicPillar: string }[], dryRun: boolean) {
  const body = { items, dryRun };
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

  return {
    ok: true,
    dryRun: body.dryRun,
    applied: body.dryRun ? 0 : toChange.length,
    wouldChange: toChange.map((c) => ({ kpiCode: c.kpiCode, from: pillarLabel(c.from), to: pillarLabel(c.to) })),
    unchanged,
    unknownCodes,
    invalidPillar,
    conflicting,
  };
}
