/**
 * One-off, applied 2026-12-15. Old KPIs switched off and replaced the same day
 * (replacements cover October onward) had their end pushed to 31 Oct by a later
 * switch-on/switch-off, so October listed old and new KPIs together:
 *   235  Fawzan - KPI137, KPI138 (replaced by KPI800-802 on 28 Oct)  -> 170%
 *   1888 Ravi   - KPI754         (replaced by KPI1608-1610 on 4 Nov) -> 200%
 * Puts their end back to 30 Sep 2026. No result exists after September on any
 * of them, so nothing recorded moves. Dry run by default; --apply to write.
 */
import { PrismaClient } from '@prisma/client';

const db = new PrismaClient();
const APPLY = process.argv.includes('--apply');
const NEW_END = new Date('2026-09-30T23:59:59.000Z');
const TARGETS: Array<[string, string]> = [
  ['235', 'KPI137'],
  ['235', 'KPI138'],
  ['1888', 'KPI754'],
];

async function main() {
  const actor = await db.user.findFirst({ where: { employeeProfile: { employeeId: '235' } }, select: { id: true } });
  for (const [employeeId, code] of TARGETS) {
    const a = await db.kpiAssignment.findFirst({
      where: { employee: { employeeId }, kpi: { kpiCode: code } },
      include: { submissions: { select: { submissionMonth: true } } },
    });
    if (!a) throw new Error(`${employeeId} ${code}: assignment not found`);
    const later = a.submissions.filter((s) => s.submissionMonth > '2026-09');
    const was = a.effectiveTo?.toISOString() ?? null;
    console.log(employeeId, code, 'active', a.isActive, 'end', was, '->', NEW_END.toISOString(), 'later results', later.length);
    if (a.isActive) throw new Error(`${code} is active - not touching it`);
    if (later.length) throw new Error(`${code} has results after September - not touching it`);
    if (was === NEW_END.toISOString()) continue;
    if (!APPLY) continue;
    await db.$transaction([
      db.kpiAssignment.update({ where: { id: a.id }, data: { effectiveTo: NEW_END } }),
      db.auditLog.create({
        data: {
          userId: actor?.id ?? null,
          action: 'ASSIGNMENT_UPDATED',
          entityType: 'KpiAssignment',
          entityId: a.id,
          oldValues: JSON.stringify({ effectiveTo: was }),
          newValues: JSON.stringify({
            effectiveTo: NEW_END.toISOString(),
            reason: 'End restored to September: switched off and replaced from October; a later switch-on/off had moved the end to October',
          }),
        },
      }),
    ]);
  }
  console.log(APPLY ? 'APPLIED' : 'dry run - nothing written');
}

main().finally(() => db.$disconnect());
