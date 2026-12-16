import { db } from '@/lib/db';
import { brandAt, type CompanyLink } from '@/lib/companies';

/** Every department's brand history, keyed by department id. */
export async function departmentBrandLinks() {
  const links = await db.departmentCompany.findMany({
    select: { departmentId: true, companyId: true, effectiveQuarter: true },
  });
  const byDept = new Map<string, CompanyLink[]>();
  for (const l of links) {
    const list = byDept.get(l.departmentId) ?? [];
    list.push(l);
    byDept.set(l.departmentId, list);
  }
  return byDept;
}

/** The brand of every department that has one in a quarter: department id -> brand id. */
export async function departmentBrandMap(quarter: string) {
  const out = new Map<string, string>();
  for (const [deptId, list] of await departmentBrandLinks()) {
    const brand = brandAt(list, quarter);
    if (brand) out.set(deptId, brand);
  }
  return out;
}

/**
 * The brand of every employee whose department has one in a quarter, keyed by
 * employee profile id. An employee's brand is always their department's: there
 * is no per-employee setting.
 */
export async function currentCompanyMap(quarter: string, profileIds?: string[]) {
  const [deptBrand, profiles] = await Promise.all([
    departmentBrandMap(quarter),
    db.employeeProfile.findMany({
      // SQL Server takes at most 2100 parameters, so a long list reads everyone.
      where: { departmentId: { not: null }, ...(profileIds && profileIds.length <= 1500 ? { id: { in: profileIds } } : {}) },
      select: { id: true, departmentId: true },
    }),
  ]);
  const out = new Map<string, { companyId: string }>();
  for (const p of profiles) {
    const brand = p.departmentId ? deptBrand.get(p.departmentId) : undefined;
    if (brand) out.set(p.id, { companyId: brand });
  }
  return out;
}
