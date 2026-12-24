import { db } from './db';
import { ApiError, Ctx } from './api';
import { logAudit } from './audit';
import { dayAsDate, kuwaitDay } from './dates';
import { notifyUsers, managerUserIdsFor, complianceUserIds, submissionLink } from './notify';
import { refreshMonthStage, refreshMonthStamps, submissionWithContext } from './kpiApproval';
import { actionableLevel, nextStageFor, employeeEntryStage, STAGE_LABEL, Level, Stage } from './approvals';
import { recordPassedStages, recordRejection, reviewActors, trailKpi } from './kpiTrail';
import { reviewerRole } from './kpiWorkflow';
import { deliverNotice, noticeResult, noticeSentence, type NoticeKpi, type NoticeResult } from './rejectionNotice';
import type { Audience } from './rejectionMail';

/** An open KPI (rejected) or a draft is nobody's to approve until it is submitted. */
export const NOT_REVIEWABLE = ['DRAFT', 'REJECTED'];

const changedMeanwhile = (kpiCode: string) =>
  new ApiError(409, `${kpiCode} was changed by someone else in the meantime. Refresh and try again.`);

/**
 * Signs off ONE KPI at the level the actor holds for its current stage.
 *
 * Stages that do not apply to this employee (a department manager approving
 * their own department's results has no department stage above them, and a
 * department with no manager has none at all) are skipped, so a KPI never
 * lands on a stage nobody is allowed to act on. Who approved and on which day
 * is written to the KPI's record, where later steps cannot touch it.
 */
export async function approveOne(ctx: Ctx, submissionId: string, comment = '') {
  const submission = await submissionWithContext(submissionId);
  if (!submission) throw new ApiError(404, 'Result not found.');
  const kpiCode = submission.kpiAssignment.kpi.kpiCode;
  if (submission.submissionStatus === 'DRAFT') {
    throw new ApiError(409, `${kpiCode} has not been submitted yet, so there is nothing to approve.`);
  }
  if (submission.submissionStatus === 'REJECTED') {
    throw new ApiError(409, `${kpiCode} was rejected and is open for correction. It can be approved once it is resubmitted.`);
  }

  const currentStage = submission.stage as Stage;
  if (currentStage === 'APPROVED') throw new ApiError(409, `${kpiCode} is already fully approved.`);

  const reviewer = (await reviewActors(ctx, [submission.employeeProfileId])).get(submission.employeeProfileId);
  const level = reviewer ? actionableLevel(reviewer.authority.levels, currentStage) : null;
  if (!reviewer || !level) {
    throw new ApiError(403, `You cannot approve ${kpiCode} at its current stage (${STAGE_LABEL[currentStage]}).`);
  }

  const nextStage = nextStageFor(level, reviewer.shape);
  const approval = await db.submissionApproval.findUnique({
    where: {
      employeeProfileId_submissionMonth: {
        employeeProfileId: submission.employeeProfileId,
        submissionMonth: submission.submissionMonth,
      },
    },
  });

  let monthStage: Stage | null = null;
  await db.$transaction(async (tx) => {
    const moved = await tx.kpiSubmission.updateMany({
      where: { id: submission.id, stage: currentStage, submissionStatus: submission.submissionStatus, cycle: submission.cycle },
      data: {
        stage: nextStage,
        // A KPI that has cleared the last gate is finished; locking it is what
        // stops it being edited by anyone but an administrator. A KPI that came
        // back from Compliance (REOPENED) is a normal one again once approved.
        ...(nextStage === 'APPROVED'
          ? { submissionStatus: 'LOCKED', lockedAt: new Date() }
          : submission.submissionStatus === 'REOPENED'
            ? { submissionStatus: 'UPDATED' }
            : {}),
      },
    });
    if (moved.count === 0) throw changedMeanwhile(kpiCode);
    await recordPassedStages(tx, trailKpi(submission, kpiCode), reviewer, currentStage, nextStage, level);

    if (approval) {
      await tx.approvalEvent.create({
        data: {
          approvalId: approval.id,
          action: 'APPROVED',
          stage: nextStage,
          kpiSubmissionId: submission.id,
          kpiCode,
          userId: ctx.user.id,
          comment,
        },
      });
      await refreshMonthStamps(tx, submission.employeeProfileId, submission.submissionMonth, ctx.user.id, level);
      monthStage = await refreshMonthStage(tx, submission.employeeProfileId, submission.submissionMonth);
    }

    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'KPI_APPROVED',
      entityType: 'KpiSubmission',
      entityId: submission.id,
      oldValues: { stage: currentStage },
      newValues: {
        stage: nextStage,
        level,
        kpiCode,
        employeeId: submission.employee.employeeId,
        month: submission.submissionMonth,
      },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });

  // Only tell people when the whole month moves; a per-KPI step would be noise
  // on a month with a dozen of them.
  if (monthStage && monthStage !== approval?.stage) {
    const link = submissionLink(submission.submissionMonth, submission.employeeProfileId);
    if (monthStage === 'APPROVED' && submission.employee.userId) {
      await notifyUsers(db, [submission.employee.userId], {
        type: 'SUBMISSION_APPROVED',
        title: 'Your KPI results are approved',
        message: `Compliance approved your results for ${submission.submissionMonth}. Your scores are now visible.`,
        entityType: 'EmployeeProfile',
        entityId: submission.employeeProfileId,
        link,
      });
    } else if (monthStage !== 'APPROVED') {
      const recipients =
        monthStage === 'PENDING_COMPLIANCE'
          ? await complianceUserIds()
          : await managerUserIdsFor(submission.employeeProfileId);
      await notifyUsers(db, recipients, {
        type: 'APPROVAL_PENDING',
        title: 'Submission awaiting your approval',
        message: `${submission.employee.fullName} (${submission.employee.employeeId}) - ${submission.submissionMonth}. Stage: ${STAGE_LABEL[monthStage]}.`,
        entityType: 'EmployeeProfile',
        entityId: submission.employeeProfileId,
        link,
      });
    }
  }

  return {
    ok: true as const,
    kpiCode,
    stage: nextStage,
    stageLabel: STAGE_LABEL[nextStage],
    monthStage,
    monthStageLabel: monthStage ? STAGE_LABEL[monthStage] : null,
  };
}

