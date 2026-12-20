import { NextRequest } from 'next/server';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { db } from '@/lib/db';
import { logAudit } from '@/lib/audit';
import { buildScorecards, scorecardScopeIds, type EmployeeScorecard } from '@/lib/scorecardData';
import { loadSettingRows, settingsForQuarter } from '@/lib/performanceProfiles';
import { QUARTER_RE, type ScorecardSettings } from '@/lib/scorecardPolicy';
import { buildReportWorkbook, xlsxResponseHeaders, type ReportCell, type ReportColumn } from '@/lib/xlsxReport';

export const dynamic = 'force-dynamic';

/**
 * Performance export (XLSX): one row per person, nine columns, the same
 * numbers as the Scorecard. ?quarter=&departmentId=  (whole department in the
 * caller's scope, whatever the screen's search) or ?quarter=&employeeId=.
 * No tier, reward or financial amount is ever in this file.
 */
const COLUMNS: ReportColumn[] = [
  { header: 'Department', width: 30, kind: 'text' },
  { header: 'Employee ID', width: 14, kind: 'text' },
  { header: 'Employee name', width: 30, kind: 'text' },
  { header: 'Profile', width: 17, kind: 'text' },
  { header: 'KPI %', width: 11, kind: 'pct' },
  { header: 'Sales %', width: 11, kind: 'pct' },
  { header: 'EBITDA %', width: 11, kind: 'pct' },
  { header: 'Total Score %', width: 14, kind: 'pct' },
  { header: 'Status', width: 44, kind: 'text' },
];

function cell(c: EmployeeScorecard, i: number): ReportCell {
  const comp = c.result.components[i];
  if (comp.state === 'NA') return 'N/A';
  return comp.achievement;
}

function weightsNote(s: Record<string, ScorecardSettings>) {
  const f = s.FINANCIAL_KPI;
  const k = s.KPI_ONLY;
  return `Weights: Financial + KPI - KPI ${f.kpi.weight}% · Sales ${f.sales?.weight ?? '-'}% · EBITDA ${f.ebitda?.weight ?? '-'}%; KPI Only - KPI ${k.kpi.weight}%. Quarter scores = average of the approved / published monthly percentages; blank = not available yet, N/A = not applicable to the profile.`;
}

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const sp = req.nextUrl.searchParams;
  const quarter = sp.get('quarter') ?? '';
  if (!QUARTER_RE.test(quarter)) throw new ApiError(400, 'Quarter must look like 2027-Q1.');
  const departmentId = sp.get('departmentId');
  const employeeId = sp.get('employeeId');
  if (!departmentId && !employeeId) throw new ApiError(400, 'Choose a department or an employee.');

  const cards = await buildScorecards(await scorecardScopeIds(ctx), quarter);
  let rows: EmployeeScorecard[];
  let scope: string;
  if (employeeId) {
    rows = cards.filter((c) => c.employeeId === employeeId);
    if (!rows.length) throw new ApiError(403, "You cannot export that employee's scorecard.");
    scope = `${rows[0].name} (${rows[0].employeeId})`;
  } else {
    rows = cards.filter((c) => (c.departmentId ?? 'none') === departmentId);
    if (!rows.length) throw new ApiError(403, 'You cannot export that department.');
    scope = rows[0].departmentName ?? 'No department';
  }
  rows.sort((a, b) => a.name.localeCompare(b.name));
  const settings = settingsForQuarter(await loadSettingRows(), quarter);
  const deptName = rows[0].departmentName ?? 'No department';

  const buf = await buildReportWorkbook([
    {
      name: employeeId ? rows[0].employeeId : deptName,
      title: employeeId ? 'Employee Scorecard' : 'Quarterly Employee Scorecards',
      meta: [
        'CONFIDENTIAL - performance results only (no financial amounts, no incentive information)',
        `Quarter: ${quarter} | ${scope} | ${rows.length} employee${rows.length === 1 ? '' : 's'} | generated ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`,
        weightsNote(settings),
      ],
      columns: COLUMNS,
      groups: [
        {
          heading: deptName,
          rows: rows.map((c) => [
            c.departmentName ?? 'No department',
            c.employeeId,
            c.name,
            c.profile?.label ?? 'Not set',
            cell(c, 0),
            cell(c, 1),
            cell(c, 2),
            c.result.total,
            c.status,
          ]),
        },
      ],
    },
  ]);

  await logAudit(db, {
    userId: ctx.user.id,
    action: 'REPORT_EXPORTED',
    entityType: 'Scorecard',
    entityId: null,
    newValues: { report: 'scorecard-performance', quarter, departmentId, employeeId, rows: rows.length },
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });

  const file = employeeId ? `SWiSH Scorecard - ${rows[0].employeeId} - ${quarter}.xlsx` : `SWiSH Scorecards - ${deptName} - ${quarter}.xlsx`;
  return new Response(new Uint8Array(buf), { headers: xlsxResponseHeaders(file) });
});
