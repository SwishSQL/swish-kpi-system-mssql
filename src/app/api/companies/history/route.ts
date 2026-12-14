import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';

export const dynamic = 'force-dynamic';

/** Company assignment history of one employee, newest first. */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  if (!ctx.perms.has('users.view') && !ctx.perms.has('companies.view')) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }
  const employeeId = req.nextUrl.searchParams.get('employeeId')?.trim();
  if (!employeeId) throw new ApiError(400, 'employeeId is required.');
  const rows = await db.employeeCompany.findMany({
    where: { employee: { employeeId } },
    include: { company: { select: { code: true, name: true } } },
    orderBy: { effectiveQuarter: 'desc' },
  });
  const userIds = [...new Set(rows.map((r) => r.changedByUserId).filter((x): x is string => !!x))];
  const users = userIds.length ? await db.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } }) : [];
  const names = new Map(users.map((u) => [u.id, u.fullName]));
  return NextResponse.json({
    history: rows.map((r) => ({
      effectiveQuarter: r.effectiveQuarter,
      companyCode: r.company.code,
      companyName: r.company.name,
      changedBy: r.changedByUserId ? names.get(r.changedByUserId) ?? null : null,
      changedAt: r.createdAt,
      note: r.note,
    })),
  });
});
