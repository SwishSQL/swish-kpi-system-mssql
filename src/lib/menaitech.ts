import sql from 'mssql';
import { db } from './db';
import { configForMonth } from './submissions';
import { employeeFinalScore, weightedScore } from './scoring';

/**
 * Push of approved KPI results into the Menaitech HR database.
 *
 * For one employee-month this is a full reconcile, never an append, so it is
 * safe to run any number of times and after any change:
 *   - kpi.MonthlyKpiResult  one row per KPI whose result Compliance approved
 *                           (KPI code, title, target, actual, monthly score...)
 *   - kpi.MonthlyScore      the month's final score, only once EVERY KPI of the
 *                           month is approved
 *   - dbo.pay_emp_evaluation_results
 *                           Menaitech's own per-employee result table, same
 *                           rule as MonthlyScore; evaluation_date = 1st of the
 *                           month. Rows we own carry notes 'SWiSH KPI ...'; a
 *                           row Menaitech wrote itself is never overwritten.
 *   - an appraisal plan   pay_emp_appraisals (+ objective, KPI rows), closed,
 *                           named 'SWiSH KPI YYYY-MM' - what Menaitech's own
 *                           screens read (MenaTalent Appraisal Performance, the
 *                           "Appraisal %" on the MenaME profile). Same rule as
 *                           MonthlyScore. Shaped after a plan Menaitech closed
 *                           itself (employee 1350, plan #3, Aug 2026).
 * A KPI that is reverted/rejected after approval disappears from Menaitech on
 * the next sync, and the month total goes with it until it is approved again.
 *
 * Tables live in scripts/menaitech/001_kpi_tables.sql. Employees are matched by
 * EmployeeProfile.employeeId = pay_employees.employee_code.
 */

const NOTE_PREFIX = 'SWiSH KPI';

export function menaitechEnabled(): boolean {
  return process.env.MENAITECH_SYNC_ENABLED === 'true' && !!process.env.MENAITECH_DB_SERVER;
}

/**
 * The only people allowed to see or use the Menaitech Sync screen and API:
 * MENAITECH_ADMIN_EMAILS (comma-separated). Checked on the server for every
 * request - the hidden menu item is cosmetic, this is the actual lock.
 * Empty list = nobody.
 */
export function isMenaitechAdmin(email: string | null | undefined): boolean {
  if (!email) return false;
  const allowed = (process.env.MENAITECH_ADMIN_EMAILS ?? '')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return allowed.includes(email.trim().toLowerCase());
}

export function menaitechTarget() {
  return {
    server: process.env.MENAITECH_DB_SERVER ?? '',
    database: process.env.MENAITECH_DB_NAME || 'Menaitech',
    user: process.env.MENAITECH_DB_USER ?? '',
    company: companyCode(),
  };
}

// Pause switch, stored in SystemSetting so it survives restarts and can be
// flipped from the screen. Paused = no automatic pushes (approvals, nightly
// run); a manual "Sync" from the screen still runs.
const PAUSE_KEY = 'menaitech.paused';

export async function isMenaitechPaused(): Promise<boolean> {
  const s = await db.systemSetting.findUnique({ where: { key: PAUSE_KEY } });
  return s?.value === 'true';
}

export async function setMenaitechPaused(paused: boolean) {
  await db.systemSetting.upsert({
    where: { key: PAUSE_KEY },
    create: { key: PAUSE_KEY, value: String(paused) },
    update: { value: String(paused) },
  });
}

// One manual/bulk run at a time per process; the screen polls this.
const globalRun = globalThis as unknown as {
  menaitechRun?: { label: string; startedAt: string; done: number; total: number; finishedAt?: string };
};

export function currentRun() {
  return globalRun.menaitechRun ?? null;
}

/** Starts syncing in the background; returns false if a run is in progress. */
export function startBackgroundRun(label: string, jobs: { employeeProfileId: string; month: string }[]): boolean {
  const run = globalRun.menaitechRun;
  if (run && !run.finishedAt) return false;
  const state = { label, startedAt: new Date().toISOString(), done: 0, total: jobs.length } as NonNullable<
    typeof globalRun.menaitechRun
  >;
  globalRun.menaitechRun = state;
  (async () => {
    for (const j of jobs) {
      await syncEmployeeMonth(j.employeeProfileId, j.month);
      state.done++;
    }
  })()
    .catch((err) => console.error('[menaitech] background run', err))
    .finally(() => {
      state.finishedAt = new Date().toISOString();
    });
  return true;
}

/** Employee-months to (re)sync for a month: anyone with results, an approval, or a previous push. */
export async function jobsForMonth(month: string, employeeProfileIds?: string[]) {
  const filter = employeeProfileIds ? { employeeProfileId: { in: employeeProfileIds } } : {};
  const [subs, logs] = await Promise.all([
    db.kpiSubmission.findMany({
      where: { submissionMonth: month, ...filter },
      select: { employeeProfileId: true },
      distinct: ['employeeProfileId'],
    }),
    db.menaitechSyncLog.findMany({ where: { submissionMonth: month, ...filter }, select: { employeeProfileId: true } }),
  ]);
  return Array.from(new Set([...subs, ...logs].map((r) => r.employeeProfileId))).map((employeeProfileId) => ({
    employeeProfileId,
    month,
  }));
}

