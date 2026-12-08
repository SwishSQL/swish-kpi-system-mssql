import { db } from './db';
import type { Ctx } from './api';

/**
 * Who a manager may set KPIs up for, beyond the company-wide permissions.
 *
 *  - Full kpi_assignments.manage rights: everyone (all = true).
 *  - A department head: anyone in a department they manage.
 *  - A direct line manager: the people who report straight to them.
 *
 * Anything a non-admin creates or changes still goes through Compliance - a
 * KPI they create starts PENDING, an edit to an assignment is flagged for
 * review - so this only decides who they may touch, never what skips approval.
 */
export interface TeamScope {
  all: boolean;
  /** Departments a department head runs. */
  managedDepartmentIds: string[];
  /** employeeId of each direct report. */
  reportEmployeeIds: Set<string>;
  /**
   * Departments whose KPIs this person may use or propose: their own, the ones
   * they run, and those of the people reporting to them.
   */
  kpiDepartmentIds: string[];
  /** True for someone with anything beyond a plain employee's reach. */
  any: boolean;
}

export async function loadTeamScope(ctx: Ctx, fullPerm: string): Promise<TeamScope> {
  const all = ctx.perms.has(fullPerm);
  const me = ctx.profile;
  const reports = me
    ? await db.employeeProfile.findMany({
        where: { directManagerEmployeeId: me.employeeId, isActive: true },
        select: { employeeId: true, departmentId: true },
      })
    : [];
  const kpiDepartmentIds = [
    ...new Set(
      [...ctx.managedDepartmentIds, me?.departmentId, ...reports.map((r) => r.departmentId)].filter(
        (x): x is string => !!x
      )
    ),
  ];
  return {
    all,
    managedDepartmentIds: ctx.managedDepartmentIds,
    reportEmployeeIds: new Set(reports.map((r) => r.employeeId)),
    kpiDepartmentIds,
    any: all || ctx.managedDepartmentIds.length > 0 || reports.length > 0,
  };
}

export function mayManageEmployee(
  scope: TeamScope,
  employee: { employeeId: string; departmentId: string | null }
): boolean {
  if (scope.all) return true;
  if (employee.departmentId && scope.managedDepartmentIds.includes(employee.departmentId)) return true;
  return scope.reportEmployeeIds.has(employee.employeeId);
}

export function mayUseKpi(scope: TeamScope, kpi: { responsibleDepartmentId: string | null }): boolean {
  if (scope.all) return true;
  return !!kpi.responsibleDepartmentId && scope.kpiDepartmentIds.includes(kpi.responsibleDepartmentId);
}
