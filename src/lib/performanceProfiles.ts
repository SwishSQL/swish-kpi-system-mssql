import { db } from '@/lib/db';
import type { Ctx } from '@/lib/api';
import { ApiError } from '@/lib/api';
import {
  PROFILE_LABEL,
  isProfileCode,
  settingsAt,
  type PerformanceProfileCode,
  type SavedSettingRow,
  type ScorecardSettings,
} from '@/lib/scorecardPolicy';

/**
 * Admin and HR: the only roles that set Performance Profiles, edit scorecard
 * settings and see Rewards & Tiers. A role check (not a permission code) on
 * purpose - the Permissions screen can never hand incentives to anyone else.
 */
export const ADMIN_HR_ROLES = ['SUPER_ADMIN', 'ADMIN', 'HR_ADMIN'] as const;

export function isAdminOrHr(ctx: Ctx): boolean {
  return (ADMIN_HR_ROLES as readonly string[]).includes(ctx.user.systemRole);
}

export function requireAdminOrHr(ctx: Ctx) {
  if (!isAdminOrHr(ctx)) throw new ApiError(403, 'Only Admin and HR can open this.');
}

export interface ProfileRow {
  employeeProfileId: string;
  profile: string;
  effectiveQuarter: string;
}

/** The profile in force in a quarter: latest row not after it; null = not set. */
export function profileAt<T extends ProfileRow>(rows: T[], quarter: string): T | null {
  let best: T | null = null;
  for (const r of rows) {
    if (r.effectiveQuarter > quarter) continue;
    if (!best || r.effectiveQuarter > best.effectiveQuarter) best = r;
  }
  return best && isProfileCode(best.profile) ? best : null;
}

export interface EffectiveProfile {
  code: PerformanceProfileCode;
  label: string;
  effectiveQuarter: string;
}

/** Profile in force for each employee in a quarter, keyed by employee profile id (missing = not set). */
export async function profilesForQuarter(quarter: string, employeeProfileIds?: string[]) {
  const rows = await db.employeePerformanceProfile.findMany({
    where:
      employeeProfileIds && employeeProfileIds.length <= 1500
        ? { employeeProfileId: { in: employeeProfileIds }, effectiveQuarter: { lte: quarter } }
        : { effectiveQuarter: { lte: quarter } },
    select: { employeeProfileId: true, profile: true, effectiveQuarter: true },
  });
  const byEmp = new Map<string, ProfileRow[]>();
  for (const r of rows) {
    const list = byEmp.get(r.employeeProfileId) ?? [];
    list.push(r);
    byEmp.set(r.employeeProfileId, list);
  }
  const out = new Map<string, EffectiveProfile>();
  for (const [id, list] of byEmp) {
    const at = profileAt(list, quarter);
    if (at) out.set(id, { code: at.profile as PerformanceProfileCode, label: PROFILE_LABEL[at.profile as PerformanceProfileCode], effectiveQuarter: at.effectiveQuarter });
  }
  return out;
}

/** Saved scorecard settings rows (few; read once per request). */
export async function loadSettingRows(): Promise<SavedSettingRow[]> {
  return db.scorecardPolicy.findMany({ orderBy: [{ profile: 'asc' }, { effectiveQuarter: 'asc' }] });
}

export function settingsForQuarter(rows: SavedSettingRow[], quarter: string): Record<PerformanceProfileCode, ScorecardSettings> {
  return {
    FINANCIAL_KPI: settingsAt(rows, 'FINANCIAL_KPI', quarter),
    KPI_ONLY: settingsAt(rows, 'KPI_ONLY', quarter),
  };
}
