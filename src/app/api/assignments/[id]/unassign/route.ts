import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { loadTeamScope, mayManageEmployee } from '@/lib/teamScope';
import { logAudit } from '@/lib/audit';
import { monthBounds } from '@/lib/submissions';
import { shiftMonth, STAGE_LABEL, Stage } from '@/lib/approvals';
import { refreshMonthStage } from '@/lib/kpiApproval';
import { recordCleared, trailKpi } from '@/lib/kpiTrail';

export const dynamic = 'force-dynamic';

const bodySchema = z.object({
  /** First month the KPI is NO LONGER this person's, "YYYY-MM". */
  effectiveMonth: z.string().regex(/^\d{4}-\d{2}$/),
  /**
   * Confirms taking out results already recorded in or after effectiveMonth.
   * Without it such results are listed back (409 HAS_LATER_RESULTS) and
   * nothing changes, so the screen can show exactly what would go first.
   */
  withdrawResults: z.boolean().optional(),
});

const fmtNum = (n: number) => String(Math.round(n * 100) / 100);

/**
 * Takes a KPI off one employee from a chosen month onwards, keeping everything
 * before it.
 *
 * This is deliberately not "deactivate": the assignment stays active and keeps
 * its history; it simply ends the month before `effectiveMonth`, so earlier
 * months still show it, still score it, and still count it in that person's
 * scorecard, while the KPI is free to be assigned to someone else from that
 * month.
 *
 * A result already recorded in or after the chosen month would keep the KPI
 * in that month (recorded results are never hidden), so the unassign could
 * not take effect there. Those results are withdrawn instead - only once the
 * caller confirms it, having been shown them - the same way clearing a month
 * removes results: each one is written to the Audit Log in full (value,
 * score, weight, stage, comment, attachment names) and removed from its
 * month. A month left with no results is reopened (its approval record goes)
 * so the KPIs that do apply there can be entered; one that still holds others
 * has its stage worked out again from what remains. Every month before the
 * chosen one is untouched.
 */
