import { describe, it, expect } from 'vitest';
import { fmtDay, fmtDayLong, kuwaitDay, daysApart, monthName } from '@/lib/dates';
import {
  buildKpiHistory, buildKpiStages, editRefusal, mayWorkOnOpenKpi, NO_FACTS, reviewerRole, stageAfterEdit, stageCredits, submitterRole,
  type ActorFacts, type TrailRow,
} from '@/lib/kpiWorkflow';
import { joinRecord, replayOldEvents, type OldEvent } from '@/lib/kpiTrailReplay';

const both = { hasLineManager: true, hasDepartmentManager: true };
const LM: ActorFacts = { isDirectManager: true, hasLineAuthority: true, isDepartmentManager: false };
const DM: ActorFacts = { isDirectManager: false, hasLineAuthority: false, isDepartmentManager: true };
const LMDM: ActorFacts = { isDirectManager: true, hasLineAuthority: true, isDepartmentManager: true };

let n = 0;
const row = (over: Partial<TrailRow>): TrailRow => ({
  id: `r${++n}`, cycle: 1, kind: 'STAGE', stage: 'SUBMISSION', status: 'DONE', userName: 'X', userRole: '', actionDate: '2026-12-01', onBehalf: false,
  comment: '', previousValue: null, newValue: null, supersededOn: null, supersededByName: null, supersededNote: '', createdAt: new Date(Date.UTC(2026, 11, 1, 0, 0, n)), ...over,
});

describe('dates', () => {
  it('are Kuwait days without a time', () => {
    expect(fmtDay('2026-12-24')).toBe('24 Dec 2026');
    expect(fmtDayLong('2026-12-04')).toBe('4 December 2026');
    expect(kuwaitDay(new Date('2026-12-23T21:30:00Z'))).toBe('2026-12-24');
    expect(fmtDay(new Date('2026-12-24T00:00:00.000Z'))).toBe('24 Dec 2026');
    expect(fmtDay(null)).toBeNull();
    expect(fmtDay('nonsense')).toBeNull();
    expect(monthName('2026-11')).toBe('November 2026');
    expect(daysApart('2026-12-01', '2026-12-04')).toBe(3);
  });
});

describe('what an action records', () => {
  const brief = (c: ReturnType<typeof stageCredits>) => c.map((x) => `${x.stage}:${x.status}:${x.role}`);
  it('one approval records one stage', () => {
    expect(brief(stageCredits({ from: 'PENDING_LINE_MANAGER', to: 'PENDING_DEPARTMENT_MANAGER', approvedAs: 'LINE_MANAGER', actor: LM, shape: both }))).toEqual(['LINE_MANAGER:DONE:Line Manager']);
    expect(brief(stageCredits({ from: 'PENDING_COMPLIANCE', to: 'APPROVED', approvedAs: 'COMPLIANCE', actor: NO_FACTS, shape: both }))).toEqual(['COMPLIANCE:DONE:Compliance']);
  });
  it('a department manager approving early leaves the line manager stage not applicable, unless it is the same person', () => {
    const o = { from: 'PENDING_LINE_MANAGER' as const, to: 'PENDING_COMPLIANCE' as const, approvedAs: 'DEPARTMENT_MANAGER' as const, shape: both };
    expect(brief(stageCredits({ ...o, actor: DM }))).toEqual(['LINE_MANAGER:NOT_APPLICABLE:', 'DEPARTMENT_MANAGER:DONE:Department Manager']);
    expect(brief(stageCredits({ ...o, actor: LMDM }))).toEqual(['LINE_MANAGER:DONE:Line Manager', 'DEPARTMENT_MANAGER:DONE:Department Manager']);
    expect(brief(stageCredits({ ...o, actor: NO_FACTS }))).toEqual(['LINE_MANAGER:NOT_APPLICABLE:', 'DEPARTMENT_MANAGER:DONE:Administrator']);
  });
  it('an administrator submitting never becomes a manager on paper', () => {
    expect(brief(stageCredits({ from: null, to: 'PENDING_COMPLIANCE', approvedAs: null, actor: NO_FACTS, shape: both }))).toEqual(['LINE_MANAGER:NOT_APPLICABLE:', 'DEPARTMENT_MANAGER:NOT_APPLICABLE:']);
  });
  it('an employee submitting passes only the stages that do not exist', () => {
    expect(stageCredits({ from: null, to: 'PENDING_LINE_MANAGER', approvedAs: null, actor: NO_FACTS, shape: both })).toEqual([]);
    expect(brief(stageCredits({ from: null, to: 'PENDING_DEPARTMENT_MANAGER', approvedAs: null, actor: NO_FACTS, shape: { hasLineManager: false, hasDepartmentManager: true } }))).toEqual(['LINE_MANAGER:NOT_APPLICABLE:']);
  });
  it('names the role a person really has', () => {
    expect(reviewerRole('DEPARTMENT_MANAGER', DM)).toBe('Department Manager');
    expect(reviewerRole('LINE_MANAGER', LM)).toBe('Line Manager');
    expect(reviewerRole('DEPARTMENT_MANAGER', NO_FACTS)).toBe('Administrator');
    expect(reviewerRole('COMPLIANCE', DM)).toBe('Compliance');
    expect(submitterRole(true, NO_FACTS, true)).toBe('Employee');
    expect(submitterRole(false, NO_FACTS, true)).toBe('Administrator');
  });
});

