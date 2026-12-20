import { db } from './db';
import { applicableAssignmentWhere, getDueAssignments, parseMonthKey } from './submissions';
import { appBase } from './mail';
import { emailShell, esc, paragraph, section, table, tiles } from './emailLayout';

/**
 * Where one employee stands for a month, judged across every KPI due to them -
 * the same four groups the department cards show, so the reminder and the card
 * never disagree:
 *  - RETURNED: any KPI sent back (rejected or reopened) - they must act again;
 *  - NOT_SUBMITTED: at least one due KPI has no submitted result (partial too);
 *  - APPROVED: everything in and fully approved;
 *  - AWAITING: everything in, waiting for a reviewer.
 * A reminder goes to the first two; the last two are done from the employee's side.
 */
export type EmployeeState = 'RETURNED' | 'NOT_SUBMITTED' | 'APPROVED' | 'AWAITING';

export function classifyEmployee(
  states: ({ submissionStatus: string; stage: string } | undefined)[]
): EmployeeState {
  // Only a KPI still in the chain can be "sent back": reopening a locked period
  // marks its approved results REOPENED while they stay APPROVED.
  if (states.some((x) => x && x.stage !== 'APPROVED' && (x.submissionStatus === 'REJECTED' || x.submissionStatus === 'REOPENED'))) return 'RETURNED';
  if (!states.every((x) => !!x)) return 'NOT_SUBMITTED';
  if (states.every((x) => x!.stage === 'APPROVED')) return 'APPROVED';
  return 'AWAITING';
}

export const isPending = (s: EmployeeState) => s === 'NOT_SUBMITTED' || s === 'RETURNED';

export interface PendingEmployee {
  employeeId: string;
  fullName: string;
  directManagerName: string;
  state: EmployeeState;
  /** e.g. "1 of 3 KPIs submitted" or "Returned for correction". */
  progress: string;
}

export interface DepartmentReminder {
  departmentId: string;
  departmentName: string;
  monthKey: string;
  periodLabel: string;
  eligible: number;
  submitted: number;
  pending: PendingEmployee[];
  rate: number;
  recipient: { name: string; email: string } | null;
  /** Why it cannot be sent, when it cannot. */
  blockedReason: string | null;
  lastSentAt: Date | null;
}

