-- Lets the sync login read employee positions for the daily position pull
-- (src/lib/menaitechPositions.ts). Column-level on purpose: pay_code_tables is
-- Menaitech's generic settings table and also holds secrets (e.g. provider
-- passwords), so only the code and name columns are readable.
-- Run once on the Menaitech database as an admin. Applied to production 2026-12-19.
GRANT SELECT ON dbo.pay_code_tables
  (company_code, branch_code, system_code_type, system_code, system_desp_e, system_desp_a)
  TO swish_kpi_sync;
-- dbo.pay_employees is already readable (SELECT granted for the KPI push).
