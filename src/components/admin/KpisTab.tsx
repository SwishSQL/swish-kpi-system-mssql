'use client';

import { PILLARS, pillarLabel } from '@/lib/companies';
import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { api, fmt } from '@/lib/clientApi';
import { useApp } from '@/components/AppContext';
import { takeAdminDepartmentHint } from '@/lib/adminLinks';
import BulkUpload from '@/components/admin/BulkUpload';
import TeamBulkUpload from '@/components/admin/TeamBulkUpload';
import type { KpiExceptionType, KpiExceptionsResult, KpiExceptionRow } from '@/lib/kpiExceptions';

const PILLAR_STYLE: Record<string, string> = {
  GROW_PROFITABILITY: 'bg-emerald-100 text-emerald-700',
  OPERATING_SYSTEM_MATURITY: 'bg-blue-100 text-blue-700',
  CUSTOMER_EXPERIENCE: 'bg-violet-100 text-violet-700',
};

const MATRIX_LABEL: Record<string, string> = { UNIT: 'Unit', TIME: 'Time', PERCENTAGE: 'Percentage' };

/** The read-only library checks, in the order the strip shows them (see src/lib/kpiExceptions.ts). */
const EXCEPTION_CHIPS: { type: KpiExceptionType; label: string; hint: string }[] = [
  { type: 'UNCLASSIFIED', label: 'Unclassified', hint: 'Active KPIs with no strategic pillar yet.' },
  { type: 'MISSING_FIELDS', label: 'Missing definition fields', hint: 'Active KPIs missing a description, calculation method, default target, default threshold or form of submission.' },
  { type: 'NOT_ASSIGNED', label: 'Not assigned this month', hint: 'Approved, active KPIs nobody holds in the selected month (same rule as the "Held by" column).' },
  { type: 'POTENTIAL_DUPLICATE', label: 'Potential duplicates', hint: 'Active KPIs whose names match once case, spacing and punctuation are ignored - across departments too. Review only.' },
  { type: 'INVALID_TARGET', label: 'Invalid target / threshold', hint: 'Target or threshold missing, or the threshold on the wrong side of the target for the direction (higher is better: threshold at or below target; lower is better: at or above).' },
];

/** "Higher is better" / "Lower is better" - the server sends it; the same U/D reading scoring uses. */
const directionOf = (k: any): string => k.direction ?? (k.varianceIndicator === 'U' ? 'Higher is better' : 'Lower is better');
/** One display label per frequency spelling - display only, the stored value is never changed. */
const freqOf = (k: any): string => k.frequencyLabel ?? k.frequency ?? '';

const EMPTY = {
  kpiCode: '', kpiName: '', description: '', calculationMethod: '', varianceIndicator: 'U',
  matrixType: 'UNIT', defaultTarget: '', targetText: '', defaultThreshold: '', defaultWeight: '', frequency: 'Monthly',
  responsibleDepartmentId: '', formOfSubmission: '', strategicPillar: '',
};

/** The form's text boxes as the API wants them: numbers as numbers, blanks as null. */
function toPayload(f: any) {
  return {
    ...f,
    defaultTarget: f.defaultTarget === '' || f.defaultTarget == null ? null : Number(f.defaultTarget),
    defaultThreshold: f.defaultThreshold === '' || f.defaultThreshold == null ? null : Number(f.defaultThreshold),
    defaultWeight: f.defaultWeight === '' || f.defaultWeight == null ? null : Number(f.defaultWeight),
    responsibleDepartmentId: f.responsibleDepartmentId || null,
    // Left out when empty: a create then fails with "Strategic Pillar is
    // required", and an edit of a still-unclassified KPI leaves it alone.
    strategicPillar: f.strategicPillar || undefined,
  };
}