export interface RejectionOutcome {
  ok: true;
  /** True when this exact action had already gone through: nothing was done again. */
  repeated: boolean;
  rejected: { id: string; kpiCode: string }[];
  notices: NoticeResult[];
  message: string;
}

const MIN_COMMENT = 3;

function outcome(rejected: { id: string; kpiCode: string }[], notices: NoticeResult[], repeated: boolean): RejectionOutcome {
  const n = rejected.length;
  return {
    ok: true,
    repeated,
    rejected,
    notices,
    message: `${rejected.map((r) => r.kpiCode).join(', ')} rejected and reopened for correction. ${notices.map(noticeSentence).join(' ')}`.trim() || `${n} rejected.`,
  };
}

/** What an already completed rejection with this id did, if there was one. */
async function earlierOutcome(ctx: Ctx, requestId: string): Promise<RejectionOutcome | null> {
  const rows = await db.rejectionNotice.findMany({ where: { requestId, rejectedByUserId: ctx.user.id }, orderBy: { createdAt: 'asc' } });
  if (rows.length === 0) return null;
  const kpis = rows.flatMap((r) => JSON.parse(r.kpis) as NoticeKpi[]);
  return outcome(kpis.map((k) => ({ id: k.submissionId, kpiCode: k.kpiCode })), rows.map(noticeResult), true);
}

/**
 * Rejects the selected KPIs in ONE action, each with its own comment.
 *
 * All or nothing: if any of them cannot be rejected, none is. Each KPI goes
 * back to Open - unlocked, correctable by the employee, the line manager or the
 * department manager - and its approval cycle ends there: the dates recorded so
 * far stay in its history and the next submission starts a fresh cycle. No
 * other KPI is touched.
 *
 * `requestId` names the action. Sending the same one again (a second click, a
 * refresh, a retry after a lost connection) returns the first result without
 * rejecting or emailing anything a second time.
 */
