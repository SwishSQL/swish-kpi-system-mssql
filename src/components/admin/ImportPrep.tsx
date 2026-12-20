'use client';

import { useRef, useState } from 'react';
import { api } from '@/lib/clientApi';
import {
  prepare,
  toCanonicalCsv,
  shortTemplateCsv,
  parseDelimited,
  SHORT_COLUMNS,
  type PrepType,
  type PrepResult,
} from '@/lib/importPrep';

const KINDS: { type: PrepType; title: string; columns: string; notes: string[]; upload: (year: number) => string }[] = [
  {
    type: 'employees',
    title: 'New employees',
    columns: '8 → 6 columns',
    notes: [
      'For NEW people only: a row whose Employee ID or email already exists is refused, because the importer would update that person instead.',
      'Department must be the exact name of an existing department.',
      'Direct Manager: an Employee ID, or a full name that matches exactly one active employee (it is written as their ID).',
      'Position is left blank: the nightly Menaitech position sync (03:00, or "Sync positions now") fills it for IDs Menaitech knows. Active is written as "Yes", so nobody is created inactive.',
    ],
    upload: () => 'Upload it in Step 1 below and choose "Insert new only (skip existing)". Rows without an email also need "Allow employee profiles without email" ticked.',
  },
  {
    type: 'kpi_library',
    title: 'New KPI definitions',
    columns: '13 → 12 columns',
    notes: [
      'The CSV importer cannot number a new KPI. Type a new, unused KPI Code - or create the KPI in the KPI Library screen, which numbers it automatically. Codes are never generated here.',
      'Only NEW codes are accepted: updating an existing KPI through the importer overwrites every blank column.',
      'Strategic Pillar is required: Grow Profitability, Operating System Maturity or Customer Experience.',
      'Weight is left out: the weight belongs to each assignment.',
    ],
    upload: () => 'Upload it in Step 1 below and choose "Insert new only (skip existing)".',
  },
  {
    type: 'assignments',
    title: 'KPI assignments',
    columns: '16 → 7 columns',
    notes: [
      'Emp. ID and KPI Code must match current records exactly (IDs are kept as text, leading zeros included).',
      'Employee name, department, position, hiring date and perspective, and the KPI name, direction, matrix and form of submission are filled in from the current records.',
      'Weight and Target are required. A blank Threshold is set to the target by the importer; a blank Frequency takes the KPI\'s own.',
      'Project Reference is only allowed on Operating System Maturity KPIs.',
    ],
    upload: (year) => `Upload it in Step 1 below with "Assignment year" set to ${year}. (Bulk upload on the Assignments screen always uses the current year.)`,
  },
];

const pad = (n: number) => String(n).padStart(2, '0');

function download(name: string, text: string) {
  const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  URL.revokeObjectURL(a.href);
}

/** CSV cell for the issues report: quoted, and never read by Excel as a formula. */
function reportCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** Reads the first sheet of an .xlsx as text, the way the cells look to the person. */
async function readXlsx(file: File): Promise<string[][]> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true, cellNF: true });
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws || !ws['!ref']) continue;
    const range = XLSX.utils.decode_range(ws['!ref']);
    const out: string[][] = [];
    for (let r = range.s.r; r <= range.e.r; r++) {
      const row: string[] = [];
      for (let c = range.s.c; c <= range.e.c; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })];
        if (!cell || cell.v === undefined || cell.v === null) row.push('');
        // SheetJS builds dates in local time, so local getters give the calendar day.
        else if (cell.v instanceof Date) row.push(`${cell.v.getFullYear()}-${pad(cell.v.getMonth() + 1)}-${pad(cell.v.getDate())}`);
        // A percentage-formatted number is taken as it is shown ("30%"), not as its fraction.
        else if (typeof cell.v === 'number' && typeof cell.z === 'string' && cell.z.includes('%') && cell.w) row.push(String(cell.w));
        else row.push(String(cell.v));
      }
      out.push(row);
    }
    while (out.length && out[0].every((c) => c.trim() === '')) out.shift();
    if (out.length > 1) return out;
  }
  return [];
}

/**
 * Import preparation: fill a SHORT sheet, check it against the current records
 * (read-only lookups), and download the CANONICAL CSV the existing importer
 * reads. Nothing is written or imported here - the file goes through the
 * normal Import Data steps below, which keep their own checks.
 */
