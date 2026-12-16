'use client';

import { useRef, useState } from 'react';
import { api } from '@/lib/clientApi';
import { useApp } from '@/components/AppContext';

const KINDS = [
  { kind: 'department_brand', title: 'Department brand update', perm: 'companies.manage', help: 'Department, Brand Code, Effective Quarter (empty = this quarter; NONE removes the brand). Every employee follows their department. A change adds a history row.' },
  { kind: 'kpi_pillars', title: 'KPI Strategic Pillar update', perm: 'kpi_library.manage', help: 'KPI Code, Strategic Pillar. Classifies existing KPIs by code; nothing is created or renamed.' },
] as const;

/** Update-only sheets for the brand and pillar fields: preview first, then apply. */
export default function BulkUpdates() {
  const { can } = useApp();
  const ref = useRef<HTMLInputElement>(null);
  const [kind, setKind] = useState<string>('');
  const [file, setFile] = useState<File | null>(null);
  const [res, setRes] = useState<any>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = KINDS.filter((k) => can(k.perm));
  if (!shown.length) return null;

  async function run(f: File, k: string, dryRun: boolean) {
    setBusy(true); setErr('');
    try {
      const form = new FormData();
      form.append('file', f); form.append('kind', k); form.append('dryRun', String(dryRun));
      setRes(await api('/api/imports/bulk-update', { form }));
    } catch (e: any) { setRes(null); setErr(e.message); } finally { setBusy(false); }
  }

  const would = res ? (res.kind === 'kpi_pillars' ? res.wouldChange?.length ?? 0 : res.wouldChange) : 0;
  const problems: string[] = res
    ? res.kind === 'kpi_pillars'
      ? [...(res.unknownCodes ?? []).map((c: string) => `Unknown KPI code ${c}`), ...(res.invalidPillar ?? []).map((x: any) => `${x.kpiCode}: "${x.value}" is not a pillar`), ...(res.conflicting ?? []).map((c: string) => `${c} listed with two pillars`)]
      : (res.errors ?? []).map((e: any) => `Row ${e.row}: ${e.error}`)
    : [];

  return (
    <div className="card p-4 space-y-3">
      <h3 className="text-sm font-bold text-slate-700">Bulk updates · brand and strategic pillar</h3>
      <input ref={ref} type="file" accept=".csv,.xlsx,.xls" className="hidden"
        onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f && kind) { setFile(f); run(f, kind, true); } }} />
      <div className="grid gap-3 sm:grid-cols-2">
        {shown.map((k) => (
          <div key={k.kind} className="border border-slate-200 rounded-lg p-3">
            <div className="font-medium text-sm">{k.title}</div>
            <p className="text-xs text-slate-500 mb-2">{k.help}</p>
            <div className="flex gap-2">
              {/* The brand sheet comes filled with every department and its brand now. */}
              <a className="btn-secondary btn-xs" href={`/api/imports/template?type=${k.kind}${k.kind === 'department_brand' ? '&withData=1' : ''}`}>↓ Template</a>
              <button className="btn-primary btn-xs" onClick={() => { setKind(k.kind); setRes(null); setErr(''); setTimeout(() => ref.current?.click(), 0); }}>⬆ Upload &amp; preview</button>
            </div>
          </div>
        ))}
      </div>
      {err && <div className="text-sm text-red-600">{err}</div>}
      {res && (
        <div className="border border-slate-200 rounded-lg p-3 text-sm space-y-2">
          <div>{res.dryRun ? 'Preview - nothing is saved yet.' : 'Done.'} <b>{res.dryRun ? would : res.applied}</b> {res.dryRun ? 'would change' : 'changed'}, <b>{res.unchanged?.length ?? res.unchanged ?? 0}</b> already as in the file, <b>{problems.length}</b> problem(s).</div>
          {problems.length > 0 && <ul className="text-xs text-red-600 max-h-32 overflow-y-auto">{problems.slice(0, 50).map((p, i) => <li key={i}>{p}</li>)}</ul>}
          {res.dryRun && would > 0 && file && (
            <button className="btn-primary" disabled={busy} onClick={() => run(file, res.kind, false)}>Apply {would} change(s)</button>
          )}
        </div>
      )}
    </div>
  );
}
