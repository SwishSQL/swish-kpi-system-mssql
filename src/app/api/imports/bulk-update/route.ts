import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { readWorkbook } from '@/lib/importer';
import { logAudit } from '@/lib/audit';
import { assignCompany, companyAt, isQuarterKey } from '@/lib/companies';
import { classifyKpis } from '@/lib/classifyKpis';

export const dynamic = 'force-dynamic';

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
function cell(row: Record<string, any>, name: string): string {
  const k = Object.keys(row).find((x) => norm(x) === norm(name));
  const c = k ? row[k] : undefined;
  const v = c && typeof c === 'object' && 'value' in c ? c.value : c;
  return v == null ? '' : String(v).trim();
}

/**
 * Two small update-only sheets for the new fields, so existing records are not
 * re-imported just to set a company or a pillar:
 *   employee_company  Employee ID | Company Code | Effective Quarter
 *   kpi_pillars       KPI Code | Strategic Pillar
 * Preview first (dryRun, the default); nothing is created, only existing
 * employees / KPIs are updated.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const form = await req.formData();
  const file = form.get('file');
  const kind = String(form.get('kind') || '');
  const dryRun = String(form.get('dryRun') || 'true') !== 'false';
  if (!(file instanceof File)) throw new ApiError(400, 'Choose a file first.');
  if (kind !== 'employee_company' && kind !== 'kpi_pillars') throw new ApiError(400, 'Unknown update type.');
  requirePerm(ctx, kind === 'employee_company' ? 'companies.manage' : 'kpi_library.manage');

  let sheets;
  try { sheets = readWorkbook(Buffer.from(await file.arrayBuffer())); } catch { throw new ApiError(400, 'Could not read that file.'); }
  const key = kind === 'employee_company' ? 'employeeid' : 'kpicode';
  const sheet = sheets.find((s) => s.rows.length > 0 && s.headers.some((h) => norm(h) === key));
  if (!sheet) throw new ApiError(400, `No sheet with a "${kind === 'employee_company' ? 'Employee ID' : 'KPI Code'}" column was found.`);

  if (kind === 'kpi_pillars') {
    const items = sheet.rows
      .map((r) => ({ kpiCode: cell(r, 'KPI Code'), strategicPillar: cell(r, 'Strategic Pillar') }))
      .filter((i) => i.kpiCode);
    if (!items.length) throw new ApiError(400, 'The file has no rows.');
    return NextResponse.json({ kind, ...(await classifyKpis(ctx, items.slice(0, 2000), dryRun)) });
  }

  const companies = new Map((await db.company.findMany()).map((c) => [c.code.toUpperCase(), c]));
  const profiles = new Map((await db.employeeProfile.findMany({ select: { id: true, employeeId: true } })).map((p) => [p.employeeId, p.id]));
  const errors: { row: number; error: string }[] = [];
  const todo: { row: number; profileId: string; employeeId: string; companyId: string; quarter: string }[] = [];
  const seen = new Set<string>();
  sheet.rows.forEach((r, i) => {
    const line = i + 2;
    const empId = cell(r, 'Employee ID');
    if (!empId) return;
    const code = cell(r, 'Company Code').toUpperCase();
    const quarter = (cell(r, 'Effective Quarter') || cell(r, 'Company Effective Quarter')).toUpperCase();
    const pid = profiles.get(empId);
    const c = companies.get(code);
    if (!pid) return void errors.push({ row: line, error: `Unknown employee "${empId}".` });
    if (!c) return void errors.push({ row: line, error: `Unknown company code "${code}".` });
    if (!c.isActive) return void errors.push({ row: line, error: `${code} is inactive.` });
    if (!isQuarterKey(quarter)) return void errors.push({ row: line, error: 'Effective Quarter must look like 2026-Q4.' });
    if (seen.has(`${empId}|${quarter}`)) return void errors.push({ row: line, error: `${empId} appears twice for ${quarter}.` });
    seen.add(`${empId}|${quarter}`);
    todo.push({ row: line, profileId: pid, employeeId: empId, companyId: c.id, quarter });
  });

  const links = await db.employeeCompany.findMany({ where: { employeeProfileId: { in: todo.map((t) => t.profileId) } } });
  const changes = todo.filter((t) => {
    const cur = companyAt(links.filter((l) => l.employeeProfileId === t.profileId), t.quarter);
    return !cur || cur.companyId !== t.companyId;
  });
  if (!dryRun && changes.length) {
    await db.$transaction(async (tx) => {
      for (const t of changes) {
        await assignCompany(tx, { employeeProfileId: t.profileId, companyId: t.companyId, effectiveQuarter: t.quarter, userId: ctx.user.id, note: 'Bulk update' });
      }
      await logAudit(tx, {
        userId: ctx.user.id, action: 'EMPLOYEE_COMPANY_CHANGED', entityType: 'EmployeeCompany', entityId: 'bulk',
        newValues: { count: changes.length, source: 'bulk-update file' }, ipAddress: ctx.ip, userAgent: ctx.ua,
      });
    }, { timeout: 120000 });
  }
  return NextResponse.json({ kind, dryRun, wouldChange: changes.length, unchanged: todo.length - changes.length, applied: dryRun ? 0 : changes.length, errors });
});
