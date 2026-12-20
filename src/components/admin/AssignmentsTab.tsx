'use client';

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, fmt } from '@/lib/clientApi';
import { useApp } from '@/components/AppContext';
import { takeAdminDepartmentHint } from '@/lib/adminLinks';
import BulkUpload from '@/components/admin/BulkUpload';
import TeamBulkUpload from '@/components/admin/TeamBulkUpload';
import { PILLARS, pillarLabel, quarterLabel } from '@/lib/companies';
import type { AssignmentReadinessResult, ReadinessRow } from '@/lib/assignmentReadiness';

const PILLAR_STYLE: Record<string, string> = {
  GROW_PROFITABILITY: 'bg-emerald-100 text-emerald-700',
  OPERATING_SYSTEM_MATURITY: 'bg-blue-100 text-blue-700',
  CUSTOMER_EXPERIENCE: 'bg-violet-100 text-violet-700',
};
const PILLAR_SHORT: Record<string, string> = {
  GROW_PROFITABILITY: 'Grow',
  OPERATING_SYSTEM_MATURITY: 'OSM',
  CUSTOMER_EXPERIENCE: 'CX',
  NONE: 'Not classified',
};
const PILLAR_BAR: Record<string, string> = {
  GROW_PROFITABILITY: 'bg-emerald-500',
  OPERATING_SYSTEM_MATURITY: 'bg-blue-500',
  CUSTOMER_EXPERIENCE: 'bg-violet-500',
  NONE: 'bg-slate-300',
};

/** The employee's weight split across the pillars, as a bar and a line of text. */
function PillarMix({ mix }: { mix: Record<string, number> }) {
  const keys = ['GROW_PROFITABILITY', 'OPERATING_SYSTEM_MATURITY', 'CUSTOMER_EXPERIENCE', 'NONE'].filter((k) => (mix[k] ?? 0) > 0);
  const total = keys.reduce((s, k) => s + mix[k], 0);
  if (!total) return null;
  const text = keys.map((k) => `${PILLAR_SHORT[k]} ${fmt(mix[k])}%`).join(' · ');
  return (
    <div className="mt-1 w-28" title={text}>
      <div className="flex h-1.5 rounded-full overflow-hidden bg-slate-100">
        {keys.map((k) => <div key={k} className={PILLAR_BAR[k]} style={{ width: `${(mix[k] / total) * 100}%` }} />)}
      </div>
      <div className="text-[10px] text-slate-400 leading-tight mt-0.5">{text}</div>
    </div>
  );
}

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

/** "Mar — Jun", "Mar onwards", "Oct only", or "All year". */
function monthRange(a: any): string {
  const short = (d: string) => MONTHS[new Date(d).getUTCMonth()].slice(0, 3);
  const from = a.effectiveFrom ? new Date(a.effectiveFrom) : null;
  const to = a.effectiveTo ? new Date(a.effectiveTo) : null;
  const startsAtYear = from ? from.getUTCMonth() === 0 : true;
  if (startsAtYear && !to) return 'All year';
  if (!from) return to ? `Until ${short(a.effectiveTo)}` : 'All year';
  if (!to) return `${short(a.effectiveFrom)} onwards`;
  const a1 = short(a.effectiveFrom);
  const b1 = short(a.effectiveTo);
  return a1 === b1 ? `${a1} only` : `${a1} — ${b1}`;
}

/**
 * A new assignment is due for 3 months by default - this month and the next two.
 * In November or December that runs into the next year: `next` says the end
 * month belongs to year + 1 (saved as two records, one per year, since an
 * assignment belongs to one year). Another year starts at January.
 */
function defaultRange(year: number): { from: string; to: string; next: boolean } {
  const now = new Date();
  if (year !== now.getFullYear()) return { from: '1', to: '3', next: false };
  const m = now.getMonth() + 1;
  return m + 2 > 12
    ? { from: String(m), to: String(m + 2 - 12), next: true }
    : { from: String(m), to: String(m + 2), next: false };
}

const endOfMonthIso = (y: number, month1to12: number) => new Date(Date.UTC(y, month1to12, 0, 23, 59, 59)).toISOString();

/** The quarter the readiness panel opens on: this quarter for this year's plan, Q1 for any other year's. */
function defaultQuarter(year: number): string {
  const now = new Date();
  return year === now.getFullYear() ? `${year}-Q${Math.floor(now.getMonth() / 3) + 1}` : `${year}-Q1`;
}

type ReadinessFilter = 'ISSUES' | 'NO_KPIS' | 'KPI_COUNT' | 'WEIGHT_TOTAL' | 'PENDING_REVIEW' | 'PROFILE_NOT_SET' | 'READY';

/** Whether a readiness row belongs under the chip picked. */
function matchesReadiness(r: ReadinessRow, f: ReadinessFilter, countPolicy: boolean): boolean {
  switch (f) {
    case 'ISSUES':
      return r.issues.length > 0;
    case 'KPI_COUNT':
      return countPolicy ? r.issues.includes('KPI_COUNT') : r.kpiCountInformational;
    case 'PROFILE_NOT_SET':
      return !r.profile;
    case 'READY':
      return r.issues.length === 0 && !r.onVacationAllQuarter;
    default:
      return r.issues.includes(f);
  }
}

const shortMonth = (monthKey: string) => MONTHS[Number(monthKey.slice(5)) - 1]?.slice(0, 3) ?? monthKey;

