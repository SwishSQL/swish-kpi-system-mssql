// The shared look of every email the KPI system sends, adapted from SWiSH PMO.
// Email clients (Outlook above all) ignore most CSS, so the layout is nested
// tables with inline styles and bgcolor attributes, at most 600px wide. No
// images, no scripts, no web fonts: what renders in Outlook renders everywhere.

export const INK = '#14181d';
export const MUTED = '#5b6573';
export const LINE = '#e3e7ec';
export const BRAND = '#0e495a';
export const FONT = "font-family:'Segoe UI',Arial,Helvetica,sans-serif";

export const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

/** A body row with a small heading. */
export function section(title: string, body: string): string {
  return `<tr><td style="padding:22px 32px 0 32px">
<p style="margin:0 0 10px 0;${FONT};font-size:14px;font-weight:700;color:${INK}">${esc(title)}</p>
${body}
</td></tr>`;
}

/** A body row of text (already escaped HTML). */
export function paragraph(html: string): string {
  return `<tr><td style="padding:18px 32px 0 32px;${FONT};font-size:14px;line-height:22px;color:${INK}">${html}</td></tr>`;
}

/** Number tiles, two per row. */
export function tiles(items: { label: string; value: string; color: string }[]): string {
  const cell = (t: { label: string; value: string; color: string }) =>
    `<td width="50%" valign="top" style="padding:5px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:10px;border-collapse:separate"><tr><td style="padding:12px 14px">
<p style="margin:0;${FONT};font-size:22px;font-weight:700;color:${t.color}">${esc(t.value)}</p>
<p style="margin:2px 0 0 0;${FONT};font-size:12px;color:${MUTED}">${esc(t.label)}</p></td></tr></table></td>`;
  const rows: string[] = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(`<tr>${cell(items[i])}${items[i + 1] ? cell(items[i + 1]) : '<td width="50%"></td>'}</tr>`);
  }
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join('')}</table>`;
}

/** Detail cards, two per row: the value in bold with its label underneath. */
export function detailCards(items: { label: string; value: string; color?: string }[]): string {
  const cell = (t: { label: string; value: string; color?: string }, side: 'left' | 'right') =>
    `<td width="50%" valign="top" style="padding:0 ${side === 'left' ? '6px' : '0'} 8px ${side === 'left' ? '0' : '6px'}"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid ${LINE};border-radius:10px;border-collapse:separate"><tr><td style="padding:11px 14px">
<p style="margin:0;${FONT};font-size:14px;line-height:20px;font-weight:700;color:${t.color ?? INK};word-break:break-word">${esc(t.value)}</p>
<p style="margin:2px 0 0 0;${FONT};font-size:12px;color:${MUTED}">${esc(t.label)}</p></td></tr></table></td>`;
  const rows: string[] = [];
  for (let i = 0; i < items.length; i += 2) {
    rows.push(`<tr>${cell(items[i], 'left')}${items[i + 1] ? cell(items[i + 1], 'right') : '<td width="50%"></td>'}</tr>`);
  }
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join('')}</table>`;
}

/**
 * A plain table with a header row. Cells are escaped here; a line break in a
 * cell stays one. `widths` (e.g. "18%") fixes the columns when given.
 */
export function table(head: string[], body: string[][], widths?: string[]): string {
  const w = (i: number) => (widths?.[i] ? ` width="${widths[i]}"` : '');
  const th = head
    .map((h, i) => `<td${w(i)} style="padding:8px 10px;border-bottom:1px solid ${LINE};${FONT};font-size:12px;font-weight:700;color:${MUTED}">${esc(h)}</td>`)
    .join('');
  const tr = body
    .map(
      (r) =>
        `<tr>${r
          .map(
            (c, i) =>
              `<td${w(i)} valign="top" style="padding:${widths ? '11px' : '8px'} 10px;border-bottom:1px solid ${LINE};${FONT};font-size:13px;line-height:19px;color:${INK};word-break:break-word">${esc(c).replace(/\r?\n/g, '<br>')}</td>`
          )
          .join('')}</tr>`
    )
    .join('');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>${th}</tr>${tr}</table>`;
}

export interface Shell {
  subject: string;
  title: string;
  subtitle?: string;
  preheader?: string;
  rows: string[];
  button?: { label: string; url: string };
  footer: string;
}

export function emailShell(s: Shell): string {
  const button = s.button?.url
    ? `<tr><td align="center" style="padding:24px 32px 4px 32px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td align="center" style="background:${BRAND};border-radius:8px" bgcolor="${BRAND}"><a href="${esc(s.button.url)}" style="display:block;padding:13px 26px;${FONT};font-size:14px;font-weight:700;color:#ffffff;text-decoration:none">${esc(s.button.label)}</a></td></tr></table></td></tr>`
    : '';
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>${esc(s.subject)}</title></head>
<body style="margin:0;padding:0;background:#eaf0f2" bgcolor="#eaf0f2">
${s.preheader ? `<div style="display:none;max-height:0;overflow:hidden">${esc(s.preheader.slice(0, 140))}</div>` : ''}
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#eaf0f2" bgcolor="#eaf0f2"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-radius:14px;overflow:hidden" bgcolor="#ffffff">
<tr><td style="background:${BRAND};padding:24px 32px" bgcolor="${BRAND}">
<p style="margin:0;${FONT};font-size:20px;font-weight:700;color:#ffffff">SWiSH</p>
<p style="margin:2px 0 0 0;${FONT};font-size:11px;letter-spacing:1.5px;color:#a7c4cc">KPI MANAGEMENT SYSTEM</p>
<p style="margin:16px 0 0 0;${FONT};font-size:20px;line-height:26px;font-weight:700;color:#ffffff">${esc(s.title)}</p>
${s.subtitle ? `<p style="margin:4px 0 0 0;${FONT};font-size:13px;color:#cfe0e4">${esc(s.subtitle)}</p>` : ''}
</td></tr>
${s.rows.join('\n')}
${button}
<tr><td style="padding:22px 32px 26px 32px;${FONT};font-size:11px;line-height:17px;color:${MUTED}">${esc(s.footer)}</td></tr>
</table>
</td></tr></table>
</body></html>`;
}
