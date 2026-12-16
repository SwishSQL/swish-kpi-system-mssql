import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { isQuarterKey, quarterKey, setDepartmentBrand } from '@/lib/companies';

export const dynamic = 'force-dynamic';

const patchSchema = z.object({
  code: z.string().min(1).max(30).optional(),
  name: z.string().min(1).max(200).optional(),
  departmentManagerEmployeeId: z.string().max(50).nullable().optional(),
  isActive: z.boolean().optional(),
  // Brand (company id; null = no brand) from brandEffectiveQuarter, default the
  // current quarter. Earlier quarters keep the brand they had. Needs companies.manage.
  companyId: z.string().nullable().optional(),
  brandEffectiveQuarter: z.string().optional(),
});

/**
 * Deletes a department that nothing hangs off: no employees (active or not) and
 * no KPIs in the library. Otherwise the answer says what to move first, and
 * Deactivate stays the way to retire it with its history.
 */
export const DELETE = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'departments.delete');
  const dept = await db.department.findUnique({
    where: { id: params.id },
    include: { _count: { select: { employees: true, kpis: true } } },
  });
  if (!dept) throw new ApiError(404, 'Department not found.');
  const { employees, kpis } = dept._count;
  if (employees > 0 || kpis > 0) {
    const parts = [
      employees > 0 ? `${employees} employee${employees === 1 ? '' : 's'} (active or not)` : '',
      kpis > 0 ? `${kpis} KPI${kpis === 1 ? '' : 's'} in the library` : '',
    ].filter(Boolean);
    throw new ApiError(
      409,
      `${dept.name} still has ${parts.join(' and ')}. Move ${employees > 0 ? 'the employees to another department under Users' : ''}${employees > 0 && kpis > 0 ? ' and ' : ''}${kpis > 0 ? 'the KPIs to another responsible department in the KPI Library' : ''} first, or Deactivate the department to retire it with its history.`,
      'DEPARTMENT_IN_USE'
    );
  }
  await db.$transaction(async (tx) => {
    await tx.departmentCompany.deleteMany({ where: { departmentId: dept.id } });
    await tx.submissionReminder.deleteMany({ where: { departmentId: dept.id } });
    await tx.department.delete({ where: { id: dept.id } });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'DEPARTMENT_DELETED',
      entityType: 'Department',
      entityId: dept.id,
      oldValues: { code: dept.code, name: dept.name, departmentManagerEmployeeId: dept.departmentManagerEmployeeId, isActive: dept.isActive },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });
  return NextResponse.json({ ok: true, name: dept.name });
});

export const PATCH = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  const body = patchSchema.parse(await req.json());
  const brandOnly =
    body.companyId !== undefined && Object.keys(body).every((k) => k === 'companyId' || k === 'brandEffectiveQuarter');
  // Brand managers may move a department between brands without being able to
  // edit the department itself.
  if (!brandOnly) requirePerm(ctx, 'departments.manage');
  const brandQuarter = (body.brandEffectiveQuarter || quarterKey(new Date())).toUpperCase();
  if (body.companyId !== undefined) {
    requirePerm(ctx, 'companies.manage');
    if (!isQuarterKey(brandQuarter)) throw new ApiError(400, 'Effective quarter must look like 2027-Q1.');
    if (body.companyId) {
      const brand = await db.company.findFirst({ where: { id: body.companyId, isActive: true } });
      if (!brand) throw new ApiError(400, 'Pick an active brand.');
    }
  }

  const dept = await db.department.findUnique({ where: { id: params.id } });
  if (!dept) throw new ApiError(404, 'Department not found.');

  if (body.departmentManagerEmployeeId) {
    const mgr = await db.employeeProfile.findUnique({
      where: { employeeId: body.departmentManagerEmployeeId },
    });
    if (!mgr) throw new ApiError(400, 'Department manager employee not found.');
  }

  // Code and name are both unique, so a clash is answered in words rather than
  // as a raw constraint failure.
  const code = body.code?.trim();
  const name = body.name?.trim();
  if (code && code !== dept.code) {
    const clash = await db.department.findUnique({ where: { code } });
    if (clash) throw new ApiError(409, `Another department already uses the code "${code}".`);
  }
  if (name && name !== dept.name) {
    const clash = await db.department.findUnique({ where: { name } });
    if (clash) throw new ApiError(409, `Another department is already called "${name}".`);
  }

  await db.$transaction(async (tx) => {
    await tx.department.update({
      where: { id: dept.id },
      data: {
        code: body.code?.trim(),
        name: body.name?.trim(),
        departmentManagerEmployeeId:
          body.departmentManagerEmployeeId === undefined ? undefined : body.departmentManagerEmployeeId,
        isActive: body.isActive,
      },
    });
    if (body.companyId !== undefined) {
      const r = await setDepartmentBrand(tx, { departmentId: dept.id, companyId: body.companyId, effectiveQuarter: brandQuarter, userId: ctx.user.id });
      if (r.changed) {
        await logAudit(tx, {
          userId: ctx.user.id,
          action: 'DEPARTMENT_BRAND_CHANGED',
          entityType: 'Department',
          entityId: dept.id,
          oldValues: { companyId: r.previousCompanyId },
          newValues: { companyId: body.companyId, effectiveQuarter: brandQuarter, department: dept.name },
          ipAddress: ctx.ip,
          userAgent: ctx.ua,
        });
      }
      if (brandOnly) return;
    }
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'DEPARTMENT_UPDATED',
      entityType: 'Department',
      entityId: dept.id,
      oldValues: {
        code: dept.code,
        name: dept.name,
        departmentManagerEmployeeId: dept.departmentManagerEmployeeId,
        isActive: dept.isActive,
      },
      newValues: body,
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });

  return NextResponse.json({ ok: true });
});
