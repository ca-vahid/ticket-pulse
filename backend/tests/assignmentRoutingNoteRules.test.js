import { describe, expect, test } from '@jest/globals';
import {
  OUTCOMES, anyRoutingNoteBlocks, decide, isRestrictiveRoutingNote, levelNum,
} from '../src/services/assignmentLevelMatch/rules.js';
import { decide as tzDecide } from '../src/services/assignmentTimezoneFit/rules.js';

/**
 * 30 Nov 2026: Level match skipped anyone with ANY routing note, so two people
 * whose note only ADDS work ("for phone child tickets, always assign to …")
 * could never be given a ticket by the rule, even with nothing that day.
 * Only a restrictive note blocks a promotion now.
 */
const MANAGER = 'Manager — only recommend when nobody else qualified is available.';
const PHONES = 'For child tickets related to phones, always assign to Example A or Example B.';

describe('isRestrictiveRoutingNote', () => {
  test('the manager note blocks', () => {
    expect(isRestrictiveRoutingNote(MANAGER)).toBe(true);
  });

  test('the additive phone note does not', () => {
    expect(isRestrictiveRoutingNote(PHONES)).toBe(false);
  });

  test('"Do not assign printer tickets" blocks', () => {
    expect(isRestrictiveRoutingNote('Do not assign printer tickets')).toBe(true);
  });

  test('an empty note does not', () => {
    expect(isRestrictiveRoutingNote('')).toBe(false);
    expect(isRestrictiveRoutingNote('   ')).toBe(false);
    expect(isRestrictiveRoutingNote(null)).toBe(false);
    expect(isRestrictiveRoutingNote(undefined)).toBe(false);
  });

  test('other restrictive wording blocks', () => {
    for (const note of [
      'Last resort only.',
      'Never route network tickets here',
      "Don't assign onboarding",
      'Avoid hardware work',
      'Escalation only',
      'Not for password resets',
      'No tickets this week — on a project',
      'Exclude from licence requests',
      'Assign only when the queue is backed up',
      'reduced capacity this month',
      'Use when the main team is out',
    ]) {
      expect([note, isRestrictiveRoutingNote(note)]).toEqual([note, true]);
    }
  });

  test('other additive wording does not block', () => {
    for (const note of [
      'Prefer for Mac tickets',
      'Always route Teams Rooms issues to this person',
      'Send AV requests to this person first',
      'Handles the phone system',
    ]) {
      expect([note, isRestrictiveRoutingNote(note)]).toEqual([note, false]);
    }
  });

  // Review 30 Nov: realistic restrictive notes that name a destination ("send
  // hardware to the desk team") read as additive under the first version.
  test('notes that name a destination but limit the person are restrictive', () => {
    for (const note of [
      'Don’t assign tickets to her before 10am',
      'Doesn’t do hardware; send hardware to the desk team',
      'No longer handles printers',
      'No hardware tickets — assign printers to the desk team',
      'Not hardware, send to desk team',
      'Cannot do hardware; route hardware to the desk',
      'Shouldn’t get new tickets, send to the queue',
      'IT Director — route tickets to the service desk instead',
      'Team lead. Assign tickets to the team first.',
      'Can take overflow tickets when the queue is busy',
      'Leaving 15 Dec; route new work to the desk',
      'Co-op student, good with password resets',
      'Prefer for Mac tickets but not hardware',
      'Prefer for Mac tickets on Mondays',
      'Two days a week, good with Teams',
    ]) {
      expect([note, isRestrictiveRoutingNote(note)]).toEqual([note, true]);
    }
  });

  test('unclear wording is treated as restrictive (the safe default)', () => {
    expect(isRestrictiveRoutingNote('See the team lead about this person')).toBe(true);
  });

  test('the old rule blocked any note', () => {
    expect(anyRoutingNoteBlocks(PHONES)).toBe(true);
    expect(anyRoutingNoteBlocks('')).toBe(false);
  });
});

const person = (techId, techName, level, { rank = 1, today = 0, open = 0, ...rest } = {}) => ({
  techId, techName, rank, today, open, score: 0.9,
  skill: level ? { level, num: levelNum(level), priority: 2 } : null,
  onLeave: false, onShift: true, rejectedThisTicket: false, routingNote: null, assignableOnly: false,
  ...rest,
});

describe('Level match with routing notes', () => {
  const run = (note, opts = {}) => decide({
    requiredLevel: 'basic',
    aiPickId: 1,
    candidates: [person(1, 'Tech A', 'expert', { today: 6, open: 8 }), person(2, 'Tech B', 'advanced', { rank: 2, today: 0, open: 4, routingNote: note })],
    ...opts,
  });

  test('an additive note no longer stops a move to a person with a lighter day', () => {
    expect(run(PHONES)).toMatchObject({ outcome: OUTCOMES.MOVED, techId: 2 });
  });

  test('a restrictive note still stops it', () => {
    expect(run(MANAGER)).toMatchObject({ outcome: OUTCOMES.KEPT, techId: 1 });
    expect(run('Do not assign printer tickets')).toMatchObject({ techId: 1 });
  });

  test('the old rule (any note blocks) can still be run, for the replay', () => {
    expect(run(PHONES, { noteBlocks: anyRoutingNoteBlocks })).toMatchObject({ outcome: OUTCOMES.KEPT, techId: 1 });
  });

  test('the AI pick with a restrictive note may still stay', () => {
    const r = decide({ requiredLevel: 'basic', aiPickId: 1, candidates: [person(1, 'Tech A', 'basic', { today: 0, routingNote: MANAGER })] });
    expect(r).toMatchObject({ outcome: OUTCOMES.KEPT, techId: 1 });
  });
});

describe('Time-zone fit with routing notes (same test as Level match)', () => {
  // 30 Nov 2026: Halifax is UTC-4 and BC stays UTC-7 (permanent from 1 Nov 2026),
  // so the Vancouver pick is 3 h from the requester (not "close enough") and the
  // Halifax person is 0 h away. (Toronto would now be only 2 h from Vancouver.)
  const NOW = new Date('2026-11-30T19:00:00Z');
  const run = (note) => tzDecide({
    requester: { timezone: 'America/Halifax', confidence: 'high' },
    requiredLevel: 'basic',
    aiPickId: 1,
    now: NOW,
    candidates: [
      person(1, 'Tech A', 'advanced', { timezone: 'America/Vancouver' }),
      person(2, 'Tech B', 'advanced', { rank: 2, timezone: 'America/Halifax', routingNote: note }),
    ],
  });

  test('an additive note does not stop a closer person', () => {
    expect(run(PHONES)).toMatchObject({ outcome: 'moved', techId: 2 });
  });

  test('a restrictive note does', () => {
    expect(run(MANAGER)).toMatchObject({ outcome: 'kept', techId: 1 });
  });
});
