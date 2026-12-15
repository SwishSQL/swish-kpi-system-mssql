/**
 * One-off data fix (2026-12-15): put Siva (Shiva) Theja and Mohammed Javeed on
 * the Q4 KPIs that were written for them (KPI1598-1600 and KPI1601-1603) but
 * never assigned - they were created and approved in the library, then
 * deactivated on 23 Nov with no assignment, so both stayed on their old
 * open-ended KPIs for October and November.
 *
 * Decided with the requester:
 *  - Siva: Q4 KPIs October-December. His October, already approved on the old
 *    KPIs, is reopened: the old October results are withdrawn (each written to
 *    the Audit Log in full; evidence files backed up to disk first) and the
 *    month goes back to Not started for the Q4 results to be entered.
 *  - Javeed: October stays N/A (already marked on vacation); Q4 KPIs November-
 *    December.
 *  - The empty November drafts on the old KPIs (value 0, one file each) are
 *    removed, their files backed up to disk first.
 *  - Old KPIs end on 30 September 2026; everything up to September is untouched.
 *  - KPI1598-1603 are switched back on in the library and linked to
 *    Information Systems & Technology.
 *
 * Usage:  npx tsx scripts/fix-q4-it-kpis.ts            (dry run - prints the plan)
 *         npx tsx scripts/fix-q4-it-kpis.ts --apply    (backs up files, then applies in one transaction)
 */
import fs from 'fs';
import path from 'path';
import { PrismaClient } from '@prisma/client';

const db = new PrismaClient();
const APPLY = process.argv.includes('--apply');
const BACKUP_DIR = path.join('A:\\Swish-KPI-backups', '2026-12-15-q4-it-kpis');
const ACTOR_EMPLOYEE_ID = '235'; // the IT manager who wrote these KPIs and asked for the fix
const OLD_END = new Date('2026-09-30T23:59:59.000Z');
const NEW_END = new Date('2026-12-31T23:59:59.000Z');
const IT_DEPT_NAME = 'Information Systems & Technology';

const PLAN = [
  {
    employeeId: '1902', // Siva Theja Manne Poola
    oldCodes: ['KPI307', 'KPI594', 'KPI595'],
    withdrawFrom: '2026-10',
    newFrom: new Date('2026-10-01T00:00:00.000Z'),
    newKpis: [
      { code: 'KPI1598', weight: 35, target: 5, threshold: 8 }, // Repeat Incident Rate (lower is better)
      { code: 'KPI1599', weight: 35, target: 5, threshold: 10 }, // Aged Open Ticket Rate (lower is better)
      { code: 'KPI1600', weight: 30, target: 95, threshold: 85 }, // Escalation Compliance
    ],
  },
  {
    employeeId: '975', // Mohammed Javeed Hussain Shaik
    oldCodes: ['KPI308', 'KPI596', 'KPI597'],
    withdrawFrom: '2026-10',
    newFrom: new Date('2026-11-01T00:00:00.000Z'),
    newKpis: [
      { code: 'KPI1601', weight: 35, target: 95, threshold: 85 }, // Ticket Documentation Accuracy
      { code: 'KPI1602', weight: 35, target: 95, threshold: 85 }, // Pending Ticket Follow-Up Compliance
      { code: 'KPI1603', weight: 30, target: 90, threshold: 80 }, // Branch Visit Action Closure Rate
    ],
  },
];

const safe = (s: string) => s.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').slice(0, 150);

