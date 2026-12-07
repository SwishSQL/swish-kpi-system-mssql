-- One-off cleanup, 2026-12-07, requested by the owner: delete the test /
-- legacy objective appraisal plans that were created by hand in Menaitech,
-- so only plans synced from the SWiSH KPI system remain.
--
-- DELETES: every plan in pay_emp_appraisals that is NOT
--   * a sync plan ('SWiSH KPI YYYY-MM', filled_by_2 = 'SWiSH KPI'),
--   * a probation evaluation (name contains 'probation'), or
--   * a performance appraisal (name starts with 'Performance appraisal').
-- = 82 plans (62 from 2025 on / undated + 20 from 2021-2024).
--
-- Uses Menaitech's own dbo.Sp_EmployeesPalns_DeleteAppraisal per plan (the
-- procedure the app itself uses), after copying every row it will delete into
-- schema kpi_backup. Full copy-only backup taken first:
--   E:\MenaitechBackups\Menaitech_before_test_plan_cleanup_20261207.bak
-- One transaction; commits only if exactly the targeted plans are gone.

SET NOCOUNT ON; SET XACT_ABORT ON;
IF SCHEMA_ID('kpi_backup') IS NULL EXEC('CREATE SCHEMA kpi_backup');

IF OBJECT_ID('kpi_backup.target_plans') IS NOT NULL
BEGIN
  RAISERROR('kpi_backup.target_plans already exists - this cleanup already ran. Nothing done.', 16, 1);
  RETURN;
END

BEGIN TRAN;

SELECT a.company_code, a.employee_code, a.internal_serial, a.PlanName, a.from_date, a.to_date, a.StatusID, SYSDATETIME() AS backed_up_at
INTO kpi_backup.target_plans
FROM dbo.pay_emp_appraisals a
WHERE NOT (a.PlanName LIKE 'SWiSH KPI 20%' AND a.filled_by_2 = 'SWiSH KPI')
  AND NOT (ISNULL(a.PlanName,'') LIKE '%probation%')
  AND NOT (ISNULL(a.PlanName,'') LIKE 'Performance appraisal%');

DECLARE @targets INT = (SELECT COUNT(*) FROM kpi_backup.target_plans);
PRINT CONCAT('target plans: ', @targets);
IF @targets <> 82
BEGIN
  ROLLBACK;
  RAISERROR('Expected 82 target plans - data changed since it was reviewed. Nothing deleted.', 16, 1);
  RETURN;
END

-- Row-level backup of everything the delete procedure touches.
-- (table, serial column, company column, employee column)
DECLARE @t TABLE (tbl SYSNAME, sercol SYSNAME, compcol SYSNAME, empcol SYSNAME);
INSERT INTO @t VALUES
 ('dbo.Review_Initiatives_History','appraisal_serial','company_code','employee_code'),
 ('Appraisal.setting_periodic_revision_Emp','AppraisalID','CompanyCode','EmployeeCode'),
 ('dbo.pay_emp_appraisal_skills_Ev','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisal_skills','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisal_Initiatives_ext','appraisal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisalInitiativesEv','appraisal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisal_Initiatives','appraisal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisals_objectives','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisals_questions_Extension','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisals_question_Ev','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisals_questions','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisals_obj_factors','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_evaluation_results','appraisal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisals_evaluators','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisals_training','internal_serial','company_code','employee_code'),
 ('dbo.HR_Appraisal_Objection','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisal_aims','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisal_opinion','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisal_dev_methods','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisal_review','internal_serial','company_code','employee_code'),
 ('dbo.pay_emp_appraisals','internal_serial','company_code','employee_code');

DECLARE @tbl SYSNAME, @ser SYSNAME, @comp SYSNAME, @emp SYSNAME, @sql NVARCHAR(MAX);
DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT tbl, sercol, compcol, empcol FROM @t;
OPEN c; FETCH NEXT FROM c INTO @tbl, @ser, @comp, @emp;
WHILE @@FETCH_STATUS = 0
BEGIN
  SET @sql = N'SELECT x.* INTO kpi_backup.' + QUOTENAME(PARSENAME(@tbl,1)) + N' FROM ' + @tbl + N' x
    JOIN kpi_backup.target_plans p ON p.company_code = x.' + QUOTENAME(@comp) + N' AND p.employee_code = x.' + QUOTENAME(@emp) + N' AND p.internal_serial = x.' + QUOTENAME(@ser) + N';
    PRINT CONCAT(''backed up ' + @tbl + N': '', @@ROWCOUNT);';
  EXEC sp_executesql @sql;
  FETCH NEXT FROM c INTO @tbl, @ser, @comp, @emp;
END
CLOSE c; DEALLOCATE c;

-- Delete with Menaitech's own procedure, one plan at a time.
DECLARE @co VARCHAR(15), @ec VARCHAR(15), @s NUMERIC(18,0), @n INT = 0;
DECLARE d CURSOR LOCAL FAST_FORWARD FOR SELECT company_code, employee_code, internal_serial FROM kpi_backup.target_plans;
OPEN d; FETCH NEXT FROM d INTO @co, @ec, @s;
WHILE @@FETCH_STATUS = 0
BEGIN
  EXEC dbo.Sp_EmployeesPalns_DeleteAppraisal @CompanyID = @co, @internalserial = @s, @EmployeeCode = @ec;
  SET @n += 1;
  FETCH NEXT FROM d INTO @co, @ec, @s;
END
CLOSE d; DEALLOCATE d;
PRINT CONCAT('plans deleted via procedure: ', @n);

DECLARE @left INT = (SELECT COUNT(*) FROM dbo.pay_emp_appraisals a JOIN kpi_backup.target_plans p
                     ON p.company_code = a.company_code AND p.employee_code = a.employee_code AND p.internal_serial = a.internal_serial);
DECLARE @remaining INT = (SELECT COUNT(*) FROM dbo.pay_emp_appraisals);
PRINT CONCAT('target plans left: ', @left, ' | plans remaining in table: ', @remaining);

IF @left = 0
BEGIN
  COMMIT;
  PRINT 'COMMITTED';
END
ELSE
BEGIN
  ROLLBACK;
  PRINT 'ROLLED BACK - nothing changed';
END
