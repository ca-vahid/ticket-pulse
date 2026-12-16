import {
  OUTCOMES, DEFAULTS, applyPatch, decide, finishedReason, lastWeeks, normalizeRule, normalizeSettings, orderLearners, priorityOf,
  promoteSuggestion, recordFor, ruleCategoryFor, ruleFor, ruleReady, skillInCategory, summarizeRuns, toStored, turnAllowed, validateRule, weekOf,
} from '../src/services/assignmentCrossTraining/rules.js';

/**
 * Cross-training — the pure rules (QA 12-15 item 2). Invented people:
 * Nora Vance (no skill), Ravi Holt (basic), Lena Moss (intermediate).
 */
const NORA = 11; const RAVI = 12; const LENA = 13; const EXPERT = 20;
const rule = (over = {}) => normalizeRule({
  id: 'r1', name: 'Vendor invoices', mode: 'shadow', categoryIds: [10],
  learners: [{ techId: NORA, since: '2026-12-01T00:00:00Z' }, { techId: RAVI, since: '2026-12-01T00:00:00Z' }],
  ...over,
});
const learner = (techId, over = {}) => ({
  techId, techName: { [NORA]: 'Nora Vance', [RAVI]: 'Ravi Holt', [LENA]: 'Lena Moss' }[techId], active: true, onLeave: false, working: true,
  rejected: false, turns: 0, skill: null, closedHere: 0, closedWhileLearning: 0, today: 0, lastTrainedAt: null, finished: null, ...over,
});
const PICK = { techId: EXPERT, techName: 'Omar Quill', source: 'share' };

describe('settings', () => {
  test('nothing stored = no rules (off)', () => {
    const s = normalizeSettings(null);
    expect(s.rules).toEqual([]);
    expect(s.persisted).toBe(false);
    expect(ruleFor(s, { categoryId: 10 })).toBeNull();
  });

  test('a rule gets the defaults: basic only, 1 in 3, 3 a week, until intermediate', () => {
    const r = normalizeRule({ id: 'r2' });
    expect(r).toMatchObject({ mode: 'off', maxLevel: 'basic', oneInEvery: 3, perWeek: 3, expertsStepBack: false, end: { kind: 'level', level: 'intermediate' } });
    expect(DEFAULTS.end.level).toBe('intermediate');
  });

  test('a rule is ready only when on, with categories and learners', () => {
    expect(ruleReady(rule())).toBe(true);
    expect(ruleReady(rule({ mode: 'off' }))).toBe(false);
    expect(ruleReady(rule({ learners: [] }))).toBe(false);
    expect(ruleReady(rule({ categoryIds: [] }))).toBe(false);
  });

  test('a top category covers its subcategories; another category is not covered', () => {
    const s = normalizeSettings({ rules: [rule()] });
    expect(ruleFor(s, { categoryId: 10, subcategoryId: 101 })?.id).toBe('r1');
    expect(ruleFor(s, { categoryId: 11 })).toBeNull();
  });

  test('expert is never an end level; the checks are plain sentences', () => {
    const errors = validateRule({ ...rule(), end: { kind: 'level', level: 'expert' } });
    expect(errors.join(' ')).toMatch(/never expert/);
    expect(validateRule({ ...rule(), learners: [] }).join(' ')).toMatch(/Add at least one learner/);
    expect(validateRule({ ...rule(), maxLevel: 'advanced' }).join(' ')).toMatch(/Routine means basic/);
    expect(validateRule({ ...rule(), oneInEvery: 0 }).join(' ')).toMatch(/1 in every/);
  });

  test('a save stamps a new learner with today and keeps an existing learner’s start', () => {
    const current = normalizeSettings({ seq: 1, rules: [rule()] });
    const now = new Date('2026-12-15T18:00:00Z');
    const { next, errors, changes } = applyPatch(current, { rule: { id: 'r1', learners: [{ techId: NORA }, { techId: LENA }] } }, { by: 'Admin', now });
    expect(errors).toEqual([]);
    expect(next.rules[0].learners).toEqual([
      { techId: NORA, since: '2026-12-01T00:00:00Z' },
      { techId: LENA, since: now.toISOString() },
    ]);
    expect(changes.map((c) => c.field)).toEqual(['learners']);
    expect(next.history[0]).toMatchObject({ ruleId: 'r1', by: 'Admin' });
  });

  test('a category can be in one rule only', () => {
    const current = normalizeSettings({ seq: 1, rules: [rule()] });
    const { errors } = applyPatch(current, { rule: { name: 'Other', mode: 'off', categoryIds: [10] } }, { categoryNames: new Map([[10, 'Vendor Invoices']]) });
    expect(errors.join(' ')).toMatch(/one rule only/);
  });

  test('stored and read back unchanged', () => {
    const s = normalizeSettings({ seq: 1, rules: [rule({ expertsStepBack: true, end: { kind: 'closed', count: 12 } })] });
    expect(normalizeSettings(JSON.stringify(toStored(s))).rules).toEqual(s.rules);
  });
});

