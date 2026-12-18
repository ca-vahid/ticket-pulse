import { jest } from '@jest/globals';

/**
 * QA 12-17 (Vahid approved): Level match settings `preferLowestLevel` and
 * `scoreWindow`. The case behind it (a 17 Dec IT case, invented names): the AI
 * ranked an off-shift expert first (0.82), an advanced person on shift (0.78),
 * a person whose skill for the exact subcategory is only basic (0.68) and an
 * intermediate on shift (0.60). The request needs intermediate.
 */
const settingsStore = new Map();
const settingsRepositoryMock = {
  get: jest.fn(async (key) => settingsStore.get(key) ?? null),
  set: jest.fn(async (key, value) => { settingsStore.set(key, value); }),
};
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsRepositoryMock }));
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { default: service, settingsKey } = await import('../src/services/assignmentLevelMatch/levelMatchService.js');
const {
  decide, levelNum, normalizeSettings, applyPatch, toStored, SCORE_MARGIN,
} = await import('../src/services/assignmentLevelMatch/rules.js');

const person = (techId, techName, level, { score, today = 0, open = 0, rank = techId, onShift = true, priority = 2, ...rest } = {}) => ({
  techId, techName, rank, score, today, open, onShift,
  skill: level ? { level, num: levelNum(level), priority } : null,
  onLeave: false, rejectedThisTicket: false, routingNote: null, assignableOnly: false, ...rest,
});

// a 17 Dec IT case. "Basic" here is the exact-subcategory skill (the parent category says expert).
const EXPERT_PICK = person(7, 'Ari Novak', 'expert', { score: 0.82, today: 9, open: 15, rank: 1, onShift: false });
const ADVANCED = person(38, 'Mo Reyes', 'advanced', { score: 0.78, today: 9, open: 18, rank: 2 });
const BASIC_SUB = person(42, 'Sam Patel', 'basic', { score: 0.68, today: 4, open: 32, rank: 3 });
const INTERMEDIATE = person(56, 'Lee Chen', 'intermediate', { score: 0.6, today: 6, open: 14, rank: 4 });
const CASE = [EXPERT_PICK, ADVANCED, BASIC_SUB, INTERMEDIATE];
const TODAY_RULE = { requiredLevel: 'intermediate', aiPickId: 7, candidates: CASE };

