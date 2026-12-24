import { NextRequest, NextResponse } from 'next/server';
import { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { getVisibleScope } from '@/lib/access';
import {
  getDueAssignments,
  getVacationingEmployeeIds,
  getPeriod,
  periodIsEditable,
  applicableAssignmentWhere,
  configForMonth,
} from '@/lib/submissions';
import { employeeFinalScore } from '@/lib/scoring';
import { buildSubmissionLifecycle } from '@/lib/submissionLifecycle';
import { kuwaitDay, toDay } from '@/lib/dates';
import { factsFor, reviewActors } from '@/lib/kpiTrail';
import { joinRecord, replayOldEvents, type OldEvent } from '@/lib/kpiTrailReplay';
import { buildKpiHistory, buildKpiStages, editRefusal, isOpenKpi, mayWorkOnOpenKpi } from '@/lib/kpiWorkflow';
import { noticeResult, RESENDABLE } from '@/lib/rejectionNotice';
import {
  authorityIn,
  loadAuthorityContext,
  actionableLevel,
  monthKey,
  monthWithinWindow,
  STAGE_LABEL,
  Stage,
} from '@/lib/approvals';

export const dynamic = 'force-dynamic';

/**
 * Submission screen data: employee cards with compact KPI rows for the
 * selected month, restricted to the actor's visible scope.
 */
const currentMonthKey = monthKey;

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const sp = req.nextUrl.searchParams;
  const monthKey = sp.get('month');
  if (!monthKey) throw new ApiError(400, 'month=YYYY-MM is required.');
  const q = sp.get('q')?.trim().toLowerCase() || '';
  const departmentId = sp.get('departmentId') || '';
  const managerEmployeeId = sp.get('managerEmployeeId') || '';
  const submissionStatus = sp.get('submissionStatus') || '';
  const performanceStatus = sp.get('performanceStatus') || '';
  const kpiFilter = sp.get('kpiId') || '';
  const page = Math.max(1, Number(sp.get('page')) || 1);
  const pageSize = Math.min(100, Math.max(5, Number(sp.get('pageSize')) || 20));

  const [viewScope, submitScope, period] = await Promise.all([
    getVisibleScope(ctx, false),
    getVisibleScope(ctx, true),
    getPeriod(monthKey),
  ]);
  const isReviewer =
    ctx.hasReports ||
    ctx.managedDepartmentIds.length > 0 ||
    ctx.perms.has('approvals.approve_compliance') ||
    ctx.user.systemRole === 'ADMIN' ||
    ctx.user.systemRole === 'SUPER_ADMIN';
  const withinBacklog = monthWithinWindow(monthKey, currentMonthKey(new Date()), isReviewer);
  const editable = periodIsEditable(period, withinBacklog);

  // Narrow to the people who belong on this page before touching their KPI
  // rows: sending all 300-odd employees with every row was three quarters of a
  // megabyte, and most of it was never scrolled to.
  // Who appears is decided by the same month rule as which KPI rows appear -
  // see applicableAssignmentWhere() - so nobody is listed for a month that
  // holds none of their KPIs, and nobody with history in it is left out.
  const inMonth = applicableAssignmentWhere(monthKey);
  // Everything except the department itself, so the department tabs can be
  // counted against the same search and status filters the list is using.
  const employeeWhereNoDepartment: Prisma.EmployeeProfileWhereInput = {
    isActive: true,
    // Someone marked on vacation for the month stays listed (showing "On
    // vacation") even when none of their KPIs runs that month - e.g. old KPIs
    // ending in September and the new quarter's starting in November.
    AND: [
      {
        OR: [
          { assignments: { some: inMonth } },
          { vacations: { some: { submissionMonth: monthKey } } },
        ],
      },
    ],
    ...(viewScope.employeeProfileIds ? { id: { in: viewScope.employeeProfileIds } } : {}),
    ...(managerEmployeeId ? { directManagerEmployeeId: managerEmployeeId } : {}),
    ...(q
      ? {
          OR: [
            { fullName: { contains: q } },
            { employeeId: { contains: q } },
            {
              assignments: {
                some: {
                  AND: [
                    inMonth,
                    {
                      kpi: {
                        OR: [
                          { kpiCode: { contains: q } },
                          { kpiName: { contains: q } },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          ],
        }
      : {}),
    ...(kpiFilter
      ? { assignments: { some: { AND: [inMonth, { kpiId: kpiFilter }] } } }
      : {}),
    // Status filters look at this month's results, so they narrow the people
    // listed rather than blanking rows inside a page.
    ...(submissionStatus === 'NOT_STARTED'
      ? { submissions: { none: { submissionMonth: monthKey } } }
      : submissionStatus
        ? { submissions: { some: { submissionMonth: monthKey, submissionStatus: submissionStatus as any } } }
        : {}),
    ...(performanceStatus
      ? { submissions: { some: { submissionMonth: monthKey, performanceStatus: performanceStatus as any } } }
      : {}),
  };
  const employeeWhere: Prisma.EmployeeProfileWhereInput = departmentId
    ? { AND: [employeeWhereNoDepartment, { departmentId }] }
    : employeeWhereNoDepartment;

  // Department tabs: one count per department the viewer can see, so picking a
  // tab is the only way most people ever need to narrow this screen.
  const [deptCounts, deptNames] = await Promise.all([
    db.employeeProfile.groupBy({
      by: ['departmentId'],
      where: employeeWhereNoDepartment,
      _count: { _all: true },
    }),
    db.department.findMany({ select: { id: true, name: true } }),
  ]);
  const nameById = new Map(deptNames.map((d) => [d.id, d.name]));

  // The dot on each tab: green when everyone who has KPIs due has submitted
  // all of them, red when nobody has submitted anything, orange in between.
  // Deliberately not narrowed by the search/status filters the counts follow -
  // picking "Not started" must not turn every department red. Someone on
  // vacation has nothing due, so they drop out of the tally rather than
  // counting as a miss.
  const statusProfiles = await db.employeeProfile.findMany({
    where: {
      isActive: true,
      assignments: { some: inMonth },
      ...(viewScope.employeeProfileIds ? { id: { in: viewScope.employeeProfileIds } } : {}),
    },
    select: { id: true, departmentId: true },
  });
  const statusIds = statusProfiles.map((p) => p.id);
  const [statusDue, statusSubs] = await Promise.all([
    getDueAssignments(monthKey, statusIds),
    db.kpiSubmission.findMany({
      where: {
        submissionMonth: monthKey,
        submissionStatus: { not: 'DRAFT' },
        employeeProfileId: { in: statusIds },
      },
      select: {
        kpiAssignmentId: true,
        stage: true,
        submissionStatus: true,
        calculatedScore: true,
        weightAtSubmission: true,
      },
    }),
  ]);
  const submittedAssignmentIds = new Set(statusSubs.map((s) => s.kpiAssignmentId));
  const dueIdsByEmployee = new Map<string, string[]>();
  const dueWeight = new Map<string, number>();
  for (const a of statusDue) {
    const list = dueIdsByEmployee.get(a.employeeProfileId) ?? [];
    list.push(a.id);
    dueIdsByEmployee.set(a.employeeProfileId, list);
    dueWeight.set(a.id, a.weight);
  }
  const deptOfProfile = new Map(statusProfiles.map((p) => [p.id, p.departmentId]));
  // People per department for the cards. Each person with KPIs due lands in
  // exactly one of: not submitted (something still missing), returned (any KPI
  // sent back), awaiting approval (everything in, not yet approved) or
  // approved - so the four add up to the people counted, and "submitted" is
  // everyone who is not in the first group.
  const subStateByAssignment = new Map(statusSubs.map((s) => [s.kpiAssignmentId, s]));
  // `people` is the eligible count (everyone with at least one KPI due).
  // completionRate = submitted / eligible, approvalCoverage = approved /
  // eligible. score is the mean monthly score of the fully approved people
  // only - provisional until every eligible person is approved.
  type PeopleTally = {
    people: number;
    submitted: number;
    notSubmitted: number;
    awaiting: number;
    returned: number;
    approved: number;
    completionRate: number | null;
    approvalCoverage: number | null;
    score: number | null;
    scoreProvisional: boolean;
    scoreSum: number;
  };
  const emptyTally = (): PeopleTally => ({
    people: 0, submitted: 0, notSubmitted: 0, awaiting: 0, returned: 0, approved: 0,
    completionRate: null, approvalCoverage: null, score: null, scoreProvisional: true, scoreSum: 0,
  });
  const peopleTally = new Map<string | null, PeopleTally>();
  for (const [pid, dueIds] of dueIdsByEmployee) {
    const key = deptOfProfile.get(pid) ?? null;
    const t = peopleTally.get(key) ?? emptyTally();
    const states = dueIds.map((id) => subStateByAssignment.get(id));
    const complete = states.every((x) => !!x);
    t.people++;
    if (states.some((x) => x && x.stage !== 'APPROVED' && (x.submissionStatus === 'REJECTED' || x.submissionStatus === 'REOPENED'))) t.returned++;
    else if (!complete) t.notSubmitted++;
    else if (states.every((x) => x!.stage === 'APPROVED')) {
      t.approved++;
      // The same monthly score the employee card shows: approved scores,
      // weighted by the weight each was scored with.
      t.scoreSum += employeeFinalScore(
        dueIds.map((id, i) => ({
          score: states[i]!.calculatedScore,
          weight: states[i]!.weightAtSubmission ?? dueWeight.get(id) ?? 0,
        }))
      ).finalScore;
    } else t.awaiting++;
    peopleTally.set(key, t);
  }
  const pct = (n: number, d: number) => (d === 0 ? null : Math.round((n / d) * 10000) / 100);
  for (const t of peopleTally.values()) {
    t.submitted = t.people - t.notSubmitted;
    t.completionRate = pct(t.submitted, t.people);
    t.approvalCoverage = pct(t.approved, t.people);
    t.score = t.approved === 0 ? null : Math.round((t.scoreSum / t.approved) * 100) / 100;
    t.scoreProvisional = t.approved < t.people;
  }
  const deptTally = new Map<string | null, { total: number; complete: number; started: number }>();
  for (const [pid, dueIds] of dueIdsByEmployee) {
    const key = deptOfProfile.get(pid) ?? null;
    const t = deptTally.get(key) ?? { total: 0, complete: 0, started: 0 };
    const done = dueIds.filter((id) => submittedAssignmentIds.has(id)).length;
    t.total++;
    if (done === dueIds.length) t.complete++;
    if (done > 0) t.started++;
    deptTally.set(key, t);
  }

  // Last successful reminder email per department for this month (see
  // /api/reminders), shown on each department card.
  const lastReminders = await db.submissionReminder.groupBy({
    by: ['departmentId'],
    where: { submissionMonth: monthKey, status: 'SENT' },
    _max: { sentAt: true },
  });
  const lastReminderByDept = new Map(lastReminders.map((l) => [l.departmentId, l._max.sentAt]));
  const canSendReminders = ctx.perms.has('submissions.send_reminders');

  const departmentTabs = deptCounts
    .map((d) => {
      const t = deptTally.get(d.departmentId);
      return {
        lastReminderAt: d.departmentId ? (lastReminderByDept.get(d.departmentId) ?? null) : null,
        id: d.departmentId,
        name: d.departmentId ? (nameById.get(d.departmentId) ?? 'Unknown') : 'No department',
        employees: d._count._all,
        // null = nobody in it has anything due this month, so no verdict.
        submissionStatus: !t
          ? null
          : t.complete === t.total
            ? 'ALL'
            : t.started === 0
              ? 'NONE'
              : 'PARTIAL',
        submittedCount: t?.complete ?? 0,
        dueCount: t?.total ?? 0,
        people: (({ scoreSum: _s, ...rest }) => rest)(peopleTally.get(d.departmentId) ?? emptyTally()),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const totalEmployees = await db.employeeProfile.count({ where: employeeWhere });
  const totalPages = Math.max(1, Math.ceil(totalEmployees / pageSize));
  const safePage = Math.min(page, totalPages);

  const pageProfiles = await db.employeeProfile.findMany({
    where: employeeWhere,
    include: { department: true },
    orderBy: [{ department: { name: 'asc' } }, { fullName: 'asc' }],
    skip: (safePage - 1) * pageSize,
    take: pageSize,
  });

  const pagination = { page: safePage, pageSize, totalPages, totalEmployees };
  if (pageProfiles.length === 0) {
    return NextResponse.json({ period, editable, employees: [], pagination, departmentTabs, canSendReminders, canAcknowledge: ctx.perms.has('submissions.hr_acknowledge') });
  }

  const profileIds = pageProfiles.map((p) => p.id);
  const [assignments, vacationing] = await Promise.all([
    getDueAssignments(monthKey, profileIds),
    getVacationingEmployeeIds(monthKey, profileIds),
  ]);
  const canAcknowledge = ctx.perms.has('submissions.hr_acknowledge');
  const [submissions, approvals, trail, notices, monthResults] = await Promise.all([
    db.kpiSubmission.findMany({
      where: { submissionMonth: monthKey, kpiAssignmentId: { in: assignments.map((a) => a.id) } },
      include: {
        attachments: { select: { id: true, originalFileName: true, fileSize: true, uploadedAt: true, kind: true } },
        submittedBy: { select: { fullName: true } },
      },
    }),
    db.submissionApproval.findMany({
      where: { submissionMonth: monthKey, employeeProfileId: { in: profileIds } },
    }),
    // The dated record of every KPI on the page, earlier cycles included.
    db.kpiTrailEntry.findMany({
      where: { submissionMonth: monthKey, employeeProfileId: { in: profileIds } },
      orderBy: { createdAt: 'asc' },
    }),
    db.rejectionNotice.findMany({
      where: { submissionMonth: monthKey, employeeProfileId: { in: profileIds } },
      orderBy: { createdAt: 'desc' },
    }),
    // Every result of the month, those under an assignment replaced since included.
    db.kpiSubmission.findMany({
      where: { submissionMonth: monthKey, employeeProfileId: { in: profileIds }, submissionStatus: { not: 'DRAFT' } },
      include: {
        submittedBy: { select: { fullName: true } },
        kpiAssignment: { select: { kpi: { select: { kpiCode: true } } } },
      },
    }),
  ]);
  // Steps taken before KPIs had a record of their own, from the approval history.
  const since = await db.systemSetting.findUnique({ where: { key: 'kpi_trail_since' } });
  const oldEvents = await db.approvalEvent.findMany({
    where: {
      approvalId: { in: approvals.map((a) => a.id) },
      OR: [{ createdAt: { lt: new Date(since?.value ?? 0) } }, { action: 'REVERTED' }],
    },
    include: { user: { select: { fullName: true, systemRole: true, employeeProfile: { select: { id: true, employeeId: true } } } } },
    orderBy: { createdAt: 'asc' },
  });
  const oldEventsByApproval = new Map<string, typeof oldEvents>();
  for (const e of oldEvents) {
    const list = oldEventsByApproval.get(e.approvalId) ?? [];
    list.push(e);
    oldEventsByApproval.set(e.approvalId, list);
  }
  const trailByAssignment = new Map<string, typeof trail>();
  for (const t of trail) {
    const list = trailByAssignment.get(t.kpiAssignmentId) ?? [];
    list.push(t);
    trailByAssignment.set(t.kpiAssignmentId, list);
  }
  const approvalByProfile = new Map(approvals.map((a) => [a.employeeProfileId, a]));

  // Why a KPI was sent back (shown to the person it went back to) and who
  // adjusted a number, read once for the whole page.
  const subIds = submissions.map((x) => x.id);
  const [reviewEvents, adjusters] = await Promise.all([
    subIds.length
      ? db.approvalEvent.findMany({
          where: { kpiSubmissionId: { in: subIds } },
          orderBy: { createdAt: 'desc' },
          include: { user: { select: { fullName: true } } },
        })
      : Promise.resolve([]),
    db.user.findMany({
      where: { id: { in: submissions.map((x) => x.adjustedByUserId).filter((x): x is string => !!x) } },
      select: { id: true, fullName: true },
    }),
  ]);
  const latestReview = new Map<string, (typeof reviewEvents)[number]>();
  for (const e of reviewEvents) {
    if (e.kpiSubmissionId && (e.action === 'REJECTED' || e.action === 'RETURNED') && !latestReview.has(e.kpiSubmissionId)) {
      latestReview.set(e.kpiSubmissionId, e);
    }
  }
  // The discussion on each KPI: every approval-trail entry that carries words,
  // oldest first. Read from events that already exist - nothing new is stored.
  const discussionBySub = new Map<string, { action: string; byName: string | null; text: string; at: string }[]>();
  for (const e of [...reviewEvents].reverse()) {
    if (!e.kpiSubmissionId || !e.comment.trim()) continue;
    const list = discussionBySub.get(e.kpiSubmissionId) ?? [];
    list.push({ action: e.action, byName: e.user?.fullName ?? null, text: e.comment, at: kuwaitDay(e.createdAt) });
    discussionBySub.set(e.kpiSubmissionId, list);
  }
  // Names for "waiting on", looked up once for every manager on this page.
  const managerEmployeeIds = new Set<string>();
  for (const p of pageProfiles) {
    if (p.directManagerEmployeeId) managerEmployeeIds.add(p.directManagerEmployeeId);
    if (p.department?.departmentManagerEmployeeId) managerEmployeeIds.add(p.department.departmentManagerEmployeeId);
  }
  const managerNames = new Map(
    (managerEmployeeIds.size
      ? await db.employeeProfile.findMany({
          where: { employeeId: { in: [...managerEmployeeIds] } },
          select: { employeeId: true, fullName: true },
        })
      : []
    ).map((m) => [m.employeeId, m.fullName])
  );
  const adjusterName = new Map(adjusters.map((u) => [u.id, u.fullName]));
  const now = new Date();

  // Read the reporting picture once: judging authority per row re-read every
  // active profile each time, which is most of what made this screen slow.
  const authorityContext = await loadAuthorityContext();
  const actor = {
    profileId: ctx.profile?.id ?? null,
    employeeId: ctx.profile?.employeeId ?? null,
    systemRole: ctx.user.systemRole,
    perms: ctx.perms,
  };

  // The manager roles the viewer really holds decide who may work on an open KPI.
  const reviewers = await reviewActors(ctx, profileIds, authorityContext);
  const subByAssignment = new Map(submissions.map((s) => [s.kpiAssignmentId, s]));
  const profileMap = new Map(pageProfiles.map((p) => [p.id, p]));
  const submitSet = submitScope.employeeProfileIds === null ? null : new Set(submitScope.employeeProfileIds);

  const employees = [] as any[];
  for (const pid of profileIds) {
    const profile = profileMap.get(pid);
    if (!profile) continue;

    const empAssignments = assignments.filter((a) => a.employeeProfileId === pid);

    const approval = approvalByProfile.get(pid) ?? null;
    const authority = authorityIn(authorityContext, actor, pid);
    let canActNow = approval ? actionableLevel(authority.levels, approval.stage as Stage) : null;
    const deptManagerId = profile.department?.departmentManagerEmployeeId ?? null;
    const shape = {
      hasLineManager: !!profile.directManagerEmployeeId,
      hasDepartmentManager: !!deptManagerId && deptManagerId !== profile.employeeId,
    };

    // An employee sees their own scores only once compliance has signed off;
    // reviewers and admins always see them, since they judge the numbers.
    const viewingOwnAsStaff =
      ctx.profile?.id === pid && authority.levels.length === 0 && !authority.isAdmin;
    const scoresVisible = !viewingOwnAsStaff || approval?.stage === 'APPROVED';

    const lineManagerName = profile.directManagerEmployeeId ? managerNames.get(profile.directManagerEmployeeId) ?? null : null;
    const deptManagerName = deptManagerId && deptManagerId !== profile.employeeId ? managerNames.get(deptManagerId) ?? null : null;
    /** Who has to act next on a KPI at this point - null when nobody does. */
    const waitingOn = (status: string, stage: string): string | null => {
      if (status === 'DRAFT' || stage === 'APPROVED') return null;
      if (status === 'REJECTED') return `${profile.fullName} or their managers (to correct and resubmit)`;
      if (stage === 'PENDING_LINE_MANAGER') return lineManagerName ? `${lineManagerName} (line manager)` : 'Line manager';
      if (stage === 'PENDING_DEPARTMENT_MANAGER') return deptManagerName ? `${deptManagerName} (department manager)` : 'Department manager';
      return 'Compliance';
    };

    const viewer = reviewers.get(pid)!;
    const mayCorrect = mayWorkOnOpenKpi(viewer.isOwner, viewer.facts, viewer.isAdmin);
    const inSubmitScope = submitSet === null || submitSet.has(pid);

    const history: OldEvent[] = (approval ? oldEventsByApproval.get(approval.id) ?? [] : []).map((e) => {
      const acting = e.user?.employeeProfile ?? null;
      return {
        id: e.id,
        action: e.action,
        stage: e.stage,
        kpiSubmissionId: e.kpiSubmissionId,
        comment: e.comment,
        createdAt: e.createdAt,
        actor: {
          name: e.user?.fullName ?? '',
          isOwner: acting?.id === pid,
          isAdmin: e.user?.systemRole === 'ADMIN' || e.user?.systemRole === 'SUPER_ADMIN',
          facts: factsFor(authorityContext, acting, {
            id: pid,
            employeeId: profile.employeeId,
            directManagerEmployeeId: profile.directManagerEmployeeId,
          }),
        },
      };
    });

    type MonthResult = Omit<(typeof submissions)[number], 'attachments'>;
    /** A result's steps on record, old and new, and its five stages. */
    const recordOf = (sub: MonthResult | null, kpiCode: string, own: typeof trail) => {
      const joined =
        sub && sub.submissionStatus !== 'DRAFT'
          ? joinRecord(sub, replayOldEvents(sub, kpiCode, shape, history), own)
          : { rows: own, cycle: sub?.cycle ?? 0 };
      const stages = buildKpiStages(
        sub && { ...sub, cycle: joined.cycle },
        shape,
        joined.rows,
        sub ? { name: sub.submittedBy?.fullName ?? null, date: sub.submittedAt, onBehalf: sub.submittedOnBehalfOfEmployee } : null
      );
      return { joined, stages };
    };

    const rows = empAssignments.map((a) => {
      const sub = subByAssignment.get(a.id) ?? null;
      const cfg = configForMonth(a, sub);
      const record = trailByAssignment.get(a.id) ?? [];
      const own = sub ? record.filter((t) => t.kpiSubmissionId === sub.id) : [];
      const { joined, stages } = recordOf(sub, a.kpi.kpiCode, own);
      const open = isOpenKpi(sub);
      const rejection = open ? [...own].reverse().find((t) => t.kind === 'REJECTION') ?? null : null;
      const oldReview = sub && (open || sub.submissionStatus === 'REOPENED') ? latestReview.get(sub.id) ?? null : null;
      return {
        // Every step on record for this KPI and month, by cycle - including
        // those of a result that was cleared since.
        history: buildKpiHistory([...record.filter((t) => t.kpiSubmissionId !== sub?.id), ...joined.rows], joined.cycle),
        stages,
        assignmentId: a.id,
        kpi: {
          id: a.kpiId,
          code: a.kpi.kpiCode,
          name: a.kpi.kpiName,
          description: a.kpi.description,
          calculationMethod: a.kpi.calculationMethod,
          varianceIndicator: a.kpi.varianceIndicator,
          matrixType: a.kpi.matrixType,
          strategicPillar: a.kpi.strategicPillar,
        },
        projectReference: a.projectReference,
        target: cfg.target,
        threshold: cfg.threshold,
        weight: cfg.weight,
        frequency: a.frequency,
        formOfSubmission: a.formOfSubmission,
        submission: sub
          ? {
              id: sub.id,
              actualResult: sub.actualResult,
              calculatedScore: scoresVisible ? sub.calculatedScore : null,
              weightedScore: scoresVisible ? sub.weightedScore : null,
              submissionStatus: sub.submissionStatus,
              performanceStatus: scoresVisible ? sub.performanceStatus : null,
              comment: sub.comment,
              version: sub.version,
              submittedByName: sub.submittedBy?.fullName ?? null,
              submittedOnBehalf: sub.submittedOnBehalfOfEmployee,
              submittedAt: kuwaitDay(sub.submittedAt),
              updatedAt: sub.updatedAt,
              attachments: sub.attachments,
              // A reviewer's justification for changing the number, with the
              // figure the employee originally entered kept beside it.
              originalActualResult: sub.originalActualResult,
              adjustmentReason: sub.adjustmentReason,
              adjustedByName: sub.adjustedByUserId ? adjusterName.get(sub.adjustedByUserId) ?? null : null,
              // Why it was sent back - only while it is still outstanding.
              review: rejection
                ? {
                    kind: 'REJECTED',
                    reason: rejection.comment,
                    byName: rejection.userName,
                    byRole: rejection.userRole,
                    at: toDay(rejection.actionDate),
                  }
                : oldReview
                  ? { kind: oldReview.action, reason: oldReview.comment, byName: oldReview.user?.fullName ?? null, byRole: '', at: kuwaitDay(oldReview.createdAt) }
                  : null,
              // Rejected and back for correction, and whether the viewer may
              // correct and resubmit it.
              open,
              cycle: sub.cycle,
              canResubmit: open && mayCorrect && inSubmitScope,
              canAcknowledge: canAcknowledge && stages[4].status === 'CURRENT',
              // Each KPI carries its own place in the approval chain, so the
              // row's actions are judged against its stage, not the month's.
              stage: sub.stage,
              stageLabel: STAGE_LABEL[sub.stage as Stage],
              waitingOn: waitingOn(sub.submissionStatus, sub.stage),
              discussion: discussionBySub.get(sub.id) ?? [],
              // A DRAFT is not in the chain yet - attaching a file creates one
              // with a zero actual and the default PENDING_LINE_MANAGER stage,
              // which made the row advertise an Approve button the approve
              // route then refused with "nothing to approve". Offer nothing
              // until it has actually been submitted.
              canApproveAs:
                sub.submissionStatus === 'DRAFT' || sub.submissionStatus === 'REJECTED'
                  ? null
                  : actionableLevel(authority.levels, sub.stage as Stage),
              // Same authority as approving: whoever may sign a KPI off at its
              // current stage may also reject it.
              canReject:
                sub.submissionStatus !== 'DRAFT' &&
                sub.submissionStatus !== 'REJECTED' &&
                !!actionableLevel(authority.levels, sub.stage as Stage),
              // Sending a KPI back a stage is an administrative correction.
              canRevert:
                authority.isAdmin &&
                sub.submissionStatus !== 'DRAFT' &&
                !open &&
                sub.stage !== 'PENDING_LINE_MANAGER',
              // An admin may correct any KPI at any stage, even in a closed or
              // locked month (the save route already allows it - the Edit button
              // used to vanish after "Back one stage" on an old month). Everyone
              // else only while the month is open and the KPI is theirs to act on.
              canEdit:
                sub.submissionStatus !== 'DRAFT' &&
                inSubmitScope &&
                editRefusal(viewer, sub, a.kpi.kpiCode, editable) === null,
            }
          : null,
      };
    });


    // A month-level Approve only means something while at least one KPI in it
    // is actually waiting for this person.
    if (!rows.some((r) => r.submission?.canApproveAs)) canActNow = null;

    const finalized = rows.filter(
      (r) => r.submission && r.submission.submissionStatus !== 'DRAFT'
    );
    const complete = finalized.length === rows.length && rows.length > 0;
    const { finalScore } = employeeFinalScore(
      rows.map((r) => ({
        score: r.submission?.calculatedScore ?? 0,
        weight: r.weight,
      }))
    );

    // The weights that must total 100 are the ones that score THIS month - the
    // rows on the card, which is exactly what finalScore adds up. This used to
    // sum every active assignment in the year, which was right while frequency
    // decided which months a KPI was due in. Now that an assignment can be
    // limited to certain months (and a KPI can be inactive, pending approval or
    // past its end date), the year's total includes weights that are not on the
    // screen and not in this month's score, and a card showing 30+40+30 read
    // "Weights 130%" with nothing visible to account for the extra 30.
    // Someone with nothing due (on vacation, or no KPIs this month) has no
    // weights to judge, so no warning rather than "0%".
    const { totalWeight, weightsValid } =
      rows.length === 0
        ? { totalWeight: 0, weightsValid: true }
        : employeeFinalScore(rows.map((r) => ({ score: 0, weight: r.weight })));

    // Employee -> line manager -> department manager -> compliance -> HR, from
    // the record of each KPI. Display only; nothing here acts on the month.
    const submitted = rows.filter((r) => r.submission && r.submission.submissionStatus !== 'DRAFT');
    // Results under an assignment that was replaced since are not listed below,
    // but they are part of what was approved for this month.
    const listed = new Set(rows.map((r) => r.submission?.id));
    const replaced = monthResults
      .filter((x) => x.employeeProfileId === pid && !listed.has(x.id))
      .map((x) => ({
        stages: recordOf(x, x.kpiAssignment.kpi.kpiCode, trail.filter((t) => t.kpiSubmissionId === x.id)).stages,
        open: isOpenKpi(x),
        openedOn: null,
      }));
    const workflow = buildSubmissionLifecycle({
      now,
      employeeName: profile.fullName,
      hasDraft: rows.some((r) => r.submission?.submissionStatus === 'DRAFT'),
      dueCount: rows.length,
      kpis: [
        ...submitted.map((r) => ({ stages: r.stages, open: r.submission!.open, openedOn: r.submission!.review?.at ?? null })),
        ...replaced,
      ],
      hasLineManager: shape.hasLineManager,
      lineManagerName,
      hasDepartmentManager: shape.hasDepartmentManager,
      departmentManagerName: deptManagerName,
      period,
      lastReminderAt: profile.departmentId ? lastReminderByDept.get(profile.departmentId) ?? null : null,
    });
    const newRows = rows.some((r) => !r.submission || r.submission.submissionStatus === 'DRAFT');

    employees.push({
      profile: {
        id: profile.id,
        employeeId: profile.employeeId,
        fullName: profile.fullName,
        position: profile.position,
        departmentId: profile.departmentId,
        departmentName: profile.department?.name ?? null,
      },
      rows,
      complete,
      finalScore: complete && scoresVisible ? finalScore : null,
      scoresVisible,
      approval: approval
        ? {
            stage: approval.stage,
            stageLabel: STAGE_LABEL[approval.stage as Stage],
          }
        : null,
      workflow,
      canApproveAs: canActNow,
      // Deliberately narrower than canSubmit: an employee who put their own
      // results under the wrong month is exactly who should not be trusted to
      // relabel them - that is moving the same mistake, not correcting it.
      canMoveMonth: authority.levels.length > 0 || authority.isAdmin,
      // Same authority as moving a month - a reviewer's correction on someone
      // else's behalf, never the employee themselves.
      onVacation: vacationing.has(pid),
      canMarkVacation: authority.levels.length > 0 || authority.isAdmin,
      totalWeight,
      weightsValid,
      // Submit is for KPIs that have never been submitted. What is already in
      // review is changed through its own Edit, and a rejected KPI goes back in
      // through Resubmit - so neither can disturb the others' approvals.
      canSubmit: editable.editable && inSubmitScope && newRows,
      // Once anything is under review only a reviewer may clear it.
      canClearMonth:
        editable.editable &&
        inSubmitScope &&
        (approval === null || authority.levels.length > 0 || authority.isAdmin) &&
        approval?.stage !== 'APPROVED',
      openCount: rows.filter((r) => r.submission?.open).length,
      resubmitIds: rows.filter((r) => r.submission?.canResubmit).map((r) => r.submission!.id),
      acknowledgeCount: rows.filter((r) => r.submission?.canAcknowledge).length,
      // Rejection emails of this month and what became of them - for reviewers.
      notices:
        authority.levels.length > 0
          ? notices
              .filter((n) => n.employeeProfileId === pid)
              .map((n) => ({
                ...noticeResult(n),
                sentAt: n.sentAt ? kuwaitDay(n.sentAt) : null,
                kpiCodes: (JSON.parse(n.kpis) as { kpiCode: string }[]).map((k) => k.kpiCode),
                rejectedOn: toDay(n.rejectionDate),
                canSend: RESENDABLE.includes(n.status),
              }))
          : [],
      hasExisting: rows.some((r) => r.submission && r.submission.submissionStatus !== 'DRAFT'),
    });
  }

  return NextResponse.json({
    period,
    editable,
    // Company-wide viewers (compliance, admins) work department by department.
    groupByDepartment: ctx.perms.has('submissions.view_all') && !departmentId,
    employees,
    pagination,
    departmentTabs,
    canSendReminders,
    canAcknowledge,
  });
});