describe('the gates', () => {
  test.each(['advanced', 'expert'])('a request judged %s never goes to a learner', (level) => {
    for (const maxLevel of ['basic', 'intermediate']) {
      const out = decide({ rule: rule({ maxLevel, expertsStepBack: true }), requiredLevel: level, pick: PICK, learners: [learner(NORA)], cadence: {} });
      expect(out.outcome).toBe(OUTCOMES.NOT_ROUTINE);
      expect(out.techId).toBeNull();
      expect(out.eligible).toBe(false);
    }
  });

  test('intermediate goes to a learner only where the rule allows it', () => {
    expect(decide({ rule: rule(), requiredLevel: 'intermediate', learners: [learner(NORA)], cadence: {} }).outcome).toBe(OUTCOMES.NOT_ROUTINE);
    expect(decide({ rule: rule({ maxLevel: 'intermediate' }), requiredLevel: 'intermediate', learners: [learner(NORA)], cadence: {} }).outcome).toBe(OUTCOMES.TRAINED);
  });

  test('no judged level: never a guess', () => {
    expect(decide({ rule: rule(), requiredLevel: null, learners: [learner(NORA)], cadence: {} }).outcome).toBe(OUTCOMES.NO_LEVEL);
  });

  test.each([[3, 'High'], [4, 'Urgent']])('priority %i (%s) is never a training ticket', (priorityId, word) => {
    const out = decide({ rule: rule(), requiredLevel: 'basic', priorityId, learners: [learner(NORA)], cadence: {} });
    expect(out.outcome).toBe(OUTCOMES.PRIORITY);
    expect(out.sentence).toMatch(word);
  });

  test('the priority read: the run’s first, then the saved row', () => {
    expect(priorityOf(undefined, null, 2, 3)).toBe(2);
    expect(priorityOf('x', 0, null, null)).toBeNull();
  });
});

