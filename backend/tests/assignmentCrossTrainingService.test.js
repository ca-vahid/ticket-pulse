import { jest } from '@jest/globals';

/**
 * Cross-training — the service (QA 12-15 item 2): settings in app_settings,
 * the pipeline step (Shadow records, Live picks or suggests), the cadence read
 * back from earlier runs, leave / shift / hand-back, end conditions, the
 * report and the progress view. Invented people: Nora Vance and Ravi Holt
 * (learners), Omar Quill (the expert the share rule picks).
 */
const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: { findUnique: jest.fn(), findMany: jest.fn() },
  technician: { findMany: jest.fn() },
  technicianCompetency: { findMany: jest.fn() },
  technicianLeave: { findMany: jest.fn() },
  ticketAssignmentEpisode: { findMany: jest.fn() },
  competencyCategory: { findMany: jest.fn(), findFirst: jest.fn() },
  ticketHandBack: { findFirst: jest.fn() },
  assignmentConfig: { findUnique: jest.fn() },
  $queryRaw: jest.fn(),
};
const store = new Map();
const settingsRepositoryMock = {
  get: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
  set: jest.fn(async (key, value) => { store.set(key, value); }),
};
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsRepositoryMock }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: { listStatuses: jest.fn(async () => []) } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));

const { default: ct, settingsKey } = await import('../src/services/assignmentCrossTraining/crossTrainingService.js');

const WS = 5;
const NOW = new Date('2026-12-15T18:00:00Z'); // Tuesday 10:00 Pacific
const NORA = 11; const RAVI = 12; const OMAR = 20;
const PEOPLE = [
  { id: NORA, name: 'Nora Vance', isActive: true, timezone: 'America/Vancouver', workStartTime: '08:00', workEndTime: '16:30' },
  { id: RAVI, name: 'Ravi Holt', isActive: true, timezone: 'America/Vancouver', workStartTime: '08:00', workEndTime: '16:30' },
];
const RULE = {
  id: 'r1', name: 'Vendor invoices', mode: 'shadow', categoryIds: [10],
  learners: [{ techId: NORA, since: '2026-12-01T08:00:00Z' }, { techId: RAVI, since: '2026-12-01T08:00:00Z' }],
  maxLevel: 'basic', oneInEvery: 1, perWeek: 3, expertsStepBack: false, end: { kind: 'level', level: 'intermediate', count: 10, date: null },
};
const saveRule = (over = {}) => store.set(settingsKey(WS), JSON.stringify({ v: 1, seq: 1, rules: [{ ...RULE, ...over }] }));
const REC = {
  internalCategoryId: 10, internalSubcategoryId: null, requiredLevel: 'basic', requiredLevelReason: 'A standard vendor invoice.', assessedPriority: 'Medium',
  recommendations: [
    { rank: 1, techId: OMAR, techName: 'Omar Quill', score: 0.92, reasoning: 'Does these every day.' },
    { rank: 2, techId: 21, techName: 'Ada Brook', score: 0.8 },
  ],
};
const PICK = { techId: OMAR, techName: 'Omar Quill', source: 'share' };
const guard = (extra = {}) => ct.guard({
  workspaceId: WS, ticketId: 501, runId: 900, decision: 'pending_review', recommendation: REC, pick: PICK, aiPick: { techId: OMAR, techName: 'Omar Quill' }, dryRun: false, now: NOW, ...extra,
});
const cadenceRows = (rows) => prismaMock.$queryRaw.mockResolvedValueOnce(rows);

