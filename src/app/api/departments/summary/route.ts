import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { getDueAssignments } from '@/lib/submissions';
import { buildMembers, type Member } from '@/lib/performance';
import { profilesForQuarter } from '@/lib/performanceProfiles';
import { departmentBrandMap } from '@/lib/companyQueries';
import {
  chunk,
  departmentQuarterScore,
  emptyTally,
  profileCounts,
  quarterMonths,
  quarterOfMonth,
  rate,
  tallyDepartmentPeople,
} from '@/lib/orgSummary';

export const dynamic = 'force-dynamic';

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/**
 * Read-only summary per department for the Departments tab: who is in it, what
 * is due and where submissions stand for a month, the department's KPI score
 * for that month's quarter, and Performance Profile counts. It only reads -
 * the same figures the Submissions screen, the reminder emails and the
 * Scorecard already show, gathered per department.
 *
 * Scope: the tab's own permission (departments.view) opens it and gives the
 * profile counts (readable there already - see /api/performance-profiles).
 * Every department's submission picture needs company-wide submissions access
 * and every department's score company-wide dashboards, exactly as on those
 * screens; without them the figures come back null rather than widened.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'departments.view');
  const canSeeSubmissions = ctx.perms.has('submissions.view_all');
  const canSeeScores = ctx.perms.has('dashboards.view_all');
  const now = new Date();
  const month = req.nextUrl.searchParams.get('month') || `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
  if (!MONTH_RE.test(month)) throw new ApiError(400, 'month must look like 2026-12.');
  const quarter = quarterOfMonth(month);
  const months = quarterMonths(quarter);

  const [departments, employees] = await Promise.all([
    db.department.findMany({ select: { id: true } }),
    db.employeeProfile.findMany({
      where: { isActive: true, departmentId: { not: null } },
      select: { id: true, departmentId: true },
    }),
  ]);
  const ids = employees.map((e) => e.id);
  const departmentOf = new Map(employees.map((e) => [e.id, e.departmentId]));

  // The month's due KPIs and recorded results, a slice of ids at a time
  // (SQL Server's parameter limit).
  const due: { id: string; employeeProfileId: string }[] = [];
  const subs: { kpiAssignmentId: string; stage: string; submissionStatus: string }[] = [];
  const members = new Map<string, Member>();
  for (const part of chunk(ids)) {
    const [d, s, m] = await Promise.all([
      canSeeSubmissions ? getDueAssignments(month, part) : Promise.resolve([]),
      canSeeSubmissions
        ? db.kpiSubmission.findMany({
            where: { submissionMonth: month, submissionStatus: { not: 'DRAFT' }, employeeProfileId: { in: part } },
            select: { kpiAssignmentId: true, stage: true, submissionStatus: true },
          })
        : Promise.resolve([]),
      canSeeScores ? buildMembers(part, months) : Promise.resolve(new Map<string, Member>()),
    ]);
    for (const a of d) due.push({ id: a.id, employeeProfileId: a.employeeProfileId });
    subs.push(...s);
    for (const [k, v] of m) members.set(k, v);
  }
  const [profiles, brandAtQuarter] = await Promise.all([profilesForQuarter(quarter, ids), departmentBrandMap(quarter)]);

  const tallies = tallyDepartmentPeople(due, subs, departmentOf);
  const idsByDept = new Map<string, string[]>();
  for (const e of employees) {
    if (!e.departmentId) continue;
    const list = idsByDept.get(e.departmentId) ?? [];
    list.push(e.id);
    idsByDept.set(e.departmentId, list);
  }

  const rows = departments.map((d) => {
    const memberIds = idsByDept.get(d.id) ?? [];
    const people = tallies.get(d.id) ?? emptyTally();
    return {
      id: d.id,
      activeEmployees: memberIds.length,
      // The brand in force in the selected quarter (may differ from today's).
      brandIdAtQuarter: brandAtQuarter.get(d.id) ?? null,
      people: canSeeSubmissions ? people : null,
      submissionRate: canSeeSubmissions ? rate(people.submitted, people.eligible) : null,
      approvalRate: canSeeSubmissions ? rate(people.approved, people.eligible) : null,
      score: canSeeScores
        ? departmentQuarterScore(memberIds.map((id) => members.get(id)).filter((m): m is Member => !!m))
        : null,
      profiles: profileCounts(memberIds, profiles),
    };
  });

  const total = emptyTally();
  for (const t of tallies.values()) for (const k of Object.keys(total) as (keyof typeof total)[]) total[k] += t[k];

  return NextResponse.json({
    month,
    quarter,
    months,
    canSeeSubmissions,
    canSeeScores,
    departments: rows,
    totals: {
      activeEmployees: ids.length,
      people: canSeeSubmissions ? total : null,
      submissionRate: canSeeSubmissions ? rate(total.submitted, total.eligible) : null,
      approvalRate: canSeeSubmissions ? rate(total.approved, total.eligible) : null,
      profiles: profileCounts(ids, profiles),
    },
  });
});