function companyCode(): string {
  return process.env.MENAITECH_COMPANY_CODE || 'EGT';
}

/** The company code and connection pool, for the other Menaitech readers (menaitechPositions.ts). */
export const menaitechCompanyCode = companyCode;
export const menaitechPool = () => pool();

const globalForPool = globalThis as unknown as { menaitechPool?: Promise<sql.ConnectionPool> };

function pool(): Promise<sql.ConnectionPool> {
  if (!globalForPool.menaitechPool) {
    const p = new sql.ConnectionPool({
      server: process.env.MENAITECH_DB_SERVER!,
      port: Number(process.env.MENAITECH_DB_PORT || 1433),
      database: process.env.MENAITECH_DB_NAME || 'Menaitech',
      user: process.env.MENAITECH_DB_USER,
      password: process.env.MENAITECH_DB_PASSWORD,
      options: { encrypt: true, trustServerCertificate: true },
      pool: { max: 4, min: 0, idleTimeoutMillis: 60_000 },
      connectionTimeout: 15_000,
      requestTimeout: 30_000,
    })
      .connect()
      .catch((err) => {
        globalForPool.menaitechPool = undefined;
        throw err;
      });
    globalForPool.menaitechPool = p;
  }
  return globalForPool.menaitechPool;
}

function monthStart(month: string): Date {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1));
}

const round = (n: number, dp: number) => Math.round(n * 10 ** dp) / 10 ** dp;

export type SyncStatus = 'SYNCED' | 'PARTIAL' | 'CLEARED' | 'SKIPPED' | 'FAILED';

export interface SyncResult {
  employeeId: string;
  month: string;
  status: SyncStatus;
  kpisSynced: number;
  finalScore: number | null;
  detail: string;
}

/** Reconciles one employee-month in Menaitech with the KPI app. Never throws. */
export async function syncEmployeeMonth(employeeProfileId: string, month: string): Promise<SyncResult> {
  const profile = await db.employeeProfile.findUnique({
    where: { id: employeeProfileId },
    select: { employeeId: true },
  });
  const employeeId = profile?.employeeId ?? '?';
  let result: SyncResult;
  try {
    if (!profile) throw new Error('Employee profile not found');
    result = await reconcile(employeeProfileId, profile.employeeId.trim(), month);
  } catch (err) {
    result = {
      employeeId,
      month,
      status: 'FAILED',
      kpisSynced: 0,
      finalScore: null,
      detail: err instanceof Error ? err.message : String(err),
    };
  }
  await db.menaitechSyncLog
    .upsert({
      where: { employeeProfileId_submissionMonth: { employeeProfileId, submissionMonth: month } },
      create: {
        employeeProfileId,
        submissionMonth: month,
        status: result.status,
        kpisSynced: result.kpisSynced,
        finalScore: result.finalScore,
        detail: result.detail,
      },
      update: {
        status: result.status,
        kpisSynced: result.kpisSynced,
        finalScore: result.finalScore,
        detail: result.detail,
        attempts: { increment: 1 },
        syncedAt: new Date(),
      },
    })
    .catch((err) => console.error('[menaitech] could not write sync log', err));
  if (result.status === 'FAILED') console.error(`[menaitech] ${employeeId} ${month}: ${result.detail}`);
  return result;
}

