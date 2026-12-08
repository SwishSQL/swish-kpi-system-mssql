'use client';

import { useRef, useState } from 'react';
import { api } from '@/lib/clientApi';

type Outcome = {
  total: number;
  okCount: number;
  errors: { row: number; message: string }[];
  applied: boolean;
};

/**
 * Bulk KPIs / bulk assignments for managers. The file is checked first and
 * nothing is saved until every row passes and the person confirms; whatever is
 * saved follows the same approval path as adding the rows one at a time.
 */
export default function TeamBulkUpload({
  type,
  onDone,
}: {
  type: 'assignments' | 'kpis';
  onDone: () => void;
}) {
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<Outcome | null>(null);
  const [error, setError] = useState('');
  const noun = type === 'kpis' ? 'KPIs' : 'assignments';

  function reset() {
    setFile(null);
    setResult(null);
    setError('');
  }

  async function run(f: File, mode: 'validate' | 'apply') {
    setBusy(true);
    setError('');
    try {
      const form = new FormData();
      form.append('file', f);
      form.append('type', type);
      form.append('mode', mode);
      const res: Outcome = await api('/api/team-bulk', { form });
      setResult(res);
      if (res.applied) onDone();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function downloadErrors() {
    if (!result) return;
    const csv = ['Row,Problem', ...result.errors.map((e) => `${e.row},"${e.message.replace(/"/g, '""')}"`)].join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8' }));
    a.download = `${type}-upload-problems.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  const clean = !!result && !result.applied && result.errors.length === 0;

  return (
    <>
      <button className="btn-secondary" onClick={() => { reset(); setOpen(true); }}>
        ⬆ Bulk upload
      </button>
      {open && (
        <div
          className="fixed inset-0 bg-black/40 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4"
          onClick={() => !busy && setOpen(false)}
        >
          <div
            className="card w-full sm:max-w-xl p-5 rounded-b-none sm:rounded-lg max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2 mb-1">
              <h3 className="font-bold text-slate-800">Bulk upload — {noun}</h3>
              <button className="text-slate-400 hover:text-slate-600 p-1" onClick={() => setOpen(false)}>✕</button>
            </div>
            <p className="text-[12.5px] text-slate-500 mb-3">
              {type === 'assignments'
                ? 'Assign existing KPIs to the people who report to you. Each row is one person and one KPI. Start and end month are optional; leave Target, Threshold or Weight empty to use the KPI’s defaults.'
                : 'Create several KPIs at once. They are sent to Compliance for approval, like a KPI you add by hand. Leave Department empty only if you manage a single department.'}
            </p>
            <div className="mb-3">
              <a className="btn-secondary btn-xs" href={`/api/team-bulk/template?type=${type}`}>⬇ Empty template</a>
            </div>

            <input
              ref={fileRef}
              type="file"
              accept=".csv,.xlsx,.xls,.xlsm"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) {
                  setFile(f);
                  setResult(null);
                  run(f, 'validate');
                }
                e.target.value = '';
              }}
            />
            <button className="btn-primary w-full" disabled={busy} onClick={() => fileRef.current?.click()}>
              {busy ? 'Working…' : file ? `Check a different file (${file.name})` : 'Choose a file to check'}
            </button>

            {error && (
              <div className="mt-3 rounded-md bg-red-50 border border-red-200 text-red-700 text-[13px] px-3 py-2">{error}</div>
            )}

            {result && !result.applied && result.errors.length > 0 && (
              <div className="mt-3 rounded-md border border-red-200 bg-red-50 p-3 text-[13px]">
                <div className="font-semibold text-red-700">
                  Nothing was saved - {result.errors.length} of {result.total} rows have a problem.
                </div>
                <div className="text-[12px] text-red-700/80 mb-1">Fix them in the file and check it again.</div>
                {result.errors.slice(0, 12).map((e, i) => (
                  <div key={i} className="text-[12px] text-red-700 mt-0.5">Row {e.row}: {e.message}</div>
                ))}
                {result.errors.length > 12 && (
                  <div className="text-[12px] text-red-700/80 mt-1">… {result.errors.length - 12} more in the report</div>
                )}
                <button className="btn-secondary btn-xs mt-2" onClick={downloadErrors}>⬇ Problem report</button>
              </div>
            )}

            {clean && file && (
              <div className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-[13px]">
                <div className="font-semibold text-emerald-700">All {result!.total} rows are valid.</div>
                <div className="text-[12px] text-emerald-800/80 mb-2">
                  Nothing is saved yet. {type === 'kpis' ? 'The KPIs will wait for Compliance approval.' : 'The assignments will be flagged for Compliance review.'}
                </div>
                <button className="btn-primary" disabled={busy} onClick={() => run(file, 'apply')}>
                  {busy ? 'Saving…' : `Submit ${result!.total} ${noun}`}
                </button>
              </div>
            )}

            {result?.applied && (
              <div className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 p-3 text-[13px] text-emerald-700 font-semibold">
                Saved {result.okCount} {noun}. They are now with Compliance for review.
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
}
