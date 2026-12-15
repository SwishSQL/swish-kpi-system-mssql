-- Status board for the Menaitech push (src/lib/menaitech.ts). Purely additive.

BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[MenaitechSyncLog] (
    [id] NVARCHAR(1000) NOT NULL,
    [employeeProfileId] NVARCHAR(1000) NOT NULL,
    [submissionMonth] NVARCHAR(1000) NOT NULL,
    [status] NVARCHAR(1000) NOT NULL,
    [kpisSynced] INT NOT NULL CONSTRAINT [MenaitechSyncLog_kpisSynced_df] DEFAULT 0,
    [finalScore] FLOAT(53),
    [detail] NVARCHAR(max) NOT NULL CONSTRAINT [MenaitechSyncLog_detail_df] DEFAULT '',
    [attempts] INT NOT NULL CONSTRAINT [MenaitechSyncLog_attempts_df] DEFAULT 1,
    [syncedAt] DATETIME2 NOT NULL CONSTRAINT [MenaitechSyncLog_syncedAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [MenaitechSyncLog_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [MenaitechSyncLog_employeeProfileId_submissionMonth_key] UNIQUE NONCLUSTERED ([employeeProfileId],[submissionMonth])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [MenaitechSyncLog_status_idx] ON [dbo].[MenaitechSyncLog]([status]);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