async function reconcile(employeeProfileId: string, employeeCode: string, month: string): Promise<SyncResult> {
  const [submissions, approval] = await Promise.all([
    db.kpiSubmission.findMany({
      where: { employeeProfileId, submissionMonth: month, submissionStatus: { not: 'DRAFT' } },
      include: { kpiAssignment: { include: { kpi: true } } },
    }),
    db.submissionApproval.findUnique({
      where: { employeeProfileId_submissionMonth: { employeeProfileId, submissionMonth: month } },
      select: { stage: true, complianceAt: true },
    }),
  ]);
  const approved = submissions.filter((s) => s.stage === 'APPROVED');
  const monthComplete = approved.length > 0 && approved.length === submissions.length;

  const company = companyCode();
  const date = monthStart(month);
  const conn = await pool();

  const emp = await conn
    .request()
    .input('c', sql.VarChar(10), company)
    .input('e', sql.VarChar(15), employeeCode)
    .query<{ branch_code: string; Manager_Code: string | null }>(
      'SELECT branch_code, Manager_Code FROM dbo.pay_employees WHERE company_code=@c AND employee_code=@e'
    );
  if (emp.recordset.length === 0) {
    return {
      employeeId: employeeCode,
      month,
      status: 'SKIPPED',
      kpisSynced: 0,
      finalScore: null,
      detail: `Employee code ${employeeCode} not found in Menaitech (company ${company})`,
    };
  }
  const branch = emp.recordset[0].branch_code;
  const managerCode = emp.recordset[0].Manager_Code;

  const rows = approved.map((s) => {
    const a = s.kpiAssignment;
    const cfg = configForMonth(a, s);
    return { s, kpi: a.kpi, cfg };
  });
  const final = monthComplete
    ? employeeFinalScore(rows.map((r) => ({ score: r.s.calculatedScore, weight: r.cfg.weight })))
    : null;

  const notes: string[] = [];
  const tx = new sql.Transaction(conn);
  await tx.begin();
  try {
    const base = () =>
      new sql.Request(tx)
        .input('c', sql.VarChar(10), company)
        .input('e', sql.VarChar(15), employeeCode)
        .input('m', sql.Date, date);

    // --- per-KPI rows: replace the month wholesale -------------------------
    await base().query('DELETE FROM kpi.MonthlyKpiResult WHERE company_code=@c AND employee_code=@e AND result_month=@m');
    for (const { s, kpi, cfg } of rows) {
      await base()
        .input('code', sql.VarChar(50), kpi.kpiCode)
        .input('title', sql.NVarChar(500), kpi.kpiName.slice(0, 500))
        .input('mt', sql.VarChar(20), kpi.matrixType)
        .input('vi', sql.Char(1), kpi.varianceIndicator)
        .input('target', sql.Decimal(18, 4), cfg.target)
        .input('threshold', sql.Decimal(18, 4), cfg.threshold)
        .input('weight', sql.Decimal(9, 4), cfg.weight)
        .input('actual', sql.Decimal(18, 4), s.normalizedActualResult)
        .input('score', sql.Decimal(9, 4), s.calculatedScore)
        // From the same weight as the month total (configForMonth), not the
        // stored weightedScore, which keeps the weight of when it was scored.
        .input('wscore', sql.Decimal(9, 4), weightedScore(s.calculatedScore, cfg.weight))
        .input('ps', sql.VarChar(40), s.performanceStatus)
        .input('at', sql.DateTime2(0), s.lockedAt ?? s.updatedAt)
        .input('sid', sql.VarChar(40), s.id)
        .query(
          `INSERT INTO kpi.MonthlyKpiResult
             (company_code, employee_code, result_month, kpi_code, kpi_title, matrix_type, variance_indicator,
              target, threshold, weight, actual_result, score, weighted_score, performance_status, approved_at, kpi_submission_id)
           VALUES (@c, @e, @m, @code, @title, @mt, @vi, @target, @threshold, @weight, @actual, @score, @wscore, @ps, @at, @sid)`
        );
    }

    // --- month total --------------------------------------------------------
    const existing = await base().query<{ notes: string | null }>(
      'SELECT CAST(notes AS nvarchar(200)) AS notes FROM dbo.pay_emp_evaluation_results WITH (UPDLOCK) WHERE company_code=@c AND employee_code=@e AND evaluation_date=@m'
    );
    const evalRow = existing.recordset[0];
    const ours = !!evalRow && (evalRow.notes ?? '').startsWith(NOTE_PREFIX);

    if (final) {
      const score = round(final.finalScore, 3);
      const grading = await gradingFor(tx, company, branch, score);
      if (!final.weightsValid) notes.push(`weights total ${final.totalWeight}, not 100`);

      await base()
        .input('fs', sql.Decimal(9, 4), final.finalScore)
        .input('tw', sql.Decimal(9, 4), final.totalWeight)
        .input('n', sql.Int, rows.length)
        .input('g', sql.Numeric(10, 0), grading)
        .query(
          `MERGE kpi.MonthlyScore AS t
           USING (SELECT @c AS company_code, @e AS employee_code, @m AS result_month) AS s
             ON t.company_code=s.company_code AND t.employee_code=s.employee_code AND t.result_month=s.result_month
           WHEN MATCHED THEN UPDATE SET final_score=@fs, total_weight=@tw, kpi_count=@n, grading=@g, synced_at=SYSDATETIME()
           WHEN NOT MATCHED THEN INSERT (company_code, employee_code, result_month, final_score, total_weight, kpi_count, grading)
             VALUES (@c, @e, @m, @fs, @tw, @n, @g);`
        );

      const planSerial = await upsertPlan(tx, {
        company,
        branch,
        employeeCode,
        managerCode,
        month,
        finalScore: score,
        grading,
        kpis: rows.map(({ s, kpi, cfg }) => ({
          code: kpi.kpiCode,
          name: kpi.kpiName,
          description: kpi.description,
          weight: cfg.weight,
          target: cfg.target,
          actual: s.normalizedActualResult,
          score: s.calculatedScore,
        })),
      });

      const note = `${NOTE_PREFIX} ${month} - ${rows.length} KPIs, approved monthly score`;
      if (evalRow && !ours) {
        notes.push('Menaitech already has its own evaluation result for this date - left unchanged');
      } else if (ours) {
        await base()
          .input('r', sql.Numeric(10, 3), score)
          .input('g', sql.Numeric(10, 0), grading)
          .input('note', sql.VarChar(200), note)
          .input('ps', sql.Numeric(10, 0), planSerial)
          .query(
            'UPDATE dbo.pay_emp_evaluation_results SET result=@r, grading=@g, notes=@note, appraisal_serial=@ps WHERE company_code=@c AND employee_code=@e AND evaluation_date=@m'
          );
      } else {
        // Single-row insert: T_ins_eval_results_history fills the org columns
        // from pay_employees and only handles one row per statement.
        await base()
          .input('r', sql.Numeric(10, 3), score)
          .input('g', sql.Numeric(10, 0), grading)
          .input('note', sql.VarChar(200), note)
          .input('ps', sql.Numeric(10, 0), planSerial)
          .query(
            'INSERT INTO dbo.pay_emp_evaluation_results (company_code, employee_code, evaluation_date, result, grading, notes, appraisal_serial) VALUES (@c, @e, @m, @r, @g, @note, @ps)'
          );
      }
    } else {
      await base().query('DELETE FROM kpi.MonthlyScore WHERE company_code=@c AND employee_code=@e AND result_month=@m');
      await removePlan(tx, company, employeeCode, month);
      if (ours) {
        await base().query(
          'DELETE FROM dbo.pay_emp_evaluation_results WHERE company_code=@c AND employee_code=@e AND evaluation_date=@m'
        );
      }
    }
    await tx.commit();
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }

  const status: SyncStatus = final ? 'SYNCED' : rows.length > 0 ? 'PARTIAL' : 'CLEARED';
  if (status === 'PARTIAL') notes.unshift(`${rows.length}/${submissions.length} KPIs approved; month total waits for the rest`);
  return {
    employeeId: employeeCode,
    month,
    status,
    kpisSynced: rows.length,
    finalScore: final ? final.finalScore : null,
    detail: notes.join('; '),
  };
}

