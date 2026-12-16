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

/** The quarter n quarters before (negative) or after "2027-Q1". */
export function shiftQuarter(q: string, by: number): string {
  const m = /^(\d{4})-Q([1-4])$/.exec(q);
  if (!m) return q;
  const n = Number(m[1]) * 4 + Number(m[2]) - 1 + by;
  return `${Math.floor(n / 4)}-Q${(n % 4) + 1}`;
}

/** First day of a quarter, UTC. */
export function quarterStart(q: string): Date {
  const m = /^(\d{4})-Q([1-4])$/.exec(q);
  if (!m) throw new Error(`Not a quarter: ${q}`);
  return new Date(Date.UTC(Number(m[1]), (Number(m[2]) - 1) * 3, 1));
}

export interface CompanyLink {
  companyId: string | null;
  effectiveQuarter: string;
}

/** The latest link that starts on or before a quarter, or null when none has started yet. */
export function companyAt<T extends CompanyLink>(links: T[], quarter: string): T | null {
  let best: T | null = null;
  for (const l of links) {
    if (l.effectiveQuarter <= quarter && (!best || l.effectiveQuarter > best.effectiveQuarter)) best = l;
  }
  return best;
}

/**
 * The brand of a department in a quarter (brands are stored as companies).
 * The latest link that starts on or before the quarter; before a department's
 * first link, that first link - when a department is first given a brand it
 * has always been in it, so past quarters get it too. Returns the brand id, or
 * null for "no brand" (never linked, or unlinked from that quarter on).
 */
export function brandAt(links: CompanyLink[], quarter: string): string | null {
  const at = companyAt(links, quarter);
  if (at) return at.companyId;
  let first: CompanyLink | null = null;
  for (const l of links) if (!first || l.effectiveQuarter < first.effectiveQuarter) first = l;
  return first?.companyId ?? null;
}

/**
 * Records "this department is in this brand (null = no brand) from this
 * quarter". A second change for the same quarter replaces that quarter's row (a
 * correction); every other quarter's row is left alone, which keeps history.
 */
export async function setDepartmentBrand(
  tx: Prisma.TransactionClient,
  args: { departmentId: string; companyId: string | null; effectiveQuarter: string; userId: string | null; note?: string }
) {
  const all = await tx.departmentCompany.findMany({ where: { departmentId: args.departmentId } });
  const previousCompanyId = brandAt(all, args.effectiveQuarter);
  const existing = all.find((l) => l.effectiveQuarter === args.effectiveQuarter);
  if (existing) {
    if (existing.companyId === args.companyId) return { changed: false, previousCompanyId };
    await tx.departmentCompany.update({
      where: { id: existing.id },
      data: { companyId: args.companyId, changedByUserId: args.userId, note: args.note ?? '' },
    });
    return { changed: true, previousCompanyId };
  }
  if (previousCompanyId === args.companyId) return { changed: false, previousCompanyId };
  await tx.departmentCompany.create({
    data: {
      departmentId: args.departmentId,
      companyId: args.companyId,
      effectiveQuarter: args.effectiveQuarter,
      changedByUserId: args.userId,
      note: args.note ?? '',
    },
  });
  return { changed: true, previousCompanyId };
}