export const POST = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  const scope = await loadTeamScope(ctx, 'kpi_assignments.manage');
  const canManageOwnDept = !scope.all;
  if (!scope.any) {
    throw new ApiError(403, 'You do not have permission to perform this action.');
  }
  const body = bodySchema.parse(await req.json());

  const assignment = await db.kpiAssignment.findUnique({
    where: { id: params.id },
    include: {
      employee: true,
      kpi: true,
      submissions: {
        include: { attachments: { select: { originalFileName: true, fileSize: true, kind: true } } },
      },
    },
  });
  if (!assignment) throw new ApiError(404, 'Assignment not found.');

  if (canManageOwnDept && !mayManageEmployee(scope, assignment.employee)) {
    throw new ApiError(403, 'You can only unassign KPIs for your own team.');
  }

  const label = `${assignment.kpi.kpiCode} from ${assignment.employee.fullName}`;
  const fromKey = `${assignment.effectiveFrom.getUTCFullYear()}-${String(assignment.effectiveFrom.getUTCMonth() + 1).padStart(2, '0')}`;

  const recorded = assignment.submissions
    .filter((s) => s.submissionMonth >= body.effectiveMonth && s.submissionStatus !== 'DRAFT')
    .sort((a, b) => a.submissionMonth.localeCompare(b.submissionMonth));

  // From its very first month there is nothing earlier to keep. Without any
  // results that is simply a delete; with results it is a full withdrawal.
  const fromStart = body.effectiveMonth <= fromKey;
  if (fromStart && assignment.submissions.every((s) => s.submissionStatus === 'DRAFT')) {
    throw new ApiError(
      400,
      `${label} only starts in ${fromKey}, so there is no earlier period to keep. Delete the assignment instead - it has no results.`
    );
  }

  const cut = fromStart
    ? new Date(assignment.effectiveFrom.getTime() - 1000)
    : monthBounds(shiftMonth(body.effectiveMonth, -1)).end;
  // Never later than the end it already has: an unassign only ever shortens.
  const newEnd = assignment.effectiveTo && assignment.effectiveTo < cut ? assignment.effectiveTo : cut;
  if (assignment.effectiveTo && assignment.effectiveTo <= cut && recorded.length === 0) {
    throw new ApiError(409, `${label} already ends before ${body.effectiveMonth}.`);
  }

  if (recorded.length > 0) {
    // Taking out a recorded (possibly approved) result is not a department
    // head's call.
    if (canManageOwnDept) {
      throw new ApiError(
        403,
        `${label} already has a recorded result for ${recorded.map((s) => s.submissionMonth).join(', ')}. Only someone with full assignment rights can unassign it from ${body.effectiveMonth} and withdraw those results - pick a month after ${recorded[recorded.length - 1].submissionMonth}, or ask an Admin.`
      );
    }
    const locked = recorded.filter((s) => s.submissionStatus === 'LOCKED');
    if (locked.length > 0) {
      throw new ApiError(
        409,
        `${label} has a locked result for ${locked.map((s) => s.submissionMonth).join(', ')} - a locked month cannot be changed. Pick a month after ${locked[locked.length - 1].submissionMonth}.`
      );
    }
    if (!body.withdrawResults) {
      const lines = recorded.map(
        (s) =>
          `${s.submissionMonth}: actual ${fmtNum(s.actualResult)}, score ${fmtNum(s.calculatedScore)}% (${STAGE_LABEL[s.stage as Stage] ?? s.stage})`
      );
      throw new ApiError(
        409,
        `${label} already has ${recorded.length === 1 ? 'a recorded result' : `${recorded.length} recorded results`} from ${body.effectiveMonth} on - ${lines.join('; ')}.`,
        'HAS_LATER_RESULTS'
      );
    }
  }

  const affectedMonths = [...new Set(recorded.map((s) => s.submissionMonth))];
  const snapshot = recorded.map((s) => ({
    submissionId: s.id,
    month: s.submissionMonth,
    actualResult: s.actualResult,
    rawSourceValue: s.rawSourceValue,
    calculatedScore: s.calculatedScore,
    weightedScore: s.weightedScore,
    performanceStatus: s.performanceStatus,
    submissionStatus: s.submissionStatus,
    stage: s.stage,
    target: s.targetAtSubmission ?? assignment.target,
    threshold: s.thresholdAtSubmission ?? assignment.threshold,
    weight: s.weightAtSubmission ?? assignment.weight,
    comment: s.comment,
    submittedAt: s.submittedAt,
    attachments: s.attachments.map((a) => ({ fileName: a.originalFileName, size: a.fileSize, kind: a.kind })),
  }));

  const reopened: string[] = [];
  await db.$transaction(
    async (tx) => {
      await tx.kpiAssignment.update({ where: { id: assignment.id }, data: { effectiveTo: newEnd } });
      // Drafts in months the KPI no longer applies to are leftover upload
      // state; recorded results reach here only once the caller confirmed
      // withdrawing them, and are snapshotted in the audit entry below.
      for (const r of recorded) {
        await recordCleared(tx, trailKpi(r, assignment.kpi.kpiCode), { userId: ctx.user.id, name: ctx.user.fullName }, r.actualResult);
      }
      await tx.kpiSubmission.deleteMany({
        where: { kpiAssignmentId: assignment.id, submissionMonth: { gte: body.effectiveMonth } },
      });
      for (const m of affectedMonths) {
        const left = await tx.kpiSubmission.count({
          where: { employeeProfileId: assignment.employeeProfileId, submissionMonth: m, submissionStatus: { not: 'DRAFT' } },
        });
        if (left === 0) {
          // Nothing recorded is left: the month goes back to Not started so the
          // KPIs that do apply to it can be entered.
          const removed = await tx.submissionApproval.deleteMany({
            where: { employeeProfileId: assignment.employeeProfileId, submissionMonth: m },
          });
          if (removed.count > 0) reopened.push(m);
        } else {
          await refreshMonthStage(tx, assignment.employeeProfileId, m);
        }
      }
      await logAudit(tx, {
        userId: ctx.user.id,
        action: 'ASSIGNMENT_UNASSIGNED',
        entityType: 'KpiAssignment',
        entityId: assignment.id,
        oldValues: {
          effectiveTo: assignment.effectiveTo,
          ...(snapshot.length ? { withdrawnResults: snapshot } : {}),
        },
        newValues: {
          effectiveTo: newEnd,
          effectiveMonth: body.effectiveMonth,
          kpiCode: assignment.kpi.kpiCode,
          kpiName: assignment.kpi.kpiName,
          employeeId: assignment.employee.employeeId,
          employeeName: assignment.employee.fullName,
          ...(affectedMonths.length ? { withdrawnMonths: affectedMonths, reopenedMonths: reopened } : {}),
        },
        ipAddress: ctx.ip,
        userAgent: ctx.ua,
      });
    },
    { timeout: 30000 }
  );

  const withdrawnNote = affectedMonths.length
    ? ` Results withdrawn from ${affectedMonths.join(', ')} (kept in the Audit Log)${reopened.length ? `; ${reopened.join(', ')} reopened for entry` : ''}.`
    : '';
  return NextResponse.json({
    ok: true,
    message: `${label} from ${body.effectiveMonth}. Earlier months keep it with its scores.${withdrawnNote}`,
    effectiveTo: newEnd,
    withdrawnMonths: affectedMonths,
    reopenedMonths: reopened,
  });
});
