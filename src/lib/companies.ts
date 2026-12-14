import type { Prisma } from '@prisma/client';

/** The three strategic pillars. Stored as the code, shown with the label. */
export const PILLARS = [
  { code: 'GROW_PROFITABILITY', label: 'Grow Profitability' },
  { code: 'OPERATING_SYSTEM_MATURITY', label: 'Operating System Maturity' },
  { code: 'CUSTOMER_EXPERIENCE', label: 'Customer Experience' },
] as const;

export type PillarCode = (typeof PILLARS)[number]['code'];

export const PILLAR_CODES: string[] = PILLARS.map((p) => p.code);

export function pillarLabel(code: string | null | undefined): string {
  return PILLARS.find((p) => p.code === code)?.label ?? 'Not classified';
}

/** Accepts the code or the label, any case; null when it is neither. */
export function parsePillar(v: string | null | undefined): PillarCode | null {
  if (!v) return null;
  const t = v.trim().toLowerCase().replace(/[\s_-]+/g, ' ');
  const hit = PILLARS.find((p) => p.code.toLowerCase().replace(/_/g, ' ') === t || p.label.toLowerCase() === t);
  return hit ? hit.code : null;
}

/** "2027-Q1" for a date (UTC). */
export function quarterKey(d: Date): string {
  return `${d.getUTCFullYear()}-Q${Math.floor(d.getUTCMonth() / 3) + 1}`;
}

export function isQuarterKey(v: string): boolean {
  return /^\d{4}-Q[1-4]$/.test(v);
}

/** "2027-Q1" -> "Q1 2027" */
export function quarterLabel(q: string): string {
  const m = /^(\d{4})-Q([1-4])$/.exec(q);
  return m ? `Q${m[2]} ${m[1]}` : q;
}

/** First day of a quarter, UTC. */
export function quarterStart(q: string): Date {
  const m = /^(\d{4})-Q([1-4])$/.exec(q);
  if (!m) throw new Error(`Not a quarter: ${q}`);
  return new Date(Date.UTC(Number(m[1]), (Number(m[2]) - 1) * 3, 1));
}

export interface CompanyLink {
  companyId: string;
  effectiveQuarter: string;
}

/**
 * The company an employee belongs to in a quarter: the latest assignment that
 * starts on or before it. Null when none has started yet - such an employee is
 * "Company Not Assigned", never defaulted to the group.
 */
export function companyAt<T extends CompanyLink>(links: T[], quarter: string): T | null {
  let best: T | null = null;
  for (const l of links) {
    if (l.effectiveQuarter <= quarter && (!best || l.effectiveQuarter > best.effectiveQuarter)) best = l;
  }
  return best;
}

/**
 * Records "this employee is in this company from this quarter". A second change
 * for the same quarter replaces that quarter's row (a correction); every other
 * quarter's row is left alone, which is what keeps history intact.
 */
export async function assignCompany(
  tx: Prisma.TransactionClient,
  args: { employeeProfileId: string; companyId: string; effectiveQuarter: string; userId: string | null; note?: string }
) {
  const existing = await tx.employeeCompany.findUnique({
    where: { employeeProfileId_effectiveQuarter: { employeeProfileId: args.employeeProfileId, effectiveQuarter: args.effectiveQuarter } },
  });
  if (existing) {
    if (existing.companyId === args.companyId) return { changed: false, previousCompanyId: existing.companyId };
    await tx.employeeCompany.update({
      where: { id: existing.id },
      data: { companyId: args.companyId, changedByUserId: args.userId, note: args.note ?? '' },
    });
    return { changed: true, previousCompanyId: existing.companyId };
  }
  const all = await tx.employeeCompany.findMany({ where: { employeeProfileId: args.employeeProfileId } });
  const prev = companyAt(all, args.effectiveQuarter);
  await tx.employeeCompany.create({
    data: {
      employeeProfileId: args.employeeProfileId,
      companyId: args.companyId,
      effectiveQuarter: args.effectiveQuarter,
      changedByUserId: args.userId,
      note: args.note ?? '',
    },
  });
  return { changed: !prev || prev.companyId !== args.companyId, previousCompanyId: prev?.companyId ?? null };
}