describe('editing', () => {
  const month = { editable: false, reason: 'This submission month is closed.' };
  const who = (over: any) => ({ isOwner: false, isAdmin: false, facts: NO_FACTS, authority: { levels: [] as any[] }, shape: both, ...over });
  const open = { stage: 'PENDING_LINE_MANAGER', submissionStatus: 'REJECTED' };
  it('an open KPI belongs to the employee and their managers, even in a closed month', () => {
    expect(editRefusal(who({ isOwner: true }), open, 'K', month)).toBeNull();
    expect(editRefusal(who({ facts: LM, authority: { levels: ['LINE_MANAGER'] } }), open, 'K', month)).toBeNull();
    expect(editRefusal(who({ facts: DM, authority: { levels: ['DEPARTMENT_MANAGER'] } }), open, 'K', month)).toBeNull();
    expect(editRefusal(who({ authority: { levels: ['COMPLIANCE'] } }), open, 'K', month)?.status).toBe(403);
    expect(mayWorkOnOpenKpi(false, NO_FACTS, false)).toBe(false);
  });
  it('approved results stay locked, others follow the stage they are at', () => {
    const ok = { editable: true, reason: null };
    expect(editRefusal(who({ isOwner: true }), { stage: 'APPROVED', submissionStatus: 'LOCKED' }, 'K', ok)?.status).toBe(409);
    expect(editRefusal(who({ facts: DM, authority: { levels: ['DEPARTMENT_MANAGER'] } }), { stage: 'APPROVED', submissionStatus: 'LOCKED' }, 'K', ok)?.status).toBe(409);
    expect(editRefusal(who({ facts: LM, authority: { levels: ['LINE_MANAGER'] } }), { stage: 'PENDING_COMPLIANCE', submissionStatus: 'SUBMITTED' }, 'K', ok)?.status).toBe(403);
    expect(editRefusal(who({ isOwner: true }), { stage: 'PENDING_LINE_MANAGER', submissionStatus: 'SUBMITTED' }, 'K', ok)).toBeNull();
    expect(editRefusal(who({ isOwner: true }), { stage: 'PENDING_DEPARTMENT_MANAGER', submissionStatus: 'SUBMITTED' }, 'K', ok)?.status).toBe(409);
    expect(editRefusal(who({ isOwner: true }), { stage: 'PENDING_LINE_MANAGER', submissionStatus: 'SUBMITTED' }, 'K', month)?.message).toMatch(/closed/);
  });
  it('never moves a KPI back', () => {
    expect(stageAfterEdit('PENDING_COMPLIANCE', NO_FACTS, both)).toBe('PENDING_COMPLIANCE');
    expect(stageAfterEdit('PENDING_COMPLIANCE', LMDM, both)).toBe('PENDING_COMPLIANCE');
    expect(stageAfterEdit('PENDING_LINE_MANAGER', LM, both)).toBe('PENDING_DEPARTMENT_MANAGER');
    expect(stageAfterEdit('PENDING_LINE_MANAGER', LM, { hasLineManager: true, hasDepartmentManager: false })).toBe('PENDING_COMPLIANCE');
    expect(stageAfterEdit('PENDING_LINE_MANAGER', DM, both)).toBe('PENDING_COMPLIANCE');
    expect(stageAfterEdit('PENDING_LINE_MANAGER', NO_FACTS, both)).toBe('PENDING_LINE_MANAGER');
  });
});

