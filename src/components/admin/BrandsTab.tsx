'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/clientApi';
import { useApp } from '@/components/AppContext';
import { quarterLabel, shiftQuarter } from '@/lib/companies';
import ConfirmRemove from '@/components/admin/ConfirmRemove';

// Brands are stored as companies: the group (PARENT) and its brands (SUBSIDIARY).
const TYPE_LABEL: Record<string, string> = { PARENT: 'Group', SUBSIDIARY: 'Brand' };

export default function BrandsTab() {
  const { can } = useApp();
  const [rows, setRows] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [unlinked, setUnlinked] = useState<any[]>([]);
  const [quarter, setQuarter] = useState('');
  const [notAssigned, setNotAssigned] = useState(0);
  const [q, setQ] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [msg, setMsg] = useState('');
  const [ok, setOk] = useState('');
  const [form, setForm] = useState({ code: '', name: '', companyType: 'SUBSIDIARY', parentCompanyId: '' });
  const [edit, setEdit] = useState<any>(null);
  const [editError, setEditError] = useState('');
  const [busy, setBusy] = useState(false);
  const [viewing, setViewing] = useState<any>(null);
  const [viewEmployees, setViewEmployees] = useState<any[] | null>(null);
  // Linking departments: the brand, the ticked department ids and the quarter.
  const [removing, setRemoving] = useState<any>(null);
  const [linking, setLinking] = useState<{ brand: any; ids: Set<string>; quarter: string; filter: string; error: string } | null>(null);

  const load = useCallback(() => {
    api('/api/companies')
      .then((r) => {
        setRows(r.companies);
        setDepartments(r.departments ?? []);
        setUnlinked(r.unlinkedDepartments ?? []);
        setQuarter(r.quarter);
        setNotAssigned(r.notAssigned);
      })
      .catch((e) => setMsg(e.message));
  }, []);
  useEffect(load, [load]);

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    return rows.filter((c) => {
      if (term && !c.name.toLowerCase().includes(term) && !c.code.toLowerCase().includes(term)) return false;
      if (typeFilter && c.companyType !== typeFilter) return false;
      if (statusFilter === 'active' && !c.isActive) return false;
      if (statusFilter === 'inactive' && c.isActive) return false;
      return true;
    });
  }, [rows, q, typeFilter, statusFilter]);

  const parents = rows.filter((c) => c.companyType === 'PARENT' && c.isActive);
  const brandName = useMemo(() => new Map(rows.map((c) => [c.id, c.name])), [rows]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setMsg(''); setOk('');
    try {
      await api('/api/companies', {
        body: {
          code: form.code,
          name: form.name,
          companyType: form.companyType,
          parentCompanyId: form.companyType === 'SUBSIDIARY' ? form.parentCompanyId || null : null,
        },
      });
      setOk(`✔ ${form.name} added. Use Departments on its row to say which departments belong to it.`);
      setForm({ code: '', name: '', companyType: 'SUBSIDIARY', parentCompanyId: '' });
      load();
    } catch (err: any) { setMsg(err.message); }
  }

  async function patch(id: string, body: any) {
    setMsg(''); setOk('');
    try { await api(`/api/companies/${id}`, { method: 'PATCH', body }); load(); }
    catch (err: any) { setMsg(err.message); }
  }

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!edit) return;
    setBusy(true); setEditError('');
    try {
      await api(`/api/companies/${edit.id}`, {
        method: 'PATCH',
        body: {
          name: edit.name,
          companyType: edit.companyType,
          parentCompanyId: edit.companyType === 'SUBSIDIARY' ? edit.parentCompanyId || null : null,
          isActive: edit.isActive,
        },
      });
      setEdit(null);
      load();
    } catch (err: any) { setEditError(err.message); }
    finally { setBusy(false); }
  }

  function openEmployees(c: any) {
    setViewing(c);
    setViewEmployees(null);
    api(`/api/companies/${c.id}`).then((r) => setViewEmployees(r.employees)).catch((e) => { setViewEmployees([]); setMsg(e.message); });
  }

  function openLinking(c: any) {
    setLinking({ brand: c, ids: new Set(c.departments.map((d: any) => d.id)), quarter, filter: '', error: '' });
  }

  async function saveLinking() {
    if (!linking) return;
    setBusy(true);
    try {
      const r = await api(`/api/companies/${linking.brand.id}/departments`, {
        method: 'PUT',
        body: { departmentIds: [...linking.ids], effectiveQuarter: linking.quarter },
      });
      setLinking(null);
      setMsg('');
      setOk(
        r.joined || r.left
          ? `✔ ${linking.brand.name}: ${r.joined} department${r.joined === 1 ? '' : 's'} added${r.left ? `, ${r.left} removed` : ''} from ${quarterLabel(r.quarter)}.`
          : `${linking.brand.name}: nothing changed.`
      );
      load();
    } catch (err: any) {
      setLinking({ ...linking, error: err.message });
    } finally {
      setBusy(false);
    }
  }

  const manage = can('companies.manage');
  const quarterOptions = quarter ? [-4, -3, -2, -1, 0, 1, 2].map((n) => shiftQuarter(quarter, n)) : [];

  return (
    <div className="space-y-3">
      {msg && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{msg}</div>}
      {ok && <div className="text-sm px-3 py-2 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-700">{ok}</div>}

      <div className="text-[12.5px] px-3 py-2 rounded-md border bg-slate-50 border-slate-200 text-slate-600">
        A brand is made of departments: link each department to its brand, and everyone in that department belongs to
        the brand - nobody is placed in a brand one by one. Shared departments (Finance, HR, IT…) can be linked to the
        group.
      </div>

      {rows.length > 0 && unlinked.length > 0 && (
        <div className="text-[13px] px-3 py-2 rounded-md border bg-amber-50 border-amber-200 text-amber-800">
          <b>{unlinked.length}</b> department{unlinked.length === 1 ? ' has' : 's have'} no brand yet, so{' '}
          <b>{notAssigned}</b> active employee{notAssigned === 1 ? '' : 's'} show as <b>No brand</b>
          {quarter ? ` (${quarterLabel(quarter)})` : ''}:{' '}
          {unlinked.map((d) => `${d.name} (${d.employeeCount})`).join(', ')}.
          {manage && ' Use Departments on a brand below to link them.'}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input className="input flex-1 min-w-[170px] sm:flex-none sm:w-56" placeholder="Search name or code…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input !text-[13px]" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
          <option value="">Any type</option>
          <option value="PARENT">Group</option>
          <option value="SUBSIDIARY">Brand</option>
        </select>
        <select className="input !text-[13px]" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">Any status</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
        {(q || typeFilter || statusFilter) && (
          <button className="text-[12px] text-brand-600 hover:underline" onClick={() => { setQ(''); setTypeFilter(''); setStatusFilter(''); }}>Clear</button>
        )}
        <span className="text-[12px] text-slate-400">{shown.length} of {rows.length}</span>
      </div>

      {manage && (
        <form onSubmit={create} className="card p-4 grid sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
          <div><label className="label">Code *</label><input className="input w-full" required placeholder="MISHMASH" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} /></div>
          <div><label className="label">Name *</label><input className="input w-full" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div>
            <label className="label">Type *</label>
            <select className="input w-full" value={form.companyType} onChange={(e) => setForm({ ...form, companyType: e.target.value })}>
              <option value="SUBSIDIARY">Brand</option>
              <option value="PARENT">Group</option>
            </select>
          </div>
          <div>
            <label className="label">Group</label>
            <select className="input w-full" disabled={form.companyType === 'PARENT'} value={form.parentCompanyId} onChange={(e) => setForm({ ...form, parentCompanyId: e.target.value })}>
              <option value="">—</option>
              {parents.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <button className="btn-primary w-full sm:w-auto">+ Add Brand</button>
        </form>
      )}

      <div className="card table-scroll">
        <table className="w-full min-w-[860px]">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Code</th>
              <th className="table-th">Name</th>
              <th className="table-th">Type</th>
              <th className="table-th">Group</th>
              <th className="table-th">Departments</th>
              <th className="table-th">Employees</th>
              <th className="table-th">Status</th>
              <th className="table-th">Actions</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.id} className="border-t border-slate-100 align-top">
                <td className="table-td font-mono text-xs">{c.code}</td>
                <td className="table-td font-medium">{c.name}</td>
                <td className="table-td">{TYPE_LABEL[c.companyType] ?? c.companyType}</td>
                <td className="table-td text-slate-500">{c.parentCompanyName ?? '—'}</td>
                <td className="table-td text-xs text-slate-600 max-w-[260px]">
                  {c.departments.length ? c.departments.map((d: any) => d.name).join(', ') : <span className="text-slate-400">None yet</span>}
                </td>
                <td className="table-td">{c.employeeCount}</td>
                <td className="table-td">
                  <span className={`badge ${c.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500'}`}>{c.isActive ? 'Active' : 'Inactive'}</span>
                </td>
                <td className="table-td whitespace-nowrap">
                  {manage && c.isActive && (
                    <button className="btn-primary btn-xs mr-1" onClick={() => openLinking(c)}>Departments</button>
                  )}
                  <button className="btn-secondary btn-xs mr-1" onClick={() => openEmployees(c)}>Employees</button>
                  {manage && (
                    <>
                      <button className="btn-secondary btn-xs mr-1" onClick={() => { setEditError(''); setEdit({ ...c, parentCompanyId: c.parentCompanyId ?? '' }); }}>Edit</button>
                      <button className={`btn-xs ${c.isActive ? 'btn-danger' : 'btn-primary'}`} onClick={() => patch(c.id, { isActive: !c.isActive })}>
                        {c.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    </>
                  )}
                  {can('companies.delete') && (
                    <button className="btn-secondary btn-xs ml-1 !text-red-600" onClick={() => setRemoving(c)}>Remove</button>
                  )}
                </td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr><td colSpan={8} className="table-td text-center text-slate-400 py-8">
                {rows.length === 0 ? 'No brands yet. Add the group and its brands above, then link their departments.' : 'No brand matches these filters.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[11.5px] text-slate-400">
        Brands are never deleted - deactivating one stops new departments joining it and keeps every link and record
        already made. Moving a department to another brand applies from the quarter you pick; earlier quarters keep the
        brand they had, so past scorecards do not move. Every change is in the Audit Log.
      </p>

      {edit && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && setEdit(null)}>
          <form onSubmit={saveEdit} onClick={(e) => e.stopPropagation()} className="card w-full sm:max-w-md p-5 space-y-3 rounded-b-none sm:rounded-lg">
            <h3 className="font-bold text-slate-800">Edit {edit.code}</h3>
            <div><label className="label">Name *</label><input className="input w-full" required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
            <div>
              <label className="label">Type</label>
              <select className="input w-full" value={edit.companyType} onChange={(e) => setEdit({ ...edit, companyType: e.target.value })}>
                <option value="SUBSIDIARY">Brand</option>
                <option value="PARENT">Group</option>
              </select>
            </div>
            <div>
              <label className="label">Group</label>
              <select className="input w-full" disabled={edit.companyType === 'PARENT'} value={edit.parentCompanyId} onChange={(e) => setEdit({ ...edit, parentCompanyId: e.target.value })}>
                <option value="">—</option>
                {parents.filter((p) => p.id !== edit.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active
            </label>
            <p className="text-[11.5px] text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
              The code cannot change once created. {edit.departments.length} department{edit.departments.length === 1 ? '' : 's'} and{' '}
              {edit.employeeCount} employee{edit.employeeCount === 1 ? '' : 's'} are in this brand now.
            </p>
            {editError && <div className="rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">{editError}</div>}
            <div className="flex gap-2 justify-end pt-1">
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Changes'}</button>
            </div>
          </form>
        </div>
      )}

      {removing && (
        <ConfirmRemove
          title={`Remove ${removing.name}?`}
          confirmLabel="Remove brand"
          onClose={() => setRemoving(null)}
          onConfirm={async () => {
            const r = await api(`/api/companies/${removing.id}`, { method: 'DELETE', body: {} });
            setRemoving(null);
            setMsg('');
            setOk(`✔ ${r.name} removed.${r.departmentsUnlinked ? ` ${r.departmentsUnlinked} department${r.departmentsUnlinked === 1 ? ' is' : 's are'} now without a brand.` : ''}`);
            load();
          }}
        >
          <p>
            The brand is deleted for good, together with its department links:{' '}
            {removing.departments.length
              ? <><b>{removing.departments.map((d: any) => d.name).join(', ')}</b> will have no brand.</>
              : 'it has no departments.'}
          </p>
          <p className="text-[12px] text-slate-500">
            A brand with Sales/EBITDA records, or with brands under it, cannot be removed - deactivate it instead.
          </p>
        </ConfirmRemove>
      )}

      {linking && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && setLinking(null)}>
          <div className="card w-full sm:max-w-xl p-5 rounded-b-none sm:rounded-lg max-h-[88vh] flex flex-col gap-3" onClick={(e) => e.stopPropagation()}>
            <div>
              <h3 className="font-bold text-slate-800">Departments of {linking.brand.name}</h3>
              <p className="text-[12px] text-slate-500 mt-0.5">
                Tick the departments that belong to this brand. Their employees are in {linking.brand.name} from the quarter
                below; unticking one leaves it with no brand.
              </p>
            </div>
            <input
              className="input w-full"
              placeholder="Filter departments…"
              value={linking.filter}
              onChange={(e) => setLinking({ ...linking, filter: e.target.value })}
            />
            <div className="overflow-auto border border-slate-200 rounded-md divide-y divide-slate-100 min-h-[120px]">
              {departments
                .filter((d) => !linking.filter || d.name.toLowerCase().includes(linking.filter.toLowerCase()) || d.code.toLowerCase().includes(linking.filter.toLowerCase()))
                .map((d) => {
                  const ticked = linking.ids.has(d.id);
                  const elsewhere = d.brandId && d.brandId !== linking.brand.id ? brandName.get(d.brandId) : null;
                  return (
                    <label key={d.id} className="flex items-center gap-2.5 px-3 py-2 text-sm hover:bg-slate-50 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={ticked}
                        onChange={() => {
                          const ids = new Set(linking.ids);
                          if (ticked) ids.delete(d.id); else ids.add(d.id);
                          setLinking({ ...linking, ids });
                        }}
                      />
                      <span className="flex-1 min-w-0">
                        <span className="font-medium text-slate-800">{d.name}</span>
                        <span className="text-[11px] text-slate-400 ml-1.5">{d.employeeCount} employee{d.employeeCount === 1 ? '' : 's'}</span>
                      </span>
                      {elsewhere && (
                        <span className={`badge ${ticked ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>
                          {ticked ? `moves from ${elsewhere}` : `in ${elsewhere}`}
                        </span>
                      )}
                      {!d.brandId && !ticked && <span className="badge bg-amber-50 text-amber-600">no brand</span>}
                    </label>
                  );
                })}
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="label">Effective from</label>
                <select className="input" value={linking.quarter} onChange={(e) => setLinking({ ...linking, quarter: e.target.value })}>
                  {quarterOptions.map((o) => <option key={o} value={o}>{quarterLabel(o)}{o === quarter ? ' (this quarter)' : ''}</option>)}
                </select>
              </div>
              <p className="text-[11px] text-slate-400 flex-1 min-w-[200px]">
                A department&apos;s first brand also covers the quarters before it. A move to another brand starts in this
                quarter; earlier quarters keep the old brand.
              </p>
            </div>
            {linking.error && <div className="rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">{linking.error}</div>}
            <div className="flex gap-2 justify-end">
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => setLinking(null)}>Cancel</button>
              <button className="btn-primary" disabled={busy} onClick={saveLinking}>{busy ? 'Saving…' : `Save · ${linking.ids.size} department${linking.ids.size === 1 ? '' : 's'}`}</button>
            </div>
          </div>
        </div>
      )}

      {viewing && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setViewing(null)}>
          <div className="card w-full sm:max-w-2xl p-5 rounded-b-none sm:rounded-lg max-h-[85vh] flex flex-col" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">{viewing.name} - employees{quarter ? ` (${quarterLabel(quarter)})` : ''}</h3>
            <div className="mt-3 overflow-auto border border-slate-200 rounded-md">
              {viewEmployees === null ? (
                <div className="p-6 text-center text-sm text-slate-400">Loading…</div>
              ) : viewEmployees.length === 0 ? (
                <div className="p-6 text-center text-sm text-slate-400">No employees in this brand this quarter - link its departments first.</div>
              ) : (
                <table className="w-full">
                  <thead className="bg-slate-50"><tr><th className="table-th">ID</th><th className="table-th">Name</th><th className="table-th">Position</th><th className="table-th">Department</th></tr></thead>
                  <tbody>
                    {viewEmployees.map((e) => (
                      <tr key={e.employeeId} className="border-t border-slate-100">
                        <td className="table-td font-mono text-xs">{e.employeeId}</td>
                        <td className="table-td">{e.fullName}{!e.isActive && <span className="badge bg-slate-200 text-slate-500 ml-1">inactive</span>}</td>
                        <td className="table-td text-slate-500">{e.position ?? '—'}</td>
                        <td className="table-td text-slate-500">{e.department ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="flex justify-end mt-3"><button className="btn-secondary" onClick={() => setViewing(null)}>Close</button></div>
          </div>
        </div>
      )}
    </div>
  );
}