beforeEach(() => {
  jest.clearAllMocks();
  store.clear();
  ct._reset();
  prismaMock.workspace.findUnique.mockResolvedValue({ defaultTimezone: 'America/Vancouver' });
  prismaMock.ticket.findUnique.mockResolvedValue({ id: 501, internalCategoryId: 10, internalSubcategoryId: null, priority: 2, assessedPriorityId: null });
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.technician.findMany.mockResolvedValue(PEOPLE);
  prismaMock.technicianCompetency.findMany.mockResolvedValue([]);
  prismaMock.technicianLeave.findMany.mockResolvedValue([]);
  prismaMock.ticketAssignmentEpisode.findMany.mockResolvedValue([]);
  prismaMock.competencyCategory.findFirst.mockResolvedValue({ id: 10, name: 'Vendor Invoices' });
  // Vendor Invoices (10) has one subcategory, Approvals (101).
  prismaMock.competencyCategory.findMany.mockImplementation(async ({ where } = {}) => (where?.parentId
    ? [{ id: 101 }]
    : [{ id: 10, name: 'Vendor Invoices', parentId: null }, { id: 101, name: 'Approvals', parentId: 10 }]));
  prismaMock.ticketHandBack.findFirst.mockResolvedValue(null);
  prismaMock.assignmentConfig.findUnique.mockResolvedValue(null);
  prismaMock.$queryRaw.mockResolvedValue([]);
});

describe('off', () => {
  test('nothing saved: null, and nothing at all is read', async () => {
    expect(await guard()).toBeNull();
    expect(await ct.isActive(WS)).toBe(false);
    expect(prismaMock.ticket.findUnique).not.toHaveBeenCalled();
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
    expect(prismaMock.technician.findMany).not.toHaveBeenCalled();
  });

  test('every rule off: the same — null, nothing read', async () => {
    saveRule({ mode: 'off' });
    expect(await guard()).toBeNull();
    expect(await ct.isActive(WS)).toBe(false);
    expect(prismaMock.ticket.findUnique).not.toHaveBeenCalled();
  });

  test('settings that cannot be read are off', async () => {
    settingsRepositoryMock.get.mockRejectedValueOnce(new Error('db down'));
    expect(await guard()).toBeNull();
  });

  test('a ticket outside the rule’s categories: null', async () => {
    saveRule();
    expect(await guard({ recommendation: { ...REC, internalCategoryId: 77 } })).toBeNull();
  });

  test('coverage: only categories a Shadow/Live rule covers (that is when the level is asked)', async () => {
    expect(await ct.coversTicket(WS, 501)).toBe(false);
    expect(prismaMock.ticket.findUnique).not.toHaveBeenCalled();
    saveRule();
    ct._reset(); // the settings cache (a save through the service clears it)
    expect(await ct.coversCategory(WS, { categoryId: 10, subcategoryId: 101 })).toBe(true);
    expect(await ct.coversCategory(WS, { categoryId: 77 })).toBe(false);
    expect(await ct.coversTicket(WS, 501)).toBe(true);
    prismaMock.ticket.findUnique.mockResolvedValue({ internalCategoryId: null, internalSubcategoryId: null });
    expect(await ct.coversTicket(WS, 501)).toBe(false);
  });

  test('integration sandboxes never', async () => {
    saveRule();
    expect(await guard({ workspaceId: 7 })).toBeNull();
    expect(await ct.isActive(7)).toBe(false);
  });
});

