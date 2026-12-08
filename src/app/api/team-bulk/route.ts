import { NextRequest, NextResponse } from 'next/server';
import { wrap, getCtx, ApiError } from '@/lib/api';
import { bulkAssignments, bulkKpis, BulkType } from '@/lib/teamBulk';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

/**
 * Bulk KPIs and bulk assignments for the people who run a team, without the
 * company-wide import permission. Scope and approval are exactly those of
 * adding one row on screen: a line manager reaches their direct reports, a
 * department head their department, and anything a non-administrator adds
 * waits for Compliance. `mode=validate` writes nothing; `mode=apply` writes
 * only when every row is good.
 */
export const POST = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  const form = await req.formData();
  const file = form.get('file');
  const type = String(form.get('type') || '') as BulkType;
  const mode = String(form.get('mode') || 'validate') === 'apply' ? 'apply' : 'validate';

  if (!(file instanceof File)) throw new ApiError(400, 'Choose a file first.');
  if (type !== 'assignments' && type !== 'kpis') throw new ApiError(400, 'Unsupported upload type.');
  if (file.size > 5 * 1024 * 1024) throw new ApiError(400, 'File exceeds 5 MB.');

  const buffer = Buffer.from(await file.arrayBuffer());
  const outcome =
    type === 'assignments' ? await bulkAssignments(ctx, buffer, mode) : await bulkKpis(ctx, buffer, mode);
  return NextResponse.json(outcome);
});
