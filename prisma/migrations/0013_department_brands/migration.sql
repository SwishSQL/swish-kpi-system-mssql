-- Companies become brands: a brand is set on the department, and every
-- employee belongs to the brand of their department. The per-employee link
-- table goes away; it was empty in production when this was written, and the
-- guard below stops the migration rather than lose rows if that has changed.
BEGIN TRY

BEGIN TRAN;

IF EXISTS (SELECT 1 FROM [dbo].[EmployeeCompany])
    THROW 50001, 'EmployeeCompany has rows: link their departments to brands and empty it before this migration.', 1;

-- DropForeignKey
ALTER TABLE [dbo].[EmployeeCompany] DROP CONSTRAINT [EmployeeCompany_employeeProfileId_fkey];

-- DropForeignKey
ALTER TABLE [dbo].[EmployeeCompany] DROP CONSTRAINT [EmployeeCompany_companyId_fkey];

-- DropTable
DROP TABLE [dbo].[EmployeeCompany];

-- CreateTable
CREATE TABLE [dbo].[DepartmentCompany] (
    [id] NVARCHAR(1000) NOT NULL,
    [departmentId] NVARCHAR(1000) NOT NULL,
    [companyId] NVARCHAR(1000),
    [effectiveQuarter] NVARCHAR(1000) NOT NULL,
    [changedByUserId] NVARCHAR(1000),
    [note] NVARCHAR(1000) NOT NULL CONSTRAINT [DepartmentCompany_note_df] DEFAULT '',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [DepartmentCompany_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [DepartmentCompany_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [DepartmentCompany_departmentId_effectiveQuarter_key] UNIQUE NONCLUSTERED ([departmentId],[effectiveQuarter])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [DepartmentCompany_companyId_idx] ON [dbo].[DepartmentCompany]([companyId]);

-- AddForeignKey
ALTER TABLE [dbo].[DepartmentCompany] ADD CONSTRAINT [DepartmentCompany_departmentId_fkey] FOREIGN KEY ([departmentId]) REFERENCES [dbo].[Department]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- AddForeignKey
ALTER TABLE [dbo].[DepartmentCompany] ADD CONSTRAINT [DepartmentCompany_companyId_fkey] FOREIGN KEY ([companyId]) REFERENCES [dbo].[Company]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
