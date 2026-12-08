import { describe, expect, test } from 'vitest';
import { mayAssignToMe, mayTakeTicket, pickUpBlocked } from './assignToMe';

const OPEN = { id: 1, status: 'Open', assignedTechId: null, handedOverTo: null };
const DEFS = [
  { name: 'Open', baseStatus: 'Open' },
  { name: 'Pending', baseStatus: 'Pending' },
  { name: 'Waiting on vendor', baseStatus: 'Pending' },
  { name: 'Resolved', baseStatus: 'Resolved' },
  { name: 'Closed', baseStatus: 'Closed' },
  { name: 'Done', baseStatus: 'Closed' },
];
const ok = (ticket, extra = {}) => mayAssignToMe({ ticket, canWrite: true, technicianId: 7, statusDefs: DEFS, ...extra });

describe('Assign to me: the show rule', () => {
  test('an open, unassigned ticket the person can write', () => {
    expect(ok(OPEN)).toBe(true);
    expect(ok({ ...OPEN, status: 'Pending' })).toBe(true);
    expect(ok({ ...OPEN, status: 'Waiting on vendor' })).toBe(true);
  });

  test('never once someone has it', () => {
    expect(ok({ ...OPEN, assignedTechId: 12 })).toBe(false);
    expect(ok({ ...OPEN, assignedTechId: 7 })).toBe(false);
  });

  test('never on a resolved or closed ticket — by base status, custom names too', () => {
    expect(ok({ ...OPEN, status: 'Resolved' })).toBe(false);
    expect(ok({ ...OPEN, status: 'Closed' })).toBe(false);
    expect(ok({ ...OPEN, status: 'Done' })).toBe(false);
  });

  test('never on a deleted or spam ticket', () => {
    expect(ok({ ...OPEN, status: 'Deleted' })).toBe(false);
    expect(ok({ ...OPEN, status: 'Spam' })).toBe(false);
  });

  test('never on a ticket handed over to another team, whatever its status', () => {
    expect(ok({ ...OPEN, handedOverTo: 'Example Solutions Team' })).toBe(false);
    expect(ok({ ...OPEN, status: 'Closed', handedOverTo: 'Any Team' })).toBe(false);
    expect(ok({ ...OPEN, handedOverTo: '   ' })).toBe(true);
  });

  test('needs write access and a technician id', () => {
    expect(ok(OPEN, { canWrite: false })).toBe(false);
    expect(ok(OPEN, { technicianId: null })).toBe(false);
    expect(ok(null)).toBe(false);
  });

  test('without the registry the canonical names still count', () => {
    expect(pickUpBlocked({ ...OPEN, status: 'Closed' })).toBe(true);
    expect(pickUpBlocked({ ...OPEN, status: 'Resolved' }, null)).toBe(true);
    expect(pickUpBlocked(OPEN, null)).toBe(false);
  });
});

// The queue's quick takes (peek "Assign to me", phone "Mine" swipe): they keep
// their old take-from-someone-else, and only gain the blocks.
describe('quick takes: mayTakeTicket', () => {
  const take = (ticket, extra = {}) => mayTakeTicket({ ticket, canWrite: true, technicianId: 7, statusDefs: DEFS, ...extra });

  test('unassigned, or someone else has it: offered', () => {
    expect(take(OPEN)).toBe(true);
    expect(take({ ...OPEN, assignedTechId: 12 })).toBe(true);
  });

  test('already mine: not offered', () => {
    expect(take({ ...OPEN, assignedTechId: 7 })).toBe(false);
  });

  test('blocked: resolved, closed (custom base too), deleted, spam, handed over', () => {
    for (const status of ['Resolved', 'Closed', 'Done', 'Deleted', 'Spam']) {
      expect(take({ ...OPEN, status, assignedTechId: 12 })).toBe(false);
    }
    expect(take({ ...OPEN, handedOverTo: 'Example Solutions Team' })).toBe(false);
    expect(take({ ...OPEN, handedOverTo: 'Example Solutions Team', assignedTechId: 12 })).toBe(false);
  });

  test('needs the surface permission and a technician id', () => {
    expect(take(OPEN, { canWrite: false })).toBe(false);
    expect(take(OPEN, { technicianId: null })).toBe(false);
  });
});