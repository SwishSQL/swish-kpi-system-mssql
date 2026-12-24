import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { canAccessProfile } from '@/lib/access';
import { getFile, deleteFile, inlineContentType } from '@/lib/storage';
import { getPeriod, periodIsEditable } from '@/lib/submissions';
import { logAudit } from '@/lib/audit';
import { authorityOver, getChainShape, employeeMayEdit } from '@/lib/approvals';
import { reviewActors } from '@/lib/kpiTrail';
import { isOpenKpi, mayWorkOnOpenKpi } from '@/lib/kpiWorkflow';

export const dynamic = 'force-dynamic';

/**
 * Authorized download/view endpoint (no public URLs).
 * `?mode=view` renders inline (browser opens PDFs/images in-tab instead of
 * saving them) — everything else keeps the original forced-download
 * behavior so existing links/integrations don't change.
 */
export const GET = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  const attachment = await db.attachment.findUnique({
    where: { id: params.id },
    include: { submission: true },
  });
  if (!attachment) throw new ApiError(404, 'Attachment not found.');

  const canView = await canAccessProfile(ctx, attachment.submission.employeeProfileId, false);
  if (!canView) throw new ApiError(403, 'You cannot access this attachment.');

  // Only a few types are ever shown in the tab; any other file downloads, with
  // a content type we choose rather than the one the uploader claimed.
  const viewType = inlineContentType(attachment.originalFileName);
  const inline = req.nextUrl.searchParams.get('mode') === 'view' && !!viewType;
  const buffer = await getFile(attachment);
  const safeName = attachment.originalFileName.replace(/[^\w.\- ()\[\]]/g, '_');
  return new Response(new Uint8Array(buffer), {
    headers: {
      'Content-Type': inline ? viewType! : 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': `${inline ? 'inline' : 'attachment'}; filename="${safeName}"`,
      'Content-Length': String(buffer.length),
      'Cache-Control': 'private, no-store',
    },
  });
});

export const DELETE = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  const attachment = await db.attachment.findUnique({
    where: { id: params.id },
    include: { submission: true },
  });
  if (!attachment) throw new ApiError(404, 'Attachment not found.');

  const canSubmit = await canAccessProfile(ctx, attachment.submission.employeeProfileId, true);
  if (!canSubmit) throw new ApiError(403, 'You cannot modify attachments for this employee.');
  if (attachment.kind === 'REVIEW') {
    // A review file is part of the record of why something was sent back; it is
    // not the employee's evidence to replace or remove. Its own uploader (or an
    // admin) may take it back.
    const isAdmin = ctx.user.systemRole === 'SUPER_ADMIN' || ctx.user.systemRole === 'ADMIN';
    if (!isAdmin && attachment.uploadedByUserId !== ctx.user.id) {
      throw new ApiError(403, 'This file was attached by a reviewer and cannot be removed by you.');
    }
  } else if (attachment.submission.submissionStatus === 'LOCKED') {
    throw new ApiError(409, 'This submission is locked.');
  } else if (attachment.submission.submissionStatus !== 'DRAFT') {
    const a = await authorityOver(
      {
        profileId: ctx.profile?.id ?? null,
        employeeId: ctx.profile?.employeeId ?? null,
        systemRole: ctx.user.systemRole,
        perms: ctx.perms,
      },
      attachment.submission.employeeProfileId
    );
    if (
      a.levels.length === 0 &&
      !a.isAdmin &&
      !employeeMayEdit(attachment.submission, await getChainShape(attachment.submission.employeeProfileId))
    ) {
      throw new ApiError(409, 'A reviewer has already approved this KPI, so its evidence can no longer be changed.');
    }
  }
  const period = await getPeriod(attachment.submission.submissionMonth);
  const editable = periodIsEditable(period);
  // A rejected KPI is correctable whatever has become of its month.
  let open = false;
  if (attachment.kind !== 'REVIEW' && isOpenKpi(attachment.submission)) {
    const pid = attachment.submission.employeeProfileId;
    const actor = (await reviewActors(ctx, [pid])).get(pid);
    open = !!actor && mayWorkOnOpenKpi(actor.isOwner, actor.facts, actor.isAdmin);
  }
  if (!editable.editable && !open) throw new ApiError(409, editable.reason || 'This month is not editable.');

  await db.$transaction(async (tx) => {
    await tx.attachment.delete({ where: { id: attachment.id } });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'ATTACHMENT_REMOVED',
      entityType: 'Attachment',
      entityId: attachment.id,
      oldValues: { fileName: attachment.originalFileName },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });
  await deleteFile(attachment.storageKey).catch(() => {});

  return NextResponse.json({ ok: true });
});