async function main() {
  const actor = await db.user.findUnique({ where: { employeeId: ACTOR_EMPLOYEE_ID }, select: { id: true, fullName: true } });
  if (!actor) throw new Error(`Actor ${ACTOR_EMPLOYEE_ID} not found.`);
  const itDept = await db.department.findFirst({ where: { name: IT_DEPT_NAME } });
  if (!itDept) throw new Error(`Department ${IT_DEPT_NAME} not found.`);
  const allNewCodes = PLAN.flatMap((p) => p.newKpis.map((k) => k.code));
  const kpis = await db.kpi.findMany({ where: { kpiCode: { in: allNewCodes } } });
  if (kpis.length !== allNewCodes.length) throw new Error('Not every Q4 KPI exists in the library.');
  const kpiByCode = new Map(kpis.map((k) => [k.kpiCode, k]));
  for (const k of kpis) if (k.approvalStatus !== 'APPROVED') throw new Error(`${k.kpiCode} is ${k.approvalStatus}, not APPROVED.`);

  type Work = {
    plan: (typeof PLAN)[number];
    profile: { id: string; employeeId: string; fullName: string };
    old: Awaited<ReturnType<typeof loadOld>>;
    withdraw: Awaited<ReturnType<typeof loadOld>>[number]['submissions'];
  };
  const loadOld = (profileId: string, codes: string[]) =>
    db.kpiAssignment.findMany({
      where: { employeeProfileId: profileId, year: 2026, kpi: { kpiCode: { in: codes } } },
      include: { kpi: true, submissions: { include: { attachments: true } } },
    });

  const work: Work[] = [];
  for (const plan of PLAN) {
    const profile = await db.employeeProfile.findUnique({ where: { employeeId: plan.employeeId }, select: { id: true, employeeId: true, fullName: true } });
    if (!profile) throw new Error(`Employee ${plan.employeeId} not found.`);
    const old = await loadOld(profile.id, plan.oldCodes);
    if (old.length !== plan.oldCodes.length) throw new Error(`${profile.fullName}: expected ${plan.oldCodes.length} old assignments, found ${old.length}.`);
    for (const a of old) {
      if (a.effectiveTo && a.effectiveTo <= OLD_END) throw new Error(`${a.kpi.kpiCode} for ${profile.fullName} already ends ${a.effectiveTo.toISOString()}.`);
    }
    const withdraw = old.flatMap((a) => a.submissions.filter((s) => s.submissionMonth >= plan.withdrawFrom));
    const locked = withdraw.filter((s) => s.submissionStatus === 'LOCKED');
    if (locked.length) throw new Error(`${profile.fullName}: locked results in ${locked.map((s) => s.submissionMonth).join(', ')}.`);
    const clash = await db.kpiAssignment.findMany({
      where: { employeeProfileId: profile.id, kpiId: { in: plan.newKpis.map((n) => kpiByCode.get(n.code)!.id) } },
      select: { id: true },
    });
    if (clash.length) throw new Error(`${profile.fullName} already has an assignment of one of the Q4 KPIs - nothing done.`);
    work.push({ plan, profile, old, withdraw });
  }

  // ---- the plan ------------------------------------------------------------
  console.log(APPLY ? 'APPLYING' : 'DRY RUN (add --apply to make these changes)');
  console.log(`Actor: ${actor.fullName}`);
  console.log(`Library: switch on ${allNewCodes.join(', ')} and link them to ${itDept.name}.`);
  for (const w of work) {
    console.log(`\n${w.profile.employeeId} ${w.profile.fullName}`);
    for (const a of w.old) console.log(`  end ${a.kpi.kpiCode} on 2026-09-30 (was ${a.effectiveTo?.toISOString().slice(0, 10) ?? 'open-ended'})`);
    for (const s of w.withdraw) {
      const code = w.old.find((a) => a.id === s.kpiAssignmentId)!.kpi.kpiCode;
      console.log(`  withdraw ${s.submissionMonth} ${code} ${s.submissionStatus}/${s.stage} actual ${s.actualResult} score ${s.calculatedScore} files: ${s.attachments.map((x) => x.originalFileName).join('; ')}`);
    }
    for (const n of w.plan.newKpis) {
      console.log(`  assign ${n.code} ${kpiByCode.get(n.code)!.kpiName} - weight ${n.weight}, target ${n.target}, threshold ${n.threshold}, ${w.plan.newFrom.toISOString().slice(0, 7)} to 2026-12`);
    }
  }
  if (!APPLY) return;

  // ---- backups first: files and full rows ---------------------------------
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const manifest: any[] = [];
  for (const w of work) {
    const months = [...new Set(w.withdraw.map((s) => s.submissionMonth))];
    const approvals = await db.submissionApproval.findMany({
      where: { employeeProfileId: w.profile.id, submissionMonth: { in: months } },
      include: { events: true },
    });
    for (const s of w.withdraw) {
      const code = w.old.find((a) => a.id === s.kpiAssignmentId)!.kpi.kpiCode;
      const dir = path.join(BACKUP_DIR, safe(`${w.profile.employeeId} ${w.profile.fullName}`), s.submissionMonth, code);
      fs.mkdirSync(dir, { recursive: true });
      for (const att of s.attachments) {
        if (!att.data) throw new Error(`Attachment ${att.id} has no stored bytes - not backing up blind.`);
        fs.writeFileSync(path.join(dir, safe(att.originalFileName)), Buffer.from(att.data));
      }
    }
    manifest.push({
      employee: w.profile,
      results: w.withdraw.map(({ attachments, ...s }) => ({
        ...s,
        kpiCode: w.old.find((a) => a.id === s.kpiAssignmentId)!.kpi.kpiCode,
        attachments: attachments.map(({ data: _d, ...a }) => a),
      })),
      approvals,
      oldAssignments: w.old.map(({ submissions: _s, kpi, ...a }) => ({ ...a, kpiCode: kpi.kpiCode })),
    });
  }
  fs.writeFileSync(path.join(BACKUP_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2));
  console.log(`\nBacked up to ${BACKUP_DIR}`);

  // ---- apply ---------------------------------------------------------------
  await db.$transaction(
    async (tx) => {
      const audit = (action: string, entityType: string, entityId: string, oldValues: unknown, newValues: unknown) =>
        tx.auditLog.create({
          data: {
            userId: actor.id,
            action,
            entityType,
            entityId,
            oldValues: oldValues == null ? null : JSON.stringify(oldValues),
            newValues: JSON.stringify({ ...(newValues as object), via: 'scripts/fix-q4-it-kpis.ts', backup: BACKUP_DIR }),
          },
        });

      for (const k of kpis) {
        await tx.kpi.update({
          where: { id: k.id },
          data: { isActive: true, responsibleDepartmentId: itDept.id, responsibleDepartmentText: IT_DEPT_NAME },
        });
        await audit(
          'KPI_UPDATED',
          'Kpi',
          k.id,
          { isActive: k.isActive, responsibleDepartmentId: k.responsibleDepartmentId, responsibleDepartmentText: k.responsibleDepartmentText },
          { kpiCode: k.kpiCode, isActive: true, responsibleDepartmentId: itDept.id, responsibleDepartmentText: IT_DEPT_NAME }
        );
      }

      for (const w of work) {
        const months = [...new Set(w.withdraw.map((s) => s.submissionMonth))];
        for (const a of w.old) {
          const mine = w.withdraw.filter((s) => s.kpiAssignmentId === a.id);
          await tx.kpiAssignment.update({ where: { id: a.id }, data: { effectiveTo: OLD_END } });
          await tx.kpiSubmission.deleteMany({ where: { id: { in: mine.map((s) => s.id) } } });
          await audit(
            'ASSIGNMENT_UNASSIGNED',
            'KpiAssignment',
            a.id,
            {
              effectiveTo: a.effectiveTo,
              withdrawnResults: mine.map((s) => ({
                submissionId: s.id,
                month: s.submissionMonth,
                actualResult: s.actualResult,
                calculatedScore: s.calculatedScore,
                weightedScore: s.weightedScore,
                performanceStatus: s.performanceStatus,
                submissionStatus: s.submissionStatus,
                stage: s.stage,
                target: s.targetAtSubmission ?? a.target,
                threshold: s.thresholdAtSubmission ?? a.threshold,
                weight: s.weightAtSubmission ?? a.weight,
                comment: s.comment,
                attachments: s.attachments.map((x) => ({ fileName: x.originalFileName, size: x.fileSize })),
              })),
            },
            {
              effectiveTo: OLD_END,
              effectiveMonth: w.plan.withdrawFrom,
              kpiCode: a.kpi.kpiCode,
              employeeId: w.profile.employeeId,
              employeeName: w.profile.fullName,
              withdrawnMonths: [...new Set(mine.map((s) => s.submissionMonth))],
              reason: 'Replaced by the Q4 KPIs',
            }
          );
        }
        for (const m of months) {
          const left = await tx.kpiSubmission.count({
            where: { employeeProfileId: w.profile.id, submissionMonth: m, submissionStatus: { not: 'DRAFT' } },
          });
          if (left === 0) {
            const appr = await tx.submissionApproval.findUnique({
              where: { employeeProfileId_submissionMonth: { employeeProfileId: w.profile.id, submissionMonth: m } },
            });
            if (appr) {
              await tx.submissionApproval.delete({ where: { id: appr.id } });
              await audit('SUBMISSION_MONTH_REOPENED', 'SubmissionApproval', appr.id, { stage: appr.stage, month: m, employeeId: w.profile.employeeId }, { month: m, employeeId: w.profile.employeeId, reason: 'Old KPIs withdrawn - Q4 KPIs to be entered' });
            }
          }
        }
        for (const n of w.plan.newKpis) {
          const kpi = kpiByCode.get(n.code)!;
          const created = await tx.kpiAssignment.create({
            data: {
              employeeProfileId: w.profile.id,
              kpiId: kpi.id,
              year: 2026,
              target: n.target,
              threshold: n.threshold,
              weight: n.weight,
              frequency: kpi.frequency,
              formOfSubmission: kpi.formOfSubmission,
              effectiveFrom: w.plan.newFrom,
              effectiveTo: NEW_END,
            },
          });
          await audit('ASSIGNMENT_CREATED', 'KpiAssignment', created.id, null, {
            employeeId: w.profile.employeeId,
            kpiCode: n.code,
            year: 2026,
            target: n.target,
            threshold: n.threshold,
            weight: n.weight,
            effectiveFrom: w.plan.newFrom,
            effectiveTo: NEW_END,
          });
        }
      }
    },
    { timeout: 60000 }
  );
  console.log('Applied.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
