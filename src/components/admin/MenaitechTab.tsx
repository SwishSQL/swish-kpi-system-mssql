'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/clientApi';

/**
 * Menaitech Sync: status of every employee-month pushed (or due to be pushed)
 * to Menaitech, with pause/resume and manual re-sync. Only rendered for
 * MENAITECH_ADMIN_EMAILS; the API enforces the same rule on its own.
 */

const STATUS_STYLE: Record<string, string> = {
  SYNCED: 'bg-emerald-50 text-emerald-700',
  PARTIAL: 'bg-amber-50 text-amber-700',
  WAITING: 'bg-slate-100 text-slate-500',
  NOT_SYNCED: 'bg-sky-50 text-sky-700',
  CLEARED: 'bg-slate-100 text-slate-500',
  SKIPPED: 'bg-orange-50 text-orange-700',
  FAILED: 'bg-red-50 text-red-700',
};

const STATUS_LABEL: Record<string, string> = {
  SYNCED: 'Synced',
  PARTIAL: 'Partly approved',
  WAITING: 'Nothing approved yet',
  NOT_SYNCED: 'Not synced yet',
  CLEARED: 'Nothing to send',
  SKIPPED: 'Skipped',
  FAILED: 'Failed',
};

const STATUS_HELP: Record<string, string> = {
  SYNCED: 'Every KPI approved; plan, KPI rows and monthly score are in Menaitech.',
  PARTIAL: 'Approved KPIs are in Menaitech; the monthly plan/score waits for the rest.',
  WAITING: 'Nothing approved by Compliance yet, so nothing to send.',
  NOT_SYNCED: 'Has approved KPIs Menaitech has not received - run a sync.',
  CLEARED: 'No approved KPIs this month, so Menaitech holds nothing for it (anything sent earlier was removed).',
  SKIPPED: 'Not sent - see the reason (usually: employee code not in Menaitech).',
  FAILED: 'The push failed - see the reason, then Retry failed.',
};