describe('Shadow', () => {
  test('the first ticket: Nora has no skill and would get it; nothing changes', async () => {
    saveRule();
    const out = await guard();
    expect(out).toMatchObject({ mode: 'shadow', applied: false, techId: null });
    expect(out.recommendations).toBeUndefined();
    expect(out.record).toMatchObject({
      mode: 'shadow', applied: false, outcome: 'trained', requiredLevel: 'basic', ruleId: 'r1',
      pick: { techId: NORA, name: 'Nora Vance' }, from: { techId: OMAR, source: 'share' }, category: { id: 10, name: 'Vendor Invoices' },
    });
    expect(out.record.sentence).toBe('Shadow: would go to Nora Vance. Cross-training: Nora Vance is learning Vendor Invoices. This request needs basic; Nora Vance has no skill here yet (0 tickets closed here), training ticket 1 of 3 this week.');
    expect(out.step).toMatchObject({ stepName: 'cross_training', output: { kind: 'cross_training', mode: 'shadow', applied: false, toTechId: NORA } });
    expect(await ct.isActive(WS)).toBe(true);
  });

  test.each(['advanced', 'expert'])('a request judged %s: recorded, no learner is even looked at', async (level) => {
    saveRule({ maxLevel: 'intermediate', expertsStepBack: true });
    const out = await guard({ recommendation: { ...REC, requiredLevel: level } });
    expect(out.record).toMatchObject({ outcome: 'not_routine', pick: null, eligible: false });
    expect(prismaMock.technician.findMany).not.toHaveBeenCalled();
  });

  test('Urgent or High, as the urgent rule reads it: recorded as left alone', async () => {
    saveRule();
    expect((await guard({ assessedPriorityId: 4 })).record.outcome).toBe('priority');
    expect((await guard({ assessedPriorityId: 3 })).record.outcome).toBe('priority');
    expect((await guard({ assessedPriorityId: 2 })).record.outcome).toBe('trained');
  });

  test('priority assessment off, the ticket Urgent, the AI saying Medium: no learner', async () => {
    saveRule();
    prismaMock.ticket.findUnique.mockResolvedValue({ id: 501, internalCategoryId: 10, internalSubcategoryId: null, priority: 4, assessedPriorityId: null });
    // The pipeline passes no assessed priority when assessment is off; the AI's "Medium" is never read.
    const out = await guard({ assessedPriorityId: null, recommendation: { ...REC, assessedPriority: 'Medium' } });
    expect(out.record).toMatchObject({ outcome: 'priority', pick: null, priorityId: 4 });
  });

  test('the ticket’s own priority High beats an assessed Medium', async () => {
    saveRule();
    prismaMock.ticket.findUnique.mockResolvedValue({ id: 501, internalCategoryId: 10, internalSubcategoryId: null, priority: 3, assessedPriorityId: null });
    expect((await guard({ assessedPriorityId: 2 })).record.outcome).toBe('priority');
  });

  test('locked by an earlier rule: a record only', async () => {
    saveRule();
    const out = await guard({ lockedBy: 'urgent response rule' });
    expect(out).toMatchObject({ applied: false, techId: null, step: null, reserved: false });
    expect(out.record).toMatchObject({ outcome: 'yielded', pick: null });
  });

  test('an escalation in the ticket’s hand-backs: yielded, even with no escalation guard on the run', async () => {
    saveRule({ mode: 'live' });
    prismaMock.ticketHandBack.findFirst.mockResolvedValue({ id: 77 });
    const out = await guard();
    expect(out).toMatchObject({ applied: false, techId: null });
    expect(out.record).toMatchObject({ outcome: 'yielded', sentence: 'Left as the escalation rule chose.' });
    expect(prismaMock.ticketHandBack.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { ticketId: 501, reasonCode: 'escalate' } }));
  });

  test('hand-backs that cannot be read count as an escalation (fail closed)', async () => {
    saveRule({ mode: 'live' });
    prismaMock.ticketHandBack.findFirst.mockRejectedValue(new Error('timeout'));
    expect((await guard()).record).toMatchObject({
      outcome: 'yielded', pick: null, sentence: 'Couldn’t read the ticket’s hand-back history; left with the usual pick.',
    });
  });
});

describe('Live', () => {
  test('suggest-only (PA): Nora is suggested first with the reason, the share pick second', async () => {
    saveRule({ mode: 'live' });
    const out = await guard();
    expect(out).toMatchObject({ mode: 'live', applied: true, techId: NORA, techName: 'Nora Vance' });
    expect(out.recommendations.map((r) => r.techId)).toEqual([NORA, OMAR, 21]);
    expect(out.recommendations[0].reasoning).toMatch(/^Cross-training: Nora Vance is learning Vendor Invoices\./);
  });

  test('auto-assign: the learner, no promoted list', async () => {
    saveRule({ mode: 'live' });
    const out = await guard({ decision: 'auto_assigned' });
    expect(out).toMatchObject({ applied: true, techId: NORA });
    expect(out.recommendations).toBeUndefined();
  });

  test('a pipeline in dry-run mode behaves as Shadow', async () => {
    saveRule({ mode: 'live' });
    const out = await guard({ decision: 'auto_assigned', dryRun: true });
    expect(out).toMatchObject({ mode: 'shadow', applied: false, techId: null });
  });
});

