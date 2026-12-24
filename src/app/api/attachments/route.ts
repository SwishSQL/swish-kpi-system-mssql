import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { canAccessProfile } from '@/lib/access';
import { getPeriod, periodIsEditable } from '@/lib/submissions';
import {
  validateUploadFile,
  checksumOf,
  makeStorageKey,
  putFile,
  MAX_FILES_PER_KPI,
} from '@/lib/storage';
import { logAudit } from '@/lib/audit';
import { authorityOver, getChainShape, employeeMayEdit } from '@/lib/approvals';
import { firstCycleFor, reviewActors } from '@/lib/kpiTrail';
import { isOpenKpi, mayWorkOnOpenKpi } from '@/lib/kpiWorkflow';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * A rejected KPI stays correctable - evidence included - for the employee and
 * their managers even when its month has been closed since.
 */
async function openForCorrection(
  ctx: Awaited<ReturnType<typeof getCtx>>,
  employeeProfileId: string,
  kpiAssignmentId: string,
  submissionMonth: string
): Promise<boolean> {
  const sub = await db.kpiSubmission.findUnique({
    where: { kpiAssignmentId_submissionMonth: { kpiAssignmentId, submissionMonth } },
    select: { submissionStatus: true },
  });
  if (!isOpenKpi(sub)) return false;
  const actor = (await reviewActors(ctx, [employeeProfileId])).get(employeeProfileId);
  return !!actor && mayWorkOnOpenKpi(actor.isOwner, actor.facts, actor.isAdmin);
}

/**
 * Upload one attachment for a KPI (assignment + month). Creates a DRAFT
 * submission when none exists yet, so files are uploaded exactly once
 * before the final one-button submit.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const form = await req.formData();
  const file = form.get('file');
  const kpiAssignmentId = String(form.get('kpiAssignmentId') || '');
  const month = String(form.get('month') || '');
  const kind = String(form.get('kind') || 'EVIDENCE') === 'REVIEW' ? 'REVIEW' : 'EVIDENCE';

  if (!(file instanceof File)) throw new ApiError(400, 'file is required.');
  if (!kpiAssignmentId) throw new ApiError(400, 'kpiAssignmentId is required.');
  if (!/^\d{4}-\d{2}$/.test(month)) throw new ApiError(400, 'month=YYYY-MM is required.');

  const assignment = await db.kpiAssignment.findUnique({
    where: { id: kpiAssignmentId },
    include: { kpi: true, employee: true },
  });
  if (!assignment) throw new ApiError(404, 'KPI assignment not found.');

  const canSubmit = await canAccessProfile(ctx, assignment.employeeProfileId, true);
  if (!canSubmit) throw new ApiError(403, 'You cannot upload attachments for this employee.');

  // A review attachment is a reviewer's note to the employee (or to the manager
  // below Compliance): only someone with review authority over this person may
  // add one, and it works on an already-submitted KPI and a closed month alike.
  if (kind === 'REVIEW') {
    const authority = await authorityOver(
      {
        profileId: ctx.profile?.id ?? null,
        employeeId: ctx.profile?.employeeId ?? null,
        systemRole: ctx.user.systemRole,
        perms: ctx.perms,
      },
      assignment.employeeProfileId
    );
    if (authority.levels.length === 0) {
      throw new ApiError(403, 'Only a reviewer can attach a file to a rejection.');
    }
  } else if (!(await openForCorrection(ctx, assignment.employeeProfileId, kpiAssignmentId, month))) {
    const period = await getPeriod(month);
    const editable = periodIsEditable(period);
    if (!editable.editable) throw new ApiError(409, editable.reason || 'This month is not editable.');
  }

  const err = validateUploadFile(file.name, file.type || 'application/octet-stream', file.size);
  if (err) throw new ApiError(400, err);

  const buffer = Buffer.from(await file.arrayBuffer());
  const checksum = checksumOf(buffer);
  const storageKey = makeStorageKey(file.name);

  const result = await db.$transaction(async (tx) => {
    let submission = await tx.kpiSubmission.findUnique({
      where: {
        kpiAssignmentId_submissionMonth: { kpiAssignmentId, submissionMonth: month },
      },
      include: { _count: { select: { attachments: { where: { kind } } } } },
    });
    if (kind === 'REVIEW' && !submission) {
      throw new ApiError(409, 'Nothing has been submitted for this KPI yet.');
    }
    if (kind === 'EVIDENCE' && submission?.submissionStatus === 'LOCKED') {
      throw new ApiError(409, 'This submission is locked.');
    }
    // The employee may add or replace evidence only while the KPI is still theirs
    // (before the first reviewer has signed it off, or after it was sent back).
    if (kind === 'EVIDENCE' && submission && submission.submissionStatus !== 'DRAFT') {
      const a = await authorityOver(
        {
          profileId: ctx.profile?.id ?? null,
          employeeId: ctx.profile?.employeeId ?? null,
          systemRole: ctx.user.systemRole,
          perms: ctx.perms,
        },
        assignment.employeeProfileId
      );
      if (a.levels.length === 0 && !a.isAdmin && !employeeMayEdit(submission, await getChainShape(assignment.employeeProfileId))) {
        throw new ApiError(409, 'A reviewer has already approved this KPI, so its evidence can no longer be changed.');
      }
    }
    if (!submission) {
      submission = {
        ...(await tx.kpiSubmission.create({
          data: {
            employeeProfileId: assignment.employeeProfileId,
            kpiAssignmentId,
            submissionMonth: month,
            actualResult: 0,
            normalizedActualResult: 0,
            calculatedScore: 0,
            weightedScore: 0,
            submissionStatus: 'DRAFT',
            performanceStatus: 'BELOW_THRESHOLD',
            submittedByUserId: ctx.user.id,
            cycle: await firstCycleFor(tx, kpiAssignmentId, month),
          },
        })),
        _count: { attachments: 0 },
      } as any;
    }

    if (submission!._count.attachments >= MAX_FILES_PER_KPI) {
      throw new ApiError(400, `Maximum ${MAX_FILES_PER_KPI} files per KPI.`);
    }

    const duplicate = await tx.attachment.findUnique({
      where: { submissionId_checksum: { submissionId: submission!.id, checksum } },
    });
    if (duplicate) {
      throw new ApiError(409, 'This exact file is already attached to this KPI.');
    }

    const { inlineData } = await putFile(storageKey, buffer, file.type || 'application/octet-stream');
    const attachment = await tx.attachment.create({
      data: {
        submissionId: submission!.id,
        originalFileName: file.name,
        storageKey,
        mimeType: file.type || 'application/octet-stream',
        fileSize: file.size,
        checksum,
        kind,
        data: inlineData,
        uploadedByUserId: ctx.user.id,
      },
    });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'ATTACHMENT_UPLOADED',
      entityType: 'Attachment',
      entityId: attachment.id,
      newValues: { fileName: file.name, size: file.size, kpi: assignment.kpi.kpiCode, month },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
    return attachment;
  });

  return NextResponse.json({
    ok: true,
    attachment: {
      id: result.id,
      originalFileName: result.originalFileName,
      fileSize: result.fileSize,
      uploadedAt: result.uploadedAt,
      kind: result.kind,
    },
  });
});