// --- Menaitech appraisal plan ----------------------------------------------

export const PLAN_PREFIX = 'SWiSH KPI';
const OBJECTIVE_TEXT = 'SWiSH KPI Results';
const planName = (month: string) => `${PLAN_PREFIX} ${month}`;

function monthEnd(month: string): Date {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0));
}

interface PlanInput {
  company: string;
  branch: string;
  employeeCode: string;
  managerCode: string | null;
  month: string;
  finalScore: number;
  grading: number | null;
  kpis: { code: string; name: string; description: string; weight: number; target: number; actual: number; score: number }[];
}

const DELETE_PLAN_CHILDREN = `
  DELETE FROM dbo.pay_emp_appraisal_Initiatives_ext WHERE company_code=@c AND employee_code=@e AND appraisal_serial=@s;
  DELETE FROM dbo.pay_emp_appraisal_Initiatives     WHERE company_code=@c AND employee_code=@e AND appraisal_serial=@s;
  DELETE FROM dbo.pay_emp_appraisals_objectives     WHERE company_code=@c AND employee_code=@e AND internal_serial=@s;`;

/** Deletes the employee's 'SWiSH KPI <month>' plan and its children, if any. */
async function removePlan(tx: sql.Transaction, company: string, employeeCode: string, month: string) {
  await new sql.Request(tx)
    .input('c', sql.VarChar(10), company)
    .input('e', sql.VarChar(15), employeeCode)
    .input('pn', sql.VarChar(500), planName(month))
    .query(
      `DECLARE @s NUMERIC(10,0) = (SELECT TOP 1 internal_serial FROM dbo.pay_emp_appraisals WITH (UPDLOCK)
                                   WHERE company_code=@c AND employee_code=@e AND PlanName=@pn);
       IF @s IS NOT NULL
       BEGIN
         ${DELETE_PLAN_CHILDREN}
         DELETE FROM dbo.pay_emp_appraisals WHERE company_code=@c AND employee_code=@e AND internal_serial=@s;
       END`
    );
}

/**
 * Creates or refreshes a closed (StatusID 18) appraisal plan for the month:
 * one objective 'SWiSH KPI Results' (weight 100) holding every approved KPI as
 * a KPI row with its weight and score - the shape Menaitech uses for its own
 * monthly KPI plans, where result = sum(weight x score) / 100.
 * Returns the plan's internal_serial.
 */
