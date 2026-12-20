import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { loadDepartmentReminders } from '@/lib/reminders';
import { kpiExceptions } from '@/lib/kpiExceptions';
import { assignmentReadiness } from '@/lib/assignmentReadiness';
import { kpiResultsReport } from '@/lib/kpiResultsReport';
import { profilesForQuarter } from '@/lib/performanceProfiles';
import { quarterOf } from '@/lib/scorecardPolicy';

export const dynamic = 'force-dynamic';

/**
 * Compliance Control Center - one read-only monitoring view over data the
 * system already holds. Nothing is stored: no exception register, no status,
 * no assignment of work, no messages. Every item links to the screen where
 * the owner fixes it. Company-wide view, so dashboards.view_all is required.
 *   GET ?month=YYYY-MM
 */
type Item = {
  who?: string;
  employeeId?: string;
  department?: string | null;
  period?: string;
  owner?: string;
  status: string;
  ageDays?: number | null;
  link?: { kind: 'admin' | 'page'; target: string; label: string };
};
type Section = {
  key: string;
  title: string;
  source: string;
  count: number;
  severity: 'ok' | 'attention' | 'info' | 'unavailable';
  note?: string;
  link?: Item['link'];
  items: Item[];
};

const LIMIT = 100;
const DAY = 86_400_000;
const age = (d: Date | null | undefined, now: number) => (d ? Math.max(0, Math.floor((now - d.getTime()) / DAY)) : null);
const STAGE_LABEL: Record<string, string> = {
  PENDING_LINE_MANAGER: 'Line manager',
  PENDING_DEPARTMENT_MANAGER: 'Department manager',
  PENDING_COMPLIANCE: 'Compliance',
};

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'dashboards.view_all');
  const month = req.nextUrl.searchParams.get('month') ?? '';
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new ApiError(400, 'Month must look like 2027-01.');
  const quarter = quarterOf(month);
  const now = Date.now();
  const [y, m] = month.split('-').map(Number);
  const sections: Section[] = [];
  const safe = async (key: string, title: string, source: string, fn: () => Promise<Section>) => {
    try {
      sections.push(await fn());
    } catch (e: any) {
      sections.push({ key, title, source, count: 0, severity: 'unavailable', note: `Could not be read: ${e?.message ?? 'error'}`, items: [] });
    }
  };

  // 1. Missing submissions (same rule as the department cards and reminders).
  await safe('missing', 'Missing submissions', 'Submissions', async () => {
    const depts = await loadDepartmentReminders(month);
    const items: Item[] = [];
    for (const d of depts) for (const p of d.pending) {
      items.push({ who: p.fullName, employeeId: p.employeeId, department: d.departmentName, period: month, owner: p.directManagerName, status: p.progress, link: { kind: 'page', target: `/`, label: 'Submissions' } });
    }
    return { key: 'missing', title: 'Missing submissions', source: 'Submissions', count: items.length, severity: items.length ? 'attention' : 'ok', items: items.slice(0, LIMIT), link: { kind: 'page', target: '/', label: 'Open Submissions' } };
  });

  // 2. Pending / overdue approvals - overdue only where a stage deadline is set.
  await safe('pending', 'Pending approvals', 'Submissions', async () => {
    const [subs, period] = await Promise.all([
      db.kpiSubmission.findMany({
        where: { submissionMonth: month, stage: { not: 'APPROVED' }, submissionStatus: { in: ['SUBMITTED', 'UPDATED'] }, employee: { isActive: true } },
        select: { stage: true, submittedAt: true, updatedAt: true, employee: { select: { employeeId: true, fullName: true, department: { select: { name: true } } } }, kpiAssignment: { select: { kpi: { select: { kpiCode: true } } } } },
        orderBy: { submittedAt: 'asc' },
      }),
      db.submissionPeriod.findUnique({ where: { year_month: { year: y, month: m } } }),
    ]);
    const deadline: Record<string, Date | null | undefined> = {
      PENDING_LINE_MANAGER: period?.lineManagerDeadlineAt,
      PENDING_DEPARTMENT_MANAGER: period?.departmentManagerDeadlineAt,
      PENDING_COMPLIANCE: period?.complianceDeadlineAt,
    };
    let overdue = 0;
    const items: Item[] = subs.map((s) => {
      const dl = deadline[s.stage];
      const late = !!dl && dl.getTime() < now;
      if (late) overdue++;
      return {
        who: s.employee.fullName, employeeId: s.employee.employeeId, department: s.employee.department?.name ?? null, period: month,
        owner: STAGE_LABEL[s.stage] ?? s.stage,
        status: `${s.kpiAssignment.kpi.kpiCode} awaiting ${STAGE_LABEL[s.stage] ?? s.stage}${late ? ' - OVERDUE' : ''}`,
        ageDays: age(s.submittedAt, now),
        link: { kind: 'page', target: `/`, label: 'Submissions' },
      };
    });
    items.sort((a, b) => Number(b.status.includes('OVERDUE')) - Number(a.status.includes('OVERDUE')) || (b.ageDays ?? 0) - (a.ageDays ?? 0));
    const anyDeadline = Object.values(deadline).some(Boolean);
    return {
      key: 'pending', title: 'Pending / overdue approvals', source: 'Submissions', count: items.length, severity: overdue ? 'attention' : items.length ? 'info' : 'ok',
      note: anyDeadline ? `${overdue} overdue against the stage deadlines set in Periods.` : 'No stage deadlines are set for this month in Periods, so nothing is marked overdue.',
      items: items.slice(0, LIMIT),
    };
  });

  // 3. Submitted results without evidence.
  await safe('evidence', 'Missing mandatory evidence', 'Submissions', async () => {
    const subs = await db.kpiSubmission.findMany({
      where: { submissionMonth: month, submissionStatus: { notIn: ['DRAFT', 'NOT_STARTED'] }, attachments: { none: { kind: 'EVIDENCE' } }, employee: { isActive: true } },
      select: { stage: true, submittedAt: true, employee: { select: { employeeId: true, fullName: true, department: { select: { name: true } } } }, kpiAssignment: { select: { kpi: { select: { kpiCode: true } } } } },
      take: 2000,
    });
    const items: Item[] = subs.map((s) => ({ who: s.employee.fullName, employeeId: s.employee.employeeId, department: s.employee.department?.name ?? null, period: month, owner: 'Employee', status: `${s.kpiAssignment.kpi.kpiCode} has no evidence file (${s.stage === 'APPROVED' ? 'approved' : 'in review'})`, ageDays: age(s.submittedAt, now), link: { kind: 'page', target: `/`, label: 'Submissions' } }));
    return { key: 'evidence', title: 'Missing mandatory evidence', source: 'Submissions', count: items.length, severity: items.length ? 'attention' : 'ok', items: items.slice(0, LIMIT) };
  });

  // 4. Assignment readiness for the quarter.
  await safe('assign', 'KPI assignments', 'Assignments', async () => {
    const r = await assignmentReadiness({ quarter });
    const items: Item[] = r.rows
      .filter((x: any) => x.issues.some((i: string) => i === 'NO_KPIS' || i === 'KPI_COUNT' || i === 'WEIGHT_TOTAL'))
      .map((x: any) => ({
        who: x.fullName, employeeId: x.employeeId, department: x.departmentName, period: quarter, owner: 'Department manager',
        status: x.issues.filter((i: string) => i !== 'PENDING_REVIEW').map((i: string) => (i === 'NO_KPIS' ? 'No KPIs assigned' : i === 'KPI_COUNT' ? 'KPI count is not 5' : 'Weights not 100%')).join(' · '),
        link: { kind: 'admin', target: 'assignments', label: 'Assignments' },
      }));
    return {
      key: 'assign', title: 'Employees without KPIs / wrong count or weight', source: 'Assignments', count: items.length, severity: items.length ? 'attention' : 'ok',
      note: `${r.counts.noKpis} without KPIs, ${r.counts.kpiCount} with a KPI count other than 5${r.countPolicyApplies ? '' : ' (informational before 2027)'}, ${r.counts.weightTotal} with weights not 100%.`,
      items: items.slice(0, LIMIT), link: { kind: 'admin', target: 'assignments', label: 'Open Assignments' },
    };
  });

  // 5. KPI library exceptions.
  await safe('library', 'KPI library', 'KPI Library', async () => {
    const r = await kpiExceptions({ month });
    const label: Record<string, string> = { UNCLASSIFIED: 'Unclassified (no pillar)', MISSING_FIELDS: 'Missing fields', NOT_ASSIGNED: 'Approved but not assigned', POTENTIAL_DUPLICATE: 'Potential duplicate', INVALID_TARGET: 'Missing / invalid target or threshold' };
    const items: Item[] = r.rows.map((k) => ({ who: `${k.kpiCode} - ${k.kpiName}`, department: k.departmentNames.join(', ') || k.responsibleDepartmentText || null, period: month, owner: 'KPI owner department', status: k.exceptions.map((e) => label[e]).join(' · '), link: { kind: 'admin', target: 'kpis', label: 'KPI Library' } }));
    return {
      key: 'library', title: 'KPI library exceptions', source: 'KPI Library', count: items.length, severity: items.length ? 'attention' : 'ok',
      note: `${r.liveKpis} live KPIs: ${r.counts.UNCLASSIFIED} unclassified, ${r.counts.NOT_ASSIGNED} not assigned, ${r.counts.INVALID_TARGET} with missing/invalid target or threshold, ${r.counts.MISSING_FIELDS} with missing fields, ${r.counts.POTENTIAL_DUPLICATE} potential duplicates.`,
      items: items.slice(0, LIMIT), link: { kind: 'admin', target: 'kpis', label: 'Open KPI Library' },
    };
  });

  // 6-7. Confirmed threshold failures and 100%+ achievers (approved only).
  await safe('failed', 'KPI threshold failures', 'Reports', async () => {
    const r = await kpiResultsReport(ctx, { mode: 'results', from: month, to: month, status: 'FAILED', page: 1, pageSize: LIMIT });
    const items: Item[] = r.rows.map((x) => ({ who: x.employee.fullName, employeeId: x.employee.employeeId, department: x.department.name, period: x.month, owner: 'Department manager', status: `${x.kpi.code} below threshold (actual ${x.actual ?? '—'} vs threshold ${x.threshold})`, link: { kind: 'page', target: `/?view=failed&employeeId=${encodeURIComponent(x.employee.employeeId)}&from=${month}&to=${month}`, label: 'Failed KPIs' } }));
    return {
      key: 'failed', title: 'Confirmed KPI threshold failures', source: 'Reports', count: r.summary.results.failed, severity: r.summary.results.failed ? 'attention' : 'ok',
      note: `${r.summary.results.failedEmployees} employees. ${r.summary.results.unassessed} results not yet assessed are kept apart (not counted as failures).`,
      items, link: { kind: 'page', target: `/?view=failed&from=${month}&to=${month}`, label: 'Open Failed KPIs report' },
    };
  });
  await safe('achievers', '100%+ KPI achievers', 'Reports', async () => {
    const r = await kpiResultsReport(ctx, { mode: 'achievers', from: month, to: month, achiever: 'ALL100', page: 1, pageSize: 1 });
    return {
      key: 'achievers', title: 'Approved KPI results at or above 100%', source: 'Reports', count: r.summary.achievers.results, severity: 'info',
      note: `${r.summary.achievers.exact100} exactly 100%, ${r.summary.achievers.above100} above 100%, ${r.summary.achievers.employees} employees. Approved results only.`,
      items: [], link: { kind: 'page', target: `/?view=achievers&from=${month}&to=${month}`, label: 'Open Achievers report' },
    };
  });

  // 8. Hierarchy gaps.
  await safe('hierarchy', 'Reporting lines', 'Hierarchy', async () => {
    const [emps, depts] = await Promise.all([
      db.employeeProfile.findMany({ where: { isActive: true, directManagerEmployeeId: null }, select: { employeeId: true, fullName: true, department: { select: { name: true } } }, orderBy: { fullName: 'asc' } }),
      db.department.findMany({ where: { isActive: true, departmentManagerEmployeeId: null }, select: { name: true } }),
    ]);
    const items: Item[] = [
      ...depts.map((d) => ({ who: d.name, department: d.name, owner: 'Admin', status: 'Department has no department manager', link: { kind: 'admin' as const, target: 'departments', label: 'Departments' } })),
      ...emps.map((e) => ({ who: e.fullName, employeeId: e.employeeId, department: e.department?.name ?? null, owner: 'Admin / HR', status: 'No reporting manager', link: { kind: 'admin' as const, target: 'hierarchy', label: 'Hierarchy' } })),
    ];
    return {
      key: 'hierarchy', title: 'Missing reporting managers / departments without manager', source: 'Hierarchy', count: items.length, severity: items.length ? 'attention' : 'ok',
      note: `${depts.length} departments without a manager, ${emps.length} active employees without a reporting manager (the top of the organisation has none by design; no exception list is kept).`,
      items: items.slice(0, LIMIT),
    };
  });

  // 9. Performance Profiles not set for the quarter.
  await safe('profiles', 'Performance Profiles', 'Users', async () => {
    const emps = await db.employeeProfile.findMany({ where: { isActive: true }, select: { id: true, employeeId: true, fullName: true, department: { select: { name: true } } }, orderBy: { fullName: 'asc' } });
    const profiles = await profilesForQuarter(quarter);
    const missing = emps.filter((e) => !profiles.has(e.id));
    return {
      key: 'profiles', title: `Performance Profile not set for ${quarter}`, source: 'Users', count: missing.length, severity: missing.length ? 'attention' : 'ok',
      note: `${emps.length - missing.length} of ${emps.length} active employees have a profile. Without one, no weighted Scorecard total is calculated. Set by Admin / HR under Users.`,
      items: missing.slice(0, LIMIT).map((e) => ({ who: e.fullName, employeeId: e.employeeId, department: e.department?.name ?? null, period: quarter, owner: 'Admin / HR', status: 'Profile not set', link: { kind: 'admin', target: 'users', label: 'Users' } })),
      link: { kind: 'admin', target: 'users', label: 'Open Users' },
    };
  });

  // 10. Changes to previously approved results (from the Audit Log).
  await safe('changes', 'Changes to approved results', 'Audit Log', async () => {
    const since = new Date(now - 90 * DAY);
    const logs = await db.auditLog.findMany({
      where: { createdAt: { gte: since }, action: { in: ['KPI_REVERTED', 'SUBMISSION_MONTH_CLEARED', 'SUBMISSION_CLEARED', 'SUBMISSION_MONTH_CORRECTED', 'VALUES_EDITED'] }, oldValues: { contains: 'APPROVED' } },
      select: { action: true, entityId: true, createdAt: true, user: { select: { fullName: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      take: LIMIT,
    });
    const items: Item[] = logs.map((l) => ({ who: l.entityId ?? '—', owner: l.user?.fullName || l.user?.email || 'System', status: l.action.replace(/_/g, ' ').toLowerCase(), period: l.createdAt.toISOString().slice(0, 10), ageDays: age(l.createdAt, now), link: { kind: 'admin', target: 'audit', label: 'Audit Log' } }));
    return { key: 'changes', title: 'Changes to previously approved results (last 90 days)', source: 'Audit Log', count: items.length, severity: items.length ? 'info' : 'ok', items, link: { kind: 'admin', target: 'audit', label: 'Open Audit Log' } };
  });

  // 11. Financial results awaiting validation or publication.
  await safe('finance', 'Financial results', 'Financial Submissions', async () => {
    const months = [0, 1, 2].map((i) => `${quarter.slice(0, 4)}-${String((Number(quarter.slice(6)) - 1) * 3 + 1 + i).padStart(2, '0')}`);
    const rows = await db.companyFinance.findMany({ where: { month: { in: months }, status: { in: ['DRAFT', 'SUBMITTED', 'REJECTED'] } }, select: { month: true, status: true, updatedAt: true, company: { select: { name: true } } }, orderBy: { month: 'asc' } });
    const items: Item[] = rows.map((r) => ({ who: r.company.name, period: r.month, owner: r.status === 'SUBMITTED' ? 'Finance approver' : 'Finance', status: r.status === 'SUBMITTED' ? 'Awaiting validation / publication' : r.status === 'REJECTED' ? 'Returned - not published' : 'Draft - not submitted', ageDays: age(r.updatedAt, now), link: { kind: 'admin', target: 'finance', label: 'Financial Submissions' } }));
    return { key: 'finance', title: `Financial results awaiting validation or publication (${quarter})`, source: 'Financial Submissions', count: items.length, severity: items.length ? 'attention' : 'ok', items, link: { kind: 'admin', target: 'finance', label: 'Open Financial Submissions' } };
  });

  return NextResponse.json({ month, quarter, generatedAt: new Date().toISOString(), sections });
});
