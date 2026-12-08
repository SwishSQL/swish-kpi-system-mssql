import { db } from './db';
import { ApiError, Ctx } from './api';
import { logAudit } from './audit';
import { readWorkbook, asText } from './importer';
import { createAssignment } from './assignmentCreate';
import { createKpiWithNextCode } from './kpiCode';
import { notifyUsers, userIdsWithPermission, complianceUserIds } from './notify';
import { loadTeamScope, TeamScope } from './teamScope';

export type BulkType = 'assignments' | 'kpis';
export const MAX_ROWS = 500;

export const TEMPLATE_HEADERS: Record<BulkType, string[]> = {
  assignments: ['Employee ID', 'KPI Code', 'Target', 'Threshold', 'Weight', 'Start Month (YYYY-MM)', 'End Month (YYYY-MM)'],
  kpis: [
    'KPI Name',
    'Description',
    'Calculation Method',
    'Variance Indicator (U/D)',
    'Matrix (Unit/Time/Percentage)',
    'Target',
    'Threshold',
    'Weight',
    'Frequency',
    'Form of Submission',
    'Department',
  ],
};

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

/** Pick the first sheet that has the columns we need, keyed by a forgiving header name. */
function readRows(buffer: Buffer, required: string[]): Record<string, string>[] {
  let sheets;
  try {
    sheets = readWorkbook(buffer);
  } catch {
    throw new ApiError(400, 'Could not read that file. Save it as .csv or .xlsx and try again.');
  }
  for (const s of sheets) {
    if (s.rows.length === 0) continue;
    // "Variance Indicator (U/D)" is read as "varianceindicator": the bracketed hint is dropped.
    const clean = (h: string) => key(h.replace(/\(.*?\)/g, ''));
    const lookup = new Map(s.headers.map((h) => [clean(h), h]));
    if (!required.every((r) => lookup.has(r))) continue;
    return s.rows.map((row) => {
      const out: Record<string, string> = {};
      for (const [k, h] of lookup) out[k] = asText(row[h]);
      return out;
    });
  }
  throw new ApiError(
    400,
    `The file does not have the expected columns (${required.join(', ')}). Download the template and keep its header row unchanged.`
  );
}

function num(text: string, label: string): number | null {
  if (text === '') return null;
  const n = Number(text.replace('%', '').replace(/,/g, ''));
  if (!Number.isFinite(n)) throw new ApiError(400, `${label} "${text}" is not a number.`);
  return n;
}

/** "2026-12", "2026-12-01", or a date cell read as ISO -> { year, month }. */
function month(text: string, label: string): { year: number; month: number } | null {
  if (text === '') return null;
  const m = text.match(/^(\d{4})-(\d{1,2})/);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) {
    throw new ApiError(400, `${label} "${text}" must look like 2026-12.`);
  }
  return { year: Number(m[1]), month: Number(m[2]) };
}

export interface RowResult {
  row: number;
  ok: boolean;
  message: string;
}

export interface BulkOutcome {
  type: BulkType;
  mode: 'validate' | 'apply';
  total: number;
  okCount: number;
  errors: RowResult[];
  /** True only when the rows were actually written. */
  applied: boolean;
}

class Rollback extends Error {}