describe('reading the record', () => {
  const rows = [
    row({ stage: 'SUBMISSION', userName: 'Emp', actionDate: '2026-12-01' }),
    row({ stage: 'LINE_MANAGER', userName: 'Line', actionDate: '2026-12-02' }),
    row({ stage: 'DEPARTMENT_MANAGER', userName: 'Dept', actionDate: '2026-12-03' }),
    row({ stage: 'COMPLIANCE', userName: 'Comp', actionDate: '2026-12-04' }),
  ];
  it('keeps every earlier date after final approval', () => {
    const v = buildKpiStages({ stage: 'APPROVED', submissionStatus: 'LOCKED', cycle: 1 }, both, rows);
    expect(v.map((s) => `${s.status}:${s.name}:${s.date}`)).toEqual([
      'DONE:Emp:2026-12-01', 'DONE:Line:2026-12-02', 'DONE:Dept:2026-12-03', 'DONE:Comp:2026-12-04', 'CURRENT:null:null',
    ]);
  });
  it('an open KPI shows no dates of its closed cycle, but the history does', () => {
    const v = buildKpiStages({ stage: 'PENDING_LINE_MANAGER', submissionStatus: 'REJECTED', cycle: 2 }, both, rows);
    expect(v.map((s) => s.status)).toEqual(['CURRENT', 'WAITING', 'WAITING', 'WAITING', 'WAITING']);
    expect(v.every((s) => s.date === null)).toBe(true);
    const h = buildKpiHistory([...rows, row({ cycle: 2, userName: 'Emp', actionDate: '2026-12-10' })], 2);
    expect(h.map((c) => [c.cycle, c.current, c.lines.length])).toEqual([[2, true, 1], [1, false, 4]]);
  });
  it('never invents a missing step', () => {
    const v = buildKpiStages({ stage: 'PENDING_COMPLIANCE', submissionStatus: 'SUBMITTED', cycle: 1 }, { hasLineManager: false, hasDepartmentManager: true }, [], { name: 'Emp', date: '2026-12-01', onBehalf: false });
    expect(v.map((s) => s.status)).toEqual(['DONE', 'NOT_APPLICABLE', 'NOT_RECORDED', 'CURRENT', 'WAITING']);
    expect(v[2].date).toBeNull();
  });
});

