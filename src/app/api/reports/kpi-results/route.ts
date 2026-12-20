import { NextRequest, NextResponse } from 'next/server';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import {
  kpiResultsReport,
  resolvePeriod,
  KpiReportInputError,
  type ResultStatusFilter,
  type AchieverFilter,
} from '@/lib/kpiResultsReport';

export const dynamic = 'force-dynamic';

const STATUSES: ResultStatusFilter[] = ['FAILED', 'PASSED', 'ALL', 'UNASSESSED'];
const ACHIEVERS: AchieverFilter[] = ['ALL100', 'EXACT100', 'ABOVE100'];

/**
 * Individual KPI results (Failed KPIs / 100%+ Achievers) - read-only. Scoped
 * to the submissions the viewer may already see; see src/lib/kpiResultsReport.ts.
 *
 *   mode=results|achievers (or view=failed|achievers)
 *   from=YYYY-MM&to=YYYY-MM | month=YYYY-MM | quarter=YYYY-Qn | year=YYYY   (max 12 months)
 *   departmentId (or department), employeeId (code or profile id), kpi (id, code or name text)
 *   status=FAILED|PASSED|ALL|UNASSESSED   achiever=ALL100|EXACT100|ABOVE100
 *   page, pageSize
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(
    ctx,
    'submissions.view_own',
    'submissions.view_team',
    'submissions.view_department',
    'submissions.view_all'
  );
  const sp = req.nextUrl.searchParams;

  const view = sp.get('view');
  const mode = sp.get('mode') ?? (view === 'achievers' ? 'achievers' : 'results');
  if (mode !== 'results' && mode !== 'achievers') throw new ApiError(400, 'mode must be results or achievers.');

  const period = resolvePeriod({
    from: sp.get('from'),
    to: sp.get('to'),
    month: sp.get('month'),
    quarter: sp.get('quarter'),
    year: sp.get('year'),
  });
  if (!period) throw new ApiError(400, 'Give from/to (YYYY-MM), month, quarter (YYYY-Qn) or year.');

  const status = (sp.get('status')?.toUpperCase() || 'FAILED') as ResultStatusFilter;
  if (!STATUSES.includes(status)) throw new ApiError(400, `status must be one of ${STATUSES.join(', ')}.`);
  const achiever = (sp.get('achiever')?.toUpperCase() || 'ALL100') as AchieverFilter;
  if (!ACHIEVERS.includes(achiever)) throw new ApiError(400, `achiever must be one of ${ACHIEVERS.join(', ')}.`);

  try {
    const report = await kpiResultsReport(ctx, {
      mode,
      from: period.from,
      to: period.to,
      departmentId: sp.get('departmentId') || sp.get('department'),
      employeeId: sp.get('employeeId'),
      kpi: sp.get('kpi'),
      status,
      achiever,
      page: Number(sp.get('page')) || 1,
      pageSize: Number(sp.get('pageSize')) || 100,
    });
    return NextResponse.json(report);
  } catch (err) {
    if (err instanceof KpiReportInputError) throw new ApiError(400, err.message);
    throw err;
  }
});
