import ExcelJS from 'exceljs';

/**
 * Small, styled register workbooks (performance and rewards exports), laid out
 * like the business's sample files: title, confidentiality line, scope line,
 * a note, a frozen header row, then department group headings with one row per
 * person. Percentages are numeric cells (value/100, "0.00%") at full stored
 * precision; unavailable values are blank; "N/A" is literal text. Every name,
 * ID and status is written as a plain string cell - never a formula.
 */

export interface ReportColumn {
  header: string;
  width: number;
  kind: 'text' | 'pct';
}

/** text: any string; pct: a percentage value like 105.71, null = blank, or the text 'N/A'. */
export type ReportCell = string | number | null;

export interface ReportGroup {
  heading: string;
  rows: ReportCell[][];
}

export interface ReportSheet {
  name: string;
  title: string;
  meta: string[];
  columns: ReportColumn[];
  groups: ReportGroup[];
}

const NAVY = 'FF0B2A3A';
const TEAL = 'FF0F766E';
const HEADER_FILL = 'FFE2E8F0';
const GROUP_FILL = 'FFF1F5F9';

/** Excel sheet names: no \ / ? * [ ] :, at most 31 chars, unique ignoring case. */
export function safeSheetNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const base = (raw.replace(/[\\/?*[\]:]/g, ' ').replace(/\s+/g, ' ').trim() || 'Sheet').replace(/^'+|'+$/g, '') || 'Sheet';
    let name = base.slice(0, 31);
    let n = 2;
    while (used.has(name.toLowerCase())) {
      const suffix = ` (${n++})`;
      name = base.slice(0, 31 - suffix.length) + suffix;
    }
    used.add(name.toLowerCase());
    return name;
  });
}

/** A string that must never be read as a formula, even if a user re-saves the file as CSV. */
function literal(v: string): string {
  return v;
}

export async function buildReportWorkbook(sheets: ReportSheet[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'SWiSH KPI';
  wb.created = new Date();
  const names = safeSheetNames(sheets.map((s) => s.name));

  sheets.forEach((sheet, si) => {
    const headerRow = 2 + sheet.meta.length;
    const ws = wb.addWorksheet(names[si], {
      views: [{ state: 'frozen', ySplit: headerRow, topLeftCell: `A${headerRow + 1}`, showGridLines: false }],
      pageSetup: { orientation: 'landscape', paperSize: 9, fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    });
    const ncol = sheet.columns.length;
    ws.columns = sheet.columns.map((c) => ({ width: c.width }));

    // Title + meta lines, each merged across the table.
    const title = ws.getRow(1);
    title.getCell(1).value = literal(`SWiSH | ${sheet.title}`);
    title.getCell(1).font = { bold: true, size: 14, color: { argb: 'FFFFFFFF' } };
    title.getCell(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: NAVY } };
    title.height = 24;
    ws.mergeCells(1, 1, 1, ncol);
    sheet.meta.forEach((line, i) => {
      const r = ws.getRow(2 + i);
      r.getCell(1).value = literal(line);
      r.getCell(1).font = i === 0 ? { bold: true, color: { argb: 'FFB91C1C' } } : { color: { argb: 'FF334155' } };
      r.getCell(1).alignment = { wrapText: true, vertical: 'top' };
      ws.mergeCells(2 + i, 1, 2 + i, ncol);
      if (line.length > 140) r.height = 30;
    });

    // Header row.
    const hr = ws.getRow(headerRow);
    sheet.columns.forEach((c, i) => {
      const cell = hr.getCell(i + 1);
      cell.value = literal(c.header);
      cell.font = { bold: true, color: { argb: NAVY } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: HEADER_FILL } };
      cell.alignment = { vertical: 'middle', horizontal: c.kind === 'pct' ? 'right' : 'left', wrapText: true };
      cell.border = { bottom: { style: 'thin', color: { argb: TEAL } } };
    });
    hr.height = 20;

    let r = headerRow + 1;
    for (const g of sheet.groups) {
      const gr = ws.getRow(r++);
      gr.getCell(1).value = literal(g.heading);
      gr.getCell(2).value = literal(`${g.rows.length} employee${g.rows.length === 1 ? '' : 's'}`);
      for (let i = 1; i <= ncol; i++) {
        const cell = gr.getCell(i);
        cell.font = { bold: true, color: { argb: NAVY } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: GROUP_FILL } };
      }
      for (const row of g.rows) {
        const xr = ws.getRow(r++);
        sheet.columns.forEach((c, i) => {
          const v = row[i];
          const cell = xr.getCell(i + 1);
          if (c.kind === 'pct') {
            if (typeof v === 'number' && Number.isFinite(v)) {
              cell.value = v / 100;
              cell.numFmt = '0.00%';
            } else if (typeof v === 'string' && v) {
              cell.value = literal(v);
              cell.alignment = { horizontal: 'right' };
            } else {
              cell.value = null;
            }
          } else {
            cell.value = v === null || v === undefined ? null : literal(String(v));
            if (i === 1) cell.numFmt = '@';
          }
        });
      }
    }
  });

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

export function xlsxResponseHeaders(filename: string) {
  const safe = filename.replace(/[^\w .()-]/g, '_');
  return {
    'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'Content-Disposition': `attachment; filename="${safe}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
    'Cache-Control': 'no-store',
  };
}
