/*
  Why does (or doesn't) a KPI show for one employee in one month? READ ONLY.

  Lists every assignment the employee holds in that year, with the same checks
  applicableAssignmentWhere() in src/lib/submissions.ts applies, and the
  verdict for the month. Set the two values below and run in SSMS.
*/
DECLARE @employeeId NVARCHAR(100) = N'Msh-1696';
DECLARE @month      NVARCHAR(7)   = N'2026-07';

DECLARE @start DATETIME2 = CAST(@month + '-01' AS DATETIME2);
DECLARE @end   DATETIME2 = DATEADD(SECOND, -1, DATEADD(MONTH, 1, @start));
DECLARE @year  INT = YEAR(@start);

SELECT e.employeeId, e.fullName,
       CASE WHEN EXISTS (SELECT 1 FROM dbo.SubmissionApproval sa
                         WHERE sa.employeeProfileId = e.id AND sa.submissionMonth = @month)
            THEN 'SUBMITTED' ELSE 'OPEN' END AS monthState,
       (SELECT TOP 1 v.id FROM dbo.EmployeeVacation v
         WHERE v.employeeProfileId = e.id AND v.submissionMonth = @month) AS vacationRow
FROM dbo.EmployeeProfile e WHERE e.employeeId = @employeeId;

SELECT k.kpiCode, k.kpiName, a.weight,
       a.[year], a.effectiveFrom, a.effectiveTo, a.isActive AS assignmentActive,
       k.isActive AS kpiActive, k.approvalStatus AS kpiApproval,
       a.createdAt, a.updatedAt,
       r.submissionMonth AS resultThisMonth,
       (SELECT STRING_AGG(s2.submissionMonth, ', ') FROM dbo.KpiSubmission s2 WHERE s2.kpiAssignmentId = a.id) AS allResultMonths,
       CASE
         WHEN k.approvalStatus <> 'APPROVED'                         THEN 'HIDDEN: KPI not approved (' + k.approvalStatus + ')'
         WHEN r.id IS NOT NULL                                      THEN 'SHOWN: has a result this month'
         WHEN ap.id IS NOT NULL                                     THEN 'HIDDEN: month already submitted without this KPI'
         WHEN a.[year] <> @year                                      THEN 'HIDDEN: different plan year'
         WHEN a.effectiveFrom > @end                                THEN 'HIDDEN: starts after this month'
         WHEN a.effectiveTo IS NOT NULL AND a.effectiveTo < @start  THEN 'HIDDEN: ended before this month'
         WHEN (a.isActive = 0 OR k.isActive = 0) AND a.effectiveTo IS NULL
                                                                    THEN 'HIDDEN: switched off with no end date recorded'
         ELSE 'SHOWN: assigned for this month'
       END AS verdict,
       (SELECT TOP 1 CONCAT(l.action, ' ', CONVERT(VARCHAR(16), l.createdAt, 120), ' ', LEFT(l.newValues, 200))
          FROM dbo.AuditLog l WHERE l.entityId = a.id ORDER BY l.createdAt DESC) AS lastAuditEvent
FROM dbo.EmployeeProfile e
JOIN dbo.KpiAssignment a ON a.employeeProfileId = e.id
JOIN dbo.Kpi k ON k.id = a.kpiId
LEFT JOIN dbo.KpiSubmission r ON r.kpiAssignmentId = a.id AND r.submissionMonth = @month
LEFT JOIN dbo.SubmissionApproval ap ON ap.employeeProfileId = e.id AND ap.submissionMonth = @month
WHERE e.employeeId = @employeeId AND a.[year] = @year
ORDER BY verdict, k.kpiCode;
