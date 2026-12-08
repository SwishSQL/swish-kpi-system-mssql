import { NextRequest } from 'next/server';
import * as XLSX from 'xlsx';
import { db } from '@/lib/db';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { logAudit } from '@/lib/audit';
import { computePerformance, summarize, type Member } from '@/lib/performance';
import { distributionBucket } from '@/lib/scoring';

export const dynamic = 'force-dynamic';

const BAND_LABEL: Record<string, string> = {
  EXCELLENT: 'Excellent',
  GOOD: 'Good',
  NEEDS_IMPROVEMENT: 'Needs improvement',
  CRITICAL: 'Critical',
  NOT_SUBMITTED: 'No approved months',
};
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthLong = (k: string) => `${MONTH_NAMES[Number(k.slice(5)) - 1]} ${k.slice(0, 4)}`;

/** Sheet names: at most 31 characters, none of  [ ] : * ? / \  and unique. */
function sheetName(raw: string, used: Set<string>): string {
  const base = (raw.replace(/[\[\]:*?/\\]/g, ' ').trim() || 'Sheet').slice(0, 28);
  let name = base;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base} ${n}`;
  used.add(name.toLowerCase());
  return name;
}

/**
 * GET /api/performance/export?from=YYYY-MM&to=YYYY-MM&layout=all|department
 *
 * The Performance screen as an Excel file - exactly the people the caller can
 * see there, over the same months, with the same rule (approved months only):
 *  - layout=all         one sheet listing everyone together
 *  - layout=department  a summary sheet plus one sheet per department
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const sp = req.nextUrl.searchParams;
  const from = sp.get('from') ?? '';
  const to = sp.get('to') ?? '';
  const layout = sp.get('layout') ?? 'all';
  if (layout !== 'all' && layout !== 'department') throw new ApiError(400, 'layout must be "all" or "department".');

  const report = await computePerformance(ctx, from, to);

  const byId = new Map<string, Member>();
  for (const m of [report.me, ...(report.team?.members ?? []), ...report.departments.flatMap((d) => d.members)]) {
    if (m) byId.set(m.profileId, m);
  }
  const everyone = [...byId.values()];
  const byDept = new Map<string, Member[]>();
  for (const m of everyone) {
    const key = m.departmentName ?? 'No department';
    byDept.set(key, [...(byDept.get(key) ?? []), m]);
  }
  const deptNames = [...byDept.keys()].sort((a, b) => a.localeCompare(b));

  const head = [
    'Department', 'Employee ID', 'Employee', 'Position', 'Average score (%)', 'Band',
    'Months counted', 'Months awaiting approval', ...report.months.map(monthLong),
  ];
  const row = (m: Member) => [
    m.departmentName ?? '',
    m.employeeId,
    m.name,
    m.position ?? '',
    m.average ?? '',
    BAND_LABEL[distributionBucket(m.average)],
    m.monthsCounted,
    m.monthsPending,
    ...m.monthly.map((c) => (c.state === 'APPROVED' ? c.score : c.state === 'PENDING' ? 'Awaiting approval' : '')),
  ];
  const widths = [{ wch: 22 }, { wch: 12 }, { wch: 28 }, { wch: 20 }, { wch: 16 }, { wch: 20 }, { wch: 14 }, { wch: 22 }, ...report.months.map(() => ({ wch: 16 }))];
  const ordered = (list: Member[]) =>
    [...list].sort((a, b) => (b.average ?? -1) - (a.average ?? -1) || a.name.localeCompare(b.name));
  const rangeText = report.from === report.to ? monthLong(report.from) : `${monthLong(report.from)} to ${monthLong(report.to)}`;
  const note = 'Average of approved monthly scores. Months still awaiting approval are not counted.';

  const wb = XLSX.utils.book_new();
  const used = new Set<string>();

  if (layout === 'all') {
    const total = summarize(everyone);
    const ws = XLSX.utils.aoa_to_sheet([
      [`Performance report: ${rangeText}`],
      [note],
      ['All employees: average score (%)', total.average ?? '', `${total.employeesCounted} of ${total.employees} employees counted`],
      [],
      head,
      ...ordered(everyone).map(row),
    ]);
    ws['!cols'] = widths;
    XLSX.utils.book_append_sheet(wb, ws, sheetName('All employees', used));
  } else {
    const summaryRows = deptNames.map((name) => {
      const s = summarize(byDept.get(name)!);
      return [name, s.employees, s.employeesCounted, s.average ?? '', s.bands.EXCELLENT, s.bands.GOOD, s.bands.NEEDS_IMPROVEMENT, s.bands.CRITICAL];
    });
    const total = summarize(everyone);
    const sum = XLSX.utils.aoa_to_sheet([
      [`Performance report: ${rangeText}`],
      [note],
      [],
      ['Department', 'Employees', 'Employees counted', 'Average score (%)', 'Excellent', 'Good', 'Needs improvement', 'Critical'],
      ...summaryRows,
      ['All departments', total.employees, total.employeesCounted, total.average ?? '', total.bands.EXCELLENT, total.bands.GOOD, total.bands.NEEDS_IMPROVEMENT, total.bands.CRITICAL],
    ]);
    sum['!cols'] = [{ wch: 26 }, { wch: 12 }, { wch: 18 }, { wch: 18 }, { wch: 11 }, { wch: 9 }, { wch: 19 }, { wch: 10 }];
    XLSX.utils.book_append_sheet(wb, sum, sheetName('Summary', used));
    for (const name of deptNames) {
      const list = byDept.get(name)!;
      const s = summarize(list);
      const ws = XLSX.utils.aoa_to_sheet([
        [`${name}: ${rangeText}`],
        [note],
        [`${name} department: average score (%)`, s.average ?? '', `${s.employeesCounted} of ${s.employees} employees counted`],
        [],
        head,
        ...ordered(list).map(row),
      ]);
      ws['!cols'] = widths;
      XLSX.utils.book_append_sheet(wb, ws, sheetName(name, used));
    }
  }

  await logAudit(db, {
    userId: ctx.user.id,
    action: 'REPORT_EXPORTED',
    entityType: 'Performance',
    entityId: `${report.from}..${report.to}`,
    newValues: { layout, employees: everyone.length },
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });

  const buf: Buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
  const file = `performance-${report.from}${report.from === report.to ? '' : `_to_${report.to}`}-${layout === 'all' ? 'all-employees' : 'by-department'}.xlsx`;
  return new Response(new Uint8Array(buf), {
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${file}"`,
      'Cache-Control': 'no-store',
    },
  });
});
