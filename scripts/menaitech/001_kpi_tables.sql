-- SWiSH KPI -> Menaitech integration: objects created inside the Menaitech
-- database. Run once per Menaitech database (Menaitechtest first, then
-- Menaitech). Idempotent - safe to re-run.
--
-- Owns only the [kpi] schema. The only Menaitech table the sync writes outside
-- it is dbo.pay_emp_evaluation_results (one row per employee per month, notes
-- starting with 'SWiSH KPI'); see src/lib/menaitech.ts.

IF SCHEMA_ID('kpi') IS NULL EXEC('CREATE SCHEMA kpi');
GO

IF OBJECT_ID('kpi.MonthlyKpiResult') IS NULL
CREATE TABLE kpi.MonthlyKpiResult (
  company_code        VARCHAR(10)    NOT NULL,
  employee_code       VARCHAR(15)    NOT NULL,
  result_month        DATE           NOT NULL,  -- 1st of the month
  kpi_code            VARCHAR(50)    NOT NULL,
  kpi_title           NVARCHAR(500)  NOT NULL,
  matrix_type         VARCHAR(20)    NULL,      -- UNIT | TIME | PERCENTAGE
  variance_indicator  CHAR(1)        NULL,      -- U (higher better) | D (lower better)
  target              DECIMAL(18,4)  NULL,
  threshold           DECIMAL(18,4)  NULL,
  weight              DECIMAL(9,4)   NULL,
  actual_result       DECIMAL(18,4)  NULL,
  score               DECIMAL(9,4)   NOT NULL,  -- monthly KPI score, 0-100 (cap per KPI)
  weighted_score      DECIMAL(9,4)   NOT NULL,
  performance_status  VARCHAR(40)    NULL,
  approved_at         DATETIME2(0)   NULL,
  kpi_submission_id   VARCHAR(40)    NOT NULL,  -- KpiSubmission.id in the KPI app
  synced_at           DATETIME2(0)   NOT NULL CONSTRAINT DF_MonthlyKpiResult_synced DEFAULT SYSDATETIME(),
  CONSTRAINT PK_MonthlyKpiResult PRIMARY KEY (company_code, employee_code, result_month, kpi_code)
);
GO

IF OBJECT_ID('kpi.MonthlyScore') IS NULL
CREATE TABLE kpi.MonthlyScore (
  company_code    VARCHAR(10)   NOT NULL,
  employee_code   VARCHAR(15)   NOT NULL,
  result_month    DATE          NOT NULL,
  final_score     DECIMAL(9,4)  NOT NULL,      -- sum of weighted scores
  total_weight    DECIMAL(9,4)  NOT NULL,
  kpi_count       INT           NOT NULL,
  grading         NUMERIC(10,0) NULL,          -- appraisal_result_levels.internal_serial
  synced_at       DATETIME2(0)  NOT NULL CONSTRAINT DF_MonthlyScore_synced DEFAULT SYSDATETIME(),
  CONSTRAINT PK_MonthlyScore PRIMARY KEY (company_code, employee_code, result_month)
);
GO

-- Readable view for HR / Menaitech reports.
CREATE OR ALTER VIEW kpi.vw_EmployeeMonthlyKpi AS
SELECT r.company_code, r.employee_code, e.employee_name_eng, r.result_month,
       r.kpi_code, r.kpi_title, r.target, r.actual_result, r.weight,
       r.score, r.weighted_score, r.performance_status,
       s.final_score AS month_final_score, r.approved_at, r.synced_at
FROM kpi.MonthlyKpiResult r
LEFT JOIN dbo.pay_employees e ON e.company_code = r.company_code AND e.employee_code = r.employee_code
LEFT JOIN kpi.MonthlyScore s ON s.company_code = r.company_code AND s.employee_code = r.employee_code AND s.result_month = r.result_month;
GO
