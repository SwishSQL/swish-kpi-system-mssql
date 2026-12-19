import sql from 'mssql';
import { db } from './db';
import { logAudit } from './audit';
import { menaitechCompanyCode, menaitechEnabled, menaitechPool } from './menaitech';

/**
 * Pulls every employee's position from Menaitech into the KPI app.
 *
 * Menaitech is the source of truth for positions: for each KPI employee whose
 * employeeId matches a Menaitech employee_code, EmployeeProfile.position is
 * overwritten with the English name of pay_employees.position (looked up in
 * pay_code_tables, code type 21 = positions). An edit made in the KPI app is
 * therefore replaced at the next run. Employees Menaitech does not know, or
 * whose Menaitech position has no name, are left as they are.
 *
 * Runs daily at 03:00 (scripts/menaitech/register-nightly-task.ps1 ->
 * scripts/menaitech-sync.ts --positions) and from the "Sync positions now"
 * button on the Menaitech Sync screen. Independent of the push pause switch,
 * which only stops results going TO Menaitech.
 *
 * Needs SELECT on dbo.pay_employees and on the code/name columns of
 * dbo.pay_code_tables (scripts/menaitech/002_positions_grant.sql).
 */

const POSITION_CODE_TYPE = 21;
const LAST_RUN_KEY = 'menaitech.positions.lastRun';

export interface PositionChange {
  employeeId: string;
  fullName: string;
  from: string | null;
  to: string;
}

export interface PositionSyncResult {
  at: string;
  source: string;
  dryRun: boolean;
  checked: number;
  changed: number;
  unchanged: number;
  notInMenaitech: string[];
  noPositionInMenaitech: string[];
  changes: PositionChange[];
}

/** Every Menaitech employee's position name, keyed by upper-cased employee code. */
async function menaitechPositions(): Promise<Map<string, string>> {
  const conn = await menaitechPool();
  const res = await conn
    .request()
    .input('c', sql.VarChar(10), menaitechCompanyCode())
    .input('t', sql.Int, POSITION_CODE_TYPE)
    .query<{ employee_code: string; position_name: string | null }>(
      `SELECT e.employee_code,
              (SELECT TOP 1 LTRIM(RTRIM(c.system_desp_e)) FROM dbo.pay_code_tables c
                WHERE c.company_code = e.company_code AND c.system_code_type = @t AND c.system_code = e.position
                ORDER BY CASE WHEN c.branch_code = e.branch_code THEN 0 ELSE 1 END) AS position_name
         FROM dbo.pay_employees e
        WHERE e.company_code = @c`
    );
  const map = new Map<string, string>();
  for (const r of res.recordset) {
    const code = (r.employee_code ?? '').trim().toUpperCase();
    if (code && !map.has(code)) map.set(code, (r.position_name ?? '').trim());
  }
  return map;
}

/**
 * Overwrites KPI positions with Menaitech's. dryRun reports what would change
 * and writes nothing. Each change is audit-logged on the employee
 * (EMPLOYEE_POSITION_SYNCED); the run's summary is kept for the screen.
 */
export async function syncPositionsFromMenaitech(
  opts: { source: string; userId?: string | null; dryRun?: boolean }
): Promise<PositionSyncResult> {
  if (!menaitechEnabled()) throw new Error('Menaitech is switched off (MENAITECH_SYNC_ENABLED / MENAITECH_DB_* in .env).');
  const dryRun = !!opts.dryRun;
  const [positions, profiles] = await Promise.all([
    menaitechPositions(),
    db.employeeProfile.findMany({ select: { id: true, employeeId: true, fullName: true, position: true } }),
  ]);

  const result: PositionSyncResult = {
    at: new Date().toISOString(),
    source: opts.source,
    dryRun,
    checked: profiles.length,
    changed: 0,
    unchanged: 0,
    notInMenaitech: [],
    noPositionInMenaitech: [],
    changes: [],
  };
  const updates: { id: string; change: PositionChange }[] = [];
  for (const p of profiles) {
    const name = positions.get(p.employeeId.trim().toUpperCase());
    if (name === undefined) {
      result.notInMenaitech.push(p.employeeId);
      continue;
    }
    if (!name) {
      result.noPositionInMenaitech.push(p.employeeId);
      continue;
    }
    if ((p.position ?? '') === name) {
      result.unchanged++;
      continue;
    }
    updates.push({ id: p.id, change: { employeeId: p.employeeId, fullName: p.fullName, from: p.position, to: name } });
  }
  result.changed = updates.length;
  result.changes = updates.map((u) => u.change).sort((a, b) => a.employeeId.localeCompare(b.employeeId));

  if (!dryRun && updates.length) {
    for (let i = 0; i < updates.length; i += 100) {
      const chunk = updates.slice(i, i + 100);
      await db.$transaction(async (tx) => {
        for (const u of chunk) {
          await tx.employeeProfile.update({ where: { id: u.id }, data: { position: u.change.to } });
          await logAudit(tx, {
            userId: opts.userId ?? null,
            action: 'EMPLOYEE_POSITION_SYNCED',
            entityType: 'EmployeeProfile',
            entityId: u.id,
            oldValues: { position: u.change.from },
            newValues: { position: u.change.to, from: 'Menaitech', via: opts.source },
          });
        }
      });
    }
  }

  if (!dryRun) {
    // The screen shows the last run; keep the change list short.
    const summary = { ...result, changes: result.changes.slice(0, 200) };
    await db.systemSetting.upsert({
      where: { key: LAST_RUN_KEY },
      create: { key: LAST_RUN_KEY, value: JSON.stringify(summary) },
      update: { value: JSON.stringify(summary) },
    });
  }
  return result;
}

/** Summary of the last real (not dry) run, for the Menaitech Sync screen. */
export async function lastPositionSync(): Promise<PositionSyncResult | null> {
  const s = await db.systemSetting.findUnique({ where: { key: LAST_RUN_KEY } });
  if (!s) return null;
  try {
    return JSON.parse(s.value) as PositionSyncResult;
  } catch {
    return null;
  }
}