describe('who can take it', () => {
  test('Nora on leave today: Ravi', async () => {
    saveRule();
    prismaMock.technicianLeave.findMany.mockResolvedValue([{ technicianId: NORA, leaveDate: new Date('2026-12-15T00:00:00Z'), category: 'VACATION', status: 'APPROVED', isFullDay: true }]);
    const out = await guard();
    expect(out.record.pick.techId).toBe(RAVI);
    expect(out.record.learners.find((l) => l.techId === NORA).out).toBe('on leave');
  });

  test('outside working hours: nobody, the pick stands', async () => {
    saveRule();
    prismaMock.technician.findMany.mockResolvedValue(PEOPLE.map((p) => ({ ...p, timezone: 'Europe/London' })));
    const out = await guard();
    expect(out.record).toMatchObject({ outcome: 'no_learner', pick: null });
    expect(out.record.learners.every((l) => l.out === 'outside working hours')).toBe(true);
  });

  test('a leave that cannot be read: nothing is done (never "nobody is away")', async () => {
    saveRule({ mode: 'live' });
    prismaMock.technicianLeave.findMany.mockRejectedValue(new Error('timeout'));
    expect(await guard()).toBeNull();
  });

  test('a learner who handed this ticket back is skipped', async () => {
    saveRule();
    prismaMock.ticketAssignmentEpisode.findMany.mockImplementation(async ({ where }) => (where.endMethod === 'rejected' ? [{ technicianId: NORA }] : []));
    expect((await guard()).record.pick.techId).toBe(RAVI);
  });

  test('end condition: Nora reached intermediate, so Ravi', async () => {
    saveRule();
    prismaMock.technicianCompetency.findMany.mockResolvedValue([{ technicianId: NORA, competencyCategoryId: 10, proficiencyLevel: 'intermediate' }]);
    const out = await guard();
    expect(out.record.pick.techId).toBe(RAVI);
    expect(out.record.learners.find((l) => l.techId === NORA).out).toBe('finished: reached intermediate');
  });

  test('end condition: closed tickets while learning (only those after she started count)', async () => {
    saveRule({ end: { kind: 'closed', count: 2 } });
    prismaMock.ticket.findMany.mockResolvedValue([
      { id: 1, assignedTechId: NORA, internalCategoryId: 10, closedAt: new Date('2026-12-05T18:00:00Z') },
      { id: 2, assignedTechId: NORA, internalCategoryId: 10, closedAt: new Date('2026-12-08T18:00:00Z') },
      { id: 3, assignedTechId: RAVI, internalCategoryId: 10, closedAt: new Date('2026-11-20T18:00:00Z') },
      { id: 4, assignedTechId: RAVI, internalCategoryId: 10, closedAt: new Date('2026-11-21T18:00:00Z') },
    ]);
    const out = await guard();
    expect(out.record.pick.techId).toBe(RAVI);
    expect(out.record.learners.find((l) => l.techId === NORA)).toMatchObject({ closedWhileLearning: 2, out: 'finished: closed 2 while learning' });
    expect(out.record.learners.find((l) => l.techId === RAVI)).toMatchObject({ closedWhileLearning: 0, closed: 2 });
  });

  test('one definition of "reached": the rule names the top category, Nora is intermediate in its subcategory — finished', async () => {
    saveRule();
    prismaMock.technicianCompetency.findMany.mockResolvedValue([{ technicianId: NORA, competencyCategoryId: 101, proficiencyLevel: 'intermediate' }]);
    // A ticket in the top category, with no subcategory: the learner's best subcategory row still counts.
    const out = await guard();
    expect(out.record.pick.techId).toBe(RAVI);
    expect(out.record.learners.find((l) => l.techId === NORA)).toMatchObject({ level: 'intermediate', out: 'finished: reached intermediate' });
    expect(prismaMock.technicianCompetency.findMany.mock.calls[0][0].where.competencyCategoryId).toEqual({ in: [10, 101] });
  });

  test('closed tickets that cannot be read: a closed-count end fails closed (nobody), logged', async () => {
    saveRule({ end: { kind: 'closed', count: 5 } });
    prismaMock.ticket.findMany.mockRejectedValue(new Error('timeout'));
    const out = await guard();
    expect(out.record).toMatchObject({ outcome: 'no_learner', pick: null });
    expect(out.record.learners.every((l) => l.out === 'closed tickets could not be read')).toBe(true);
    expect(loggerMock.warn).toHaveBeenCalledWith('Cross-training: closed tickets could not be read', expect.any(Object));
  });

  test('…while a level end does not depend on them', async () => {
    saveRule();
    prismaMock.ticket.findMany.mockRejectedValue(new Error('timeout'));
    expect((await guard()).record.outcome).toBe('trained');
  });

  test('end condition: a date that passed', async () => {
    saveRule({ end: { kind: 'date', date: '2026-12-14' } });
    expect((await guard()).record.outcome).toBe('no_learner');
  });
});

