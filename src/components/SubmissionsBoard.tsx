'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { pillarLabel } from '@/lib/companies';
import { useApp } from '@/components/AppContext';
import { api, fmt, monthKeyNow } from '@/lib/clientApi';
import VacationPlanner from '@/components/VacationPlanner';
import { AllRemindersDialog, DepartmentReminderDialog, fmtWhen } from '@/components/ReminderDialogs';
import KpiResultsReport, { filtersFromSearch, type ReportFilters, type ReportKind } from '@/components/KpiResultsReport';
import SubmissionLifecycle from '@/components/SubmissionLifecycle';

/** The Submissions page's views: the monthly board and the two read-only KPI reports. */
type BoardView = 'board' | ReportKind;
const VIEW_TABS: [BoardView, string][] = [
  ['board', 'Monthly submissions'],
  ['failed', 'Failed KPIs'],
  ['achievers', '100%+ Achievers'],
];

const PERF_BADGE: Record<string, string> = {
  TARGET_ACHIEVED: 'bg-emerald-100 text-emerald-700',
  BETWEEN_TARGET_AND_THRESHOLD: 'bg-amber-100 text-amber-700',
  BELOW_THRESHOLD: 'bg-red-100 text-red-700',
};
const PERF_LABEL: Record<string, string> = {
  TARGET_ACHIEVED: 'Target Achieved',
  BETWEEN_TARGET_AND_THRESHOLD: 'Between Target & Threshold',
  BELOW_THRESHOLD: 'Below Threshold',
};
const PERF_SHORT: Record<string, string> = {
  TARGET_ACHIEVED: 'On target',
  BETWEEN_TARGET_AND_THRESHOLD: 'Mid',
  BELOW_THRESHOLD: 'Below',
};
const STAGE_BADGE: Record<string, string> = {
  PENDING_LINE_MANAGER: 'bg-amber-100 text-amber-700',
  PENDING_DEPARTMENT_MANAGER: 'bg-orange-100 text-orange-700',
  PENDING_COMPLIANCE: 'bg-indigo-100 text-indigo-700',
  APPROVED: 'bg-emerald-100 text-emerald-700',
};
const LEVEL_LABEL: Record<string, string> = {
  LINE_MANAGER: 'Approve as line manager',
  DEPARTMENT_MANAGER: 'Approve as department manager',
  COMPLIANCE: 'Approve as compliance',
};
const MATRIX_LABEL: Record<string, string> = {
  UNIT: 'Unit',
  TIME: 'Time',
  PERCENTAGE: 'Percentage',
};

const SUB_BADGE: Record<string, string> = {
  NOT_STARTED: 'bg-slate-100 text-slate-500',
  DRAFT: 'bg-slate-100 text-slate-600',
  SUBMITTED: 'bg-brand-100 text-brand-700',
  UPDATED: 'bg-indigo-100 text-indigo-700',
  LOCKED: 'bg-slate-200 text-slate-600',
  REJECTED: 'bg-red-100 text-red-700',
  REOPENED: 'bg-amber-100 text-amber-700',
};

// Mirrors computeScore() in src/lib/scoring.ts, for a live "expected score"
// while the user is still typing - keep the two in step.
function previewScore(row: any, actualStr: string): { score: number; perf: string } | null {
  const actual = Number(actualStr);
  if (actualStr === '' || !Number.isFinite(actual)) return null;
  let score: number;
  if (row.kpi.varianceIndicator === 'U') {
    score = row.target === 0 ? (actual >= 0 ? 100 : 0) : (actual / row.target) * 100;
  } else {
    if (actual === 0) score = 100;
    else score = row.target === 0 ? 0 : (row.target / actual) * 100;
  }
  if (!Number.isFinite(score) || score < 0) score = 0;
  score = Math.min(100, score);
  let perf: string;
  if (row.kpi.varianceIndicator === 'U') {
    perf = actual >= row.target ? 'TARGET_ACHIEVED' : actual >= row.threshold ? 'BETWEEN_TARGET_AND_THRESHOLD' : 'BELOW_THRESHOLD';
  } else {
    perf = actual <= row.target ? 'TARGET_ACHIEVED' : actual <= row.threshold ? 'BETWEEN_TARGET_AND_THRESHOLD' : 'BELOW_THRESHOLD';
  }
  return { score: Math.round(score * 100) / 100, perf };
}

/**
 * The monthly results screen of the Submissions page: department cards, then
 * each person's KPI rows to fill in, submit and approve.
 */