async function upsertPlan(tx: sql.Transaction, p: PlanInput): Promise<number> {
  const req = () =>
    new sql.Request(tx)
      .input('c', sql.VarChar(10), p.company)
      .input('b', sql.VarChar(10), p.branch)
      .input('e', sql.VarChar(15), p.employeeCode);

  // Master objective, one per branch, created on first use.
  const obj = await req()
    .input('t', sql.NVarChar(200), OBJECTIVE_TEXT)
    .query<{ objective_id: number }>(
      `DECLARE @id NUMERIC(10,0) = (SELECT TOP 1 objective_id FROM dbo.appraisal_objectives WITH (UPDLOCK, HOLDLOCK)
                                    WHERE company_code=@c AND branch_code=@b AND objective_text_eng=@t);
       IF @id IS NULL
       BEGIN
         -- Above every id in use anywhere: plans can reference ids whose master
         -- row was deleted, and ids repeat across branches.
         SET @id = (SELECT ISNULL(MAX(id),0)+1 FROM (
                      SELECT objective_id AS id FROM dbo.appraisal_objectives WITH (UPDLOCK, HOLDLOCK) WHERE company_code=@c
                      UNION ALL
                      SELECT objective_id FROM dbo.pay_emp_appraisals_objectives WHERE company_code=@c) ids);
         INSERT INTO dbo.appraisal_objectives (company_code, branch_code, objective_id, category_id, objective_text_eng, objective_text_ar, weight, description)
         VALUES (@c, @b, @id, 999, @t, @t, 100, 'Monthly KPI results pushed from the SWiSH KPI system. Do not edit.');
       END
       SELECT @id AS objective_id;`
    );
  const objectiveId = obj.recordset[0].objective_id;

  // Level wording/colour the profile card shows next to the score.
  const level = p.grading
    ? (
        await req()
          .input('g', sql.Numeric(10, 0), p.grading)
          .query<{ en: string | null; ar: string | null; color: string | null }>(
            `SELECT TOP 1 CAST(level_description_e AS nvarchar(max)) en, CAST(level_description_a AS nvarchar(max)) ar, color_txt color
             FROM dbo.appraisal_result_levels WHERE company_code=@c AND branch_code=@b AND internal_serial=@g`
          )
      ).recordset[0]
    : undefined;

  const from = monthStart(p.month);
  const to = monthEnd(p.month);
  const withHeader = (r: sql.Request) =>
    r
      .input('pn', sql.VarChar(500), planName(p.month))
      .input('from', sql.DateTime, from)
      .input('to', sql.DateTime, to)
      .input('res', sql.Numeric(10, 3), p.finalScore)
      .input('fb', sql.VarChar(15), p.managerCode)
      .input('lde', sql.NVarChar(sql.MAX), level?.en ?? null)
      .input('lda', sql.NVarChar(sql.MAX), level?.ar ?? null)
      .input('ldc', sql.VarChar(50), level?.color ?? null)
      .input('desc', sql.NVarChar(sql.MAX), `Monthly KPI results for ${p.month}, approved by Compliance in the SWiSH KPI system.`);

  const existing = await req()
    .input('pn', sql.VarChar(500), planName(p.month))
    .query<{ internal_serial: number }>(
      `SELECT internal_serial FROM dbo.pay_emp_appraisals WITH (UPDLOCK)
       WHERE company_code=@c AND employee_code=@e AND PlanName=@pn`
    );
  let serial: number;
  if (existing.recordset.length) {
    serial = existing.recordset[0].internal_serial;
    await withHeader(req().input('s', sql.Numeric(10, 0), serial)).query(
      `UPDATE dbo.pay_emp_appraisals SET appraisal_result=@res, final_average=@res, objectives_result=@res, final_average_DA=@res,
         LevelDescriptionEn=@lde, LevelDescriptionAr=@lda, LevelDescriptionColor=@ldc, AppraisalCloseDate=GETDATE()
       WHERE company_code=@c AND employee_code=@e AND internal_serial=@s;
       ${DELETE_PLAN_CHILDREN}`
    );
  } else {
    const next = await req().query<{ s: number }>(
      `SELECT ISNULL(MAX(internal_serial),0)+1 AS s FROM dbo.pay_emp_appraisals WITH (UPDLOCK, HOLDLOCK)
       WHERE company_code=@c AND employee_code=@e`
    );
    serial = next.recordset[0].s;
    // Single-row insert: T_ins_appraisal_history snapshots the org columns
    // from pay_employees and handles only one row per statement.
    await withHeader(req().input('s', sql.Numeric(10, 0), serial)).query(
      `INSERT INTO dbo.pay_emp_appraisals (
         company_code, employee_code, internal_serial, appraisal_date, filled_by, filled_by_2,
         appraisal_result, final_average, close_flag, from_date, to_date, start_date, end_date,
         questions_weight, objectives_weight, objectives_result,
         CalculationBesedOnWeight, EnableSelfAppraisal, AllowOverScore,
         Notify_Manager_HRBeforSocring, Notify_Manager_HRBeforKPI, PlanName, PlanDescription,
         AppraisalScoringStart, AppraisalScoringEnd, StatusID,
         filled_by_DM_Flag, audit_by_DM_Flag, marking_by_DM_Flag, AppraisalCloseDate, SelfAppraisalFlag,
         LevelDescriptionEn, LevelDescriptionAr, LevelDescriptionColor, ResultFlag,
         NotifyCommitteeStartDate, NotifyEmployeeOnKPIDueDate, AppraisalResultSegmentationID,
         CompetenciesCalculationsBasedOn, final_average_DA, RoundAppraisalFinalResultsValue, AllowOverScoringValue)
       VALUES (
         @c, @e, @s, @from, @fb, 'SWiSH KPI',
         @res, @res, 1, @from, @to, @from, @to,
         0, 100, @res,
         1, 0, 1,
         -1, -1, @pn, @desc,
         @to, @to, 18,
         1, 1, 1, GETDATE(), 2,
         @lde, @lda, @ldc, 1,
         -1, -1, 1,
         3, @res, 1, 1000)`
    );
  }

  // Menaitech stores 0 / '' / false in these, never NULL - match it exactly so
  // its web app reads our plans the same way as its own.
  await req()
    .input('s', sql.Numeric(10, 0), serial)
    .query(
      `UPDATE dbo.pay_emp_appraisals SET
         questions_result=0, skills_weight=0, marking_by='', audit_by='', filled_by_recommendation='',
         filled_by_Emp_Strength='', filled_by_Emp_Weakness='', additional_comment='', SuccessorName='',
         FollowUpSessionNotes='', ManagerObjectionNotes='', RoundAppraisalFinalResults=0,
         IsDone_AudtResult=0, IsDone_ModifyResult=0, emp_objection_submit=0, DiscussedAndAgreed=0,
         AllowOverScoreCompetencies=0, allowanswer=0, AnsweringAllQuestionsMandatory=0,
         EnableFollowUpSession=0, EnableEmployeeAcknowledgment=0, NeedFollowUpSession=0,
         FactorsdOnWeight=0, EmployeeAttachmentIsMandotary=0, Appraisal360_weigth=0, EvaluationResult360=0,
         PredefinedRecommendationsManagerID=0, EnableTheTotalWeightToExceed100=0, HideRevertBackToCoworker=0
       WHERE company_code=@c AND employee_code=@e AND internal_serial=@s`
    );

  const objNote = `${p.kpis.length} KPIs approved for ${p.month} in the SWiSH KPI system.`;
  await req()
    .input('s', sql.Numeric(10, 0), serial)
    .input('o', sql.Numeric(10, 0), objectiveId)
    .input('t', sql.NVarChar(400), OBJECTIVE_TEXT)
    .input('n', sql.NVarChar(sql.MAX), objNote)
    .input('res', sql.Numeric(10, 3), p.finalScore)
    .input('to', sql.DateTime, to)
    .query(
      `INSERT INTO dbo.pay_emp_appraisals_objectives
         (company_code, employee_code, internal_serial, objective_id, objective_target_e, objective_target_a,
          objective_notes_e, objective_notes_a, weight, answer, expected_date)
       VALUES (@c, @e, @s, @o, @t, @t, @n, @n, 100, @res, @to)`
    );

  for (const k of p.kpis) {
    const title = `${k.code} - ${k.name}`;
    const description =
      `${title}. Target ${k.target}, actual ${round(k.actual, 3)}, score ${round(k.score, 2)}%.` +
      (k.description ? ` ${k.description}` : '');
    // internal_serial is an IDENTITY column here.
    const ins = await req()
      .input('s', sql.Numeric(10, 0), serial)
      .input('o', sql.Numeric(10, 0), objectiveId)
      .input('w', sql.Numeric(10, 3), k.weight)
      .input('r', sql.Numeric(10, 3), round(k.score, 3))
      .input('d', sql.NVarChar(sql.MAX), description)
      .query<{ id: number }>(
        `INSERT INTO dbo.pay_emp_appraisal_Initiatives
           (company_code, branch_code, employee_code, objective_id, appraisal_serial, weight, result, KpiDescriptionEN, KpiDescriptionAR)
         OUTPUT INSERTED.internal_serial AS id
         VALUES (@c, @b, @e, @o, @s, @w, @r, @d, @d)`
      );
    await req()
      .input('s', sql.Numeric(10, 0), serial)
      .input('o', sql.Numeric(10, 0), objectiveId)
      .input('i', sql.Numeric(10, 0), ins.recordset[0].id)
      .input('tg', sql.NVarChar(sql.MAX), String(k.target))
      .input('to', sql.Date, to)
      .input('nm', sql.NVarChar(sql.MAX), title)
      .query(
        `INSERT INTO dbo.pay_emp_appraisal_Initiatives_ext
           (company_code, branch_code, employee_code, objective_id, appraisal_serial, internal_serial, Measure, Target, ExpectedDate, NameEN, NameAR)
         VALUES (@c, @b, @e, @o, @s, @i, 4, @tg, @to, @nm, @nm)`
      );
  }
  return serial;
}

