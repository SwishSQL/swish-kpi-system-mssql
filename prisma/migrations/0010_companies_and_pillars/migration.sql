-- Companies, employee-company history, KPI strategic pillar, and the
-- "View / Manage companies" permissions with their default role grants.
-- The deploy runs migrations but not the seed, so the permissions are created
-- here; the seed's own upsert finds them already present and leaves them be.
-- Purely additive - no existing data changes.

BEGIN TRY

BEGIN TRAN;

-- AlterTable
ALTER TABLE [dbo].[Kpi] ADD [strategicPillar] NVARCHAR(1000) NULL;

-- CreateTable
CREATE TABLE [dbo].[Company] (
    [id] NVARCHAR(1000) NOT NULL,
    [code] NVARCHAR(1000) NOT NULL,
    [name] NVARCHAR(1000) NOT NULL,
    [companyType] NVARCHAR(1000) NOT NULL CONSTRAINT [Company_companyType_df] DEFAULT 'SUBSIDIARY',
    [parentCompanyId] NVARCHAR(1000) NULL,
    [isActive] BIT NOT NULL CONSTRAINT [Company_isActive_df] DEFAULT 1,
    [effectiveDate] DATETIME2 NOT NULL CONSTRAINT [Company_effectiveDate_df] DEFAULT CURRENT_TIMESTAMP,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [Company_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [Company_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [Company_code_key] UNIQUE NONCLUSTERED ([code])
);

-- CreateTable
CREATE TABLE [dbo].[EmployeeCompany] (
    [id] NVARCHAR(1000) NOT NULL,
    [employeeProfileId] NVARCHAR(1000) NOT NULL,
    [companyId] NVARCHAR(1000) NOT NULL,
    [effectiveQuarter] NVARCHAR(1000) NOT NULL,
    [changedByUserId] NVARCHAR(1000) NULL,
    [note] NVARCHAR(1000) NOT NULL CONSTRAINT [EmployeeCompany_note_df] DEFAULT '',
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [EmployeeCompany_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [EmployeeCompany_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [EmployeeCompany_employeeProfileId_effectiveQuarter_key] UNIQUE NONCLUSTERED ([employeeProfileId],[effectiveQuarter])
);

-- CreateIndex
CREATE NONCLUSTERED INDEX [EmployeeCompany_companyId_idx] ON [dbo].[EmployeeCompany]([companyId]);

-- AddForeignKey
ALTER TABLE [dbo].[Company] ADD CONSTRAINT [Company_parentCompanyId_fkey] FOREIGN KEY ([parentCompanyId]) REFERENCES [dbo].[Company]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[EmployeeCompany] ADD CONSTRAINT [EmployeeCompany_employeeProfileId_fkey] FOREIGN KEY ([employeeProfileId]) REFERENCES [dbo].[EmployeeProfile]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[EmployeeCompany] ADD CONSTRAINT [EmployeeCompany_companyId_fkey] FOREIGN KEY ([companyId]) REFERENCES [dbo].[Company]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Permissions
IF NOT EXISTS (SELECT 1 FROM [dbo].[Permission] WHERE [code] = 'companies.view')
    INSERT INTO [dbo].[Permission] ([id], [code], [name], [description])
    VALUES (CONCAT('perm_', REPLACE(CONVERT(NVARCHAR(36), NEWID()), '-', '')), 'companies.view',
            'View companies', 'View the companies of the group and which employees belong to each');
IF NOT EXISTS (SELECT 1 FROM [dbo].[Permission] WHERE [code] = 'companies.manage')
    INSERT INTO [dbo].[Permission] ([id], [code], [name], [description])
    VALUES (CONCAT('perm_', REPLACE(CONVERT(NVARCHAR(36), NEWID()), '-', '')), 'companies.manage',
            'Manage companies', 'Create and edit companies and assign employees to them');

-- Default grants: the same roles DEFAULT_ROLE_PERMISSIONS gives them.
INSERT INTO [dbo].[RolePermission] ([id], [role], [permissionId])
SELECT CONCAT('rp_', REPLACE(CONVERT(NVARCHAR(36), NEWID()), '-', '')), r.[role], p.[id]
FROM (VALUES ('SUPER_ADMIN'), ('ADMIN')) AS r([role])
CROSS JOIN [dbo].[Permission] p
WHERE p.[code] IN ('companies.view', 'companies.manage')
  AND NOT EXISTS (SELECT 1 FROM [dbo].[RolePermission] x WHERE x.[role] = r.[role] AND x.[permissionId] = p.[id]);

INSERT INTO [dbo].[RolePermission] ([id], [role], [permissionId])
SELECT CONCAT('rp_', REPLACE(CONVERT(NVARCHAR(36), NEWID()), '-', '')), r.[role], p.[id]
FROM (VALUES ('COMPLIANCE_SPECIALIST'), ('HR_ADMIN')) AS r([role])
CROSS JOIN [dbo].[Permission] p
WHERE p.[code] = 'companies.view'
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
