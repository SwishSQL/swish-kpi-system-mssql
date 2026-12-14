-- Monthly company financials (Sales and EBITDA, target and actual) with their
-- approval trail, and the three finance permissions. Purely additive.

BEGIN TRY

BEGIN TRAN;

CREATE TABLE [dbo].[CompanyFinance] (
    [id] NVARCHAR(1000) NOT NULL,
    [companyId] NVARCHAR(1000) NOT NULL,
    [month] NVARCHAR(10) NOT NULL,
    [salesTarget] FLOAT(53),
    [salesActual] FLOAT(53),
    [ebitdaTarget] FLOAT(53),
    [ebitdaActual] FLOAT(53),
    [evidence] NVARCHAR(1000),
    [note] NVARCHAR(1000),
    [status] NVARCHAR(1000) NOT NULL CONSTRAINT [CompanyFinance_status_df] DEFAULT 'DRAFT',
    [enteredByUserId] NVARCHAR(1000),
    [reviewedByUserId] NVARCHAR(1000),
    [publishedAt] DATETIME2,
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [CompanyFinance_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    [updatedAt] DATETIME2 NOT NULL,
    CONSTRAINT [CompanyFinance_pkey] PRIMARY KEY CLUSTERED ([id]),
    CONSTRAINT [CompanyFinance_companyId_month_key] UNIQUE NONCLUSTERED ([companyId],[month])
);

CREATE TABLE [dbo].[CompanyFinanceEvent] (
    [id] NVARCHAR(1000) NOT NULL,
    [financeId] NVARCHAR(1000) NOT NULL,
    [action] NVARCHAR(1000) NOT NULL,
    [byUserId] NVARCHAR(1000),
    [note] NVARCHAR(1000),
    [snapshot] NVARCHAR(max),
    [createdAt] DATETIME2 NOT NULL CONSTRAINT [CompanyFinanceEvent_createdAt_df] DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT [CompanyFinanceEvent_pkey] PRIMARY KEY CLUSTERED ([id])
);

CREATE NONCLUSTERED INDEX [CompanyFinance_month_idx] ON [dbo].[CompanyFinance]([month]);
CREATE NONCLUSTERED INDEX [CompanyFinanceEvent_financeId_idx] ON [dbo].[CompanyFinanceEvent]([financeId]);

ALTER TABLE [dbo].[CompanyFinance] ADD CONSTRAINT [CompanyFinance_companyId_fkey] FOREIGN KEY ([companyId]) REFERENCES [dbo].[Company]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;
ALTER TABLE [dbo].[CompanyFinanceEvent] ADD CONSTRAINT [CompanyFinanceEvent_financeId_fkey] FOREIGN KEY ([financeId]) REFERENCES [dbo].[CompanyFinance]([id]) ON DELETE NO ACTION ON UPDATE NO ACTION;

-- Permissions
IF NOT EXISTS (SELECT 1 FROM [dbo].[Permission] WHERE [code] = 'finance.view')
    INSERT INTO [dbo].[Permission] ([id], [code], [name], [description])
    VALUES (CONCAT('perm_', REPLACE(CONVERT(NVARCHAR(36), NEWID()), '-', '')), 'finance.view',
            'View company financials', 'See the confidential Sales and EBITDA amounts of the companies');
IF NOT EXISTS (SELECT 1 FROM [dbo].[Permission] WHERE [code] = 'finance.enter')
    INSERT INTO [dbo].[Permission] ([id], [code], [name], [description])
    VALUES (CONCAT('perm_', REPLACE(CONVERT(NVARCHAR(36), NEWID()), '-', '')), 'finance.enter',
            'Enter company financials', 'Enter monthly Sales and EBITDA targets and actuals and submit them for approval');
IF NOT EXISTS (SELECT 1 FROM [dbo].[Permission] WHERE [code] = 'finance.approve')
    INSERT INTO [dbo].[Permission] ([id], [code], [name], [description])
    VALUES (CONCAT('perm_', REPLACE(CONVERT(NVARCHAR(36), NEWID()), '-', '')), 'finance.approve',
            'Approve company financials', 'Approve and publish, or return, submitted monthly company financials');

-- Super Admin only by default: financial amounts are confidential. Other roles
-- are granted individually on the Permissions page.
INSERT INTO [dbo].[RolePermission] ([id], [role], [permissionId])
SELECT CONCAT('rp_', REPLACE(CONVERT(NVARCHAR(36), NEWID()), '-', '')), 'SUPER_ADMIN', p.[id]
FROM [dbo].[Permission] p
WHERE p.[code] IN ('finance.view', 'finance.enter', 'finance.approve')
  AND NOT EXISTS (SELECT 1 FROM [dbo].[RolePermission] x WHERE x.[role] = 'SUPER_ADMIN' AND x.[permissionId] = p.[id]);

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
