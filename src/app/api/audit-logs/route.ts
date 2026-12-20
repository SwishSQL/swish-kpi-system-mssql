import { NextRequest, NextResponse } from 'next/server';
import type { Prisma } from '@prisma/client';
import { db } from '@/lib/db';
import { parseJsonColumn } from '@/lib/audit';
import { wrap, getCtx, requirePerm, ApiError } from '@/lib/api';
import { auditCsv, auditPeriod, auditReason, parseDateBound } from '@/lib/auditView';

export const dynamic = 'force-dynamic';

/** Rows in one CSV export - the newest first; the screen says so when a filter matches more. */
const EXPORT_LIMIT = 20000;

/**
 * GET /api/audit-logs - the existing audit trail, read-only.
 *   action, entityType   exact match
 *   actor                name or email of the person (contains)
 *   entity               record id (contains)
 *   q                    name, email or record id (contains) - the original search
 *   from, to             date range (ISO instant, or YYYY-MM-DD in UTC)
 *   page                 50 per page
 *   facets=1             also return the actions and entity types present
 *   format=csv           the filtered rows as CSV (newest first, at most 20,000)
 * Viewing and exporting add nothing to the log.
 */
export const GET = wrap(async (req: NextRequest) => {
  const ctx = await getCtx(req);
  requirePerm(ctx, 'audit_logs.view');
  const sp = req.nextUrl.searchParams;
  const action = sp.get('action') || undefined;
  const entityType = sp.get('entityType') || undefined;
  const q = sp.get('q')?.trim() || '';
  const actor = sp.get('actor')?.trim() || '';
  const entity = sp.get('entity')?.trim() || '';
  const from = parseDateBound(sp.get('from'));
  const to = parseDateBound(sp.get('to'), true);
  if (from === 'invalid' || to === 'invalid') throw new ApiError(400, 'from and to must be dates.');
  const page = Math.max(1, Number(sp.get('page')) || 1);
  const pageSize = 50;

  const and: Prisma.AuditLogWhereInput[] = [];
  if (q) {
    and.push({
      OR: [
        { user: { fullName: { contains: q } } },
        { user: { email: { contains: q } } },
        { entityId: { contains: q } },
      ],
    });
  }
  if (actor) and.push({ OR: [{ user: { fullName: { contains: actor } } }, { user: { email: { contains: actor } } }] });
  if (entity) and.push({ entityId: { contains: entity } });
  const where: Prisma.AuditLogWhereInput = {
    ...(action ? { action } : {}),
    ...(entityType ? { entityType } : {}),
    ...(from || to ? { createdAt: { ...(from ? { gte: from } : {}), ...(to ? { lte: to } : {}) } } : {}),
    ...(and.length ? { AND: and } : {}),
  };

  if (sp.get('format') === 'csv') {
    const rows = await db.auditLog.findMany({
      where,
      include: { user: { select: { fullName: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      take: EXPORT_LIMIT,
    });
    const csv = auditCsv(
      rows.map((l) => ({
        createdAt: l.createdAt,
        actorName: l.user?.fullName ?? 'System',
        actorEmail: l.user?.email ?? null,
        action: l.action,
        entityType: l.entityType,
        entityId: l.entityId,
        oldValues: parseJsonColumn(l.oldValues),
        newValues: parseJsonColumn(l.newValues),
        ipAddress: l.ipAddress,
      }))
    );
    const d = new Date();
    const stamp = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}${String(d.getUTCDate()).padStart(2, '0')}`;
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="audit-log-${stamp}.csv"`,
        'Cache-Control': 'no-store',
      },
    });
  }

  const withFacets = sp.get('facets') === '1';
  const [logs, totalCount, actions, entityTypes] = await Promise.all([
    db.auditLog.findMany({
      where,
      include: { user: { select: { fullName: true, email: true } } },
      orderBy: { createdAt: 'desc' },
      skip: (page - 1) * pageSize,
      take: pageSize,
    }),
    db.auditLog.count({ where }),
    // The actions and entity types actually present, for the filters.
    withFacets ? db.auditLog.groupBy({ by: ['action'], _count: { _all: true }, orderBy: { action: 'asc' } }) : null,
    withFacets ? db.auditLog.groupBy({ by: ['entityType'], _count: { _all: true }, orderBy: { entityType: 'asc' } }) : null,
  ]);

  return NextResponse.json({
    logs: logs.map((l) => {
      const oldValues = parseJsonColumn(l.oldValues);
      const newValues = parseJsonColumn(l.newValues);
      return {
        id: l.id,
        userName: l.user?.fullName ?? 'System',
        userEmail: l.user?.email ?? null,
        action: l.action,
        entityType: l.entityType,
        entityId: l.entityId,
        oldValues,
        newValues,
        reason: auditReason(oldValues, newValues),
        period: auditPeriod(oldValues, newValues),
        ipAddress: l.ipAddress,
        createdAt: l.createdAt,
      };
    }),
    page,
    totalPages: Math.max(1, Math.ceil(totalCount / pageSize)),
    totalCount,
    exportLimit: EXPORT_LIMIT,
    ...(actions ? { actions: actions.map((a) => ({ value: a.action, count: a._count._all })) } : {}),
    ...(entityTypes ? { entityTypes: entityTypes.map((e) => ({ value: e.entityType, count: e._count._all })) } : {}),
  });
});
