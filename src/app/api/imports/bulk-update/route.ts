import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { readWorkbook } from '@/lib/importer';
import { logAudit } from '@/lib/audit';
import { brandAt, isQuarterKey, quarterKey, setDepartmentBrand } from '@/lib/companies';
import { departmentBrandLinks } from '@/lib/companyQueries';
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
 * re-imported just to set a brand or a pillar:
 *   department_brand  Department | Brand Code | Effective Quarter
 *                     (department by name or code; Brand Code NONE removes the
 *                     brand; an empty quarter means the current one)
 *   kpi_pillars       KPI Code | Strategic Pillar
 * Preview first (dryRun, the default); nothing is created, only existing
 * departments / KPIs are updated.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const form = await req.formData();
  const file = form.get('file');
  const kind = String(form.get('kind') || '');
  const dryRun = String(form.get('dryRun') || 'true') !== 'false';
  if (!(file instanceof File)) throw new ApiError(400, 'Choose a file first.');
  if (kind !== 'department_brand' && kind !== 'kpi_pillars') throw new ApiError(400, 'Unknown update type.');
  requirePerm(ctx, kind === 'department_brand' ? 'companies.manage' : 'kpi_library.manage');

  let sheets;
  try { sheets = readWorkbook(Buffer.from(await file.arrayBuffer())); } catch { throw new ApiError(400, 'Could not read that file.'); }
  const key = kind === 'department_brand' ? 'department' : 'kpicode';
  const sheet = sheets.find((s) => s.rows.length > 0 && s.headers.some((h) => norm(h) === key));
  if (!sheet) throw new ApiError(400, `No sheet with a "${kind === 'department_brand' ? 'Department' : 'KPI Code'}" column was found.`);

  if (kind === 'kpi_pillars') {
    const items = sheet.rows
      .map((r) => ({ kpiCode: cell(r, 'KPI Code'), strategicPillar: cell(r, 'Strategic Pillar') }))
      .filter((i) => i.kpiCode);
    if (!items.length) throw new ApiError(400, 'The file has no rows.');
    return NextResponse.json({ kind, ...(await classifyKpis(ctx, items.slice(0, 2000), dryRun)) });
  }

  const brands = new Map((await db.company.findMany()).map((c) => [c.code.toUpperCase(), c]));
  const departments = await db.department.findMany({ select: { id: true, code: true, name: true } });
  const deptByKey = new Map<string, string>();
  for (const d of departments) {
    deptByKey.set(norm(d.name), d.id);
    deptByKey.set(norm(d.code), d.id);
  }
  const nowQuarter = quarterKey(new Date());
  const errors: { row: number; error: string }[] = [];
  const todo: { row: number; departmentId: string; companyId: string | null; quarter: string }[] = [];
  const seen = new Set<string>();
  sheet.rows.forEach((r, i) => {
    const line = i + 2;
    const deptText = cell(r, 'Department');
    if (!deptText) return;
    const code = (cell(r, 'Brand Code') || cell(r, 'Brand')).toUpperCase();
    const quarter = (cell(r, 'Effective Quarter') || nowQuarter).toUpperCase();
    const departmentId = deptByKey.get(norm(deptText));
    if (!departmentId) return void errors.push({ row: line, error: `Unknown department "${deptText}".` });
    if (!code) return void errors.push({ row: line, error: `No Brand Code for ${deptText} (write NONE to remove its brand).` });
    let companyId: string | null = null;
    if (code !== 'NONE') {
      const b = brands.get(code);
      if (!b) return void errors.push({ row: line, error: `Unknown brand code "${code}".` });
      if (!b.isActive) return void errors.push({ row: line, error: `${code} is inactive.` });
      companyId = b.id;
    }
    if (!isQuarterKey(quarter)) return void errors.push({ row: line, error: 'Effective Quarter must look like 2026-Q4, or be left empty.' });
    if (seen.has(`${departmentId}|${quarter}`)) return void errors.push({ row: line, error: `${deptText} appears twice for ${quarter}.` });
    seen.add(`${departmentId}|${quarter}`);
    todo.push({ row: line, departmentId, companyId, quarter });
  });

  const links = await departmentBrandLinks();
  const changes = todo.filter((t) => brandAt(links.get(t.departmentId) ?? [], t.quarter) !== t.companyId);
  if (!dryRun && changes.length) {
    await db.$transaction(async (tx) => {
      for (const t of changes) {
        await setDepartmentBrand(tx, { departmentId: t.departmentId, companyId: t.companyId, effectiveQuarter: t.quarter, userId: ctx.user.id, note: 'Bulk update' });
      }
      await logAudit(tx, {
        userId: ctx.user.id, action: 'DEPARTMENT_BRAND_CHANGED', entityType: 'Department', entityId: 'bulk',
        newValues: { count: changes.length, source: 'bulk-update file' }, ipAddress: ctx.ip, userAgent: ctx.ua,
      });
    }, { timeout: 120000 });
  }
  return NextResponse.json({ kind, dryRun, wouldChange: changes.length, unchanged: todo.length - changes.length, applied: dryRun ? 0 : changes.length, errors });
});