export default function ImportPrep() {
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<PrepType>('employees');
  const [year, setYear] = useState(new Date().getFullYear());
  const [paste, setPaste] = useState('');
  const [fileName, setFileName] = useState('');
  const [table, setTable] = useState<string[][] | null>(null);
  const [result, setResult] = useState<PrepResult | null>(null);
  const [showNotes, setShowNotes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const kind = KINDS.find((k) => k.type === type)!;

  function reset(nextType?: PrepType) {
    if (nextType) setType(nextType);
    setResult(null);
    setTable(null);
    setFileName('');
    setPaste('');
    setErr('');
  }

  async function check(rows: string[][] | null) {
    setErr('');
    setResult(null);
    if (!rows || rows.length === 0) { setErr('Choose a file or paste rows (with the header row) first.'); return; }
    setBusy(true);
    try {
      const lookups = await api(`/api/imports/prep-lookups?type=${type}${type === 'assignments' ? `&year=${year}` : ''}`);
      setResult(prepare(type, rows, lookups));
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function onFile(f: File) {
    setErr('');
    setFileName(f.name);
    setPaste('');
    try {
      const rows = /\.(xlsx|xlsm|xls)$/i.test(f.name) ? await readXlsx(f) : parseDelimited(await f.text());
      setTable(rows);
      await check(rows);
    } catch {
      setErr('Could not read that file. Save it as .csv or .xlsx, or paste the rows instead.');
    }
  }

  const stamp = () => { const d = new Date(); return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`; };
  const errors = result?.issues.filter((i) => i.severity === 'error') ?? [];
  const warnings = result?.issues.filter((i) => i.severity === 'warning') ?? [];
  const notes = result?.issues.filter((i) => i.severity === 'info') ?? [];
  const shown = result?.issues.filter((i) => showNotes || i.severity !== 'info') ?? [];

  return (
    <div className="card p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-bold text-slate-700">Import preparation · short templates</h3>
          <p className="text-xs text-slate-500 max-w-3xl">
            Fill a shorter sheet, check it against the current records, and download the full (canonical) CSV the importer
            reads. Nothing is imported or saved here - you upload the prepared file through the normal steps below.
          </p>
        </div>
        <button className="btn-secondary btn-xs" onClick={() => setOpen(!open)}>{open ? 'Hide' : 'Open preparation'}</button>
      </div>

      {open && (
        <>
          <div className="flex flex-wrap gap-1">
            {KINDS.map((k) => (
              <button key={k.type} className={k.type === type ? 'btn-primary btn-xs' : 'btn-secondary btn-xs'} onClick={() => reset(k.type)}>
                {k.title} <span className="opacity-70">({k.columns})</span>
              </button>
            ))}
          </div>

          <div className="grid gap-3 md:grid-cols-[1fr_auto]">
            <ul className="text-xs text-slate-600 list-disc pl-4 space-y-0.5">
              {kind.notes.map((n) => <li key={n}>{n}</li>)}
              <li>Short sheet columns: {SHORT_COLUMNS[type].map((c) => c.header + (c.required ? ' *' : '')).join(', ')}.</li>
            </ul>
            <div className="flex flex-col gap-1.5 text-xs">
              <button className="btn-secondary btn-xs" onClick={() => download(`${type}-short-template.csv`, shortTemplateCsv(type))}>⬇ Short template</button>
              <a className="btn-secondary btn-xs" href={`/api/imports/template?type=${type}`}>⬇ Original full template</a>
            </div>
          </div>

          <div className="rounded-md border border-slate-200 p-3 space-y-2">
            <div className="flex flex-wrap items-center gap-3">
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.txt,.xlsx,.xlsm,.xls"
                className="hidden"
                onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) onFile(f); }}
              />
              <button className="btn-primary btn-xs" disabled={busy} onClick={() => fileRef.current?.click()}>⬆ Choose filled sheet</button>
              {fileName && <span className="text-xs text-slate-500">{fileName}</span>}
              {type === 'assignments' && (
                <label className="flex items-center gap-1 text-xs text-slate-600">
                  Assignment year
                  <input className="input w-20 !py-0.5" type="number" value={year} onChange={(e) => { setYear(Number(e.target.value)); setResult(null); }} />
                </label>
              )}
            </div>
            <textarea
              className="input w-full font-mono text-[11px] h-24"
              placeholder="…or paste the rows straight from Excel, header row included"
              value={paste}
              onChange={(e) => { setPaste(e.target.value); setFileName(''); setTable(null); setResult(null); }}
            />
            <div className="flex flex-wrap items-center gap-2">
              <button
                className="btn-primary btn-xs"
                disabled={busy || (!paste.trim() && !table)}
                onClick={() => { const rows = paste.trim() ? parseDelimited(paste) : table; if (paste.trim()) setTable(rows); check(rows); }}
              >
                {busy ? 'Checking…' : 'Check rows'}
              </button>
              <span className="text-[11px] text-slate-400">
                Tip: in Excel, format the ID columns as Text before typing IDs with leading zeros, or Excel drops the zeros.
              </span>
            </div>
            {err && <div className="text-sm px-3 py-2 rounded-md border bg-red-50 border-red-200 text-red-700">{err}</div>}
          </div>

          {result && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="badge bg-slate-100 text-slate-700">{result.read} row(s) read</span>
                <span className="badge bg-emerald-100 text-emerald-700">{result.ready} ready</span>
                <span className={`badge ${result.blocked ? 'bg-red-100 text-red-700' : 'bg-slate-100 text-slate-500'}`}>{result.blocked} blocked</span>
                <span className={`badge ${warnings.length ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>{warnings.length} warning(s)</span>
                <div className="flex-1" />
                <button
                  className="btn-primary btn-xs"
                  disabled={result.ready === 0}
                  onClick={() => download(`${type}-canonical-${stamp()}.csv`, toCanonicalCsv(result))}
                >
                  ⬇ Canonical CSV ({result.ready} row{result.ready === 1 ? '' : 's'})
                </button>
                {result.issues.length > 0 && (
                  <button
                    className="btn-secondary btn-xs"
                    onClick={() => download(`${type}-preparation-issues-${stamp()}.csv`, '\uFEFF' + [
                      'Row,Severity,Column,Issue',
                      ...result.issues.map((i) => [i.row || '', i.severity, i.column ?? '', i.message].map(reportCell).join(',')),
                    ].join('\r\n'))}
                  >
                    ⬇ Issues
                  </button>
                )}
              </div>

              {result.blocked > 0 && (
                <div className="text-xs bg-red-50 border border-red-200 text-red-700 rounded px-3 py-2">
                  Rows with errors are left out of the canonical file. Correct them in your sheet and check again.
                </div>
              )}
              {result.ready > 0 && (
                <div className="text-xs bg-slate-50 border border-slate-200 text-slate-600 rounded px-3 py-2 space-y-0.5">
                  <div><b>Next:</b> {kind.upload(year)}</div>
                  <div>Upload the file exactly as downloaded. Opening and re-saving it in Excel can strip leading zeros from IDs.</div>
                </div>
              )}

              {shown.length > 0 && (
                <div>
                  <div className="flex items-center gap-3 mb-1">
                    <div className="text-xs font-semibold text-slate-600">Issues by row (row numbers as in your sheet; the header is row 1)</div>
                    {notes.length > 0 && (
                      <label className="flex items-center gap-1 text-[11px] text-slate-500">
                        <input type="checkbox" checked={showNotes} onChange={(e) => setShowNotes(e.target.checked)} /> show {notes.length} note(s)
                      </label>
                    )}
                  </div>
                  <div className="table-scroll max-h-72 overflow-y-auto border border-slate-100 rounded">
                    <table className="w-full min-w-[600px]">
                      <thead className="bg-slate-50 sticky top-0">
                        <tr><th className="table-th">Row</th><th className="table-th">Column</th><th className="table-th">Severity</th><th className="table-th">Issue</th></tr>
                      </thead>
                      <tbody>
                        {shown.map((i, n) => (
                          <tr key={n} className="border-t border-slate-100">
                            <td className="table-td text-xs">{i.row || '—'}</td>
                            <td className="table-td text-xs whitespace-nowrap">{i.column ?? '—'}</td>
                            <td className="table-td text-xs">
                              <span className={`badge ${i.severity === 'error' ? 'bg-red-100 text-red-700' : i.severity === 'warning' ? 'bg-amber-100 text-amber-700' : 'bg-slate-100 text-slate-500'}`}>{i.severity}</span>
                            </td>
                            <td className="table-td text-xs">{i.message}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {errors.length === 0 && warnings.length === 0 && <div className="text-xs text-emerald-700">No problems found.</div>}

              {result.ready > 0 && (
                <div>
                  <div className="text-xs font-semibold text-slate-600 mb-1">
                    Canonical file preview{result.ready > 10 ? ` (first 10 of ${result.ready})` : ''}
                  </div>
                  <div className="table-scroll border border-slate-100 rounded">
                    <table className="text-[11px]">
                      <thead className="bg-slate-50">
                        <tr><th className="px-2 py-1 text-left font-semibold text-slate-500">Source row</th>{result.headers.map((h) => <th key={h} className="px-2 py-1 text-left font-semibold text-slate-500 whitespace-nowrap">{h}</th>)}</tr>
                      </thead>
                      <tbody>
                        {result.rows.slice(0, 10).map((r, i) => (
                          <tr key={i} className="border-t border-slate-50">
                            <td className="px-2 py-1 text-slate-400">{result.sourceRows[i]}</td>
                            {r.map((v, j) => <td key={j} className="px-2 py-1 whitespace-nowrap max-w-[220px] truncate" title={v}>{v}</td>)}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
