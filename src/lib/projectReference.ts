import { ApiError } from './api';

/**
 * A project reference only makes sense on an Operating System Maturity KPI. A
 * blank clears it; on any other pillar it is refused rather than quietly
 * dropped. Returns the value to store.
 */
export function assertProjectReferenceAllowed(
  kpi: { kpiCode: string; strategicPillar: string | null },
  value: string | null | undefined
): string | null {
  const v = (value ?? '').trim();
  if (!v) return null;
  if (kpi.strategicPillar !== 'OPERATING_SYSTEM_MATURITY') {
    throw new ApiError(
      400,
      `A project reference is only for Operating System Maturity KPIs - ${kpi.kpiCode} is ${kpi.strategicPillar ? 'under another pillar' : 'not classified yet'}.`
    );
  }
  return v.slice(0, 300);
}
