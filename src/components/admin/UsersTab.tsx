'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '@/lib/clientApi';
import { useApp } from '@/components/AppContext';
import BulkUpload from '@/components/admin/BulkUpload';
import { quarterKey, quarterLabel, isQuarterKey } from '@/lib/companies';

const ROLES = ['SUPER_ADMIN', 'ADMIN', 'COMPLIANCE_SPECIALIST', 'HR_ADMIN', 'EMPLOYEE'];

export default function UsersTab() {
  const { can, departments, setAdminTab } = useApp();
  const [allUsers, setAllUsers] = useState<any[]>([]);
  const [noAccount, setNoAccount] = useState<any[]>([]);
  const [q, setQ] = useState('');
  const [deptFilter, setDeptFilter] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  // '' = all, 'none' = Company Not Assigned, otherwise a company id.
  const [companyFilter, setCompanyFilter] = useState('');
  const [companies, setCompanies] = useState<any[]>([]);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<{ companyId: string; quarter: string; busy: boolean; error: string } | null>(null);
  const [history, setHistory] = useState<{ user: any; rows: any[] | null } | null>(null);
  const [msg, setMsg] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [showNoAccount, setShowNoAccount] = useState(false);
  // Set when the form was opened from the "no account" list, so we can scroll
  // to it and say whose account is being created.
  const [prefilledFor, setPrefilledFor] = useState<string | null>(null);
  const [editing, setEditing] = useState<any>(null);
  const createFormRef = useRef<HTMLFormElement>(null);

  // The page scrolls inside <main>, not the window, so scrolling the window
  // left the form open above the fold and the click looked like it did nothing.
  useEffect(() => {
    if (!showCreate || !prefilledFor) return;
    const id = setTimeout(() => {
      createFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      createFormRef.current?.querySelector<HTMLInputElement>('input[type=email]')?.focus();
    }, 60);
    return () => clearTimeout(id);
  }, [showCreate, prefilledFor]);
  const [form, setForm] = useState({
    employeeId: '', fullName: '', email: '', systemRole: 'EMPLOYEE',
    departmentId: '', position: '', directManagerEmployeeId: '', temporaryPassword: '',
    companyId: '', companyEffectiveQuarter: quarterKey(new Date()),
  });

  const load = useCallback(() => {
    api(`/api/users?q=${encodeURIComponent(q)}`)
      .then((r) => {
        setAllUsers(r.users);
        setNoAccount(r.employeesWithoutAccount ?? []);
      })
      .catch((e) => setMsg(e.message));
  }, [q]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  useEffect(() => {
    api('/api/companies').then((r) => setCompanies(r.companies)).catch(() => {});
  }, []);
  const activeCompanies = useMemo(() => companies.filter((c) => c.isActive), [companies]);

  // Filtering client-side keeps every control instant on a list this size,
  // and the search term is the only part the server needs to see.
  const users = useMemo(
    () =>
      allUsers.filter((u) => {
        if (deptFilter && (u.departmentId ?? '') !== deptFilter) return false;
        if (roleFilter && u.systemRole !== roleFilter) return false;
        if (companyFilter === 'none' ? !!u.companyId : companyFilter && u.companyId !== companyFilter) return false;
        if (statusFilter === 'active' && !u.isActive) return false;
        if (statusFilter === 'inactive' && u.isActive) return false;
        if (statusFilter === 'temp_password' && !u.mustChangePassword) return false;
        if (statusFilter === 'never_logged_in' && u.lastLoginAt) return false;
        return true;
      }),
    [allUsers, deptFilter, roleFilter, statusFilter, companyFilter]
  );
  const activeFilters = [deptFilter, roleFilter, statusFilter, companyFilter].filter(Boolean).length;

  const toggleSel = (id: string) =>
    setSelected((p) => {
      const n = new Set(p);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function openHistory(u: any) {
    setHistory({ user: u, rows: null });
    try {
      const r = await api(`/api/companies/history?employeeId=${encodeURIComponent(u.employeeId)}`);
      setHistory({ user: u, rows: r.history });
    } catch (err: any) {
      setHistory(null);
      setMsg(err.message);
    }
  }

  async function runBulk() {
    if (!bulk) return;
    if (!bulk.companyId) { setBulk({ ...bulk, error: 'Pick a company.' }); return; }
    if (!isQuarterKey(bulk.quarter)) { setBulk({ ...bulk, error: 'Quarter must look like 2027-Q1.' }); return; }
    setBulk({ ...bulk, busy: true, error: '' });
    try {
      const ids = users.filter((u) => selected.has(u.id)).map((u) => u.employeeId);
      const r = await api('/api/companies/assign', { body: { employeeIds: ids, companyId: bulk.companyId, effectiveQuarter: bulk.quarter } });
      setMsg(`✔ ${r.changed} employee${r.changed === 1 ? '' : 's'} assigned from ${quarterLabel(bulk.quarter)}${r.unchanged ? `, ${r.unchanged} already there` : ''}${r.unknown?.length ? `, ${r.unknown.length} not found` : ''}.`);
      setBulk(null);
      setSelected(new Set());
      load();
    } catch (err: any) {
      setBulk({ ...bulk, busy: false, error: err.message });
    }
  }

  async function createUser(e: React.FormEvent) {
    e.preventDefault();
    setMsg('');
    try {
      const res = await api('/api/users', {
        body: {
          ...form,
          departmentId: form.departmentId || null,
          position: form.position || null,
          directManagerEmployeeId: form.directManagerEmployeeId || null,
          temporaryPassword: form.temporaryPassword || null,
          companyId: form.companyId || null,
          companyEffectiveQuarter: form.companyId ? form.companyEffectiveQuarter : null,
        },
      });
      setMsg(`✔ User created. ${res.note}`);
      setShowCreate(false);
      setPrefilledFor(null);
      setForm({ employeeId: '', fullName: '', email: '', systemRole: 'EMPLOYEE', departmentId: '', position: '', directManagerEmployeeId: '', temporaryPassword: '', companyId: '', companyEffectiveQuarter: quarterKey(new Date()) });
      load();
    } catch (err: any) {
      setMsg(err.message);
    }
  }

  async function patch(id: string, body: any) {
    setMsg('');
    try {
      await api(`/api/users/${id}`, { method: 'PATCH', body });
      load();
    } catch (err: any) {
      setMsg(err.message);
    }
  }

  async function resetPassword(u: any) {
    if (!confirm(`Reset password for ${u.fullName}? The temporary password will be their Employee ID (${u.employeeId}).`)) return;
    try {
      const res = await api(`/api/users/${u.id}/reset-password`, { body: {} });
      setMsg(`✔ ${u.fullName}: ${res.note}`);
    } catch (err: any) {
      setMsg(err.message);
    }
  }

  const statusBadges = (u: any) => (
    <>
      <span className={`badge ${u.isActive ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-200 text-slate-500'}`}>
        {u.isActive ? 'Active' : 'Inactive'}
      </span>
      {u.mustChangePassword && <span className="badge bg-amber-100 text-amber-700 ml-1" title="Must change password">temp pw</span>}
    </>
  );

  async function saveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editing) return;
    setMsg('');

    // Only send what actually changed. Always including the role would trip the
    // server's "cannot assign a role at or above your own" rule when an admin
    // edits a peer's name, which reads as a permissions error out of nowhere.
    const before = editing.original;
    const body: Record<string, unknown> = {};
    if (editing.fullName.trim() !== before.fullName) body.fullName = editing.fullName.trim();
    if (editing.email.trim() !== before.email) body.email = editing.email.trim();
    if (editing.systemRole !== before.systemRole) body.systemRole = editing.systemRole;
    if ((editing.departmentId || '') !== (before.departmentId || '')) body.departmentId = editing.departmentId || null;
    if ((editing.position || '').trim() !== (before.position || '')) body.position = editing.position?.trim() || null;
    if (editing.companyId && (editing.companyId !== before.companyId || editing.companyEffectiveQuarter !== before.companyEffectiveQuarter)) {
      body.companyId = editing.companyId;
      body.companyEffectiveQuarter = editing.companyEffectiveQuarter;
    }

    if (Object.keys(body).length === 0) {
      setEditing(null);
      return;
    }
    try {
      await api(`/api/users/${editing.id}`, { method: 'PATCH', body });
      setMsg(`✔ ${editing.fullName} updated.`);
      setEditing(null);
      load();
    } catch (err: any) {
      setMsg(err.message);
    }
  }

  const actions = (u: any) => (
    <>
      {can('users.update') && (
        <button
          className="btn-secondary btn-xs"
          onClick={() =>
            setEditing({
              id: u.id,
              employeeId: u.employeeId,
              fullName: u.fullName,
              email: u.email,
              systemRole: u.systemRole,
              departmentId: u.departmentId ?? '',
              position: u.position ?? '',
              companyId: u.companyId ?? '',
              companyEffectiveQuarter: u.companyEffectiveQuarter ?? quarterKey(new Date()),
              original: {
                companyId: u.companyId ?? '',
                companyEffectiveQuarter: u.companyEffectiveQuarter ?? quarterKey(new Date()),
                fullName: u.fullName,
                email: u.email,
                systemRole: u.systemRole,
                departmentId: u.departmentId ?? '',
                position: u.position ?? '',
              },
            })
          }
        >
          Edit
        </button>
      )}
      {can('users.reset_password') && (
        <button className="btn-secondary btn-xs" onClick={() => resetPassword(u)}>Reset PW</button>
      )}
      {can('users.deactivate') && (
        <button className={`btn-xs ${u.isActive ? 'btn-danger' : 'btn-primary'}`} onClick={() => patch(u.id, { isActive: !u.isActive })}>
          {u.isActive ? 'Deactivate' : 'Activate'}
        </button>
      )}
    </>
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input className="input flex-1 min-w-[180px] sm:flex-none sm:w-56" placeholder="Search name, email or ID…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select className="input !text-[13px]" value={deptFilter} onChange={(e) => setDeptFilter(e.target.value)}>
          <option value="">All departments</option>
          {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <select className="input !text-[13px]" value={companyFilter} onChange={(e) => setCompanyFilter(e.target.value)}>
          <option value="">All companies</option>
          <option value="none">Company Not Assigned</option>
          {companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <select className="input !text-[13px]" value={roleFilter} onChange={(e) => setRoleFilter(e.target.value)}>
          <option value="">All roles</option>
          {ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
        </select>
        <select className="input !text-[13px]" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="">Any status</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
          <option value="temp_password">Still on temporary password</option>
          <option value="never_logged_in">Never logged in</option>
        </select>
        {activeFilters > 0 && (
          <button className="text-[12px] text-brand-600 hover:underline" onClick={() => { setDeptFilter(''); setRoleFilter(''); setStatusFilter(''); setCompanyFilter(''); }}>
            Clear
          </button>
        )}
        <span className="text-[12px] text-slate-400">{users.length} of {allUsers.length}</span>
        <div className="hidden sm:block flex-1" />
        {can('users.create') && can('imports.run') && (
          <BulkUpload type="employees" label="Employees" onDone={load} />
        )}
        {can('users.create') && (
          <button className="btn-primary" onClick={() => { setShowCreate((v) => !v); setPrefilledFor(null); }}>
            {showCreate ? 'Cancel' : '+ New User'}
          </button>
        )}
      </div>
      {msg && <div className={`text-sm px-3 py-2 rounded-md border ${msg.startsWith('✔') ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-700'}`}>{msg}</div>}

      {noAccount.length > 0 && (
        <div className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2.5">
          <button
            className="flex items-center gap-2 text-left w-full"
            onClick={() => setShowNoAccount((v) => !v)}
          >
            <span className="text-amber-600">⚠</span>
            <span className="text-[13px] font-semibold text-amber-800">
              {noAccount.length} employees have no login account
            </span>
            <span className="text-[12px] text-amber-700">
              — {noAccount.filter((e) => e.kpiCount > 0).length} of them hold KPIs and cannot submit
            </span>
            <span className="ml-auto text-amber-600 text-xs">{showNoAccount ? '▾' : '▸'}</span>
          </button>

          {showNoAccount && (
            <div className="mt-2 space-y-1">
              <p className="text-[11.5px] text-amber-700 mb-1.5">
                Their profile was imported without a work email, so no account could be created.
                Add the email to give them access.
              </p>
              {noAccount.map((e) => (
                <div key={e.employeeProfileId} className="flex flex-wrap items-center gap-2 text-[12.5px] bg-white rounded px-2 py-1.5 border border-amber-100">
                  <span className="font-medium text-slate-700">{e.fullName}</span>
                  <span className="font-mono text-[11px] text-slate-400">{e.employeeId}</span>
                  <span className="text-slate-400">{e.department ?? 'No dept'}</span>
                  {e.kpiCount > 0 && (
                    <span className="badge bg-red-100 text-red-700">{e.kpiCount} KPIs, cannot submit</span>
                  )}
                  {can('users.create') && (
                    <button
                      className="btn-primary btn-xs ml-auto"
                      onClick={() => {
                        setForm({
                          employeeId: e.employeeId, fullName: e.fullName, email: '',
                          systemRole: 'EMPLOYEE', departmentId: e.departmentId ?? '',
                          position: e.position ?? '', directManagerEmployeeId: e.directManagerEmployeeId ?? '',
                          temporaryPassword: '',
                          companyId: e.companyId ?? '', companyEffectiveQuarter: quarterKey(new Date()),
                        });
                        setShowCreate(true);
                        setPrefilledFor(e.fullName);
                      }}
                    >
                      Create account
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {showCreate && (
        <form
          ref={createFormRef}
          onSubmit={createUser}
          className={`card p-4 grid sm:grid-cols-2 lg:grid-cols-4 gap-3 scroll-mt-4 ${
            prefilledFor ? 'ring-2 ring-brand-500' : ''
          }`}
        >
          {prefilledFor && (
            <div className="sm:col-span-2 lg:col-span-4 -mb-1 text-[13px] text-brand-700 bg-brand-50 border border-brand-100 rounded-md px-3 py-2">
              Creating an account for <b>{prefilledFor}</b> — enter their work email to finish.
            </div>
          )}
          <div><label className="label">Employee ID *</label><input className="input w-full" required value={form.employeeId} onChange={(e) => setForm({ ...form, employeeId: e.target.value })} /></div>
          <div><label className="label">Full Name *</label><input className="input w-full" required value={form.fullName} onChange={(e) => setForm({ ...form, fullName: e.target.value })} /></div>
          <div><label className="label">Work Email *</label><input className="input w-full" type="email" required value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
          <div>
            <label className="label">System Role</label>
            <select className="input w-full" value={form.systemRole} onChange={(e) => setForm({ ...form, systemRole: e.target.value })}>
              {ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Department</label>
            <select className="input w-full" value={form.departmentId} onChange={(e) => setForm({ ...form, departmentId: e.target.value })}>
              <option value="">—</option>
              {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Company {activeCompanies.length > 0 ? '*' : ''}</label>
            <select className="input w-full" required={activeCompanies.length > 0} value={form.companyId} onChange={(e) => setForm({ ...form, companyId: e.target.value })}>
              <option value="">{activeCompanies.length ? 'Select a company' : 'No companies registered yet'}</option>
              {activeCompanies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label">Company effective quarter {form.companyId ? '*' : ''}</label>
            <input className="input w-full" placeholder="2027-Q1" required={!!form.companyId} value={form.companyEffectiveQuarter} onChange={(e) => setForm({ ...form, companyEffectiveQuarter: e.target.value.toUpperCase() })} />
          </div>
          <div><label className="label">Position</label><input className="input w-full" value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })} /></div>
          <div><label className="label">Direct Manager (Employee ID)</label><input className="input w-full" value={form.directManagerEmployeeId} onChange={(e) => setForm({ ...form, directManagerEmployeeId: e.target.value })} /></div>
          <div><label className="label">Temporary password (blank = Employee ID)</label><input className="input w-full" value={form.temporaryPassword} onChange={(e) => setForm({ ...form, temporaryPassword: e.target.value })} /></div>
          <div className="sm:col-span-2 lg:col-span-4 text-xs text-slate-500">
            The user signs in with their work email. The temporary password defaults to the Employee ID and must be changed on first login.
          </div>
          <div className="sm:col-span-2 lg:col-span-4"><button className="btn-primary w-full sm:w-auto">Create User</button></div>
        </form>
      )}

      {/* Mobile cards */}
      <div className="md:hidden space-y-2">
        {users.map((u) => (
          <div key={u.id} className="card p-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-semibold text-sm text-slate-800 truncate">{u.fullName}</div>
                <div className="text-[11px] text-slate-400 font-mono">{u.employeeId}</div>
              </div>
              <div className="shrink-0">{statusBadges(u)}</div>
            </div>
            <div className="mt-2">
              <div className="field"><span className="field-label">Email</span><span className="field-value truncate">{u.email}</span></div>
              <div className="field"><span className="field-label">Department</span><span className="field-value">{u.department ?? '—'}</span></div>
              <div className="field"><span className="field-label">Company</span><span className="field-value">{u.companyName ?? <span className="text-amber-600">Company Not Assigned</span>}</span></div>
              <div className="field">
                <span className="field-label">Role</span>
                <span className="field-value">
                  {can('users.update') ? (
                    <select className="input !py-0.5 !text-xs" value={u.systemRole} onChange={(e) => patch(u.id, { systemRole: e.target.value })}>
                      {ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
                    </select>
                  ) : u.systemRole.replace(/_/g, ' ')}
                </span>
              </div>
              <div className="field"><span className="field-label">Last login</span><span className="field-value">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString() : 'Never'}</span></div>
            </div>
            <div className="flex gap-1.5 mt-2.5">{actions(u)}</div>
          </div>
        ))}
        {users.length === 0 && <div className="card p-8 text-center text-sm text-slate-400">No users found.</div>}
      </div>

      {/* With no company registered every employee is "Company Not Assigned" on
          the Scorecard, and there is nothing to pick here - say where to start. */}
      {companies.length === 0 && (can('companies.manage') || can('companies.view')) && (
        <div className="flex flex-wrap items-center gap-2 text-[13px] bg-amber-50 border border-amber-200 text-amber-800 rounded-md px-3 py-2">
          <div className="flex-1 min-w-[240px]">
            <b>No companies are set up yet</b>, so everyone shows as <b>Company Not Assigned</b> on the Scorecard.
            Add the group&apos;s companies under Companies first; then give people their company here - tick them and
            use <b>Assign to company…</b>, or pick it in <b>Edit</b>.
          </div>
          <button type="button" className="btn-primary btn-xs" onClick={() => setAdminTab('companies')}>Go to Companies →</button>
        </div>
      )}

      {selected.size > 0 && can('companies.manage') && (
        <div className="flex flex-wrap items-center gap-2 text-[13px] bg-brand-50 border border-brand-100 rounded-md px-3 py-2">
          <b>{selected.size}</b> selected
          <button className="btn-primary btn-xs" onClick={() => setBulk({ companyId: '', quarter: quarterKey(new Date()), busy: false, error: '' })}>Assign to company…</button>
          <button className="text-[12px] text-brand-600 hover:underline" onClick={() => setSelected(new Set())}>Clear selection</button>
        </div>
      )}

      {/* Desktop table */}
      <div className="hidden md:block card table-scroll">
        <table className="w-full min-w-[900px]">
          <thead className="bg-slate-50">
            <tr>
              {can('companies.manage') && companies.length > 0 && (
                <th className="table-th w-8">
                  <input
                    type="checkbox"
                    aria-label="Select all shown"
                    checked={users.length > 0 && users.every((u) => selected.has(u.id))}
                    onChange={(e) => setSelected(e.target.checked ? new Set(users.map((u) => u.id)) : new Set())}
                  />
                </th>
              )}
              <th className="table-th">Employee ID</th>
              <th className="table-th">Name</th>
              <th className="table-th">Email</th>
              <th className="table-th">Role</th>
              <th className="table-th">Department</th>
              <th className="table-th">Company</th>
              <th className="table-th">Status</th>
              <th className="table-th">Last Login</th>
              <th className="table-th">Actions</th>
            </tr>
          </thead>
          <tbody>
            {users.map((u) => (
              <tr key={u.id} className="border-t border-slate-100">
                {can('companies.manage') && companies.length > 0 && (
                  <td className="table-td w-8"><input type="checkbox" aria-label={`Select ${u.fullName}`} checked={selected.has(u.id)} onChange={() => toggleSel(u.id)} /></td>
                )}
                <td className="table-td font-mono text-xs">{u.employeeId}</td>
                <td className="table-td font-medium">{u.fullName}</td>
                <td className="table-td text-xs">{u.email}</td>
                <td className="table-td">
                  {can('users.update') ? (
                    <select className="input !py-0.5 !text-xs" value={u.systemRole} onChange={(e) => patch(u.id, { systemRole: e.target.value })}>
                      {ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
                    </select>
                  ) : u.systemRole.replace(/_/g, ' ')}
                </td>
                <td className="table-td text-xs">{u.department ?? '—'}</td>
                <td className="table-td text-xs">
                  {u.companyName ? (
                    <span title={u.companyEffectiveQuarter ? `From ${quarterLabel(u.companyEffectiveQuarter)}` : ''}>{u.companyName}</span>
                  ) : (
                    <span className="badge bg-amber-100 text-amber-700">Company Not Assigned</span>
                  )}
                </td>
                <td className="table-td">{statusBadges(u)}</td>
                <td className="table-td text-xs">{u.lastLoginAt ? new Date(u.lastLoginAt).toLocaleDateString() : 'Never'}</td>
                <td className="table-td whitespace-nowrap space-x-1">{actions(u)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {bulk && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !bulk.busy && setBulk(null)}>
          <div className="card w-full sm:max-w-md p-5 space-y-3 rounded-b-none sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">Assign {selected.size} employee{selected.size === 1 ? '' : 's'} to a company</h3>
            <div>
              <label className="label">Company *</label>
              <select className="input w-full" value={bulk.companyId} onChange={(e) => setBulk({ ...bulk, companyId: e.target.value })}>
                <option value="">Select a company</option>
                {activeCompanies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label className="label">Effective quarter *</label>
              <input className="input w-full" placeholder="2027-Q1" value={bulk.quarter} onChange={(e) => setBulk({ ...bulk, quarter: e.target.value.toUpperCase() })} />
            </div>
            <p className="text-[11.5px] text-slate-500 bg-slate-50 border border-slate-200 rounded-md px-3 py-2">
              Applies from that quarter on. Anyone already in another company is transferred; earlier quarters keep their
              old company. Every change is recorded in the Audit Log.
            </p>
            {bulk.error && <div className="rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">{bulk.error}</div>}
            <div className="flex gap-2 justify-end">
              <button className="btn-secondary" disabled={bulk.busy} onClick={() => setBulk(null)}>Cancel</button>
              <button className="btn-primary" disabled={bulk.busy} onClick={runBulk}>{bulk.busy ? 'Working…' : 'Assign'}</button>
            </div>
          </div>
        </div>
      )}

      {history && (
        <div className="fixed inset-0 bg-black/40 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => setHistory(null)}>
          <div className="card w-full sm:max-w-lg p-5 rounded-b-none sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
            <h3 className="font-bold text-slate-800">Company history - {history.user.fullName}</h3>
            <div className="mt-3 border border-slate-200 rounded-md overflow-auto max-h-[50vh]">
              {history.rows === null ? (
                <div className="p-6 text-center text-sm text-slate-400">Loading…</div>
              ) : history.rows.length === 0 ? (
                <div className="p-6 text-center text-sm text-slate-400">No company has been assigned yet.</div>
              ) : (
                <table className="w-full">
                  <thead className="bg-slate-50"><tr><th className="table-th">From</th><th className="table-th">Company</th><th className="table-th">Changed by</th><th className="table-th">On</th></tr></thead>
                  <tbody>
                    {history.rows.map((r: any, i: number) => (
                      <tr key={i} className="border-t border-slate-100">
                        <td className="table-td text-xs">{quarterLabel(r.effectiveQuarter)}</td>
                        <td className="table-td text-xs">{r.companyName}</td>
                        <td className="table-td text-xs text-slate-500">{r.changedBy ?? '—'}</td>
                        <td className="table-td text-xs text-slate-500">{new Date(r.changedAt).toLocaleDateString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="flex justify-end mt-3"><button className="btn-secondary" onClick={() => setHistory(null)}>Close</button></div>
          </div>
        </div>
      )}

      {editing && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => setEditing(null)}
        >
          <form
            onSubmit={saveEdit}
            className="card w-full sm:max-w-lg p-5 rounded-b-none sm:rounded-lg max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2 mb-4">
              <div>
                <h3 className="font-bold text-slate-800">Edit user</h3>
                <p className="text-[11px] text-slate-400 mt-0.5 font-mono">{editing.employeeId}</p>
              </div>
              <button type="button" className="text-slate-400 hover:text-slate-600 p-1" onClick={() => setEditing(null)}>✕</button>
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <div className="sm:col-span-2">
                <label className="label">Full Name *</label>
                <input className="input w-full" required value={editing.fullName} onChange={(e) => setEditing({ ...editing, fullName: e.target.value })} />
              </div>
              <div className="sm:col-span-2">
                <label className="label">Work Email *</label>
                <input className="input w-full" type="email" required value={editing.email} onChange={(e) => setEditing({ ...editing, email: e.target.value })} />
                <p className="text-[11px] text-slate-400 mt-1">This is the username they sign in with.</p>
              </div>
              <div>
                <label className="label">System Role</label>
                <select className="input w-full" value={editing.systemRole} onChange={(e) => setEditing({ ...editing, systemRole: e.target.value })}>
                  {ROLES.map((r) => <option key={r} value={r}>{r.replace(/_/g, ' ')}</option>)}
                </select>
              </div>
              <div>
                <label className="label">Department</label>
                <select className="input w-full" value={editing.departmentId} onChange={(e) => setEditing({ ...editing, departmentId: e.target.value })}>
                  <option value="">—</option>
                  {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className="label">Position</label>
                <input className="input w-full" value={editing.position} onChange={(e) => setEditing({ ...editing, position: e.target.value })} />
              </div>
              {can('companies.manage') && activeCompanies.length === 0 && (
                <div className="sm:col-span-2">
                  <label className="label">Company</label>
                  <select className="input w-full" disabled value="">
                    <option value="">No companies registered yet</option>
                  </select>
                  <p className="text-[11px] text-slate-400 mt-1">
                    Companies are added under Companies; once one exists you can pick it here.
                    <button type="button" className="text-brand-600 hover:underline ml-1" onClick={() => { setEditing(null); setAdminTab('companies'); }}>Add companies first →</button>
                  </p>
                </div>
              )}
              {can('companies.manage') && activeCompanies.length > 0 && (
                <>
                  <div>
                    <label className="label">Company</label>
                    <select className="input w-full" value={editing.companyId} onChange={(e) => setEditing({ ...editing, companyId: e.target.value })}>
                      <option value="">{editing.original.companyId ? '—' : 'Company Not Assigned'}</option>
                      {activeCompanies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="label">Effective quarter</label>
                    <input className="input w-full" placeholder="2027-Q1" value={editing.companyEffectiveQuarter} onChange={(e) => setEditing({ ...editing, companyEffectiveQuarter: e.target.value.toUpperCase() })} />
                  </div>
                  <p className="sm:col-span-2 text-[11px] text-slate-400 -mt-1">
                    A change applies from that quarter on. Earlier quarters keep the company they had, so past scorecards do not move.
                    <button type="button" className="text-brand-600 hover:underline ml-1" onClick={() => openHistory({ employeeId: editing.employeeId, fullName: editing.fullName })}>View company history</button>
                  </p>
                </>
              )}
            </div>

            <p className="text-[11px] text-slate-400 mt-3">
              The Employee ID cannot be changed here — it is the key every KPI assignment and
              reporting line hangs off. Reporting lines are managed under Hierarchy.
            </p>

            <div className="flex gap-2 justify-end mt-4">
              <button type="button" className="btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn-primary">Save changes</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