describe('who learns', () => {
  test('the first ticket: a learner with NO skill gets a basic request', () => {
    const out = decide({ rule: rule(), requiredLevel: 'basic', pick: PICK, learners: [learner(NORA)], cadence: {}, categoryName: 'Vendor Invoices' });
    expect(out).toMatchObject({ outcome: OUTCOMES.TRAINED, techId: NORA, eligible: true });
    expect(out.sentence).toBe('Cross-training: Nora Vance is learning Vendor Invoices. This request needs basic; Nora Vance has no skill here yet (0 tickets closed here), training ticket 1 of 3 this week.');
  });

  test('fair turns first, then the least experienced (skill, then closed tickets)', () => {
    const list = [
      learner(LENA, { skill: { level: 'intermediate', num: 2 } }),
      learner(RAVI, { skill: { level: 'basic', num: 1 }, closedHere: 4 }),
      learner(NORA, { turns: 1 }),
    ];
    expect(orderLearners(list).map((l) => l.techId)).toEqual([RAVI, LENA, NORA]);
    const tie = [learner(RAVI, { skill: { level: 'basic', num: 1 }, closedHere: 4 }), learner(NORA, { skill: { level: 'basic', num: 1 }, closedHere: 1 })];
    expect(orderLearners(tie)[0].techId).toBe(NORA);
  });

  test('rotation: after Nora’s ticket, Ravi is next', () => {
    const r = rule({ expertsStepBack: true });
    const first = decide({ rule: r, requiredLevel: 'basic', learners: [learner(NORA), learner(RAVI)], cadence: {} });
    expect(first.techId).toBe(NORA);
    const second = decide({ rule: r, requiredLevel: 'basic', learners: [learner(NORA, { turns: 1, lastTrainedAt: 1 }), learner(RAVI)], cadence: { eligibleSeen: 1, trained: 1 } });
    expect(second.techId).toBe(RAVI);
  });

  test.each([
    ['onLeave', true, 'on leave'],
    ['working', false, 'outside working hours'],
    ['rejected', true, 'handed this ticket back'],
    ['active', false, 'not active'],
    ['turns', 3, 'had 3 of 3 this week'],
    ['finished', 'reached intermediate', 'finished: reached intermediate'],
    ['unknown', 'closed tickets could not be read', 'closed tickets could not be read'],
  ])('a learner with %s=%s is skipped (%s)', (field, value, why) => {
    const out = decide({ rule: rule({ expertsStepBack: true }), requiredLevel: 'basic', pick: PICK, learners: [learner(NORA, { [field]: value })], cadence: {} });
    expect(out.outcome).toBe(OUTCOMES.NO_LEARNER);
    expect(out.techId).toBeNull();
    expect(out.considered[0].out).toBe(why);
    expect(out.sentence).toMatch(why);
  });

  test('the pick already is a learner: kept, and NOT a training turn (no budget, no weekly count)', () => {
    const out = decide({ rule: rule(), requiredLevel: 'basic', pick: { techId: RAVI, techName: 'Ravi Holt' }, learners: [learner(NORA), learner(RAVI)], cadence: { eligibleSeen: 1, trained: 1 } });
    expect(out).toMatchObject({ outcome: OUTCOMES.KEPT, techId: RAVI, eligible: false });
    expect(out.sentence).toMatch(/does not use a training turn/);
    const rec = recordFor(out, { rule: rule(), mode: 'shadow' });
    expect(rec).toMatchObject({ routine: true, eligible: false, pick: { techId: RAVI } });
  });

  test('the rule category that covers a ticket: its subcategory when named, else its top category', () => {
    expect(ruleCategoryFor(rule({ categoryIds: [10] }), { categoryId: 10, subcategoryId: 101 })).toBe(10);
    expect(ruleCategoryFor(rule({ categoryIds: [101] }), { categoryId: 10, subcategoryId: 101 })).toBe(101);
    expect(ruleCategoryFor(rule({ categoryIds: [11] }), { categoryId: 10 })).toBeNull();
  });
});

describe('how often', () => {
  test('1 in 3: the 1st, 4th and 7th routine tickets of the week', () => {
    const given = [];
    let trained = 0;
    for (let seen = 0; seen < 9; seen += 1) {
      const ok = turnAllowed({ eligibleSeen: seen, trained, oneInEvery: 3 });
      if (ok) { trained += 1; given.push(seen + 1); }
    }
    expect(given).toEqual([1, 4, 7]);
  });

  test('experts step back: every routine ticket while a learner can take it', () => {
    expect(turnAllowed({ eligibleSeen: 5, trained: 5, oneInEvery: 3, expertsStepBack: true })).toBe(true);
  });

  test('not a learner’s turn: the share pick stands', () => {
    const out = decide({ rule: rule(), requiredLevel: 'basic', pick: PICK, learners: [learner(NORA)], cadence: { eligibleSeen: 1, trained: 1 } });
    expect(out.outcome).toBe(OUTCOMES.NOT_TURN);
    expect(out.techId).toBeNull();
  });
});

