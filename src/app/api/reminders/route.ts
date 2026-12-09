import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { mailEnabled, sendMail } from '@/lib/mail';
import { loadDepartmentReminders, reminderEmail, DepartmentReminder } from '@/lib/reminders';

export const dynamic = 'force-dynamic';

const REPEAT_WINDOW_MS = 24 * 60 * 60 * 1000;

const bodySchema = z.object({
  action: z.enum(['preview', 'send', 'plan_all', 'send_all']),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  departmentId: z.string().optional(),
  /** Send even though this department was reminded in the last 24 hours. */
  force: z.boolean().optional(),
});

function summary(r: DepartmentReminder) {
  return {
    departmentId: r.departmentId,
    departmentName: r.departmentName,
    period: r.periodLabel,
    eligible: r.eligible,
    submitted: r.submitted,
    pendingCount: r.pending.length,
    rate: r.rate,
    recipient: r.recipient,
    blockedReason: r.blockedReason,
    lastSentAt: r.lastSentAt,
    sentRecently: !!r.lastSentAt && Date.now() - r.lastSentAt.getTime() < REPEAT_WINDOW_MS,
  };
}

/**
 * Sends one department's reminder and records it - in SubmissionReminder (for
 * the card's "last reminder") and in the audit log - whether it went out or the
 * mail server refused it. Reads nothing itself: the caller passes the picture it
 * just loaded fresh.
 */
async function sendOne(r: DepartmentReminder, ctx: Awaited<ReturnType<typeof getCtx>>) {
  const recipient = r.recipient!;
  const mail = reminderEmail(r, recipient.name);
  let status: 'SENT' | 'FAILED' = 'SENT';
  let error = '';
  try {
    await sendMail({ to: recipient.email, ...mail });
  } catch (e: any) {
    status = 'FAILED';
    error = String(e?.message ?? e).slice(0, 2000);
  }
  await db.$transaction(async (tx) => {
    await tx.submissionReminder.create({
      data: {
        departmentId: r.departmentId,
        departmentName: r.departmentName,
        submissionMonth: r.monthKey,
        recipientEmail: recipient.email,
        recipientName: recipient.name,
        sentByUserId: ctx.user.id,
        eligibleCount: r.eligible,
        pendingCount: r.pending.length,
        status,
        error,
      },
    });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: status === 'SENT' ? 'SUBMISSION_REMINDER_SENT' : 'SUBMISSION_REMINDER_FAILED',
      entityType: 'Department',
      entityId: r.departmentId,
      newValues: {
        sender: ctx.user.fullName,
        recipient: `${recipient.name} <${recipient.email}>`,
        department: r.departmentName,
        period: r.monthKey,
        eligibleEmployees: r.eligible,
        pendingEmployees: r.pending.length,
        sentAt: new Date().toISOString(),
        ...(error ? { error } : {}),
      },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });
  return { status, error };
}

/**
 * Submission reminders to department managers. Every action re-reads the
 * latest submission status first, so what is previewed, planned or sent is
 * never a stale screen. Nothing here touches submissions or approvals.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'submissions.send_reminders');
  const body = bodySchema.parse(await req.json());

  if (body.action === 'preview' || body.action === 'send') {
    if (!body.departmentId) throw new ApiError(400, 'departmentId is required.');
    const [r] = await loadDepartmentReminders(body.month, body.departmentId);
    if (!r) throw new ApiError(404, 'Department not found.');

    if (body.action === 'preview') {
      const mail = reminderEmail(r, r.recipient?.name ?? '[Department Manager]');
      return NextResponse.json({ ...summary(r), mailEnabled: mailEnabled(), subject: mail.subject, html: mail.html, pending: r.pending });
    }

    if (r.blockedReason) throw new ApiError(409, r.blockedReason);
    if (!mailEnabled()) throw new ApiError(409, 'Email is not set up on this server yet.');
    const s = summary(r);
    if (s.sentRecently && !body.force) {
      throw new ApiError(409, `A reminder for ${r.departmentName} was already sent in the last 24 hours.`, 'SENT_RECENTLY');
    }
    const result = await sendOne(r, ctx);
    if (result.status === 'FAILED') throw new ApiError(502, `The email could not be sent: ${result.error}`);
    return NextResponse.json({ ok: true, departmentName: r.departmentName, recipient: r.recipient, pendingCount: r.pending.length });
  }

  // Every department at once: plan first (shown in the confirmation), then send.
  const all = await loadDepartmentReminders(body.month);
  const withPending = all.filter((r) => r.pending.length > 0);
  const toSend = withPending.filter((r) => !r.blockedReason);
  const skipped = withPending.filter((r) => r.blockedReason).map(summary);

  if (body.action === 'plan_all') {
    return NextResponse.json({ mailEnabled: mailEnabled(), toSend: toSend.map(summary), skipped });
  }

  if (!mailEnabled()) throw new ApiError(409, 'Email is not set up on this server yet.');
  const results: { departmentName: string; recipient: string; pendingCount: number; status: string; error: string }[] = [];
  for (const r of toSend) {
    // Sent one after another: Microsoft 365 throttles bursts from one mailbox.
    const res = await sendOne(r, ctx);
    results.push({ departmentName: r.departmentName, recipient: r.recipient!.email, pendingCount: r.pending.length, ...res });
  }
  return NextResponse.json({
    ok: true,
    sent: results.filter((x) => x.status === 'SENT').length,
    failed: results.filter((x) => x.status === 'FAILED'),
    skipped,
  });
});
