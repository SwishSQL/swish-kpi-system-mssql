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
export async function register() {
  // Node-only work lives in its own file so the edge bundle never sees child_process.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { applyPendingMigrations } = await import('./instrumentation.node');
    await applyPendingMigrations();
  }
}
