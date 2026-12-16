import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { quarterKey, isQuarterKey } from '@/lib/companies';
import { currentCompanyMap } from '@/lib/companyQueries';

export const dynamic = 'force-dynamic';

/** One brand with its employees in a quarter (default: now): everyone in a department of the brand. */
export const GET = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'companies.view');
  const company = await db.company.findUnique({ where: { id: params.id } });
  if (!company) throw new ApiError(404, 'Brand not found.');
  const qParam = req.nextUrl.searchParams.get('quarter') || '';
  const quarter = isQuarterKey(qParam) ? qParam : quarterKey(new Date());

  const map = await currentCompanyMap(quarter);
  const ids = [...map.entries()].filter(([, l]) => l.companyId === company.id).map(([pid]) => pid);
  const employees = ids.length
    ? await db.employeeProfile.findMany({
        where: { id: { in: ids } },
        select: { employeeId: true, fullName: true, position: true, isActive: true, department: { select: { name: true } } },
        orderBy: { fullName: 'asc' },
      })
    : [];
  return NextResponse.json({
    quarter,
    employees: employees.map((e) => ({
      employeeId: e.employeeId,
      fullName: e.fullName,
      position: e.position,
      department: e.department?.name ?? null,
      isActive: e.isActive,
    })),
  });
});

const patchSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  companyType: z.enum(['PARENT', 'SUBSIDIARY']).optional(),
  parentCompanyId: z.string().nullable().optional(),
  isActive: z.boolean().optional(),
  effectiveDate: z.string().optional(),
});

/**
 * Deletes a brand that has no financial records and no brands under it. Its
 * department links go with it, so those departments are left without a brand
 * (or fall back to the brand they had before). A brand with financial history
 * can only be deactivated.
 */
export const DELETE = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'companies.delete');
  const company = await db.company.findUnique({
    where: { id: params.id },
    include: { _count: { select: { finance: true, subsidiaries: true } } },
  });
  if (!company) throw new ApiError(404, 'Brand not found.');
  if (company._count.finance > 0) {
    throw new ApiError(
      409,
      `${company.name} has ${company._count.finance} month${company._count.finance === 1 ? '' : 's'} of Sales/EBITDA records. Deactivate it instead - financial history is kept.`,
      'BRAND_HAS_FINANCE'
    );
  }
  if (company._count.subsidiaries > 0) {
    throw new ApiError(
      409,
      `${company._count.subsidiaries} brand${company._count.subsidiaries === 1 ? ' sits' : 's sit'} under ${company.name}. Move ${company._count.subsidiaries === 1 ? 'it' : 'them'} to another group first.`,
      'BRAND_HAS_CHILDREN'
    );
  }
  const links = await db.departmentCompany.findMany({ where: { companyId: company.id }, select: { departmentId: true } });
  await db.$transaction(async (tx) => {
    await tx.departmentCompany.deleteMany({ where: { companyId: company.id } });
    await tx.company.delete({ where: { id: company.id } });
    await logAudit(tx, {
      userId: ctx.user.id,
      action: 'BRAND_DELETED',
      entityType: 'Company',
      entityId: company.id,
      oldValues: { code: company.code, name: company.name, companyType: company.companyType, departmentIds: [...new Set(links.map((l) => l.departmentId))] },
      ipAddress: ctx.ip,
      userAgent: ctx.ua,
    });
  });
  return NextResponse.json({ ok: true, name: company.name, departmentsUnlinked: new Set(links.map((l) => l.departmentId)).size });
});

/** Brands are edited or switched off here; DELETE above removes an unused one. */
export const PATCH = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'companies.manage');
  const body = patchSchema.parse(await req.json());
  const company = await db.company.findUnique({ where: { id: params.id } });
  if (!company) throw new ApiError(404, 'Brand not found.');

  const type = body.companyType ?? company.companyType;
  let parentCompanyId = body.parentCompanyId === undefined ? company.parentCompanyId : body.parentCompanyId;
  if (type === 'PARENT') parentCompanyId = null;
  if (parentCompanyId) {
    if (parentCompanyId === company.id) throw new ApiError(400, 'A brand cannot be its own group.');
    const parent = await db.company.findUnique({ where: { id: parentCompanyId } });
    if (!parent) throw new ApiError(400, 'Group not found.');
  }
  if (body.name) {
    const dup = await db.company.findFirst({ where: { name: body.name.trim(), NOT: { id: company.id } } });
    if (dup) throw new ApiError(409, 'Another brand already has this name.');
  }
  let effectiveDate: Date | undefined;
  if (body.effectiveDate) {
    effectiveDate = new Date(body.effectiveDate);
    if (Number.isNaN(effectiveDate.getTime())) throw new ApiError(400, 'The effective date is not valid.');
  }

  await db.company.update({
    where: { id: company.id },
    data: {
      name: body.name?.trim(),
      companyType: body.companyType,
      parentCompanyId,
      isActive: body.isActive,
      effectiveDate,
    },
  });
  await logAudit(db, {
    userId: ctx.user.id,
    action: body.isActive === false ? 'BRAND_DEACTIVATED' : body.isActive === true ? 'BRAND_ACTIVATED' : 'BRAND_UPDATED',
    entityType: 'Company',
    entityId: company.id,
    oldValues: { name: company.name, companyType: company.companyType, parentCompanyId: company.parentCompanyId, isActive: company.isActive },
    newValues: body,
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });
  return NextResponse.json({ ok: true });
});
