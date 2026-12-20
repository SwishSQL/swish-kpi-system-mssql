/**
 * Scorecard policy: the one calculation behind the employee Scorecard, the
 * department roster, the performance export, the Rewards & Tiers register and
 * the rewards export. Pure functions only - no database, no rounding of the
 * stored inputs - so every screen and file shows exactly the same numbers.
 *
 * Quarter component achievements (business rule, Dec 2026):
 *   KPI    = mean of the APPROVED monthly KPI scores
 *   Sales  = mean of the PUBLISHED monthly Sales achievement %
 *   EBITDA = mean of the PUBLISHED monthly EBITDA achievement %
 * Each month counts equally; a missing / unpublished month is left out (never
 * zero) and makes the component provisional; a real published 0% counts.
 * Sales and EBITDA are not capped at 100%.
 *
 * Total = sum(achievement x weight / 100) over the components the person's
 * Performance Profile makes applicable. A component below its threshold fails
 * on its own - it does not zero its contribution or fail anything else.
 */

export type PerformanceProfileCode = 'FINANCIAL_KPI' | 'KPI_ONLY';
export const PROFILE_CODES: PerformanceProfileCode[] = ['FINANCIAL_KPI', 'KPI_ONLY'];
export const PROFILE_LABEL: Record<PerformanceProfileCode, string> = {
  FINANCIAL_KPI: 'Financial + KPI',
  KPI_ONLY: 'KPI Only',
};
export function isProfileCode(v: unknown): v is PerformanceProfileCode {
  return v === 'FINANCIAL_KPI' || v === 'KPI_ONLY';
}

export type ComponentKey = 'KPI' | 'SALES' | 'EBITDA';
export const COMPONENT_LABEL: Record<ComponentKey, string> = { KPI: 'KPI', SALES: 'Sales', EBITDA: 'EBITDA' };

export interface ComponentSetting {
  weight: number;
  threshold: number;
}

export interface ScorecardSettings {
  profile: PerformanceProfileCode;
  /** null = the business baseline (nothing saved yet). */
  effectiveQuarter: string | null;
  source: 'BASELINE' | 'SAVED';
  kpi: ComponentSetting;
  /** null = not applicable to this profile. */
  sales: ComponentSetting | null;
  ebitda: ComponentSetting | null;
  note?: string;
}

/** The business-provided baseline (master prompt, section 5A). */
export const BASELINE_SETTINGS: Record<PerformanceProfileCode, ScorecardSettings> = {
  FINANCIAL_KPI: {
    profile: 'FINANCIAL_KPI',
    effectiveQuarter: null,
    source: 'BASELINE',
    kpi: { weight: 5, threshold: 85 },
    sales: { weight: 60, threshold: 97 },
    ebitda: { weight: 35, threshold: 90 },
  },
  KPI_ONLY: {
    profile: 'KPI_ONLY',
    effectiveQuarter: null,
    source: 'BASELINE',
    kpi: { weight: 100, threshold: 85 },
    sales: null,
    ebitda: null,
  },
};

export interface SavedSettingRow {
  profile: string;
  effectiveQuarter: string;
  kpiWeight: number;
  salesWeight: number | null;
  ebitdaWeight: number | null;
  kpiThreshold: number;
  salesThreshold: number | null;
  ebitdaThreshold: number | null;
  note?: string | null;
}

export function settingsFromRow(r: SavedSettingRow): ScorecardSettings {
  const profile = r.profile as PerformanceProfileCode;
  const fin = profile === 'FINANCIAL_KPI';
  return {
    profile,
    effectiveQuarter: r.effectiveQuarter,
    source: 'SAVED',
    kpi: { weight: r.kpiWeight, threshold: r.kpiThreshold },
    sales: fin && r.salesWeight != null && r.salesThreshold != null ? { weight: r.salesWeight, threshold: r.salesThreshold } : null,
    ebitda: fin && r.ebitdaWeight != null && r.ebitdaThreshold != null ? { weight: r.ebitdaWeight, threshold: r.ebitdaThreshold } : null,
    note: r.note ?? '',
  };
}

/** Settings in force for a profile in a quarter: latest saved row not after it, else the baseline. */
export function settingsAt(rows: SavedSettingRow[], profile: PerformanceProfileCode, quarter: string): ScorecardSettings {
  let best: SavedSettingRow | null = null;
  for (const r of rows) {
    if (r.profile !== profile || r.effectiveQuarter > quarter) continue;
    if (!best || r.effectiveQuarter > best.effectiveQuarter) best = r;
  }
  return best ? settingsFromRow(best) : BASELINE_SETTINGS[profile];
}

export interface SettingsInput {
  profile: string;
  effectiveQuarter: string;
  kpiWeight: unknown;
  kpiThreshold: unknown;
  salesWeight?: unknown;
  salesThreshold?: unknown;
  ebitdaWeight?: unknown;
  ebitdaThreshold?: unknown;
}

