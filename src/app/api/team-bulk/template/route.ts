import { NextRequest } from 'next/server';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { TEMPLATE_HEADERS, BulkType } from '@/lib/teamBulk';
import { loadTeamScope } from '@/lib/teamScope';

export const dynamic = 'force-dynamic';

function csvCell(v: string): string {
  return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const type = req.nextUrl.searchParams.get('type') as BulkType | null;
  if (type !== 'assignments' && type !== 'kpis') throw new ApiError(400, 'type must be "assignments" or "kpis".');
  const scope = await loadTeamScope(ctx, type === 'kpis' ? 'kpi_library.manage' : 'kpi_assignments.manage');
  if (!scope.any) throw new ApiError(403, 'You do not have permission to perform this action.');

  const csv = [TEMPLATE_HEADERS[type]].map((r) => r.map(csvCell).join(',')).join('\r\n');
  return new Response('\uFEFF' + csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="team-${type}-template.csv"`,
    },
  });
});
