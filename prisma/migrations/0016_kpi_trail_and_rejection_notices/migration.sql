-- Dated record of every workflow step per KPI, the approval run (cycle) of
-- each result, the rejection email log, and the HR acknowledgement permission.
-- Additive only: no existing row or column is changed or removed.
BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[KpiSubmission] ADD [cycle] INT NOT NULL CONSTRAINT [KpiSubmission_cycle_df] DEFAULT 1;

-- CreateTable
CREATE TABLE [dbo].[KpiTrailEntry] (
    [id] NVARCHAR(1000) NOT NULL,
    [employeeProfileId] NVARCHAR(1000) NOT NULL,
    [kpiSubmissionId] NVARCHAR(1000) NOT NULL,
    [kpiAssignmentId] NVARCHAR(1000) NOT NULL,
    [kpiCode] NVARCHAR(1000) NOT NULL,
    [submissionMonth] NVARCHAR(1000) NOT NULL,
    [cycle] INT NOT NULL,
    [kind] NVARCHAR(1000) NOT NULL,
    [stage] NVARCHAR(1000) NOT NULL,
    [status] NVARCHAR(1000) NOT NULL CONSTRAINT [KpiTrailEntry_status_df] DEFAULT 'DONE',
    [userId] NVARCHAR(1000),
    [userName] NVARCHAR(1000),
    [userRole] NVARCHAR(1000) NOT NULL CONSTRAINT [KpiTrailEntry_userRole_df] DEFAULT '',
    [actionDate] DATE,
    [onBehalf] BIT NOT NULL CONSTRAINT [KpiTrailEntry_onBehalf_df] DEFAULT 0,
    [comment] NVARCHAR(max) NOT NULL CONSTRAINT [KpiTrailEntry_comment_df] DEFAULT '',
    [previousValue] FLOAT(53),
    [newValue] FLOAT(53),
    [supersededOn] DATE,
    [supersededByName] NVARCHAR(1000),
    [supersededNote] NVARCHAR(1000) NOT NULL CONSTRAINT [KpiTrailEntry_supersededNote_df] DEFAULT '',
    [dedupeKey] NVARCHAR(1000) NOT NULL,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [KpiTrailEntry_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [KpiTrailEntry_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [KpiTrailEntry_dedupeKey_key] UNIQUE NONCLUSTERED ([dedupeKey])
);

-- CreateTable
CREATE TABLE [dbo].[RejectionNotice] (
    [id] NVARCHAR(1000) NOT NULL,
    [dedupeKey] NVARCHAR(1000) NOT NULL,
    [requestId] NVARCHAR(1000) NOT NULL,
    [employeeProfileId] NVARCHAR(1000) NOT NULL,
    [submissionMonth] NVARCHAR(1000) NOT NULL,
    [audience] NVARCHAR(1000) NOT NULL,
    [rejectedByUserId] NVARCHAR(1000) NOT NULL,
    [rejectedByName] NVARCHAR(1000) NOT NULL,
    [rejectedByRole] NVARCHAR(1000) NOT NULL,
    [rejectionDate] DATE NOT NULL,
    [kpis] NVARCHAR(max) NOT NULL,
    [recipients] NVARCHAR(max) NOT NULL,
    [subject] NVARCHAR(1000) NOT NULL CONSTRAINT [RejectionNotice_subject_df] DEFAULT '',
    [status] NVARCHAR(1000) NOT NULL CONSTRAINT [RejectionNotice_status_df] DEFAULT 'PENDING',
    [attempts] INT NOT NULL CONSTRAINT [RejectionNotice_attempts_df] DEFAULT 0,
    [error] NVARCHAR(max) NOT NULL CONSTRAINT [RejectionNotice_error_df] DEFAULT '',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [RejectionNotice_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [sentAt] DATETIME2,
    CONSTRAINT [RejectionNotice_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [RejectionNotice_dedupeKey_key] UNIQUE NONCLUSTERED ([dedupeKey])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [KpiTrailEntry_kpiSubmissionId_cycle_idx] ON [dbo].[KpiTrailEntry]([kpiSubmissionId], [cycle]);
CREATE NONCLUSTERED INDEX [KpiTrailEntry_employeeProfileId_submissionMonth_idx] ON [dbo].[KpiTrailEntry]([employeeProfileId], [submissionMonth]);
CREATE NONCLUSTERED INDEX [KpiTrailEntry_kpiAssignmentId_submissionMonth_idx] ON [dbo].[KpiTrailEntry]([kpiAssignmentId], [submissionMonth]);
CREATE NONCLUSTERED INDEX [KpiTrailEntry_submissionMonth_stage_idx] ON [dbo].[KpiTrailEntry]([submissionMonth], [stage]);
CREATE NONCLUSTERED INDEX [RejectionNotice_requestId_idx] ON [dbo].[RejectionNotice]([requestId]);
CREATE NONCLUSTERED INDEX [RejectionNotice_employeeProfileId_submissionMonth_idx] ON [dbo].[RejectionNotice]([employeeProfileId], [submissionMonth]);

-- New permission: HR acknowledgement -> SUPER_ADMIN, ADMIN and HR_ADMIN.
-- Created here, not only by the seed, because a deploy does not run the seed.
INSERT INTO [dbo].[Permission] ([id], [code], [name], [description])
SELECT CONVERT(NVARCHAR(36), NEWID()), v.[code], v.[name], v.[description]
FROM (VALUES
    (N'submissions.hr_acknowledge', N'Acknowledge KPI submissions (HR)', N'Record the HR acknowledgement of results Compliance has approved, for one employee or a whole department (includes viewing all submissions)')
) AS v([code], [name], [description])
WHERE NOT EXISTS (SELECT 1 FROM [dbo].[Permission] p WHERE p.[code] = v.[code]);

INSERT INTO [dbo].[RolePermission] ([id], [role], [permissionId])
SELECT CONVERT(NVARCHAR(36), NEWID()), r.[role], p.[id]
FROM [dbo].[Permission] p
CROSS JOIN (VALUES (N'SUPER_ADMIN'), (N'ADMIN'), (N'HR_ADMIN')) AS r([role])
WHERE p.[code] = N'submissions.hr_acknowledge'
  AND NOT EXISTS (SELECT 1 FROM [dbo].[RolePermission] x WHERE x.[role] = r.[role] AND x.[permissionId] = p.[id]);

UPDATE [dbo].[SystemSetting]
SET [value] = CASE WHEN LTRIM(RTRIM([value])) = N'[]'
                   THEN N'["submissions.hr_acknowledge"]'
                   ELSE LEFT(RTRIM([value]), LEN([value]) - 1) + N',"submissions.hr_acknowledge"]' END,
    [updatedAt] = SYSUTCDATETIME()
WHERE [key] = N'seeded_permission_codes'
  AND RTRIM([value]) LIKE N'%]'
  AND [value] NOT LIKE N'%"submissions.hr_acknowledge"%';

-- From this moment every step is recorded per KPI; earlier ones are read back
-- from the approval history (src/lib/kpiTrailReplay.ts).
INSERT INTO [dbo].[SystemSetting] ([key], [value], [updatedAt])
SELECT N'kpi_trail_since', CONVERT(NVARCHAR(30), SYSUTCDATETIME(), 126) + N'Z', SYSUTCDATETIME()
WHERE NOT EXISTS (SELECT 1 FROM [dbo].[SystemSetting] WHERE [key] = N'kpi_trail_since');

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