describe('how often and whose turn', () => {
  test('rotation from this week’s records: Nora had one, so Ravi', async () => {
    saveRule();
    cadenceRows([{ ticketId: 400, at: new Date('2026-12-14T18:00:00Z'), outcome: 'trained', mode: 'shadow', techId: String(NORA) }]);
    expect((await guard()).record.pick.techId).toBe(RAVI);
  });

  test('records of the other mode do not count', async () => {
    saveRule();
    cadenceRows([{ ticketId: 400, at: new Date('2026-12-14T18:00:00Z'), outcome: 'trained', mode: 'live', techId: String(NORA) }]);
    expect((await guard()).record.pick.techId).toBe(NORA);
  });

  test('two tickets in a row in this process: one each (the ledger)', async () => {
    saveRule();
    const a = await guard({ ticketId: 501 });
    const b = await guard({ ticketId: 502 });
    expect([a.record.pick.techId, b.record.pick.techId]).toEqual([NORA, RAVI]);
  });

  test('1 in 3: after a training ticket, the next routine one is not a turn', async () => {
    saveRule({ oneInEvery: 3 });
    cadenceRows([{ ticketId: 400, at: new Date('2026-12-14T18:00:00Z'), outcome: 'trained', mode: 'shadow', techId: String(NORA) }]);
    const out = await guard();
    expect(out.record).toMatchObject({ outcome: 'not_turn', pick: null, cadence: { eligibleSeen: 1, trained: 1, oneInEvery: 3 } });
  });

  test('a ticket whose pick already was a learner uses no turn and no budget', async () => {
    saveRule({ oneInEvery: 3 });
    cadenceRows([{ ticketId: 400, at: new Date('2026-12-14T18:00:00Z'), outcome: 'kept_learner', mode: 'shadow', techId: String(NORA) }]);
    const out = await guard();
    expect(out.record).toMatchObject({ outcome: 'trained', pick: { techId: NORA }, cadence: { eligibleSeen: 0, trained: 0 } });
    const kept = await guard({ ticketId: 502, pick: { techId: RAVI, techName: 'Ravi Holt', source: 'ai' } });
    expect(kept).toMatchObject({ reserved: false });
    expect(kept.record).toMatchObject({ outcome: 'kept_learner', pick: { techId: RAVI } });
  });

  test('Live: a suggestion the confirmer overrode is no turn; a held or a fresh undecided one is', async () => {
    saveRule({ mode: 'live', learners: [{ techId: NORA, since: '2026-12-01T08:00:00Z' }], perWeek: 2, expertsStepBack: true });
    const turn = (ticketId, holderId, at = '2026-12-15T15:00:00Z') => ({ ticketId, at: new Date(at), outcome: 'trained', mode: 'live', techId: String(NORA), holderId });
    // Overridden twice (Omar holds them): Nora still has both turns this week.
    cadenceRows([turn(401, OMAR), turn(402, OMAR)]);
    const free = await guard();
    expect(free.record).toMatchObject({ outcome: 'trained', cadence: { trained: 0 } });
    ct._reset();
    // One she holds, one nobody holds yet (suggested an hour ago): limit reached.
    cadenceRows([turn(401, NORA), turn(402, null, '2026-12-15T17:00:00Z')]);
    const full = await guard();
    expect(full.record.outcome).toBe('no_learner');
    expect(full.record.learners[0].out).toBe('had 2 of 2 this week');
    ct._reset();
    // An undecided one from Monday morning (over a day old) no longer holds a turn.
    cadenceRows([turn(401, NORA), turn(402, null, '2026-12-14T08:00:00Z')]);
    expect((await guard()).record.outcome).toBe('trained');
  });

  test('forget(): a decision whose run was not saved is taken back', async () => {
    saveRule({ learners: [{ techId: NORA, since: '2026-12-01T08:00:00Z' }], perWeek: 1, expertsStepBack: true });
    const a = await guard({ ticketId: 501 });
    expect(a.reserved).toBe(true);
    ct.forget(WS, 501);
    expect((await guard({ ticketId: 502 })).record.pick.techId).toBe(NORA);
  });

  test('the weekly limit per learner', async () => {
    saveRule({ perWeek: 1, learners: [{ techId: NORA, since: '2026-12-01T08:00:00Z' }] });
    cadenceRows([{ ticketId: 400, at: new Date('2026-12-14T18:00:00Z'), outcome: 'trained', mode: 'shadow', techId: String(NORA) }]);
    const out = await guard();
    expect(out.record.outcome).toBe('no_learner');
    expect(out.record.learners[0].out).toBe('had 1 of 1 this week');
  });
});

