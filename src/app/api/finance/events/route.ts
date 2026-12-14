import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { requireFinanceAccess } from '@/lib/financeAccess';

export const dynamic = 'force-dynamic';

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requireFinanceAccess(ctx);
  const id = req.nextUrl.searchParams.get('id');
  if (!id) throw new ApiError(400, 'Missing id.');
  const events = await db.companyFinanceEvent.findMany({ where: { financeId: id }, orderBy: { createdAt: 'desc' }, take: 100 });
  const users = await db.user.findMany({
    where: { id: { in: events.map((e) => e.byUserId).filter(Boolean) as string[] } },
    select: { id: true, email: true, employeeProfile: { select: { fullName: true } } },
  });
  const name = new Map(users.map((u) => [u.id, u.employeeProfile?.fullName || u.email]));
  return NextResponse.json({
    events: events.map((e) => ({
      id: e.id, action: e.action, at: e.createdAt, by: e.byUserId ? name.get(e.byUserId) ?? 'Unknown' : '—',
      note: e.note, snapshot: e.snapshot ? JSON.parse(e.snapshot) : null,
    })),
  });
});
