import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { quarterKey, isQuarterKey } from '@/lib/companies';
import { currentCompanyMap } from '@/lib/companyQueries';

export const dynamic = 'force-dynamic';

/** One company with the employees linked to it in a quarter (default: now). */
export const GET = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'companies.view');
  const company = await db.company.findUnique({ where: { id: params.id } });
  if (!company) throw new ApiError(404, 'Company not found.');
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

/** Companies are never deleted - only edited or switched off. */
export const PATCH = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'companies.manage');
  const body = patchSchema.parse(await req.json());
  const company = await db.company.findUnique({ where: { id: params.id } });
  if (!company) throw new ApiError(404, 'Company not found.');

  const type = body.companyType ?? company.companyType;
  let parentCompanyId = body.parentCompanyId === undefined ? company.parentCompanyId : body.parentCompanyId;
  if (type === 'PARENT') parentCompanyId = null;
  if (parentCompanyId) {
    if (parentCompanyId === company.id) throw new ApiError(400, 'A company cannot be its own parent.');
    const parent = await db.company.findUnique({ where: { id: parentCompanyId } });
    if (!parent) throw new ApiError(400, 'Parent company not found.');
  }
  if (body.name) {
    const dup = await db.company.findFirst({ where: { name: body.name.trim(), NOT: { id: company.id } } });
    if (dup) throw new ApiError(409, 'Another company already has this name.');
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
    action: body.isActive === false ? 'COMPANY_DEACTIVATED' : body.isActive === true ? 'COMPANY_ACTIVATED' : 'COMPANY_UPDATED',
    entityType: 'Company',
    entityId: company.id,
    oldValues: { name: company.name, companyType: company.companyType, parentCompanyId: company.parentCompanyId, isActive: company.isActive },
    newValues: body,
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });
  return NextResponse.json({ ok: true });
});