describe('settings', () => {
  test('a save checks the learners and categories against the workspace', async () => {
    prismaMock.technician.findMany.mockResolvedValue([{ id: NORA, name: 'Nora Vance' }]);
    const bad = await ct.saveSettings(WS, { rule: { mode: 'shadow', categoryIds: [10], learners: [{ techId: 999 }] } }, { by: 'Admin', now: NOW });
    expect(bad.errors.join(' ')).toMatch(/not an active member/);
    const good = await ct.saveSettings(WS, { rule: { name: 'Invoices', mode: 'shadow', categoryIds: [10], learners: [{ techId: NORA }] } }, { by: 'Admin', now: NOW, expectedUpdatedAt: null });
    expect(good.errors).toEqual([]);
    expect(good.ruleId).toBe('r1');
    expect(good.settings.rules[0]).toMatchObject({ mode: 'shadow', learners: [{ techId: NORA, since: NOW.toISOString() }], enabledSince: NOW.toISOString() });
    expect(JSON.parse(store.get(settingsKey(WS))).rules[0].learners[0].techId).toBe(NORA);
  });

  test('another admin saved in between: a conflict, nothing written', async () => {
    saveRule();
    store.set(settingsKey(WS), JSON.stringify({ ...JSON.parse(store.get(settingsKey(WS))), updatedAt: '2026-12-15T17:00:00.000Z' }));
    const out = await ct.saveSettings(WS, { rule: { id: 'r1', mode: 'off' } }, { expectedUpdatedAt: null });
    expect(out.conflict).toBe(true);
    expect(settingsRepositoryMock.set).not.toHaveBeenCalled();
  });
});