export const QUARTER_RE = /^\d{4}-Q[1-4]$/;

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = typeof v === 'number' ? v : Number(String(v).trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * Validates a settings proposal. Every applicable weight and threshold must be
 * a finite number 0-100 and the applicable weights must total exactly 100.
 * Returns the problems (empty = valid) and the parsed values.
 */
export function validateSettings(input: SettingsInput): { errors: string[]; value: SavedSettingRow | null } {
  const errors: string[] = [];
  if (!isProfileCode(input.profile)) errors.push('Choose a profile: Financial + KPI or KPI Only.');
  if (!QUARTER_RE.test(String(input.effectiveQuarter ?? ''))) errors.push('Effective quarter must look like 2027-Q1.');
  const fin = input.profile === 'FINANCIAL_KPI';
  const fields: [string, unknown, boolean][] = [
    ['KPI weight', input.kpiWeight, true],
    ['KPI threshold', input.kpiThreshold, true],
    ['Sales weight', input.salesWeight, fin],
    ['Sales threshold', input.salesThreshold, fin],
    ['EBITDA weight', input.ebitdaWeight, fin],
    ['EBITDA threshold', input.ebitdaThreshold, fin],
  ];
  const parsed: Record<string, number | null> = {};
  for (const [label, raw, needed] of fields) {
    const n = num(raw);
    parsed[label] = needed ? n : null;
    if (!needed) continue;
    if (n === null) errors.push(`${label} is required and must be a number.`);
    else if (n < 0 || n > 100) errors.push(`${label} must be between 0% and 100%.`);
  }
  const weights = fin
    ? [parsed['KPI weight'], parsed['Sales weight'], parsed['EBITDA weight']]
    : [parsed['KPI weight']];
  if (weights.every((w) => w !== null)) {
    const total = weights.reduce((s: number, w) => s + (w as number), 0);
    if (Math.abs(total - 100) > 1e-9) errors.push(`Weights must total exactly 100% (now ${fmt(total)}%).`);
  }
  if (errors.length) return { errors, value: null };
  return {
    errors,
    value: {
      profile: input.profile,
      effectiveQuarter: String(input.effectiveQuarter),
      kpiWeight: parsed['KPI weight']!,
      kpiThreshold: parsed['KPI threshold']!,
      salesWeight: fin ? parsed['Sales weight'] : null,
      salesThreshold: fin ? parsed['Sales threshold'] : null,
      ebitdaWeight: fin ? parsed['EBITDA weight'] : null,
      ebitdaThreshold: fin ? parsed['EBITDA threshold'] : null,
    },
  };
}

function fmt(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(2);
}

/** Arithmetic mean, unrounded; null for no values. */
export function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((s, v) => s + v, 0) / values.length;
}

/** Removes floating-point noise (105.71000000000001 -> 105.71) without rounding real precision away. */
export function clean(n: number): number {
  return Math.round(n * 1e9) / 1e9;
}

// ---------------------------------------------------------------------------
// Components

/** One month of a component: a value when approved/published, else why not. */
export interface ComponentMonth {
  month: string;
  /** Achievement % when it counts (approved KPI month / published financial month). */
  value: number | null;
  /** APPROVED / PUBLISHED = counts; PENDING / UNPUBLISHED / NONE / INVALID = does not. */
  state: 'APPROVED' | 'PUBLISHED' | 'PENDING' | 'UNPUBLISHED' | 'NONE' | 'INVALID' | 'NOT_APPLICABLE';
}

export type ComponentState = 'COMPLETE' | 'PROVISIONAL' | 'UNAVAILABLE' | 'NA';

export interface ComponentInput {
  key: ComponentKey;
  months: ComponentMonth[];
  /** How many months the quarter needs for this component to be complete. */
  required: number;
  /** Why it is unavailable when no month counts (shown to people). */
  unavailableReason?: string;
}

export interface ComponentResult {
  key: ComponentKey;
  label: string;
  achievement: number | null;
  state: ComponentState;
  coverage: { counted: number; required: number };
  weight: number | null;
  threshold: number | null;
  outcome: 'PASSED' | 'FAILED' | 'UNAVAILABLE' | 'NA';
  contribution: number | null;
  months: ComponentMonth[];
  note?: string;
}

export function componentAchievement(c: ComponentInput): { achievement: number | null; state: ComponentState; counted: number } {
  const vals = c.months.filter((m) => (m.state === 'APPROVED' || m.state === 'PUBLISHED') && m.value !== null).map((m) => m.value as number);
  const achievement = mean(vals);
  if (achievement === null) return { achievement: null, state: 'UNAVAILABLE', counted: 0 };
  const complete = c.required > 0 && vals.length >= c.required;
  return { achievement: clean(achievement), state: complete ? 'COMPLETE' : 'PROVISIONAL', counted: vals.length };
}

