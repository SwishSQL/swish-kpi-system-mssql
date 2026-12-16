import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { MONTH_RE, snapshotOf } from '@/lib/financeAccess';
import { draftProblems, submitProblems } from '@/lib/finance';

export const dynamic = 'force-dynamic';

const num = z.number().finite().nullable();
// Actuals only: targets are set apart, under Targets (/api/finance/targets),
// and whatever is stored for the month is what the actuals are checked against.
const schema = z.object({
  companyId: z.string().min(1),
  month: z.string().regex(MONTH_RE),
  salesActual: num,
  ebitdaActual: num,
  evidence: z.string().max(1000).default(''),
  note: z.string().max(1000).default(''),
  // DRAFT keeps it private, SUBMITTED sends it for approval.
  submit: z.boolean().default(false),
});

/** True when this month's reporting period has been closed or locked. */
async function periodClosed(month: string) {
  const p = await db.submissionPeriod.findFirst({ where: { year: Number(month.slice(0, 4)), month: Number(month.slice(5, 7)) } });
  return !!p && (p.status === 'LOCKED');
}

export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'finance.enter');
  const b = schema.parse(await req.json());

  const company = await db.company.findUnique({ where: { id: b.companyId } });
  if (!company) throw new ApiError(404, 'Brand not found.');
  if (!company.isActive) throw new ApiError(409, 'This brand is inactive.');
  if (await periodClosed(b.month)) throw new ApiError(409, 'That reporting period is locked.');

  const old = await db.companyFinance.findUnique({ where: { companyId_month: { companyId: b.companyId, month: b.month } } });
  if (old?.status === 'SUBMITTED') {
    throw new ApiError(409, 'This month is waiting for approval and cannot be edited. Ask the approver to return it first.');
  }

  const nums = {
    salesTarget: old?.salesTarget ?? null,
    salesActual: b.salesActual,
    ebitdaTarget: old?.ebitdaTarget ?? null,
    ebitdaActual: b.ebitdaActual,
  };
  const problems = [...draftProblems(nums), ...(b.submit ? submitProblems({ ...nums, evidence: b.evidence }) : [])];
  if (problems.length) {
    const noTargets = b.submit && (nums.salesTarget == null || nums.ebitdaTarget == null);
    throw new ApiError(400, problems.join(' ') + (noTargets ? ' Targets are set under Targets.' : ''));
  }

  const status = b.submit ? 'SUBMITTED' : 'DRAFT';
  const data = {
    salesActual: b.salesActual, ebitdaActual: b.ebitdaActual,
    evidence: b.evidence.trim() || null, note: b.note.trim() || null, status,
    enteredByUserId: ctx.user.id,
    // Revising a published month withdraws it until it is published again.
    publishedAt: null as Date | null,
    reviewedByUserId: null as string | null,
  };

  const saved = await db.$transaction(async (tx) => {
    const rec = old
      ? await tx.companyFinance.update({ where: { id: old.id }, data })
      : await tx.companyFinance.create({ data: { companyId: b.companyId, month: b.month, ...data } });
    const action = b.submit ? 'SUBMITTED' : old?.status === 'PUBLISHED' ? 'REVISED_WITHDRAWN' : 'SAVED';
    await tx.companyFinanceEvent.create({
      data: { financeId: rec.id, action, byUserId: ctx.user.id, note: b.note.trim() || null, snapshot: snapshotOf(rec) },
    });
    // Amounts are confidential, so the shared audit log carries none.
    await logAudit(tx, {
      userId: ctx.user.id,
      action: `FINANCE_${action}`,
      entityType: 'CompanyFinance',
      entityId: rec.id,
      newValues: { company: company.code, month: b.month, status, amounts: 'omitted' },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
    return rec;
  });

  return NextResponse.json({ ok: true, id: saved.id, status: saved.status });
});
