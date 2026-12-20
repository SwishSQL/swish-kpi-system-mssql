/**
 * Read-only helpers for showing and exporting existing Audit Log rows. Pure:
 * they only reshape what logAudit() already stored (see src/lib/audit.ts) and
 * never add to it.
 */

/** Keys that writers use for a reason or justification. */
const REASON_KEYS = ['reason', 'rejectionReason', 'adjustmentReason', 'justification', 'businessJustification', 'note'];
/** Keys that writers use for the period a change applies to. */
const PERIOD_KEYS = ['month', 'submissionMonth', 'effectiveMonth', 'period', 'effectiveQuarter', 'quarter', 'months', 'year'];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The recorded reason, if the new (or else the previous) values carry one. */
export function auditReason(oldValues: unknown, newValues: unknown): string | null {
  for (const src of [newValues, oldValues]) {
    if (!isObj(src)) continue;
    for (const k of REASON_KEYS) {
      const v = src[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
    }
  }
  return null;
}

/** The period the entry refers to (month, quarter, year), if recorded. */
export function auditPeriod(oldValues: unknown, newValues: unknown): string | null {
  for (const src of [newValues, oldValues]) {
    if (!isObj(src)) continue;
    for (const k of PERIOD_KEYS) {
      const v = src[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
      if (Array.isArray(v)) {
        const items = v.filter((x): x is string | number => typeof x === 'string' || typeof x === 'number').map(String);
        if (items.length) return items.length > 6 ? `${items.slice(0, 6).join(', ')} … (+${items.length - 6})` : items.join(', ');
      }
    }
  }
  return null;
}

export interface AuditChange {
  field: string;
  before: string | null;
  after: string | null;
  changed: boolean;
}

const show = (v: unknown): string | null => (v === undefined ? null : typeof v === 'string' ? v : JSON.stringify(v));

/**
 * Field-by-field previous and new values. Objects are compared key by key; a
 * value that is not an object is shown as one row.
 */
export function auditChanges(oldValues: unknown, newValues: unknown): AuditChange[] {
  if (oldValues == null && newValues == null) return [];
  if ((oldValues == null || isObj(oldValues)) && (newValues == null || isObj(newValues))) {
    const o = (oldValues ?? {}) as Record<string, unknown>;
    const n = (newValues ?? {}) as Record<string, unknown>;
    const keys = [...new Set([...Object.keys(o), ...Object.keys(n)])];
    return keys.map((field) => {
      const before = field in o ? show(o[field]) : null;
      const after = field in n ? show(n[field]) : null;
      return { field, before, after, changed: oldValues != null && newValues != null && before !== after };
    });
  }
  const before = show(oldValues ?? undefined);
  const after = show(newValues ?? undefined);
  return [{ field: '', before, after, changed: before !== after }];
}

/** A CSV cell that Excel will not run as a formula. */
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export interface AuditExportRow {
  createdAt: Date | string;
  actorName: string;
  actorEmail: string | null;
  action: string;
  entityType: string;
  entityId: string | null;
  oldValues: unknown;
  newValues: unknown;
  ipAddress: string | null;
}

export const AUDIT_CSV_HEADERS = [
  'Date/time (UTC)', 'Actor', 'Actor email', 'Action', 'Entity', 'Record', 'Period', 'Reason', 'Previous values', 'New values', 'IP address',
];

export function auditCsv(rows: AuditExportRow[]): string {
  const lines = [AUDIT_CSV_HEADERS.map(csvCell).join(',')];
  for (const r of rows) {
    lines.push([
      new Date(r.createdAt).toISOString().replace('T', ' ').slice(0, 19),
      r.actorName,
      r.actorEmail ?? '',
      r.action,
      r.entityType,
      r.entityId ?? '',
      auditPeriod(r.oldValues, r.newValues) ?? '',
      auditReason(r.oldValues, r.newValues) ?? '',
      r.oldValues == null ? '' : r.oldValues,
      r.newValues == null ? '' : r.newValues,
      r.ipAddress ?? '',
    ].map(csvCell).join(','));
  }
  return '\uFEFF' + lines.join('\r\n');
}

/**
 * A date filter bound: an ISO instant (the screen sends local-day bounds) or a
 * plain YYYY-MM-DD (start of that UTC day; with `endOfDay`, its last moment).
 */
export function parseDateBound(v: string | null, endOfDay = false): Date | null | 'invalid' {
  if (!v) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = new Date(`${v}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
    return isNaN(d.getTime()) ? 'invalid' : d;
  }
  const d = new Date(v);
  return isNaN(d.getTime()) ? 'invalid' : d;
}