export type TotalState = 'FINAL' | 'PROVISIONAL' | 'UNAVAILABLE' | 'PROFILE_NOT_SET';

export interface ScorecardResult {
  profile: PerformanceProfileCode | null;
  settings: ScorecardSettings | null;
  components: ComponentResult[];
  /** Weighted total, unrounded. Present only when every applicable component has an achievement. */
  total: number | null;
  totalState: TotalState;
  totalWeight: number | null;
  failedComponents: ComponentKey[];
}

/**
 * The scorecard of one person for one quarter.
 *  - profile null: components are shown, no total (the profile is not set).
 *  - KPI_ONLY: Sales/EBITDA are N/A (never zero), total = KPI x 100%.
 *  - The total exists once every applicable component has an achievement;
 *    it is FINAL only when every applicable component is COMPLETE.
 */
export function computeScorecard(
  profile: PerformanceProfileCode | null,
  settings: ScorecardSettings | null,
  inputs: ComponentInput[]
): ScorecardResult {
  const components: ComponentResult[] = inputs.map((c) => {
    const setting =
      settings == null ? undefined : c.key === 'KPI' ? settings.kpi : c.key === 'SALES' ? settings.sales : settings.ebitda;
    const notApplicable = profile !== null && setting === null;
    const a = componentAchievement(c);
    if (notApplicable) {
      return {
        key: c.key, label: COMPONENT_LABEL[c.key], achievement: null, state: 'NA',
        coverage: { counted: 0, required: 0 }, weight: null, threshold: null, outcome: 'NA', contribution: null,
        months: c.months.map((m) => ({ ...m, value: null, state: 'NOT_APPLICABLE' as const })),
        note: 'Not applicable to the KPI Only profile',
      };
    }
    const weight = setting ? setting.weight : null;
    const threshold = setting ? setting.threshold : null;
    const outcome: ComponentResult['outcome'] =
      a.achievement === null || threshold === null ? 'UNAVAILABLE' : a.achievement >= threshold ? 'PASSED' : 'FAILED';
    return {
      key: c.key,
      label: COMPONENT_LABEL[c.key],
      achievement: a.achievement,
      state: a.state,
      coverage: { counted: a.counted, required: c.required },
      weight,
      threshold,
      outcome,
      contribution: a.achievement !== null && weight !== null ? clean((a.achievement * weight) / 100) : null,
      months: c.months,
      note: a.achievement === null ? c.unavailableReason : undefined,
    };
  });

  const failedComponents = components.filter((c) => c.outcome === 'FAILED').map((c) => c.key);
  if (profile === null || settings === null) {
    return { profile, settings, components, total: null, totalState: 'PROFILE_NOT_SET', totalWeight: null, failedComponents };
  }
  const applicable = components.filter((c) => c.state !== 'NA');
  const totalWeight = clean(applicable.reduce((s, c) => s + (c.weight ?? 0), 0));
  if (applicable.some((c) => c.contribution === null) || Math.abs(totalWeight - 100) > 1e-9) {
    return { profile, settings, components, total: null, totalState: 'UNAVAILABLE', totalWeight, failedComponents };
  }
  const total = clean(applicable.reduce((s, c) => s + (c.contribution as number), 0));
  const final = applicable.every((c) => c.state === 'COMPLETE');
  return { profile, settings, components, total, totalState: final ? 'FINAL' : 'PROVISIONAL', totalWeight, failedComponents };
}

/** A short status for one row (roster / exports): incomplete, unavailable or failed components. */
export function statusText(r: ScorecardResult): string {
  if (r.totalState === 'PROFILE_NOT_SET') return 'Profile not set';
  const parts: string[] = [];
  if (r.totalState === 'UNAVAILABLE') {
    const missing = r.components.filter((c) => c.state === 'UNAVAILABLE').map((c) => c.label);
    parts.push(missing.length ? `Unavailable: ${missing.join(', ')}` : 'Unavailable');
  } else if (r.totalState === 'PROVISIONAL') {
    const prov = r.components.filter((c) => c.state === 'PROVISIONAL').map((c) => `${c.label} ${c.coverage.counted}/${c.coverage.required}`);
    parts.push(`Provisional (${prov.join(', ')})`);
  }
  if (r.failedComponents.length) parts.push(`Failed: ${r.failedComponents.map((k) => COMPONENT_LABEL[k]).join(', ')}`);
  return parts.length ? parts.join(' · ') : 'Passed';
}

// ---------------------------------------------------------------------------
// Quarters

export function quarterOf(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return `${y}-Q${Math.ceil(m / 3)}`;
}

export function currentQuarter(d = new Date()): string {
  return `${d.getFullYear()}-Q${Math.ceil((d.getMonth() + 1) / 3)}`;
}

export function previousQuarter(q: string): string {
  const [y, n] = [Number(q.slice(0, 4)), Number(q.slice(6))];
  return n === 1 ? `${y - 1}-Q4` : `${y}-Q${n - 1}`;
}