/** appraisal_result_levels.internal_serial covering the score, or null. */
async function gradingFor(tx: sql.Transaction, company: string, branch: string, score: number): Promise<number | null> {
  if (process.env.MENAITECH_GRADING === 'off') return null;
  const category = process.env.MENAITECH_GRADING_CATEGORY;
  const r = await new sql.Request(tx)
    .input('c', sql.VarChar(10), company)
    .input('b', sql.VarChar(10), branch)
    .input('s', sql.Decimal(10, 3), score)
    .input('cat', sql.Int, category ? Number(category) : null)
    .query<{ internal_serial: number }>(
      `SELECT TOP 1 internal_serial FROM dbo.appraisal_result_levels
       WHERE company_code=@c AND branch_code=@b AND @s BETWEEN level_start AND level_end
         AND (@cat IS NULL OR CategoryID=@cat)
       ORDER BY level_start DESC, internal_serial`
    );
  return r.recordset[0]?.internal_serial ?? null;
}

/**
 * Every employee-month that may need pushing for a month: anyone with results,
 * an approval row, or a previous push (so cleared months get removed too).
 */
export async function syncMonth(month: string, employeeProfileIds?: string[]): Promise<SyncResult[]> {
  const results: SyncResult[] = [];
  for (const j of await jobsForMonth(month, employeeProfileIds)) {
    results.push(await syncEmployeeMonth(j.employeeProfileId, j.month));
  }
  return results;
}

