import { describe, expect, test } from 'vitest';
import { SETTINGS, TECHS } from './urgentResponse.fixtures';
import { highScope, pickRules, rulesInPlainWords, setHighScope, validateRules } from './urgentResponseFormat';

// QA 12-18 #2: "In plain words" is a pure read of the Rules draft, using the
// same numbers as the form, and never describes something that won't happen
// (review round 1).

const techById = new Map(TECHS.map((t) => [t.id, t]));
const draft = (patch = {}) => ({ ...pickRules(SETTINGS), ...patch });
const say = (d, opts = {}) => rulesInPlainWords(d, { techById, ...opts });
const ALL_OFF = { assignEnabled: false, raiseEnabled: false, clockEnabled: false };

describe('rulesInPlainWords', () => {
  test('the example from the brief', () => {
    const d = draft({ assignGraceMinutes: 0, nobodyMode: 'on_call', nobodyContactTechnicianId: null });
    expect(say(d).sentences.slice(0, 2).join(' ')).toBe(
      'Urgent and High tickets only go to someone at work right now, with at least 30 minutes of shift left. If nobody is, the on-call person gets it and is texted.',
    );
    expect(say(d).clock).toBe('If an Urgent ticket sits untouched 15 business minutes, the people at work are told; after 30 business minutes it moves.');
  });

  test('uses the thresholds on screen, and "…" while a number is half typed', () => {
    expect(say(draft({ assignGraceMinutes: 45, assignMinShiftLeftMinutes: 0 })).assign)
      .toBe('Urgent and High tickets only go to someone at work now or starting within 45 min.');
    expect(say(draft({ clockNotifyMinutes: '' })).clock).toContain('sits untouched … business minutes');
  });

  test('who counts as at work names both numbers, and says when the shift-left check is off', () => {
    expect(say(draft()).atWork).toBe('Someone counts as at work when they are at work now or starting within 30 min. A new owner also needs at least 30 minutes of their shift left.');
    expect(say(draft({ assignMinShiftLeftMinutes: 0 })).atWork).toBe('Someone counts as at work when they are at work now or starting within 30 min. A new owner needs no minimum of shift left.');
    // Only the clock on: the shift-left minimum is not used by it.
    expect(say(draft({ assignEnabled: false, raiseEnabled: false })).atWork).toBe('Someone counts as at work when they are at work now or starting within 30 min.');
  });

  test('every step off: nothing is described as happening', () => {
    const w = say(draft(ALL_OFF));
    expect(w.atWork).toBe('No step is on, so this is not used.');
    expect(w.nobody).toBe('No step is on, so nobody is told or moved.');
    expect(w.assign).toBe('Urgent tickets are assigned as usual, even to someone who is away.');
    expect(w.raise).toBe('A ticket that becomes urgent stays with its owner, even if they are away.');
    expect(w.clock).toBe('Nobody is chased about an untouched urgent ticket.');
    // No moves, and no "notices go by …" while nothing can send one.
    expect(w.sentences).not.toContain(w.moves);
    expect(w.sentences).not.toContain(w.told);
  });

  test('each single step off', () => {
    const noAssign = say(draft({ assignEnabled: false }));
    expect(noAssign.assign).toBe('Urgent tickets are assigned as usual, even to someone who is away.');
    expect(noAssign.nobody).toBe('If nobody is at work, it stays with its owner and Susan Xu is told.');
    expect(noAssign.raise).toContain('it moves at once to someone who is, with at least 30 minutes of shift left');

    const noRaise = say(draft({ raiseEnabled: false }));
    expect(noRaise.raise).toBe('A ticket that becomes urgent stays with its owner, even if they are away.');
    expect(noRaise.nobody).toBe('If nobody is, it stays with its owner and Susan Xu is told.');

    const noClock = say(draft({ clockEnabled: false }));
    expect(noClock.clock).toBe('Nobody is chased about an untouched urgent ticket.');
    expect(noClock.sentences).not.toContain(noClock.moves);
    expect(noClock.sentences).toContain(noClock.told);
  });

  test('no channel that can be sent: every "are told" becomes "would be told", and the sentences agree', () => {
    const w = say(draft({ notifyChannels: ['teams'], nobodyMode: 'on_call' }), { teamsEnabled: false });
    expect(w.told).toBe('Nothing is ticked that can be sent, so nobody is told.');
    expect(w.clock).toBe('If an Urgent ticket sits untouched 15 business minutes, the people at work would be told, but no way to tell them is ticked; after 30 business minutes it moves.');
    expect(w.raise).toContain('then the people at work would be told, but no way to tell them is ticked instead.');
    expect(w.nobody).toBe('If nobody is, the on-call person gets it and is texted. If they are on leave with no cover, Susan Xu would be told, but no way to tell them is ticked.');
    expect(w.sentences.filter((s) => s !== w.told).join(' ')).not.toMatch(/\b(are|is) told\b/);
    const hold = say(draft({ notifyChannels: [] }));
    expect(hold.nobody).toBe('If nobody is, it stays with its owner and Susan Xu would be told, but no way to tell them is ticked.');
  });

  test('the hand-picked owner choice and the audience', () => {
    expect(say(draft()).raise).toBe('When a ticket becomes Urgent and its owner is not at work now or starting within 30 min, it moves at once to someone who is, with at least 30 minutes of shift left, unless a person picked that owner: then the people at work are told instead.');
    expect(say(draft({ raiseManualAction: 'move', raisePriorities: [4, 3], assignMinShiftLeftMinutes: 0 })).raise).toBe('When a ticket becomes Urgent or High and its owner is not at work now or starting within 30 min, it moves at once to someone who is, even if a person picked that owner.');
    expect(say(draft({ notifyAudience: 'named', notifyTechnicianIds: [3] })).clock).toContain('Maria Lee is told;');
    expect(say(draft({ notifyAudience: 'group', clockPriorities: [3] })).clock).toBe('If a High ticket sits untouched 15 business minutes, the ticket’s group is told; after 30 business minutes it moves.');
  });

  test('nobody to tell, the on-call fallback, moves, and channels', () => {
    expect(say(draft({ nobodyContactTechnicianId: null })).nobody).toBe('If nobody is, it stays with its owner until someone is at work. Nobody is told.');
    expect(say(draft({ nobodyMode: 'on_call' })).nobody).toBe('If nobody is, the on-call person gets it and is texted. If they are on leave with no cover, Susan Xu is told.');
    expect(say(draft({ maxMoves: 1 })).moves).toBe('After 1 move, it goes to the coordinator, and the clock stops.');
    expect(say(draft({ maxMoves: 0 })).moves).toBe('Its first move goes straight to the coordinator.');
    expect(say(draft(), { teamsEnabled: false }).told).toBe('Notices go by e-mail. The requester is never told a ticket moved.');
  });

  test('which tickets count: the same everywhere, or per step', () => {
    expect(say(draft()).priorities).toBe('Urgent tickets: every step. High tickets: when assigning only.');
    const all = draft(setHighScope('all'));
    expect(highScope(all)).toBe('all');
    expect(say(all).priorities).toBe('Every step acts on Urgent and High tickets.');
    expect(highScope(draft(setHighScope('none')))).toBe('none');
    expect(highScope(draft())).toBe('assign');
    const none = draft({ assignPriorities: [], raisePriorities: [], clockPriorities: [] });
    expect(highScope(none)).toBe('custom');
    expect(say(none).priorities).toBe('No ticket counts as urgent yet: pick one of the High choices.');
    expect(validateRules(none)).toHaveLength(3);
    expect(validateRules(none)[0]).toBe('“When assigning” is on but applies to nothing: pick one of the High choices, or switch the step off.');
  });
});
