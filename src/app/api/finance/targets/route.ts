import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { MONTH_RE, requireFinanceAccess, snapshotOf } from '@/lib/financeAccess';

export const dynamic = 'force-dynamic';

const months = (year: number) => Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);

/**
 * Confidential: every active brand's monthly Sales and EBITDA targets for a
 * year, with each month's status. Targets are set here, apart from the actuals
 * entered month by month on the Financial Submissions screen.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requireFinanceAccess(ctx);
  const year = Number(req.nextUrl.searchParams.get('year')) || new Date().getFullYear();
  if (year < 2000 || year > 2100) throw new ApiError(400, 'Choose a year.');
  const [brands, rows, periods] = await Promise.all([
    db.company.findMany({ where: { isActive: true }, orderBy: { name: 'asc' } }),
    db.companyFinance.findMany({ where: { month: { in: months(year) } } }),
    db.submissionPeriod.findMany({ where: { year, status: 'LOCKED' }, select: { month: true } }),
  ]);
  const byKey = new Map(rows.map((r) => [`${r.companyId}|${r.month}`, r]));
  return NextResponse.json({
    year,
    months: months(year),
    lockedMonths: periods.map((p) => `${year}-${String(p.month).padStart(2, '0')}`),
    canSet: ctx.perms.has('finance.targets'),
    brands: brands.map((b) => ({
      companyId: b.id,
      code: b.code,
      name: b.name,
      months: months(year).map((m) => {
        const r = byKey.get(`${b.id}|${m}`);
        return { month: m, salesTarget: r?.salesTarget ?? null, ebitdaTarget: r?.ebitdaTarget ?? null, status: r?.status ?? null };
      }),
    })),
  });
});

const target = z.number().finite().nullable().optional();
const postSchema = z.object({
  cells: z
    .array(
      z.object({
        companyId: z.string().min(1),
        month: z.string().regex(MONTH_RE),
        salesTarget: target,
        ebitdaTarget: target,
      })
    )
    .min(1)
    .max(1000),
});

/**
 * Saves targets cell by cell. Only the targets named are changed; actuals stay.
 * A month waiting for approval or in a locked period is skipped with the
 * reason. Changing a target of a published month withdraws its percentage
 * (back to draft) until it is approved again, as editing the actuals does.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'finance.targets');
  const { cells } = postSchema.parse(await req.json());

  const brandIds = [...new Set(cells.map((c) => c.companyId))];
  const brands = new Map((await db.company.findMany({ where: { id: { in: brandIds } } })).map((b) => [b.id, b]));
  const locked = new Set(
    (await db.submissionPeriod.findMany({ where: { status: 'LOCKED' }, select: { year: true, month: true } })).map(
      (p) => `${p.year}-${String(p.month).padStart(2, '0')}`
    )
  );

  const skipped: { companyId: string; month: string; error: string }[] = [];
  let saved = 0;
  let withdrawn = 0;
  for (const c of cells) {
    const brand = brands.get(c.companyId);
    const skip = (error: string) => skipped.push({ companyId: c.companyId, month: c.month, error: `${brand?.name ?? 'Brand'} ${c.month}: ${error}` });
    if (!brand) { skip('brand not found.'); continue; }
    if (!brand.isActive) { skip('the brand is inactive.'); continue; }
    if (locked.has(c.month)) { skip('that reporting period is locked.'); continue; }
    if (c.salesTarget != null && c.salesTarget < 0) { skip('a Sales target cannot be negative.'); continue; }
    const change: { salesTarget?: number | null; ebitdaTarget?: number | null } = {};
    if (c.salesTarget !== undefined) change.salesTarget = c.salesTarget;
    if (c.ebitdaTarget !== undefined) change.ebitdaTarget = c.ebitdaTarget;
    if (!Object.keys(change).length) continue;

    const old = await db.companyFinance.findUnique({ where: { companyId_month: { companyId: c.companyId, month: c.month } } });
    if (old?.status === 'SUBMITTED') { skip('waiting for approval - ask the approver to return it first.'); continue; }
    if (old && Object.entries(change).every(([k, v]) => (old as any)[k] === v)) continue;

    const wasPublished = old?.status === 'PUBLISHED';
    await db.$transaction(async (tx) => {
      const rec = old
        ? await tx.companyFinance.update({
            where: { id: old.id },
            data: {
              ...change,
              ...(wasPublished ? { status: 'DRAFT', publishedAt: null, reviewedByUserId: null } : {}),
            },
          })
        : await tx.companyFinance.create({ data: { companyId: c.companyId, month: c.month, ...change, status: 'DRAFT', enteredByUserId: ctx.user.id } });
      await tx.companyFinanceEvent.create({
        data: { financeId: rec.id, action: wasPublished ? 'TARGETS_REVISED_WITHDRAWN' : 'TARGETS_SET', byUserId: ctx.user.id, snapshot: snapshotOf(rec) },
      });
    });
    saved++;
    if (wasPublished) withdrawn++;
  }

  if (saved) {
    // Amounts are confidential, so the shared audit log carries none.
    await logAudit(db, {
      userId: ctx.user.id,
      action: 'FINANCE_TARGETS_SET',
      entityType: 'CompanyFinance',
      entityId: 'bulk',
      newValues: { months: saved, withdrawn, amounts: 'omitted' },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  }
  return NextResponse.json({ ok: true, saved, withdrawn, skipped });
});
