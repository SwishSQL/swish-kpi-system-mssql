/**
 * One-off, applied 2026-12-15 at the owner's request ("force it"): unassign
 * KPI725 (Month 3 Deliverable) from Dilshan Dileep Shyni (2418) from 2026-11,
 * withdrawing its November result exactly as the Unassign dialog's "Unassign
 * and withdraw" does (src/app/api/assignments/[id]/unassign/route.ts): full
 * snapshot in the Audit Log, the month's stage worked out again from what
 * remains. October's approved result is kept. Evidence files are copied to
 * disk first. Dry run by default; --apply to write.
 */
import fs from 'node:fs';
import path from 'node:path';
import { db } from '@/lib/db';
import { logAudit } from '@/lib/audit';
import { refreshMonthStage } from '@/lib/kpiApproval';

const APPLY = process.argv.includes('--apply');
const MONTH = '2026-11';
const NEW_END = new Date('2026-10-31T23:59:59.000Z');
const BACKUP = 'A:\\Swish-KPI-backups\\2026-12-15-unassign-kpi725-dilshan';

async function main() {
  const actor = await db.user.findFirst({ where: { employeeProfile: { employeeId: '235' } }, select: { id: true } });
  const a = await db.kpiAssignment.findFirst({
    where: { employee: { employeeId: '2418' }, kpi: { kpiCode: 'KPI725' } },
    include: { employee: true, kpi: true, submissions: { include: { attachments: true } } },
  });
  if (!a) throw new Error('assignment not found');
  const later = a.submissions.filter((s) => s.submissionMonth >= MONTH);
  console.log('KPI725 / Dilshan: end', a.effectiveTo?.toISOString(), '->', NEW_END.toISOString());
  for (const s of a.submissions) console.log('  ', s.submissionMonth, s.submissionStatus, s.stage, 'actual', s.actualResult, 'score', s.calculatedScore, 'files', s.attachments.length, s.submissionMonth >= MONTH ? '<- WITHDRAW' : 'keep');
  if (later.some((s) => s.submissionStatus === 'LOCKED')) throw new Error('locked result - refusing');
  if (!APPLY) return console.log('dry run - nothing written');

  fs.mkdirSync(BACKUP, { recursive: true });
  const manifest: any[] = [];
  for (const s of later) for (const f of s.attachments) {
    const name = `${s.submissionMonth}_${f.id}_${f.originalFileName.replace(/[\\/:*?"<>|]/g, '_')}`;
    if (f.data) fs.writeFileSync(path.join(BACKUP, name), f.data);
    manifest.push({ month: s.submissionMonth, attachmentId: f.id, file: name, original: f.originalFileName, bytes: f.data?.length ?? 0 });
  }
  const snapshot = later.map((s) => ({
    submissionId: s.id, month: s.submissionMonth, actualResult: s.actualResult, rawSourceValue: s.rawSourceValue,
    calculatedScore: s.calculatedScore, weightedScore: s.weightedScore, performanceStatus: s.performanceStatus,
    submissionStatus: s.submissionStatus, stage: s.stage,
    target: s.targetAtSubmission ?? a.target, threshold: s.thresholdAtSubmission ?? a.threshold, weight: s.weightAtSubmission ?? a.weight,
    comment: s.comment, submittedAt: s.submittedAt,
    attachments: s.attachments.map((f) => ({ fileName: f.originalFileName, size: f.fileSize, kind: f.kind })),
  }));
  fs.writeFileSync(path.join(BACKUP, 'manifest.json'), JSON.stringify({ assignmentId: a.id, snapshot, files: manifest }, null, 2));

  const months = [...new Set(later.map((s) => s.submissionMonth))];
  const reopened: string[] = [];
  await db.$transaction(async (tx) => {
    await tx.kpiAssignment.update({ where: { id: a.id }, data: { effectiveTo: NEW_END } });
    await tx.kpiSubmission.deleteMany({ where: { kpiAssignmentId: a.id, submissionMonth: { gte: MONTH } } });
    for (const m of months) {
      const left = await tx.kpiSubmission.count({ where: { employeeProfileId: a.employeeProfileId, submissionMonth: m, submissionStatus: { not: 'DRAFT' } } });
      if (left === 0) {
        const r = await tx.submissionApproval.deleteMany({ where: { employeeProfileId: a.employeeProfileId, submissionMonth: m } });
        if (r.count) reopened.push(m);
      } else await refreshMonthStage(tx, a.employeeProfileId, m);
    }
    await logAudit(tx, {
      userId: actor?.id ?? null,
      action: 'ASSIGNMENT_UNASSIGNED',
      entityType: 'KpiAssignment',
      entityId: a.id,
      oldValues: { effectiveTo: a.effectiveTo, withdrawnResults: snapshot },
      newValues: {
        effectiveTo: NEW_END, effectiveMonth: MONTH, kpiCode: a.kpi.kpiCode, kpiName: a.kpi.kpiName,
        employeeId: a.employee.employeeId, employeeName: a.employee.fullName,
        withdrawnMonths: months, reopenedMonths: reopened, note: 'Forced at the owner\'s request; evidence copied to ' + BACKUP,
      },
    });
  }, { timeout: 30000 });
  console.log('APPLIED; withdrawn', months, 'reopened', reopened, 'files backed up', manifest.length);
}

main().finally(() => db.$disconnect());