export default function SubmissionsBoard() {
  const { month, setMonth, departmentId, q, setQ, refreshKey, refresh, pendingPrevMonth, me, can } = useApp();
  // Line managers, department managers, Compliance and admins mark their people On Vacation.
  const canPlanVacations =
    !!me &&
    (me.hasReports ||
      me.managedDepartmentIds.length > 0 ||
      can('approvals.approve_compliance') ||
      me.user.systemRole === 'ADMIN' ||
      me.user.systemRole === 'SUPER_ADMIN');
  const [planningVacations, setPlanningVacations] = useState(false);
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [statusFilter, setStatusFilter] = useState('');
  const [perfFilter, setPerfFilter] = useState('');
  const [error, setError] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  // Which department tab is open. '' is every department at once.
  const [deptTab, setDeptTab] = useState('');
  // The tabs come back with the data, so they are remembered while a narrower
  // request is in flight - otherwise the strip would empty out on every click.
  const [tabs, setTabs] = useState<any[]>([]);
  const [bannerDismissed, setBannerDismissed] = useState(false);
  // "Show everyone" from the department overview: the full list across departments.
  const [listAll, setListAll] = useState(false);
  const [openIds, setOpenIds] = useState<Set<string>>(new Set());
  // Which month/filters/page the data on screen belongs to, so a refresh of
  // the same view can be told apart from a move to a different one.
  const viewKeyRef = useRef('');
  // Employee a notification asked us to open, held until the data arrives.
  const [focusId, setFocusId] = useState<string | null>(null);
  const focusHandled = useRef(false);
  // Submission reminders: the department whose dialog is open, "all", and the outcome.
  const [reminderDept, setReminderDept] = useState<string | null>(null);
  const [reminderAll, setReminderAll] = useState(false);
  const [reminderMsg, setReminderMsg] = useState('');
  // Which view is open, and the filters a report opens with (from a link such
  // as /?view=failed&employeeId=X&from=2026-10&to=2026-12, or the current month).
  const [view, setView] = useState<BoardView>('board');
  const [reportInitial, setReportInitial] = useState<ReportFilters | null>(null);
  const [reportKey, setReportKey] = useState(0);
  const monthRef = useRef(month);
  monthRef.current = month;

  // Read straight from the URL rather than useSearchParams, which would force a
  // Suspense boundary around this client page purely for two optional params.
  useEffect(() => {
    const read = () => {
      const p = new URLSearchParams(window.location.search);
      const v = p.get('view');
      if (v === 'failed' || v === 'achievers') {
        setReportInitial(filtersFromSearch(p, p.get('month') || monthRef.current));
        setReportKey((k) => k + 1);
        setView(v);
      } else {
        setView('board');
      }
      const m = p.get('month');
      const emp = p.get('employee');
      // ?q= fills the top search box - the KPI Library links here with a KPI
      // code or an employee ID so only the people concerned are listed.
      const search = p.get('q');
      if (search) setQ(search);
      if (m && /^\d{4}-\d{2}$/.test(m)) setMonth(m);
      if (emp) {
        focusHandled.current = false;
        setFocusId(emp);
      }
    };
    read();
    window.addEventListener('popstate', read);
    return () => window.removeEventListener('popstate', read);
  }, [setMonth, setQ]);

  const toggleEmployee = useCallback((id: string) => {
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const loadSeq = useRef(0);
  const load = useCallback(() => {
    // Only the newest request may paint the screen. The month can change while
    // an older request is still in flight (opening on last month, then a link's
    // ?month=, or flipping months quickly), and whichever answered last used to
    // win - leaving one month's KPIs under another month's heading, where a
    // Submit would have filed them against the wrong month.
    const seq = ++loadSeq.current;
    // Approving, submitting or clearing re-runs this with the filters
    // unchanged. Only a genuinely different view may blank the screen and
    // re-decide which cards are open: doing it on every refresh collapsed
    // everyone's KPI list and, because the page suddenly got shorter, threw
    // the reader back to the top right after they approved a single row.
    const viewKey = [month, q, deptTab, statusFilter, perfFilter, page, pageSize].join('|');
    const sameView = viewKeyRef.current === viewKey;
    viewKeyRef.current = viewKey;

    if (!sameView) setLoading(true);
    const params = new URLSearchParams({ month, page: String(page), pageSize: String(pageSize) });
    if (q) params.set('q', q);
    if (deptTab) params.set('departmentId', deptTab);
    if (statusFilter) params.set('submissionStatus', statusFilter);
    if (perfFilter) params.set('performanceStatus', perfFilter);
    api(`/api/submissions?${params}`)
      .then((res) => {
        if (seq !== loadSeq.current) return;
        setData(res);
        setError('');
        if (res.departmentTabs) setTabs(res.departmentTabs);
        if (!sameView) {
          // A single employee — someone viewing their own KPIs — should not
          // have to click to reach the only card on the page.
          setOpenIds(res.employees?.length === 1 ? new Set([res.employees[0].profile.id]) : new Set());
          focusHandled.current = false;
        }
      })
      .catch((e) => {
        if (seq === loadSeq.current) setError(e.message);
      })
      .finally(() => {
        if (!sameView && seq === loadSeq.current) setLoading(false);
      });
  }, [month, q, deptTab, statusFilter, perfFilter, page, pageSize]);

  // The topbar's department picker and the tab strip are the same choice shown
  // twice; whichever one moves, the other follows.
  // On first load a ?department= link wins over the picker's empty default -
  // once; after that the picker drives the tab as before.
  const linkDeptUsed = useRef(false);
  useEffect(() => {
    const fromLink = linkDeptUsed.current ? null : new URLSearchParams(window.location.search).get('department');
    linkDeptUsed.current = true;
    setDeptTab(departmentId || fromLink || '');
  }, [departmentId]);

  // A filter change must not leave the reader stranded on a page that no
  // longer exists.
  useEffect(() => { setPage(1); }, [month, q, deptTab, statusFilter, perfFilter]);

  useEffect(() => {
    // The reports load their own data; the board catches up when it is shown again.
    if (view !== 'board') return;
    const t = setTimeout(load, q ? 300 : 0);
    return () => clearTimeout(t);
  }, [load, refreshKey, view]);

  /** Switches between the board and the reports, keeping the address bar a usable link. */
  const openView = (next: BoardView) => {
    if (next === view) return;
    if (next === 'board') {
      setView('board');
      try {
        window.history.replaceState(window.history.state, '', window.location.pathname);
      } catch {
        /* ignore */
      }
      return;
    }
    // From the board a report opens on the month and department in view; moving
    // between the two reports keeps the filters already chosen there.
    if (view === 'board') {
      setReportInitial(filtersFromSearch(new URLSearchParams(), month, deptTab));
      setReportKey((k) => k + 1);
    }
    setView(next);
  };

  /** A report row's "Open": that employee's month on the board, card opened. */
  const openRecord = (row: any) => {
    setView('board');
    setListAll(false);
    setDeptTab('');
    setStatusFilter('');
    setPerfFilter('');
    setMonth(row.month);
    setQ(row.employee.employeeId);
    focusHandled.current = false;
    setFocusId(row.employee.profileId);
    try {
      const p = new URLSearchParams({ month: row.month, employee: row.employee.profileId, q: row.employee.employeeId });
      window.history.pushState(window.history.state, '', `${window.location.pathname}?${p}`);
    } catch {
      /* ignore */
    }
  };

  // Once the month's data is on screen, open the card the notification pointed
  // at and bring it into view. Runs once per load so a later refresh does not
  // yank the user back to it.
  useEffect(() => {
    if (!focusId || !data || focusHandled.current) return;
    const found = (data.employees ?? []).some((e: any) => e.profile.id === focusId);
    if (!found) return;
    focusHandled.current = true;
    setOpenIds((prev) => new Set(prev).add(focusId));
    requestAnimationFrame(() => {
      document.getElementById(`emp-${focusId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, [focusId, data]);

  // Compliance and admins review department by department; everyone else sees a flat list.
  const groupedEmployees = useMemo(() => {
    const list: any[] = data?.employees ?? [];
    if (!data?.groupByDepartment) return [{ department: null as string | null, list }];
    const byDept = new Map<string, any[]>();
    for (const emp of list) {
      const key = emp.profile.departmentName ?? 'Unassigned';
      byDept.set(key, [...(byDept.get(key) ?? []), emp]);
    }
    return [...byDept.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([department, l]) => ({ department, list: l }));
  }, [data]);

  // Anyone who oversees several departments lands on one card per department
  // and opens the one they want; a search, a status filter, a notification link
  // or "Show everyone" goes straight to the people instead.
  const showOverview =
    tabs.length > 1 && deptTab === '' && !listAll && !q && !statusFilter && !perfFilter && !focusId;

  return (
    <div>
      {/* View switcher: the monthly board, and the two read-only KPI reports. */}
      <div className="flex flex-wrap items-center gap-1 mb-3" role="tablist" aria-label="Submissions views">
        {VIEW_TABS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={view === key}
            onClick={() => openView(key)}
            className={`rounded-full px-3 py-1 text-[12px] font-medium border transition-colors ${
              view === key
                ? 'bg-brand-600 border-brand-600 text-white'
                : 'bg-white border-slate-300 text-slate-600 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {view !== 'board' && reportInitial && (
        <KpiResultsReport
          key={reportKey}
          kind={view}
          initial={reportInitial}
          topbarMonth={month}
          onOpenRecord={openRecord}
        />
      )}

      {view === 'board' && (
      <>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <h2 className="text-[15px] sm:text-lg font-bold text-slate-800">{month}</h2>
        {data?.period ? (
          <span className={`badge ${data.period.status === 'OPEN' ? 'bg-emerald-100 text-emerald-700' : data.period.status === 'LOCKED' ? 'bg-slate-200 text-slate-600' : 'bg-amber-100 text-amber-700'}`}>
            {data.period.status}
          </span>
        ) : (
          !loading && <span className="badge bg-slate-200 text-slate-600">Month not opened</span>
        )}
        {data?.editable?.reason && (
          <span className="text-[11px] sm:text-xs text-amber-600 w-full sm:w-auto">{data.editable.reason}</span>
        )}
        <div className="hidden sm:block flex-1" />
        {canPlanVacations && (
          <button
            className="btn-secondary !py-1 text-xs"
            title="Mark the people you manage On Vacation for one or more months, including months ahead"
            onClick={() => setPlanningVacations(true)}
          >
            🏖 On Vacation
          </button>
        )}
        <div className="flex gap-2 w-full sm:w-auto">
          <select className="input !py-1 text-xs flex-1 min-w-0 sm:flex-none" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="">All submission statuses</option>
            {['NOT_STARTED', 'DRAFT', 'SUBMITTED', 'UPDATED', 'LOCKED', 'REJECTED', 'REOPENED'].map((s) => (
              <option key={s} value={s}>{s.replace(/_/g, ' ')}</option>
            ))}
          </select>
          <select className="input !py-1 text-xs flex-1 min-w-0 sm:flex-none" value={perfFilter} onChange={(e) => setPerfFilter(e.target.value)}>
            <option value="">All performance statuses</option>
            {Object.keys(PERF_LABEL).map((s) => (
              <option key={s} value={s}>{PERF_LABEL[s]}</option>
            ))}
          </select>
        </div>
      </div>

      {planningVacations && (
        <VacationPlanner month={month} onClose={() => setPlanningVacations(false)} onChanged={refresh} />
      )}

      {pendingPrevMonth && month === monthKeyNow() && !bannerDismissed && (
        <div className="flex items-start gap-2.5 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[13px] px-3 py-2.5 mb-3">
          <span className="shrink-0">⚠️</span>
          <div className="flex-1 min-w-0">
            You haven&apos;t recorded anything for <b>{pendingPrevMonth}</b> yet. If that&apos;s what you meant to submit
            just now, switch months first — entries here go under <b>{month}</b>.
          </div>
          <button
            className="btn-primary btn-xs shrink-0"
            onClick={() => setMonth(pendingPrevMonth)}
          >
            Switch to {pendingPrevMonth}
          </button>
          <button className="text-amber-600 hover:text-amber-800 shrink-0 text-base leading-none" onClick={() => setBannerDismissed(true)} title="Dismiss">
            ✕
          </button>
        </div>
      )}

      {/* Department tabs — three hundred people in one list is unreadable, and
          almost everyone arrives wanting a single department. */}
      {reminderMsg && (
        <div
          className={`flex items-start gap-2 text-sm px-3 py-2 rounded-md border mb-3 ${
            reminderMsg.startsWith('✔') ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-amber-50 border-amber-200 text-amber-800'
          }`}
        >
          <div className="flex-1">{reminderMsg}</div>
          <button className="shrink-0 leading-none" onClick={() => setReminderMsg('')} title="Dismiss">✕</button>
        </div>
      )}

      {showOverview && (
        <DepartmentOverview
          tabs={tabs}
          canSendReminders={!!data?.canSendReminders}
          onRemind={(id: string) => setReminderDept(id)}
          onRemindAll={() => setReminderAll(true)}
          onOpen={(id: string) => {
            setListAll(false);
            setDeptTab(id);
          }}
          onShowAll={() => setListAll(true)}
        />
      )}

      {reminderDept && (
        <DepartmentReminderDialog
          month={month}
          departmentId={reminderDept}
          onClose={() => setReminderDept(null)}
          onSent={(msg) => {
            setReminderDept(null);
            setReminderMsg(msg);
            refresh();
          }}
        />
      )}
      {reminderAll && (
        <AllRemindersDialog
          month={month}
          onClose={() => setReminderAll(false)}
          onSent={(msg) => {
            setReminderAll(false);
            setReminderMsg(msg);
            refresh();
          }}
        />
      )}

      {tabs.length > 1 && !showOverview && (
        <div className="mb-2">
          <button
            className="text-[12px] text-brand-600 hover:underline"
            onClick={() => {
              setListAll(false);
              setDeptTab('');
              setStatusFilter('');
              setPerfFilter('');
              setFocusId(null);
            }}
          >
            ← All departments
          </button>
          {deptTab !== '' && (
            <span className="ml-3 text-[15px] font-semibold text-slate-800">
              {tabs.find((t: any) => (t.id ?? '') === deptTab)?.name ?? ''}
            </span>
          )}
        </div>
      )}
      {/* Inside one department only its people show; the other departments are one click away on the cards. */}
      {tabs.length > 1 && !showOverview && deptTab === '' && (
        <div className="dept-tabs mb-3">
          <div className="flex gap-1 overflow-x-auto pb-px -mb-px">
            <DeptTab
              label="All departments"
              count={tabs.reduce((s: number, t: any) => s + t.employees, 0)}
              active={deptTab === ''}
              onClick={() => setDeptTab('')}
            />
            {tabs.map((t: any) => (
              <DeptTab
                key={t.id ?? '_none'}
                label={t.name}
                count={t.employees}
                active={deptTab === t.id}
                onClick={() => setDeptTab(t.id ?? '')}
                status={t.submissionStatus}
                submitted={t.submittedCount}
                due={t.dueCount}
              />
            ))}
          </div>
        </div>
      )}

      {error && <div className="rounded-md bg-red-50 border border-red-200 text-red-700 text-sm px-3 py-2 mb-3">{error}</div>}
      {loading && <div className="text-sm text-slate-400 py-10 text-center">Loading…</div>}
      {!showOverview && !loading && data?.employees?.length === 0 && (
        <div className="card p-8 sm:p-10 text-center text-sm text-slate-400">
          No employees with KPIs due in this month match the current filters.
        </div>
      )}

      {!showOverview && !loading && data?.employees?.length > 1 && (
        <div className="flex items-center gap-2 mb-2 text-xs text-slate-500">
          <span>
            {data.pagination && data.pagination.totalPages > 1
              ? `${data.employees.length} of ${data.pagination.totalEmployees} employees`
              : `${data.employees.length} employees`}
          </span>
          <div className="flex-1" />
          <button
            className="text-brand-600 hover:underline"
            onClick={() => setOpenIds(new Set(data.employees.map((e: any) => e.profile.id)))}
          >
            Expand all
          </button>
          <span className="text-slate-300">·</span>
          <button className="text-brand-600 hover:underline" onClick={() => setOpenIds(new Set())}>
            Collapse all
          </button>
        </div>
      )}

      <div className={showOverview ? 'hidden' : 'space-y-2'}>
        {groupedEmployees.map(({ department, list }) => (
          <div key={department ?? '_'} className="space-y-2">
            {department !== null && (
              <div className="flex items-center gap-2 pt-2 first:pt-0">
                <h3 className="text-[12px] font-bold uppercase tracking-wide text-slate-500">{department}</h3>
                <span className="text-[11px] text-slate-400">{list.length}</span>
                <div className="flex-1 h-px bg-slate-200" />
              </div>
            )}
            {list.map((emp: any) => (
              <EmployeeCard
                key={emp.profile.id}
                emp={emp}
                month={month}
                onSaved={refresh}
                open={openIds.has(emp.profile.id)}
                onToggle={() => toggleEmployee(emp.profile.id)}
                highlighted={focusId === emp.profile.id}
              />
            ))}
          </div>
        ))}
      </div>

      {/* The month can run to hundreds of people; sending them all at once was
          what made this screen slow, so it is served a page at a time. */}
      {!showOverview && !loading && data?.pagination && data.pagination.totalEmployees > 0 && (
        <div className="flex flex-wrap items-center gap-2 mt-4 pt-3 border-t border-slate-200 text-xs text-slate-500">
          <label className="flex items-center gap-1.5">
            <span className="hidden sm:inline">Per page</span>
            <select
              className="input !py-1 !px-2 text-xs w-auto"
              value={pageSize}
              onChange={(e) => {
                setPageSize(Number(e.target.value));
                setPage(1);
              }}
            >
              {[10, 20, 50, 100].map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </label>
          <div className="flex-1" />
          <span>
            Page {data.pagination.page} of {data.pagination.totalPages}
            <span className="hidden sm:inline"> · {data.pagination.totalEmployees} employees</span>
          </span>
          <div className="flex gap-1">
            <button
              className="btn-secondary !py-1 !px-2.5 text-xs"
              disabled={data.pagination.page <= 1}
              onClick={() => setPage(data.pagination.page - 1)}
            >
              ‹ Prev
            </button>
            <button
              className="btn-secondary !py-1 !px-2.5 text-xs"
              disabled={data.pagination.page >= data.pagination.totalPages}
              onClick={() => setPage(data.pagination.page + 1)}
            >
              Next ›
            </button>
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
}

/**
 * One card per department for the month: how many people, and where their KPIs
 * stand. Opening a card is the same as picking that department's tab.
 */
function DepartmentOverview({
  tabs,
  onOpen,
  onShowAll,
  canSendReminders,
  onRemind,
  onRemindAll,
}: {
  tabs: any[];
  onOpen: (id: string) => void;
  onShowAll: () => void;
  canSendReminders: boolean;
  onRemind: (id: string) => void;
  onRemindAll: () => void;
}) {
  const sum = (k: string) => tabs.reduce((s, t) => s + (t.people?.[k] ?? 0), 0);
  const anyPending = tabs.some((t) => t.id && (t.people?.notSubmitted ?? 0) + (t.people?.returned ?? 0) > 0);
  const eligible = sum('people');
  const rate = (n: number) => (eligible === 0 ? '—' : `${fmt((n / eligible) * 100, 1)}%`);
  return (
    <div className="mb-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2 text-[12px] text-slate-500">
        <span>
          <b className="text-slate-700">{tabs.length}</b> departments ·{' '}
          <b className="text-slate-700" title="Employees with at least one KPI due this month">{eligible}</b> eligible employees
        </span>
        <span className="text-emerald-700">{sum('approved')} approved</span>
        <span className="text-indigo-700">{sum('awaiting')} awaiting approval</span>
        <span className="text-red-700">{sum('returned')} returned</span>
        <span className="text-slate-500">{sum('notSubmitted')} not submitted</span>
        <span title="Submitted ÷ eligible employees">Completion {rate(sum('submitted'))}</span>
        <span title="Fully approved ÷ eligible employees">Approval coverage {rate(sum('approved'))}</span>
        <div className="flex-1" />
        {canSendReminders && (
          <button
            className="btn-secondary !py-1 !px-2.5 text-xs"
            onClick={onRemindAll}
            disabled={!anyPending}
            title={anyPending ? 'Email every department manager with employees pending' : 'Every eligible employee has submitted'}
          >
            ✉ Send All Reminders
          </button>
        )}
        <button className="text-brand-600 hover:underline" onClick={onShowAll}>
          Show everyone
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {tabs.map((t) => (
          <DepartmentCard
            key={t.id ?? '_none'}
            t={t}
            onOpen={() => onOpen(t.id ?? '')}
            onRemind={canSendReminders && t.id ? () => onRemind(t.id) : null}
          />
        ))}
      </div>
    </div>
  );
}

function DepartmentCard({ t, onOpen, onRemind }: { t: any; onOpen: () => void; onRemind: (() => void) | null }) {
  const k = t.people ?? { people: 0, submitted: 0, notSubmitted: 0, awaiting: 0, returned: 0, approved: 0 };
  const pct = (n: number) => (k.people === 0 ? 0 : (n / k.people) * 100);
  const needsAttention = k.returned > 0;
  const stats: [string, number, string][] = [
    ['Submitted', k.submitted, 'text-slate-800'],
    ['Not submitted', k.notSubmitted, k.notSubmitted > 0 ? 'text-amber-700' : 'text-slate-400'],
    ['Awaiting approval', k.awaiting, k.awaiting > 0 ? 'text-indigo-700' : 'text-slate-400'],
    ['Returned', k.returned, k.returned > 0 ? 'text-red-700' : 'text-slate-400'],
    ['Approved', k.approved, k.approved > 0 ? 'text-emerald-700' : 'text-slate-400'],
  ];
  const pending = k.notSubmitted + k.returned;
  return (
    // A div acting as the button: the card holds its own Send Reminder button,
    // and a button may not sit inside another.
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onOpen();
        }
      }}
      className={`cursor-pointer text-left rounded-xl border bg-white p-4 shadow-sm transition hover:shadow-md hover:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500 ${
        needsAttention ? 'border-red-200' : 'border-slate-200'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-slate-800 truncate" title={t.name}>{t.name}</div>
          <div className="text-[12px] text-slate-500" title="Eligible: employees with at least one KPI due this month">
            {k.people} eligible employee{k.people === 1 ? '' : 's'}
            {t.employees !== k.people && <span className="text-slate-400"> · {t.employees} listed</span>}
          </div>
        </div>
        <span className="text-slate-300 text-lg leading-none">›</span>
      </div>

      <div
        className="mt-3 flex h-2 w-full overflow-hidden rounded-full bg-slate-100"
        title={`${k.approved} approved · ${k.awaiting} awaiting approval · ${k.returned} returned · ${k.notSubmitted} not submitted`}
      >
        <div className="bg-emerald-500" style={{ width: `${pct(k.approved)}%` }} />
        <div className="bg-indigo-400" style={{ width: `${pct(k.awaiting)}%` }} />
        <div className="bg-red-400" style={{ width: `${pct(k.returned)}%` }} />
      </div>

      <div className="mt-3 grid grid-cols-5 gap-1 text-center">
        {stats.map(([label, n, cls]) => (
          <div key={label}>
            <div className={`text-base font-bold tabular-nums ${cls}`}>{n}</div>
            <div className="text-[9.5px] leading-tight text-slate-400">{label}</div>
          </div>
        ))}
      </div>

      <div className="mt-2 grid grid-cols-3 gap-1 rounded-md bg-slate-50 px-1 py-1.5 text-center">
        <div title="Submitted ÷ eligible employees">
          <div className="text-[13px] font-semibold tabular-nums text-slate-700">
            {k.completionRate === null || k.completionRate === undefined ? '—' : `${fmt(k.completionRate, 1)}%`}
          </div>
          <div className="text-[9.5px] leading-tight text-slate-400">Completion</div>
        </div>
        <div title="Fully approved ÷ eligible employees">
          <div className="text-[13px] font-semibold tabular-nums text-slate-700">
            {k.approvalCoverage === null || k.approvalCoverage === undefined ? '—' : `${fmt(k.approvalCoverage, 1)}%`}
          </div>
          <div className="text-[9.5px] leading-tight text-slate-400">Approval coverage</div>
        </div>
        <div
          title={
            k.score === null || k.score === undefined
              ? 'No employee in this department is fully approved for this month yet'
              : k.scoreProvisional
                ? `Mean monthly score of the ${k.approved} fully approved employee${k.approved === 1 ? '' : 's'} - provisional until all ${k.people} eligible are approved`
                : `Mean monthly score of all ${k.people} eligible employees (all approved)`
          }
        >
          <div className="text-[13px] font-semibold tabular-nums text-brand-700">
            {k.score === null || k.score === undefined ? '—' : `${fmt(k.score, 1)}%`}
          </div>
          <div className="text-[9.5px] leading-tight text-slate-400">
            Dept KPI score
            {k.score !== null && k.score !== undefined && (
              <span className={k.scoreProvisional ? 'text-amber-600' : 'text-emerald-600'}>
                {k.scoreProvisional ? ' · provisional' : ' · final'}
              </span>
            )}
          </div>
        </div>
      </div>

      {onRemind && (
        <div className="mt-3 pt-3 border-t border-slate-100 flex items-center gap-2">
          <button
            type="button"
            className="btn-secondary !py-1 !px-2.5 text-xs"
            disabled={pending === 0}
            title={pending === 0 ? 'Every eligible employee has submitted' : `Email the department manager about ${pending} pending employee${pending === 1 ? '' : 's'}`}
            onClick={(e) => {
              e.stopPropagation();
              onRemind();
            }}
          >
            ✉ Send Reminder
          </button>
          <span className="text-[11px] text-slate-400 truncate">
            {t.lastReminderAt ? `Last reminder ${fmtWhen(t.lastReminderAt)}` : 'No reminder sent'}
          </span>
        </div>
      )}
    </div>
  );
}

/** One department in the tab strip, with how many people sit behind it. */
// Green = everyone submitted, orange = some have, red = nobody has.
const SUBMISSION_DOT: Record<string, { cls: string; text: string }> = {
  ALL: { cls: 'bg-emerald-500', text: 'Everyone has submitted' },
  PARTIAL: { cls: 'bg-orange-500', text: 'Some have submitted, some have not' },
  NONE: { cls: 'bg-red-500', text: 'Nobody has submitted yet' },
};

function DeptTab({
  label,
  count,
  active,
  onClick,
  status = null,
  submitted = 0,
  due = 0,
}: {
  label: string;
  count: number;
  active: boolean;
  onClick: () => void;
  status?: string | null;
  submitted?: number;
  due?: number;
}) {
  const dot = status ? SUBMISSION_DOT[status] : null;
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active ? 'page' : undefined}
      title={dot ? `${label} — ${dot.text} (${submitted} of ${due})` : label}
      className={`group shrink-0 flex items-center gap-1.5 px-3 py-2 text-[12px] font-medium whitespace-nowrap border-b-2 transition-colors ${
        active
          ? 'border-brand-600 text-brand-700'
          : 'border-transparent text-slate-500 hover:text-slate-800 hover:border-slate-300'
      }`}
    >
      {dot && <span className={`h-2 w-2 shrink-0 rounded-full ${dot.cls}`} aria-label={dot.text} />}
      <span className="max-w-[190px] truncate">{label}</span>
      <span
        className={`rounded-full px-1.5 py-px text-[10px] font-semibold tabular-nums ${
          active ? 'bg-brand-100 text-brand-700' : 'bg-slate-100 text-slate-500 group-hover:bg-slate-200'
        }`}
      >
        {count}
      </span>
    </button>
  );
}

function EmployeeCard({
  emp,
  month,
  onSaved,
  open,
  onToggle,
  highlighted = false,
}: {
  emp: any;
  month: string;
  onSaved: () => void;
  open: boolean;
  onToggle: () => void;
  highlighted?: boolean;
}) {
  const { me } = useApp();
  const isAdmin = me?.user.systemRole === 'SUPER_ADMIN' || me?.user.systemRole === 'ADMIN';
  const [entries, setEntries] = useState<Record<string, { actual: string; comment: string }>>({});
  const [attachments, setAttachments] = useState<Record<string, any[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // KPIs whose comments panel is open, keyed by assignmentId.
  const [commentsOpen, setCommentsOpen] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  // The month-level result of an approve, shown at once while the page
  // reloads in the background; dropped as soon as fresh data arrives.
  const [approvedNow, setApprovedNow] = useState<{ stage: string; stageLabel: string } | null>(null);
  useEffect(() => setApprovedNow(null), [emp]);
  // Set to a target month string while the "move month" dialog is open; null when closed.
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const [uploading, setUploading] = useState<Record<string, boolean>>({});
  const [clearing, setClearing] = useState<Record<string, boolean>>({});
  // Per-KPI action in flight, keyed by assignmentId.
  const [rowBusy, setRowBusy] = useState<Record<string, boolean>>({});
  // The KPI open in the per-row edit dialog, or null.
  const [editRow, setEditRow] = useState<any>(null);
  // KPIs ticked for a bulk approve/reject, keyed by assignmentId.
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [rejectDlg, setRejectDlg] = useState<null | { rows: any[]; reason: string; files: File[]; busy: boolean; error: string }>(null);
  const [msg, setMsg] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const idemKey = useRef<string>('');

  useEffect(() => {
    const e: Record<string, { actual: string; comment: string }> = {};
    const a: Record<string, any[]> = {};
    for (const row of emp.rows) {
      e[row.assignmentId] = {
        actual:
          row.submission && row.submission.submissionStatus !== 'DRAFT'
            ? String(row.submission.actualResult)
            : '',
        comment: row.submission?.comment ?? '',
      };
      // Files a reviewer attached to a rejection are not the employee's evidence.
      a[row.assignmentId] = (row.submission?.attachments ?? []).filter((x: any) => x.kind !== 'REVIEW');
    }
    setEntries(e);
    setAttachments(a);
    setSelected({});
    idemKey.current =
      typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }, [emp]);

  const allFilled = emp.rows.every(
    (r: any) => entries[r.assignmentId]?.actual !== '' && entries[r.assignmentId]?.actual !== undefined
  );
  const allAttached = emp.rows.every((r: any) => (attachments[r.assignmentId] ?? []).length > 0);

  /**
   * Uploads one at a time rather than in parallel: the server counts existing
   * files to enforce the per-KPI limit and rejects duplicates by checksum, and
   * concurrent requests would race both checks.
   */
  async function uploadFiles(assignmentId: string, files: File[]) {
    setUploading((p) => ({ ...p, [assignmentId]: true }));
    const failures: string[] = [];
    for (const file of files) {
      const form = new FormData();
      form.append('file', file);
      form.append('kpiAssignmentId', assignmentId);
      form.append('month', month);
      try {
        const res = await api('/api/attachments', { form });
        setAttachments((prev) => ({
          ...prev,
          [assignmentId]: [...(prev[assignmentId] ?? []), res.attachment],
        }));
      } catch (err: any) {
        failures.push(`${file.name}: ${err.message}`);
      }
    }
    setUploading((p) => ({ ...p, [assignmentId]: false }));

    if (failures.length === 0) setMsg(null);
    else if (failures.length === files.length) setMsg({ kind: 'err', text: failures.join(' · ') });
    else setMsg({ kind: 'err', text: `${files.length - failures.length} uploaded. ${failures.join(' · ')}` });
  }

  async function removeAttachment(assignmentId: string, attId: string) {
    try {
      await api(`/api/attachments/${attId}`, { method: 'DELETE', body: {} });
      setAttachments((prev) => ({
        ...prev,
        [assignmentId]: (prev[assignmentId] ?? []).filter((a) => a.id !== attId),
      }));
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    }
  }

  /**
   * Opens the per-KPI edit dialog. An administrator correcting something that
   * has already been approved gets the extra choice of whether the correction
   * should send it back round the chain.
   */
  function openRowEdit(row: any) {
    const sub = row.submission;
    setEditRow({
      assignmentId: row.assignmentId,
      submissionId: sub.id,
      code: row.kpi.code,
      name: row.kpi.name,
      target: row.target,
      threshold: row.threshold,
      stageLabel: sub.stageLabel,
      actual: String(sub.actualResult ?? ''),
      comment: sub.comment ?? '',
      canKeepApproval: isAdmin,
      resetApproval: !isAdmin,
      // Changing a result someone else submitted needs a justification.
      needsReason: (!!sub.canApproveAs || isAdmin) && me?.profile?.id !== emp.profile.id,
      original: String(sub.actualResult ?? ''),
      reason: '',
    });
  }

  const rowEditable = (row: any) =>
    (emp.canSubmit || !!row.submission?.canEdit) &&
    (!row.submission ||
      row.submission.submissionStatus === 'DRAFT' ||
      !!row.submission.canEdit ||
      emp.canMarkVacation);
  // The employee's own card is a to-do list, not a review table: one card per
  // KPI, what is still missing spelled out, Submit always in reach. Reviewers
  // and admins keep the dense table they work in.
  const simple = me?.profile?.id === emp.profile.id && !emp.canApproveAs && !emp.canMoveMonth;
  const editableRows = emp.rows.filter((r: any) => rowEditable(r));
  const needResult = editableRows.filter((r: any) => {
    const v = entries[r.assignmentId]?.actual;
    return v === undefined || v === '';
  });
  const needEvidence = editableRows.filter((r: any) => (attachments[r.assignmentId] ?? []).length === 0);
  const returnedRows = emp.rows.filter(
    (r: any) => r.submission?.submissionStatus === 'REJECTED'
  );
  const selectedRows = emp.rows.filter(
    (r: any) => selected[r.assignmentId] && r.submission && (r.submission.canApproveAs || r.submission.canReject)
  );
  const selectableRows = emp.rows.filter(
    (r: any) => r.submission && (r.submission.canApproveAs || r.submission.canReject)
  );

  async function bulkApprove() {
    const rows = selectedRows.filter((r: any) => r.submission.canApproveAs);
    if (rows.length === 0) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await api('/api/submissions/bulk', {
        body: { action: 'approve', ids: rows.map((r: any) => r.submission.id) },
      });
      setMsg(
        res.failed.length === 0
          ? { kind: 'ok', text: `Approved ${res.done.length} KPI${res.done.length === 1 ? '' : 's'}.` }
          : { kind: 'err', text: `Approved ${res.done.length}; ${res.failed.length} could not be: ${res.failed.map((x: any) => x.error).join(' · ')}` }
      );
      setSelected({});
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  function openReject(rows: any[]) {
    setRejectDlg({ rows, reason: '', files: [], busy: false, error: '' });
  }

  async function submitReject() {
    const d = rejectDlg;
    if (!d) return;
    if (d.reason.trim().length < 3) {
      setRejectDlg({ ...d, error: 'A reason is required - the person it goes back to needs to know what to fix.' });
      return;
    }
    setRejectDlg({ ...d, busy: true, error: '' });
    try {
      const res = await api('/api/submissions/bulk', {
        body: { action: 'reject', ids: d.rows.map((r: any) => r.submission.id), reason: d.reason.trim() },
      });
      const okIds = new Set(res.done.map((x: any) => x.id));
      const upErrors: string[] = [];
      for (const r of d.rows) {
        if (!okIds.has(r.submission.id)) continue;
        for (const file of d.files) {
          const form = new FormData();
          form.append('file', file);
          form.append('kpiAssignmentId', r.assignmentId);
          form.append('month', month);
          form.append('kind', 'REVIEW');
          try {
            await api('/api/attachments', { form });
          } catch (e: any) {
            upErrors.push(`${r.kpi.code}/${file.name}: ${e.message}`);
          }
        }
      }
      const failedText = res.failed.length ? ` ${res.failed.length} could not be sent back: ${res.failed.map((x: any) => x.error).join(' · ')}` : '';
      setMsg({
        kind: res.failed.length || upErrors.length ? 'err' : 'ok',
        text: `Sent back ${res.done.length} KPI${res.done.length === 1 ? '' : 's'} with your reason.${failedText}${upErrors.length ? ` Attachment problems: ${upErrors.join(' · ')}` : ''}`,
      });
      setRejectDlg(null);
      setSelected({});
      onSaved();
    } catch (err: any) {
      setRejectDlg({ ...d, busy: false, error: err.message });
    }
  }

  /** Signs off a single KPI, leaving its siblings exactly where they are. */
  async function approveRow(row: any) {
    setRowBusy((p) => ({ ...p, [row.assignmentId]: true }));
    try {
      const res = await api(`/api/submissions/${row.submission.id}/approve`, { body: {} });
      setMsg({ kind: 'ok', text: `${res.kpiCode}: ${res.stageLabel}.` });
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setRowBusy((p) => ({ ...p, [row.assignmentId]: false }));
    }
  }

  /** Admin only: sends one KPI back a stage, the way out of a mistaken sign-off. */
  async function revertRow(row: any) {
    const ok = confirm(
      `Send ${row.kpi.code} back one stage?\n\n` +
        `It is currently at "${row.submission.stageLabel}". It will return to the previous ` +
        `stage and become editable again by whoever owns it. No values are lost and the ` +
        `approval history is kept.\n\nOnly this KPI is affected.`
    );
    if (!ok) return;
    setRowBusy((p) => ({ ...p, [row.assignmentId]: true }));
    try {
      const res = await api(`/api/submissions/${row.submission.id}/revert`, { body: {} });
      setMsg({ kind: 'ok', text: `${res.kpiCode} sent back to ${res.stageLabel}.` });
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setRowBusy((p) => ({ ...p, [row.assignmentId]: false }));
    }
  }

  /** Saves the per-KPI edit dialog. */
  async function saveRowEdit() {
    if (!editRow) return;
    const value = Number(editRow.actual);
    if (editRow.actual === '' || !Number.isFinite(value)) {
      setMsg({ kind: 'err', text: 'Enter a number for the actual result.' });
      return;
    }
    if (editRow.needsReason && value !== Number(editRow.original) && editRow.reason.trim().length < 3) {
      setMsg({ kind: 'err', text: 'A justification is required when you change a result the employee submitted.' });
      return;
    }
    setRowBusy((p) => ({ ...p, [editRow.assignmentId]: true }));
    try {
      const res = await api(`/api/submissions/${editRow.submissionId}`, {
        method: 'PATCH',
        body: {
          actualResult: value,
          ...(editRow.needsReason ? { reason: editRow.reason } : {}),
          comment: editRow.comment,
          ...(editRow.canKeepApproval ? { resetApproval: editRow.resetApproval } : {}),
        },
      });
      setMsg({
        kind: 'ok',
        text: `${res.kpiCode} updated — score ${fmt(res.score)}%${
          res.approvalReset ? ', sent back for re-approval' : ''
        }.`,
      });
      setEditRow(null);
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setRowBusy((p) => ({ ...p, [editRow.assignmentId]: false }));
    }
  }

  /**
   * Wipes one KPI's recorded result - value, comment and evidence - so it can
   * be entered again from scratch. Only offered where something is actually
   * recorded; a Not started row has nothing to clear.
   */
  async function clearRow(row: any) {
    const id = row.submission?.id;
    if (!id) return;
    const files = (attachments[row.assignmentId] ?? []).length;
    const ok = confirm(
      `Clear ${row.kpi.code} for ${emp.profile.fullName} (${month})?\n\n` +
        `The recorded result${row.submission.actualResult !== undefined ? ` (${fmt(row.submission.actualResult)})` : ''}, its comment and ` +
        `${files} attachment${files === 1 ? '' : 's'} will be deleted and the KPI goes back to Not started.`
    );
    if (!ok) return;

    setClearing((p) => ({ ...p, [row.assignmentId]: true }));
    try {
      await api(`/api/submissions/${id}`, { method: 'DELETE', body: {} });
      setMsg({ kind: 'ok', text: `${row.kpi.code} cleared.` });
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setClearing((p) => ({ ...p, [row.assignmentId]: false }));
    }
  }

  /** Same, for the whole month at once. */
  async function clearMonth() {
    const recorded = emp.rows.filter((r: any) => r.submission);
    const files = recorded.reduce(
      (sum: number, r: any) => sum + (attachments[r.assignmentId] ?? []).length,
      0
    );
    const ok = confirm(
      `Clear ALL of ${emp.profile.fullName}'s results for ${month}?\n\n` +
        `${recorded.length} KPI${recorded.length === 1 ? '' : 's'} (${recorded.map((r: any) => r.kpi.code).join(', ')}), ` +
        `${files} attachment${files === 1 ? '' : 's'} and the approval status will be deleted. ` +
        `The month goes back to Not started.`
    );
    if (!ok) return;

    setBusy(true);
    try {
      const res = await api('/api/submissions/clear', {
        body: { employeeProfileId: emp.profile.id, month },
      });
      setMsg({ kind: 'ok', text: `Cleared ${res.cleared} KPI${res.cleared === 1 ? '' : 's'} for ${month}.` });
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  /**
   * Relabels this month's results onto a different month - the fix for
   * someone entering last month's numbers under the month the screen opened
   * on by default. Only offered to a reviewer or admin (see canMoveMonth),
   * never to the employee whose own mix-up this is correcting.
   */
  async function moveMonth() {
    if (!moveTo) return;
    setBusy(true);
    try {
      const res = await api('/api/submissions/move', {
        body: { employeeProfileId: emp.profile.id, fromMonth: month, toMonth: moveTo },
      });
      setMsg({ kind: 'ok', text: `Moved ${res.moved} KPI${res.moved === 1 ? '' : 's'} from ${month} to ${moveTo}.` });
      setMoveTo(null);
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  async function submitAll() {
    setMsg(null);
    const missing = emp.rows.filter((r: any) => !entries[r.assignmentId]?.actual);
    if (missing.length) {
      setMsg({ kind: 'err', text: `Enter an actual result for: ${missing.map((r: any) => r.kpi.code).join(', ')}` });
      return;
    }
    const noAttach = emp.rows.filter((r: any) => (attachments[r.assignmentId] ?? []).length === 0);
    if (noAttach.length) {
      setMsg({ kind: 'err', text: `Attachment required for: ${noAttach.map((r: any) => r.kpi.code).join(', ')}` });
      return;
    }
    // A reviewer who changes a number the employee already submitted has to say why.
    let adjustmentReason: string | undefined;
    if (emp.canMarkVacation && me?.profile?.id !== emp.profile.id) {
      const changed = emp.rows.filter(
        (r: any) =>
          r.submission &&
          r.submission.submissionStatus !== 'DRAFT' &&
          Number(entries[r.assignmentId].actual) !== r.submission.actualResult
      );
      if (changed.length > 0) {
        const why = window.prompt(
          `You changed ${changed.map((r: any) => r.kpi.code).join(', ')}.\n\nJustification (required - later approvers will see it, with the original figure):`
        );
        if (!why || why.trim().length < 3) {
          setMsg({ kind: 'err', text: 'Not saved - a justification is required when you change a submitted result.' });
          return;
        }
        adjustmentReason = why.trim();
      }
    }
    setBusy(true);
    try {
      await api('/api/submissions/submit', {
        body: {
          employeeProfileId: emp.profile.id,
          month,
          idempotencyKey: idemKey.current,
          adjustmentReason,
          entries: emp.rows.map((r: any) => ({
            kpiAssignmentId: r.assignmentId,
            actualResult: Number(entries[r.assignmentId].actual),
            comment: entries[r.assignmentId].comment || undefined,
            version: r.submission?.version,
          })),
        },
      });
      setMsg({ kind: 'ok', text: 'Saved successfully.' });
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  /** Shared per-row view model so the table and the card view stay identical. */
  function viewModel(row: any) {
    const entry = entries[row.assignmentId] ?? { actual: '', comment: '' };
    const atts = attachments[row.assignmentId] ?? [];
    const saved = row.submission && row.submission.submissionStatus !== 'DRAFT';
    // Staff must not see a live score either - that would defeat hiding the
    // saved one until compliance signs off.
    const preview = emp.canSubmit && emp.scoresVisible ? previewScore(row, entry.actual) : null;
    return {
      entry,
      atts,
      saved,
      score: emp.scoresVisible ? (preview?.score ?? (saved ? row.submission.calculatedScore : null)) : null,
      perf: emp.scoresVisible ? (preview?.perf ?? (saved ? row.submission.performanceStatus : null)) : null,
      subStatus: row.submission?.submissionStatus ?? 'NOT_STARTED',
      isOpen: !!expanded[row.assignmentId],
    };
  }

  const setActual = (id: string, v: string) =>
    setEntries((p) => ({ ...p, [id]: { ...(p[id] ?? { actual: '', comment: '' }), actual: v } }));
  const setComment = (id: string, v: string) =>
    setEntries((p) => ({ ...p, [id]: { ...(p[id] ?? { actual: '', comment: '' }), comment: v } }));
  const toggle = (id: string) => setExpanded((p) => ({ ...p, [id]: !p[id] }));
  const toggleComments = (id: string) => setCommentsOpen((p) => ({ ...p, [id]: !p[id] }));

  const submitButton = emp.canSubmit && (
    <button
      className="btn-primary w-full sm:w-auto"
      onClick={submitAll}
      disabled={busy || !allFilled || !allAttached}
      title={!allFilled ? 'Enter all actual results' : !allAttached ? 'Every KPI needs at least one attachment' : ''}
    >
      {busy ? 'Saving…' : emp.hasExisting ? 'Update' : 'Submit'}
    </button>
  );

  const total = emp.rows.length;
  const submittedCount = emp.rows.filter(
    (r: any) => r.submission && r.submission.submissionStatus !== 'DRAFT'
  ).length;
  const belowCount = emp.rows.filter(
    (r: any) => r.submission?.performanceStatus === 'BELOW_THRESHOLD'
  ).length;

  const progressBadge = emp.onVacation
    ? { cls: 'bg-sky-100 text-sky-700', text: '🏖 On Vacation' }
    : submittedCount === 0
      ? { cls: 'bg-slate-100 text-slate-500', text: 'Not started' }
      : submittedCount < total
        ? { cls: 'bg-amber-100 text-amber-700', text: `${submittedCount}/${total} submitted` }
        : { cls: 'bg-emerald-100 text-emerald-700', text: 'Complete' };

  async function approve() {
    setMsg(null);
    setBusy(true);
    try {
      const res = await api('/api/approvals', {
        body: { employeeProfileId: emp.profile.id, month },
      });
      setApprovedNow({ stage: res.stage, stageLabel: res.stageLabel });
      setMsg({ kind: 'ok', text: `Approved. Now: ${res.stageLabel}.` });
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  // Always on show next to Submit so it can be found, but greyed out until the
  // month actually holds something - hiding it altogether left people hunting
  // for a button that was simply not applicable yet.
  const hasRecorded = emp.rows.some((r: any) => r.submission);
  const clearAllButton = emp.canSubmit && (
    <button
      className="btn-secondary w-full sm:w-auto !text-red-600 !border-red-200 hover:!bg-red-50"
      onClick={clearMonth}
      disabled={busy || !hasRecorded}
      title={
        hasRecorded
          ? `Delete everything ${emp.profile.fullName} has recorded for ${month}`
          : `Nothing is recorded for ${month} yet, so there is nothing to clear`
      }
    >
      {busy ? 'Working…' : '✕ Clear all'}
    </button>
  );

  // Only a reviewer/admin sees this - see canMoveMonth server-side. The
  // employee whose own mix-up this fixes is deliberately not offered it.
  const moveMonthButton = emp.canMoveMonth && (
    <button
      className="btn-secondary w-full sm:w-auto"
      onClick={() => setMoveTo(month)}
      disabled={busy || !hasRecorded}
      title={
        hasRecorded
          ? `Move ${emp.profile.fullName}'s ${month} results to a different month`
          : `Nothing is recorded for ${month} yet, so there is nothing to move`
      }
    >
      ↷ Move month
    </button>
  );

  /**
   * Excuses this employee from this one month entirely - no KPI is due from
   * them, and nothing about them counts toward compliance/scoring stats,
   * without touching anything they may have already recorded (it is simply
   * not shown/counted while this is set, and reappears if cancelled). Same
   * authority as Move month: a reviewer's call on someone else's behalf.
   */
  async function toggleVacation() {
    setMsg(null);
    setBusy(true);
    try {
      await api('/api/vacations', {
        method: emp.onVacation ? 'DELETE' : 'POST',
        body: { employeeProfileId: emp.profile.id, month },
      });
      setMsg({ kind: 'ok', text: emp.onVacation ? `Vacation cancelled for ${month}.` : `Marked on vacation for ${month}.` });
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  const vacationButton = emp.canMarkVacation && (
    <button
      className="btn-secondary w-full sm:w-auto"
      onClick={toggleVacation}
      disabled={busy}
      title={
        emp.onVacation
          ? `Cancel ${emp.profile.fullName}'s vacation for ${month}`
          : `Mark ${emp.profile.fullName} on vacation for ${month} - no KPI will be due from them and it won't count against completion stats`
      }
    >
      {busy ? 'Working…' : emp.onVacation ? '🏖 Cancel vacation' : '🏖 Mark vacation'}
    </button>
  );

  /**
   * Takes the employee off the screen entirely - meant for rows left behind by
   * testing. The server refuses to delete anyone who has results recorded and
   * hides them instead, so this cannot quietly destroy real history.
   */
  async function removeEmployee() {
    const ok = confirm(
      `Remove ${emp.profile.fullName} (${emp.profile.employeeId}) from the system?\n\n` +
        `If nothing has ever been recorded for them, the record and its ${total} KPI assignment${total === 1 ? '' : 's'} are deleted permanently.\n` +
        `If they do have results, those are kept and the employee is only hidden from the screens.`
    );
    if (!ok) return;

    setBusy(true);
    try {
      const res = await api(`/api/employees/${emp.profile.id}`, { method: 'DELETE', body: {} });
      setMsg({
        kind: 'ok',
        text:
          res.mode === 'deleted'
            ? `${res.employeeName} deleted.`
            : `${res.employeeName} hidden. ${res.reason}`,
      });
      onSaved();
    } catch (err: any) {
      setMsg({ kind: 'err', text: err.message });
    } finally {
      setBusy(false);
    }
  }

  const removeButton = isAdmin && (
    <button
      className="btn-secondary w-full sm:w-auto !text-red-600 !border-red-200 hover:!bg-red-50"
      onClick={removeEmployee}
      disabled={busy}
      title={`Remove ${emp.profile.fullName} from the system - deleted outright only if nothing was ever recorded for them`}
    >
      {busy ? 'Working…' : '🗑 Remove employee'}
    </button>
  );

  const approveButton = emp.canApproveAs && !approvedNow && (
    <button className="btn-primary w-full sm:w-auto" onClick={approve} disabled={busy}>
      {busy ? 'Working…' : '✓ ' + (LEVEL_LABEL[emp.canApproveAs] ?? 'Approve')}
    </button>
  );

  return (
    <div
      id={`emp-${emp.profile.id}`}
      className={`card ${simple ? '' : 'overflow-hidden'} scroll-mt-4 ${
        highlighted ? 'ring-2 ring-brand-500 ring-offset-1' : ''
      }`}
    >
      {/* Header — click to expand this employee's KPIs */}
      <div className={`bg-slate-50 ${open ? 'border-b border-slate-200' : ''}`}>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={open}
          className="w-full text-left px-3 py-2.5 hover:bg-slate-100 transition-colors"
        >
          <div className="flex items-center gap-2">
            <span className={`text-slate-400 text-xs shrink-0 transition-transform ${open ? 'rotate-90' : ''}`}>▶</span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span className="font-semibold text-slate-800 text-sm">{emp.profile.fullName}</span>
                <span className={`badge ${progressBadge.cls}`}>{progressBadge.text}</span>
                {(approvedNow ?? emp.approval) && (
                  <span className={`badge ${STAGE_BADGE[(approvedNow ?? emp.approval).stage] ?? 'bg-slate-100 text-slate-600'}`}>
                    {(approvedNow ?? emp.approval).stageLabel}
                  </span>
                )}
                {emp.complete && emp.finalScore !== null && (
                  <span className="badge bg-brand-100 text-brand-700 font-bold">Final {fmt(emp.finalScore)}%</span>
                )}
                {!emp.scoresVisible && submittedCount > 0 && (
                  <span className="badge bg-slate-100 text-slate-500" title="Your scores appear once compliance has approved this month.">
                    Score hidden until approved
                  </span>
                )}
                {belowCount > 0 && (
                  <span className="badge bg-red-100 text-red-700">{belowCount} below</span>
                )}
                {!emp.weightsValid && (
                  <span
                    className="badge bg-amber-100 text-amber-700"
                    title={`The ${total} KPI${total === 1 ? '' : 's'} due in ${month} add up to ${emp.totalWeight}% instead of 100%, so the score for this month cannot come out right. Fix the weights under Admin → Assignments.`}
                  >
                    ⚠ Weights {emp.totalWeight}%
                  </span>
                )}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5 truncate">
                {emp.profile.employeeId} · {emp.profile.position ?? '—'} · {emp.profile.departmentName ?? 'No dept'} · {total} KPI{total === 1 ? '' : 's'}
              </div>
            </div>
          </div>
        </button>

        {open && (
          <div className="px-3 pb-2.5 -mt-1">
            <div className="hidden sm:flex items-center gap-2">
              {!simple && submitButton}
              {approveButton}
              {clearAllButton}
              {moveMonthButton}
              {vacationButton}
              {removeButton}
            </div>
            {/* Employee -> line manager -> department manager -> compliance, with
                who, when, how long and any stage deadline (display only). */}
            {emp.workflow && !emp.onVacation ? (
              <SubmissionLifecycle workflow={emp.workflow} />
            ) : (
              emp.approval && (
                <div className="text-[11px] text-slate-400 mt-1.5">
                  Submitted {new Date(emp.approval.submittedAt).toLocaleDateString()}
                  {emp.approval.lineManagerAt && ` · line manager ${new Date(emp.approval.lineManagerAt).toLocaleDateString()}`}
                  {emp.approval.departmentManagerAt && ` · dept manager ${new Date(emp.approval.departmentManagerAt).toLocaleDateString()}`}
                  {emp.approval.complianceAt && ` · compliance ${new Date(emp.approval.complianceAt).toLocaleDateString()}`}
                </div>
              )
            )}
            {msg && (
              <div className={`text-xs mt-1.5 ${msg.kind === 'ok' ? 'text-emerald-600' : 'text-red-600'}`}>{msg.text}</div>
            )}
          </div>
        )}
      </div>

      {!open ? null : emp.onVacation ? (
        <div className="px-3 py-4 text-sm text-slate-500 space-y-2">
          <div>🏖 {emp.profile.fullName} is on vacation for {month} - no KPI is due from them this month.</div>
          {/* The header's action row is desktop-only (hidden sm:flex) and the
              mobile action bar below lives inside the non-vacation branch, so
              this is the only way to cancel vacation from a phone. */}
          <div className="sm:hidden">{vacationButton}</div>
        </div>
      ) : (
      <>
      {/* Bulk review: tick KPIs, then approve or reject them together */}
      {selectableRows.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b border-slate-100 bg-slate-50/60 text-[12.5px]">
          <label className="inline-flex items-center gap-1.5 text-slate-600">
            <input
              type="checkbox"
              checked={selectedRows.length === selectableRows.length}
              onChange={(e) =>
                setSelected(e.target.checked ? Object.fromEntries(selectableRows.map((r: any) => [r.assignmentId, true])) : {})
              }
            />
            Select all
          </label>
          {selectedRows.length > 0 && (
            <>
              <span className="text-slate-500">{selectedRows.length} selected</span>
              <button className="btn-primary btn-xs" disabled={busy} onClick={bulkApprove}>✓ Approve selected</button>
              <button
                className="btn-secondary btn-xs !text-red-600 !border-red-200 hover:!bg-red-50"
                disabled={busy}
                onClick={() => openReject(selectedRows)}
              >
                ✕ Reject selected…
              </button>
            </>
          )}
        </div>
      )}

      {simple && (
        <>
          <NextStep
            total={emp.rows.length}
            needResult={needResult.length}
            needEvidence={needEvidence.length}
            returned={returnedRows.length}
            rows={emp.rows}
            hasExisting={!!emp.hasExisting}
          />
          <div className="grid md:grid-cols-2 gap-3 p-3">
            {emp.rows.map((row: any) => {
              const vm = viewModel(row);
              const st = friendlyStatus(row);
              const editable = rowEditable(row);
              return (
                <div key={row.assignmentId} className="rounded-xl border border-slate-200 bg-white p-4 flex flex-col gap-3">
                  <div className="flex items-start gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[11px] text-slate-400">{row.kpi.code}</span>
                        <DetailsButton open={vm.isOpen} onClick={() => toggle(row.assignmentId)} />
                      </div>
                      <div className="text-[15px] font-semibold text-slate-800 leading-snug mt-1">{row.kpi.name}</div>
                      {(row.kpi.strategicPillar || row.projectReference) && (
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px]">
                          {row.kpi.strategicPillar && (
                            <span className="badge bg-slate-100 text-slate-600">{pillarLabel(row.kpi.strategicPillar)}</span>
                          )}
                          {row.projectReference && <span className="text-blue-600">Project: {row.projectReference}</span>}
                        </div>
                      )}
                      <div className="text-[12px] text-slate-500 mt-0.5">
                        Target <b className="text-slate-700">{fmt(row.target)}</b> · Weight{' '}
                        <b className="text-slate-700">{fmt(row.weight)}%</b> ·{' '}
                        {row.kpi.varianceIndicator === 'U' ? '↑ higher is better' : '↓ lower is better'}
                      </div>
                    </div>
                    <span className={`badge shrink-0 ${st.cls}`}>{st.label}</span>
                  </div>

                  <ReviewNote row={row} />

                  <div>
                    <div className="text-[10.5px] uppercase tracking-wide text-slate-400 mb-1">Your result</div>
                    <div className="flex items-center gap-3">
                      {editable ? (
                        <input
                          type="number"
                          inputMode="decimal"
                          step="any"
                          className="input !py-2.5 !text-lg font-semibold w-full max-w-[220px]"
                          placeholder="Enter result"
                          value={vm.entry.actual}
                          onChange={(e) => setActual(row.assignmentId, e.target.value)}
                        />
                      ) : (
                        <div className="text-2xl font-bold text-slate-800">
                          {vm.saved ? fmt(row.submission.actualResult) : '—'}
                        </div>
                      )}
                      {vm.score !== null && vm.score !== undefined && (
                        <div className="text-[12px] text-slate-500">
                          Score <b className="text-slate-800 text-sm">{fmt(vm.score)}%</b>
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <div className="text-[10.5px] uppercase tracking-wide text-slate-400 mb-1">Evidence</div>
                    <div className="flex flex-wrap items-center gap-2">
                      <AttachButton
                        canEdit={editable}
                        attachments={vm.atts}
                        onUpload={(files) => uploadFiles(row.assignmentId, files)}
                        uploading={!!uploading[row.assignmentId]}
                      />
                      <ClearButton
                        show={editable}
                        hasResult={!!row.submission}
                        busy={!!clearing[row.assignmentId]}
                        onClear={() => clearRow(row)}
                      />
                    </div>
                    {vm.atts.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[12px]">
                        {vm.atts.map((a: any) => (
                          <a
                            key={a.id}
                            className="text-brand-600 hover:underline truncate max-w-[200px]"
                            href={`/api/attachments/${a.id}?mode=view`}
                            target="_blank"
                            rel="noopener noreferrer"
                          >
                            📎 {a.originalFileName}
                          </a>
                        ))}
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <CommentsButton
                      count={commentCount(row, vm)}
                      open={!!commentsOpen[row.assignmentId]}
                      onClick={() => toggleComments(row.assignmentId)}
                    />
                  </div>
                  <WaitingOn row={row} />

                  {commentsOpen[row.assignmentId] && (
                    <CommentsPanel
                      row={row}
                      vm={vm}
                      canEdit={editable}
                      onComment={(v) => setComment(row.assignmentId, v)}
                    />
                  )}
                  {vm.isOpen && (
                    <RowDetails
                      row={row}
                      vm={vm}
                      canEdit={editable}
                      onRemove={(attId) => removeAttachment(row.assignmentId, attId)}
                    />
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}

      {/* Mobile: one card per KPI */}
      <div className={simple ? 'hidden' : 'lg:hidden divide-y divide-slate-100'}>
        {emp.rows.map((row: any) => {
          const vm = viewModel(row);
          return (
            <div key={row.assignmentId} className="p-3">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <div className="font-mono text-[11px] text-slate-400">{row.kpi.code}</div>
                  <div className="text-[13px] font-medium text-slate-800 leading-snug">{row.kpi.name}</div>
                </div>
                <DetailsButton open={vm.isOpen} onClick={() => toggle(row.assignmentId)} />
              </div>

              <div className="grid grid-cols-4 gap-1 mt-2 text-center">
                {[
                  ['Target', fmt(row.target)],
                  ['Thresh.', fmt(row.threshold)],
                  ['Weight', `${fmt(row.weight)}%`],
                  ['Dir.', row.kpi.varianceIndicator === 'U' ? '↑ U' : '↓ D'],
                ].map(([label, value]) => (
                  <div key={label} className="bg-slate-50 rounded-md py-1">
                    <div className="text-[9.5px] uppercase tracking-wide text-slate-400">{label}</div>
                    <div className="text-[12px] font-semibold text-slate-700">{value}</div>
                  </div>
                ))}
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                {rowEditable(row) ? (
                  <input
                    type="number"
                    inputMode="decimal"
                    step="any"
                    className="input flex-1 !py-2"
                    placeholder="Actual result"
                    value={vm.entry.actual}
                    onChange={(e) => setActual(row.assignmentId, e.target.value)}
                  />
                ) : (
                  <div className="flex-1 text-sm">
                    Actual: <b>{vm.saved ? fmt(row.submission.actualResult) : '—'}</b>
                  </div>
                )}
                {vm.score !== null && vm.score !== undefined && (
                  <div className="text-right shrink-0">
                    <div className="text-[9.5px] uppercase tracking-wide text-slate-400">Score</div>
                    <div className="text-[15px] font-bold text-slate-800">{fmt(vm.score)}%</div>
                  </div>
                )}
              </div>

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <AttachButton
                  canEdit={rowEditable(row)}
                  attachments={vm.atts}
                  onUpload={(files) => uploadFiles(row.assignmentId, files)}
                  uploading={!!uploading[row.assignmentId]}
                />
                <ClearButton
                  show={rowEditable(row)}
                  hasResult={!!row.submission}
                  busy={!!clearing[row.assignmentId]}
                  onClear={() => clearRow(row)}
                />
                <span className={`badge ${SUB_BADGE[vm.subStatus] ?? 'bg-slate-100 text-slate-500'}`}>
                  {vm.subStatus.replace(/_/g, ' ')}
                </span>
                {/* A DRAFT carries the default PENDING_LINE_MANAGER stage but
                    is not in the chain yet, so showing "Awaiting line manager"
                    beside it claimed a review that nobody owes. */}
                {row.submission?.stage && vm.subStatus !== 'DRAFT' && (
                  <span className={`badge ${STAGE_BADGE[row.submission.stage] ?? 'bg-slate-100 text-slate-600'}`}>
                    {row.submission.stageLabel}
                  </span>
                )}
                {vm.perf && <span className={`badge ${PERF_BADGE[vm.perf]}`}>{PERF_LABEL[vm.perf]}</span>}
              </div>

              <WaitingOn row={row} />
              <ReviewNote row={row} />

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <CommentsButton
                  count={commentCount(row, vm)}
                  open={!!commentsOpen[row.assignmentId]}
                  onClick={() => toggleComments(row.assignmentId)}
                />
                <RowActions
                  row={row}
                  busy={!!rowBusy[row.assignmentId]}
                  onEdit={() => openRowEdit(row)}
                  onApprove={() => approveRow(row)}
                  onRevert={() => revertRow(row)}
                  onReject={() => openReject([row])}
                  selected={!!selected[row.assignmentId]}
                  onSelect={(v: boolean) => setSelected((p) => ({ ...p, [row.assignmentId]: v }))}
                />
              </div>

              {commentsOpen[row.assignmentId] && (
                <CommentsPanel
                  row={row}
                  vm={vm}
                  canEdit={rowEditable(row)}
                  onComment={(v) => setComment(row.assignmentId, v)}
                />
              )}
              {vm.isOpen && (
                <RowDetails
                  row={row}
                  vm={vm}
                  canEdit={rowEditable(row)}
                  onRemove={(attId) => removeAttachment(row.assignmentId, attId)}
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Desktop: one row per KPI */}
      <div className={simple ? 'hidden' : 'hidden lg:block space-y-3 p-3'}>
        {emp.rows.map((row: any) => {
          const vm = viewModel(row);
          return (
            <KpiRow
              key={row.assignmentId}
              row={row}
              vm={vm}
              editable={rowEditable(row)}
              busy={!!rowBusy[row.assignmentId]}
              uploading={!!uploading[row.assignmentId]}
              commentsOpen={!!commentsOpen[row.assignmentId]}
              selected={!!selected[row.assignmentId]}
              onSelect={(v: boolean) => setSelected((p) => ({ ...p, [row.assignmentId]: v }))}
              onToggleDetails={() => toggle(row.assignmentId)}
              onToggleComments={() => toggleComments(row.assignmentId)}
              onActual={(v: string) => setActual(row.assignmentId, v)}
              onUpload={(files) => uploadFiles(row.assignmentId, files)}
              onClear={() => clearRow(row)}
              clearing={!!clearing[row.assignmentId]}
              onEdit={() => openRowEdit(row)}
              onApprove={() => approveRow(row)}
              onReject={() => openReject([row])}
              onRevert={() => revertRow(row)}
              commentsPanel={
                <CommentsPanel row={row} vm={vm} canEdit={rowEditable(row)} onComment={(v) => setComment(row.assignmentId, v)} />
              }
              detailsPanel={
                <RowDetails row={row} vm={vm} canEdit={rowEditable(row)} onRemove={(attId) => removeAttachment(row.assignmentId, attId)} />
              }
            />
          );
        })}
      </div>

      {simple && emp.canSubmit && (
        <div className="sticky bottom-0 z-20 border-t border-slate-200 bg-white/95 backdrop-blur px-3 py-2.5 flex flex-wrap items-center gap-3 rounded-b-lg">
          <div className="text-[12.5px] text-slate-600 flex-1 min-w-[180px]">
            {needResult.length === 0 && needEvidence.length === 0 ? (
              <span className="text-emerald-700 font-medium">
                Everything is filled in{emp.hasExisting ? ' - press Update to save your changes.' : ' - ready to submit.'}
              </span>
            ) : (
              <>
                {needResult.length > 0 && (
                  <div>Enter a result for <b>{needResult.map((r: any) => r.kpi.code).join(', ')}</b></div>
                )}
                {needEvidence.length > 0 && (
                  <div>Attach evidence to <b>{needEvidence.map((r: any) => r.kpi.code).join(', ')}</b></div>
                )}
              </>
            )}
          </div>
          {submitButton}
        </div>
      )}

      {/* Mobile action bar */}
      {!simple && (emp.canSubmit || emp.canApproveAs || emp.canMarkVacation || isAdmin) && (
        <div className="sm:hidden p-3 border-t border-slate-200 bg-slate-50 space-y-2">
          {submitButton}
          {approveButton}
          {clearAllButton}
          {moveMonthButton}
          {vacationButton}
          {removeButton}
        </div>
      )}
      </>
      )}

      {/* Per-KPI edit — this row only, whatever the rest of the card is doing */}
      {editRow && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !rowBusy[editRow.assignmentId] && setEditRow(null)}
        >
          <div
            className="card w-full sm:max-w-md p-5 space-y-3 rounded-b-none sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h3 className="font-bold text-slate-800">Edit {editRow.code}</h3>
              <p className="text-[12px] text-slate-500 mt-0.5">{editRow.name}</p>
            </div>

            <div className="rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-[12px] text-slate-600 flex flex-wrap gap-x-4 gap-y-1">
              <span>Target <b>{fmt(editRow.target)}</b></span>
              <span>Threshold <b>{fmt(editRow.threshold)}</b></span>
              <span>Stage <b>{editRow.stageLabel}</b></span>
            </div>

            <div>
              <label className="label">Actual result</label>
              <input
                type="number"
                step="any"
                className="input w-full"
                value={editRow.actual}
                onChange={(e) => setEditRow({ ...editRow, actual: e.target.value })}
                autoFocus
              />
            </div>
            <div>
              <label className="label">Comment</label>
              <textarea
                className="input w-full"
                rows={2}
                value={editRow.comment}
                onChange={(e) => setEditRow({ ...editRow, comment: e.target.value })}
              />
            </div>

            {editRow.needsReason && Number(editRow.actual) !== Number(editRow.original) && (
              <div>
                <label className="label">Justification (required)</label>
                <textarea
                  className="input w-full"
                  rows={2}
                  placeholder="Why is the number changed? Later approvers will see this, with the original figure."
                  value={editRow.reason}
                  onChange={(e) => setEditRow({ ...editRow, reason: e.target.value })}
                />
                <p className="text-[11px] text-slate-400 mt-1">Originally submitted: <b>{editRow.original}</b> — kept on record.</p>
              </div>
            )}

            {editRow.canKeepApproval ? (
              <label className="flex items-start gap-2 text-[12.5px] text-slate-700">
                <input
                  type="checkbox"
                  className="mt-0.5"
                  checked={editRow.resetApproval}
                  onChange={(e) => setEditRow({ ...editRow, resetApproval: e.target.checked })}
                />
                <span>
                  Send back for re-approval
                  <span className="block text-[11px] text-slate-400">
                    Leave unticked to correct the number without disturbing the sign-offs it
                    already has.
                  </span>
                </span>
              </label>
            ) : (
              <p className="text-[11.5px] text-slate-500">
                Changing the number returns this KPI to the start of the approval chain — fresh
                numbers need fresh sign-offs.
              </p>
            )}

            <p className="text-[11px] text-slate-400">
              Only {editRow.code} is affected. The previous value is kept in the audit log.
            </p>

            <div className="flex gap-2 justify-end pt-1">
              <button
                type="button"
                className="btn-secondary"
                disabled={!!rowBusy[editRow.assignmentId]}
                onClick={() => setEditRow(null)}
              >
                Cancel
              </button>
              <button
                className="btn-primary"
                disabled={!!rowBusy[editRow.assignmentId]}
                onClick={saveRowEdit}
              >
                {rowBusy[editRow.assignmentId] ? 'Saving…' : 'Save'}
              </button>
            </div>
          </div>
        </div>
      )}

      {rejectDlg && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !rejectDlg.busy && setRejectDlg(null)}
        >
          <div className="card w-full sm:max-w-md p-5 space-y-3 rounded-b-none sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">
              Reject {rejectDlg.rows.length === 1 ? rejectDlg.rows[0].kpi.code : `${rejectDlg.rows.length} KPIs`} for {emp.profile.fullName}?
            </h3>
            <p className="text-[12.5px] text-slate-500">
              {rejectDlg.rows.some((r: any) => r.submission.canApproveAs === 'COMPLIANCE')
                ? 'Compliance returns it to the manager below, who corrects it and sends it back up.'
                : 'It goes back to the employee, who can edit the result and evidence and resubmit it.'}{' '}
              Nothing is deleted - the current numbers stay on record.
            </p>
            <div>
              <label className="label">Reason (required)</label>
              <textarea
                className="input w-full"
                rows={3}
                autoFocus
                value={rejectDlg.reason}
                onChange={(e) => setRejectDlg({ ...rejectDlg, reason: e.target.value })}
              />
            </div>
            <div>
              <label className="label">Attach files (optional)</label>
              <input
                type="file"
                multiple
                className="text-[12px]"
                onChange={(e) => setRejectDlg({ ...rejectDlg, files: Array.from(e.target.files ?? []).slice(0, MAX_FILES_PER_KPI) })}
              />
              {rejectDlg.files.length > 0 && (
                <div className="text-[11px] text-slate-400 mt-1">{rejectDlg.files.map((x) => x.name).join(', ')}</div>
              )}
            </div>
            {rejectDlg.error && (
              <div role="alert" className="rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">
                {rejectDlg.error}
              </div>
            )}
            <div className="flex gap-2 justify-end pt-1">
              <button className="btn-secondary" disabled={rejectDlg.busy} onClick={() => setRejectDlg(null)}>Cancel</button>
              <button className="btn-danger" disabled={rejectDlg.busy} onClick={submitReject}>
                {rejectDlg.busy ? 'Sending back…' : 'Reject'}
              </button>
            </div>
          </div>
        </div>
      )}

      {moveTo !== null && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !busy && setMoveTo(null)}
        >
          <div className="card w-full sm:max-w-sm p-5 space-y-3 rounded-b-none sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">Move {emp.profile.fullName}&apos;s results</h3>
            <p className="text-[12.5px] text-slate-500">
              Moves every KPI recorded for <b>{month}</b> onto a different month. The values, comments and
              attachments stay the same — only the month changes.
            </p>
            <div>
              <label className="label">Move to</label>
              <input
                type="month"
                className="input w-full"
                value={moveTo}
                onChange={(e) => setMoveTo(e.target.value)}
              />
            </div>
            <div className="flex gap-2 justify-end pt-1">
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => setMoveTo(null)}>Cancel</button>
              <button className="btn-primary" disabled={busy || !moveTo || moveTo === month} onClick={moveMonth}>
                {busy ? 'Moving…' : 'Move'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function RowDetails({
  row,
  vm,
  canEdit,
  onRemove,
}: {
  row: any;
  vm: any;
  canEdit: boolean;
  onRemove: (attId: string) => void;
}) {
  return (
    <div className="grid md:grid-cols-2 gap-3 md:gap-4 text-xs text-slate-600 mt-3 md:mt-0">
      <div className="space-y-1.5">
        <div><span className="font-semibold">Description:</span> {row.kpi.description || '—'}</div>
        <div><span className="font-semibold">Calculation:</span> {row.kpi.calculationMethod || '—'}</div>
        <div><span className="font-semibold">Matrix:</span> {MATRIX_LABEL[row.kpi.matrixType] ?? row.kpi.matrixType}</div>
        <div><span className="font-semibold">Frequency:</span> {row.frequency}</div>
        <div><span className="font-semibold">Form of submission:</span> {row.formOfSubmission || '—'}</div>
        {row.submission && (
          <>
            <div>
              <span className="font-semibold">Submitted by:</span> {row.submission.submittedByName ?? '—'}
              {row.submission.submittedOnBehalf ? ' (on behalf)' : ''}
            </div>
            <div>
              <span className="font-semibold">Submitted at:</span>{' '}
              {new Date(row.submission.submittedAt).toLocaleString()} · v{row.submission.version}
            </div>
            {vm.saved && (
              <div><span className="font-semibold">Weighted score:</span> {fmt(row.submission.weightedScore, 3)}</div>
            )}
          </>
        )}
      </div>
      <div className="space-y-1.5">
        <div className="font-semibold">Attachments ({vm.atts.length})</div>
        {vm.atts.length === 0 && <div className="text-slate-400">No files attached yet — required before submit.</div>}
        {vm.atts.map((a: any) => (
          <div key={a.id} className="flex items-center gap-2">
            <a
              className="text-brand-600 hover:underline truncate flex-1 min-w-0"
              href={`/api/attachments/${a.id}?mode=view`}
              target="_blank"
              rel="noopener noreferrer"
            >
              📎 {a.originalFileName}
            </a>
            <span className="text-slate-400 shrink-0">{(a.fileSize / 1024).toFixed(0)} KB</span>
            <a className="text-brand-600 hover:underline shrink-0" href={`/api/attachments/${a.id}`}>
              download
            </a>
            {canEdit && (
              <button className="text-red-500 hover:underline shrink-0" onClick={() => onRemove(a.id)}>
                remove
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * The five statuses an employee actually thinks in, folded out of the
 * submission status and the approval stage.
 */
function friendlyStatus(row: any): { label: string; cls: string } {
  const sub = row.submission;
  if (!sub || sub.submissionStatus === 'DRAFT') return { label: 'Draft', cls: 'bg-slate-100 text-slate-600' };
  // Approved first: reopening a locked period marks approved results REOPENED.
  if (sub.stage === 'APPROVED') return { label: 'Approved', cls: 'bg-emerald-100 text-emerald-700' };
  if (sub.submissionStatus === 'REJECTED' || sub.submissionStatus === 'REOPENED') {
    return { label: 'Returned for revision', cls: 'bg-red-100 text-red-700' };
  }
  if (sub.stage === 'PENDING_LINE_MANAGER') return { label: 'Submitted', cls: 'bg-brand-100 text-brand-700' };
  return { label: 'Pending approval', cls: 'bg-indigo-100 text-indigo-700' };
}

/** One line at the top of the employee's own card: what to do next, or who has it. */
function NextStep({
  total,
  needResult,
  needEvidence,
  returned,
  rows,
  hasExisting,
}: {
  total: number;
  needResult: number;
  needEvidence: number;
  returned: number;
  rows: any[];
  hasExisting: boolean;
}) {
  const done = total - Math.max(needResult, needEvidence);
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  const approved = rows.filter((r) => r.submission?.stage === 'APPROVED').length;
  const waiting = rows.find((r) => r.submission?.waitingOn && r.submission.stage !== 'APPROVED')?.submission.waitingOn;

  let tone = 'bg-slate-50 text-slate-700 border-slate-200';
  let text: React.ReactNode;
  if (returned > 0) {
    tone = 'bg-red-50 text-red-800 border-red-200';
    text = (
      <>
        <b>{returned} KPI{returned === 1 ? ' was' : 's were'} returned for revision.</b> Read the note on the card, fix it and
        press Update.
      </>
    );
  } else if (approved === total && total > 0) {
    tone = 'bg-emerald-50 text-emerald-800 border-emerald-200';
    text = <b>All {total} KPIs are approved. Nothing more to do this month.</b>;
  } else if (needResult === 0 && needEvidence === 0 && hasExisting) {
    tone = 'bg-brand-50 text-brand-700 border-brand-100';
    text = (
      <>
        <b>Submitted.</b> {waiting ? <>Waiting on <b>{waiting}</b>.</> : 'With the approvers.'}
        {rows.some((r) => r.submission?.canEdit) && ' You can still change your results until the line manager approves.'}
      </>
    );
  } else {
    text = (
      <>
        <b>{total} KPI{total === 1 ? '' : 's'} to submit.</b> Enter each result, attach evidence, then press Submit.
        {' '}{done} of {total} ready.
      </>
    );
  }
  return (
    <div className={`mx-3 mt-3 rounded-lg border px-3 py-2 text-[13px] ${tone}`}>
      <div>{text}</div>
      {!(approved === total && total > 0) && returned === 0 && !(needResult === 0 && needEvidence === 0 && hasExisting) && (
        <div className="mt-1.5 h-1.5 rounded-full bg-slate-200 overflow-hidden">
          <div className="h-full bg-brand-600 transition-all" style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

/** Number of notes on a KPI: the employee's own, a reviewer's adjustment reason, and the approval-trail comments. */
function commentCount(row: any, vm: any): number {
  const sub = row.submission;
  const own = (vm.entry.comment || sub?.comment || '').trim() ? 1 : 0;
  const adj = sub?.adjustmentReason?.trim() ? 1 : 0;
  return own + adj + (sub?.discussion?.length ?? 0);
}

/** A clearly visible way into a KPI's definition, target, matrix and variance. */
function DetailsButton({ open, onClick }: { open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      title="View KPI details: definition, calculation, matrix and variance indicator"
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
        open
          ? 'bg-brand-600 border-brand-600 text-white'
          : 'bg-brand-50 border-brand-100 text-brand-700 hover:bg-brand-100'
      }`}
    >
      <span aria-hidden className="font-serif italic font-bold">i</span> View KPI Details
    </button>
  );
}

/** Its own button, so a conversation can be read without opening the details. */
function CommentsButton({ count, open, onClick }: { count: number; open: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      title={count > 0 ? `${count} comment${count === 1 ? '' : 's'} on this KPI` : 'Comments on this KPI'}
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${
        open
          ? 'bg-slate-700 border-slate-700 text-white'
          : count > 0
            ? 'bg-amber-50 border-amber-200 text-amber-800 hover:bg-amber-100'
            : 'bg-white border-slate-200 text-slate-500 hover:bg-slate-50'
      }`}
    >
      <span aria-hidden>💬</span> Comments{count > 0 ? ` (${count})` : ''}
      {count > 0 && !open && <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-amber-500" />}
    </button>
  );
}

const ACTION_WORDS: Record<string, string> = {
  SUBMITTED: 'Submitted',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
  RETURNED: 'Returned by Compliance',
  VALUES_EDITED: 'Edited',
  REVERTED: 'Sent back a stage',
};

/** The discussion on one KPI, oldest first, with the employee's own note on top. */
function CommentsPanel({
  row,
  vm,
  canEdit,
  onComment,
}: {
  row: any;
  vm: any;
  canEdit: boolean;
  onComment: (v: string) => void;
}) {
  const sub = row.submission;
  const trail: any[] = sub?.discussion ?? [];
  return (
    <div className="text-xs text-slate-600 space-y-2 mt-3 md:mt-0">
      <div className="font-semibold">Comments on {row.kpi.code}</div>
      <div>
        <div className="text-[11px] uppercase tracking-wide text-slate-400">
          Employee note{sub?.submittedByName ? ` · ${sub.submittedByName}` : ''}
        </div>
        {canEdit ? (
          <textarea
            className="input w-full !text-xs"
            rows={2}
            value={vm.entry.comment}
            onChange={(e) => onComment(e.target.value)}
          />
        ) : (
          <div className="whitespace-pre-wrap">{sub?.comment || '—'}</div>
        )}
      </div>
      {sub?.adjustmentReason?.trim() && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-amber-800">
          <b>Score adjusted{sub.adjustedByName ? ` by ${sub.adjustedByName}` : ''}:</b> {sub.adjustmentReason}
        </div>
      )}
      {trail.length === 0 ? (
        <div className="text-slate-400">No reviewer comments yet.</div>
      ) : (
        <ul className="space-y-1.5">
          {trail.map((c, i) => (
            <li key={i} className="rounded-md border border-slate-200 bg-white px-2.5 py-1.5">
              <div className="text-[11px] text-slate-400">
                <b className="text-slate-600">{c.byName ?? 'Someone'}</b> · {ACTION_WORDS[c.action] ?? c.action} ·{' '}
                {new Date(c.at).toLocaleString()}
              </div>
              <div className="whitespace-pre-wrap">{c.text}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ KPI row */

/** One small stroke icon for the Actions menu. */
function MenuIcon({ d }: { d: string }) {
  return (
    <svg viewBox="0 0 20 20" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  );
}
const ICON = {
  check: 'm4 10.5 4 4 8-9',
  x: 'm5 5 10 10M15 5 5 15',
  edit: 'M4 16h3l8.5-8.5a1.8 1.8 0 0 0-3-3L4 13v3Z',
  clip: 'm15.5 9.5-5.6 5.6a3.2 3.2 0 0 1-4.5-4.5l6-6a2.1 2.1 0 0 1 3 3l-6 6a1 1 0 0 1-1.5-1.5l5.4-5.4',
  trash: 'M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6',
  back: 'M8 5 4 9l4 4M4 9h8a4 4 0 0 1 0 8h-2',
  upload: 'M10 13V4m0 0L6.5 7.5M10 4l3.5 3.5M4 15v1h12v-1',
};

interface MenuItem {
  key: string;
  label: string;
  icon: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  title?: string;
}

/**
 * A dropdown that floats above everything else, so it is never clipped by the
 * card or the page it sits in, and opens upward when there is no room below.
 */
function ActionsMenu({ items, busy }: { items: MenuItem[]; busy?: boolean }) {
  const [pos, setPos] = useState<{ top?: number; bottom?: number; right: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!pos) return;
    const close = () => setPos(null);
    const away = (e: MouseEvent) => {
      if (!(e.target as HTMLElement).closest?.('[data-actions-menu]') && !btn.current?.contains(e.target as Node)) close();
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    window.addEventListener('scroll', close, true);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
      window.removeEventListener('scroll', close, true);
    };
  }, [pos]);
  if (items.length === 0) return null;
  const toggle = () => {
    if (pos) return setPos(null);
    const r = btn.current!.getBoundingClientRect();
    const right = window.innerWidth - r.right;
    setPos(window.innerHeight - r.bottom < 60 + items.length * 40 ? { bottom: window.innerHeight - r.top + 6, right } : { top: r.bottom + 6, right });
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        onClick={toggle}
        disabled={busy}
        aria-haspopup="menu"
        aria-expanded={!!pos}
        className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3.5 py-2 text-[13px] font-medium text-white shadow-sm transition-colors hover:bg-brand-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 disabled:opacity-60"
      >
        {busy ? 'Working…' : 'Actions'}
        <svg viewBox="0 0 20 20" className={`h-4 w-4 transition-transform ${pos ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="m5 8 5 5 5-5" />
        </svg>
      </button>
      {pos && (
        <div
          data-actions-menu
          role="menu"
          style={{ position: 'fixed', top: pos.top, bottom: pos.bottom, right: pos.right }}
          className="z-50 w-56 rounded-xl bg-white p-1.5 shadow-xl ring-1 ring-slate-200"
        >
          {items.map((it) => (
            <button
              key={it.key}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              title={it.title}
              onClick={() => {
                setPos(null);
                it.onClick();
              }}
              className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                it.danger ? 'text-red-600 hover:bg-red-50' : 'text-slate-700 hover:bg-slate-50'
              }`}
            >
              <MenuIcon d={it.icon} />
              {it.label}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

const PERF_CHIP: Record<string, { label: string; cls: string; dot: string }> = {
  TARGET_ACHIEVED: { label: 'On Target', cls: 'bg-emerald-50 text-emerald-800', dot: 'bg-emerald-500' },
  BETWEEN_TARGET_AND_THRESHOLD: { label: 'Below Target', cls: 'bg-amber-50 text-amber-800', dot: 'bg-amber-500' },
  BELOW_THRESHOLD: { label: 'Below Threshold', cls: 'bg-red-50 text-red-700', dot: 'bg-red-500' },
};

function achievementClass(score: number | null | undefined): string {
  if (score === null || score === undefined) return 'bg-slate-100 text-slate-400';
  if (score >= 100) return 'bg-emerald-100 text-emerald-700';
  if (score >= 60) return 'bg-amber-100 text-amber-700';
  return 'bg-red-100 text-red-700';
}

/**
 * One KPI as a single row: what it is, the numbers, how it scored, where it
 * stands and who has to move it next - with every action behind one menu.
 * Desktop only; phones keep the stacked card.
 */
function KpiRow({
  row,
  vm,
  editable,
  busy,
  uploading,
  commentsOpen,
  selected,
  onSelect,
  onToggleDetails,
  onToggleComments,
  onActual,
  onUpload,
  onClear,
  clearing,
  onEdit,
  onApprove,
  onReject,
  onRevert,
  commentsPanel,
  detailsPanel,
}: {
  row: any;
  vm: any;
  editable: boolean;
  busy: boolean;
  uploading: boolean;
  commentsOpen: boolean;
  selected: boolean;
  onSelect: (v: boolean) => void;
  onToggleDetails: () => void;
  onToggleComments: () => void;
  onActual: (v: string) => void;
  onUpload: (files: File[]) => void;
  onClear: () => void;
  clearing: boolean;
  onEdit: () => void;
  onApprove: () => void;
  onReject: () => void;
  onRevert: () => void;
  commentsPanel: React.ReactNode;
  detailsPanel: React.ReactNode;
}) {
  const sub = row.submission;
  const fileInput = useRef<HTMLInputElement>(null);
  const nFiles = vm.atts.length;
  const canAttach = editable && nFiles < MAX_FILES_PER_KPI;
  const perf = vm.perf ? PERF_CHIP[vm.perf] : null;
  const who = sub?.waitingOn;
  const selectable = !!sub && (!!sub.canApproveAs || !!sub.canReject);

  const items: MenuItem[] = [];
  if (sub?.canApproveAs)
    items.push({ key: 'approve', label: 'Approve', icon: ICON.check, onClick: onApprove, title: `${LEVEL_LABEL[sub.canApproveAs] ?? 'Approve'} - this KPI only` });
  if (sub?.canReject)
    items.push({ key: 'reject', label: sub.canApproveAs === 'COMPLIANCE' ? 'Return' : 'Reject', icon: ICON.x, onClick: onReject, danger: true });
  if (sub?.canEdit) items.push({ key: 'edit', label: 'Edit', icon: ICON.edit, onClick: onEdit, title: `Edit ${row.kpi.code} on its own` });
  if (canAttach)
    items.push({ key: 'attach', label: 'Attach files', icon: ICON.upload, onClick: () => fileInput.current?.click(), title: `Up to ${MAX_FILES_PER_KPI - nFiles} more` });
  if (sub || editable) items.push({ key: 'files', label: 'Manage attachments', icon: ICON.clip, onClick: onToggleDetails });
  if (sub?.canRevert) items.push({ key: 'revert', label: 'Back one stage', icon: ICON.back, onClick: onRevert });
  if (editable && sub) items.push({ key: 'clear', label: 'Clear', icon: ICON.trash, onClick: onClear, danger: true, title: 'Delete this result and its attachments' });

  return (
    <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 px-4 py-3.5 xl:flex-nowrap">
        {selectable && (
          <input
            type="checkbox"
            className="h-4 w-4 shrink-0 rounded border-slate-300"
            checked={selected}
            onChange={(e) => onSelect(e.target.checked)}
            aria-label={`Select ${row.kpi.code}`}
            title="Select for a bulk approve or reject"
          />
        )}

        {/* What it is */}
        <div className="min-w-0 flex-1 basis-[230px]">
          <div className="flex items-center gap-3">
            <span className="shrink-0 rounded-lg bg-brand-50 px-2.5 py-1 font-mono text-[13px] font-semibold text-brand-700">{row.kpi.code}</span>
            <span className="truncate text-[15px] font-semibold text-slate-800" title={row.kpi.name}>{row.kpi.name}</span>
          </div>
          <div className="mt-2 flex flex-wrap gap-2">
            <DetailsButton open={vm.isOpen} onClick={onToggleDetails} />
            <CommentsButton count={commentCount(row, vm)} open={commentsOpen} onClick={onToggleComments} />
          </div>
        </div>

        {/* The numbers */}
        <dl className="flex shrink-0 items-center gap-3.5 text-center">
          <div>
            <dt className="text-[11.5px] text-slate-500">Target</dt>
            <dd className="mt-0.5 text-[17px] tabular-nums text-slate-800">{fmt(row.target)}</dd>
          </div>
          <div>
            <dt className="text-[11.5px] text-slate-500">Threshold</dt>
            <dd className="mt-0.5 text-[17px] tabular-nums text-slate-800">{fmt(row.threshold)}</dd>
          </div>
          <div>
            <dt className="text-[11.5px] text-slate-500">Actual</dt>
            <dd className="mt-0.5 text-[17px] tabular-nums text-slate-800">
              {editable ? (
                <input
                  type="number"
                  step="any"
                  aria-label={`Actual result for ${row.kpi.code}`}
                  className="input w-[72px] !py-1 text-center"
                  value={vm.entry.actual}
                  onChange={(e) => onActual(e.target.value)}
                />
              ) : vm.saved ? (
                fmt(sub.actualResult)
              ) : (
                '—'
              )}
            </dd>
          </div>
          <div>
            <dt className="text-[11.5px] text-slate-500">Weight</dt>
            <dd className="mt-0.5 text-[17px] tabular-nums text-slate-800">{fmt(row.weight)}</dd>
          </div>
          <div>
            <dt className="text-[11.5px] text-slate-500">Var.</dt>
            <dd className="mt-0.5">
              <span
                className="inline-flex items-center rounded-md bg-slate-100 px-2 py-0.5 text-[13px] font-medium text-slate-700"
                title={row.kpi.varianceIndicator === 'U' ? 'Higher is better' : 'Lower is better'}
              >
                {row.kpi.varianceIndicator === 'U' ? '↑ U' : '↓ D'}
              </span>
            </dd>
          </div>
        </dl>

        {/* How it scored */}
        <div className="shrink-0 border-l border-slate-200 pl-4 text-center">
          <div className="text-[11.5px] text-slate-500">Achievement</div>
          <div className={`mt-1 inline-block min-w-[72px] rounded-full px-2.5 py-1 text-[15px] font-semibold tabular-nums ${achievementClass(vm.score)}`}>
            {vm.score !== null && vm.score !== undefined ? `${fmt(vm.score)}%` : '—'}
          </div>
        </div>

        {/* Where it stands */}
        <div className="min-w-[170px] flex-1 basis-[190px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded-full px-3 py-1 text-[13px] font-medium ${SUB_BADGE[vm.subStatus] ?? 'bg-slate-100 text-slate-500'}`}>
              {vm.subStatus.charAt(0) + vm.subStatus.slice(1).toLowerCase().replace(/_/g, ' ')}
            </span>
            {sub?.stage === 'APPROVED' && (
              <span className="rounded-full bg-emerald-100 px-3 py-1 text-[13px] font-medium text-emerald-700">Approved</span>
            )}
            {perf && (
              <span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-[13px] font-medium ${perf.cls}`}>
                <i className={`h-2 w-2 rounded-full ${perf.dot}`} aria-hidden />
                {perf.label}
              </span>
            )}
          </div>
          {who && (
            <div className="mt-2 flex items-start gap-1.5 text-[12.5px] text-slate-500">
              <svg viewBox="0 0 20 20" className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
                <circle cx="10" cy="7" r="3" />
                <path d="M4 16c.8-3 3.2-4 6-4s5.2 1 6 4" />
              </svg>
              <span>
                Waiting on: <b className="font-medium text-slate-700">{who}</b>
              </span>
            </div>
          )}
        </div>

        {/* Evidence and actions */}
        <button
          type="button"
          onClick={onToggleDetails}
          title={nFiles === 0 ? 'No files attached' : `${nFiles} file${nFiles === 1 ? '' : 's'} attached`}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-3 py-2 text-[13.5px] ${
            nFiles === 0 && editable ? 'border-red-200 bg-red-50 text-red-600' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
          }`}
        >
          <MenuIcon d={ICON.clip} />
          {uploading ? '…' : nFiles}
        </button>
        <input
          ref={fileInput}
          type="file"
          multiple
          className="hidden"
          onChange={(e) => {
            const files = Array.from(e.target.files ?? []);
            if (files.length) onUpload(files);
            e.target.value = '';
          }}
        />
        <div className="shrink-0">
          <ActionsMenu items={items} busy={busy || clearing || uploading} />
        </div>
      </div>

      <div className="px-4 pb-3 empty:hidden"><ReviewNote row={row} /></div>
      {commentsOpen && <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-3">{commentsPanel}</div>}
      {vm.isOpen && <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-3">{detailsPanel}</div>}
    </div>
  );
}

/** Where a KPI is stuck and who has to move it next. */
function WaitingOn({ row, compact = false }: { row: any; compact?: boolean }) {
  const who = row.submission?.waitingOn;
  if (!who) return null;
  return (
    <div className={compact ? 'text-[10.5px] text-slate-500 leading-tight max-w-[170px]' : 'mt-1.5 text-[12px] text-slate-500'}>
      Waiting on: <b className="text-slate-700">{who}</b>
    </div>
  );
}

function RowGroup({ children }: { children: React.ReactNode }) {
  return <>{children}</>;
}

const MAX_FILES_PER_KPI = 5;

/**
 * Per-KPI review actions. Each one acts on this row alone - approving,
 * correcting or sending back one KPI never touches the others the employee
 * holds. What appears is decided server-side per row (see canApproveAs /
 * canRevert / canEdit in the submissions API).
 */
function RowActions({
  row,
  busy,
  onEdit,
  onApprove,
  onRevert,
  onReject,
  selected,
  onSelect,
}: {
  row: any;
  busy: boolean;
  onEdit: () => void;
  onApprove: () => void;
  onRevert: () => void;
  onReject: () => void;
  selected: boolean;
  onSelect: (v: boolean) => void;
}) {
  const sub = row.submission;
  if (!sub) return null;
  const showEdit = sub.canEdit;
  const showApprove = !!sub.canApproveAs;
  const showReject = !!sub.canReject;
  const showRevert = sub.canRevert;
  if (!showEdit && !showApprove && !showRevert && !showReject) return null;

  return (
    <span className="inline-flex items-center gap-1">
      {(showApprove || showReject) && (
        <input
          type="checkbox"
          className="mr-0.5"
          checked={selected}
          onChange={(e) => onSelect(e.target.checked)}
          aria-label={`Select ${row.kpi.code}`}
          title="Select for a bulk approve or reject"
        />
      )}
      {showEdit && (
        <button
          className="btn-secondary btn-xs"
          onClick={onEdit}
          disabled={busy}
          title={`Edit ${row.kpi.code} on its own`}
        >
          ✎ Edit
        </button>
      )}
      {showApprove && (
        <button
          className="btn-primary btn-xs"
          onClick={onApprove}
          disabled={busy}
          title={`${LEVEL_LABEL[sub.canApproveAs] ?? 'Approve'} — this KPI only`}
        >
          {busy ? '…' : '✓ Approve'}
        </button>
      )}
      {showReject && (
        <button
          className="btn-secondary btn-xs !text-red-600 !border-red-200 hover:!bg-red-50"
          onClick={onReject}
          disabled={busy}
          title={
            sub.canApproveAs === 'COMPLIANCE'
              ? `Return ${row.kpi.code} to the manager with your comments`
              : `Send ${row.kpi.code} back to the employee with your comments`
          }
        >
          ✕ {sub.canApproveAs === 'COMPLIANCE' ? 'Return' : 'Reject'}
        </button>
      )}
      {showRevert && (
        <button
          className="btn-secondary btn-xs !text-amber-700 !border-amber-200 hover:!bg-amber-50"
          onClick={onRevert}
          disabled={busy}
          title={`Send ${row.kpi.code} back one stage (administrator)`}
        >
          ↩ Back
        </button>
      )}
    </span>
  );
}

/**
 * What the person looking at this KPI needs to know before anything else: why
 * it was sent back to them (with any files the reviewer attached), or that a
 * reviewer changed the number and what it originally was.
 */
function ReviewNote({ row }: { row: any }) {
  const sub = row.submission;
  if (!sub) return null;
  const files = (sub.attachments ?? []).filter((a: any) => a.kind === 'REVIEW');
  const adjusted = sub.originalActualResult !== null && sub.originalActualResult !== undefined;
  if (!sub.review && !adjusted) return null;
  return (
    <div className="mt-2 space-y-1.5">
      {sub.review && (
        <div className="rounded-md border border-red-200 bg-red-50 px-2.5 py-1.5 text-[12px] text-red-800">
          <div className="font-semibold">
            {sub.review.kind === 'RETURNED' ? 'Returned by Compliance' : 'Rejected'}
            {sub.review.byName ? ` by ${sub.review.byName}` : ''} — fix and resubmit
          </div>
          <div className="whitespace-pre-wrap">{sub.review.reason}</div>
          {files.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5">
              {files.map((a: any) => (
                <a
                  key={a.id}
                  className="text-brand-600 hover:underline"
                  href={`/api/attachments/${a.id}?mode=view`}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  📎 {a.originalFileName}
                </a>
              ))}
            </div>
          )}
        </div>
      )}
      {adjusted && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[12px] text-amber-800">
          <b>Adjusted{sub.adjustedByName ? ` by ${sub.adjustedByName}` : ''}:</b> employee entered{' '}
          <b>{fmt(sub.originalActualResult)}</b>, now <b>{fmt(sub.actualResult)}</b>.
          {sub.adjustmentReason ? ` Reason: ${sub.adjustmentReason}` : ''}
        </div>
      )}
    </div>
  );
}

/**
 * Sits beside the evidence badge and throws away one KPI's recorded result.
 * Hidden when the row holds nothing, so it never reads as a way to delete the
 * KPI itself.
 */
function ClearButton({
  show,
  hasResult,
  busy,
  onClear,
}: {
  show: boolean;
  hasResult: boolean;
  busy: boolean;
  onClear: () => void;
}) {
  if (!show) return null;
  return (
    <button
      className="btn-secondary btn-xs !text-red-600 !border-red-200 hover:!bg-red-50 ml-1"
      onClick={onClear}
      disabled={busy || !hasResult}
      title={
        hasResult
          ? 'Delete this result and its attachments, back to Not started'
          : 'Nothing is recorded for this KPI yet, so there is nothing to clear'
      }
    >
      {busy ? 'Clearing…' : '✕ Clear'}
    </button>
  );
}

function AttachButton({
  canEdit,
  attachments,
  onUpload,
  uploading = false,
}: {
  canEdit: boolean;
  attachments: any[];
  onUpload: (files: File[]) => void;
  uploading?: boolean;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const n = attachments.length;
  const remaining = MAX_FILES_PER_KPI - n;
  const label = n === 0 ? 'Required' : `${n} attached`;
  return (
    <span className="inline-flex items-center gap-1">
      {canEdit && (
        <>
          <button
            className="btn-secondary btn-xs"
            onClick={() => inputRef.current?.click()}
            disabled={uploading || remaining <= 0}
            title={
              remaining <= 0
                ? `Maximum ${MAX_FILES_PER_KPI} files per KPI`
                : `Attach evidence — you can pick up to ${remaining} at once`
            }
          >
            {uploading ? 'Uploading…' : '📎 Attach'}
          </button>
          <input
            ref={inputRef}
            type="file"
            multiple
            className="hidden"
            onChange={(e) => {
              const files = Array.from(e.target.files ?? []);
              if (files.length) onUpload(files);
              e.target.value = '';
            }}
          />
        </>
      )}
      <span className={`badge ${n === 0 ? 'bg-red-100 text-red-600' : 'bg-emerald-100 text-emerald-700'}`}>{label}</span>
    </span>
  );
}
