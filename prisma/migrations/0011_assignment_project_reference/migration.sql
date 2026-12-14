-- Optional project reference on an assignment, for Operating System Maturity
-- KPIs where each employee is responsible for a different project under the
-- same KPI definition. Purely additive and nullable - no existing data changes.

BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[KpiAssignment] ADD [projectReference] NVARCHAR(1000) NULL;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
