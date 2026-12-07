/**
 * Push approved KPI results to Menaitech from the command line.
 *   npx tsx scripts/menaitech-sync.ts 2026-09            # whole month
 *   npx tsx scripts/menaitech-sync.ts 2026-09 235 1350   # some employees
 *   npx tsx scripts/menaitech-sync.ts --recent           # current + previous month
 *
 * --recent is the nightly safety net (scripts/menaitech/register-nightly-task.ps1):
 * it catches anything an approval-time push missed (Menaitech down, app
 * restarted mid-push). It does nothing while the sync is paused on the
 * Menaitech Sync screen. Reads MENAITECH_* and DATABASE_URL from .env.
 */
import { db } from '../src/lib/db';
import { isMenaitechPaused, menaitechEnabled, syncMonth } from '../src/lib/menaitech';

function monthKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

async function main() {
  process.loadEnvFile('.env');
  const args = process.argv.slice(2);
  if (!menaitechEnabled()) throw new Error('Set MENAITECH_SYNC_ENABLED=true and MENAITECH_DB_* in .env');

  if (args[0] === '--recent') {
    if (await isMenaitechPaused()) {
      console.log(`${new Date().toISOString()} paused on the Menaitech Sync screen - nothing done`);
      return;
    }
    const now = new Date();
    const months = [monthKey(new Date(now.getFullYear(), now.getMonth() - 1, 1)), monthKey(now)];
    for (const m of months) {
      const results = await syncMonth(m);
      const counts = results.reduce<Record<string, number>>((a, r) => ((a[r.status] = (a[r.status] ?? 0) + 1), a), {});
      console.log(`${new Date().toISOString()} ${m}: ${JSON.stringify(counts)}`);
      for (const r of results.filter((x) => x.status === 'FAILED')) console.log(`  FAILED ${r.employeeId}: ${r.detail}`);
    }
    return;
  }

  const [month, ...employeeIds] = args;
  if (!/^\d{4}-\d{2}$/.test(month ?? '')) throw new Error('usage: menaitech-sync.ts YYYY-MM [employeeId ...] | --recent');
  let ids: string[] | undefined;
  if (employeeIds.length) {
    ids = (await db.employeeProfile.findMany({ where: { employeeId: { in: employeeIds } }, select: { id: true } })).map((p) => p.id);
  }
  const results = await syncMonth(month, ids);
  console.table(results);
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await db.$disconnect();
    process.exit();
  });
