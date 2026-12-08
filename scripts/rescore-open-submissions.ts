/**
 * One-off: recompute scores on results that are not approved yet, using the
 * current formula (no cap; Percentage KPIs scored against their target).
 *
 *   npx tsx scripts/rescore-open-submissions.ts            # dry run - changes nothing
 *   npx tsx scripts/rescore-open-submissions.ts --apply    # writes a backup, then rescoring
 *
 * Scope: only submissions whose stage is NOT APPROVED and that have actually
 * been submitted (never drafts). Approved and locked months are history and are
 * never touched. Each result is scored against the target/threshold/weight it
 * was recorded with (the snapshot taken at submission), falling back to the
 * assignment's current values for rows that predate the snapshot.
 *
 * Only calculatedScore, weightedScore and performanceStatus change. The
 * actual result, stage, status, version and attachments are left alone.
 *
 * --apply first saves every old value to scripts/rescore-backup-<time>.json so
 * the change can be reversed, and writes one audit entry for the run.
 */
import fs from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';
import { computeScore, performanceStatus, weightedScore, Variance, MatrixType } from '../src/lib/scoring';

if (!process.env.DATABASE_URL) {
  const envPath = path.join(__dirname, '..', '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const mm = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (mm && process.env[mm[1]] === undefined) process.env[mm[1]] = mm[2];
    }
  }
}

const APPLY = process.argv.includes('--apply');
const db = new PrismaClient();

async function main() {
  const subs = await db.kpiSubmission.findMany({
    where: { stage: { not: 'APPROVED' }, submissionStatus: { notIn: ['DRAFT', 'LOCKED'] } },
    include: {
      kpiAssignment: {
        select: {
          target: true,
          threshold: true,
          weight: true,
          kpi: { select: { kpiCode: true, varianceIndicator: true, matrixType: true } },
        },
      },
      employee: { select: { employeeId: true } },
    },
  });

  const changes: {
    id: string;
    employee: string;
    month: string;
    kpi: string;
    actual: number;
    oldScore: number;
    newScore: number;
    oldWeighted: number;
    newWeighted: number;
    oldPerf: string;
    newPerf: string;
  }[] = [];

  for (const s of subs) {
    const a = s.kpiAssignment;
    const variance = a.kpi.varianceIndicator as Variance;
    const target = s.targetAtSubmission ?? a.target;
    const threshold = s.thresholdAtSubmission ?? a.threshold;
    const weight = s.weightAtSubmission ?? a.weight;
    const score = computeScore({
      variance,
      actual: s.normalizedActualResult,
      target,
      matrixType: a.kpi.matrixType as MatrixType,
    });
    const perf = performanceStatus(variance, s.normalizedActualResult, target, threshold);
    const weighted = weightedScore(score, weight);
    if (score !== s.calculatedScore || weighted !== s.weightedScore || perf !== s.performanceStatus) {
      changes.push({
        id: s.id,
        employee: s.employee.employeeId,
        month: s.submissionMonth,
        kpi: a.kpi.kpiCode,
        actual: s.normalizedActualResult,
        oldScore: s.calculatedScore,
        newScore: score,
        oldWeighted: s.weightedScore,
        newWeighted: weighted,
        oldPerf: s.performanceStatus,
        newPerf: perf,
      });
    }
  }

  console.log(`Open submissions checked: ${subs.length}`);
  console.log(`Would change: ${changes.length}`);
  for (const c of changes.slice(0, 40)) {
    console.log(`  ${c.employee} ${c.month} ${c.kpi}  actual ${c.actual}:  ${c.oldScore} -> ${c.newScore}`);
  }
  if (changes.length > 40) console.log(`  ... and ${changes.length - 40} more`);

  if (!APPLY) {
    console.log('\nDry run - nothing was changed. Re-run with --apply to write.');
    return;
  }
  if (changes.length === 0) {
    console.log('Nothing to change.');
    return;
  }

  const backup = path.join(__dirname, `rescore-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
  fs.writeFileSync(backup, JSON.stringify(changes, null, 2));
  console.log(`\nBackup written: ${backup}`);

  await db.$transaction(async (tx) => {
    for (const c of changes) {
      await tx.kpiSubmission.update({
        where: { id: c.id },
        data: { calculatedScore: c.newScore, weightedScore: c.newWeighted, performanceStatus: c.newPerf },
      });
    }
    await tx.auditLog.create({
      data: {
        action: 'SCORES_RECALCULATED',
        entityType: 'KpiSubmission',
        entityId: 'bulk',
        oldValues: JSON.stringify({ count: changes.length, backup: path.basename(backup) }),
        newValues: JSON.stringify({ formula: 'uncapped, matrix-independent' }),
      },
    });
  });
  console.log(`Rescored ${changes.length} result(s).`);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
