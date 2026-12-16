import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { readWorkbook } from '@/lib/importer';
import { logAudit } from '@/lib/audit';
import { MONTH_RE, snapshotOf } from '@/lib/financeAccess';
import { draftProblems } from '@/lib/finance';

export const dynamic = 'force-dynamic';

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
// Cells arrive wrapped ({ value, percent }); amounts are read raw, never rounded.
const pick = (row: Record<string, any>, name: string) => {
  const k = Object.keys(row).find((x) => norm(x) === norm(name));
  const cell = k ? row[k] : undefined;
  return cell && typeof cell === 'object' && !(cell instanceof Date) && 'value' in cell ? cell.value : cell;
};
const toNum = (v: any): number | null | 'bad' => {
  if (v === undefined || v === null || String(v).trim() === '') return null;
  const n = Number(String(v).replace(/,/g, ''));
  return Number.isFinite(n) ? n : 'bad';
};
const toMonth = (v: any): string => {
  if (v instanceof Date) return `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}`;
  return String(v ?? '').trim().slice(0, 7);
};

/**
 * Loads a filled-in monthly template as DRAFTS (never straight to published).
 * A row is skipped, with the reason, when its company is unknown, its month is
 * waiting for approval or its numbers are invalid; the rest still load.
 * dryRun=true reports what would happen and writes nothing.
 * Target columns need finance.targets and actual columns finance.enter; a row
 * that fills a column the person may not set is skipped with the reason.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const canTargets = ctx.perms.has('finance.targets');
  const canActuals = ctx.perms.has('finance.enter');
  if (!canTargets && !canActuals) throw new ApiError(403, 'You do not have permission to perform this action.');
  const form = await req.formData();
  const file = form.get('file');
  const dryRun = String(form.get('dryRun') || 'true') !== 'false';
  if (!(file instanceof File)) throw new ApiError(400, 'Choose a file first.');
  let sheets;
  try { sheets = readWorkbook(Buffer.from(await file.arrayBuffer())); } catch { throw new ApiError(400, 'Could not read that file.'); }
  // "Brand Code"; files made before brands still say "Company Code".
  const sheet = sheets.find((s) => s.rows.length > 0 && s.headers.some((h) => norm(h) === 'brandcode' || norm(h) === 'companycode'));
  if (!sheet) throw new ApiError(400, 'No sheet with a "Brand Code" column was found.');

  const companies = new Map((await db.company.findMany()).map((c) => [c.code.toUpperCase(), c]));
  const errors: { row: number; error: string }[] = [];
  let created = 0, updated = 0;
  const seen = new Set<string>();

  for (let i = 0; i < sheet.rows.length; i++) {
    const row = sheet.rows[i];
    const line = i + 2;
    const code = String(pick(row, 'Brand Code') ?? pick(row, 'Company Code') ?? '').trim().toUpperCase();
    if (!code && Object.keys(row).every((k) => { const v = pick(row, k); return v == null || String(v).trim() === ''; })) continue;
    const company = companies.get(code);
    const month = toMonth(pick(row, 'Month'));
    const nums = {
      salesTarget: toNum(pick(row, 'Sales Target')), salesActual: toNum(pick(row, 'Sales Actual')),
      ebitdaTarget: toNum(pick(row, 'EBITDA Target')), ebitdaActual: toNum(pick(row, 'EBITDA Actual')),
    };
    if (!company) { errors.push({ row: line, error: `Unknown brand code "${code}".` }); continue; }
    if (!company.isActive) { errors.push({ row: line, error: `${code} is inactive.` }); continue; }
    if (!MONTH_RE.test(month)) { errors.push({ row: line, error: 'Month must look like 2026-12.' }); continue; }
    if (Object.values(nums).some((v) => v === 'bad')) { errors.push({ row: line, error: 'A figure is not a number.' }); continue; }
    if (Object.values(nums).every((v) => v === null)) { errors.push({ row: line, error: 'No figures on this row.' }); continue; }
    if (!canTargets && (nums.salesTarget !== null || nums.ebitdaTarget !== null)) {
      errors.push({ row: line, error: 'Targets are filled in, but you may only enter actuals - leave the target columns empty.' });
      continue;
    }
    if (!canActuals && (nums.salesActual !== null || nums.ebitdaActual !== null)) {
      errors.push({ row: line, error: 'Actuals are filled in, but you may only set targets - leave the actual columns empty.' });
      continue;
    }
    const n = nums as { salesTarget: number | null; salesActual: number | null; ebitdaTarget: number | null; ebitdaActual: number | null };
    const pr = draftProblems(n);
    if (pr.length) { errors.push({ row: line, error: pr.join(' ') }); continue; }
    const key = `${company.id}|${month}`;
    if (seen.has(key)) { errors.push({ row: line, error: `${code} ${month} appears twice in the file.` }); continue; }
    seen.add(key);

    const old = await db.companyFinance.findUnique({ where: { companyId_month: { companyId: company.id, month } } });
    if (old?.status === 'SUBMITTED') { errors.push({ row: line, error: `${code} ${month} is waiting for approval.` }); continue; }
    if (dryRun) { old ? updated++ : created++; continue; }

    const evidence = String(pick(row, 'Evidence Reference') ?? '').trim() || null;
    // Blank cells keep what is already there, so a targets-only file does not wipe actuals.
    const merged = {
      salesTarget: n.salesTarget ?? old?.salesTarget ?? null,
      salesActual: n.salesActual ?? old?.salesActual ?? null,
      ebitdaTarget: n.ebitdaTarget ?? old?.ebitdaTarget ?? null,
      ebitdaActual: n.ebitdaActual ?? old?.ebitdaActual ?? null,
      evidence: evidence ?? old?.evidence ?? null,
      status: 'DRAFT',
    };
    await db.$transaction(async (tx) => {
      const rec = old
        ? await tx.companyFinance.update({ where: { id: old.id }, data: { ...merged, enteredByUserId: ctx.user.id, publishedAt: null, reviewedByUserId: null } })
        : await tx.companyFinance.create({ data: { companyId: company.id, month, ...merged, enteredByUserId: ctx.user.id } });
      await tx.companyFinanceEvent.create({
        data: { financeId: rec.id, action: old?.status === 'PUBLISHED' ? 'REVISED_WITHDRAWN' : 'IMPORTED', byUserId: ctx.user.id, snapshot: snapshotOf(rec) },
      });
    });
    old ? updated++ : created++;
  }

  if (!dryRun) {
    await logAudit(db, {
      userId: ctx.user.id, action: 'FINANCE_IMPORTED', entityType: 'CompanyFinance', entityId: 'bulk',
      newValues: { created, updated, skipped: errors.length, amounts: 'omitted' }, ipAddress: ctx.ip, userAgent: ctx.ua,
    });
  }
  return NextResponse.json({ dryRun, created, updated, errors });
});
