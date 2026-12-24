import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { reviewActors } from '@/lib/kpiTrail';
import { deliverNotice, noticeSentence } from '@/lib/rejectionNotice';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Sends a rejection email that did not go out (mail server down, or an address
 * that has been corrected since). One that was sent, or is being sent, is never
 * sent again.
 */
export const POST = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  const notice = await db.rejectionNotice.findUnique({ where: { id: params.id } });
  if (!notice) throw new ApiError(404, 'Notification not found.');
  const reviewer = (await reviewActors(ctx, [notice.employeeProfileId])).get(notice.employeeProfileId);
  if (notice.rejectedByUserId !== ctx.user.id && !reviewer?.authority.levels.length) {
    throw new ApiError(403, 'Only a reviewer of this employee can send this email.');
  }
  if (notice.status === 'SENT' || notice.status === 'SENDING') {
    throw new ApiError(409, 'This email has already been sent.');
  }
  const result = await deliverNotice(notice.id);
  await logAudit(db, {
    userId: ctx.user.id,
    action: 'REJECTION_EMAIL_RETRIED',
    entityType: 'RejectionNotice',
    entityId: notice.id,
    newValues: { status: result.status, month: notice.submissionMonth },
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });
  return NextResponse.json({ ok: result.status === 'SENT', notice: result, message: noticeSentence(result) });
});
