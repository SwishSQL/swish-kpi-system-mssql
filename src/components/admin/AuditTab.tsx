'use client';

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/clientApi';
import { auditChanges } from '@/lib/auditView';

interface Facet { value: string; count: number }

/** Local calendar day -> the instant it starts or ends, so the filter matches what the table shows. */
function dayBound(day: string, end: boolean): string {
  const [y, m, d] = day.split('-').map(Number);
  return (end ? new Date(y, m - 1, d, 23, 59, 59, 999) : new Date(y, m - 1, d)).toISOString();
}

export default function AuditTab() {
  const [data, setData] = useState<any>(null);
  const [actions, setActions] = useState<Facet[]>([]);
  const [entityTypes, setEntityTypes] = useState<Facet[]>([]);
  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [actor, setActor] = useState('');
  const [entity, setEntity] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [msg, setMsg] = useState('');
  const [openRow, setOpenRow] = useState<string | null>(null);

  const filters = useMemo(() => {
    const p = new URLSearchParams();
    if (action) p.set('action', action);
    if (entityType) p.set('entityType', entityType);
    if (actor.trim()) p.set('actor', actor.trim());
    if (entity.trim()) p.set('entity', entity.trim());
    if (from) p.set('from', dayBound(from, false));
    if (to) p.set('to', dayBound(to, true));
    return p;
  }, [action, entityType, actor, entity, from, to]);

  // The filter lists come from the actions and entity types actually in the log.
  useEffect(() => {
    api('/api/audit-logs?facets=1&page=1')
      .then((r) => { setActions(r.actions ?? []); setEntityTypes(r.entityTypes ?? []); })
      .catch((e) => setMsg(e.message));
  }, []);

  const load = useCallback(() => {
    const params = new URLSearchParams(filters);
    params.set('page', String(page));
    setMsg('');
    api(`/api/audit-logs?${params}`).then(setData).catch((e) => setMsg(e.message));
  }, [filters, page]);

  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);

  const set = (fn: (v: string) => void) => (e: { target: { value: string } }) => { fn(e.target.value); setPage(1); };
  const anyFilter = filters.toString() !== '';
  const csvParams = new URLSearchParams(filters);
  csvParams.set('format', 'csv');
  const overLimit = data && data.totalCount > (data.exportLimit ?? Infinity);

  return (
    <div className="space-y-3">
      {msg && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{msg}</div>}
      <div className="card p-3 space-y-2">
        <div className="flex flex-wrap items-end gap-2">
          <label className="text-[11px] text-slate-500">
            <span className="block mb-0.5">Action</span>
            <select className="input" value={action} onChange={set(setAction)}>
              <option value="">All actions</option>
              {actions.map((a) => <option key={a.value} value={a.value}>{a.value} ({a.count})</option>)}
            </select>
          </label>
          <label className="text-[11px] text-slate-500">
            <span className="block mb-0.5">Entity</span>
            <select className="input" value={entityType} onChange={set(setEntityType)}>
              <option value="">All entities</option>
              {entityTypes.map((e) => <option key={e.value} value={e.value}>{e.value} ({e.count})</option>)}
            </select>
          </label>
          <label className="text-[11px] text-slate-500">
            <span className="block mb-0.5">Actor</span>
            <input className="input w-48" placeholder="Name or email…" value={actor} onChange={set(setActor)} />
          </label>
          <label className="text-[11px] text-slate-500">
            <span className="block mb-0.5">Record</span>
            <input className="input w-40" placeholder="Record id…" value={entity} onChange={set(setEntity)} />
          </label>
          <label className="text-[11px] text-slate-500">
            <span className="block mb-0.5">From</span>
            <input className="input" type="date" value={from} max={to || undefined} onChange={set(setFrom)} />
          </label>
          <label className="text-[11px] text-slate-500">
            <span className="block mb-0.5">To</span>
            <input className="input" type="date" value={to} min={from || undefined} onChange={set(setTo)} />
          </label>
          {anyFilter && (
            <button
              className="btn-secondary btn-xs"
              onClick={() => { setAction(''); setEntityType(''); setActor(''); setEntity(''); setFrom(''); setTo(''); setPage(1); }}
            >
              Clear
            </button>
          )}
          <div className="flex-1" />
          <a
            className={`btn-secondary btn-xs ${!data || data.totalCount === 0 ? 'pointer-events-none opacity-50' : ''}`}
            href={`/api/audit-logs?${csvParams}`}
            title="Download the rows matching these filters"
          >
            ⬇ Export CSV
          </a>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
          {data && <span>{data.totalCount.toLocaleString()} matching entr{data.totalCount === 1 ? 'y' : 'ies'}</span>}
          {overLimit && <span className="text-amber-700">· the export holds the newest {data.exportLimit.toLocaleString()}; narrow the filters for the rest</span>}
          <div className="flex-1" />
          {data && (
            <div className="flex items-center gap-2">
              <button className="btn-secondary btn-xs" disabled={page <= 1} onClick={() => setPage(page - 1)}>←</button>
              Page {data.page} / {data.totalPages}
              <button className="btn-secondary btn-xs" disabled={page >= data.totalPages} onClick={() => setPage(page + 1)}>→</button>
            </div>
          )}
        </div>
      </div>

      <div className="card table-scroll">
        <table className="w-full min-w-[980px]">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Date / time</th>
              <th className="table-th">Actor</th>
              <th className="table-th">Action</th>
              <th className="table-th">Entity / record</th>
              <th className="table-th">Period</th>
              <th className="table-th">Reason</th>
              <th className="table-th">IP</th>
              <th className="table-th">Values</th>
            </tr>
          </thead>
          <tbody>
            {data?.logs.map((l: any) => {
              const hasValues = l.oldValues != null || l.newValues != null;
              return (
                <Fragment key={l.id}>
                  <tr className="border-t border-slate-100 align-top">
                    <td className="table-td text-xs whitespace-nowrap">{new Date(l.createdAt).toLocaleString()}</td>
                    <td className="table-td text-xs">
                      <div>{l.userName}</div>
                      {l.userEmail && <div className="text-[10.5px] text-slate-400">{l.userEmail}</div>}
                    </td>
                    <td className="table-td"><span className="badge bg-slate-100 text-slate-600 font-mono">{l.action}</span></td>
                    <td className="table-td text-xs">
                      <div>{l.entityType}</div>
                      {l.entityId && <div className="font-mono text-[10.5px] text-slate-400 break-all max-w-[220px]" title={l.entityId}>{l.entityId}</div>}
                    </td>
                    <td className="table-td text-xs whitespace-nowrap">{l.period ?? '—'}</td>
                    <td className="table-td text-xs max-w-[240px]"><span className="line-clamp-2" title={l.reason ?? ''}>{l.reason ?? '—'}</span></td>
                    <td className="table-td text-xs">{l.ipAddress ?? '—'}</td>
                    <td className="table-td">
                      {hasValues ? (
                        <button className="text-xs text-brand-600 hover:underline whitespace-nowrap" onClick={() => setOpenRow(openRow === l.id ? null : l.id)}>
                          {openRow === l.id ? 'hide' : 'previous → new'}
                        </button>
                      ) : <span className="text-xs text-slate-300">none recorded</span>}
                    </td>
                  </tr>
                  {openRow === l.id && (
                    <tr className="bg-slate-50">
                      <td colSpan={8} className="px-4 py-2">
                        <ValuesTable oldValues={l.oldValues} newValues={l.newValues} />
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {data && data.logs.length === 0 && (
              <tr><td colSpan={8} className="table-td text-sm text-slate-400">No audit entries match these filters.</td></tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** Previous and new values side by side, as recorded - nothing is inferred. */
function ValuesTable({ oldValues, newValues }: { oldValues: unknown; newValues: unknown }) {
  const rows = auditChanges(oldValues, newValues);
  const both = oldValues != null && newValues != null;
  return (
    <div className="max-h-64 overflow-auto">
      <table className="w-full text-[11px]">
        <thead>
          <tr className="text-left text-slate-500">
            <th className="pr-3 py-1 font-semibold">Field</th>
            <th className="pr-3 py-1 font-semibold">Previous</th>
            <th className="py-1 font-semibold">New</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className={`border-t border-slate-200 align-top ${r.changed ? 'bg-amber-50/60' : ''}`}>
              <td className="pr-3 py-1 font-mono text-slate-600 whitespace-nowrap">{r.field || '—'}</td>
              <td className="pr-3 py-1 text-slate-600 whitespace-pre-wrap break-all">{r.before ?? <span className="text-slate-300">{both ? '(not recorded)' : '—'}</span>}</td>
              <td className="py-1 text-slate-800 whitespace-pre-wrap break-all">{r.after ?? <span className="text-slate-300">{both ? '(not recorded)' : '—'}</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {both && <div className="mt-1 text-[10.5px] text-slate-400">Highlighted rows changed. Fields missing on one side were not recorded there.</div>}
    </div>
  );
}