export default function MenaitechTab() {
  const [data, setData] = useState<any>(null);
  const [month, setMonth] = useState('');
  const [filter, setFilter] = useState('');
  const [q, setQ] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    const params = month ? `?month=${month}` : '';
    api(`/api/integrations/menaitech/sync${params}`)
      .then((d) => {
        setData(d);
        if (!month && d.month) setMonth(d.month);
      })
      .catch((e) => setMsg({ ok: false, text: e.message }));
  }, [month]);

  useEffect(load, [load]);

  // Poll while a run is in progress.
  const running = data?.run && !data.run.finishedAt;
  useEffect(() => {
    if (!running) return;
    const t = setInterval(load, 2000);
    return () => clearInterval(t);
  }, [running, load]);

  async function act(body: object, okText: string) {
    setBusy(true);
    setMsg(null);
    try {
      await api('/api/integrations/menaitech/sync', { body });
      setMsg({ ok: true, text: okText });
      load();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  }

  const rows: any[] = useMemo(() => {
    const all: any[] = data?.rows ?? [];
    const needle = q.trim().toLowerCase();
    return all.filter(
      (r) =>
        (!filter || r.status === filter) &&
        (!needle || r.fullName.toLowerCase().includes(needle) || r.employeeId.toLowerCase().includes(needle))
    );
  }, [data, filter, q]);

  if (!data) {
    return msg ? <Banner msg={msg} /> : <div className="card p-10 text-center text-sm text-slate-400">Loading…</div>;
  }

  const t = data.target;
  const live = /^menaitech$/i.test(t.database);
  const failedCount = (data.counts.FAILED ?? 0) + (data.counts.SKIPPED ?? 0);

  return (
    <div className="space-y-3">
      {msg && <Banner msg={msg} />}

      {/* Connection & switch */}
      <div className="card p-4 flex flex-wrap items-center gap-x-8 gap-y-3">
        <div>
          <div className="text-xs text-slate-400">Automatic sync</div>
          <div className="font-semibold">
            {!data.enabled ? (
              <span className="text-slate-500">Off on the server (.env)</span>
            ) : data.paused ? (
              <span className="text-amber-600">Paused</span>
            ) : (
              <span className="text-emerald-600">On - pushes after each Compliance approval</span>
            )}
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-400">Menaitech database</div>
          <div className="font-semibold">
            {t.server} / {t.database}{' '}
            <span className={`badge ${live ? 'bg-red-50 text-red-700' : 'bg-slate-100 text-slate-600'}`}>
              {live ? 'LIVE' : 'TEST'}
            </span>
          </div>
        </div>
        <div>
          <div className="text-xs text-slate-400">SQL login · company</div>
          <div className="font-semibold">
            {t.user} · {t.company}
          </div>
        </div>
        <div className="flex-1" />
        {data.enabled &&
          (data.paused ? (
            <button className="btn-primary" disabled={busy} onClick={() => act({ action: 'resume' }, 'Automatic sync resumed.')}>
              Resume automatic sync
            </button>
          ) : (
            <button
              className="btn-secondary"
              disabled={busy}
              onClick={() =>
                confirm('Pause automatic pushes to Menaitech? Approvals made while paused are picked up by the nightly run or a manual sync after you resume.') &&
                act({ action: 'pause' }, 'Automatic sync paused.')
              }
            >
              Pause automatic sync
            </button>
          ))}
      </div>

      {data.enabled && <PositionsCard last={data.positions} onDone={load} />}

      {/* Run progress */}
      {data.run && (
        <div className="card p-3 text-sm flex items-center gap-3">
          <span className="font-medium">{data.run.label}</span>
          <span className="text-slate-500">
            {data.run.done} / {data.run.total}
          </span>
          <div className="flex-1 h-2 bg-slate-100 rounded">
            <div
              className="h-2 bg-brand-600 rounded"
              style={{ width: `${data.run.total ? (100 * data.run.done) / data.run.total : 100}%` }}
            />
          </div>
          <span className="text-xs text-slate-400">
            {data.run.finishedAt ? `finished ${new Date(data.run.finishedAt).toLocaleTimeString()}` : 'running…'}
          </span>
        </div>
      )}

      {/* Month, filters, actions */}
      <div className="flex flex-wrap items-center gap-2">
        <select className="input" value={month} onChange={(e) => setMonth(e.target.value)}>
          {data.months.map((m: string) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <select className="input" value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">All statuses</option>
          {Object.keys(STATUS_LABEL).map((s) => (
            <option key={s} value={s}>
              {STATUS_LABEL[s]} ({data.counts[s] ?? 0})
            </option>
          ))}
        </select>
        <input className="input w-56" placeholder="Search name / employee ID…" value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="flex-1" />
        <button
          className="btn-secondary"
          disabled={busy || running || !data.enabled}
          title="Compare every month with Menaitech and re-sync only the employee-months that differ (the nightly run does this too)."
          onClick={() => act({ action: 'repair' }, 'Checking every month against Menaitech…')}
        >
          Check all months
        </button>
        <button
          className="btn-secondary"
          disabled={busy || running || !data.enabled || failedCount === 0}
          onClick={() => act({ action: 'retry_failed', month }, `Retrying ${failedCount} failed/skipped for ${month}…`)}
        >
          Retry failed ({failedCount})
        </button>
        <button
          className="btn-primary"
          disabled={busy || running || !data.enabled || !month}
          onClick={() =>
            confirm(`Sync every employee for ${month} to ${t.database}? Already-synced employees are refreshed, nothing is duplicated.`) &&
            act({ action: 'sync', month }, `Syncing ${month}…`)
          }
        >
          Sync {month}
        </button>
      </div>

      {/* Summary chips */}
      <div className="flex flex-wrap gap-2 text-xs">
        {Object.entries(data.counts as Record<string, number>).map(([s, n]) => (
          <button
            key={s}
            title={STATUS_HELP[s]}
            onClick={() => setFilter(filter === s ? '' : s)}
            className={`badge ${STATUS_STYLE[s] ?? 'bg-slate-100'} ${filter === s ? 'ring-2 ring-brand-500' : ''}`}
          >
            {STATUS_LABEL[s] ?? s}: {n}
          </button>
        ))}
      </div>

      <div className="card table-scroll">
        <table className="w-full min-w-[900px]">
          <thead className="bg-slate-50">
            <tr>
              <th className="table-th">Employee</th>
              <th className="table-th">Department</th>
              <th className="table-th">KPIs approved</th>
              <th className="table-th">Status</th>
              <th className="table-th">Score sent</th>
              <th className="table-th">Last sync</th>
              <th className="table-th">Details</th>
              <th className="table-th"></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.employeeProfileId} className="border-t border-slate-100">
                <td className="table-td">
                  <div className="font-medium">{r.fullName}</div>
                  <div className="text-xs text-slate-400">{r.employeeId}</div>
                </td>
                <td className="table-td text-xs">{r.department}</td>
                <td className="table-td text-xs">
                  {r.kpisApproved} / {r.kpisTotal}
                </td>
                <td className="table-td">
                  <span title={STATUS_HELP[r.status]} className={`badge ${STATUS_STYLE[r.status] ?? 'bg-slate-100'}`}>
                    {STATUS_LABEL[r.status] ?? r.status}
                  </span>
                </td>
                <td className="table-td text-xs">{r.finalScore != null ? `${r.finalScore.toFixed(2)}%` : '—'}</td>
                <td className="table-td text-xs whitespace-nowrap">
                  {r.syncedAt ? new Date(r.syncedAt).toLocaleString() : '—'}
                  {r.attempts > 1 && <span className="text-slate-400"> · {r.attempts}×</span>}
                </td>
                <td className="table-td text-xs text-slate-500 max-w-xs">{r.detail}</td>
                <td className="table-td">
                  <button
                    className="btn-secondary btn-xs"
                    disabled={busy || running || !data.enabled}
                    onClick={() => act({ action: 'sync', month, employeeIds: [r.employeeId] }, `Syncing ${r.fullName} for ${month}…`)}
                  >
                    Sync
                  </button>
                </td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="table-td text-center text-slate-400 py-8">
                  Nothing for this month.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/**
 * Positions pulled FROM Menaitech: daily at 03:00 and on demand. Menaitech
 * wins - any position edited in the KPI app is overwritten.
 */
function PositionsCard({ last, onDone }: { last: any; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [shown, setShown] = useState<any>(null);

  async function run(dryRun: boolean) {
    if (!dryRun && !confirm("Overwrite every employee's position in the KPI app with the position in Menaitech?")) return;
    setBusy(true);
    setMsg(null);
    try {
      const { result } = await api('/api/integrations/menaitech/sync', { body: { action: 'sync_positions', dryRun } });
      setShown(result);
      setMsg({
        ok: true,
        text: dryRun
          ? `Preview: ${result.changed} position(s) would change. Nothing was written.`
          : `${result.changed} position(s) updated from Menaitech, ${result.unchanged} already right.`,
      });
      if (!dryRun) onDone();
    } catch (e: any) {
      setMsg({ ok: false, text: e.message });
    } finally {
      setBusy(false);
    }
  }

  const r = shown ?? last;
  return (
    <div className="card p-4 space-y-2">
      <div className="flex flex-wrap items-center gap-x-8 gap-y-2">
        <div>
          <div className="text-xs text-slate-400">Positions from Menaitech</div>
          <div className="font-semibold">Overwritten daily at 03:00 - Menaitech wins</div>
        </div>
        <div>
          <div className="text-xs text-slate-400">Last run</div>
          <div className="font-semibold">
            {last ? (
              <>
                {new Date(last.at).toLocaleString()} · {last.changed} changed · {last.unchanged} unchanged
              </>
            ) : (
              <span className="text-slate-500">Never</span>
            )}
          </div>
        </div>
        <div className="flex-1" />
        <button className="btn-secondary" disabled={busy} onClick={() => run(true)}>
          Preview
        </button>
        <button className="btn-primary" disabled={busy} onClick={() => run(false)}>
          {busy ? 'Working…' : 'Sync positions now'}
        </button>
      </div>
      {msg && <Banner msg={msg} />}
      {r && (r.notInMenaitech?.length > 0 || r.noPositionInMenaitech?.length > 0) && (
        <div className="text-xs text-slate-500">
          {r.notInMenaitech.length > 0 && <>Not in Menaitech (left as is): {r.notInMenaitech.join(', ')}. </>}
          {r.noPositionInMenaitech.length > 0 && <>No position in Menaitech (left as is): {r.noPositionInMenaitech.join(', ')}.</>}
        </div>
      )}
      {r?.changes?.length > 0 && (
        <details className="text-sm">
          <summary className="cursor-pointer text-slate-600">
            {r.dryRun ? 'Would change' : 'Changed'} ({r.changes.length}
            {!shown && last?.changed > r.changes.length ? ` of ${last.changed}` : ''})
          </summary>
          <div className="max-h-72 overflow-auto mt-2">
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-slate-400">
                  <th className="py-1 pr-3">Employee</th>
                  <th className="py-1 pr-3">Was</th>
                  <th className="py-1">Menaitech</th>
                </tr>
              </thead>
              <tbody>
                {r.changes.map((c: any) => (
                  <tr key={c.employeeId} className="border-t border-slate-100">
                    <td className="py-1 pr-3 whitespace-nowrap">
                      {c.employeeId} · {c.fullName}
                    </td>
                    <td className="py-1 pr-3 text-slate-500">{c.from || '—'}</td>
                    <td className="py-1">{c.to}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

function Banner({ msg }: { msg: { ok: boolean; text: string } }) {
  return (
    <div
      className={`text-sm px-3 py-2 rounded-md border ${
        msg.ok ? 'bg-emerald-50 border-emerald-200 text-emerald-700' : 'bg-red-50 border-red-200 text-red-700'
      }`}
    >
      {msg.text}
    </div>
  );
}
