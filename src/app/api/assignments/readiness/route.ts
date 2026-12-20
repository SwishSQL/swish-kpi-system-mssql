import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { loadTeamScope } from '@/lib/teamScope';
import { isQuarterKey, quarterKey } from '@/lib/companies';
import { assignmentReadiness } from '@/lib/assignmentReadiness';

export const dynamic = 'force-dynamic';

/**
 * Read-only quarterly readiness of KPI assignments - see
 * src/lib/assignmentReadiness.ts. Same permission and the same team scope as
 * GET /api/assignments: whoever is not an administrator sees the departments
 * they run and the people reporting straight to them, nobody else. Writes
 * nothing and records nothing.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'kpi_assignments.view');
  const scope = await loadTeamScope(ctx, 'kpi_assignments.manage');
  if (!scope.any) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }
  const sp = req.nextUrl.searchParams;
  const quarterParam = sp.get('quarter') || '';
  const quarter = isQuarterKey(quarterParam) ? quarterParam : quarterKey(new Date());
  const departmentId = sp.get('departmentId') || undefined;

  let employeeProfileIds: string[] | undefined;
  if (!scope.all || departmentId) {
    const scopeCond: Prisma.EmployeeProfileWhereInput = scope.all
      ? {}
      : {
          OR: [
            ...(scope.managedDepartmentIds.length > 0 ? [{ departmentId: { in: scope.managedDepartmentIds } }] : []),
            ...(scope.reportEmployeeIds.size > 0 ? [{ employeeId: { in: [...scope.reportEmployeeIds] } }] : []),
          ],
        };
    const people = await db.employeeProfile.findMany({
      where: { isActive: true, AND: [scopeCond, ...(departmentId ? [{ departmentId }] : [])] },
      select: { id: true },
    });
    employeeProfileIds = people.map((p) => p.id);
  }

  return NextResponse.json(await assignmentReadiness({ quarter, employeeProfileIds }));
});