describe('decide: preferLowestLevel and the score window', () => {
  test('today\'s behaviour (both settings off) keeps the expert, as on the 17 Dec case', () => {
    const out = decide(TODAY_RULE);
    expect(out.outcome).toBe('kept');
    expect(out.techId).toBe(7);
    expect(out.considered.map((c) => c.techId)).toEqual([7, 38]);
    // Why the others were not considered is now on the record.
    expect(out.excluded).toEqual([
      { techId: 42, techName: 'Sam Patel', level: 'basic', score: 0.68, reason: 'below_level' },
      { techId: 56, techName: 'Lee Chen', level: 'intermediate', score: 0.6, reason: 'outside_score_window' },
    ]);
  });

  test('The 17 Dec case with both settings on: the intermediate gets it, and the sentence names the reason', () => {
    const out = decide({ ...TODAY_RULE, preferLowestLevel: true, scoreMargin: 0.25 });
    expect(out).toMatchObject({ outcome: 'moved', techId: 56, techName: 'Lee Chen', moveReason: 'lowest_level' });
    expect(out.sentence).toBe('Needs intermediate: Lee Chen (intermediate, 6 today, 14 open) instead of Ari Novak (expert, 9 today, 15 open) — the lowest qualified level gets it; expert is kept for harder requests.');
    // Never below the needed level: the basic person is out whatever the window.
    expect(out.excluded).toEqual([expect.objectContaining({ techId: 42, reason: 'below_level' })]);
  });

  test('preferLowestLevel off with the wider window: lightest day still wins, as before', () => {
    const out = decide({ ...TODAY_RULE, scoreMargin: 0.25 });
    expect(out).toMatchObject({ outcome: 'moved', techId: 56, moveReason: 'less_skill_needed' });
    // ...and with a lighter day elsewhere, the lighter day wins over the lower level.
    const busy = [EXPERT_PICK, { ...ADVANCED, today: 2 }, BASIC_SUB, INTERMEDIATE];
    expect(decide({ ...TODAY_RULE, candidates: busy, scoreMargin: 0.25 }).techId).toBe(38);
    expect(decide({ ...TODAY_RULE, candidates: busy, scoreMargin: 0.25, preferLowestLevel: true }).techId).toBe(56);
  });

  test('window boundary: 0.60 is outside 0.15 of 0.82 and inside 0.25 (0.57 is the edge)', () => {
    expect(decide({ ...TODAY_RULE, preferLowestLevel: true, scoreMargin: 0.15 }).techId).toBe(38); // advanced is the lowest inside 0.15
    expect(decide({ ...TODAY_RULE, preferLowestLevel: true, scoreMargin: 0.25 }).techId).toBe(56);
    const atEdge = [EXPERT_PICK, ADVANCED, { ...INTERMEDIATE, score: 0.57 }];
    expect(decide({ ...TODAY_RULE, candidates: atEdge, preferLowestLevel: true, scoreMargin: 0.25 }).techId).toBe(56);
    const pastEdge = [EXPERT_PICK, ADVANCED, { ...INTERMEDIATE, score: 0.56 }];
    const out = decide({ ...TODAY_RULE, candidates: pastEdge, preferLowestLevel: true, scoreMargin: 0.25 });
    expect(out.techId).toBe(38);
    expect(out.excluded).toEqual([expect.objectContaining({ techId: 56, reason: 'outside_score_window' })]);
    expect(decide({ ...TODAY_RULE }).techId).toBe(decide({ ...TODAY_RULE, scoreMargin: SCORE_MARGIN }).techId);
  });

  test('ties within the lowest level go to the lightest day, then fewer open', () => {
    const a = person(60, 'Kim Ito', 'intermediate', { score: 0.8, today: 3, open: 10 });
    const b = person(61, 'Rui Costa', 'intermediate', { score: 0.79, today: 1, open: 12 });
    const c = person(62, 'Ana Diaz', 'intermediate', { score: 0.78, today: 1, open: 8 });
    const pick = person(63, 'Bo Kerr', 'expert', { score: 0.85, today: 0, open: 9 });
    const out = decide({ requiredLevel: 'intermediate', aiPickId: 63, candidates: [pick, a, b, c], preferLowestLevel: true });
    expect(out.techId).toBe(62); // an intermediate wins even over an expert with an empty day; 1 today, then 8 open
    expect(out.considered.map((x) => x.techId)).toEqual([62, 61, 60, 63]);
  });

  test('a tie with the AI pick keeps the pick only at the same level', () => {
    const pick = person(70, 'Jo Park', 'intermediate', { score: 0.9, today: 2, open: 5 });
    const twin = person(71, 'Max Lund', 'intermediate', { score: 0.85, today: 2, open: 5 });
    expect(decide({ requiredLevel: 'basic', aiPickId: 70, candidates: [pick, twin], preferLowestLevel: true }).techId).toBe(70);
    const basicTwin = person(72, 'Eve Moss', 'basic', { score: 0.85, today: 2, open: 5 });
    expect(decide({ requiredLevel: 'basic', aiPickId: 70, candidates: [pick, basicTwin], preferLowestLevel: true }).techId).toBe(72);
  });

  test('needs expert: only experts qualify', () => {
    const e1 = person(80, 'Ivy Hart', 'expert', { score: 0.9, today: 5, open: 9 });
    const e2 = person(81, 'Gus Ward', 'expert', { score: 0.85, today: 2, open: 9 });
    const adv = person(82, 'Nia Bell', 'advanced', { score: 0.88, today: 0, open: 1 });
    const out = decide({ requiredLevel: 'expert', aiPickId: 80, candidates: [e1, adv, e2], preferLowestLevel: true, scoreMargin: 0.25 });
    expect(out.techId).toBe(81);
    expect(out.considered.every((c) => c.level === 'expert')).toBe(true);
    expect(out.excluded).toEqual([expect.objectContaining({ techId: 82, reason: 'below_level' })]);
  });

  test('nobody qualified: the AI pick stays (no_skill)', () => {
    const out = decide({ requiredLevel: 'advanced', aiPickId: 42, candidates: [BASIC_SUB, INTERMEDIATE], preferLowestLevel: true, scoreMargin: 0.5 });
    expect(out).toMatchObject({ outcome: 'no_skill', techId: 42, sentence: null });
  });

  test('when the pick is already the lowest qualified level, the kept sentence says so', () => {
    const out = decide({ requiredLevel: 'intermediate', aiPickId: 56, candidates: [{ ...INTERMEDIATE, rank: 1 }, ADVANCED], preferLowestLevel: true, scoreMargin: 0.25 });
    expect(out.outcome).toBe('kept');
    expect(out.sentence).toBe('Needs intermediate; Lee Chen has the lowest qualified level here (intermediate) and the lightest day at that level (6 today, 14 open).');
  });

  test('review: a lower-level person with 3+ more tickets today than the pick is passed over, and the record says why', () => {
    const busier = { ...INTERMEDIATE, today: 12, open: 10 }; // 3 more today than the pick (9), fewer open
    const out = decide({ ...TODAY_RULE, candidates: [EXPERT_PICK, ADVANCED, BASIC_SUB, busier], preferLowestLevel: true, scoreMargin: 0.25 });
    expect(out.techId).toBe(38); // next level up, 0 more today
    expect(out.skipped[0]).toMatchObject({ techId: 56, todayMore: 3, reason: 'kept: Lee Chen is at a lower level but already has 3 more tickets today' });
    // 2 more today is still fine.
    expect(decide({ ...TODAY_RULE, candidates: [EXPERT_PICK, ADVANCED, BASIC_SUB, { ...busier, today: 11 }], preferLowestLevel: true, scoreMargin: 0.25 }).techId).toBe(56);
    // Every lower person held back: the pick stays, with the reason.
    const alone = decide({ ...TODAY_RULE, candidates: [EXPERT_PICK, busier], preferLowestLevel: true, scoreMargin: 0.25 });
    expect(alone).toMatchObject({ outcome: 'kept', techId: 7 });
    expect(alone.sentence).toBe('Needs intermediate; kept with Ari Novak: Lee Chen is at a lower level but already has 3 more tickets today.');
    // Without "lowest level" the today guard is not used (lightest day already decides).
    expect(decide({ ...TODAY_RULE, candidates: [EXPERT_PICK, busier], scoreMargin: 0.25 }).skipped).toEqual([]);
  });

  test('a much heavier queue still blocks a lower-level move (QA 11-23 guard unchanged)', () => {
    const heavy = { ...INTERMEDIATE, open: 25, today: 8 }; // 10 more open than the pick, only 1 fewer today
    const out = decide({ ...TODAY_RULE, candidates: [EXPERT_PICK, ADVANCED, heavy], preferLowestLevel: true, scoreMargin: 0.25 });
    expect(out.techId).toBe(38);
    expect(out.skipped[0]).toMatchObject({ techId: 56 });
  });
});

