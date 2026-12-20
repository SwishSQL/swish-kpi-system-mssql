import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { loadTeamScope } from '@/lib/teamScope';
import { kpiExceptions } from '@/lib/kpiExceptions';

export const dynamic = 'force-dynamic';

// Same reach as GET /api/kpis: these roles (or kpi_library.manage) see the
// whole library; a department head sees only their own departments' KPIs
// plus anything they proposed themselves.
const BROAD_LIBRARY_ROLES = ['SUPER_ADMIN', 'ADMIN', 'HR_ADMIN', 'COMPLIANCE_SPECIALIST'];

/**
 * Read-only exception checks over the KPI Library for a month - see
 * src/lib/kpiExceptions.ts. Writes nothing and records nothing.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const canManage = ctx.perms.has('kpi_library.manage');
  const scope = await loadTeamScope(ctx, 'kpi_library.manage');
  const canPropose = !canManage && scope.any;
  const fullView = canManage || BROAD_LIBRARY_ROLES.includes(ctx.user.systemRole);
  if (!fullView && !canPropose) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }

  const monthParam = req.nextUrl.searchParams.get('month') || '';
  const now = new Date();
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(monthParam)
    ? monthParam
    : `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;

  const kpiWhere: Prisma.KpiWhereInput | undefined = fullView
    ? undefined
    : {
        OR: [
          { responsibleDepartmentId: { in: scope.kpiDepartmentIds } },
          { createdByUserId: ctx.user.id },
        ],
      };

  return NextResponse.json(await kpiExceptions({ month, kpiWhere }));
});
