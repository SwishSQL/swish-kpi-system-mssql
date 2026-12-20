import { NextRequest } from 'next/server';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { db } from '@/lib/db';
import { logAudit } from '@/lib/audit';
import { buildRegister, registerCounts, tierText, type RegisterRow } from '@/lib/rewardsRegister';
import { requireAdminOrHr, loadSettingRows, settingsForQuarter } from '@/lib/performanceProfiles';
import { QUARTER_RE } from '@/lib/scorecardPolicy';
import { buildReportWorkbook, xlsxResponseHeaders, type ReportCell, type ReportColumn, type ReportGroup, type ReportSheet } from '@/lib/xlsxReport';

export const dynamic = 'force-dynamic';

/**
 * "Export all to Excel" of the Rewards & Tiers register - CONFIDENTIAL,
 * Admin / HR only. Always the full in-scope population of the quarter,
 * whatever the screen's filters: an "All Departments" sheet first, then one
 * sheet per department. Every sheet is cut from one dataset, so a person has
 * identical values on both sheets they appear on.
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
  { header: 'Tier', width: 16, kind: 'text' },
  { header: 'Reward %', width: 20, kind: 'pct' },
  { header: 'Status', width: 46, kind: 'text' },
];

function comp(v: number | null, state: string): ReportCell {
  return state === 'NA' ? 'N/A' : v;
}

function line(r: RegisterRow): ReportCell[] {
  return [
    r.department,
    r.employeeId,
    r.name,
    r.profile?.label ?? 'Not set',
    comp(r.kpi, r.kpiState),
    comp(r.sales, r.salesState),
    comp(r.ebitda, r.ebitdaState),
    r.total,
    tierText(r.reward),
    r.reward.outcome === 'CEO_REVIEW' ? 'Pending CEO' : r.reward.rewardPct,
    r.status,
  ];
}

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requireAdminOrHr(ctx);
  const quarter = req.nextUrl.searchParams.get('quarter') ?? '';
  if (!QUARTER_RE.test(quarter)) throw new ApiError(400, 'Quarter must look like 2027-Q1.');

  const rows = await buildRegister(ctx, quarter);
  const s = settingsForQuarter(await loadSettingRows(), quarter);
  const c = registerCounts(rows);
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const weights = `Weights - Financial + KPI: KPI ${s.FINANCIAL_KPI.kpi.weight}% · Sales ${s.FINANCIAL_KPI.sales?.weight ?? '-'}% · EBITDA ${s.FINANCIAL_KPI.ebitda?.weight ?? '-'}%; KPI Only: KPI ${s.KPI_ONLY.kpi.weight}%. Tier from the unrounded total: below 97% no reward; 97-112% floored to the whole-number step; above 112% CEO Review.`;
  const note =
    'Indicative, read-only figures calculated from approved KPI months and published financial months - not an approved entitlement, payment or payroll amount. Reward % is a percentage of the approved reward base. Blank = not available / not determined; N/A = not applicable to the profile.';

  const depts = new Map<string, RegisterRow[]>();
  for (const r of rows) {
    const list = depts.get(r.departmentId) ?? [];
    list.push(r);
    depts.set(r.departmentId, list);
  }
  const groups: { name: string; group: ReportGroup }[] = [...depts.values()].map((list) => ({
    name: list[0].department,
    group: { heading: list[0].department, rows: list.map(line) },
  }));

  const sheets: ReportSheet[] = [
    {
      name: 'All Departments',
      title: `Rewards Register - ${quarter}`,
      meta: [
        'CONFIDENTIAL - Admin / HR only',
        `Quarter: ${quarter} | All departments in your scope | ${c.employees} employees: ${c.reward} scheduled reward, ${c.noReward} no reward, ${c.ceoReview} CEO Review, ${c.notDetermined} not determined | generated ${stamp}`,
        weights,
        note,
      ],
      columns: COLUMNS,
      groups: groups.map((g) => g.group),
    },
    ...groups.map(({ name, group }) => ({
      name,
      title: `Rewards Register - ${quarter} - ${name}`,
      meta: [
        'CONFIDENTIAL - Admin / HR only',
        `Quarter: ${quarter} | Department: ${name} | ${group.rows.length} employee${group.rows.length === 1 ? '' : 's'} | generated ${stamp}`,
        weights,
        note,
      ],
      columns: COLUMNS,
      groups: [group],
    })),
  ];
  const buf = await buildReportWorkbook(sheets);

  await logAudit(db, {
    userId: ctx.user.id,
    action: 'REPORT_EXPORTED',
    entityType: 'RewardsRegister',
    entityId: null,
    newValues: { report: 'rewards-register', quarter, rows: rows.length, departments: groups.length },
    ipAddress: ctx.ip,
    userAgent: ctx.ua,
  });

  return new Response(new Uint8Array(buf), { headers: xlsxResponseHeaders(`SWiSH Rewards Register - ${quarter}.xlsx`) });
});