describe('the report and progress', () => {
  test('the report: latest run per ticket, next to who really holds it', async () => {
    saveRule();
    prismaMock.$queryRaw.mockResolvedValueOnce([
      { runId: 3, ticketId: 501, at: new Date('2026-12-15T17:00:00Z'), decision: 'pending_review', crossTraining: { outcome: 'trained', eligible: true, requiredLevel: 'basic', pick: { techId: NORA, name: 'Nora Vance' }, mode: 'shadow' }, subject: 'Invoice 88', origin: 'ticketpulse', nativeNumber: 88, fsId: null, holderId: OMAR },
      { runId: 2, ticketId: 501, at: new Date('2026-12-15T16:00:00Z'), decision: 'pending_review', crossTraining: { outcome: 'no_level' }, subject: 'Invoice 88', origin: 'ticketpulse', nativeNumber: 88, fsId: null, holderId: OMAR },
      { runId: 1, ticketId: 502, at: new Date('2026-12-15T15:00:00Z'), decision: 'pending_review', crossTraining: { outcome: 'not_routine', requiredLevel: 'advanced' }, subject: 'Dispute', origin: 'ticketpulse', nativeNumber: 89, fsId: null, holderId: null },
    ]);
    prismaMock.technician.findMany.mockResolvedValue([{ id: OMAR, name: 'Omar Quill' }]);
    const out = await ct.results(WS, { days: 14, now: NOW });
    expect(out.runs.map((r) => r.runId)).toEqual([3, 1]);
    expect(out.runs[0]).toMatchObject({ ref: 'TP-88', pick: { techId: NORA }, holder: { techId: OMAR, name: 'Omar Quill' } });
    expect(out.tally).toMatchObject({ total: 2, trained: 1, notRoutine: 1, trainingHeld: 0 });
  });

  test('progress: tickets received and closed while learning, weekly, with the skill now', async () => {
    saveRule();
    prismaMock.technician.findMany.mockResolvedValue([{ id: NORA, name: 'Nora Vance', isActive: true }, { id: RAVI, name: 'Ravi Holt', isActive: true }]);
    prismaMock.technicianCompetency.findMany.mockResolvedValue([
      { technicianId: NORA, competencyCategoryId: 10, proficiencyLevel: 'basic', notes: 'Auto-created from closed tickets', createdAt: new Date('2026-12-09T20:00:00Z'), updatedAt: new Date('2026-12-09T20:00:00Z') },
    ]);
    prismaMock.ticket.findMany.mockResolvedValue([
      { id: 1, assignedTechId: NORA, internalCategoryId: 10, closedAt: new Date('2026-12-09T19:00:00Z') },
    ]);
    prismaMock.$queryRaw.mockImplementation(async (sql) => {
      const text = (sql.strings || []).join(' ');
      if (text.includes('ticket_assignment_episodes')) {
        return [
          { techId: NORA, ticketId: 1, at: new Date('2026-12-08T18:00:00Z'), categoryId: 10, subcategoryId: null },
          { techId: NORA, ticketId: 2, at: new Date('2026-12-15T17:00:00Z'), categoryId: 10, subcategoryId: null },
          { techId: NORA, ticketId: 3, at: new Date('2026-11-20T17:00:00Z'), categoryId: 10, subcategoryId: null },
        ];
      }
      return [
        { ticketId: 2, at: new Date('2026-12-15T17:00:00Z'), ruleId: 'r1', mode: 'shadow', outcome: 'trained', techId: String(NORA), holderId: OMAR },
        { ticketId: 4, at: new Date('2026-12-15T17:00:00Z'), ruleId: 'r1', mode: 'shadow', outcome: 'kept_learner', techId: String(NORA), holderId: NORA },
      ];
    });
    const out = await ct.progress(WS, { weeks: 4, now: NOW });
    expect(out.weeks).toEqual(['2026-11-23', '2026-11-30', '2026-12-07', '2026-12-14']);
    const nora = out.rules[0].learners.find((l) => l.techId === NORA);
    expect(nora).toMatchObject({ name: 'Nora Vance', closedWhileLearning: 1, picks: { shadow: 1, live: 0, held: 0 }, finished: false });
    expect(nora.categories[0]).toMatchObject({
      categoryId: 10, name: 'Vendor Invoices', received: 2, closed: 1, finished: null,
      skill: { level: 'basic', auto: true },
    });
    expect(nora.categories[0].weekly).toEqual([
      { week: '2026-11-23', received: 0, closed: 0 },
      { week: '2026-11-30', received: 0, closed: 0 },
      { week: '2026-12-07', received: 1, closed: 1 },
      { week: '2026-12-14', received: 1, closed: 0 },
    ]);
    expect(out.rules[0].learners.map((l) => l.name)).toEqual(['Nora Vance', 'Ravi Holt']);
  });
});