// --- automatic push after approval changes --------------------------------

const pending = new Map<string, ReturnType<typeof setTimeout>>();

/**
 * Schedules a push for an employee-month a few seconds out. Called from
 * refreshMonthStage(), which runs inside the transaction of every route that
 * moves a KPI through approval - the delay lets that transaction commit, and
 * repeated calls (bulk approve) collapse into one push. Fire-and-forget: a
 * failure lands in MenaitechSyncLog for the admin re-sync, it never blocks or
 * fails the approval itself.
 */
export function queueMenaitechSync(employeeProfileId: string, month: string, delayMs = 3000) {
  if (!menaitechEnabled()) return;
  const key = `${employeeProfileId}|${month}`;
  const existing = pending.get(key);
  if (existing) clearTimeout(existing);
  pending.set(
    key,
    setTimeout(async () => {
      pending.delete(key);
      try {
        // Paused: leave it for the nightly run / a manual sync after resuming.
        if (await isMenaitechPaused()) return;
        await syncEmployeeMonth(employeeProfileId, month);
      } catch (err) {
        console.error('[menaitech]', err);
      }
    }, delayMs)
  );
}

/**
 * Queues a push for many employee-months, spaced out so a bulk change (an
 * import, a weight edit across a year) goes through one after another instead
 * of all at once.
 */
export function queueMenaitechSyncMany(jobs: { employeeProfileId: string; month: string }[]) {
  jobs.forEach((j, i) => queueMenaitechSync(j.employeeProfileId, j.month, 3000 + i * 250));
}

/**
 * Re-pushes every approved month of these assignments. For edits made outside
 * approval that still change what Menaitech should show: a weight change moves
 * the score of every month approved before weights were saved with results
 * (configForMonth falls back to the assignment), and target/threshold appear
 * in the KPI text. Call after the transaction commits. Never throws.
 */
export async function queueMenaitechSyncForAssignments(assignmentIds: string[]) {
  if (!menaitechEnabled() || assignmentIds.length === 0) return;
  try {
    const seen = new Set<string>();
    const jobs: { employeeProfileId: string; month: string }[] = [];
    for (let i = 0; i < assignmentIds.length; i += 1000) {
      const rows = await db.kpiSubmission.findMany({
        where: { kpiAssignmentId: { in: assignmentIds.slice(i, i + 1000) }, stage: 'APPROVED' },
        select: { employeeProfileId: true, submissionMonth: true },
      });
      for (const r of rows) {
        const k = `${r.employeeProfileId}|${r.submissionMonth}`;
        if (seen.has(k)) continue;
        seen.add(k);
        jobs.push({ employeeProfileId: r.employeeProfileId, month: r.submissionMonth });
      }
    }
    queueMenaitechSyncMany(jobs);
  } catch (err) {
    console.error('[menaitech] could not queue assignment months', err);
  }
}

// --- drift check: every month, KPI app vs Menaitech -------------------------

export interface DriftJob {
  employeeProfileId: string;
  employeeId: string;
  month: string;
  reason: string;
}

/**
 * Employee-months where Menaitech no longer matches the KPI app, across ALL
 * months. Compares what reconcile() would write - the approved KPIs with their
 * score and weight, and the month total once every KPI is approved - with the
 * kpi.MonthlyKpiResult rows and the 'SWiSH KPI <month>' plans in Menaitech.
 * Catches changes that never pass through an approval: weights edited later,
 * results imported or removed, a plan deleted in Menaitech by hand, a push
 * lost while the app was down or the sync was not deployed. Read-only; the
 * nightly run and the "Check all months" button re-sync what it returns.
 */