describe('settings', () => {
  test('defaults: off, today\'s window; IT keeps Shadow', () => {
    expect(normalizeSettings(null, 1)).toMatchObject({ mode: 'shadow', preferLowestLevel: false, scoreWindow: 0.15 });
    expect(normalizeSettings('{"mode":"live","scoreWindow":9}', 2)).toMatchObject({ mode: 'live', preferLowestLevel: false, scoreWindow: 0.15 });
  });

  test('applyPatch validates each field and records a change per field', () => {
    const current = normalizeSettings({ mode: 'live' }, 1);
    expect(applyPatch(current, { scoreWindow: 0.04 }).errors).toEqual(['The score window must be a number from 0.05 to 0.5']);
    expect(applyPatch(current, { scoreWindow: 0.51 }).errors).toHaveLength(1);
    expect(applyPatch(current, { preferLowestLevel: 'yes' }).errors).toEqual(['preferLowestLevel must be true or false']);
    expect(applyPatch(current, {}).errors).toEqual(['Nothing to change.']);
    const { next, changes } = applyPatch(current, { preferLowestLevel: true, scoreWindow: 0.25 }, { by: 'Dana Fox', now: new Date('2026-12-17T20:00:00Z') });
    expect(changes).toEqual([{ field: 'preferLowestLevel', from: false, to: true }, { field: 'scoreWindow', from: 0.15, to: 0.25 }]);
    expect(toStored(next)).toMatchObject({ mode: 'live', preferLowestLevel: true, scoreWindow: 0.25, updatedBy: 'Dana Fox' });
    expect(applyPatch(next, { scoreWindow: 0.25 }).changes).toEqual([]);
  });

  test('the service saves through the same validation, and guard uses the saved values', async () => {
    settingsStore.clear();
    service._reset();
    settingsStore.set(settingsKey(1), JSON.stringify({ mode: 'live' }));
    const saved = await service.saveSettings(1, { preferLowestLevel: true, scoreWindow: 0.25 }, { by: 'Dana Fox' });
    expect(saved.errors).toEqual([]);
    expect(saved.settings).toMatchObject({ mode: 'live', preferLowestLevel: true, scoreWindow: 0.25 });

    jest.spyOn(service, 'loadCandidates').mockResolvedValue(CASE);
    const recommendation = { requiredLevel: 'intermediate', recommendations: CASE.map((c) => ({ techId: c.techId, rank: c.rank, score: c.score })) };
    const out = await service.guard({ workspaceId: 1, ticketId: 900, runId: 1, techId: 7, decision: 'auto_assigned', recommendation });
    expect(out).toMatchObject({ techId: 56, applied: true, moved: true });
    expect(out.record).toMatchObject({ preferLowestLevel: true, scoreWindow: 0.25, moveReason: 'lowest_level', to: { techId: 56 } });
    expect(out.record.excluded).toEqual([expect.objectContaining({ techId: 42, reason: 'below_level' })]);

    // Locks are respected and Shadow semantics are unchanged.
    expect((await service.guard({ workspaceId: 1, ticketId: 900, runId: 2, techId: 7, decision: 'auto_assigned', recommendation, locked: true })).applied).toBe(false);
    const dry = await service.guard({ workspaceId: 1, ticketId: 900, runId: 3, techId: 7, decision: 'auto_assigned', recommendation, dryRun: true });
    expect(dry).toMatchObject({ techId: 7, applied: false });
    expect(dry.record).toMatchObject({ mode: 'shadow', outcome: 'moved', to: { techId: 56 } });
    service.loadCandidates.mockRestore();
  });
});
