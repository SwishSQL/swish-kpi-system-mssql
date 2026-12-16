import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { isQuarterKey, quarterKey, setDepartmentBrand } from '@/lib/companies';
import { departmentBrandMap } from '@/lib/companyQueries';

export const dynamic = 'force-dynamic';

const putSchema = z.object({
  departmentIds: z.array(z.string()).max(500),
  // Defaults to the current quarter. A department's first brand also covers
  // the quarters before it, so this only matters when a department moves.
  effectiveQuarter: z.string().optional(),
});

/**
 * Sets which departments make up a brand from a quarter on. Listed departments
 * join this brand (moving out of any other); departments of this brand that are
 * not listed are left with no brand. Earlier quarters keep what they had.
 */
export const PUT = wrap(async (req: NextRequest, { params }: { params: { id: string } }) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'companies.manage');
  const body = putSchema.parse(await req.json());
  const brand = await db.company.findUnique({ where: { id: params.id } });
  if (!brand) throw new ApiError(404, 'Brand not found.');
  const quarter = (body.effectiveQuarter || quarterKey(new Date())).toUpperCase();
  if (!isQuarterKey(quarter)) throw new ApiError(400, 'Effective quarter must look like 2027-Q1.');

  const wanted = new Set(body.departmentIds);
  if (wanted.size && !brand.isActive) throw new ApiError(400, 'This brand is inactive: activate it before linking departments.');
  const found = await db.department.findMany({ where: { id: { in: [...wanted] } }, select: { id: true } });
  if (found.length !== wanted.size) throw new ApiError(400, 'One of those departments no longer exists.');

  const now = await departmentBrandMap(quarter);
  const current = new Set([...now].filter(([, b]) => b === brand.id).map(([d]) => d));
  const join = [...wanted].filter((d) => !current.has(d));
  const leave = [...current].filter((d) => !wanted.has(d));

  const changes: { departmentId: string; from: string | null; to: string | null }[] = [];
  await db.$transaction(async (tx) => {
    for (const departmentId of join) {
      const r = await setDepartmentBrand(tx, { departmentId, companyId: brand.id, effectiveQuarter: quarter, userId: ctx.user.id });
      if (r.changed) changes.push({ departmentId, from: r.previousCompanyId, to: brand.id });
    }
    for (const departmentId of leave) {
      const r = await setDepartmentBrand(tx, { departmentId, companyId: null, effectiveQuarter: quarter, userId: ctx.user.id });
      if (r.changed) changes.push({ departmentId, from: r.previousCompanyId, to: null });
    }
    if (changes.length) {
      await logAudit(tx, {
        userId: ctx.user.id,
        action: 'BRAND_DEPARTMENTS_CHANGED',
        entityType: 'Company',
        entityId: brand.id,
        newValues: { brand: brand.code, effectiveQuarter: quarter, changes },
        ipAddress: ctx.ip,
        userAgent: ctx.ua,
      });
    }
  });

  return NextResponse.json({ ok: true, quarter, joined: join.length, left: leave.length });
});
