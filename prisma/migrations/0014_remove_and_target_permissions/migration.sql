-- New permissions: removing users, departments and brands, and setting brand
-- targets apart from entering actuals. They are created here, not only by the
-- seed, because a deploy does not run the seed.
--   *.delete        -> SUPER_ADMIN and ADMIN (as DEFAULT_ROLE_PERMISSIONS)
--   finance.targets -> SUPER_ADMIN and every role, and every user override,
--                      that holds finance.enter today (who entered targets
--                      until now keeps being able to).
BEGIN TRY

BEGIN TRAN;

INSERT INTO [dbo].[Permission] ([id], [code], [name], [description])
SELECT CONVERT(NVARCHAR(36), NEWID()), v.[code], v.[name], v.[description]
FROM (VALUES
    (N'users.delete', N'Remove users', N'Remove a user: deleted outright when nothing is recorded against them, otherwise deactivated so their KPI history stays'),
    (N'departments.delete', N'Remove departments', N'Delete a department that has no employees and owns no KPIs'),
    (N'companies.delete', N'Remove brands', N'Delete a brand that has no financial records and no brands under it; its departments are left without a brand'),
    (N'finance.targets', N'Set brand targets', N'Set the monthly Sales and EBITDA targets of the brands')
) AS v([code], [name], [description])
WHERE NOT EXISTS (SELECT 1 FROM [dbo].[Permission] p WHERE p.[code] = v.[code]);

INSERT INTO [dbo].[RolePermission] ([id], [role], [permissionId])
SELECT CONVERT(NVARCHAR(36), NEWID()), r.[role], p.[id]
FROM [dbo].[Permission] p
CROSS JOIN (VALUES (N'SUPER_ADMIN'), (N'ADMIN')) AS r([role])
WHERE p.[code] IN (N'users.delete', N'departments.delete', N'companies.delete')
  AND NOT EXISTS (SELECT 1 FROM [dbo].[RolePermission] x WHERE x.[role] = r.[role] AND x.[permissionId] = p.[id]);

INSERT INTO [dbo].[RolePermission] ([id], [role], [permissionId])
SELECT CONVERT(NVARCHAR(36), NEWID()), r.[role], t.[id]
FROM [dbo].[Permission] t
CROSS JOIN (
    SELECT rp.[role] AS [role]
    FROM [dbo].[RolePermission] rp
    JOIN [dbo].[Permission] e ON e.[id] = rp.[permissionId]
    WHERE e.[code] = N'finance.enter'
    UNION
    SELECT N'SUPER_ADMIN'
) AS r
WHERE t.[code] = N'finance.targets'
  AND NOT EXISTS (SELECT 1 FROM [dbo].[RolePermission] x WHERE x.[role] = r.[role] AND x.[permissionId] = t.[id]);

INSERT INTO [dbo].[UserPermissionOverride] ([id], [userId], [permissionId], [allowed])
SELECT CONVERT(NVARCHAR(36), NEWID()), o.[userId], t.[id], o.[allowed]
FROM [dbo].[UserPermissionOverride] o
JOIN [dbo].[Permission] e ON e.[id] = o.[permissionId] AND e.[code] = N'finance.enter'
CROSS JOIN [dbo].[Permission] t
WHERE t.[code] = N'finance.targets'
  AND NOT EXISTS (SELECT 1 FROM [dbo].[UserPermissionOverride] x WHERE x.[userId] = o.[userId] AND x.[permissionId] = t.[id]);

-- The seed hands out a code's defaults only once; record these as handled so
-- a later seed run does not re-grant one an admin has since taken away.
UPDATE [dbo].[SystemSetting]
SET [value] = CASE WHEN LTRIM(RTRIM([value])) = N'[]'
                   THEN N'["users.delete","departments.delete","companies.delete","finance.targets"]'
                   ELSE LEFT(RTRIM([value]), LEN([value]) - 1) + N',"users.delete","departments.delete","companies.delete","finance.targets"]' END,
    [updatedAt] = SYSUTCDATETIME()
WHERE [key] = N'seeded_permission_codes'
  AND RTRIM([value]) LIKE N'%]'
  AND [value] NOT LIKE N'%"finance.targets"%';

COMMIT TRAN;

END TRY
BEGIN CATCH

IF @@TRANCOUNT > 0
BEGIN
    ROLLBACK TRAN;
END;
THROW

END CATCH
