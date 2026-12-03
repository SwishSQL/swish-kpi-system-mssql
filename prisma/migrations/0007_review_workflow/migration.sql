BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[KpiSubmission] ADD [adjustedByUserId] NVARCHAR(1000),
[adjustmentReason] NVARCHAR(max) NOT NULL CONSTRAINT [KpiSubmission_adjustmentReason_df] DEFAULT '',
[originalActualResult] FLOAT(53);

-- AlterTable
ALTER TABLE [dbo].[Attachment] ADD [kind] NVARCHAR(1000) NOT NULL CONSTRAINT [Attachment_kind_df] DEFAULT 'EVIDENCE';

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
