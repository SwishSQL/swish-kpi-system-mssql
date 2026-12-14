import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { db } from '@/lib/db';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { assignCompany, isQuarterKey } from '@/lib/companies';

export const dynamic = 'force-dynamic';

const schema = z.object({
  employeeIds: z.array(z.string().min(1)).min(1).max(1000),
  companyId: z.string().min(1),
  effectiveQuarter: z.string(),
  note: z.string().max(500).optional(),
});

/**
 * Puts employees in a company from a quarter: a first assignment, or a
 * transfer. Earlier quarters keep the company they had, so history is never
 * rewritten. Unknown employee ids are reported, not guessed at.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'companies.manage');
  const body = schema.parse(await req.json());
  if (!isQuarterKey(body.effectiveQuarter)) throw new ApiError(400, 'The effective quarter must look like 2027-Q1.');
  const company = await db.company.findUnique({ where: { id: body.companyId } });
  if (!company) throw new ApiError(404, 'Company not found.');
  if (!company.isActive) throw new ApiError(409, `${company.name} is inactive, so employees cannot be assigned to it.`);

  const ids = [...new Set(body.employeeIds.map((x) => x.trim()))];
  const profiles = await db.employeeProfile.findMany({ where: { employeeId: { in: ids } }, select: { id: true, employeeId: true } });
  const byEmp = new Map(profiles.map((p) => [p.employeeId, p.id]));
  const unknown = ids.filter((i) => !byEmp.has(i));

  let changed = 0;
  let unchanged = 0;
  await db.$transaction(async (tx) => {
    for (const empId of ids) {
      const pid = byEmp.get(empId);
      if (!pid) continue;
      const res = await assignCompany(tx, {
        employeeProfileId: pid,
        companyId: company.id,
        effectiveQuarter: body.effectiveQuarter,
        userId: ctx.user.id,
        note: body.note,
      });
      if (res.changed) {
        changed++;
        await logAudit(tx, {
          userId: ctx.user.id,
          action: 'EMPLOYEE_COMPANY_CHANGED',
          entityType: 'EmployeeProfile',
          entityId: pid,
          oldValues: { companyId: res.previousCompanyId },
          newValues: { companyId: company.id, companyCode: company.code, effectiveQuarter: body.effectiveQuarter, employeeId: empId },
          ipAddress: ctx.ip,
          userAgent: ctx.ua,
        });
      } else unchanged++;
    }
  });
  return NextResponse.json({ ok: true, changed, unchanged, unknown });
});
