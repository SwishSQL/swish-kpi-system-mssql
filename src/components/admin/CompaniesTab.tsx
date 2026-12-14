'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/clientApi';
import { useApp } from '@/components/AppContext';
import { quarterLabel } from '@/lib/companies';

const TYPE_LABEL: Record<string, string> = { PARENT: 'Parent / Group', SUBSIDIARY: 'Subsidiary' };

export default function CompaniesTab() {
  const { can } = useApp();
  const [rows, setRows] = useState<any[]>([]);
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

  const load = useCallback(() => {
    api('/api/companies')
      .then((r) => { setRows(r.companies); setQuarter(r.quarter); setNotAssigned(r.notAssigned); })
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
      setOk(`✔ ${form.name} added.`);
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

  const manage = can('companies.manage');

  return (
    <div className="space-y-3">
      {msg && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{msg}</div>}
      {ok && <div className="text-sm px-3 py-2 rounded-md border bg-emerald-50 border-emerald-200 text-emerald-700">{ok}</div>}

      {notAssigned > 0 && rows.length > 0 && (
        <div className="text-[13px] px-3 py-2 rounded-md border bg-amber-50 border-amber-200 text-amber-800">
          <b>{notAssigned}</b> active employee{notAssigned === 1 ? '' : 's'} ha{notAssigned === 1 ? 's' : 've'} no company yet
          ({quarter ? quarterLabel(quarter) : ''}). They are flagged <b>Company Not Assigned</b> on the Users page and are
          never placed in a company automatically.
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input className="input flex-1 min-w-[170px] sm:flex-none sm:w-56" placeholder="Search name or code…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input !text-[13px]" value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
          <option value="">Any type</option>
          <option value="PARENT">Parent / Group</option>
          <option value="SUBSIDIARY">Subsidiary</option>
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
              <option value="SUBSIDIARY">Subsidiary</option>
              <option value="PARENT">Parent / Group</option>
            </select>
          </div>
          <div>
            <label className="label">Parent company</label>
            <select className="input w-full" disabled={form.companyType === 'PARENT'} value={form.parentCompanyId} onChange={(e) => setForm({ ...form, parentCompanyId: e.target.value })}>
              <option value="">—</option>
              {parents.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </div>
          <button className="btn-primary w-full sm:w-auto">+ Add Company</button>
        </form>
      )}

      <div className="card table-scroll">
        <table className="w-full min-w-[760px]">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Code</th>
              <th className="table-th">Name</th>
              <th className="table-th">Type</th>
              <th className="table-th">Parent</th>
              <th className="table-th">Employees</th>
              <th className="table-th">Status</th>
              <th className="table-th">Actions</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((c) => (
              <tr key={c.id} className="border-t border-slate-100">
                <td className="table-td font-mono text-xs">{c.code}</td>
                <td className="table-td font-medium">{c.name}</td>
                <td className="table-td">{TYPE_LABEL[c.companyType] ?? c.companyType}</td>
                <td className="table-td text-slate-500">{c.parentCompanyName ?? '—'}</td>
                <td className="table-td">{c.employeeCount}</td>
                <td className="table-td">
                  <span className={`badge ${c.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500'}`}>{c.isActive ? 'Active' : 'Inactive'}</span>
                </td>
                <td className="table-td whitespace-nowrap">
                  <button className="btn-secondary btn-xs mr-1" onClick={() => openEmployees(c)}>Employees</button>
                  {manage && (
                    <>
                      <button className="btn-secondary btn-xs mr-1" onClick={() => { setEditError(''); setEdit({ ...c, parentCompanyId: c.parentCompanyId ?? '' }); }}>Edit</button>
                      <button className={`btn-xs ${c.isActive ? 'btn-danger' : 'btn-primary'}`} onClick={() => patch(c.id, { isActive: !c.isActive })}>
                        {c.isActive ? 'Deactivate' : 'Activate'}
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {shown.length === 0 && (
              <tr><td colSpan={7} className="table-td text-center text-slate-400 py-8">
                {rows.length === 0 ? 'No companies yet. Add the group and its subsidiaries above.' : 'No company matches these filters.'}
              </td></tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[11.5px] text-slate-400">
        Companies are never deleted - deactivating one stops new assignments to it and keeps every employee link and
        record already made. Financial results and performance percentages arrive with the Financial Submissions module.
      </p>

      {edit && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && setEdit(null)}>
          <form onSubmit={saveEdit} onClick={(e) => e.stopPropagation()} className="card w-full sm:max-w-md p-5 space-y-3 rounded-b-none sm:rounded-lg">
            <h3 className="font-bold text-slate-800">Edit {edit.code}</h3>
            <div><label className="label">Name *</label><input className="input w-full" required value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></div>
            <div>
              <label className="label">Type</label>
              <select className="input w-full" value={edit.companyType} onChange={(e) => setEdit({ ...edit, companyType: e.target.value })}>
                <option value="SUBSIDIARY">Subsidiary</option>
                <option value="PARENT">Parent / Group</option>
              </select>
            </div>
            <div>
              <label className="label">Parent company</label>
              <select className="input w-full" disabled={edit.companyType === 'PARENT'} value={edit.parentCompanyId} onChange={(e) => setEdit({ ...edit, parentCompanyId: e.target.value })}>
                <option value="">—</option>
                {parents.filter((p) => p.id !== edit.id).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm text-slate-700">
              <input type="checkbox" checked={edit.isActive} onChange={(e) => setEdit({ ...edit, isActive: e.target.checked })} /> Active
            </label>
            <p className="text-[11.5px] text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
              The code cannot change once created. {edit.employeeCount} employee{edit.employeeCount === 1 ? '' : 's'} are linked now.
            </p>
            {editError && <div className="rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">{editError}</div>}
            <div className="flex gap-2 justify-end pt-1">
              <button type="button" className="btn-secondary" disabled={busy} onClick={() => setEdit(null)}>Cancel</button>
              <button className="btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save Changes'}</button>
            </div>
          </form>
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
                <div className="p-6 text-center text-sm text-slate-400">No employees are linked to this company in this quarter.</div>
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
