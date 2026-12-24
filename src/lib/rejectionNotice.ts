import { db } from './db';
import { appBase, mailEnabled, sendMail } from './mail';
import { submissionLink } from './notify';
import { emailProblem, rejectionEmail, rejectionSubject, type Audience } from './rejectionMail';

export interface NoticeRecipient {
  name: string;
  email: string;
  role: string;
  /** Why this person could not be emailed; null when they can. */
  problem: string | null;
}

export interface NoticeKpi {
  submissionId: string;
  kpiCode: string;
  kpiName: string;
  comment: string;
}

export interface NoticeResult {
  id: string;
  audience: Audience;
  status: string;
  recipients: NoticeRecipient[];
  error: string;
  sentAt: Date | null;
}

/** Can be (re)sent. SENT and SENDING never can - that is what keeps it to one email. */
export const RESENDABLE = ['PENDING', 'FAILED', 'NOT_SENT'];

/**
 * Who gets the email, from the reporting structure as it stands: the employee,
 * or the line manager and the department manager - one entry when that is the
 * same person, and never the employee as their own manager.
 */
async function recipientsFor(employeeProfileId: string, audience: Audience): Promise<NoticeRecipient[]> {
  const select = { employeeId: true, fullName: true, isActive: true, user: { select: { email: true, isActive: true } } } as const;
  const employee = await db.employeeProfile.findUnique({
    where: { id: employeeProfileId },
    select: { ...select, directManagerEmployeeId: true, department: { select: { departmentManagerEmployeeId: true } } },
  });
  if (!employee) return [];
  const entry = (p: { fullName: string; isActive: boolean; user: { email: string; isActive: boolean } | null }, role: string): NoticeRecipient => ({
    name: p.fullName.trim(),
    email: p.user?.email?.trim() ?? '',
    role,
    problem: !p.isActive || !p.user?.isActive ? 'no active account' : emailProblem(p.user.email),
  });
  if (audience === 'EMPLOYEE') return [entry(employee, 'Employee')];

  const line = employee.directManagerEmployeeId;
  const dept = employee.department?.departmentManagerEmployeeId ?? null;
  const ids = [...new Set([line, dept].filter((x): x is string => !!x && x !== employee.employeeId))];
  const managers = ids.length ? await db.employeeProfile.findMany({ where: { employeeId: { in: ids } }, select }) : [];
  const byId = new Map(managers.map((m) => [m.employeeId, m]));
  const seen = new Set<string>();
  const out: NoticeRecipient[] = [];
  for (const id of ids) {
    const m = byId.get(id);
    if (!m) continue;
    const role = id === line && id === dept ? 'Line and Department Manager' : id === line ? 'Line Manager' : 'Department Manager';
    const r = entry(m, role);
    const key = r.email.toLowerCase();
    if (key && seen.has(key)) continue; // two records, one mailbox
    if (key) seen.add(key);
    out.push(r);
  }
  return out;
}

const parse = <T,>(v: string): T[] => {
  try {
    const x = JSON.parse(v);
    return Array.isArray(x) ? x : [];
  } catch {
    return [];
  }
};

export function noticeResult(n: { id: string; audience: string; status: string; recipients: string; error: string; sentAt: Date | null }): NoticeResult {
  return {
    id: n.id,
    audience: n.audience as Audience,
    status: n.status,
    recipients: parse<NoticeRecipient>(n.recipients),
    error: n.error,
    sentAt: n.sentAt,
  };
}

/**
 * Sends one rejection email and records what became of it. The status is
 * claimed first, so of any number of simultaneous attempts only one sends.
 * Never throws: the rejection itself stands whatever the mail server says.
 */
export async function deliverNotice(id: string): Promise<NoticeResult> {
  const claimed = await db.rejectionNotice.updateMany({
    where: { id, status: { in: RESENDABLE } },
    data: { status: 'SENDING', attempts: { increment: 1 }, error: '' },
  });
  const notice = await db.rejectionNotice.findUniqueOrThrow({ where: { id } });
  if (claimed.count === 0) return noticeResult(notice);

  let recipients: NoticeRecipient[] = [];
  let status = 'FAILED';
  let error = '';
  let subject = notice.subject;
  try {
    const audience = notice.audience as Audience;
    const [found, employee] = await Promise.all([
      recipientsFor(notice.employeeProfileId, audience),
      db.employeeProfile.findUniqueOrThrow({
        where: { id: notice.employeeProfileId },
        select: { employeeId: true, fullName: true, department: { select: { name: true } } },
      }),
    ]);
    recipients = found;
    const usable = recipients.filter((r) => !r.problem);
    subject = rejectionSubject({ audience, month: notice.submissionMonth, employeeName: employee.fullName, employeeId: employee.employeeId });
    if (usable.length === 0) {
      status = 'NOT_SENT';
      error =
        recipients.length === 0
          ? 'No line manager or department manager is on record for this employee.'
          : recipients.map((r) => `${r.name}: ${r.problem}`).join('; ');
    } else if (!mailEnabled()) {
      error = 'Email is not set up on this server.';
    } else {
      const mail = rejectionEmail({
        audience,
        greetingNames: usable.map((r) => r.name),
        employeeName: employee.fullName,
        employeeId: employee.employeeId,
        departmentName: employee.department?.name ?? null,
        month: notice.submissionMonth,
        rejectedByName: notice.rejectedByName,
        rejectedByRole: notice.rejectedByRole,
        rejectionDate: notice.rejectionDate,
        kpis: parse<NoticeKpi>(notice.kpis),
        url: `${appBase()}${submissionLink(notice.submissionMonth, notice.employeeProfileId)}`,
      });
      await sendMail({ to: usable.map((r) => r.email).join(', '), subject: mail.subject, text: mail.text, html: mail.html });
      status = 'SENT';
      const missed = recipients.filter((r) => r.problem);
      error = missed.map((r) => `${r.name}: ${r.problem}`).join('; ');
    }
  } catch (e: any) {
    status = 'FAILED';
    error = String(e?.message ?? e).slice(0, 1000);
  }
  const saved = await db.rejectionNotice.update({
    where: { id },
    data: { status, error, subject, recipients: JSON.stringify(recipients), sentAt: status === 'SENT' ? new Date() : null },
  });
  if (status === 'FAILED') console.error(`[rejection mail] ${id}: ${error}`);
  return noticeResult(saved);
}

/** One sentence for the person who rejected: what happened to the email. */
export function noticeSentence(n: NoticeResult): string {
  const reached = n.recipients.filter((r) => !r.problem).map((r) => r.name).join(' and ');
  if (n.status === 'SENT') return `Email sent to ${reached}.${n.error ? ` Not reached - ${n.error}.` : ''}`;
  if (n.status === 'NOT_SENT') return `No email was sent - ${n.error.replace(/\.$/, '')}.`;
  if (n.status === 'FAILED') return `The email could not be delivered (${n.error.replace(/\.$/, '')}). You can send it again from the KPI's details.`;
  return 'The email is being sent.';
}