export async function rejectKpis(
  ctx: Ctx,
  requestId: string,
  items: { id: string; comment: string }[]
): Promise<RejectionOutcome> {
  const earlier = await earlierOutcome(ctx, requestId);
  if (earlier) return earlier;

  const comments = new Map(items.map((i) => [i.id, i.comment.trim()]));
  if (comments.size === 0) throw new ApiError(400, 'Select at least one KPI to reject.');
  if (comments.size !== items.length) throw new ApiError(400, 'The same KPI was sent twice.');

  const loaded = await Promise.all([...comments.keys()].map((id) => submissionWithContext(id)));
  if (loaded.some((s) => !s)) throw new ApiError(404, 'One of the selected results no longer exists. Refresh and try again.');
  const subs = loaded.map((s) => s!);

  const uncommented = subs.filter((s) => comments.get(s.id)!.length < MIN_COMMENT).map((s) => s.kpiAssignment.kpi.kpiCode);
  if (uncommented.length > 0) {
    throw new ApiError(400, `Every rejected KPI needs its own comment. Missing for: ${uncommented.join(', ')}.`, 'COMMENT_REQUIRED');
  }

  const reviewers = await reviewActors(ctx, subs.map((s) => s.employeeProfileId));
  const plan = subs.map((s) => {
    const kpiCode = s.kpiAssignment.kpi.kpiCode;
    const stage = s.stage as Stage;
    if (s.submissionStatus === 'DRAFT') throw new ApiError(409, `${kpiCode} has not been submitted yet, so there is nothing to reject.`);
    if (s.submissionStatus === 'REJECTED') throw new ApiError(409, `${kpiCode} is already open for correction.`);
    if (stage === 'APPROVED') {
      throw new ApiError(409, `${kpiCode} is already approved. An administrator can send it back a stage first.`);
    }
    const reviewer = reviewers.get(s.employeeProfileId)!;
    const level = actionableLevel(reviewer.authority.levels, stage);
    if (!level) throw new ApiError(403, `You cannot reject ${kpiCode} at its current stage (${STAGE_LABEL[stage]}).`);
    const audience: Audience = level === 'COMPLIANCE' ? 'MANAGERS' : 'EMPLOYEE';
    return {
      sub: s,
      kpiCode,
      stage,
      level: level as Level,
      reviewer,
      role: reviewerRole(level, reviewer.facts),
      comment: comments.get(s.id)!,
      audience,
    };
  });

  // One email per employee, month and audience, whatever the number of KPIs.
  const groups = new Map<string, typeof plan>();
  for (const p of plan) {
    const key = `${p.sub.employeeProfileId}:${p.sub.submissionMonth}:${p.audience}`;
    groups.set(key, [...(groups.get(key) ?? []), p]);
  }
  const managerIds = new Map<string, string[]>();
  for (const id of new Set(plan.map((p) => p.sub.employeeProfileId))) managerIds.set(id, await managerUserIdsFor(id));

  const noticeIds: string[] = [];
  try {
    await db.$transaction(
      async (tx) => {
        for (const p of plan) {
          const { sub, kpiCode, stage } = p;
          const newStage = employeeEntryStage(p.reviewer.shape);
          const moved = await tx.kpiSubmission.updateMany({
            where: { id: sub.id, stage, submissionStatus: sub.submissionStatus, cycle: sub.cycle },
            data: { stage: newStage, submissionStatus: 'REJECTED', lockedAt: null, cycle: { increment: 1 }, version: { increment: 1 } },
          });
          if (moved.count === 0) throw changedMeanwhile(kpiCode);
          await recordRejection(tx, trailKpi(sub, kpiCode), p.reviewer, stage, p.role, p.comment);

          const approval = await tx.submissionApproval.findUnique({
            where: { employeeProfileId_submissionMonth: { employeeProfileId: sub.employeeProfileId, submissionMonth: sub.submissionMonth } },
            select: { id: true },
          });
          if (approval) {
            await tx.approvalEvent.create({
              data: {
                approvalId: approval.id,
                action: 'REJECTED',
                stage: newStage,
                kpiSubmissionId: sub.id,
                kpiCode,
                userId: ctx.user.id,
                comment: p.comment,
              },
            });
          }
          await logAudit(tx, {
            userId: ctx.user.id,
            action: 'KPI_REJECTED_BY_REVIEWER',
            entityType: 'KpiSubmission',
            entityId: sub.id,
            oldValues: { stage, submissionStatus: sub.submissionStatus, cycle: sub.cycle },
            newValues: {
              stage: newStage,
              submissionStatus: 'REJECTED',
              cycle: sub.cycle + 1,
              level: p.level,
              kpiCode,
              employeeId: sub.employee.employeeId,
              month: sub.submissionMonth,
              reason: p.comment,
              requestId,
            },
            ipAddress: ctx.ip,
            userAgent: ctx.ua,
          });
        }

        const months = new Map(plan.map((p) => [`${p.sub.employeeProfileId}:${p.sub.submissionMonth}`, p.sub]));
        for (const s of months.values()) await refreshMonthStage(tx, s.employeeProfileId, s.submissionMonth);

        for (const [key, group] of groups) {
          const { sub, audience } = group[0];
          const kpis: NoticeKpi[] = group.map((p) => ({
            submissionId: p.sub.id,
            kpiCode: p.kpiCode,
            kpiName: p.sub.kpiAssignment.kpi.kpiName,
            comment: p.comment,
          }));
          const notice = await tx.rejectionNotice.create({
            data: {
              dedupeKey: `${ctx.user.id}:${requestId}:${key}`,
              requestId,
              employeeProfileId: sub.employeeProfileId,
              submissionMonth: sub.submissionMonth,
              audience,
              rejectedByUserId: ctx.user.id,
              rejectedByName: ctx.user.fullName,
              rejectedByRole: group[0].role,
              rejectionDate: dayAsDate(kuwaitDay()),
              kpis: JSON.stringify(kpis),
              recipients: '[]',
            },
          });
          noticeIds.push(notice.id);

          // In the app as well: one notification each, not one per KPI.
          const people = new Set<string>(audience === 'MANAGERS' ? managerIds.get(sub.employeeProfileId) : []);
          if (sub.employee.userId) people.add(sub.employee.userId);
          people.delete(ctx.user.id);
          await notifyUsers(tx, [...people], {
            type: 'SUBMISSION_REJECTED',
            title: `${kpis.length === 1 ? 'A KPI was' : `${kpis.length} KPIs were`} rejected and reopened`,
            message: `${sub.employee.fullName} (${sub.submissionMonth}), rejected by ${ctx.user.fullName} (${group[0].role}). ${kpis
              .map((k) => `${k.kpiCode}: ${k.comment}`)
              .join(' | ')}`,
            entityType: 'EmployeeProfile',
            entityId: sub.employeeProfileId,
            link: submissionLink(sub.submissionMonth, sub.employeeProfileId),
          });
        }
      },
      { timeout: 30000 }
    );
  } catch (e: any) {
    // The same action arriving twice at the same moment: one of the two wins,
    // the other reports what the winner did.
    const twin = await earlierOutcome(ctx, requestId);
    if (twin) return twin;
    if (e?.code === 'P2002' || e?.code === 'P2034') throw new ApiError(409, 'These KPIs were just changed by someone else. Refresh and try again.');
    throw e;
  }

  // Only now, with every rejection saved, is anybody emailed.
  const notices: NoticeResult[] = [];
  for (const id of noticeIds) notices.push(await deliverNotice(id));
  return outcome(plan.map((p) => ({ id: p.sub.id, kpiCode: p.kpiCode })), notices, false);
}