export async function findDrift(): Promise<DriftJob[]> {
  const [subs, profiles, skipped] = await Promise.all([
    db.kpiSubmission.findMany({
      where: { submissionStatus: { not: 'DRAFT' } },
      select: {
        id: true,
        employeeProfileId: true,
        submissionMonth: true,
        stage: true,
        calculatedScore: true,
        targetAtSubmission: true,
        thresholdAtSubmission: true,
        weightAtSubmission: true,
        updatedAt: true,
        kpiAssignment: { select: { target: true, threshold: true, weight: true } },
      },
    }),
    db.employeeProfile.findMany({ select: { id: true, employeeId: true } }),
    db.menaitechSyncLog.findMany({
      where: { status: 'SKIPPED' },
      select: { employeeProfileId: true, submissionMonth: true, syncedAt: true },
    }),
  ]);

  const codeOf = new Map(profiles.map((p) => [p.id, p.employeeId.trim().toUpperCase()]));
  const profileOf = new Map<string, string>();
  for (const p of profiles) if (!profileOf.has(p.employeeId.trim().toUpperCase())) profileOf.set(p.employeeId.trim().toUpperCase(), p.id);
  const skippedAt = new Map(skipped.map((l) => [`${l.employeeProfileId}|${l.submissionMonth}`, l.syncedAt]));

  type Side = { kpis: Map<string, { score: number; weight: number }>; final: number | null };
  const empty = (): Side => ({ kpis: new Map(), final: null });

  // KPI app side, exactly as reconcile() builds it.
  const groups = new Map<string, typeof subs>();
  for (const s of subs) {
    const k = `${s.employeeProfileId}|${s.submissionMonth}`;
    const arr = groups.get(k);
    if (arr) arr.push(s);
    else groups.set(k, [s]);
  }
  const app = new Map<string, Side & { profileId: string; lastChange: Date }>();
  for (const [k, list] of groups) {
    const [profileId, month] = k.split('|');
    const code = codeOf.get(profileId);
    if (!code) continue;
    const approved = list.filter((s) => s.stage === 'APPROVED');
    const complete = approved.length > 0 && approved.length === list.length;
    const items = approved.map((s) => ({ s, weight: configForMonth(s.kpiAssignment, s).weight }));
    app.set(`${code}|${month}`, {
      profileId,
      lastChange: new Date(Math.max(...list.map((s) => s.updatedAt.getTime()))),
      kpis: new Map(items.map(({ s, weight }) => [s.id, { score: s.calculatedScore, weight }])),
      final: complete
        ? round(employeeFinalScore(items.map(({ s, weight }) => ({ score: s.calculatedScore, weight }))).finalScore, 3)
        : null,
    });
  }

  // Menaitech side.
  const conn = await pool();
  const company = companyCode();
  const [kpiRows, plans] = await Promise.all([
    conn
      .request()
      .input('c', sql.VarChar(10), company)
      .query<{ employee_code: string; m: string; sid: string; score: number; weight: number }>(
        `SELECT employee_code, CONVERT(char(7), result_month, 120) AS m, kpi_submission_id AS sid, score, weight
           FROM kpi.MonthlyKpiResult WHERE company_code=@c`
      ),
    conn
      .request()
      .input('c', sql.VarChar(10), company)
      .input('pn', sql.VarChar(50), `${PLAN_PREFIX} [0-9][0-9][0-9][0-9]-[0-9][0-9]`)
      .input('fb', sql.VarChar(50), NOTE_PREFIX)
      .query<{ employee_code: string; m: string; final_average: number | null }>(
        `SELECT employee_code, RIGHT(PlanName, 7) AS m, final_average
           FROM dbo.pay_emp_appraisals WHERE company_code=@c AND PlanName LIKE @pn AND filled_by_2=@fb`
      ),
  ]);
  const mt = new Map<string, Side & { plans: number }>();
  const mtSide = (k: string) => {
    let v = mt.get(k);
    if (!v) mt.set(k, (v = { ...empty(), plans: 0 }));
    return v;
  };
  for (const r of kpiRows.recordset) {
    mtSide(`${r.employee_code.trim().toUpperCase()}|${r.m}`).kpis.set(r.sid, { score: Number(r.score), weight: Number(r.weight) });
  }
  for (const p of plans.recordset) {
    const v = mtSide(`${p.employee_code.trim().toUpperCase()}|${p.m}`);
    v.plans++;
    v.final = p.final_average === null ? null : Number(p.final_average);
  }

  const near = (a: number, b: number, tol: number) => Math.abs(a - b) < tol;
  const jobs: DriftJob[] = [];
  for (const k of new Set([...app.keys(), ...mt.keys()])) {
    const a = app.get(k) ?? { ...empty(), profileId: undefined, lastChange: undefined };
    const b = mt.get(k) ?? { ...empty(), plans: 0 };
    const reasons: string[] = [];
    const missing = Array.from(a.kpis.keys()).filter((id) => !b.kpis.has(id)).length;
    const extra = Array.from(b.kpis.keys()).filter((id) => !a.kpis.has(id)).length;
    const changed = Array.from(a.kpis).filter(([id, x]) => {
      const y = b.kpis.get(id);
      return y && !(near(x.score, y.score, 0.0006) && near(x.weight, y.weight, 0.0006));
    }).length;
    if (missing) reasons.push(`${missing} approved KPI(s) missing`);
    if (extra) reasons.push(`${extra} KPI(s) no longer approved`);
    if (changed) reasons.push(`${changed} KPI score/weight changed`);
    if (a.final === null && b.plans > 0) reasons.push('plan should not exist');
    else if (a.final !== null && b.plans === 0) reasons.push('plan missing');
    else if (a.final !== null && b.final !== null && !near(a.final, b.final, 0.0015)) reasons.push(`total ${b.final} -> ${a.final}`);
    if (reasons.length === 0) continue;

    const [code, month] = k.split('|');
    const profileId = a.profileId ?? profileOf.get(code);
    if (!profileId) continue; // in Menaitech only, no profile left in the KPI app to reconcile from
    // Not in Menaitech at all, and nothing changed since the push said so.
    const skippedOn = skippedAt.get(`${profileId}|${month}`);
    if (skippedOn && b.kpis.size === 0 && b.plans === 0 && (!a.lastChange || a.lastChange <= skippedOn)) continue;
    jobs.push({ employeeProfileId: profileId, employeeId: code, month, reason: reasons.join('; ') });
  }
  return jobs.sort((x, y) => x.month.localeCompare(y.month) || x.employeeId.localeCompare(y.employeeId));
}
