-- UNDO for the SWiSH KPI -> Menaitech sync. Removes ONLY what the sync wrote:
--   * appraisal plans named 'SWiSH KPI YYYY-MM' (pay_emp_appraisals and their
--     objective / KPI rows) and the 'SWiSH KPI Results' master objective
--   * dbo.pay_emp_evaluation_results rows whose notes start with 'SWiSH KPI'
--     (rows Menaitech wrote itself never carry that prefix and are untouched)
--   * everything in the [kpi] schema (our own tables/view)
--
-- Set @employee_code to undo one employee only, or leave NULL for everyone.
-- Set @drop_objects = 1 to also drop the kpi schema objects (full uninstall).
-- Runs in one transaction and prints row counts; change COMMIT to ROLLBACK
-- for a dry run.
--
-- Also turn the push off in the KPI app (.env: MENAITECH_SYNC_ENABLED=false),
-- otherwise the next approval writes the rows back.

SET XACT_ABORT ON;
DECLARE @company_code  VARCHAR(10) = 'EGT';
DECLARE @employee_code VARCHAR(15) = NULL;   -- e.g. '235'
DECLARE @drop_objects  BIT         = 0;

BEGIN TRAN;

-- Appraisal plans named 'SWiSH KPI YYYY-MM' (filled_by_2 = 'SWiSH KPI') and their children.
DECLARE @plans TABLE (employee_code VARCHAR(15), serial NUMERIC(10,0));
INSERT INTO @plans
SELECT employee_code, internal_serial FROM dbo.pay_emp_appraisals
WHERE company_code = @company_code
  AND PlanName LIKE 'SWiSH KPI [0-9][0-9][0-9][0-9]-[0-9][0-9]'
  AND filled_by_2 = 'SWiSH KPI'
  AND (@employee_code IS NULL OR employee_code = @employee_code);

DELETE x FROM dbo.pay_emp_appraisal_Initiatives_ext x JOIN @plans p ON p.employee_code = x.employee_code AND p.serial = x.appraisal_serial WHERE x.company_code = @company_code;
PRINT CONCAT('pay_emp_appraisal_Initiatives_ext deleted: ', @@ROWCOUNT);
DELETE x FROM dbo.pay_emp_appraisal_Initiatives x JOIN @plans p ON p.employee_code = x.employee_code AND p.serial = x.appraisal_serial WHERE x.company_code = @company_code;
PRINT CONCAT('pay_emp_appraisal_Initiatives deleted: ', @@ROWCOUNT);
DELETE x FROM dbo.pay_emp_appraisals_objectives x JOIN @plans p ON p.employee_code = x.employee_code AND p.serial = x.internal_serial WHERE x.company_code = @company_code;
PRINT CONCAT('pay_emp_appraisals_objectives deleted: ', @@ROWCOUNT);
DELETE x FROM dbo.pay_emp_appraisals x JOIN @plans p ON p.employee_code = x.employee_code AND p.serial = x.internal_serial WHERE x.company_code = @company_code;
PRINT CONCAT('pay_emp_appraisals (plans) deleted: ', @@ROWCOUNT);

-- The 'SWiSH KPI Results' master objective, once no plan uses it any more.
DELETE o FROM dbo.appraisal_objectives o
WHERE o.company_code = @company_code AND o.objective_text_eng = N'SWiSH KPI Results'
  -- objective_id is per branch, and plan objectives carry no branch: go via the employee.
  AND NOT EXISTS (SELECT 1 FROM dbo.pay_emp_appraisals_objectives po
                  JOIN dbo.pay_employees e ON e.company_code = po.company_code AND e.employee_code = po.employee_code
                  WHERE po.company_code = o.company_code AND e.branch_code = o.branch_code AND po.objective_id = o.objective_id);
PRINT CONCAT('appraisal_objectives (master) deleted: ', @@ROWCOUNT);

DELETE FROM dbo.pay_emp_evaluation_results
WHERE company_code = @company_code
  AND CAST(notes AS NVARCHAR(200)) LIKE N'SWiSH KPI%'
  AND (@employee_code IS NULL OR employee_code = @employee_code);
PRINT CONCAT('pay_emp_evaluation_results deleted: ', @@ROWCOUNT);

IF OBJECT_ID('kpi.MonthlyKpiResult') IS NOT NULL
BEGIN
  DELETE FROM kpi.MonthlyKpiResult
  WHERE company_code = @company_code AND (@employee_code IS NULL OR employee_code = @employee_code);
  PRINT CONCAT('kpi.MonthlyKpiResult deleted: ', @@ROWCOUNT);
END

IF OBJECT_ID('kpi.MonthlyScore') IS NOT NULL
BEGIN
  DELETE FROM kpi.MonthlyScore
  WHERE company_code = @company_code AND (@employee_code IS NULL OR employee_code = @employee_code);
  PRINT CONCAT('kpi.MonthlyScore deleted: ', @@ROWCOUNT);
END

IF @drop_objects = 1
BEGIN
  IF OBJECT_ID('kpi.vw_EmployeeMonthlyKpi') IS NOT NULL EXEC('DROP VIEW kpi.vw_EmployeeMonthlyKpi');
  IF OBJECT_ID('kpi.MonthlyKpiResult') IS NOT NULL EXEC('DROP TABLE kpi.MonthlyKpiResult');
  IF OBJECT_ID('kpi.MonthlyScore') IS NOT NULL EXEC('DROP TABLE kpi.MonthlyScore');
  IF SCHEMA_ID('kpi') IS NOT NULL EXEC('DROP SCHEMA kpi');
  PRINT 'kpi schema objects dropped';
END

COMMIT TRAN;