export function periodLabel(monthKey: string): string {
  const { year, month } = parseMonthKey(monthKey);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/**
 * The live submission picture for every department in a month (or just one),
 * read fresh from the database at call time - employees counted once each,
 * eligible only when they have KPIs due that month (anyone on vacation has
 * none, so drops out).
 */
export async function loadDepartmentReminders(monthKey: string, departmentId?: string): Promise<DepartmentReminder[]> {
  const departments = await db.department.findMany({
    where: { isActive: true, ...(departmentId ? { id: departmentId } : {}) },
    select: { id: true, name: true, departmentManagerEmployeeId: true },
    orderBy: { name: 'asc' },
  });
  if (departments.length === 0) return [];
  const deptIds = departments.map((d) => d.id);

  const profiles = await db.employeeProfile.findMany({
    where: { isActive: true, departmentId: { in: deptIds }, assignments: { some: applicableAssignmentWhere(monthKey) } },
    select: { id: true, employeeId: true, fullName: true, departmentId: true, directManagerEmployeeId: true },
    orderBy: { fullName: 'asc' },
  });
  const profileIds = profiles.map((p) => p.id);

  const managerIds = [
    ...new Set([
      ...profiles.map((p) => p.directManagerEmployeeId).filter((x): x is string => !!x),
      ...departments.map((d) => d.departmentManagerEmployeeId).filter((x): x is string => !!x),
    ]),
  ];

  const [due, subs, managers, last] = await Promise.all([
    profileIds.length ? getDueAssignments(monthKey, profileIds) : Promise.resolve([]),
    profileIds.length
      ? db.kpiSubmission.findMany({
          where: { submissionMonth: monthKey, submissionStatus: { not: 'DRAFT' }, employeeProfileId: { in: profileIds } },
          select: { kpiAssignmentId: true, stage: true, submissionStatus: true },
        })
      : Promise.resolve([]),
    managerIds.length
      ? db.employeeProfile.findMany({
          where: { employeeId: { in: managerIds } },
          select: { employeeId: true, fullName: true, user: { select: { email: true, isActive: true } } },
        })
      : Promise.resolve([]),
    db.submissionReminder.groupBy({
      by: ['departmentId'],
      where: { submissionMonth: monthKey, status: 'SENT', departmentId: { in: deptIds } },
      _max: { sentAt: true },
    }),
  ]);

  const subByAssignment = new Map(subs.map((s) => [s.kpiAssignmentId, s]));
  const dueByEmployee = new Map<string, string[]>();
  for (const a of due) dueByEmployee.set(a.employeeProfileId, [...(dueByEmployee.get(a.employeeProfileId) ?? []), a.id]);
  const managerById = new Map(managers.map((m) => [m.employeeId, m]));
  const lastByDept = new Map(last.map((l) => [l.departmentId, l._max.sentAt]));

  return departments.map((d) => {
    let eligible = 0;
    const pending: PendingEmployee[] = [];
    for (const p of profiles) {
      if (p.departmentId !== d.id) continue;
      const dueIds = dueByEmployee.get(p.id);
      if (!dueIds || dueIds.length === 0) continue; // on vacation, or nothing due
      eligible++;
      const states = dueIds.map((id) => subByAssignment.get(id));
      const state = classifyEmployee(states);
      if (!isPending(state)) continue;
      const done = states.filter(Boolean).length;
      pending.push({
        employeeId: p.employeeId,
        fullName: p.fullName,
        directManagerName: (p.directManagerEmployeeId && managerById.get(p.directManagerEmployeeId)?.fullName) || '—',
        state,
        progress: state === 'RETURNED' ? 'Returned for correction' : `${done} of ${dueIds.length} KPIs submitted`,
      });
    }
    const submitted = eligible - pending.length;
    const mgr = d.departmentManagerEmployeeId ? managerById.get(d.departmentManagerEmployeeId) : undefined;
    const email = mgr?.user?.isActive ? mgr.user.email : '';
    const recipient = mgr && email ? { name: mgr.fullName, email } : null;
    const blockedReason =
      pending.length === 0
        ? 'Every eligible employee has completed their submission.'
        : !d.departmentManagerEmployeeId
          ? 'No department manager is set for this department.'
          : !mgr
            ? 'The department manager could not be found.'
            : !email
              ? `${mgr.fullName} has no active login account with an email address.`
              : null;
    return {
      departmentId: d.id,
      departmentName: d.name,
      monthKey,
      periodLabel: periodLabel(monthKey),
      eligible,
      submitted,
      pending,
      rate: eligible === 0 ? 0 : Math.round((submitted / eligible) * 10000) / 100,
      recipient,
      blockedReason,
      lastSentAt: lastByDept.get(d.id) ?? null,
    };
  });
}

/** The reminder email itself: subject, plain text and HTML. */
export function reminderEmail(r: DepartmentReminder, managerName: string): { subject: string; text: string; html: string } {
  const url = `${appBase()}/?month=${encodeURIComponent(r.monthKey)}&department=${encodeURIComponent(r.departmentId)}`;
  const subject = `KPI Submission Reminder - ${r.departmentName} - ${r.periodLabel}`;
  const lead = `Please note that some employees within your department have not yet completed their KPI submissions for ${r.periodLabel}.`;
  const ask =
    'Kindly follow up with the listed employees and ensure that all outstanding KPI submissions, including the required supporting evidence, are completed as soon as possible.';
  const rows = r.pending.map((p) => [p.employeeId, p.fullName, p.directManagerName, p.progress]);

  const html = emailShell({
    subject,
    title: 'Pending KPI Submissions',
    subtitle: `${r.departmentName} | ${r.periodLabel}`,
    preheader: lead,
    rows: [
      paragraph(`Dear ${esc(managerName)},`),
      paragraph(esc(lead)),
      section(
        'Department Submission Summary',
        tiles([
          { label: 'Total Eligible Employees', value: String(r.eligible), color: '#475569' },
          { label: 'Employees Submitted', value: String(r.submitted), color: '#15803d' },
          { label: 'Employees Not Submitted', value: String(r.pending.length), color: '#c2410c' },
          { label: 'Employee Submission Rate', value: `${r.rate}%`, color: '#0f4c5c' },
        ])
      ),
      section('Employees Pending Submission', table(['Employee ID', 'Employee Name', 'Direct Manager', 'Status'], rows)),
      paragraph(esc(ask)),
      paragraph('Best regards,<br>SWiSH KPI Management System'),
    ],
    button: { label: 'Access KPI Management System', url },
    footer: 'This is an automated notification generated by the SWiSH KPI Management System.',
  });

  const text = [
    `Dear ${managerName},`,
    '',
    lead,
    '',
    'Department Submission Summary',
    `- Total eligible employees: ${r.eligible}`,
    `- Employees submitted: ${r.submitted}`,
    `- Employees not submitted: ${r.pending.length}`,
    `- Employee submission rate: ${r.rate}%`,
    '',
    'Employees Pending Submission',
    ...rows.map((c) => `- ${c[0]} | ${c[1]} | Direct manager: ${c[2]} | ${c[3]}`),
    '',
    ask,
    '',
    `Access KPI Management System: ${url}`,
    '',
    'Best regards,',
    'SWiSH KPI Management System',
    '',
    'This is an automated notification generated by the SWiSH KPI Management System.',
  ].join('\n');

  return { subject, text, html };
}
