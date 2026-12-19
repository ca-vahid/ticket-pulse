import { describe, expect, test } from 'vitest';
import { SETTINGS, TECHS } from './urgentResponse.fixtures';
import { pickRules, rulesInPlainWords, setPriorityEverywhere, sharedPriorities, validateRules } from './urgentResponseFormat';

// QA 12-18 #2: "In plain words" is a pure read of the Rules draft, using the
// same numbers as the form.

const techById = new Map(TECHS.map((t) => [t.id, t]));
const draft = (patch = {}) => ({ ...pickRules(SETTINGS), ...patch });
const say = (d, opts = {}) => rulesInPlainWords(d, { techById, ...opts });

describe('rulesInPlainWords', () => {
  test('the example from the brief', () => {
    const d = draft({ assignGraceMinutes: 0, nobodyMode: 'on_call' });
    expect(say(d).sentences.slice(0, 2).join(' ')).toBe(
      'Urgent and High tickets only go to someone at work right now, with at least 30 minutes of shift left. If nobody is, the on-call person gets it and is texted.',
    );
    expect(say(d).clock).toBe('If an Urgent ticket sits untouched 15 min, the people at work are told; after 30 min it moves.');
  });

  test('uses the thresholds on screen, and "…" while a number is half typed', () => {
    expect(say(draft({ assignGraceMinutes: 45, assignMinShiftLeftMinutes: 0 })).assign)
      .toBe('Urgent and High tickets only go to someone at work or starting within 45 min.');
    expect(say(draft({ clockNotifyMinutes: '' })).clock).toContain('sits untouched … min');
  });

  test('steps that are off say what is skipped', () => {
    const w = say(draft({ assignEnabled: false, raiseEnabled: false, clockEnabled: false }));
    expect(w.assign).toBe('Urgent tickets are assigned as usual, even to someone who is away.');
    expect(w.nobody).toBe('If nobody is at work, it stays with its owner and Susan Xu is told.');
    expect(w.raise).toBe('A ticket that becomes urgent stays with its owner, even if they are away.');
    expect(w.clock).toBe('Nobody is chased about an untouched urgent ticket.');
    // No moves without the clock, so the moves sentence is left out of the summary.
    expect(w.sentences).not.toContain(w.moves);
  });

  test('the hand-picked owner choice and the audience', () => {
    expect(say(draft()).raise).toBe('When a ticket becomes Urgent and its owner is away, it moves to someone at work at once, unless a person picked that owner: then the people at work are told instead.');
    expect(say(draft({ raiseManualAction: 'move', raisePriorities: [4, 3] })).raise).toBe('When a ticket becomes Urgent or High and its owner is away, it moves to someone at work at once, even if a person picked that owner.');
    expect(say(draft({ notifyAudience: 'named', notifyTechnicianIds: [3] })).clock).toContain('Maria Lee is told;');
    expect(say(draft({ notifyAudience: 'group', clockPriorities: [3] })).clock).toBe('If a High ticket sits untouched 15 min, the ticket’s group is told; after 30 min it moves.');
  });

  test('nobody to tell, moves, and channels', () => {
    expect(say(draft({ nobodyContactTechnicianId: null })).nobody).toBe('If nobody is, it stays with its owner until someone is at work. Nobody is told.');
    expect(say(draft({ maxMoves: 1 })).moves).toBe('After 1 move, it goes to the coordinator, and the clock stops.');
    expect(say(draft({ maxMoves: 0 })).moves).toBe('Its first move goes straight to the coordinator.');
    expect(say(draft(), { teamsEnabled: false }).told).toBe('Notices go by e-mail. The requester is never told a ticket moved.');
    expect(say(draft({ notifyChannels: ['teams'] }), { teamsEnabled: false }).told).toBe('Nothing is ticked that can be sent, so nobody is told.');
  });

  test('which tickets count: the same everywhere, or per step', () => {
    expect(say(draft()).priorities).toBe('Urgent tickets: every step. High tickets: when assigning only.');
    const all = draft(setPriorityEverywhere(draft(), 3, true));
    expect(sharedPriorities(all)).toEqual({ 4: true, 3: true });
    expect(say(all).priorities).toBe('Every step acts on Urgent and High tickets.');
    const none = draft(setPriorityEverywhere(draft(setPriorityEverywhere(draft(), 4, false)), 3, false));
    expect(say(none).priorities).toBe('No ticket counts as urgent yet: tick Urgent or High.');
    expect(validateRules(none)).toHaveLength(3);
  });
});
