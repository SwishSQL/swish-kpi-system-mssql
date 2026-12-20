BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[SubmissionPeriod] ADD [complianceDeadlineAt] DATETIME2,
[departmentManagerDeadlineAt] DATETIME2,
[lineManagerDeadlineAt] DATETIME2;

-- CreateTable
CREATE TABLE [dbo].[EmployeePerformanceProfile] (
    [id] NVARCHAR(1000) NOT NULL,
    [employeeProfileId] NVARCHAR(1000) NOT NULL,
    [profile] NVARCHAR(1000) NOT NULL,
    [effectiveQuarter] NVARCHAR(1000) NOT NULL,
    [justification] NVARCHAR(1000) NOT NULL CONSTRAINT [EmployeePerformanceProfile_justification_df] DEFAULT '',
    [setByUserId] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [EmployeePerformanceProfile_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [EmployeePerformanceProfile_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [EmployeePerformanceProfile_employeeProfileId_effectiveQuarter_key] UNIQUE NONCLUSTERED ([employeeProfileId],[effectiveQuarter])
);

-- CreateTable
CREATE TABLE [dbo].[ScorecardPolicy] (
    [id] NVARCHAR(1000) NOT NULL,
    [profile] NVARCHAR(1000) NOT NULL,
    [effectiveQuarter] NVARCHAR(1000) NOT NULL,
    [kpiWeight] FLOAT(53) NOT NULL,
    [salesWeight] FLOAT(53),
    [ebitdaWeight] FLOAT(53),
    [kpiThreshold] FLOAT(53) NOT NULL,
    [salesThreshold] FLOAT(53),
    [ebitdaThreshold] FLOAT(53),
    [note] NVARCHAR(1000) NOT NULL CONSTRAINT [ScorecardPolicy_note_df] DEFAULT '',
    [setByUserId] NVARCHAR(1000),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [ScorecardPolicy_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [ScorecardPolicy_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [ScorecardPolicy_profile_effectiveQuarter_key] UNIQUE NONCLUSTERED ([profile],[effectiveQuarter])
);

-- AddForeignKey
ALTER TABLE [dbo].[EmployeePerformanceProfile] ADD CONSTRAINT [EmployeePerformanceProfile_employeeProfileId_fkey] FOREIGN KEY ([employeeProfileId]) REFERENCES [dbo].[EmployeeProfile]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH

