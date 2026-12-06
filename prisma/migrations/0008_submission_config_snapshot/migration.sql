-- Snapshot of the assignment's target/threshold/weight on each recorded result,
-- so editing an assignment later never rewrites an earlier month. Nullable and
-- not back-filled: existing rows keep reading the assignment's current values,
-- exactly as before this migration. Purely additive - no existing data changes.

BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[KpiSubmission] ADD [targetAtSubmission] FLOAT(53),
[thresholdAtSubmission] FLOAT(53),
[weightAtSubmission] FLOAT(53);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
