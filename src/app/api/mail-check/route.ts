import { NextRequest, NextResponse } from 'next/server';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { mailDiagnostics } from '@/lib/mail';

export const dynamic = 'force-dynamic';

/**
 * Super admins only: open https://kpi.swishhh.net/api/mail-check while signed
 * in to see the mail settings the server uses (the password only by its
 * shape) and the result of a live login to the mail server.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  if (ctx.user.systemRole !== 'SUPER_ADMIN') throw new ApiError(403, 'Super admins only.');
  return NextResponse.json(await mailDiagnostics());
});
