import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { snapshotOf } from '@/lib/financeAccess';
import { submitProblems } from '@/lib/finance';

export const dynamic = 'force-dynamic';

const schema = z.object({
  id: z.string().min(1),
  decision: z.enum(['PUBLISH', 'RETURN']),
  note: z.string().max(1000).default(''),
});

export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'finance.approve');
  const b = schema.parse(await req.json());
  const rec = await db.companyFinance.findUnique({ where: { id: b.id }, include: { company: true } });
  if (!rec) throw new ApiError(404, 'Record not found.');
  if (rec.status !== 'SUBMITTED') throw new ApiError(409, 'Only a submitted month can be approved or returned.');
  if (b.decision === 'RETURN' && !b.note.trim()) throw new ApiError(400, 'Enter a reason for returning it.');
  if (b.decision === 'PUBLISH') {
    const p = submitProblems({ ...rec, evidence: rec.evidence ?? '' });
    if (p.length) throw new ApiError(400, p.join(' '));
  }

  const status = b.decision === 'PUBLISH' ? 'PUBLISHED' : 'REJECTED';
  await db.$transaction(async (tx) => {
    const u = await tx.companyFinance.update({
      where: { id: rec.id },
      data: {
        status,
        reviewedByUserId: ctx.user.id,
        publishedAt: status === 'PUBLISHED' ? new Date() : null,
        note: b.decision === 'RETURN' ? b.note.trim() : rec.note,
      },
    });
    await tx.companyFinanceEvent.create({
      data: { financeId: rec.id, action: status, byUserId: ctx.user.id, note: b.note.trim() || null, snapshot: snapshotOf(u) },
    });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: `FINANCE_${status}`,
      entityType: 'CompanyFinance',
      entityId: rec.id,
      newValues: { company: rec.company.code, month: rec.month, status, amounts: 'omitted' },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });
  return NextResponse.json({ ok: true, status });
});