describe('when learning ends', () => {
  test('level (default intermediate): basic still learns, intermediate is done', () => {
    expect(finishedReason(rule(), { skillNum: 1 })).toBeNull();
    expect(finishedReason(rule(), { skillNum: 2 })).toBe('reached intermediate');
  });
  test('closed tickets while learning', () => {
    const r = rule({ end: { kind: 'closed', count: 5 } });
    expect(finishedReason(r, { closedWhileLearning: 4 })).toBeNull();
    expect(finishedReason(r, { closedWhileLearning: 5 })).toBe('closed 5 while learning');
  });
  test('a date: learning on that day, finished the day after', () => {
    const r = rule({ end: { kind: 'date', date: '2026-12-31' } });
    expect(finishedReason(r, { today: '2026-12-31' })).toBeNull();
    expect(finishedReason(r, { today: '2027-01-01' })).toBe('learning ended 2026-12-31');
  });
});

describe('records and the report', () => {
  test('the record says who would get it, why, the level, the rule and the pick before', () => {
    const result = decide({ rule: rule(), requiredLevel: 'basic', pick: PICK, learners: [learner(NORA)], cadence: {}, categoryName: 'Vendor Invoices' });
    const rec = recordFor(result, {
      rule: rule(), mode: 'shadow', requiredLevel: 'basic', requiredLevelReason: 'Standard vendor invoice', priorityId: 2,
      category: { id: 10, name: 'Vendor Invoices' }, from: PICK, aiPick: { techId: 21, techName: 'Ada Brook' }, cadence: {}, now: new Date('2026-12-15T18:00:00Z'),
    });
    expect(rec).toMatchObject({
      mode: 'shadow', applied: false, ruleId: 'r1', outcome: 'trained', eligible: true, requiredLevel: 'basic', requiredLevelReason: 'Standard vendor invoice',
      pick: { techId: NORA, name: 'Nora Vance' }, from: { techId: EXPERT, name: 'Omar Quill', source: 'share' }, aiPick: { techId: 21 },
    });
    expect(rec.learners[0]).toMatchObject({ techId: NORA, level: null, out: null });
  });

  test('suggest-only Live: the learner first with the reason, the share pick second', () => {
    const list = promoteSuggestion([{ rank: 1, techId: EXPERT, techName: 'Omar Quill', score: 0.9, source: 'share_rule' }, { rank: 2, techId: 21, techName: 'Ada Brook', score: 0.7 }], {
      techId: NORA, techName: 'Nora Vance', sentence: 'Cross-training: Nora Vance is learning Vendor Invoices.',
    });
    expect(list.map((r) => [r.rank, r.techId])).toEqual([[1, NORA], [2, EXPERT], [3, 21]]);
    expect(list[0]).toMatchObject({ source: 'cross_training', reasoning: 'Cross-training: Nora Vance is learning Vendor Invoices.', score: 0.9 });
  });

  test('the tally counts outcomes and training tickets a learner really holds', () => {
    const tally = summarizeRuns([
      { crossTraining: { outcome: 'trained', eligible: true, requiredLevel: 'basic', pick: { techId: NORA } }, holderId: NORA },
      { crossTraining: { outcome: 'not_routine', eligible: false, requiredLevel: 'advanced' }, holderId: EXPERT },
      { crossTraining: { outcome: 'not_turn', eligible: true, requiredLevel: 'basic' }, holderId: EXPERT },
    ]);
    expect(tally).toMatchObject({ total: 3, eligible: 2, trained: 1, notRoutine: 1, notTurn: 1, trainingHeld: 1, byLevel: { basic: 2, advanced: 1 } });
  });

  test('weeks start on Monday', () => {
    expect(weekOf('2026-12-15')).toBe('2026-12-14');
    expect(weekOf('2026-12-20')).toBe('2026-12-14');
    expect(lastWeeks('2026-12-15', 3)).toEqual(['2026-11-30', '2026-12-07', '2026-12-14']);
  });

  test('a skill in a subcategory counts for its top category', () => {
    const rows = [{ categoryId: 101, level: 'basic' }];
    expect(skillInCategory(rows, 10, new Map([[10, [101]]]))).toMatchObject({ level: 'basic', num: 1, inSubcategory: true });
    expect(skillInCategory(rows, 10, new Map())).toBeNull();
  });
});