export default function KpisTab() {
  const { departments, can, me, month, setMonth } = useApp();
  const [allRows, setAllRows] = useState<any[]>([]);
  // Every department, active or not, as the library knows them - a KPI can
  // still belong to one that was switched off.
  const [deptList, setDeptList] = useState<{ id: string; name: string }[]>([]);
  // The landing view is one card per department, like Submissions; "Show all
  // KPIs" (or any search/filter) goes straight to the full table instead.
  const [listAll, setListAll] = useState(false);
  // Inside a department: its KPIs, or the same results entry as the
  // Submissions screen for that department's people.
  const [canManage, setCanManage] = useState(false);
  // A department head: may propose a KPI for their own department, but has
  // none of the org-wide library rights canManage carries.
  const [canPropose, setCanPropose] = useState(false);
  const [canApprove, setCanApprove] = useState(false);
  const [canReviewEdits, setCanReviewEdits] = useState(false);
  const [managedDepartmentIds, setManagedDepartmentIds] = useState<string[]>([]);
  const [editableDepartmentIds, setEditableDepartmentIds] = useState<string[]>([]);
  const [q, setQ] = useState('');
  // '' = every department, '_other' = KPIs that name no department, else a department id.
  const [deptFilter, setDeptFilter] = useState('');
  // A shortcut from the Departments tab opens this tab filtered to that department.
  useEffect(() => { const d = takeAdminDepartmentHint('kpis'); if (d) setDeptFilter(d); }, []);
  const [freqFilter, setFreqFilter] = useState('');
  const [varFilter, setVarFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('active');
  const [approvalFilter, setApprovalFilter] = useState('');
  // '' = all, 'none' = not classified yet, otherwise a pillar code.
  const [pillarFilter, setPillarFilter] = useState('');
  // Read-only library checks for the month (src/lib/kpiExceptions.ts), and
  // which one - if any - narrows the table.
  const [exceptions, setExceptions] = useState<KpiExceptionsResult | null>(null);
  const [exceptionFilter, setExceptionFilter] = useState<KpiExceptionType | ''>('');
  // KPI open in the read-only definition view.
  const [viewing, setViewing] = useState<any>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkPillar, setBulkPillar] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [byCode, setByCode] = useState<{ text: string; preview: any; busy: boolean; error: string } | null>(null);
  const [msg, setMsg] = useState('');
  const [form, setForm] = useState<any>(null); // null = closed, {id?} = editing/creating
  // A save error has to appear INSIDE the dialog: the page-level message sits
  // behind the dimmed overlay, so a failed save looked like "Save does nothing".
  // What the edit dialog opened with, so a save can send only what changed.
  const [formOriginal, setFormOriginal] = useState<any>(null);
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!form) setFormError('');
  }, [form]);
  const [deleting, setDeleting] = useState<any>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [reviewing, setReviewing] = useState<any>(null); // KPI open in the approve/reject dialog
  const [reviewReason, setReviewReason] = useState('');
  const [reviewBusy, setReviewBusy] = useState(false);
  // Separate from the above - this is a department head's pending EDIT to an
  // already-approved KPI (EditRequest), not a brand-new proposal.
  const [editReviewing, setEditReviewing] = useState<any>(null);
  const [editReviewReason, setEditReviewReason] = useState('');
  const [editReviewBusy, setEditReviewBusy] = useState(false);

  const canDelete = me?.user.systemRole === 'SUPER_ADMIN' || me?.user.systemRole === 'ADMIN';
  const myDepartments = departments.filter((d: any) => managedDepartmentIds.includes(d.id));

  const loadList = useCallback(() => {
    api(`/api/kpis?q=${encodeURIComponent(q)}&month=${encodeURIComponent(month)}`)
      .then((r) => {
        setAllRows(r.kpis);
        setDeptList(r.departments ?? []);
        setCanManage(r.canManage);
        setCanPropose(!!r.canPropose);
        setCanApprove(!!r.canApprove);
        setCanReviewEdits(!!r.canReviewEdits);
        setManagedDepartmentIds(r.managedDepartmentIds ?? []);
        setEditableDepartmentIds(r.editableDepartmentIds ?? r.managedDepartmentIds ?? []);
      })
      .catch((e) => setMsg(e.message));
  }, [q, month]);

  // Read-only: never changes a KPI. A failure here only hides the strip.
  const loadExceptions = useCallback(() => {
    api(`/api/kpis/exceptions?month=${encodeURIComponent(month)}`)
      .then((r) => setExceptions(r))
      .catch(() => setExceptions(null));
  }, [month]);

  // After any change (save, approve, import...) both the list and the checks
  // are re-read; typing a search only re-reads the list.
  const load = useCallback(() => {
    loadList();
    loadExceptions();
  }, [loadList, loadExceptions]);

  useEffect(() => {
    const t = setTimeout(loadList, 250);
    return () => clearTimeout(t);
  }, [loadList]);

  useEffect(() => {
    loadExceptions();
  }, [loadExceptions]);

  const exceptionById = useMemo(
    () => new Map<string, KpiExceptionRow>((exceptions?.rows ?? []).map((r) => [r.kpiId, r])),
    [exceptions]
  );

  // One entry per real department. The library's free-text ownership ("HR",
  // "Human Resources", "HR / Finance", ...) is resolved to departments by the
  // server (src/lib/kpiDepartments.ts), so a KPI shared by two departments is
  // listed under both and every spelling of one department lands in one place.
  const deptName = useMemo(() => new Map(deptList.map((d) => [d.id, d.name])), [deptList]);
  const deptOptions = useMemo(() => {
    const count = new Map<string, number>();
    let other = 0;
    for (const k of allRows) {
      if (!k.departmentIds?.length) other++;
      for (const id of k.departmentIds ?? []) count.set(id, (count.get(id) ?? 0) + 1);
    }
    const list = [...count.entries()]
      .map(([id, n]) => ({ id, name: deptName.get(id) ?? 'Unknown department', count: n }))
      .sort((a, b) => a.name.localeCompare(b.name));
    return { list, other };
  }, [allRows, deptName]);
  // One entry per display label, so "monthly", "Monthly" and "MONTHLY" are
  // one choice - the stored spellings are left exactly as they are.
  const freqOptions = useMemo(
    () => [...new Set(allRows.map(freqOf).filter(Boolean))].sort(),
    [allRows]
  );

  // Every filter except the library check - what the check counts are taken
  // over, so a count is exactly what clicking it shows.
  const baseRows = useMemo(() => {
    return allRows.filter((k) => {
      if (deptFilter === '_other' ? (k.departmentIds ?? []).length > 0 : deptFilter && !(k.departmentIds ?? []).includes(deptFilter)) return false;
      if (freqFilter && freqOf(k) !== freqFilter) return false;
      if (varFilter && k.varianceIndicator !== varFilter) return false;
      if (statusFilter === 'active' && !k.isActive) return false;
      if (statusFilter === 'inactive' && k.isActive) return false;
      if (statusFilter === 'unassigned' && k.assignmentCount > 0) return false;
      if (approvalFilter && k.approvalStatus !== approvalFilter) return false;
      if (pillarFilter === 'none' ? !!k.strategicPillar : pillarFilter && k.strategicPillar !== pillarFilter) return false;
      return true;
    });
  }, [allRows, deptFilter, freqFilter, varFilter, statusFilter, approvalFilter, pillarFilter]);
  const exceptionCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const k of baseRows) for (const t of exceptionById.get(k.id)?.exceptions ?? []) c[t] = (c[t] ?? 0) + 1;
    return c;
  }, [baseRows, exceptionById]);

  const rows = useMemo(() => {
    const filtered = exceptionFilter
      ? baseRows.filter((k) => exceptionById.get(k.id)?.exceptions.includes(exceptionFilter))
      : baseRows;
    // Whoever can act on a pending KPI - approving it, or waiting to hear back
    // on their own proposal - needs it at the top, not buried somewhere in
    // seven hundred rows sorted by code.
    if (canApprove || canPropose) {
      const rank = (k: any) => (k.approvalStatus === 'PENDING' ? 0 : 1);
      return [...filtered].sort((a, b) => rank(a) - rank(b));
    }
    return filtered;
  }, [baseRows, exceptionFilter, exceptionById, canApprove, canPropose]);
  const unclassifiedCount = allRows.filter((k) => !k.strategicPillar).length;
  const activeFilters =
    [deptFilter, freqFilter, varFilter, approvalFilter, pillarFilter, exceptionFilter].filter(Boolean).length +
    (statusFilter !== 'active' ? 1 : 0);
  const pendingCount = allRows.filter((k) => k.approvalStatus === 'PENDING').length;
  // Cards first, as on the Submissions screen - unless the person is already
  // searching or filtering, which means they want the KPIs themselves.
  const showOverview = !listAll && !deptFilter && !q && activeFilters === 0;
  const openDepartment = (id: string) => {
    setListAll(false);
    setDeptFilter(id);
    setPicked(new Set());
  };
  const backToDepartments = () => {
    setListAll(false);
    setDeptFilter('');
    setFreqFilter('');
    setVarFilter('');
    setStatusFilter('active');
    setApprovalFilter('');
    setPillarFilter('');
    setExceptionFilter('');
    setPicked(new Set());
  };
  const deptLabel = deptFilter === '_other' ? 'Other - no department' : deptName.get(deptFilter) ?? '';
  const isRealDept = !!deptFilter && deptFilter !== '_other';
  const submissionsHref = (params: Record<string, string>) => `/?${new URLSearchParams({ month, ...params })}`;
  const showKpiList = !showOverview;

  async function confirmDelete() {
    if (!deleting) return;
    setDeleteBusy(true);
    setMsg('');
    try {
      const res = await api(`/api/kpis/${deleting.id}`, { method: 'DELETE', body: {} });
      setMsg(
        `✔ ${res.deleted} deleted` +
          (res.assignmentsRemoved ? `, along with ${res.assignmentsRemoved} assignment(s).` : '.')
      );
      setDeleting(null);
      load();
    } catch (err: any) {
      setDeleteError(err.message);
    } finally {
      setDeleteBusy(false);
    }
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setMsg('');
    setFormError('');
    setSaving(true);
    const body = toPayload(form);
    try {
      if (form.id) {
        // Send only what was actually changed. The dialog used to send every
        // field, so changing a weight was refused whenever some OTHER field -
        // an imported description or "target as written" over its length limit,
        // say - failed validation, and the person had no way to tell why.
        const { id, kpiCode, ...all } = body;
        const was: any = formOriginal ? toPayload(formOriginal) : {};
        const patch: Record<string, unknown> = {};
        for (const key of Object.keys(all)) {
          if (!formOriginal || JSON.stringify((all as any)[key]) !== JSON.stringify(was[key])) patch[key] = (all as any)[key];
        }
        if (Object.keys(patch).length === 0) {
          setForm(null);
          return;
        }
        await api(`/api/kpis/${form.id}`, { method: 'PATCH', body: patch });
      } else {
        const { kpiCode: _unused, ...createBody } = body;
        const res = await api('/api/kpis', { body: createBody });
        setMsg(
          res.approvalStatus === 'PENDING'
            ? `✔ ${res.kpiCode} submitted and awaiting approval from Compliance or an Admin.`
            : `✔ ${res.kpiCode} created.`
        );
      }
      setForm(null);
      load();
    } catch (err: any) {
      // Stay in the dialog and say why, so the edit is not lost.
      setFormError(err.message || 'The server did not accept this change.');
    } finally {
      setSaving(false);
    }
  }

  function parseLines(text: string) {
    return text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .map((l) => {
        const parts = l.split(/[\t,;]/).map((p) => p.trim());
        return { kpiCode: parts[0], strategicPillar: parts.slice(1).join(' ').trim() };
      })
      .filter((i) => !/^kpi\s*code$/i.test(i.kpiCode));
  }

  async function classifyPicked() {
    if (!bulkPillar || picked.size === 0) return;
    const items = allRows.filter((k) => picked.has(k.id)).map((k) => ({ kpiCode: k.kpiCode, strategicPillar: bulkPillar }));
    if (!confirm(`Classify ${items.length} KPI${items.length === 1 ? '' : 's'} as "${pillarLabel(bulkPillar)}"?\n\nNothing else changes: assignments, results and scores stay as they are, and each change is recorded in the Audit Log.`)) return;
    setBulkBusy(true);
    setMsg('');
    try {
      const r = await api('/api/kpis/classify', { body: { items, dryRun: false } });
      setMsg(`✔ ${r.applied} KPI${r.applied === 1 ? '' : 's'} classified as ${pillarLabel(bulkPillar)}${r.unchanged.length ? `, ${r.unchanged.length} already were` : ''}.`);
      setPicked(new Set());
      setBulkPillar('');
      load();
    } catch (err: any) {
      setMsg(err.message);
    } finally {
      setBulkBusy(false);
    }
  }

  async function runByCode(apply: boolean) {
    if (!byCode) return;
    const items = parseLines(byCode.text);
    if (items.length === 0) { setByCode({ ...byCode, error: 'Paste one KPI per line: code, then pillar.' }); return; }
    setByCode({ ...byCode, busy: true, error: '' });
    try {
      const r = await api('/api/kpis/classify', { body: { items, dryRun: !apply } });
      if (apply) {
        setMsg(`✔ ${r.applied} KPI${r.applied === 1 ? '' : 's'} classified.`);
        setByCode(null);
        load();
      } else {
        setByCode({ ...byCode, busy: false, error: '', preview: r });
      }
    } catch (err: any) {
      setByCode({ ...byCode, busy: false, error: err.message });
    }
  }

  async function approveKpi(k: any) {
    try {
      await api(`/api/kpis/${k.id}/approve`, { body: {} });
      setMsg(`✔ ${k.kpiCode} approved and is now live.`);
      load();
    } catch (err: any) {
      setMsg(err.message);
    }
  }

  async function rejectKpi() {
    if (!reviewing) return;
    setReviewBusy(true);
    try {
      await api(`/api/kpis/${reviewing.id}/reject`, { body: { reason: reviewReason } });
      setMsg(`${reviewing.kpiCode} was rejected.`);
      setReviewing(null);
      setReviewReason('');
      load();
    } catch (err: any) {
      setMsg(err.message);
    } finally {
      setReviewBusy(false);
    }
  }

  // A department head's edit to an already-approved KPI, not a new proposal -
  // see EditRequest in schema.prisma. Approve just clears the flag; reject
  // reverts the KPI's fields to what they were before the edit.
  async function approveEdit(k: any) {
    try {
      await api(`/api/edit-requests/${k.pendingEditRequestId}/approve`, { body: {} });
      setMsg(`✔ ${k.kpiCode}'s edit was approved.`);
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
      setMsg(`${editReviewing.kpiCode}'s edit was rejected and reverted.`);
      setEditReviewing(null);
      setEditReviewReason('');
      load();
    } catch (err: any) {
      setMsg(err.message);
    } finally {
      setEditReviewBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input className="input flex-1 min-w-[180px] sm:flex-none sm:w-56" placeholder="Search KPI code or name…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input !text-[13px] max-w-[230px]" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
          <option value="">All departments</option>
          {deptOptions.list.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.count})</option>)}
          {deptOptions.other > 0 && <option value="_other">Other - no department ({deptOptions.other})</option>}
        </select>
        <select className="input !text-[13px]" value={freqFilter} onChange={(e) => setFreqFilter(e.target.value)}>
          <option value="">All frequencies</option>
          {freqOptions.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <select className="input !text-[13px]" value={varFilter} onChange={(e) => setVarFilter(e.target.value)}>
          <option value="">Both directions</option>
          <option value="U">↑ Higher is better</option>
          <option value="D">↓ Lower is better</option>
        </select>
        <select className="input !text-[13px]" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="active">Active only</option>
          <option value="">Active and inactive</option>
          <option value="inactive">Inactive only</option>
          <option value="unassigned">Not assigned to anyone</option>
        </select>
        {(canApprove || canPropose) && (
          <select className="input !text-[13px]" value={approvalFilter} onChange={(e) => setApprovalFilter(e.target.value)}>
            <option value="">Any approval status</option>
            <option value="PENDING">Awaiting approval{pendingCount > 0 ? ` (${pendingCount})` : ''}</option>
            <option value="APPROVED">Approved</option>
            <option value="REJECTED">Rejected</option>
          </select>
        )}
        <select className="input !text-[13px]" value={pillarFilter} onChange={(e) => setPillarFilter(e.target.value)}>
          <option value="">Any strategic pillar</option>
          {PILLARS.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
          <option value="none">Not classified{unclassifiedCount > 0 ? ` (${unclassifiedCount})` : ''}</option>
        </select>
        {activeFilters > 0 && (
          <button className="text-[12px] text-brand-600 hover:underline" onClick={() => { setDeptFilter(''); setFreqFilter(''); setVarFilter(''); setStatusFilter('active'); setApprovalFilter(''); setPillarFilter(''); setExceptionFilter(''); }}>
            Clear
          </button>
        )}
        <span className="text-[12px] text-slate-400">{rows.length} of {allRows.length}</span>
        <div className="hidden sm:block flex-1" />
        {canManage && can('imports.run') ? (
          <BulkUpload type="kpi_library" label="KPI Library" onDone={load} />
        ) : (
          canPropose && <TeamBulkUpload type="kpis" onDone={load} />
        )}
        {canManage && (
          <button className="btn-secondary" onClick={() => setByCode({ text: '', preview: null, busy: false, error: '' })}>Classify by code…</button>
        )}
        {(canManage || canPropose) && (
          <button
            className="btn-primary"
            onClick={() =>
              setForm({
                ...EMPTY,
                // A department head's proposal is pinned to their own
                // department from the start - there's no other one they're
                // allowed to pick.
                responsibleDepartmentId: !canManage && myDepartments.length === 1
                  ? myDepartments[0].id
                  : isRealDept && (canManage || myDepartments.some((d: any) => d.id === deptFilter))
                    ? deptFilter
                    : '',
              })
            }
          >
            + New KPI
          </button>
        )}
      </div>
      {msg && (
        <div
          className={`text-sm px-3 py-2 rounded-md border ${
            msg.startsWith('✔')
              ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
              : 'bg-red-50 border-red-200 text-red-700'
          }`}
        >
          {msg}
        </div>
      )}

      {exceptions && (
        <div className="card px-3 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[12px] font-semibold text-slate-700">Library checks</span>
            <span className="text-[11.5px] text-slate-400">{month} · review only</span>
            {EXCEPTION_CHIPS.map((c) => {
              const n = exceptionCounts[c.type] ?? 0;
              const on = exceptionFilter === c.type;
              return (
                <button
                  key={c.type}
                  type="button"
                  title={c.hint}
                  aria-pressed={on}
                  onClick={() => {
                    setExceptionFilter(on ? '' : c.type);
                    setPicked(new Set());
                  }}
                  className={`rounded-full border px-2.5 py-0.5 text-[12px] transition ${
                    on
                      ? 'border-brand-500 bg-brand-50 text-brand-700'
                      : n > 0
                        ? 'border-amber-200 bg-amber-50 text-amber-800 hover:border-amber-400'
                        : 'border-slate-200 bg-white text-slate-400 hover:border-slate-300'
                  }`}
                >
                  {c.label} <b className="tabular-nums">{n}</b>
                </button>
              );
            })}
          </div>
          <p className="mt-1.5 text-[11px] leading-snug text-slate-400">
            Counted over the active KPIs the filters above leave in view; click one to list them. These checks only read
            the library - nothing is classified, merged or corrected. Data source, baseline, per-KPI evidence, effective
            period and version history are not recorded per KPI; evidence is mandatory for every KPI when results are
            submitted.
          </p>
        </div>
      )}

      {showOverview && (
        <LibraryOverview
          rows={allRows}
          deptName={deptName}
          month={month}
          setMonth={setMonth}
          onOpen={(id: string) => openDepartment(id)}
          onShowAll={() => setListAll(true)}
        />
      )}

      {!showOverview && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <button className="text-[12px] text-brand-600 hover:underline" onClick={backToDepartments}>
            ← All departments
          </button>
          {deptFilter && <span className="text-[15px] font-semibold text-slate-800">{deptLabel}</span>}
          {deptFilter && (
            <span className="text-[12px] text-slate-500">
              {rows.length} KPI{rows.length === 1 ? '' : 's'} shown ·{' '}
              {new Set(rows.flatMap((k) => (k.holders ?? []).map((h: any) => h.profileId))).size} people hold them in {month}
            </span>
          )}
          <div className="flex-1" />
          <label className="flex items-center gap-1.5 text-[12px] text-slate-500">
            Month
            <input type="month" className="input !py-1 !text-[12px] w-[140px]" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
          </label>
        </div>
      )}

      {form && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !saving && setForm(null)}
        >
        <form
          onSubmit={save}
          onClick={(e) => e.stopPropagation()}
          className="card w-full sm:max-w-3xl max-h-[90vh] overflow-y-auto p-4 grid sm:grid-cols-2 lg:grid-cols-4 gap-3 rounded-b-none sm:rounded-lg"
        >
          <h3 className="sm:col-span-2 lg:col-span-4 font-bold text-slate-800">
            {form.id ? `Edit ${form.kpiCode}` : 'New KPI'}
          </h3>
          {!form.id && !canManage && (
            <p className="sm:col-span-2 lg:col-span-4 text-[12.5px] text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2 -mt-1">
              This is a proposal for your own department. It will not be assignable-and-scored
              until Compliance or an Admin approves it.
            </p>
          )}
          {/* The code is assigned automatically (highest number + 1), so there is
              nothing to type: two people picking one by hand is what collided. */}
          <div>
            <label className="label">KPI Code</label>
            <div className="input w-full bg-slate-50 text-slate-500 font-mono flex items-center">
              {form.id ? form.kpiCode : 'Assigned automatically'}
            </div>
          </div>
          <div className="sm:col-span-1 lg:col-span-3"><label className="label">KPI Name *</label><input className="input w-full" required value={form.kpiName} onChange={(e) => setForm({ ...form, kpiName: e.target.value })} /></div>
          <div className="sm:col-span-2"><label className="label">Description</label><input className="input w-full" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
          <div className="sm:col-span-2"><label className="label">Calculation Method</label><input className="input w-full" value={form.calculationMethod} onChange={(e) => setForm({ ...form, calculationMethod: e.target.value })} /></div>
          <div>
            <label className="label">Variance</label>
            <select className="input w-full" value={form.varianceIndicator} onChange={(e) => setForm({ ...form, varianceIndicator: e.target.value })}>
              <option value="U">U — Higher is better</option>
              <option value="D">D — Lower is better</option>
            </select>
          </div>
          <div>
            <label className="label">Matrix</label>
            <select className="input w-full" value={form.matrixType} onChange={(e) => setForm({ ...form, matrixType: e.target.value })}>
              <option value="UNIT">Unit</option>
              <option value="TIME">Time</option>
              <option value="PERCENTAGE">Percentage</option>
            </select>
            <p className="text-[11px] text-slate-400 mt-1">
              {/* Every matrix scores the same way - see computeScore in src/lib/scoring.ts. */}
              Says how the KPI is measured; it does not change scoring. Every matrix is scored as Actual ÷ Target
              (Target ÷ Actual when lower is better), capped at 100%.
            </p>
          </div>
          <div>
            {/* This is the field the Assignments screen actually pre-fills
                and scoring reads - it comes first, and says so, because the
                free-text field beside it looks like the "real" one but does
                nothing on its own. A KPI created with a number typed only
                into that one silently assigns with a blank/zero target.
                Not marked required: ~60 legacy KPIs are genuinely prose-only
                ("Target per region") and have no single number to give. */}
            <label className="label">Target (number)</label>
            <input className="input w-full" type="number" step="any" value={form.defaultTarget} onChange={(e) => setForm({ ...form, defaultTarget: e.target.value })} />
            <p className="text-[11px] text-slate-400 mt-1">Used for scoring and pre-filled when this KPI is assigned.</p>
          </div>
          <div>
            <label className="label">Target (as written)</label>
            <input className="input w-full" placeholder="e.g. ≥95% accuracy" value={form.targetText} onChange={(e) => setForm({ ...form, targetText: e.target.value })} />
            <p className="text-[11px] text-slate-400 mt-1">Display only - has no effect on scoring or assignment. Fill in the number above too.</p>
            {form.targetText && !form.defaultTarget && !isNaN(Number(form.targetText)) && (
              <p className="text-[11px] text-amber-600 mt-1">
                ⚠ This looks like a plain number - put it in "Target (number)" above too, or
                assignments of this KPI will start with a blank target.
              </p>
            )}
          </div>
          <div><label className="label">Default Threshold</label><input className="input w-full" type="number" step="any" value={form.defaultThreshold} onChange={(e) => setForm({ ...form, defaultThreshold: e.target.value })} /></div>
          <div><label className="label">Default Weight %</label><input className="input w-full" type="number" step="any" value={form.defaultWeight} onChange={(e) => setForm({ ...form, defaultWeight: e.target.value })} /></div>
          <div>
            <label className="label">Frequency</label>
            <select className="input w-full" value={form.frequency} onChange={(e) => setForm({ ...form, frequency: e.target.value })}>
              {['Monthly', 'Quarterly', 'Semi-Annual', 'Annual'].map((f) => <option key={f}>{f}</option>)}
            </select>
          </div>
          <div>
            <label className="label">{canManage ? 'Department (optional)' : 'Department *'}</label>
            <select
              className="input w-full"
              required={!canManage}
              value={form.responsibleDepartmentId}
              onChange={(e) => setForm({ ...form, responsibleDepartmentId: e.target.value })}
            >
              {canManage && <option value="">—</option>}
              {(canManage ? departments : myDepartments).map((d: any) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </div>
          <div><label className="label">Form of Submission</label><input className="input w-full" value={form.formOfSubmission} onChange={(e) => setForm({ ...form, formOfSubmission: e.target.value })} /></div>
          <div>
            <label className="label">Strategic Pillar {form.id && form.strategicPillar === '' ? '' : '*'}</label>
            <select
              className="input w-full"
              required={!form.id}
              disabled={!!form.id && !canManage}
              value={form.strategicPillar}
              onChange={(e) => setForm({ ...form, strategicPillar: e.target.value })}
            >
              <option value="">{form.id ? 'Not classified' : 'Select a pillar'}</option>
              {PILLARS.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
            </select>
          </div>
          {formError && (
            <div
              role="alert"
              className="sm:col-span-2 lg:col-span-4 rounded-md bg-red-50 border border-red-200 text-red-700 text-[13px] px-3 py-2"
            >
              <b>Not saved.</b> {formError}
            </div>
          )}
          <div className="sm:col-span-2 lg:col-span-4 flex gap-2">
            <button className="btn-primary" disabled={saving}>
              {saving ? 'Saving…' : form.id ? 'Save Changes' : 'Create KPI'}
            </button>
            <button type="button" className="btn-secondary" disabled={saving} onClick={() => { setForm(null); setFormError(''); }}>Cancel</button>
          </div>
        </form>
        </div>
      )}

      {showKpiList && canManage && picked.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-[13px] bg-brand-50 border border-brand-100 rounded-md px-3 py-2">
          <b>{picked.size}</b> selected - classify as
          <select className="input !text-[13px]" value={bulkPillar} onChange={(e) => setBulkPillar(e.target.value)}>
            <option value="">Select a pillar</option>
            {PILLARS.map((p) => <option key={p.code} value={p.code}>{p.label}</option>)}
          </select>
          <button className="btn-primary btn-xs" disabled={!bulkPillar || bulkBusy} onClick={classifyPicked}>{bulkBusy ? 'Working…' : 'Apply'}</button>
          <button className="text-[12px] text-brand-600 hover:underline" onClick={() => setPicked(new Set())}>Clear selection</button>
        </div>
      )}

      {byCode && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !byCode.busy && setByCode(null)}>
          <div className="card w-full sm:max-w-2xl p-5 rounded-b-none sm:rounded-lg max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">Classify existing KPIs by code</h3>
            <p className="text-[12.5px] text-slate-500 mt-1">
              One KPI per line - its code, then the pillar (Grow Profitability, Operating System Maturity or Customer
              Experience). Comma, semicolon or tab between them, so a copy from Excel works. Nothing is created or
              renumbered; assignments and scores stay as they are.
            </p>
            <textarea
              className="input w-full mt-3 font-mono text-[12.5px] h-44"
              placeholder={'KPI001, Grow Profitability\nKPI002, Customer Experience'}
              value={byCode.text}
              onChange={(e) => setByCode({ ...byCode, text: e.target.value, preview: null })}
            />
            {byCode.preview && (
              <div className="mt-3 text-[12.5px] space-y-1.5">
                <div className="text-slate-700"><b>{byCode.preview.wouldChange.length}</b> would change, <b>{byCode.preview.unchanged.length}</b> already set.</div>
                {byCode.preview.unknownCodes.length > 0 && <div className="text-red-600">Unknown codes (skipped): {byCode.preview.unknownCodes.join(', ')}</div>}
                {byCode.preview.invalidPillar.length > 0 && <div className="text-red-600">Pillar not recognised: {byCode.preview.invalidPillar.map((i: any) => `${i.kpiCode} ("${i.value}")`).join(', ')}</div>}
                {byCode.preview.conflicting.length > 0 && <div className="text-red-600">Listed twice with different pillars (skipped): {byCode.preview.conflicting.join(', ')}</div>}
                {byCode.preview.wouldChange.length > 0 && (
                  <div className="max-h-36 overflow-auto border border-slate-200 rounded-md">
                    <table className="w-full"><tbody>
                      {byCode.preview.wouldChange.map((c: any) => (
                        <tr key={c.kpiCode} className="border-t first:border-t-0 border-slate-100">
                          <td className="table-td font-mono text-xs">{c.kpiCode}</td>
                          <td className="table-td text-xs text-slate-500">{c.from}</td>
                          <td className="table-td text-xs">→ {c.to}</td>
                        </tr>
                      ))}
                    </tbody></table>
                  </div>
                )}
              </div>
            )}
            {byCode.error && <div className="mt-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">{byCode.error}</div>}
            <div className="flex gap-2 justify-end mt-4">
              <button className="btn-secondary" disabled={byCode.busy} onClick={() => setByCode(null)}>Close</button>
              <button className="btn-secondary" disabled={byCode.busy || !byCode.text.trim()} onClick={() => runByCode(false)}>{byCode.busy ? 'Working…' : 'Preview'}</button>
              <button className="btn-primary" disabled={byCode.busy || !byCode.preview || byCode.preview.wouldChange.length === 0} onClick={() => runByCode(true)}>Apply {byCode.preview ? byCode.preview.wouldChange.length : ''}</button>
            </div>
          </div>
        </div>
      )}

      {showKpiList && rows.length === 0 && (
        <div className="card p-8 text-center text-sm text-slate-400">No KPIs match the current filters.</div>
      )}
      <div className={!showKpiList || rows.length === 0 ? 'hidden' : 'card table-scroll'}>
        <table className="w-full min-w-[1250px]">
          <thead className="bg-slate-50">
            <tr>
              {canManage && (
                <th className="table-th w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all shown"
                    checked={rows.length > 0 && rows.every((k) => picked.has(k.id))}
                    onChange={(e) => setPicked(e.target.checked ? new Set(rows.map((k) => k.id)) : new Set())}
                  />
                </th>
              )}
              <th className="table-th">Code</th>
              <th className="table-th">Name / Description</th>
              {exceptionFilter && <th className="table-th">Check</th>}
              <th className="table-th">Pillar</th>
              <th className="table-th">Direction</th>
              <th className="table-th">Calculation</th>
              <th className="table-th">Target</th>
              <th className="table-th">Thresh.</th>
              <th className="table-th">Wt%</th>
              <th className="table-th">Freq</th>
              <th className="table-th">Matrix / Unit</th>
              <th className="table-th">Department / Owner</th>
              <th className="table-th">Held by in {month}</th>
              <th className="table-th">Status</th>
              <th className="table-th">Approval</th>
              {(canApprove || canReviewEdits) && <th className="table-th"></th>}
              {(canManage || canPropose) && <th className="table-th"></th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((k) => (
              <tr key={k.id} className="border-t border-slate-100">
                {canManage && (
                  <td className="table-td w-8">
                    <input
                      type="checkbox"
                      aria-label={`Select ${k.kpiCode}`}
                      checked={picked.has(k.id)}
                      onChange={() => setPicked((p) => { const n = new Set(p); if (n.has(k.id)) n.delete(k.id); else n.add(k.id); return n; })}
                    />
                  </td>
                )}
                <td className="table-td font-mono text-xs">{k.kpiCode}</td>
                <td className="table-td max-w-[280px]">
                  <button
                    type="button"
                    className="block max-w-full truncate text-left hover:text-brand-700 hover:underline"
                    title={`${k.kpiName} - open the full definition`}
                    onClick={() => setViewing(k)}
                  >
                    {k.kpiName}
                  </button>
                  {k.description && (
                    <div className="truncate text-[11px] text-slate-400" title={k.description}>{k.description}</div>
                  )}
                </td>
                {exceptionFilter && (
                  <td className="table-td text-[11.5px] max-w-[260px]">
                    <ExceptionDetail row={exceptionById.get(k.id)} type={exceptionFilter} month={month} />
                  </td>
                )}
                <td className="table-td text-xs whitespace-nowrap">
                  {k.strategicPillar ? (
                    <span className={`badge ${PILLAR_STYLE[k.strategicPillar] ?? 'bg-slate-100 text-slate-600'}`}>{pillarLabel(k.strategicPillar)}</span>
                  ) : (
                    <span className="text-slate-400">Not classified</span>
                  )}
                </td>
                <td className="table-td text-xs whitespace-nowrap" title={`Stored as ${k.varianceIndicator}`}>
                  {k.varianceIndicator === 'U' ? '↑' : '↓'} {directionOf(k)}
                </td>
                <td className="table-td text-xs max-w-[200px]">
                  <span className="truncate block" title={k.calculationMethod || undefined}>
                    {k.calculationMethod || <span className="text-slate-400">—</span>}
                  </span>
                </td>
                <td className="table-td text-xs max-w-[190px]">
                  {/* The library states many targets as prose; show it as written. */}
                  <span className="truncate block" title={k.targetText || undefined}>
                    {k.targetText || fmt(k.defaultTarget)}
                  </span>
                </td>
                <td className="table-td">{fmt(k.defaultThreshold)}</td>
                <td className="table-td">{fmt(k.defaultWeight)}</td>
                <td className="table-td text-xs" title={k.frequency && k.frequency !== freqOf(k) ? `Stored as: ${k.frequency}` : undefined}>
                  {freqOf(k)}
                </td>
                <td className="table-td text-xs">{MATRIX_LABEL[k.matrixType] ?? k.matrixType}</td>
                <td className="table-td text-xs max-w-[190px]">
                  {/* Resolved departments; the wording as written is in the tooltip. */}
                  <span
                    className="truncate block"
                    title={
                      (k.responsibleDepartmentText ? `As written: ${k.responsibleDepartmentText}` : 'No department written') +
                      (k.departmentSource === 'holders' ? ' - placed by the departments of the people holding it' : '')
                    }
                  >
                    {(k.departmentIds ?? []).length > 0 ? (
                      <>
                        {k.departmentIds.map((id: string) => deptName.get(id) ?? '?').join(', ')}
                        {k.departmentSource === 'holders' && <span className="text-slate-400"> (by holders)</span>}
                      </>
                    ) : (
                      <span className="text-slate-400">{k.responsibleDepartmentText || '—'}</span>
                    )}
                  </span>
                </td>
                <td className="table-td text-xs">
                  <Holders k={k} month={month} submissionsHref={submissionsHref} total={k.assignmentCount} />
                </td>
                <td className="table-td">
                  <span className={`badge ${k.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500'}`}>
                    {k.isActive ? 'Active' : 'Inactive'}
                  </span>
                </td>
                <td className="table-td">
                    <span
                      className={`badge ${
                        k.approvalStatus === 'APPROVED'
                          ? 'bg-emerald-100 text-emerald-700'
                          : k.approvalStatus === 'REJECTED'
                            ? 'bg-red-100 text-red-700'
                            : 'bg-amber-100 text-amber-700'
                      }`}
                      title={k.approvalStatus === 'REJECTED' ? k.rejectionReason || undefined : undefined}
                    >
                      {k.approvalStatus === 'PENDING'
                        ? 'Awaiting approval'
                        : k.approvalStatus === 'REJECTED'
                          ? 'Rejected'
                          : 'Approved'}
                    </span>
                    {k.pendingEditRequestId && (
                      <span className="badge bg-amber-100 text-amber-700 ml-1.5">Pending Compliance Review</span>
                    )}
                  </td>
                {(canApprove || canReviewEdits) && (
                  <td className="table-td whitespace-nowrap">
                    {k.approvalStatus === 'PENDING' && canApprove && (
                      <>
                        <button className="btn-primary btn-xs mr-1" onClick={() => approveKpi(k)}>Approve</button>
                        <button className="btn-danger btn-xs" onClick={() => { setReviewing(k); setReviewReason(''); }}>Reject</button>
                      </>
                    )}
                    {k.pendingEditRequestId && canReviewEdits && (
                      <>
                        <button className="btn-primary btn-xs mr-1" onClick={() => approveEdit(k)}>Approve edit</button>
                        <button className="btn-danger btn-xs" onClick={() => { setEditReviewing(k); setEditReviewReason(''); }}>Reject edit</button>
                      </>
                    )}
                  </td>
                )}
                {(canManage || canPropose) && (
                  <td className="table-td whitespace-nowrap">
                    {(canManage ||
                      (k.approvalStatus === 'APPROVED' && editableDepartmentIds.includes(k.responsibleDepartmentId))) && (
                      <button
                        className="btn-secondary btn-xs mr-1"
                        onClick={() => {
                          const opened = {
                            id: k.id, kpiCode: k.kpiCode, kpiName: k.kpiName, description: k.description,
                            calculationMethod: k.calculationMethod, varianceIndicator: k.varianceIndicator,
                            matrixType: k.matrixType, defaultTarget: k.defaultTarget ?? '', targetText: k.targetText ?? '',
                            defaultThreshold: k.defaultThreshold ?? '',
                            defaultWeight: k.defaultWeight ?? '', frequency: k.frequency,
                            responsibleDepartmentId: k.responsibleDepartmentId ?? '',
                            formOfSubmission: k.formOfSubmission,
                            strategicPillar: k.strategicPillar ?? '',
                          };
                          setFormOriginal(opened);
                          setForm(opened);
                        }}
                      >
                        Edit
                      </button>
                    )}
                    {canManage && (
                      <button
                        className={`btn-xs ${k.isActive ? 'btn-danger' : 'btn-primary'}`}
                        onClick={async () => {
                          await api(`/api/kpis/${k.id}`, { method: 'PATCH', body: { isActive: !k.isActive } });
                          load();
                        }}
                      >
                        {k.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    )}
                    {canDelete && (
                      <button
                        className="btn-xs text-red-600 hover:text-red-700 hover:underline"
                        title="Delete permanently"
                        onClick={() => { setDeleting(k); setDeleteError(''); }}
                      >
                        Delete
                      </button>
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {viewing && (
        <KpiDefinitionDialog
          k={viewing}
          check={exceptionById.get(viewing.id)}
          checksLoaded={!!exceptions}
          deptName={deptName}
          month={month}
          onClose={() => setViewing(null)}
        />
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
            <h3 className="font-bold text-slate-800">Delete this KPI?</h3>
            <div className="mt-3 rounded-md bg-slate-50 border border-slate-200 px-3 py-2">
              <div className="font-mono text-[11px] text-slate-400">{deleting.kpiCode}</div>
              <div className="text-[13px] font-medium text-slate-700">{deleting.kpiName}</div>
              <div className="text-[11.5px] text-slate-500 mt-1">
                {deleting.assignmentCount > 0
                  ? `Assigned to ${deleting.assignmentCount} employee${deleting.assignmentCount === 1 ? '' : 's'} — those assignments go too.`
                  : 'Not assigned to anyone.'}
              </div>
            </div>

            <p className="text-[12.5px] text-slate-500 mt-3">
              This cannot be undone. If the KPI has ever been scored it will be refused —
              deactivate it instead, which keeps the history and stops it appearing in
              future months.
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
                {deleteBusy ? 'Deleting…' : 'Delete permanently'}
              </button>
            </div>
          </div>
        </div>
      )}

      {reviewing && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !reviewBusy && setReviewing(null)}
        >
          <div className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">Reject {reviewing.kpiCode}?</h3>
            <div className="mt-3 rounded-md bg-slate-50 border border-slate-200 px-3 py-2">
              <div className="text-[13px] font-medium text-slate-700">{reviewing.kpiName}</div>
              <div className="text-[11.5px] text-slate-500 mt-1">
                Proposed for {reviewing.responsibleDepartmentName || reviewing.responsibleDepartmentText || 'no department'}.
              </div>
            </div>
            <p className="text-[12.5px] text-slate-500 mt-3">
              The KPI stays in the library marked Rejected - it is not deleted - and the person
              who proposed it is told why.
            </p>
            <div className="mt-3">
              <label className="label">Reason (shown to the proposer)</label>
              <textarea
                className="input w-full"
                rows={3}
                value={reviewReason}
                onChange={(e) => setReviewReason(e.target.value)}
                placeholder="e.g. Duplicates KPI042, or: the target needs to be a number."
              />
            </div>
            <div className="flex gap-2 justify-end mt-4">
              <button className="btn-secondary" disabled={reviewBusy} onClick={() => setReviewing(null)}>Cancel</button>
              <button className="btn-danger" disabled={reviewBusy} onClick={rejectKpi}>
                {reviewBusy ? 'Rejecting…' : 'Reject'}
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
            <h3 className="font-bold text-slate-800">Reject the edit to {editReviewing.kpiCode}?</h3>
            <div className="mt-3 rounded-md bg-slate-50 border border-slate-200 px-3 py-2">
              <div className="text-[13px] font-medium text-slate-700">{editReviewing.kpiName}</div>
            </div>
            <p className="text-[12.5px] text-slate-500 mt-3">
              The KPI reverts to what it held before this edit, and the department head who made
              the change is told why.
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

/** What one library check found on one KPI, in a sentence. */
function exceptionText(row: KpiExceptionRow, type: KpiExceptionType, month: string): string {
  switch (type) {
    case 'UNCLASSIFIED':
      return 'No strategic pillar yet';
    case 'MISSING_FIELDS':
      return `Missing: ${row.missingFields.join(', ')}`;
    case 'NOT_ASSIGNED':
      return `Nobody holds it in ${month}`;
    case 'POTENTIAL_DUPLICATE':
      return `Same name as ${row.duplicates
        .map((d) => `${d.kpiCode}${d.departmentNames.length ? ` (${d.departmentNames.join(', ')})` : ''}`)
        .join(', ')}`;
    case 'INVALID_TARGET':
      return row.targetIssues.join('; ');
    default:
      return '';
  }
}

function ExceptionDetail({ row, type, month }: { row?: KpiExceptionRow; type: KpiExceptionType; month: string }) {
  if (!row || !row.exceptions.includes(type)) return null;
  const text = exceptionText(row, type, month);
  return (
    <span className="block truncate text-amber-700" title={text}>
      {text}
    </span>
  );
}

/**
 * Everything the library holds about one KPI, read-only. Fields the system
 * does not record per KPI are named as such rather than shown empty.
 */
function KpiDefinitionDialog({
  k,
  check,
  checksLoaded,
  deptName,
  month,
  onClose,
}: {
  k: any;
  check?: KpiExceptionRow;
  checksLoaded: boolean;
  deptName: Map<string, string>;
  month: string;
  onClose: () => void;
}) {
  const none = <span className="text-slate-400">Not recorded</span>;
  const depts = (k.departmentIds ?? []).map((id: string) => deptName.get(id) ?? '?').join(', ');
  const freq = freqOf(k);
  const holders: any[] = k.holders ?? [];
  const fields: [string, React.ReactNode][] = [
    ['KPI code', <span key="c" className="font-mono">{k.kpiCode}</span>],
    ['Name', k.kpiName],
    ['Description', k.description || none],
    ['Department', depts ? <>{depts}{k.departmentSource === 'holders' && <span className="text-slate-400"> (by holders)</span>}</> : none],
    ['Owner as written', k.responsibleDepartmentText || none],
    ['Strategic pillar', k.strategicPillar ? pillarLabel(k.strategicPillar) : <span className="text-amber-700">Not classified</span>],
    ['Calculation method', k.calculationMethod || none],
    [
      'Target',
      k.defaultTarget != null || k.targetText ? (
        <>
          {k.defaultTarget != null ? fmt(k.defaultTarget) : <span className="text-slate-400">No number</span>}
          {k.targetText && <span className="text-slate-500"> · as written: {k.targetText}</span>}
        </>
      ) : (
        none
      ),
    ],
    ['Threshold', k.defaultThreshold != null ? fmt(k.defaultThreshold) : none],
    ['Default weight', k.defaultWeight != null ? `${fmt(k.defaultWeight)}%` : none],
    ['Matrix / unit', MATRIX_LABEL[k.matrixType] ?? k.matrixType],
    ['Direction', directionOf(k)],
    ['Frequency', <>{freq || none}{k.frequency && k.frequency !== freq && <span className="text-slate-400"> (stored as &quot;{k.frequency}&quot;)</span>}</>],
    ['Form of submission', k.formOfSubmission || none],
    ['Status', k.isActive ? 'Active' : 'Inactive'],
    [
      'Approval',
      <>
        {k.approvalStatus === 'PENDING' ? 'Awaiting approval' : k.approvalStatus === 'REJECTED' ? 'Rejected' : 'Approved'}
        {k.approvalStatus === 'REJECTED' && k.rejectionReason && <span className="text-slate-500"> - {k.rejectionReason}</span>}
        {k.pendingEditRequestId && <span className="text-amber-700"> · edit pending Compliance review</span>}
      </>,
    ],
    [`Held in ${month}`, holders.length ? `${holders.length} ${holders.length === 1 ? 'person' : 'people'}` : <span className="text-slate-400">Nobody</span>],
  ];
  return (
    <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={onClose}>
      <div className="card w-full sm:max-w-2xl p-5 rounded-b-none sm:rounded-lg max-h-[90vh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="font-mono text-[11px] text-slate-400">{k.kpiCode}</div>
            <h3 className="font-bold text-slate-800">{k.kpiName}</h3>
          </div>
          <button type="button" className="text-slate-400 hover:text-slate-600 px-1 text-lg leading-none" aria-label="Close" onClick={onClose}>
            ✕
          </button>
        </div>
        <dl className="mt-3 grid grid-cols-[150px_1fr] gap-x-3 gap-y-1.5 text-[13px]">
          {fields.map(([label, value]) => (
            <Fragment key={label}>
              <dt className="text-slate-500">{label}</dt>
              <dd className="text-slate-800 break-words">{value}</dd>
            </Fragment>
          ))}
        </dl>
        <div className="mt-4 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-[12.5px]">
          <div className="font-semibold text-slate-700">Library checks · {month}</div>
          {!checksLoaded ? (
            <div className="text-slate-400">Checks are not available right now.</div>
          ) : !(k.isActive && k.approvalStatus !== 'REJECTED') ? (
            <div className="text-slate-500">Checks cover active KPIs that are not rejected.</div>
          ) : check ? (
            <ul className="mt-1 list-disc pl-4 text-amber-800">
              {check.exceptions.map((t) => (
                <li key={t}>
                  <b>{EXCEPTION_CHIPS.find((c) => c.type === t)?.label}:</b> {exceptionText(check, t, month)}
                </li>
              ))}
            </ul>
          ) : (
            <div className="text-emerald-700">No check flags this KPI.</div>
          )}
        </div>
        <p className="mt-3 text-[11.5px] text-slate-400">
          Data source, baseline, per-KPI evidence, effective period and version history are not recorded per KPI.
          Evidence is mandatory for every KPI when results are submitted. This view only reads the library.
        </p>
        <div className="flex justify-end mt-3">
          <button type="button" className="btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

const PILLAR_BAR: Record<string, string> = {
  GROW_PROFITABILITY: 'bg-emerald-500',
  OPERATING_SYSTEM_MATURITY: 'bg-blue-500',
  CUSTOMER_EXPERIENCE: 'bg-violet-500',
};

/**
 * One card per department - how many KPIs it owns, how many are held by
 * someone this month, how they split across the pillars - the same way the
 * Submissions screen opens on one card per department. Opening a card lists
 * that department's KPIs; its button goes straight to entering results.
 */
function LibraryOverview({
  rows,
  deptName,
  month,
  setMonth,
  onOpen,
  onShowAll,
}: {
  rows: any[];
  deptName: Map<string, string>;
  month: string;
  setMonth: (m: string) => void;
  onOpen: (id: string) => void;
  onShowAll: () => void;
}) {
  const cards = useMemo(() => {
    const by = new Map<string, any[]>();
    for (const k of rows) {
      const ids: string[] = k.departmentIds?.length ? k.departmentIds : ['_other'];
      for (const id of ids) by.set(id, [...(by.get(id) ?? []), k]);
    }
    return [...by.entries()]
      .map(([id, list]) => ({ id, name: id === '_other' ? 'Other - no department' : deptName.get(id) ?? 'Unknown department', list }))
      .sort((a, b) => (a.id === '_other' ? 1 : b.id === '_other' ? -1 : a.name.localeCompare(b.name)));
  }, [rows, deptName]);

  const active = rows.filter((k) => k.isActive);
  const held = active.filter((k) => (k.holders ?? []).length > 0).length;
  return (
    <div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mb-2 text-[12px] text-slate-500">
        <span>
          <b className="text-slate-700">{cards.filter((c) => c.id !== '_other').length}</b> departments ·{' '}
          <b className="text-slate-700">{active.length}</b> active KPIs
        </span>
        <span className="text-emerald-700">{held} held by someone in {month}</span>
        <span className="text-slate-500">{active.length - held} not held</span>
        <div className="flex-1" />
        <label className="flex items-center gap-1.5">
          Month
          <input type="month" className="input !py-1 !text-[12px] w-[140px]" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
        </label>
        <button className="text-brand-600 hover:underline" onClick={onShowAll}>
          Show all KPIs
        </button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {cards.map((c) => (
          <LibraryDeptCard key={c.id} card={c} month={month} onOpen={() => onOpen(c.id)} />
        ))}
      </div>
    </div>
  );
}

function LibraryDeptCard({
  card,
  month,
  onOpen,
}: {
  card: { id: string; name: string; list: any[] };
  month: string;
  onOpen: () => void;
}) {
  const active = card.list.filter((k) => k.isActive);
  const inactive = card.list.length - active.length;
  const held = active.filter((k) => (k.holders ?? []).length > 0).length;
  const people = new Set(active.flatMap((k) => (k.holders ?? []).map((h: any) => h.profileId))).size;
  const pending = card.list.filter((k) => k.approvalStatus === 'PENDING').length;
  const pillar = (code: string | null) => active.filter((k) => (k.strategicPillar ?? null) === code).length;
  const pct = (n: number) => (active.length === 0 ? 0 : (n / active.length) * 100);
  const unclassified = pillar(null);
  return (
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
        pending > 0 ? 'border-amber-200' : 'border-slate-200'
      }`}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="font-semibold text-slate-800 truncate" title={card.name}>{card.name}</div>
          <div className="text-[12px] text-slate-500">
            {active.length} active KPI{active.length === 1 ? '' : 's'}
            {inactive > 0 && <span className="text-slate-400"> · {inactive} inactive</span>}
            {pending > 0 && <span className="text-amber-700"> · {pending} awaiting approval</span>}
          </div>
        </div>
        <span className="text-slate-300 text-lg leading-none">›</span>
      </div>

      <div className="mt-3 flex h-2 w-full overflow-hidden rounded-full bg-slate-100" title="Strategic pillar mix of the active KPIs">
        {['GROW_PROFITABILITY', 'OPERATING_SYSTEM_MATURITY', 'CUSTOMER_EXPERIENCE'].map((p) => (
          <div key={p} className={PILLAR_BAR[p]} style={{ width: `${pct(pillar(p))}%` }} />
        ))}
      </div>
      <div className="mt-1.5 flex flex-wrap gap-x-2 text-[10.5px] text-slate-500">
        {PILLARS.map((p) => (
          <span key={p.code}>
            <span className={`inline-block h-1.5 w-1.5 rounded-full mr-1 align-middle ${PILLAR_BAR[p.code]}`} />
            {p.label} {pillar(p.code)}
          </span>
        ))}
        {unclassified > 0 && <span className="text-slate-400">Not classified {unclassified}</span>}
      </div>

      <div className="mt-3 grid grid-cols-3 gap-1 text-center">
        {(
          [
            ['Held this month', held, held > 0 ? 'text-emerald-700' : 'text-slate-400'],
            ['Not held', active.length - held, active.length - held > 0 ? 'text-amber-700' : 'text-slate-400'],
            ['People', people, 'text-slate-800'],
          ] as [string, number, string][]
        ).map(([label, n, cls]) => (
          <div key={label}>
            <div className={`text-base font-bold tabular-nums ${cls}`}>{n}</div>
            <div className="text-[9.5px] leading-tight text-slate-400">{label}</div>
          </div>
        ))}
      </div>

    </div>
  );
}

/** Who holds a KPI in the month, each name opening that person's results on the Submissions screen. */
function Holders({
  k,
  month,
  total,
  submissionsHref,
}: {
  k: any;
  month: string;
  total: number;
  submissionsHref: (params: Record<string, string>) => string;
}) {
  const holders: any[] = k.holders ?? [];
  if (holders.length === 0) {
    return (
      <span className="text-slate-400" title={`${total} assignment${total === 1 ? '' : 's'} in all, none of them due in ${month}`}>
        Nobody{total > 0 ? ` (${total} other)` : ''}
      </span>
    );
  }
  const shown = holders.slice(0, 2);
  return (
    <span className="flex flex-wrap items-center gap-1 max-w-[230px]">
      {shown.map((h) => (
        <Link
          key={h.profileId}
          href={submissionsHref({ q: h.employeeId, employee: h.profileId })}
          className="rounded-full bg-brand-50 text-brand-700 hover:bg-brand-100 px-2 py-0.5 truncate max-w-[150px]"
          title={`Enter or review ${h.fullName}'s ${month} results`}
        >
          {h.fullName.split(' ').slice(0, 2).join(' ')}
        </Link>
      ))}
      {holders.length > shown.length && (
        <Link
          href={submissionsHref({ q: k.kpiCode })}
          className="text-brand-600 hover:underline"
          title={holders.map((h) => h.fullName).join(', ')}
        >
          +{holders.length - shown.length} more
        </Link>
      )}
    </span>
  );
}
