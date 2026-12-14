/**
 * Runs once when the server process starts (Next.js calls register() before it
 * serves a request): applies any database migrations that are not applied yet.
 *
 * Why: a new build can need new tables or columns, and the app's queries select
 * every column of a table, so a build running against a database that has not
 * been migrated fails on screens it never touched. Doing it here means pulling
 * the code and restarting is the whole deploy.
 *
 * It is `prisma migrate deploy`, which only applies migrations that are
 * missing, never resets, drops or rewrites anything, and takes a lock so two
 * starts at once cannot collide. A failure is logged and the app still starts
 * (it never blocks the site). Set AUTO_MIGRATE=off in .env to turn it off.
 */
export async function applyPendingMigrations() {
  if ((process.env.AUTO_MIGRATE || '').toLowerCase() === 'off') {
    console.log('[migrate] AUTO_MIGRATE=off - skipping.');
    return;
  }
  if (!process.env.DATABASE_URL) {
    console.log('[migrate] No DATABASE_URL - skipping.');
    return;
  }

  const { execFile } = await import('child_process');
  const path = await import('path');
  const fs = await import('fs');
  const cli = path.join(process.cwd(), 'node_modules', 'prisma', 'build', 'index.js');
  if (!fs.existsSync(cli)) {
    console.log('[migrate] Prisma CLI not found - skipping. Run "npx prisma migrate deploy" by hand.');
    return;
  }

  await new Promise<void>((resolve) => {
    execFile(
      process.execPath,
      [cli, 'migrate', 'deploy'],
      { cwd: process.cwd(), env: process.env, timeout: 180_000, windowsHide: true, maxBuffer: 5 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const out = `${stdout || ''}${stderr || ''}`.trim();
        if (error) {
          console.error('[migrate] FAILED - the app is starting anyway, but new features may error until this is fixed.');
          console.error(out || String(error));
        } else {
          const applied = /have been applied|successfully applied/i.test(out) && !/No pending migrations/i.test(out);
          console.log(applied ? '[migrate] Applied pending migrations.' : '[migrate] Database is up to date.');
          if (applied) console.log(out);
        }
        resolve();
      }
    );
  });
}
