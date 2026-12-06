/*
  Assignment history review - READ ONLY. Changes nothing.

  Run against the KPI database (SSMS / sqlcmd) to list assignment records
  whose monthly applicability cannot be determined, or looks wrong, so they
  can be corrected by hand (Admin > Assignments, or a reviewed UPDATE).
  No dates are inferred or written here - the evidence columns (createdAt,
  first/last month with a result) are for a person to decide from.

  Set @year to the plan year to review.
*/
DECLARE @year INT = 2026;

/* 1. Employees whose live, open-ended assignments for the year add up to more
      than 100% - the "two KPI sets at once" pattern. Each set needs an end
      date on the old records (effectiveTo) and a real start on the new ones
      (effectiveFrom). */
WITH live AS (
  SELECT a.employeeProfileId, SUM(a.weight) AS liveWeight, COUNT(*) AS liveKpis
  FROM dbo.KpiAssignment a
  JOIN dbo.Kpi k ON k.id = a.kpiId
  WHERE a.[year] = @year AND a.isActive = 1 AND k.isActive = 1 AND a.effectiveTo IS NULL
  GROUP BY a.employeeProfileId
)
SELECT e.employeeId, e.fullName, l.liveKpis, l.liveWeight,
       k.kpiCode, a.weight, a.effectiveFrom, a.effectiveTo, a.isActive, a.createdAt,
       (SELECT MIN(s.submissionMonth) FROM dbo.KpiSubmission s WHERE s.kpiAssignmentId = a.id) AS firstResultMonth,
       (SELECT MAX(s.submissionMonth) FROM dbo.KpiSubmission s WHERE s.kpiAssignmentId = a.id) AS lastResultMonth,
       (SELECT COUNT(*) FROM dbo.KpiSubmission s WHERE s.kpiAssignmentId = a.id) AS results
FROM live l
JOIN dbo.EmployeeProfile e ON e.id = l.employeeProfileId
JOIN dbo.KpiAssignment a ON a.employeeProfileId = l.employeeProfileId AND a.[year] = @year
JOIN dbo.Kpi k ON k.id = a.kpiId
WHERE l.liveWeight > 100.001
ORDER BY e.fullName, a.createdAt, k.kpiCode;

/* 2. Deactivated assignments (or assignments of a deactivated KPI) with no end
      date. Their window is unknown, so they now appear only in months that
      hold a result for them. Set effectiveTo if they applied to other months. */
SELECT e.employeeId, e.fullName, k.kpiCode, a.isActive AS assignmentActive, k.isActive AS kpiActive,
       a.effectiveFrom, a.updatedAt AS lastChanged,
       (SELECT STRING_AGG(s.submissionMonth, ', ') FROM dbo.KpiSubmission s WHERE s.kpiAssignmentId = a.id) AS resultMonths
FROM dbo.KpiAssignment a
JOIN dbo.Kpi k ON k.id = a.kpiId
JOIN dbo.EmployeeProfile e ON e.id = a.employeeProfileId
WHERE a.[year] = @year AND a.effectiveTo IS NULL AND (a.isActive = 0 OR k.isActive = 0)
ORDER BY e.fullName, k.kpiCode;

/* 3. Likely back-dated starts: effectiveFrom is 1 January but the record was
      created later in the year (the old default). Compare with the first
      month that holds a result before changing effectiveFrom. */
SELECT e.employeeId, e.fullName, k.kpiCode, a.effectiveFrom, a.createdAt,
       (SELECT MIN(s.submissionMonth) FROM dbo.KpiSubmission s WHERE s.kpiAssignmentId = a.id) AS firstResultMonth
FROM dbo.KpiAssignment a
JOIN dbo.Kpi k ON k.id = a.kpiId
JOIN dbo.EmployeeProfile e ON e.id = a.employeeProfileId
WHERE a.[year] = @year
  AND MONTH(a.effectiveFrom) = 1 AND DAY(a.effectiveFrom) = 1
  AND a.createdAt >= DATEFROMPARTS(@year, 2, 1)
ORDER BY e.fullName, a.createdAt;

/* 4. The same KPI assigned twice to one employee with overlapping windows.
      The app shows one row per month (the one holding that month's result),
      but the overlap should be closed. */
SELECT e.employeeId, e.fullName, k.kpiCode,
       a1.id AS assignmentA, a1.effectiveFrom AS fromA, a1.effectiveTo AS toA, a1.isActive AS activeA,
       a2.id AS assignmentB, a2.effectiveFrom AS fromB, a2.effectiveTo AS toB, a2.isActive AS activeB
FROM dbo.KpiAssignment a1
JOIN dbo.KpiAssignment a2
  ON a2.employeeProfileId = a1.employeeProfileId AND a2.kpiId = a1.kpiId
 AND a2.[year] = a1.[year] AND a2.id > a1.id
 AND a1.effectiveFrom <= ISNULL(a2.effectiveTo, '9999-12-31')
 AND a2.effectiveFrom <= ISNULL(a1.effectiveTo, '9999-12-31')
JOIN dbo.Kpi k ON k.id = a1.kpiId
JOIN dbo.EmployeeProfile e ON e.id = a1.employeeProfileId
WHERE a1.[year] = @year
ORDER BY e.fullName, k.kpiCode;

/* 5. Recorded months whose results do not carry weights totalling 100%.
      These are genuine historical inconsistencies - flagged, not corrected. */
SELECT e.employeeId, e.fullName, s.submissionMonth,
       COUNT(*) AS results,
       SUM(COALESCE(s.weightAtSubmission, a.weight)) AS totalWeight
FROM dbo.KpiSubmission s
JOIN dbo.KpiAssignment a ON a.id = s.kpiAssignmentId
JOIN dbo.EmployeeProfile e ON e.id = s.employeeProfileId
WHERE s.submissionMonth LIKE CONCAT(@year, '-%')
GROUP BY e.employeeId, e.fullName, s.submissionMonth
HAVING ABS(SUM(COALESCE(s.weightAtSubmission, a.weight)) - 100) > 0.001
ORDER BY e.fullName, s.submissionMonth;
