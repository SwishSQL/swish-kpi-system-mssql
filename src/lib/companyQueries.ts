import { db } from '@/lib/db';
import { companyAt } from '@/lib/companies';

/** The company of every employee that has one in a quarter, keyed by employee profile id. */
export async function currentCompanyMap(quarter: string) {
  const links = await db.employeeCompany.findMany({
    select: { employeeProfileId: true, companyId: true, effectiveQuarter: true },
  });
  const byEmployee = new Map<string, { companyId: string; effectiveQuarter: string }[]>();
  for (const l of links) {
    const list = byEmployee.get(l.employeeProfileId) ?? [];
    list.push(l);
    byEmployee.set(l.employeeProfileId, list);
  }
  const out = new Map<string, { companyId: string; effectiveQuarter: string }>();
  for (const [pid, list] of byEmployee) {
    const at = companyAt(list, quarter);
    if (at) out.set(pid, at);
  }
  return out;
}
