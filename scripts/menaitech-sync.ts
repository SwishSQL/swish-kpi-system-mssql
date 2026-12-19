/**
 * Push approved KPI results to Menaitech from the command line.
 *   npx tsx scripts/menaitech-sync.ts 2026-09            # whole month
 *   npx tsx scripts/menaitech-sync.ts 2026-09 235 1350   # some employees
 *   npx tsx scripts/menaitech-sync.ts --recent           # current + previous month, then --repair
 *   npx tsx scripts/menaitech-sync.ts --check            # list months that differ, change nothing
 *   npx tsx scripts/menaitech-sync.ts --repair           # re-sync every month that differs
 *   npx tsx scripts/menaitech-sync.ts --positions        # overwrite KPI positions with Menaitech's
 *   npx tsx scripts/menaitech-sync.ts --positions --dry-run   # list what would change, write nothing
 *
 * --recent is the nightly safety net (scripts/menaitech/register-nightly-task.ps1):
 * it catches anything an approval-time push missed (Menaitech down, app
 * restarted mid-push), then compares ALL months with Menaitech (findDrift) and
 * re-syncs the ones that differ - weights edited later, results imported or
 * removed, a plan deleted by hand. It does nothing while the sync is paused on
 * the Menaitech Sync screen. --positions runs daily at 03:00 (pulls positions
 * FROM Menaitech, so the push pause does not stop it).
 * Reads MENAITECH_* and DATABASE_URL from .env.
 */
import { db } from '../src/lib/db';
import { findDrift, isMenaitechPaused, menaitechEnabled, syncEmployeeMonth, syncMonth } from '../src/lib/menaitech';
import { syncPositionsFromMenaitech } from '../src/lib/menaitechPositions';

const stamp = () => new Date().toISOString();

/** Re-syncs every employee-month whose Menaitech data differs from the KPI app. */
async function repair() {
  const drift = await findDrift();
  if (drift.length === 0) {
    console.log(`${stamp()} all months match Menaitech`);
    return;
  }
  const counts: Record<string, number> = {};
  for (const d of drift) {
    const r = await syncEmployeeMonth(d.employeeProfileId, d.month);
    counts[r.status] = (counts[r.status] ?? 0) + 1;
    console.log(`  ${d.month} ${d.employeeId}: ${d.reason} -> ${r.status}${r.detail ? ` (${r.detail})` : ''}`);
  }
  console.log(`${stamp()} repaired ${drift.length} month(s) that differed: ${JSON.stringify(counts)}`);
}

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
    await repair();
    return;
  }

  if (args[0] === '--positions') {
    const dryRun = args.includes('--dry-run');
    const r = await syncPositionsFromMenaitech({ source: dryRun ? 'cli dry run' : 'daily 03:00 / cli', dryRun });
    for (const c of r.changes) console.log(`  ${c.employeeId} ${c.fullName}: "${c.from ?? ''}" -> "${c.to}"`);
    console.log(
      `${stamp()} positions${dryRun ? ' (dry run, nothing written)' : ''}: ${r.changed} changed, ${r.unchanged} already right, ` +
        `${r.notInMenaitech.length} not in Menaitech${r.notInMenaitech.length ? ` (${r.notInMenaitech.join(', ')})` : ''}, ` +
        `${r.noPositionInMenaitech.length} without a position in Menaitech`
    );
    return;
  }

  if (args[0] === '--check') {
    const drift = await findDrift();
    for (const d of drift) console.log(`${d.month} ${d.employeeId}: ${d.reason}`);
    console.log(`${drift.length} employee-month(s) differ from Menaitech`);
    return;
  }

  if (args[0] === '--repair') {
    await repair();
    return;
  }

  const [month, ...employeeIds] = args;
  if (!/^\d{4}-\d{2}$/.test(month ?? '')) throw new Error('usage: menaitech-sync.ts YYYY-MM [employeeId ...] | --recent | --check | --repair | --positions [--dry-run]');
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