export default function AssignmentsTab() {
  const { departments, can } = useApp();
  const [year, setYear] = useState(new Date().getFullYear());
  const [deptFilter, setDeptFilter] = useState('');
  // A shortcut from the Departments tab opens this tab filtered to that department.
  useEffect(() => { const d = takeAdminDepartmentHint('assignments'); if (d) setDeptFilter(d); }, []);
  const [q, setQ] = useState('');
  // Quarterly readiness (src/lib/assignmentReadiness.ts) - read-only.
  const [quarter, setQuarter] = useState(() => defaultQuarter(new Date().getFullYear()));
  const [readiness, setReadiness] = useState<AssignmentReadinessResult | null>(null);
  const [readinessError, setReadinessError] = useState('');
  const [readinessFilter, setReadinessFilter] = useState<ReadinessFilter>('ISSUES');
  const [readinessOpen, setReadinessOpen] = useState(false);
  // One person picked from the readiness list: the table below shows only them.
  const [personFilter, setPersonFilter] = useState<{ id: string; name: string } | null>(null);
  const [rows, setRows] = useState<any[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [canReviewEdits, setCanReviewEdits] = useState(false);
  const [msg, setMsg] = useState('');
  // A department head's pending edit (EditRequest) open in the reject dialog.
  const [editReviewing, setEditReviewing] = useState<any>(null);
  const [editReviewReason, setEditReviewReason] = useState('');
  const [editReviewBusy, setEditReviewBusy] = useState(false);
  const [showCreate, setShowCreate] = useState(false);
  const [kpis, setKpis] = useState<any[]>([]);
  // One employee, any number of KPIs at once: picked is keyed by KPI id, and
  // each entry carries that KPI's own target/threshold/weight, since weights
  // have to add up to 100 across the employee and differ per KPI.
  const [employeeId, setEmployeeId] = useState('');
  const [picked, setPicked] = useState<Record<string, { target: string; threshold: string; weight: string; projectReference?: string }>>({});
  // '' = all, 'none' = not classified / not assigned, otherwise a code or id.
  const [pillarFilter, setPillarFilter] = useState('');
  const [companyFilter, setCompanyFilter] = useState('');
  // Department cards first, as on Submissions; "Show all" lists every row.
  const [listAll, setListAll] = useState(false);
  const [companies, setCompanies] = useState<any[]>([]);
  const [pickerQ, setPickerQ] = useState('');
  const [frequency, setFrequency] = useState(''); // '' = keep each KPI's own
  // Which months the KPI is due in, as 1-12. '' = the whole year, which is how
  // assigning has always behaved. Same month in both = due that month only.
  const [fromMonth, setFromMonth] = useState(() => defaultRange(new Date().getFullYear()).from);
  const [toMonth, setToMonth] = useState(() => defaultRange(new Date().getFullYear()).to);
  // True when "Due until" falls in the year after the one being assigned.
  const [toNext, setToNext] = useState(() => defaultRange(new Date().getFullYear()).next);
  // Extend: push an assignment's end month later, into next year if need be.
  const [extending, setExtending] = useState<any>(null);
  const [extendMonth, setExtendMonth] = useState('');
  const [extendBusy, setExtendBusy] = useState(false);
  const [extendError, setExtendError] = useState('');

  function openExtend(a: any) {
    const end = new Date(a.effectiveTo);
    const to = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 3, 1));
    setExtendMonth(`${to.getUTCFullYear()}-${String(to.getUTCMonth() + 1).padStart(2, '0')}`);
    setExtendError('');
    setExtending(a);
  }

  async function confirmExtend() {
    if (!extending) return;
    const [ty, tm] = extendMonth.split('-').map(Number);
    const end = new Date(extending.effectiveTo);
    if (!ty || !tm || ty * 12 + tm <= end.getUTCFullYear() * 12 + end.getUTCMonth() + 1) {
      setExtendError('Pick a month after the current end month.');
      return;
    }
    if (ty > year + 1) {
      setExtendError(`Extend up to ${year + 1} at a time; extend again from ${year + 1} to go further.`);
      return;
    }
    setExtendBusy(true);
    setExtendError('');
    try {
      if (ty === year) {
        await api(`/api/assignments/${extending.id}`, { method: 'PATCH', body: { effectiveTo: endOfMonthIso(year, tm) } });
      } else {
        // Into next year: a continuation record for year + 1 first (it can be
        // refused - duplicate, weights), then this one is closed at December.
        await api('/api/assignments', {
          body: {
            employeeId: extending.employeeId,
            kpiId: extending.kpiId,
            year: year + 1,
            target: extending.target,
            threshold: extending.threshold,
            weight: extending.weight,
            ...(extending.frequency ? { frequency: extending.frequency } : {}),
            ...(extending.formOfSubmission ? { formOfSubmission: extending.formOfSubmission } : {}),
            effectiveFrom: new Date(Date.UTC(year + 1, 0, 1)).toISOString(),
            effectiveTo: endOfMonthIso(year + 1, tm),
          },
        });
        if (end.getUTCMonth() !== 11) {
          await api(`/api/assignments/${extending.id}`, { method: 'PATCH', body: { effectiveTo: endOfMonthIso(year, 12) } });
        }
      }
      setMsg(`✔ Extended ${extending.kpiCode} for ${extending.employeeName} until ${MONTHS[tm - 1]} ${ty}.`);
      setExtending(null);
      load();
    } catch (err: any) {
      setExtendError(err.message);
    } finally {
      setExtendBusy(false);
    }
  }
  const [assigning, setAssigning] = useState(false);
  const [edit, setEdit] = useState<any>(null);
  // Shown inside the dialog: the page-level message sits behind the dimmed
  // overlay, so a failed save looked like "Save does nothing".
  const [editError, setEditError] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const [deleting, setDeleting] = useState<any>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  // Unassign: the KPI stops being theirs from a chosen month; earlier months
  // keep it, with their scores. Not the same thing as Deactivate.
  const [unassigning, setUnassigning] = useState<any>(null);
  const [unassignMonth, setUnassignMonth] = useState('');
  const [unassignBusy, setUnassignBusy] = useState(false);
  const [unassignError, setUnassignError] = useState('');
  // Results already recorded from the chosen month on, as the server listed
  // them: shown for confirmation before they are withdrawn.
  const [unassignLater, setUnassignLater] = useState('');

  function openUnassign(a: any) {
    const d = new Date();
    // A switched-off assignment still shows in the months before its end date;
    // offer to cut it from the month it was last due in, which hides it there.
    const next = !a.isActive && a.effectiveTo
      ? new Date(Date.UTC(new Date(a.effectiveTo).getUTCFullYear(), new Date(a.effectiveTo).getUTCMonth(), 1))
      : new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
    setUnassignMonth(`${next.getUTCFullYear()}-${String(next.getUTCMonth() + 1).padStart(2, '0')}`);
    setUnassignError('');
    setUnassignLater('');
    setUnassigning(a);
  }

  async function confirmUnassign() {
    if (!unassigning) return;
    setUnassignBusy(true);
    setUnassignError('');
    try {
      const res = await api(`/api/assignments/${unassigning.id}/unassign`, {
        method: 'POST',
        // Only sent once the person has seen the list of results it removes.
        body: { effectiveMonth: unassignMonth, withdrawResults: !!unassignLater },
      });
      setMsg(`✔ Unassigned ${res.message}`);
      setUnassigning(null);
      setUnassignLater('');
      load();
    } catch (err: any) {
      if (err.code === 'HAS_LATER_RESULTS') setUnassignLater(err.message);
      else setUnassignError(err.message);
    } finally {
      setUnassignBusy(false);
    }
  }

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    setMsg('');
    try {
      const res = await api(`/api/assignments/${deleting.id}`, { method: 'DELETE', body: {} });
      setMsg(
        `✔ Removed ${res.removed}. ${res.employeeName ?? 'They'} now hold ${res.remainingKpis} KPI(s) ` +
          `totalling ${res.totalWeight}%${res.weightsValid ? '.' : ' — weights no longer add up to 100%.'}`
      );
      setDeleting(null);
      load();
    } catch (err: any) {
      setDeleteError(err.message);
    } finally {
      setDeleteBusy(false);
    }
  }

  const loadRows = useCallback(() => {
    const params = new URLSearchParams({ year: String(year) });
    if (deptFilter) params.set('departmentId', deptFilter);
    if (q) params.set('q', q);
    api(`/api/assignments?${params}`)
      .then((r) => { setRows(r.assignments); setCanManage(r.canManage); setCanReviewEdits(!!r.canReviewEdits); })
      .catch((e) => setMsg(e.message));
  }, [year, deptFilter, q]);

  // Only the latest request may land, so a slow answer for a quarter or
  // department no longer on screen never overwrites the current one.
  const readinessSeq = useRef(0);
  const loadReadiness = useCallback(() => {
    const params = new URLSearchParams({ quarter });
    if (deptFilter) params.set('departmentId', deptFilter);
    const seq = ++readinessSeq.current;
    setReadinessError('');
    api(`/api/assignments/readiness?${params}`)
      .then((r) => {
        if (seq === readinessSeq.current) setReadiness(r);
      })
      .catch((e) => {
        if (seq !== readinessSeq.current) return;
        setReadiness(null);
        setReadinessError(e.message);
      });
  }, [quarter, deptFilter]);

  // After any change (assign, edit, extend, unassign, import...) both the
  // list and the readiness are re-read; typing a search only re-reads the list.
  const load = useCallback(() => {
    loadRows();
    loadReadiness();
  }, [loadRows, loadReadiness]);

  useEffect(() => {
    const t = setTimeout(loadRows, 250);
    return () => clearTimeout(t);
  }, [loadRows]);

  useEffect(() => {
    loadReadiness();
  }, [loadReadiness]);

  useEffect(() => {
    // The server already scopes this to a department head's own department;
    // a rejected KPI can never be assigned, so it's dropped here too rather
    // than only being refused on submit.
    api('/api/kpis')
      .then((r) => setKpis(r.kpis.filter((k: any) => k.isActive && k.approvalStatus !== 'REJECTED')))
      .catch(() => {});
  }, []);

  useEffect(() => {
    api('/api/companies').then((r) => setCompanies(r.companies)).catch(() => {});
  }, []);

  const deptCards = useMemo(() => {
    const by = new Map<string, { id: string; name: string; rows: any[] }>();
    for (const a of rows) {
      const id = a.departmentId ?? '_none';
      const card = by.get(id) ?? { id, name: a.departmentName ?? 'No department', rows: [] as any[] };
      card.rows.push(a);
      by.set(id, card);
    }
    return [...by.values()]
      .map((d) => {
        const people = new Map<string, any>();
        for (const a of d.rows) people.set(a.employeeProfileId, a);
        const offWeight = [...people.values()].filter((a) => a.isActive && Math.abs(a.employeeWeightTotal - 100) >= 0.001).length;
        return {
          ...d,
          employees: people.size,
          active: d.rows.filter((a) => a.isActive).length,
          inactive: d.rows.filter((a) => !a.isActive).length,
          offWeight,
          pendingReview: d.rows.filter((a) => a.pendingEditRequestId).length,
        };
      })
      .sort((a, b) => (a.id === '_none' ? 1 : b.id === '_none' ? -1 : a.name.localeCompare(b.name)));
  }, [rows]);
  // Someone who sees one department (a department head) goes straight to its list.
  const showOverview = !deptFilter && !q && !listAll && !pillarFilter && !companyFilter && !personFilter && deptCards.length > 1;

  const shownRows = useMemo(
    () =>
      rows
        .filter((a) => {
          if (personFilter && a.employeeProfileId !== personFilter.id) return false;
          if (pillarFilter === 'none' ? !!a.strategicPillar : pillarFilter && a.strategicPillar !== pillarFilter) return false;
          if (companyFilter === 'none' ? !!a.companyId : companyFilter && a.companyId !== companyFilter) return false;
          return true;
        })
        // Department by department (no department last); the server's
        // employee-then-KPI order is kept inside each.
        .map((a, i) => ({ a, i }))
        .sort((x, y) => {
          const dx = x.a.departmentName ?? '\uffff';
          const dy = y.a.departmentName ?? '\uffff';
          return dx === dy ? x.i - y.i : dx.localeCompare(dy);
        })
        .map(({ a }) => a),
    [rows, pillarFilter, companyFilter, personFilter]
  );

  const kpiById = useMemo(() => new Map(kpis.map((k) => [k.id, k])), [kpis]);
  const deptName = departments.find((d: any) => d.id === deptFilter)?.name ?? '';

  /**
   * With a department picked, its own KPIs come first and the ones tied to no
   * department at all follow underneath - more than half the library has only
   * a free-text owner ("Production", "IT / Finance") and no real department
   * row, so hiding those outright would put them out of reach. Another
   * department's KPIs never show while a department is picked.
   */
  const pickerGroups = useMemo(() => {
    const term = pickerQ.trim().toLowerCase();
    const matches = (k: any) =>
      !term || k.kpiCode.toLowerCase().includes(term) || k.kpiName.toLowerCase().includes(term);
    if (!deptFilter) return [{ label: 'All KPIs', items: kpis.filter(matches) }];
    return [
      { label: deptName || 'This department', items: kpis.filter((k) => k.responsibleDepartmentId === deptFilter).filter(matches) },
      { label: 'No department', items: kpis.filter((k) => !k.responsibleDepartmentId).filter(matches) },
    ];
  }, [kpis, deptFilter, deptName, pickerQ]);

  function togglePick(k: any) {
    setPicked((prev) => {
      const next = { ...prev };
      if (next[k.id]) delete next[k.id];
      else
        next[k.id] = {
          target: k.defaultTarget != null ? String(k.defaultTarget) : '',
          threshold: k.defaultThreshold != null ? String(k.defaultThreshold) : '',
          weight: k.defaultWeight != null ? String(k.defaultWeight) : '',
        };
      return next;
    });
  }

  /** Weights have to total 100, and only 77 KPIs carry a default one. */
  function splitEvenly() {
    const ids = Object.keys(picked);
    if (!ids.length) return;
    const each = Math.round((100 / ids.length) * 100) / 100;
    setPicked((prev) => {
      const next = { ...prev };
      ids.forEach((id, i) => {
        const w = i === ids.length - 1 ? Math.round((100 - each * (ids.length - 1)) * 100) / 100 : each;
        next[id] = { ...next[id], weight: String(w) };
      });
      return next;
    });
  }

  /**
   * One request per KPI rather than a bulk endpoint, so every guard the single
   * assign already applies still runs per row - duplicate year, rejected KPI,
   * a department head's own-department limit - and each failure is reported
   * against its own KPI code. Whatever succeeded is unpicked; whatever failed
   * stays selected so it can be corrected and sent again.
   */
  async function assignAll(e: React.FormEvent) {
    e.preventDefault();
    const ids = Object.keys(picked);
    if (!ids.length) {
      setMsg('Pick at least one KPI first.');
      return;
    }
    if (toNext && !toMonth) {
      setMsg(`Pick the end month in ${year + 1}.`);
      return;
    }
    if (!toNext && fromMonth && toMonth && Number(toMonth) < Number(fromMonth)) {
      setMsg(`"Due until" is before "Due from" — nothing would ever be due. Pick ${MONTHS[Number(fromMonth) - 1]} or later.`);
      return;
    }
    setAssigning(true);
    setMsg('');
    const done: string[] = [];
    const failed: string[] = [];
    const failedIds = new Set<string>();
    for (const id of ids) {
      const k = kpiById.get(id);
      const v = picked[id];
      try {
        const base = {
          employeeId: employeeId.trim(),
          kpiId: id,
          ...(k?.strategicPillar === 'OPERATING_SYSTEM_MATURITY' && v.projectReference?.trim()
            ? { projectReference: v.projectReference.trim() }
            : {}),
          target: Number(v.target),
          threshold: Number(v.threshold || v.target),
          weight: Number(v.weight),
          ...(frequency ? { frequency } : {}),
        };
        // First day of the "from" month, last day of the "to" month, so the
        // whole of both months counts as due. "Start of year" is sent
        // explicitly - the server's own default is the current month. A range
        // that runs into next year is two records, one per year; the second
        // goes first so a refusal there leaves nothing half-assigned.
        if (toNext) {
          await api('/api/assignments', {
            body: {
              ...base,
              year: year + 1,
              effectiveFrom: new Date(Date.UTC(year + 1, 0, 1)).toISOString(),
              effectiveTo: endOfMonthIso(year + 1, Number(toMonth)),
            },
          });
          await api('/api/assignments', {
            body: {
              ...base,
              year,
              effectiveFrom: new Date(Date.UTC(year, fromMonth ? Number(fromMonth) - 1 : 0, 1)).toISOString(),
              effectiveTo: endOfMonthIso(year, 12),
            },
          });
        } else {
          await api('/api/assignments', {
            body: {
              ...base,
              year,
              effectiveFrom: new Date(Date.UTC(year, fromMonth ? Number(fromMonth) - 1 : 0, 1)).toISOString(),
              ...(toMonth ? { effectiveTo: endOfMonthIso(year, Number(toMonth)) } : {}),
            },
          });
        }
        done.push(k?.kpiCode ?? id);
      } catch (err: any) {
        failed.push(`${k?.kpiCode ?? id}: ${err.message}`);
        failedIds.add(id);
      }
    }
    setAssigning(false);
    if (done.length) {
      setPicked((prev) => {
        const next = { ...prev };
        for (const id of ids) if (!failedIds.has(id)) delete next[id];
        return next;
      });
    }
    setMsg(
      [
        done.length ? `✔ Assigned ${done.length} KPI${done.length === 1 ? '' : 's'} to ${employeeId.trim()}: ${done.join(', ')}.` : '',
        failed.length ? `Not assigned — ${failed.join(' | ')}` : '',
      ]
        .filter(Boolean)
        .join(' ')
    );
    if (!failed.length) {
      setShowCreate(false);
      setEmployeeId('');
      setPickerQ('');
      setFrequency('');
      setFromMonth(defaultRange(year).from);
      setToMonth(defaultRange(year).to);
      setToNext(defaultRange(year).next);
    }
    load();
  }

  // A department head's edit is already live (see the PATCH handler) - approve
  // just clears the flag; reject reverts target/threshold/weight and rescores
  // whatever wasn't already APPROVED. See EditRequest in schema.prisma.
  async function approveEdit(a: any) {
    try {
      await api(`/api/edit-requests/${a.pendingEditRequestId}/approve`, { body: {} });
      setMsg(`✔ ${a.kpiCode}'s edit for ${a.employeeName} was approved.`);
      load();
    } catch (err: any) {
      setMsg(err.message);
    }
  }

  async function rejectEdit() {
    if (!editReviewing) return;
    setEditReviewBusy(true);
    try {
      await api(`/api/edit-requests/${editReviewing.pendingEditRequestId}/reject`, { body: { reason: editReviewReason } });
      setMsg(`${editReviewing.kpiCode}'s edit for ${editReviewing.employeeName} was rejected and reverted.`);
      setEditReviewing(null);
      setEditReviewReason('');
      load();
    } catch (err: any) {
      setMsg(err.message);
    } finally {
      setEditReviewBusy(false);
    }
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    setEditError('');
    setEditSaving(true);
    try {
      await api(`/api/assignments/${edit.id}`, {
        method: 'PATCH',
        body: {
          target: Number(edit.target),
          threshold: Number(edit.threshold),
          weight: Number(edit.weight),
          ...((edit.projectReference ?? '') !== (edit.originalProjectReference ?? '')
            ? { projectReference: (edit.projectReference ?? '').trim() || null }
            : {}),
        },
      });
      setEdit(null);
      load();
    } catch (err: any) {
      setEditError(err.message || 'The server did not accept this change.');
    } finally {
      setEditSaving(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select className="input" value={year} onChange={(e) => {
          const y = Number(e.target.value);
          setYear(y);
          setQuarter(defaultQuarter(y));
          setFromMonth(defaultRange(y).from);
          setToMonth(defaultRange(y).to);
          setToNext(defaultRange(y).next);
        }}>
          {[year - 2, year - 1, year, year + 1].filter((v, i, a) => a.indexOf(v) === i).sort().map((y) => (
            <option key={y} value={y}>{y}</option>
          ))}
        </select>
        <select className="input" value={deptFilter} onChange={(e) => { setDeptFilter(e.target.value); setPersonFilter(null); }}>
          <option value="">All departments</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <input className="input flex-1 min-w-[160px] sm:flex-none sm:w-56" placeholder="Search employee…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input" value={pillarFilter} onChange={(e) => setPillarFilter(e.target.value)}>
          <option value="">All pillars</option>
          {PILLARS.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
          <option value="none">Not classified</option>
        </select>
        {companies.length > 0 && (
          <select className="input" value={companyFilter} onChange={(e) => setCompanyFilter(e.target.value)}>
            <option value="">All brands</option>
            <option value="none">No brand</option>
            {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        <div className="hidden sm:block flex-1" />
        {canManage &&
          (can('imports.run') && can('kpi_assignments.manage') ? (
            <BulkUpload type="assignments" label="KPI Assignments" onDone={load} />
          ) : (
            <TeamBulkUpload type="assignments" onDone={load} />
          ))}
        {canManage && (
          <button className="btn-primary" onClick={() => setShowCreate((v) => !v)}>
            {showCreate ? 'Cancel' : '+ Assign KPI'}
          </button>
        )}
      </div>
      {msg && (
        <div
          className={`text-sm px-3 py-2 rounded-md border ${
            msg.startsWith('✔') ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {msg}
        </div>
      )}

      {showCreate && (
        <form onSubmit={assignAll} className="card p-4 space-y-3">
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="label">Employee ID *</label>
              <input className="input" required value={employeeId} onChange={(e) => setEmployeeId(e.target.value)} />
            </div>
            <div>
              <label className="label">Frequency</label>
              <select className="input" value={frequency} onChange={(e) => setFrequency(e.target.value)}>
                <option value="">Each KPI&apos;s own</option>
                {['Monthly', 'Quarterly', 'Semi-Annual', 'Annual'].map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Due from</label>
              <select className="input" value={fromMonth} onChange={(e) => setFromMonth(e.target.value)}>
                <option value="">Start of {year}</option>
                {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Due until</label>
              <div className="flex gap-1">
                <select className="input" value={toMonth} onChange={(e) => setToMonth(e.target.value)}>
                  {!toNext && <option value="">End of {year}</option>}
                  {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                </select>
                <select
                  className="input w-24"
                  value={toNext ? 'next' : 'same'}
                  onChange={(e) => {
                    const next = e.target.value === 'next';
                    setToNext(next);
                    if (next && !toMonth) setToMonth('1');
                  }}
                >
                  <option value="same">{year}</option>
                  <option value="next">{year + 1}</option>
                </select>
              </div>
            </div>
            <div className="text-[11.5px] text-slate-400 pb-2 sm:col-span-full">
              Default: due for 3 months from this month. Pick {year + 1} as the end year to run past December (saved as one record per year). Choose "Start of {year}" / "End of {year}" for a KPI that is due all year.
            </div>
            <div className="text-[11.5px] text-slate-400 pb-2">
              {deptFilter
                ? `Showing ${deptName} KPIs, then ones with no department — pick as many as you need.`
                : 'Pick as many KPIs as you need; filter by department above to narrow the list.'}
            </div>
          </div>

          <div>
            <label className="label">KPIs *</label>
            <input
              className="input w-full"
              placeholder="Search KPI code or name…"
              value={pickerQ}
              onChange={(e) => setPickerQ(e.target.value)}
            />
            <div className="mt-1.5 max-h-56 overflow-y-auto rounded-md border border-slate-200 divide-y divide-slate-100">
              {pickerGroups.every((g) => g.items.length === 0) && (
                <div className="px-3 py-3 text-[13px] text-slate-400">No KPI matches that search.</div>
              )}
              {pickerGroups.map((g) =>
                g.items.length === 0 ? null : (
                  <div key={g.label}>
                    <div className="px-3 py-1.5 bg-slate-50 text-[11px] font-semibold uppercase tracking-wide text-slate-500 sticky top-0">
                      {g.label} · {g.items.length}
                    </div>
                    {g.items.map((k: any) => (
                      <label
                        key={k.id}
                        className="flex items-center gap-2 px-3 py-1.5 hover:bg-slate-50 cursor-pointer text-[13px]"
                      >
                        <input type="checkbox" checked={!!picked[k.id]} onChange={() => togglePick(k)} />
                        <span className="font-mono text-[11px] text-slate-400 w-16 shrink-0">{k.kpiCode}</span>
                        <span className="truncate flex-1">{k.kpiName}</span>
                        {/* Which department owns it only needs saying when the
                            list isn't already narrowed to one. */}
                        {!deptFilter && (k.responsibleDepartmentName || k.responsibleDepartmentText) && (
                          <span className="text-[11px] text-slate-400 shrink-0 max-w-[140px] truncate">
                            {k.responsibleDepartmentName || k.responsibleDepartmentText}
                          </span>
                        )}
                        {k.approvalStatus === 'PENDING' && (
                          <span className="badge bg-amber-100 text-amber-700 shrink-0">Awaiting approval</span>
                        )}
                      </label>
                    ))}
                  </div>
                )
              )}
            </div>
          </div>

          {Object.keys(picked).length > 0 && (
            <div className="rounded-md border border-slate-200">
              <div className="flex items-center justify-between px-3 py-1.5 bg-slate-50">
                <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  Selected · {Object.keys(picked).length}
                </span>
                <span className="flex items-center gap-2">
                  <span className="text-[11.5px] text-slate-500">
                    Weights total{' '}
                    <b>
                      {fmt(
                        Object.values(picked).reduce((s, v) => s + (Number(v.weight) || 0), 0)
                      )}
                      %
                    </b>
                  </span>
                  <button type="button" className="btn-secondary btn-xs" onClick={splitEvenly}>
                    Split 100% evenly
                  </button>
                </span>
              </div>
              <div className="divide-y divide-slate-100">
                {Object.keys(picked).map((id) => {
                  const k = kpiById.get(id);
                  const v = picked[id];
                  const set = (patch: Partial<typeof v>) =>
                    setPicked((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }));
                  return (
                    <div key={id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                      <span className="font-mono text-[11px] text-slate-400 w-16 shrink-0">{k?.kpiCode}</span>
                      <span className="text-[13px] truncate flex-1 min-w-[140px]">{k?.kpiName}</span>
                      {k?.strategicPillar ? (
                        <span className={`badge ${PILLAR_STYLE[k.strategicPillar] ?? ''}`}>{pillarLabel(k.strategicPillar)}</span>
                      ) : (
                        <span className="badge bg-slate-100 text-slate-500">Not classified</span>
                      )}
                      {k?.strategicPillar === 'OPERATING_SYSTEM_MATURITY' && (
                        <label className="text-[11px] text-slate-500">
                          Project
                          <input
                            className="input w-40 ml-1" maxLength={300} placeholder="optional"
                            value={v.projectReference ?? ''} onChange={(e) => set({ projectReference: e.target.value })}
                          />
                        </label>
                      )}
                      <label className="text-[11px] text-slate-500">
                        Target *
                        <input
                          className="input w-20 ml-1" type="number" step="any" required
                          value={v.target} onChange={(e) => set({ target: e.target.value })}
                        />
                      </label>
                      <label className="text-[11px] text-slate-500">
                        Thresh.
                        <input
                          className="input w-20 ml-1" type="number" step="any"
                          value={v.threshold} onChange={(e) => set({ threshold: e.target.value })}
                        />
                      </label>
                      <label className="text-[11px] text-slate-500">
                        Wt% *
                        <input
                          className="input w-20 ml-1" type="number" step="any" required
                          value={v.weight} onChange={(e) => set({ weight: e.target.value })}
                        />
                      </label>
                      <button
                        type="button"
                        className="text-slate-400 hover:text-red-600 px-1"
                        title="Remove from the list"
                        onClick={() => setPicked((prev) => { const next = { ...prev }; delete next[id]; return next; })}
                      >
                        ✕
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex gap-2">
            <button className="btn-primary" disabled={assigning || Object.keys(picked).length === 0}>
              {assigning ? 'Assigning…' : `Assign ${Object.keys(picked).length || ''} KPI${Object.keys(picked).length === 1 ? '' : 's'}`}
            </button>
            <button type="button" className="btn-secondary" onClick={() => { setShowCreate(false); setPicked({}); setPickerQ(''); }}>
              Cancel
            </button>
          </div>
        </form>
      )}

      <ReadinessPanel
        year={year}
        quarter={quarter}
        setQuarter={setQuarter}
        readiness={readiness}
        error={readinessError}
        scopeLabel={deptFilter ? deptName || 'This department' : 'All departments'}
        filter={readinessFilter}
        setFilter={setReadinessFilter}
        open={readinessOpen}
        setOpen={setReadinessOpen}
        selectedId={personFilter?.id ?? null}
        onPick={(r) => {
          if (personFilter?.id === r.employeeProfileId) {
            setPersonFilter(null);
            return;
          }
          // The search box would otherwise hide them; the department filter
          // already matches, since the panel follows it.
          setQ('');
          setPersonFilter({ id: r.employeeProfileId, name: r.fullName });
        }}
      />

      {showOverview && (
        <div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2 text-[12px] text-slate-500">
            <span>
              <b className="text-slate-700">{deptCards.filter((d) => d.id !== '_none').length}</b> departments ·{' '}
              <b className="text-slate-700">{new Set(rows.map((a) => a.employeeProfileId)).size}</b> employees ·{' '}
              <b className="text-slate-700">{rows.filter((a) => a.isActive).length}</b> active KPI assignments in {year}
            </span>
            <div className="flex-1" />
            <button className="text-brand-600 hover:underline" onClick={() => setListAll(true)}>Show all assignments</button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {deptCards.map((d) => (
              <button
                key={d.id}
                type="button"
                onClick={() => { if (d.id === '_none') setListAll(true); else setDeptFilter(d.id); }}
                className={`text-left rounded-xl border bg-white p-4 shadow-sm transition hover:shadow-md hover:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500 ${
                  d.offWeight > 0 || d.pendingReview > 0 ? 'border-amber-200' : 'border-slate-200'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-800 truncate" title={d.name}>{d.name}</div>
                    <div className="text-[12px] text-slate-500">
                      {d.active} active KPI{d.active === 1 ? '' : 's'}
                      {d.inactive > 0 && <span className="text-slate-400"> · {d.inactive} inactive</span>}
                    </div>
                  </div>
                  <span className="text-slate-300 text-lg leading-none">›</span>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-1 text-center">
                  {(
                    [
                      ['Employees', d.employees, 'text-slate-800'],
                      ['Weights not 100%', d.offWeight, d.offWeight > 0 ? 'text-amber-700' : 'text-slate-400'],
                      ['Pending review', d.pendingReview, d.pendingReview > 0 ? 'text-amber-700' : 'text-slate-400'],
                    ] as [string, number, string][]
                  ).map(([label, n, cls]) => (
                    <div key={label}>
                      <div className={`text-base font-bold tabular-nums ${cls}`}>{n}</div>
                      <div className="text-[9.5px] leading-tight text-slate-400">{label}</div>
                    </div>
                  ))}
                </div>
              </button>
            ))}
            {deptCards.length === 0 && <div className="card p-8 text-center text-sm text-slate-400 sm:col-span-2 xl:col-span-3">No KPI assignments in {year}.</div>}
          </div>
        </div>
      )}

      {!showOverview && (deptFilter || listAll || personFilter) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button className="text-[12px] text-brand-600 hover:underline" onClick={() => { setDeptFilter(''); setListAll(false); setPersonFilter(null); }}>
            ← All departments
          </button>
          <span className="text-[15px] font-semibold text-slate-800">{deptFilter ? deptName || 'Department' : 'All assignments'}</span>
          <span className="text-[12px] text-slate-500">
            {new Set(shownRows.map((a) => a.employeeProfileId)).size} employees · {shownRows.length} KPI assignments
          </span>
          {personFilter && (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-brand-50 text-brand-700 px-2.5 py-0.5 text-[12px]">
              Only {personFilter.name}
              <button type="button" className="hover:underline" onClick={() => setPersonFilter(null)} aria-label="Show everyone again">
                ✕
              </button>
            </span>
          )}
        </div>
      )}

      {!showOverview && personFilter && shownRows.length === 0 && (
        <div className="card p-6 text-center text-sm text-slate-400">
          {personFilter.name} has no KPI assignments in {year}
          {pillarFilter || companyFilter ? ' that match the filters above' : ''}.
        </div>
      )}

      <div className={showOverview ? 'hidden' : 'card table-scroll'}>
        <table className="w-full min-w-[950px]">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Employee</th>
              <th className="table-th">Dept</th>
              <th className="table-th">KPI</th>
              <th className="table-th">Pillar</th>
              {companies.length > 0 && <th className="table-th">Brand</th>}
              <th className="table-th">Var</th>
              <th className="table-th">Target</th>
              <th className="table-th">Thresh.</th>
              <th className="table-th">Wt%</th>
              <th
                className="table-th"
                title={`Every active weight in ${year} added together - a KPI that runs only part of the year still counts. Quarterly readiness above checks each month on its own.`}
              >
                Total Wt
              </th>
              <th className="table-th">Freq</th>
              <th className="table-th">Months</th>
              <th className="table-th">Status</th>
              {canReviewEdits && <th className="table-th"></th>}
              {canManage && <th className="table-th"></th>}
            </tr>
          </thead>
          <tbody>
            {shownRows.map((a, i) => (
              <Fragment key={a.id}>
              {(i === 0 || shownRows[i - 1].departmentName !== a.departmentName) && (
                <tr className="bg-slate-50/80 border-t-2 border-slate-200">
                  <td colSpan={12 + (companies.length > 0 ? 1 : 0) + (canReviewEdits ? 1 : 0) + (canManage ? 1 : 0)} className="px-3 py-1.5 text-[12px] font-semibold text-slate-700">
                    {a.departmentName ?? 'No department'}
                    <span className="font-normal text-slate-400 ml-2">
                      {(() => {
                        const same = shownRows.filter((x) => x.departmentName === a.departmentName);
                        const people = new Set(same.map((x) => x.employeeProfileId)).size;
                        return `${people} employee${people === 1 ? '' : 's'} · ${same.length} KPI${same.length === 1 ? '' : 's'}`;
                      })()}
                    </span>
                  </td>
                </tr>
              )}
              <tr className="border-t border-slate-100">
                <td className="table-td">
                  <div className="font-medium">{a.employeeName}</div>
                  <div className="text-[10px] text-slate-400 font-mono">{a.employeeId}</div>
                </td>
                <td className="table-td text-xs">{a.departmentName ?? '—'}</td>
                <td className="table-td max-w-[260px]">
                  <span className="font-mono text-xs">{a.kpiCode}</span>
                  {a.kpiApprovalStatus === 'PENDING' && (
                    <span className="badge bg-amber-100 text-amber-700 ml-1.5">Awaiting approval</span>
                  )}
                  <div className="text-xs text-slate-500 truncate" title={a.kpiName}>{a.kpiName}</div>
                  {a.projectReference && <div className="text-[11px] text-blue-600 truncate" title={a.projectReference}>Project: {a.projectReference}</div>}
                </td>
                <td className="table-td text-xs whitespace-nowrap">
                  {a.strategicPillar ? (
                    <span className={`badge ${PILLAR_STYLE[a.strategicPillar] ?? ''}`}>{a.strategicPillarLabel}</span>
                  ) : (
                    <span className="text-slate-400">Not classified</span>
                  )}
                </td>
                {companies.length > 0 && (
                  <td className="table-td text-xs">
                    {a.companyName ?? <span className="badge bg-amber-100 text-amber-700">No brand</span>}
                  </td>
                )}
                <td className="table-td">{a.varianceIndicator === 'U' ? '↑U' : '↓D'}</td>
                <td className="table-td">{fmt(a.target)}</td>
                <td className="table-td">{fmt(a.threshold)}</td>
                <td className="table-td">{fmt(a.weight)}</td>
                <td className="table-td">
                  <span className={`badge ${Math.abs(a.employeeWeightTotal - 100) < 0.001 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'}`}>
                    {fmt(a.employeeWeightTotal)}%
                  </span>
                  <PillarMix mix={a.employeePillarWeights ?? {}} />
                </td>
                <td
                  className="table-td text-xs"
                  title={a.frequencyLabel && a.frequency !== a.frequencyLabel ? `Stored as: ${a.frequency}` : undefined}
                >
                  {a.frequencyLabel ?? a.frequency}
                </td>
                <td className="table-td text-xs whitespace-nowrap">{monthRange(a)}</td>
                <td className="table-td">
                  <span className={`badge ${a.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500'}`}>
                    {a.isActive ? 'Active' : 'Inactive'}
                  </span>
                  {a.pendingEditRequestId && (
                    <span className="badge bg-amber-100 text-amber-700 ml-1.5">Pending Compliance Review</span>
                  )}
                </td>
                {canReviewEdits && (
                  <td className="table-td whitespace-nowrap">
                    {a.pendingEditRequestId && (
                      <>
                        <button className="btn-primary btn-xs mr-1" onClick={() => approveEdit(a)}>Approve edit</button>
                        <button className="btn-danger btn-xs" onClick={() => { setEditReviewing(a); setEditReviewReason(''); }}>Reject edit</button>
                      </>
                    )}
                  </td>
                )}
                {canManage && (
                  <td className="table-td whitespace-nowrap">
                    <button className="btn-secondary btn-xs mr-1" onClick={() => { setEditError(''); setEdit({ ...a, originalProjectReference: a.projectReference ?? '', projectReference: a.projectReference ?? '' }); }}>Edit</button>
                    {a.isActive && a.effectiveTo && (
                      <button
                        className="btn-secondary btn-xs mr-1"
                        title="Keep this KPI going for more months - into next year too - without assigning it again"
                        onClick={() => openExtend(a)}
                      >
                        Extend
                      </button>
                    )}
                    {(a.isActive || a.effectiveTo) && (
                      <button
                        className="btn-secondary btn-xs mr-1"
                        title="Stop this being their KPI from a chosen month - earlier months keep it and its scores"
                        onClick={() => openUnassign(a)}
                      >
                        Unassign
                      </button>
                    )}
                    <button
                      className="btn-xs text-red-600 hover:text-red-700 hover:underline mr-1"
                      title="Remove this KPI from this employee"
                      onClick={() => { setDeleting(a); setDeleteError(''); }}
                    >
                      Delete
                    </button>
                    <button
                      className={`btn-xs ${a.isActive ? 'btn-danger' : 'btn-primary'}`}
                      onClick={async () => {
                        await api(`/api/assignments/${a.id}`, { method: 'PATCH', body: { isActive: !a.isActive } });
                        load();
                      }}
                    >
                      {a.isActive ? 'Deactivate' : 'Activate'}
                    </button>
                  </td>
                )}
              </tr>
              </Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {edit && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => { if (!editSaving) { setEdit(null); setEditError(''); } }}>
          <form onSubmit={saveEdit} className="card w-full sm:max-w-sm p-5 space-y-3 rounded-b-none sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">{edit.kpiCode} — {edit.employeeName}</h3>
            <div><label className="label">Target</label><input className="input w-full" type="number" step="any" value={edit.target} onChange={(e) => setEdit({ ...edit, target: e.target.value })} /></div>
            <div><label className="label">Threshold</label><input className="input w-full" type="number" step="any" value={edit.threshold} onChange={(e) => setEdit({ ...edit, threshold: e.target.value })} /></div>
            <div><label className="label">Weight %</label><input className="input w-full" type="number" step="any" value={edit.weight} onChange={(e) => setEdit({ ...edit, weight: e.target.value })} /></div>
            {edit.strategicPillar === 'OPERATING_SYSTEM_MATURITY' && (
              <div>
                <label className="label">Project reference</label>
                <input className="input w-full" maxLength={300} placeholder="The project this person owns under this KPI" value={edit.projectReference ?? ''} onChange={(e) => setEdit({ ...edit, projectReference: e.target.value })} />
              </div>
            )}
            <p className="text-[11px] text-slate-400">
              Pillar: {pillarLabel(edit.strategicPillar)}{edit.companyName ? ` · Brand: ${edit.companyName}` : ''} - they come from the KPI Library and the employee's department, and cannot be set here.
            </p>
            {editError && (
              <div role="alert" className="rounded-md bg-red-50 border border-red-200 text-red-700 text-[13px] px-3 py-2">
                <b>Not saved.</b> {editError}
              </div>
            )}
            <div className="flex gap-2 justify-end">
              <button type="button" className="btn-secondary" disabled={editSaving} onClick={() => { setEdit(null); setEditError(''); }}>Cancel</button>
              <button className="btn-primary" disabled={editSaving}>{editSaving ? 'Saving…' : 'Save'}</button>
            </div>
          </form>
        </div>
      )}

      {unassigning && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !unassignBusy && setUnassigning(null)}
        >
          <div className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">Unassign this KPI from {unassigning.employeeName}?</h3>
            <div className="mt-3 rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-[13px] text-slate-700">
              <span className="font-mono text-[11px] text-slate-400">{unassigning.kpiCode}</span> {unassigning.kpiName}
            </div>
            <label className="label mt-3">No longer theirs from</label>
            <input
              type="month"
              className="input w-full"
              value={unassignMonth}
              onChange={(e) => {
                setUnassignMonth(e.target.value);
                setUnassignLater('');
                setUnassignError('');
              }}
            />
            <p className="text-[12.5px] text-slate-500 mt-3">
              Every month <b>before</b> this one keeps the KPI with its submitted results and scores, so their history
              and past scorecards are unchanged. From the chosen month it no longer appears for them, and can be assigned
              to someone else.
            </p>
            {unassignLater && (
              <div role="alert" className="mt-3 rounded-md bg-amber-50 border border-amber-200 text-amber-800 text-[12.5px] px-3 py-2 space-y-1.5">
                <div>{unassignLater}</div>
                <div>
                  Unassigning from <b>{unassignMonth}</b> withdraws {unassignLater.includes('results') ? 'these results' : 'this result'} from
                  those months. Each one - value, score, comment and file names - is kept in the Audit Log; the attached
                  evidence files are removed with it. A month left with nothing recorded goes back to Not started so the
                  KPIs that do apply can be entered.
                </div>
              </div>
            )}
            {unassignError && (
              <div role="alert" className="mt-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">
                {unassignError}
              </div>
            )}
            <div className="flex gap-2 justify-end mt-4">
              <button className="btn-secondary" disabled={unassignBusy} onClick={() => setUnassigning(null)}>Cancel</button>
              <button
                className={unassignLater ? 'btn-danger' : 'btn-primary'}
                disabled={unassignBusy || !unassignMonth}
                onClick={confirmUnassign}
              >
                {unassignBusy ? 'Working…' : unassignLater ? 'Unassign and withdraw' : 'Unassign'}
              </button>
            </div>
          </div>
        </div>
      )}

      {extending && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !extendBusy && setExtending(null)}
        >
          <div className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">Extend this KPI for {extending.employeeName}?</h3>
            <div className="mt-3 rounded-md bg-slate-50 border border-slate-200 px-3 py-2 text-[13px] text-slate-700">
              <span className="font-mono text-[11px] text-slate-400">{extending.kpiCode}</span> {extending.kpiName}
              <div className="text-[11.5px] text-slate-400 mt-0.5">Currently: {monthRange(extending)}</div>
            </div>
            <label className="label mt-3">Due until</label>
            <input type="month" className="input w-full" value={extendMonth} onChange={(e) => setExtendMonth(e.target.value)} />
            <p className="text-[12.5px] text-slate-500 mt-3">
              Same target, threshold and weight carry on. Going past December adds a {year + 1} record automatically, so
              there is nothing to assign again. The employee&apos;s weights must still total at most 100% in every month.
            </p>
            {extendError && (
              <div role="alert" className="mt-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">
                {extendError}
              </div>
            )}
            <div className="flex gap-2 justify-end mt-4">
              <button className="btn-secondary" disabled={extendBusy} onClick={() => setExtending(null)}>Cancel</button>
              <button className="btn-primary" disabled={extendBusy || !extendMonth} onClick={confirmExtend}>
                {extendBusy ? 'Working…' : 'Extend'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deleting && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !deleteBusy && setDeleting(null)}
        >
          <div
            className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-lg"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-bold text-slate-800">Remove this KPI from this employee?</h3>

            <div className="mt-3 rounded-md bg-slate-50 border border-slate-200 px-3 py-2">
              <div className="text-[13px] font-medium text-slate-700">{deleting.employeeName}</div>
              <div className="text-[11px] text-slate-400 font-mono">{deleting.employeeId}</div>
              <div className="mt-1.5 text-[13px] text-slate-700">
                <span className="font-mono text-[11px] text-slate-400">{deleting.kpiCode}</span>{' '}
                {deleting.kpiName}
              </div>
              <div className="text-[11.5px] text-slate-500 mt-1">
                Weight {deleting.weight}% · target {deleting.target} · threshold {deleting.threshold}
              </div>
            </div>

            <p className="text-[12.5px] text-slate-500 mt-3">
              Only this employee is affected — the KPI stays in the library and on anyone else who
              holds it. Their remaining weights will total{' '}
              <b>{Math.round((deleting.employeeWeightTotal - deleting.weight) * 100) / 100}%</b>.
            </p>
            <p className="text-[12.5px] text-slate-500 mt-2">
              This cannot be undone. If any result has been recorded against it the delete will be
              refused — deactivate instead, which keeps the history.
            </p>

            {deleteError && (
              <div className="mt-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">
                {deleteError}
              </div>
            )}

            <div className="flex gap-2 justify-end mt-4">
              <button className="btn-secondary" disabled={deleteBusy} onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button className="btn-danger" disabled={deleteBusy} onClick={confirmDelete}>
                {deleteBusy ? 'Removing…' : 'Remove permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

      {editReviewing && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !editReviewBusy && setEditReviewing(null)}
        >
          <div className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">
              Reject the edit to {editReviewing.kpiCode} for {editReviewing.employeeName}?
            </h3>
            <p className="text-[12.5px] text-slate-500 mt-3">
              Target/threshold/weight revert to what they held before this edit, any submission
              that isn't already approved is rescored back, and the department head who made the
              change is told why.
            </p>
            <div className="mt-3">
              <label className="label">Reason (shown to whoever made the edit)</label>
              <textarea
                className="input w-full"
                rows={3}
                value={editReviewReason}
                onChange={(e) => setEditReviewReason(e.target.value)}
              />
            </div>
            <div className="flex gap-2 justify-end mt-4">
              <button className="btn-secondary" disabled={editReviewBusy} onClick={() => setEditReviewing(null)}>Cancel</button>
              <button className="btn-danger" disabled={editReviewBusy} onClick={rejectEdit}>
                {editReviewBusy ? 'Rejecting…' : 'Reject edit'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Read-only quarterly readiness: who has no KPIs, a count other than the
 * policy's five (judged from 2027; shown for information before), weights
 * that do not total 100 in some month, or an assignment waiting on review -
 * with the Performance Profile beside each person for reference. Picking a
 * person narrows the assignments table to them. Nothing here changes any
 * assignment.
 */
function ReadinessPanel({
  year,
  quarter,
  setQuarter,
  readiness,
  error,
  scopeLabel,
  filter,
  setFilter,
  open,
  setOpen,
  selectedId,
  onPick,
}: {
  year: number;
  quarter: string;
  setQuarter: (q: string) => void;
  readiness: AssignmentReadinessResult | null;
  error: string;
  scopeLabel: string;
  filter: ReadinessFilter;
  setFilter: (f: ReadinessFilter) => void;
  open: boolean;
  setOpen: (v: boolean) => void;
  selectedId: string | null;
  onPick: (r: ReadinessRow) => void;
}) {
  const quarters = [1, 2, 3, 4].map((n) => `${year}-Q${n}`);
  const r = readiness && readiness.quarter === quarter ? readiness : null;
  const policy = r?.countPolicyApplies ?? Number(quarter.slice(0, 4)) >= 2027;
  const required = r?.requiredKpiCount ?? 5;
  const c = r?.counts;
  const needsAttention = r ? r.rows.filter((x) => x.issues.length > 0).length : 0;

  const chips: { f: ReadinessFilter; label: string; n: number; tone: 'warn' | 'info' | 'ok'; hint: string }[] = c
    ? [
        { f: 'ISSUES', label: 'Needs attention', n: needsAttention, tone: 'warn', hint: 'Anyone with at least one of the checks below.' },
        { f: 'NO_KPIS', label: 'No KPIs', n: c.noKpis, tone: 'warn', hint: 'Active, not on vacation, and nothing due in any month of the quarter.' },
        {
          f: 'KPI_COUNT',
          label: policy ? `KPIs ≠ ${required}` : `KPIs ≠ ${required} (info)`,
          n: policy ? c.kpiCount : c.kpiCountInformational,
          tone: policy ? 'warn' : 'info',
          hint: policy
            ? `Some month of the quarter holds a number of KPIs other than ${required}. No approved-exception record exists in the system, so any agreed exception still shows here.`
            : `The ${required}-KPI rule applies from ${r?.policyFromYear ?? 2027}; for this quarter the counts are shown for information only.`,
        },
        { f: 'WEIGHT_TOTAL', label: 'Weights ≠ 100%', n: c.weightTotal, tone: 'warn', hint: 'Judged month by month, the way the Submissions screen does - not the year total.' },
        { f: 'PENDING_REVIEW', label: 'Pending review', n: c.pendingReview, tone: 'warn', hint: 'An edit awaiting Compliance review, or a KPI whose proposal is still awaiting approval.' },
        { f: 'PROFILE_NOT_SET', label: 'Profile not set', n: c.profileNotSet, tone: 'info', hint: 'No Performance Profile in force this quarter. For reference only - the profile is not an individual KPI.' },
        { f: 'READY', label: 'Ready', n: c.ready, tone: 'ok', hint: 'None of the checks apply.' },
      ]
    : [];
  const list = r ? r.rows.filter((x) => matchesReadiness(x, filter, policy)) : [];

  return (
    <div className="card px-3 py-2.5">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-[12px] font-semibold text-slate-700">Quarterly readiness</span>
        <select className="input !py-1 !text-[12px]" value={quarter} onChange={(e) => setQuarter(e.target.value)} aria-label="Quarter">
          {quarters.map((q) => (
            <option key={q} value={q}>{quarterLabel(q)}</option>
          ))}
        </select>
        <span className="text-[11.5px] text-slate-400">
          {scopeLabel}
          {c ? ` · ${c.employees} active employee${c.employees === 1 ? '' : 's'}` : ''} · review only
        </span>
        {chips.map((chip) => {
          const on = open && filter === chip.f;
          return (
            <button
              key={chip.f}
              type="button"
              title={chip.hint}
              aria-pressed={on}
              onClick={() => {
                if (on) setOpen(false);
                else {
                  setFilter(chip.f);
                  setOpen(true);
                }
              }}
              className={`rounded-full border px-2.5 py-0.5 text-[12px] transition ${
                on
                  ? 'border-brand-500 bg-brand-50 text-brand-700'
                  : chip.n === 0
                    ? 'border-slate-200 bg-white text-slate-400 hover:border-slate-300'
                    : chip.tone === 'warn'
                      ? 'border-amber-200 bg-amber-50 text-amber-800 hover:border-amber-400'
                      : chip.tone === 'ok'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 hover:border-emerald-400'
                        : 'border-slate-200 bg-slate-50 text-slate-600 hover:border-slate-300'
              }`}
            >
              {chip.label} <b className="tabular-nums">{chip.n}</b>
            </button>
          );
        })}
        {!r && !error && <span className="text-[11.5px] text-slate-400">Loading…</span>}
        <div className="flex-1" />
        {r && (
          <button type="button" className="text-[12px] text-brand-600 hover:underline" onClick={() => setOpen(!open)}>
            {open ? 'Hide list' : 'Show list'}
          </button>
        )}
      </div>
      {error && <div className="mt-1.5 text-[12px] text-red-600">{error}</div>}
      {r && !policy && (
        <p className="mt-1 text-[11px] text-slate-400">
          The {required}-KPI rule applies from {r.policyFromYear}; for {r.quarterLabel} a count other than {required} is
          shown for information, not as a problem.
        </p>
      )}

      {r && open && (
        <div className="mt-2">
          {list.length === 0 ? (
            <div className="px-3 py-4 text-center text-[13px] text-slate-400">No one falls under this check in {r.quarterLabel}.</div>
          ) : (
            <div className="max-h-80 overflow-auto rounded-md border border-slate-200">
              <table className="w-full min-w-[820px]">
                <thead className="bg-slate-50 sticky top-0">
                  <tr>
                    <th className="table-th">Employee</th>
                    <th className="table-th">Department</th>
                    <th className="table-th" title="Performance Profile in force this quarter - for reference, not an individual KPI">Profile</th>
                    <th className="table-th">KPIs due</th>
                    <th className="table-th">Weight total</th>
                    <th className="table-th">Checks</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((x) => (
                    <tr
                      key={x.employeeProfileId}
                      className={`border-t border-slate-100 cursor-pointer hover:bg-slate-50 ${selectedId === x.employeeProfileId ? 'bg-brand-50' : ''}`}
                      title={selectedId === x.employeeProfileId ? 'Show everyone again' : `Show only ${x.fullName}'s assignments below`}
                      onClick={() => onPick(x)}
                    >
                      <td className="table-td">
                        <div className="font-medium text-[13px]">{x.fullName}</div>
                        <div className="text-[10px] text-slate-400 font-mono">{x.employeeId}</div>
                      </td>
                      <td className="table-td text-xs">{x.departmentName ?? '—'}</td>
                      <td className="table-td text-xs">
                        {x.profile ? (
                          <span title={`In force from ${quarterLabel(x.profile.effectiveQuarter)}`}>{x.profile.label}</span>
                        ) : (
                          <span className="text-slate-400">Not set</span>
                        )}
                      </td>
                      <td className="table-td text-xs whitespace-nowrap">
                        {x.months.map((m, i) => (
                          <span key={m.month} className={i > 0 ? 'ml-2' : ''}>
                            <span className="text-slate-400">{shortMonth(m.month)}</span>{' '}
                            {m.onVacation ? (
                              <span className="text-slate-400">away</span>
                            ) : (
                              <b className={m.kpiCount === required ? 'text-slate-700' : policy ? 'text-amber-700' : 'text-slate-600'}>{m.kpiCount}</b>
                            )}
                          </span>
                        ))}
                      </td>
                      <td className="table-td text-xs whitespace-nowrap">
                        {x.months.map((m, i) => (
                          <span key={m.month} className={i > 0 ? 'ml-2' : ''}>
                            <span className="text-slate-400">{shortMonth(m.month)}</span>{' '}
                            {m.onVacation || m.kpiCount === 0 ? (
                              <span className="text-slate-400">—</span>
                            ) : (
                              <b className={Math.abs(m.weightTotal - 100) < 0.001 ? 'text-slate-700' : 'text-amber-700'}>{fmt(m.weightTotal)}%</b>
                            )}
                          </span>
                        ))}
                      </td>
                      <td className="table-td text-xs">
                        <span className="flex flex-wrap gap-1">
                          {x.onVacationAllQuarter && <span className="badge bg-slate-100 text-slate-500">On vacation all quarter</span>}
                          {x.issues.includes('NO_KPIS') && <span className="badge bg-amber-100 text-amber-700">No KPIs</span>}
                          {x.issues.includes('KPI_COUNT') && <span className="badge bg-amber-100 text-amber-700">KPIs ≠ {required}</span>}
                          {x.kpiCountInformational && <span className="badge bg-slate-100 text-slate-600">KPIs ≠ {required} (info)</span>}
                          {x.issues.includes('WEIGHT_TOTAL') && (
                            <span className="badge bg-amber-100 text-amber-700" title={x.weightOffMonths.map((w) => `${shortMonth(w.month)} ${fmt(w.total)}%`).join(', ')}>
                              Weights ≠ 100%
                            </span>
                          )}
                          {x.issues.includes('PENDING_REVIEW') && (
                            <span
                              className="badge bg-amber-100 text-amber-700"
                              title={[
                                x.pendingEditCount ? `${x.pendingEditCount} edit${x.pendingEditCount === 1 ? '' : 's'} awaiting Compliance review` : '',
                                x.pendingKpiApprovalCount ? `${x.pendingKpiApprovalCount} KPI${x.pendingKpiApprovalCount === 1 ? '' : 's'} awaiting approval` : '',
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            >
                              Pending review
                            </span>
                          )}
                          {x.issues.length === 0 && !x.onVacationAllQuarter && (
                            <span className="badge bg-emerald-100 text-emerald-700">Ready</span>
                          )}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-1.5 text-[11px] leading-snug text-slate-400">
            KPIs and weights per month follow exactly what the Submissions screen asks for (approved KPIs, effective
            months, vacation excluded). Click a person to see their assignments below. Performance Profile is shown for
            reference only; Sales and EBITDA are not individual KPIs and are never counted here.
          </p>
        </div>
      )}
    </div>
  );
}
