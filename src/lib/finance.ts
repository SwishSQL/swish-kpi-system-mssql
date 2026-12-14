/**
 * Monthly company financials -> quarterly achievement percentages.
 *
 * Rules (from the specification):
 *   - achievement % = actual / target x 100; no result when the target is
 *     missing, zero or negative, or the actual is missing;
 *   - only PUBLISHED months count;
 *   - a quarter is Sum(published actuals) / Sum(their matching targets), never
 *     an average of monthly percentages;
 *   - 3 published months = Final, 1-2 = Provisional, 0 = nothing to show.
 */

export type FinanceStatus = 'DRAFT' | 'SUBMITTED' | 'PUBLISHED' | 'REJECTED';

export interface FinanceMonth {
  month: string;
  status: string;
  salesTarget: number | null;
  salesActual: number | null;
  ebitdaTarget: number | null;
  ebitdaActual: number | null;
}

export function ratio(actual: number | null | undefined, target: number | null | undefined): number | null {
  if (actual == null || target == null || !Number.isFinite(actual) || !Number.isFinite(target) || target <= 0) return null;
  return Math.round((actual / target) * 10000) / 100;
}

/** "2026-Q4" -> ["2026-10","2026-11","2026-12"] */
export function monthsOfQuarter(quarter: string): string[] {
  const m = /^(\d{4})-Q([1-4])$/.exec(quarter);
  if (!m) return [];
  const start = (Number(m[2]) - 1) * 3 + 1;
  return [0, 1, 2].map((i) => `${m[1]}-${String(start + i).padStart(2, '0')}`);
}

export function quarterOfMonth(month: string): string {
  return `${month.slice(0, 4)}-Q${Math.ceil(Number(month.slice(5, 7)) / 3)}`;
}

export interface QuarterResult {
  salesPct: number | null;
  ebitdaPct: number | null;
  publishedMonths: number;
  /** NONE | PROVISIONAL | FINAL */
  state: 'NONE' | 'PROVISIONAL' | 'FINAL';
}

export function quarterResult(rows: FinanceMonth[], quarter: string): QuarterResult {
  const months = new Set(monthsOfQuarter(quarter));
  const pub = rows.filter((r) => months.has(r.month) && r.status === 'PUBLISHED');
  const sum = (k: 'salesTarget' | 'salesActual' | 'ebitdaTarget' | 'ebitdaActual') =>
    pub.reduce((s, r) => s + (r[k] ?? 0), 0);
  // A metric only counts months where both its actual and target exist.
  const pair = (a: 'salesActual' | 'ebitdaActual', t: 'salesTarget' | 'ebitdaTarget') => {
    const ok = pub.filter((r) => r[a] != null && r[t] != null);
    if (!ok.length) return null;
    return ratio(ok.reduce((s, r) => s + (r[a] as number), 0), ok.reduce((s, r) => s + (r[t] as number), 0));
  };
  void sum;
  return {
    salesPct: pair('salesActual', 'salesTarget'),
    ebitdaPct: pair('ebitdaActual', 'ebitdaTarget'),
    publishedMonths: pub.length,
    state: pub.length === 0 ? 'NONE' : pub.length >= 3 ? 'FINAL' : 'PROVISIONAL',
  };
}

export interface FinanceInput {
  salesTarget: number | null;
  salesActual: number | null;
  ebitdaTarget: number | null;
  ebitdaActual: number | null;
  evidence: string;
}

/** Problems that stop a record from being submitted. Drafts may be partial. */
export function submitProblems(r: FinanceInput): string[] {
  const out: string[] = [];
  if (!(r.salesTarget != null && r.salesTarget > 0)) out.push('Sales target must be above zero.');
  if (!(r.ebitdaTarget != null && r.ebitdaTarget > 0)) {
    out.push('EBITDA target must be above zero (a zero or negative target needs an approved alternative scoring rule).');
  }
  if (r.salesActual == null) out.push('Sales actual is required.');
  if (r.ebitdaActual == null) out.push('EBITDA actual is required.');
  if (!r.evidence.trim()) out.push('A supporting report reference is required.');
  return out;
}

/** Problems that apply even to a draft. */
export function draftProblems(r: Omit<FinanceInput, 'evidence'>): string[] {
  const out: string[] = [];
  for (const k of ['salesTarget', 'salesActual', 'ebitdaTarget', 'ebitdaActual'] as const) {
    const v = r[k];
    if (v != null && !Number.isFinite(v)) out.push(`${k} is not a number.`);
  }
  if (r.salesTarget != null && r.salesTarget < 0) out.push('Sales target cannot be negative.');
  if (r.salesActual != null && r.salesActual < 0) out.push('Sales actual cannot be negative.');
  return out;
}
