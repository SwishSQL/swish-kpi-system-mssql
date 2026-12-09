-- KPI submission reminders: a history table for the reminder emails, and the
-- "Send KPI Submission Reminders" permission with its default role grants.
-- The deploy runs migrations but not the seed, so the permission is created
-- here; the seed's own upsert finds it already present and leaves it be.
-- Purely additive - no existing data changes.

BEGIN TRY

BEGIN TRAN;

-- CreateTable
CREATE TABLE [dbo].[SubmissionReminder] (
    [id] NVARCHAR(1000) NOT NULL,
    [departmentId] NVARCHAR(1000) NOT NULL,
    [departmentName] NVARCHAR(1000) NOT NULL,
    [submissionMonth] NVARCHAR(1000) NOT NULL,
    [recipientEmail] NVARCHAR(1000) NOT NULL,
    [recipientName] NVARCHAR(1000) NOT NULL,
    [sentByUserId] NVARCHAR(1000) NOT NULL,
    [eligibleCount] INT NOT NULL,
    [pendingCount] INT NOT NULL,
    [status] NVARCHAR(1000) NOT NULL,
    [error] NVARCHAR(max) NOT NULL CONSTRAINT [SubmissionReminder_error_df] DEFAULT '',
    [sentAt] DATETIME2 NOT NULL CONSTRAINT [SubmissionReminder_sentAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [SubmissionReminder_pkey] PRIMARY KEY CLUSTERED ([id])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [SubmissionReminder_submissionMonth_departmentId_sentAt_idx] ON [dbo].[SubmissionReminder]([submissionMonth], [departmentId], [sentAt]);

-- Permission
IF NOT EXISTS (SELECT 1 FROM [dbo].[Permission] WHERE [code] = 'submissions.send_reminders')
    INSERT INTO [dbo].[Permission] ([id], [code], [name], [description])
    VALUES (CONCAT('perm_', REPLACE(CONVERT(NVARCHAR(36), NEWID()), '-', '')), 'submissions.send_reminders',
            'Send KPI Submission Reminders', 'Email department managers the list of employees who have not completed their KPI submissions');

-- Default grants: the same roles DEFAULT_ROLE_PERMISSIONS gives it.
INSERT INTO [dbo].[RolePermission] ([id], [role], [permissionId])
SELECT CONCAT('rp_', REPLACE(CONVERT(NVARCHAR(36), NEWID()), '-', '')), r.[role], p.[id]
FROM (VALUES ('SUPER_ADMIN'), ('ADMIN'), ('COMPLIANCE_SPECIALIST')) AS r([role])
CROSS JOIN [dbo].[Permission] p
WHERE p.[code] = 'submissions.send_reminders'
  AND NOT EXISTS (SELECT 1 FROM [dbo].[RolePermission] x WHERE x.[role] = r.[role] AND x.[permissionId] = p.[id]);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
