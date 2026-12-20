/**
 * Hands a department filter from one admin tab to another, for the shortcuts
 * on the Departments tab ("Users of this department", ...). Browser-only and
 * short-lived: the target tab reads it once, on opening, and it expires after a
 * minute so a later visit opens unfiltered as usual. Nothing is stored beyond
 * the browser tab.
 *
 * A tab opts in with:
 *   useEffect(() => { const d = takeAdminDepartmentHint('users'); if (d) setDeptFilter(d); }, []);
 */
const KEY = 'swish.admin.departmentFilter';
const TTL_MS = 60_000;

export function setAdminDepartmentHint(tab: string, departmentId: string): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ tab, departmentId, at: Date.now() }));
  } catch {
    // Storage unavailable (private mode): the tab simply opens unfiltered.
  }
}

export function takeAdminDepartmentHint(tab: string): string | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as { tab?: string; departmentId?: string; at?: number };
    if (v.tab !== tab) return null;
    sessionStorage.removeItem(KEY);
    if (!v.departmentId || !v.at || Date.now() - v.at > TTL_MS) return null;
    return v.departmentId;
  } catch {
    return null;
  }
}
