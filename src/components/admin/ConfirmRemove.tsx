'use client';

import { useState } from 'react';

/**
 * "Remove X?" with the consequences spelled out. onConfirm does the call and
 * resolves to the success message, or throws; the server's refusal (what to
 * move first) is shown in the dialog itself so it can be read before closing.
 */
export default function ConfirmRemove({
  title,
  children,
  confirmLabel = 'Remove',
  onConfirm,
  onClose,
}: {
  title: string;
  children: React.ReactNode;
  confirmLabel?: string;
  onConfirm: () => Promise<void>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <div className="fixed inset-0 bg-black/40 z-[60] flex items-end sm:items-center justify-center p-0 sm:p-4" onClick={() => !busy && onClose()}>
      <div className="card w-full sm:max-w-md p-5 space-y-3 rounded-b-none sm:rounded-lg" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-bold text-slate-800">{title}</h3>
        <div className="text-[13px] text-slate-600 space-y-2">{children}</div>
        {error && <div className="rounded-md bg-red-50 border border-red-200 text-red-700 text-[12.5px] px-3 py-2">{error}</div>}
        <div className="flex gap-2 justify-end pt-1">
          <button type="button" className="btn-secondary" disabled={busy} onClick={onClose}>{error ? 'Close' : 'Cancel'}</button>
          {!error && (
            <button
              type="button"
              className="btn-danger"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  await onConfirm();
                } catch (e: any) {
                  setError(e?.message || 'Could not remove it.');
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? 'Removing…' : confirmLabel}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