describe('steps from before the record existed', () => {
  const sub = { id: 's1', createdAt: new Date('2026-12-01T08:00:00Z') };
  const ev = (action: string, stage: string, day: string, name: string, facts: ActorFacts = NO_FACTS, over: Partial<OldEvent> & { isOwner?: boolean; isAdmin?: boolean } = {}): OldEvent => ({
    id: `e${++n}`, action, stage, kpiSubmissionId: over.kpiSubmissionId ?? null, comment: over.comment ?? '', createdAt: new Date(`${day}T09:00:00Z`),
    actor: { name, isOwner: over.isOwner ?? false, isAdmin: over.isAdmin ?? false, facts },
  });
  const view = (state: any, events: OldEvent[], own: TrailRow[] = []) => {
    const j = joinRecord(state, replayOldEvents(sub, 'KPI1', both, events), own);
    return { ...j, stages: buildKpiStages({ ...state, cycle: j.cycle }, both, j.rows).map((s) => `${s.status}:${s.name ?? ''}:${s.date ?? ''}`) };
  };
  it('brings back a manager date that a later Update had wiped', () => {
    const v = view({ stage: 'APPROVED', submissionStatus: 'LOCKED', cycle: 1 }, [
      ev('SUBMITTED', 'PENDING_LINE_MANAGER', '2026-12-02', 'Emp', NO_FACTS, { isOwner: true }),
      ev('APPROVED', 'PENDING_COMPLIANCE', '2026-12-08', 'Dept', DM, { kpiSubmissionId: 's1' }),
      ev('VALUES_EDITED', 'PENDING_COMPLIANCE', '2026-12-23', 'Super', NO_FACTS, { isAdmin: true }),
      ev('APPROVED', 'APPROVED', '2026-12-23', 'Super', NO_FACTS, { kpiSubmissionId: 's1' }),
    ]);
    expect(v.stages).toEqual(['DONE:Emp:2026-12-02', 'NOT_APPLICABLE::', 'DONE:Dept:2026-12-08', 'DONE:Super:2026-12-23', 'CURRENT::']);
  });
  it('a second approval after an update is the one that counts, the first stays in the history', () => {
    const v = view({ stage: 'PENDING_COMPLIANCE', submissionStatus: 'UPDATED', cycle: 1 }, [
      ev('SUBMITTED', 'PENDING_LINE_MANAGER', '2026-12-02', 'Emp', NO_FACTS, { isOwner: true }),
      ev('APPROVED', 'PENDING_COMPLIANCE', '2026-12-05', 'Dept', DM, { kpiSubmissionId: 's1' }),
      ev('VALUES_EDITED', 'PENDING_DEPARTMENT_MANAGER', '2026-12-06', 'Line', LM, { comment: 'Changed: KPI1: 5 -> 6.5; KPI12: 1 -> 2. Justification: typo' }),
      ev('APPROVED', 'PENDING_COMPLIANCE', '2026-12-07', 'Dept', DM, { kpiSubmissionId: 's1' }),
    ]);
    expect(v.stages[2]).toBe('DONE:Dept:2026-12-07');
    expect(v.rows.filter((r) => r.stage === 'DEPARTMENT_MANAGER').map((r) => !!r.supersededOn)).toEqual([true, false]);
    expect(v.rows.find((r) => r.kind === 'EDIT')).toMatchObject({ previousValue: 5, newValue: 6.5, comment: 'typo', userName: 'Line' });
  });
  it('an old rejection starts a new cycle, an old return by Compliance does not', () => {
    const rejected = view({ stage: 'PENDING_LINE_MANAGER', submissionStatus: 'UPDATED', cycle: 1 }, [
      ev('SUBMITTED', 'PENDING_LINE_MANAGER', '2026-12-02', 'Emp', NO_FACTS, { isOwner: true }),
      ev('REJECTED', 'PENDING_LINE_MANAGER', '2026-12-03', 'Line', LM, { kpiSubmissionId: 's1', comment: 'wrong file' }),
      ev('VALUES_EDITED', 'PENDING_LINE_MANAGER', '2026-12-04', 'Emp', NO_FACTS, { isOwner: true }),
    ]);
    expect(rejected.cycle).toBe(2);
    expect(rejected.stages.slice(0, 2)).toEqual(['DONE:Emp:2026-12-04', 'CURRENT::']);
    const returned = view({ stage: 'PENDING_DEPARTMENT_MANAGER', submissionStatus: 'REOPENED', cycle: 1 }, [
      ev('SUBMITTED', 'PENDING_LINE_MANAGER', '2026-12-02', 'Emp', NO_FACTS, { isOwner: true }),
      ev('APPROVED', 'PENDING_COMPLIANCE', '2026-12-05', 'Dept', DM, { kpiSubmissionId: 's1' }),
      ev('RETURNED', 'PENDING_DEPARTMENT_MANAGER', '2026-12-06', 'Comp', NO_FACTS, { kpiSubmissionId: 's1', comment: 'check' }),
    ]);
    expect(returned.cycle).toBe(1);
    expect(returned.stages).toEqual(['DONE:Emp:2026-12-02', 'NOT_APPLICABLE::', 'CURRENT::', 'WAITING::', 'WAITING::']);
  });
  it('continues into the new record and restarts cleanly after a rejection there', () => {
    const events = [
      ev('SUBMITTED', 'PENDING_LINE_MANAGER', '2026-12-02', 'Emp', NO_FACTS, { isOwner: true }),
      ev('APPROVED', 'PENDING_COMPLIANCE', '2026-12-05', 'Dept', DM, { kpiSubmissionId: 's1' }),
    ];
    const approved = view({ stage: 'APPROVED', submissionStatus: 'LOCKED', cycle: 1 }, events, [row({ stage: 'COMPLIANCE', userName: 'Comp', actionDate: '2026-12-24' })]);
    expect(approved.stages).toEqual(['DONE:Emp:2026-12-02', 'NOT_APPLICABLE::', 'DONE:Dept:2026-12-05', 'DONE:Comp:2026-12-24', 'CURRENT::']);
    const open = view({ stage: 'PENDING_LINE_MANAGER', submissionStatus: 'REJECTED', cycle: 2 }, events, [row({ kind: 'REJECTION', stage: 'COMPLIANCE' })]);
    expect(open.stages).toEqual(['CURRENT::', 'WAITING::', 'WAITING::', 'WAITING::', 'WAITING::']);
    expect(open.rows.filter((r) => r.kind === 'STAGE' && !r.supersededOn && r.cycle === 1)).toHaveLength(3);
  });
  it('shows the department stage an administrator signed for a department manager themself', () => {
    const own = { hasLineManager: false, hasDepartmentManager: false };
    const old = replayOldEvents(sub, 'KPI1', own, [
      ev('SUBMITTED', 'PENDING_DEPARTMENT_MANAGER', '2026-12-02', 'Head', NO_FACTS, { isOwner: true }),
      ev('APPROVED', 'PENDING_COMPLIANCE', '2026-12-05', 'Super', NO_FACTS, { isAdmin: true }),
      ev('APPROVED', 'APPROVED', '2026-12-06', 'Super', NO_FACTS, { isAdmin: true }),
    ]);
    const v = buildKpiStages({ stage: 'APPROVED', submissionStatus: 'LOCKED', cycle: 1 }, own, old.rows);
    expect(v.map((s) => `${s.status}:${s.name ?? ''}:${s.date ?? ''}`)).toEqual(['DONE:Head:2026-12-02', 'NOT_APPLICABLE::', 'DONE:Super:2026-12-05', 'DONE:Super:2026-12-06', 'CURRENT::']);
    const direct = replayOldEvents(sub, 'KPI1', own, [
      ev('SUBMITTED', 'PENDING_COMPLIANCE', '2026-12-02', 'Head', NO_FACTS, { isOwner: true, isAdmin: true }),
      ev('APPROVED', 'PENDING_COMPLIANCE', '2026-12-05', 'Super', NO_FACTS, { isAdmin: true, kpiSubmissionId: 's1' }),
    ]);
    expect(buildKpiStages({ stage: 'PENDING_COMPLIANCE', submissionStatus: 'SUBMITTED', cycle: 1 }, own, direct.rows)[2]).toMatchObject({ status: 'DONE', name: 'Super', date: '2026-12-05' });
  });
  it('ignores a month submitted before this KPI existed', () => {
    const v = replayOldEvents(sub, 'KPI1', both, [ev('SUBMITTED', 'PENDING_LINE_MANAGER', '2026-11-20', 'Emp', NO_FACTS, { isOwner: true })]);
    expect(v.rows).toEqual([]);
  });
});