/** Assignments: every row goes through the same rules as the single form, all in one transaction. */
export async function bulkAssignments(
  ctx: Ctx,
  buffer: Buffer,
  mode: 'validate' | 'apply'
): Promise<BulkOutcome> {
  const scope = await loadTeamScope(ctx, 'kpi_assignments.manage');
  if (!scope.any) throw new ApiError(403, 'You do not have permission to perform this action.');

  const rows = readRows(buffer, ['employeeid', 'kpicode', 'weight']);
  if (rows.length > MAX_ROWS) throw new ApiError(400, `At most ${MAX_ROWS} rows per upload.`);

  const codes = [...new Set(rows.map((r) => r.kpicode.trim()).filter(Boolean))];
  const kpis = codes.length ? await db.kpi.findMany({ where: { kpiCode: { in: codes } } }) : [];
  const kpiByCode = new Map(kpis.map((k) => [k.kpiCode.toLowerCase(), k]));

  const errors: RowResult[] = [];
  let okCount = 0;
  let applied = false;

  try {
    await db.$transaction(
      async (tx) => {
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          const rowNo = i + 2;
          try {
            if (!r.employeeid.trim()) throw new ApiError(400, 'Employee ID is empty.');
            const kpi = kpiByCode.get(r.kpicode.trim().toLowerCase());
            if (!kpi) throw new ApiError(400, `KPI "${r.kpicode}" does not exist. Use its code from the KPI Library.`);

            const start = month(r.startmonth ?? '', 'Start month');
            const end = month(r.endmonth ?? '', 'End month');
            const year = start?.year ?? new Date().getUTCFullYear();
            if (end && end.year !== year) throw new ApiError(400, 'Start and end month must be in the same year.');

            const target = num(r.target ?? '', 'Target') ?? kpi.defaultTarget;
            const threshold = num(r.threshold ?? '', 'Threshold') ?? kpi.defaultThreshold;
            const weight = num(r.weight ?? '', 'Weight') ?? kpi.defaultWeight;
            if (target === null || target === undefined) throw new ApiError(400, 'Target is empty and the KPI has no default.');
            if (threshold === null || threshold === undefined) throw new ApiError(400, 'Threshold is empty and the KPI has no default.');
            if (weight === null || weight === undefined || weight < 0 || weight > 100) {
              throw new ApiError(400, 'Weight must be a number between 0 and 100.');
            }

            await createAssignment(tx, ctx, scope, {
              employeeId: r.employeeid.trim(),
              kpiId: kpi.id,
              year,
              target,
              threshold,
              weight,
              effectiveFrom: start ? `${start.year}-${String(start.month).padStart(2, '0')}-01` : undefined,
              effectiveTo: end
                ? new Date(Date.UTC(end.year, end.month, 0)).toISOString().slice(0, 10)
                : undefined,
            });
            okCount++;
          } catch (e) {
            if (!(e instanceof ApiError)) throw e;
            errors.push({ row: rowNo, ok: false, message: e.message });
          }
        }
        // Nothing is kept unless every row is good - a half-applied sheet is
        // harder to fix than one that bounces with a clear list.
        if (mode === 'validate' || errors.length > 0) throw new Rollback();
        applied = true;
      },
      { timeout: 120000, maxWait: 20000 }
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }

  if (applied) {
    await logAudit(db, {
      userId: ctx.user.id,
      action: 'ASSIGNMENTS_BULK_UPLOADED',
      entityType: 'KpiAssignment',
      newValues: { rows: okCount },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
    if (!scope.all) {
      await notifyUsers(db, await complianceUserIds(), {
        type: 'EDIT_PENDING_COMPLIANCE_REVIEW',
        title: 'Assignments awaiting Compliance review',
        message: `${ctx.user.fullName} uploaded ${okCount} KPI assignment${okCount === 1 ? '' : 's'} for review.`,
        entityType: 'KpiAssignment',
        link: '/admin',
      });
    }
  }
  return { type: 'assignments', mode, total: rows.length, okCount: applied ? okCount : rows.length - errors.length, errors, applied };
}

function matrixOf(text: string): 'UNIT' | 'TIME' | 'PERCENTAGE' {
  const t = text.trim().toLowerCase();
  if (t.startsWith('p') || t === '%') return 'PERCENTAGE';
  if (t.startsWith('t')) return 'TIME';
  if (t === '' || t.startsWith('u') || t === 'count' || t === 'number') return 'UNIT';
  throw new ApiError(400, `Matrix "${text}" must be Unit, Time or Percentage.`);
}

function varianceOf(text: string): 'U' | 'D' {
  const t = text.trim().toUpperCase();
  if (t.startsWith('U')) return 'U';
  if (t.startsWith('D')) return 'D';
  throw new ApiError(400, `Variance Indicator "${text}" must be U (higher is better) or D (lower is better).`);
}

/**
 * KPIs: validated row by row without writing anything; written only when every
 * row is good. A KPI from anyone short of full library rights starts PENDING
 * and waits for Compliance, the same as proposing one on screen.
 */
export async function bulkKpis(ctx: Ctx, buffer: Buffer, mode: 'validate' | 'apply'): Promise<BulkOutcome> {
  const scope = await loadTeamScope(ctx, 'kpi_library.manage');
  if (!scope.any) throw new ApiError(403, 'You do not have permission to perform this action.');
  const canManage = scope.all;

  const rows = readRows(buffer, ['kpiname', 'varianceindicator']);
  if (rows.length > MAX_ROWS) throw new ApiError(400, `At most ${MAX_ROWS} rows per upload.`);

  const allowedDepts = await db.department.findMany({
    where: { isActive: true, ...(canManage ? {} : { id: { in: scope.kpiDepartmentIds } }) },
    select: { id: true, name: true },
  });
  const deptByName = new Map(allowedDepts.map((d) => [d.name.trim().toLowerCase(), d]));

  type Parsed = {
    kpiName: string;
    description: string;
    calculationMethod: string;
    varianceIndicator: 'U' | 'D';
    matrixType: 'UNIT' | 'TIME' | 'PERCENTAGE';
    defaultTarget: number | null;
    defaultThreshold: number | null;
    defaultWeight: number | null;
    frequency: string;
    formOfSubmission: string;
    responsibleDepartmentId: string | null;
  };
  const parsed: { row: number; data: Parsed }[] = [];
  const errors: RowResult[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const rowNo = i + 2;
    try {
      const name = (r.kpiname ?? '').trim();
      if (!name) throw new ApiError(400, 'KPI Name is empty.');
      let dept: { id: string; name: string } | null = null;
      const deptText = (r.department ?? '').trim();
      if (deptText) {
        dept = deptByName.get(deptText.toLowerCase()) ?? null;
        if (!dept) {
          throw new ApiError(
            400,
            canManage
              ? `Department "${deptText}" does not exist.`
              : `Department "${deptText}" is not yours - use your own or your team's department.`
          );
        }
      } else if (!canManage) {
        if (allowedDepts.length === 1) dept = allowedDepts[0];
        else throw new ApiError(400, 'Department is empty - say which of your departments this KPI belongs to.');
      }

      const dupKey = `${dept?.id ?? ''}|${name.toLowerCase()}`;
      if (seen.has(dupKey)) throw new ApiError(409, `"${name}" appears twice in this file.`);
      seen.add(dupKey);
      const existing = await db.kpi.findFirst({
        where: { kpiName: name, responsibleDepartmentId: dept?.id ?? null, approvalStatus: { not: 'REJECTED' } },
        select: { kpiCode: true },
      });
      if (existing) {
        throw new ApiError(409, `"${name}" already exists in this department as ${existing.kpiCode}. Assign that one instead of creating a duplicate.`);
      }

      const weight = num(r.weight ?? '', 'Weight');
      if (weight !== null && (weight < 0 || weight > 100)) throw new ApiError(400, 'Weight must be between 0 and 100.');

      parsed.push({
        row: rowNo,
        data: {
          kpiName: name,
          description: r.description ?? '',
          calculationMethod: r.calculationmethod ?? '',
          varianceIndicator: varianceOf(r.varianceindicator ?? ''),
          matrixType: matrixOf(r.matrix ?? ''),
          defaultTarget: num(r.target ?? '', 'Target'),
          defaultThreshold: num(r.threshold ?? '', 'Threshold'),
          defaultWeight: weight,
          frequency: (r.frequency ?? '').trim() || 'Monthly',
          formOfSubmission: r.formofsubmission ?? '',
          responsibleDepartmentId: dept?.id ?? null,
        },
      });
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      errors.push({ row: rowNo, ok: false, message: e.message });
    }
  }

  let applied = false;
  if (mode === 'apply' && errors.length === 0) {
    const created: string[] = [];
    for (const p of parsed) {
      const kpi = await createKpiWithNextCode({
        ...p.data,
        targetText: '',
        approvalStatus: canManage ? 'APPROVED' : 'PENDING',
        createdByUserId: ctx.user.id,
      });
      created.push(kpi.kpiCode);
      await logAudit(db, {
        userId: ctx.user.id,
        action: 'KPI_CREATED',
        entityType: 'Kpi',
        entityId: kpi.id,
        newValues: { ...p.data, kpiCode: kpi.kpiCode, approvalStatus: kpi.approvalStatus, bulk: true },
        ipAddress: ctx.ip,
        userAgent: ctx.ua,
      });
    }
    applied = true;
    if (!canManage && created.length > 0) {
      await notifyUsers(db, await userIdsWithPermission('kpi_library.approve'), {
        type: 'KPI_PENDING_APPROVAL',
        title: 'New KPIs awaiting approval',
        message: `${ctx.user.fullName} proposed ${created.length} KPI${created.length === 1 ? '' : 's'}: ${created.slice(0, 5).join(', ')}${created.length > 5 ? '…' : ''}.`,
        entityType: 'Kpi',
        link: '/admin',
      });
    }
  }
  return { type: 'kpis', mode, total: rows.length, okCount: parsed.length, errors, applied };
}
