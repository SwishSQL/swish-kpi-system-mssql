'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api, fmt, monthKeyNow } from '@/lib/clientApi';
import { useApp } from '@/components/AppContext';
import { quarterLabel, shiftQuarter } from '@/lib/companies';
import { setAdminDepartmentHint } from '@/lib/adminLinks';
import ConfirmRemove from '@/components/admin/ConfirmRemove';

/** "2026-12" -> "December 2026" */
function monthLabel(m: string) {
  const [y, mo] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mo - 1, 1)).toLocaleString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

/** The months offered in the picker: 18 back to 2 ahead of the current one. */
function monthOptions(current: string) {
  const [y, m] = current.split('-').map(Number);
  const out: string[] = [];
  for (let i = 2; i >= -18; i--) {
    const d = new Date(Date.UTC(y, m - 1 + i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/** Score colour, same bands as the dashboard distribution. */
function scoreTone(v: number | null) {
  if (v === null) return 'text-slate-400';
  if (v >= 90) return 'text-emerald-700';
  if (v >= 80) return 'text-brand-700';
  if (v >= 60) return 'text-amber-700';
  return 'text-red-700';
}

const pct = (v: number | null | undefined) => (v === null || v === undefined ? '—' : `${fmt(v, 1)}%`);

export default function DepartmentsTab() {
  const { can, setAdminTab, setDepartmentId, setMonth } = useApp();
  const router = useRouter();
  // Summary month (default: this month) and its quarter's figures per department.
  const [month, setSummaryMonth] = useState(monthKeyNow());
  const [summary, setSummary] = useState<any>(null);
  const [summaryError, setSummaryError] = useState('');
  const [summaryLoading, setSummaryLoading] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleRow = (id: string) =>
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  const [allRows, setAllRows] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  // '' = any brand, 'none' = no brand, otherwise a brand id.
  const [brandFilter, setBrandFilter] = useState('');
  const [brands, setBrands] = useState<any[]>([]);
  const [quarter, setQuarter] = useState('');
  const [canManageBrands, setCanManageBrands] = useState(false);
  const [form, setForm] = useState({ code: '', name: '', departmentManagerEmployeeId: '', companyId: '' });
  // null = closed. Holds the row being edited plus its working values.
  const [edit, setEdit] = useState<any>(null);
  const [removing, setRemoving] = useState<any>(null);
  const [ok, setOk] = useState('');
  const [editBusy, setEditBusy] = useState(false);
  const [editError, setEditError] = useState('');

  const rows = useMemo(
    () =>
      allRows.filter((d) => {
        if (q) {
          const s = q.toLowerCase();
          if (!d.name.toLowerCase().includes(s) && !d.code.toLowerCase().includes(s)) return false;
        }
        if (statusFilter === 'active' && !d.isActive) return false;
        if (statusFilter === 'inactive' && d.isActive) return false;
        if (statusFilter === 'no_manager' && d.departmentManagerEmployeeId) return false;
        if (statusFilter === 'empty' && d.employeeCount > 0) return false;
        if (brandFilter === 'none' ? !!d.brandId : brandFilter && d.brandId !== brandFilter) return false;
        return true;
      }),
    [allRows, q, statusFilter, brandFilter]
  );

  const load = useCallback(() => {
    api('/api/departments')
      .then((r) => { setAllRows(r.departments); setQuarter(r.quarter ?? ''); setCanManageBrands(!!r.canManageBrands); })
      .catch((e) => setMsg(e.message));
  }, []);
  useEffect(load, [load]);
  useEffect(() => {
    api('/api/companies').then((r) => setBrands(r.companies)).catch(() => {});
  }, []);
  const activeBrands = useMemo(() => brands.filter((b) => b.isActive), [brands]);
  const brandById = useMemo(() => new Map(brands.map((b) => [b.id, b])), [brands]);

  useEffect(() => {
    let live = true;
    setSummaryLoading(true);
    setSummaryError('');
    api(`/api/departments/summary?month=${month}`)
      .then((r) => { if (live) setSummary(r); })
      .catch((e) => { if (live) { setSummary(null); setSummaryError(e.message); } })
      .finally(() => { if (live) setSummaryLoading(false); });
    return () => { live = false; };
  }, [month]);
  const summaryById = useMemo(
    () => new Map<string, any>((summary?.departments ?? []).map((d: any) => [d.id, d])),
    [summary]
  );

  /** Brand and the group above it, as recorded - nothing inferred. */
  function scopeOf(brandId: string | null) {
    if (!brandId) return null;
    const b = brandById.get(brandId);
    if (!b) return null;
    if (b.companyType === 'PARENT') return { brand: b.name, group: `${b.name} (group level)` };
    return { brand: b.name, group: b.parentCompanyName ?? null };
  }

  // Shortcuts to the other screens, narrowed to the department where the
  // target screen takes a department filter.
  function openTab(tab: string, departmentId: string) {
    setAdminDepartmentHint(tab, departmentId);
    setAdminTab(tab);
  }
  function openSubmissions(departmentId: string) {
    setDepartmentId(departmentId);
    setMonth(month);
    router.push(`/?month=${encodeURIComponent(month)}&department=${encodeURIComponent(departmentId)}`);
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setMsg('');
    try {
      await api('/api/departments', {
        body: {
          code: form.code,
          name: form.name,
          departmentManagerEmployeeId: form.departmentManagerEmployeeId || null,
          ...(form.companyId ? { companyId: form.companyId } : {}),
        },
      });
      setForm({ code: '', name: '', departmentManagerEmployeeId: '', companyId: '' });
      load();
    } catch (err: any) {
      setMsg(err.message);
    }
  }

  async function patch(id: string, body: any) {
    setMsg('');
    try {
      await api(`/api/departments/${id}`, { method: 'PATCH', body });
      load();
    } catch (err: any) {
      setMsg(err.message);
    }
  }

  function openEdit(d: any) {
    setEditError('');
    setEdit({
      id: d.id,
      code: d.code,
      name: d.name,
      departmentManagerEmployeeId: d.departmentManagerEmployeeId ?? '',
      isActive: d.isActive,
      employeeCount: d.employeeCount,
      originalName: d.name,
      companyId: d.brandId ?? '',
      originalCompanyId: d.brandId ?? '',
      brandQuarter: quarter,
    });
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    setEditError('');
    setEditBusy(true);
    const brandChanged = canManageBrands && edit.companyId !== edit.originalCompanyId;
    if (!can('departments.manage') && !brandChanged) {
      setEdit(null);
      setEditBusy(false);
      return;
    }
    try {
      await api(`/api/departments/${edit.id}`, {
        method: 'PATCH',
        body: {
          ...(can('departments.manage')
            ? {
                code: edit.code.trim(),
                name: edit.name.trim(),
                departmentManagerEmployeeId: edit.departmentManagerEmployeeId.trim() || null,
                isActive: edit.isActive,
              }
            : {}),
          ...(brandChanged ? { companyId: edit.companyId || null, brandEffectiveQuarter: edit.brandQuarter } : {}),
        },
      });
      setEdit(null);
      setMsg('');
      load();
    } catch (err: any) {
      setEditError(err.message);
    } finally {
      setEditBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      {msg && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{msg}</div>}
      {ok && <div className="text-sm px-3 py-2 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-700" onClick={() => setOk('')}>{ok}</div>}

      <div className="card p-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        <div>
          <label className="label">Figures for</label>
          <select className="input !text-[13px]" value={month} onChange={(e) => setSummaryMonth(e.target.value)}>
            {monthOptions(monthKeyNow()).map((m) => (
              <option key={m} value={m}>{monthLabel(m)}{m === monthKeyNow() ? ' (this month)' : ''}</option>
            ))}
          </select>
        </div>
        {summaryError ? (
          <span className="text-[12.5px] text-red-700">{summaryError}</span>
        ) : summary ? (
          <>
            <Tile
              label="Active employees"
              value={String(summary.totals.activeEmployees)}
              sub={summary.totals.people ? `${summary.totals.people.eligible} with KPIs due` : 'in departments'}
            />
            {summary.totals.people && (
              <>
                <Tile label="Submitted" value={pct(summary.totals.submissionRate)} sub={`${summary.totals.people.submitted} of ${summary.totals.people.eligible} people`} />
                <Tile label="Approved" value={pct(summary.totals.approvalRate)} sub={`${summary.totals.people.approved} of ${summary.totals.people.eligible} people`} />
              </>
            )}
            <Tile
              label={`Profiles · ${quarterLabel(summary.quarter)}`}
              value={`${summary.totals.profiles.notSet} not set`}
              sub={`${summary.totals.profiles.financialKpi} Financial + KPI · ${summary.totals.profiles.kpiOnly} KPI Only`}
            />
          </>
        ) : (
          <span className="text-[12.5px] text-slate-400">{summaryLoading ? 'Loading figures…' : ''}</span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input className="input flex-1 min-w-[170px] sm:flex-none sm:w-56" placeholder="Search name or code…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input !text-[13px]" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">Any status</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="no_manager">Without a manager</option>
          <option value="empty">Without employees</option>
        </select>
        <select className="input !text-[13px]" value={brandFilter} onChange={(e) => setBrandFilter(e.target.value)}>
          <option value="">All brands</option>
          <option value="none">No brand</option>
          {brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        {(q || statusFilter || brandFilter) && (
          <button className="text-[12px] text-brand-600 hover:underline" onClick={() => { setQ(''); setStatusFilter(''); setBrandFilter(''); }}>Clear</button>
        )}
        <span className="text-[12px] text-slate-400">{rows.length} of {allRows.length}</span>
      </div>

      {can('departments.manage') && (
        <form onSubmit={create} className="card p-4 grid sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
          <div><label className="label">Code *</label><input className="input w-full" required value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></div>
          <div><label className="label">Name *</label><input className="input w-full" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div><label className="label">Manager (Employee ID)</label><input className="input w-full" value={form.departmentManagerEmployeeId} onChange={(e) => setForm({ ...form, departmentManagerEmployeeId: e.target.value })} /></div>
          {canManageBrands && (
            <div>
              <label className="label">Brand</label>
              <select className="input w-full" value={form.companyId} onChange={(e) => setForm({ ...form, companyId: e.target.value })}>
                <option value="">{activeBrands.length ? 'No brand' : 'No brands registered yet'}</option>
                {activeBrands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
          )}
          <button className="btn-primary w-full sm:w-auto">+ Add Department</button>
        </form>
      )}

      {/* Mobile cards */}
      <div className="md:hidden space-y-2">
        {rows.map((d) => (
          <div key={d.id} className="card p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold text-sm text-slate-800">{d.name}</div>
                <div className="text-[11px] text-slate-400 font-mono truncate">{d.code}</div>
              </div>
              <span className={`badge shrink-0 ${d.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500'}`}>
                {d.isActive ? 'Active' : 'Inactive'}
              </span>
            </div>
            <div className="mt-2">
              <div className="field"><span className="field-label">Employees</span><span className="field-value">{d.employeeCount}</span></div>
              <div className="field">
                <span className="field-label">Brand / Group</span>
                <span className="field-value">
                  {d.brandName ?? <span className="text-amber-600">No brand</span>}
                  {scopeOf(d.brandId)?.group && <span className="text-slate-400"> · {scopeOf(d.brandId)!.group}</span>}
                  {scopeOf(d.brandId) && !scopeOf(d.brandId)!.group && <span className="text-amber-600"> · no group recorded</span>}
                </span>
              </div>
              <SummaryFields s={summaryById.get(d.id)} loading={summaryLoading} quarter={summary?.quarter} />
              <div className="field">
                <span className="field-label">Manager</span>
                <span className="field-value">
                  {can('departments.manage') ? (
                    <ManagerEditor dept={d} onSave={(v) => patch(d.id, { departmentManagerEmployeeId: v || null })} />
                  ) : (
                    d.departmentManagerName ?? d.departmentManagerEmployeeId ?? '—'
                  )}
                </span>
              </div>
            </div>
            <DeptLinks
              className="flex flex-wrap gap-1.5 mt-2.5"
              can={can}
              monthText={monthLabel(month)}
              onTab={(tab) => openTab(tab, d.id)}
              onSubmissions={() => openSubmissions(d.id)}
            />
            {can('departments.manage') ? (
              <div className="flex gap-1.5 mt-2.5">
                <button className="btn-secondary btn-xs" onClick={() => openEdit(d)}>Edit</button>
                <button className={`btn-xs ${d.isActive ? 'btn-danger' : 'btn-primary'}`} onClick={() => patch(d.id, { isActive: !d.isActive })}>
                  {d.isActive ? 'Deactivate' : 'Activate'}
                </button>
                {can('departments.delete') && (
                  <button className="btn-secondary btn-xs !text-red-600" onClick={() => setRemoving(d)}>Remove</button>
                )}
              </div>
            ) : canManageBrands ? (
              <div className="flex gap-1.5 mt-2.5">
                <button className="btn-secondary btn-xs" onClick={() => openEdit(d)}>Change brand</button>
              </div>
            ) : null}
          </div>
        ))}
      </div>

      {/* Desktop table */}
      <div className="hidden md:block card table-scroll">
        <table className="w-full min-w-[1180px]">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Code</th>
              <th className="table-th">Name</th>
              <th className="table-th">Department Manager</th>
              <th className="table-th">Brand / Group</th>
              <th className="table-th">Employees</th>
              <th className="table-th" title={`KPI rows due in ${monthLabel(month)}, and the people they are due to`}>KPIs due</th>
              <th className="table-th" title="People with every due KPI in and nothing returned">Submitted</th>
              <th className="table-th" title="People whose month is fully approved">Approved</th>
              <th className="table-th" title="Mean of the members' approved KPI averages for the quarter">{summary?.quarter ? `${quarterLabel(summary.quarter)} score` : 'Quarter score'}</th>
              <th className="table-th" title="Performance Profiles in force for the quarter">Profiles</th>
              <th className="table-th">Status</th>
              {(can('departments.manage') || canManageBrands) && <th className="table-th">Actions</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((d) => {
              const s = summaryById.get(d.id);
              const scope = scopeOf(d.brandId);
              const thenBrand = s && s.brandIdAtQuarter !== (d.brandId ?? null) && summary?.quarter !== quarter ? s.brandIdAtQuarter : undefined;
              const isOpen = expanded.has(d.id);
              return (
              <Fragment key={d.id}>
              <tr className="border-t border-slate-100 align-top">
                <td className="table-td font-mono text-xs">
                  <button type="button" className="text-slate-400 hover:text-slate-600 mr-1" onClick={() => toggleRow(d.id)} aria-expanded={isOpen} title="Details and shortcuts">
                    {isOpen ? '▾' : '▸'}
                  </button>
                  {d.code}
                </td>
                <td className="table-td font-medium">
                  <button type="button" className="text-left hover:underline" onClick={() => toggleRow(d.id)}>{d.name}</button>
                </td>
                <td className="table-td">
                  {can('departments.manage') ? (
                    <ManagerEditor dept={d} onSave={(v) => patch(d.id, { departmentManagerEmployeeId: v || null })} />
                  ) : (
                    d.departmentManagerName ?? d.departmentManagerEmployeeId ?? '—'
                  )}
                </td>
                <td className="table-td">
                  {d.brandName ?? <span className="badge bg-amber-100 text-amber-700">No brand</span>}
                  {scope && (
                    <div className="text-[11px]">
                      {scope.group ? <span className="text-slate-400">{scope.group}</span> : <span className="text-amber-600">No group recorded</span>}
                    </div>
                  )}
                  {thenBrand !== undefined && (
                    <div className="text-[11px] text-slate-400">
                      In {quarterLabel(summary.quarter)}: {thenBrand ? brandById.get(thenBrand)?.name ?? 'another brand' : 'no brand'}
                    </div>
                  )}
                </td>
                <td className="table-td">{d.employeeCount}</td>
                <td className="table-td whitespace-nowrap">
                  {!s ? <Pending loading={summaryLoading} /> : !s.people ? <NoAccess what="submissions" /> : s.people.kpisDue ? (
                    <>{s.people.kpisDue}<div className="text-[11px] text-slate-400">{s.people.eligible} {s.people.eligible === 1 ? 'person' : 'people'}</div></>
                  ) : <span className="text-slate-400">None</span>}
                </td>
                <td className="table-td whitespace-nowrap">
                  {!s ? <Pending loading={summaryLoading} /> : !s.people ? <NoAccess what="submissions" /> : (
                    <RateCell part={s.people.submitted} whole={s.people.eligible} rate={s.submissionRate} tone="bg-indigo-400" />
                  )}
                </td>
                <td className="table-td whitespace-nowrap">
                  {!s ? <Pending loading={summaryLoading} /> : !s.people ? <NoAccess what="submissions" /> : (
                    <RateCell part={s.people.approved} whole={s.people.eligible} rate={s.approvalRate} tone="bg-emerald-500" />
                  )}
                </td>
                <td className="table-td whitespace-nowrap">
                  {!s ? <Pending loading={summaryLoading} /> : !s.score ? <NoAccess what="scores" /> : <ScoreCell score={s.score} />}
                </td>
                <td className="table-td whitespace-nowrap">
                  {s ? <ProfileCounts p={s.profiles} /> : <Pending loading={summaryLoading} />}
                </td>
                <td className="table-td">
                  <span className={`badge ${d.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500'}`}>
                    {d.isActive ? 'Active' : 'Inactive'}
                  </span>
                </td>
                {can('departments.manage') ? (
                  <td className="table-td whitespace-nowrap">
                    <button className="btn-secondary btn-xs mr-1" onClick={() => openEdit(d)}>Edit</button>
                    <button className={`btn-xs ${d.isActive ? 'btn-danger' : 'btn-primary'}`} onClick={() => patch(d.id, { isActive: !d.isActive })}>
                      {d.isActive ? 'Deactivate' : 'Activate'}
                    </button>
                    {can('departments.delete') && (
                      <button className="btn-secondary btn-xs ml-1 !text-red-600" onClick={() => setRemoving(d)}>Remove</button>
                    )}
                  </td>
                ) : canManageBrands ? (
                  <td className="table-td whitespace-nowrap">
                    <button className="btn-secondary btn-xs" onClick={() => openEdit(d)}>Change brand</button>
                  </td>
                ) : null}
              </tr>
              {isOpen && (
                <tr className="bg-slate-50/60">
                  <td colSpan={(can('departments.manage') || canManageBrands) ? 12 : 11} className="px-3 py-3">
                    <DetailPanel s={s} loading={summaryLoading} monthText={monthLabel(month)} quarter={summary?.quarter} />
                    <DeptLinks
                      className="flex flex-wrap gap-1.5 mt-3"
                      can={can}
                      monthText={monthLabel(month)}
                      onTab={(tab) => openTab(tab, d.id)}
                      onSubmissions={() => openSubmissions(d.id)}
                    />
                  </td>
                </tr>
              )}
              </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="text-[11.5px] text-slate-400">
        Figures for {monthLabel(month)} count active employees with KPIs due that month (anyone on vacation has none).
        Submitted = every due KPI in and nothing returned; Approved = the month fully approved - the same verdicts as
        the Submissions screen and the reminder emails. The quarter score is the mean of the members&apos; approved KPI
        averages for {summary?.quarter ? quarterLabel(summary.quarter) : 'the quarter'}; months not yet approved are left out, never
        counted as zero, and make it provisional. Profiles are the Performance Profiles in force for that quarter.
      </p>

      {removing && (
        <ConfirmRemove
          title={`Remove ${removing.name}?`}
          confirmLabel="Remove department"
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            const r = await api(`/api/departments/${removing.id}`, { method: 'DELETE', body: {} });
            setRemoving(null);
            setMsg('');
            setOk(`✔ ${r.name} removed.`);
            load();
          }}
        >
          <p>The department is deleted for good, with its brand links and reminder history.</p>
          <p className="text-[12px] text-slate-500">
            Only an empty department can be removed: no employees (active or inactive) and no KPIs in the library.
            {removing.employeeCount > 0 && <> It has <b>{removing.employeeCount}</b> active employee{removing.employeeCount === 1 ? '' : 's'} now - move them first.</>}
          </p>
        </ConfirmRemove>
      )}

      {/* Edit — opens over the row, like the other admin screens */}
      {edit && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !editBusy && setEdit(null)}
        >
          <form
            onSubmit={saveEdit}
            onClick={(e) => e.stopPropagation()}
            className="card w-full sm:max-w-md p-5 space-y-3 rounded-b-none sm:rounded-lg"
          >
            <h3 className="font-bold text-slate-800">Edit {edit.originalName}</h3>

            {can('departments.manage') && (<>
            <div>
              <label className="label">Code *</label>
              <input className="input w-full" required value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} />
            </div>
            <div>
              <label className="label">Name *</label>
              <input className="input w-full" required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
            </div>
            <div>
              <label className="label">Department Manager (Employee ID)</label>
              <input
                className="input w-full"
                placeholder="Leave empty for no manager"
                value={edit.departmentManagerEmployeeId}
                onChange={(e) => setEdit({ ...edit, departmentManagerEmployeeId: e.target.value })}
              />
              <p className="text-[11px] text-slate-400 mt-1">
                The manager approves this department&apos;s results, so leaving it empty holds their month at the
                department stage.
              </p>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} />
              Active
            </label>
            </>)}

            {canManageBrands && (
              <div className="space-y-2">
                <div>
                  <label className="label">Brand</label>
                  <select className="input w-full" value={edit.companyId} onChange={(e) => setEdit({ ...edit, companyId: e.target.value })}>
                    <option value="">{activeBrands.length ? 'No brand' : 'No brands registered yet'}</option>
                    {activeBrands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                    {edit.originalCompanyId && !activeBrands.some((b) => b.id === edit.originalCompanyId) && (
                      <option value={edit.originalCompanyId}>{brands.find((b) => b.id === edit.originalCompanyId)?.name ?? 'Current brand'} (inactive)</option>
                    )}
                  </select>
                </div>
                {edit.companyId !== edit.originalCompanyId && edit.originalCompanyId && (
                  <div>
                    <label className="label">Effective from</label>
                    <select className="input w-full" value={edit.brandQuarter} onChange={(e) => setEdit({ ...edit, brandQuarter: e.target.value })}>
                      {[-4, -3, -2, -1, 0, 1, 2].map((n) => shiftQuarter(quarter, n)).map((o) => (
                        <option key={o} value={o}>{quarterLabel(o)}{o === quarter ? ' (this quarter)' : ''}</option>
                      ))}
                    </select>
                  </div>
                )}
                <p className="text-[11px] text-slate-400">
                  Everyone in this department belongs to its brand.
                  {edit.originalCompanyId
                    ? ' A move applies from the quarter picked; earlier quarters keep the old brand.'
                    : ' The first brand also covers the quarters before it.'}
                </p>
              </div>
            )}

            <div className="text-[11.5px] text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
              {edit.employeeCount} employee{edit.employeeCount === 1 ? '' : 's'} sit in this department. Renaming it
              changes the name everywhere it appears; it does not move anyone.
            </div>

            {editError && (
              <div className="rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">
                {editError}
              </div>
            )}

            <div className="flex gap-2 justify-end pt-1">
              <button type="button" className="btn-secondary" disabled={editBusy} onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn-primary" disabled={editBusy}>{editBusy ? 'Saving…' : 'Save Changes'}</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

function ManagerEditor({ dept, onSave }: { dept: any; onSave: (v: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(dept.departmentManagerEmployeeId ?? '');
  if (!editing) {
    return (
      <button className="text-sm text-brand-600 hover:underline" onClick={() => setEditing(true)}>
        {dept.departmentManagerName ?? dept.departmentManagerEmployeeId ?? 'Assign manager'}
      </button>
    );
  }
  return (
    <span className="inline-flex gap-1">
      <input className="input !py-0.5 !text-xs w-24" value={value} onChange={(e) => setValue(e.target.value)} placeholder="Employee ID" />
      <button className="btn-primary btn-xs" onClick={() => { onSave(value); setEditing(false); }}>Save</button>
      <button className="btn-secondary btn-xs" onClick={() => setEditing(false)}>✕</button>
    </span>
  );
}

function Tile({ label, value, sub }: { label: string; value: string; sub: string }) {
  return (
    <div className="min-w-[120px]">
      <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</div>
      <div className="text-[17px] font-semibold text-slate-800 leading-tight">{value}</div>
      <div className="text-[11px] text-slate-500">{sub}</div>
    </div>
  );
}

function Pending({ loading }: { loading: boolean }) {
  return <span className="text-slate-300">{loading ? '…' : '—'}</span>;
}

/** A figure the viewer's role does not cover (company-wide submissions or dashboards). */
function NoAccess({ what }: { what: 'submissions' | 'scores' }) {
  return (
    <span className="text-slate-300" title={what === 'submissions' ? 'Needs access to all submissions' : 'Needs access to all dashboards'}>
      —
    </span>
  );
}

function RateCell({ part, whole, rate, tone }: { part: number; whole: number; rate: number | null; tone: string }) {
  if (!whole) return <span className="text-slate-400">—</span>;
  return (
    <div className="min-w-[78px]">
      <div className="text-[13px]">{part}/{whole} <span className="text-[11px] text-slate-400">{pct(rate)}</span></div>
      <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden mt-0.5">
        <div className={`h-full ${tone}`} style={{ width: `${Math.min(100, rate ?? 0)}%` }} />
      </div>
    </div>
  );
}

function ScoreCell({ score }: { score: any }) {
  if (score.average === null) {
    return <span className="text-[12px] text-slate-400" title="No approved month in the quarter yet">{score.employeesWithKpis ? 'No approved month yet' : '—'}</span>;
  }
  return (
    <div>
      <span className={`font-semibold ${scoreTone(score.average)}`}>{fmt(score.average)}%</span>
      {score.provisional && (
        <span className="badge bg-amber-50 text-amber-700 ml-1" title={`${score.monthsApproved} of ${score.monthsDue} person-months approved`}>provisional</span>
      )}
      <div className="text-[11px] text-slate-400">{score.monthsApproved}/{score.monthsDue} months approved</div>
    </div>
  );
}

function ProfileCounts({ p }: { p: { financialKpi: number; kpiOnly: number; notSet: number } }) {
  return (
    <div className="flex flex-wrap gap-1">
      <span className="badge bg-indigo-100 text-indigo-700" title="Financial + KPI">F+K {p.financialKpi}</span>
      <span className="badge bg-teal-100 text-teal-700" title="KPI Only">KPI {p.kpiOnly}</span>
      <span className={`badge ${p.notSet ? 'bg-slate-100 text-slate-600' : 'bg-slate-50 text-slate-400'}`} title="No profile in force">Not set {p.notSet}</span>
    </div>
  );
}

/** Label/value rows for the mobile card. */
function SummaryFields({ s, loading, quarter }: { s: any; loading: boolean; quarter?: string }) {
  if (!s) {
    return <div className="field"><span className="field-label">This month</span><span className="field-value"><Pending loading={loading} /></span></div>;
  }
  return (
    <>
      {s.people && (
        <>
          <div className="field"><span className="field-label">KPIs due</span><span className="field-value">{s.people.kpisDue} · {s.people.eligible} people</span></div>
          <div className="field"><span className="field-label">Submitted</span><span className="field-value">{s.people.submitted}/{s.people.eligible} · {pct(s.submissionRate)}</span></div>
          <div className="field"><span className="field-label">Approved</span><span className="field-value">{s.people.approved}/{s.people.eligible} · {pct(s.approvalRate)}</span></div>
        </>
      )}
      {s.score && (
        <div className="field">
          <span className="field-label">{quarter ? `${quarterLabel(quarter)} score` : 'Quarter score'}</span>
          <span className="field-value"><ScoreCell score={s.score} /></span>
        </div>
      )}
      <div className="field"><span className="field-label">Profiles</span><span className="field-value"><ProfileCounts p={s.profiles} /></span></div>
    </>
  );
}

/** The expanded row: where the month stands, the quarter score and profile counts. */
function DetailPanel({ s, loading, monthText, quarter }: { s: any; loading: boolean; monthText: string; quarter?: string }) {
  if (!s) return <div className="text-[12.5px] text-slate-400">{loading ? 'Loading figures…' : 'Figures unavailable.'}</div>;
  const p = s.people;
  const w = (n: number) => (p?.eligible ? `${(n / p.eligible) * 100}%` : '0%');
  return (
    <div className="grid gap-4 md:grid-cols-3 text-[12.5px]">
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1">Submissions · {monthText}</div>
        {!p ? (
          <div className="text-slate-400">Needs access to all submissions.</div>
        ) : p.eligible ? (
          <>
            <div className="flex h-2 rounded-full overflow-hidden bg-slate-100" title={`${p.approved} approved · ${p.awaiting} awaiting approval · ${p.returned} returned · ${p.notSubmitted} not submitted`}>
              <div className="bg-emerald-500" style={{ width: w(p.approved) }} />
              <div className="bg-indigo-400" style={{ width: w(p.awaiting) }} />
              <div className="bg-red-400" style={{ width: w(p.returned) }} />
            </div>
            <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 text-slate-600">
              <span><b className="text-emerald-700">{p.approved}</b> approved</span>
              <span><b className="text-indigo-700">{p.awaiting}</b> awaiting approval</span>
              <span><b className="text-red-700">{p.returned}</b> returned</span>
              <span><b className="text-amber-700">{p.notSubmitted}</b> not submitted</span>
            </div>
            <div className="text-[11px] text-slate-400 mt-1">{p.eligible} {p.eligible === 1 ? 'person has' : 'people have'} {p.kpisDue} KPI{p.kpisDue === 1 ? '' : 's'} due.</div>
          </>
        ) : (
          <div className="text-slate-400">Nobody in this department has KPIs due this month.</div>
        )}
      </div>
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1">KPI score · {quarter ? quarterLabel(quarter) : 'quarter'}</div>
        {s.score ? (
          <>
            <ScoreCell score={s.score} />
            <div className="text-[11px] text-slate-500 mt-1">
              {s.score.employeesCounted} of {s.score.employeesWithKpis} people with KPIs have an approved month.
              {s.score.provisional ? ' Can still move as the remaining months are approved.' : s.score.average !== null ? ' Every due month is approved.' : ''}
            </div>
          </>
        ) : (
          <div className="text-slate-400">Needs access to all dashboards.</div>
        )}
      </div>
      <div>
        <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-400 mb-1">Performance Profiles · {quarter ? quarterLabel(quarter) : 'quarter'}</div>
        <div className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-0.5 text-slate-600 max-w-[220px]">
          <span>Financial + KPI</span><b>{s.profiles.financialKpi}</b>
          <span>KPI Only</span><b>{s.profiles.kpiOnly}</b>
          <span>Not set</span><b>{s.profiles.notSet}</b>
        </div>
        <div className="text-[11px] text-slate-400 mt-1">Of {s.activeEmployees} active employee{s.activeEmployees === 1 ? '' : 's'}. Set per person in Users.</div>
      </div>
    </div>
  );
}

/** Shortcuts to the screens that already list a department's people, KPIs and results. */
function DeptLinks({
  className,
  can,
  monthText,
  onTab,
  onSubmissions,
}: {
  className: string;
  can: (perm: string) => boolean;
  monthText: string;
  onTab: (tab: string) => void;
  onSubmissions: () => void;
}) {
  return (
    <div className={className}>
      {can('users.view') && <button type="button" className="btn-secondary btn-xs" onClick={() => onTab('users')}>Users</button>}
      {can('kpi_library.view') && <button type="button" className="btn-secondary btn-xs" onClick={() => onTab('kpis')}>KPI Library</button>}
      {can('kpi_assignments.view') && <button type="button" className="btn-secondary btn-xs" onClick={() => onTab('assignments')}>Assignments</button>}
      <button type="button" className="btn-secondary btn-xs" onClick={onSubmissions}>Submissions · {monthText}</button>
    </div>
  );
}
