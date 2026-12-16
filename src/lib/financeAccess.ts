import { Ctx, ApiError } from './api';

/** The page and the amounts: finance.view, finance.targets, finance.enter or finance.approve. */
export function canSeeFinance(ctx: Ctx) {
  return (
    ctx.perms.has('finance.view') || ctx.perms.has('finance.targets') || ctx.perms.has('finance.enter') || ctx.perms.has('finance.approve')
  );
}

export function requireFinanceAccess(ctx: Ctx) {
  if (!canSeeFinance(ctx)) throw new ApiError(403, 'You do not have permission to view brand financials.');
}

export const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

export function snapshotOf(r: {
  salesTarget: number | null; salesActual: number | null; ebitdaTarget: number | null; ebitdaActual: number | null;
  evidence: string | null; status: string;
}) {
  return JSON.stringify({
    salesTarget: r.salesTarget, salesActual: r.salesActual, ebitdaTarget: r.ebitdaTarget, ebitdaActual: r.ebitdaActual,
    evidence: r.evidence, status: r.status,
  });
}
