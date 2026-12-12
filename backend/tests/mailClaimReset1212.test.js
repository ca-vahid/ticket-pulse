/**
 * Stale "Add to ticket" claims (mail thread gaps review, 12 Dec 2026). attach()
 * claims a held row ('attaching', stamped with when and where it came from). A
 * process that dies mid-attach must not leave the mail stuck or invisible: after
 * 10 minutes the claim goes back (held, or skipped), with a conditional update so
 * two instances can run it at once, logged once. Mail review shows a live claim
 * as "being filed" and counts it as waiting. In-memory Prisma; invented data.
 */
import { jest } from '@jest/globals';

const rows = [];
function fieldMatches(value, cond) {
  if (cond === null || typeof cond !== 'object' || cond instanceof Date) return (value ?? null) === cond;
  if ('in' in cond && !cond.in.includes(value)) return false;
  if ('notIn' in cond && cond.notIn.includes(value)) return false;
  if ('lt' in cond && !(value instanceof Date && value < cond.lt)) return false;
  if ('startsWith' in cond && !String(value ?? '').startsWith(cond.startsWith)) return false;
  return true;
}
function matches(row, where = {}) {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') return cond.some((w) => matches(row, w));
    if (key === 'NOT') return ![].concat(cond).some((w) => matches(row, w));
    return fieldMatches(row[key], cond);
  });
}
const prismaMock = {
  mailboxHeldMessage: {
    updateMany: jest.fn(async ({ where, data }) => {
      const hit = rows.filter((r) => matches(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    }),
    findMany: jest.fn(async ({ where }) => rows.filter((r) => matches(r, where)).map((r) => ({ ...r }))),
    count: jest.fn(async ({ where }) => rows.filter((r) => matches(r, where)).length),
  },
  ticket: { findMany: jest.fn(async () => []) },
};
const logger = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: logger }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: { get: jest.fn(async () => null) } }));

const { default: holdService, CLAIM_STALE_MS } = await import('../src/services/mailboxHoldService.js');

const MIN = 60 * 1000;
const row = (over) => ({
  id: over.id, workspaceId: 2, connectionId: 9, status: 'held', resolvedAt: null, resolvedBy: null, receivedAt: new Date(), subject: `Mail ${over.id}`, ...over,
});

beforeEach(() => {
  rows.length = 0;
  jest.clearAllMocks();
});

describe('stale attaching claims', () => {
  test('a claim stamps when and where it came from; a live claim wins only once', async () => {
    rows.push(row({ id: 1 }), row({ id: 2, status: 'skipped' }));
    expect(await holdService._claim(rows[0])).toBe(true);
    expect(await holdService._claim(rows[0])).toBe(false);
    expect(await holdService._claim({ ...rows[1] })).toBe(true);
    expect(rows[0]).toMatchObject({ status: 'attaching', resolvedBy: 'attaching:held' });
    expect(rows[1]).toMatchObject({ status: 'attaching', resolvedBy: 'attaching:skipped' });
    expect(rows[0].resolvedAt).toBeInstanceOf(Date);
  });

  test('older than 10 minutes: back to where it came from, logged once; a fresh claim is left alone', async () => {
    const now = Date.now();
    const old = new Date(now - CLAIM_STALE_MS - MIN);
    rows.push(
      row({ id: 1, status: 'attaching', resolvedBy: 'attaching:held', resolvedAt: old }),
      row({ id: 2, status: 'attaching', resolvedBy: 'attaching:skipped', resolvedAt: old }),
      row({ id: 3, status: 'attaching', resolvedBy: null, resolvedAt: null }), // no stamp (never ours): held
      row({ id: 4, status: 'attaching', resolvedBy: 'attaching:held', resolvedAt: new Date(now - 2 * MIN) }), // in flight
      row({ id: 5, status: 'attached', resolvedBy: 'pat@example.com', resolvedAt: old }),
    );
    expect(await holdService.resetStaleClaims({ now })).toBe(3);
    expect(rows.map((r) => [r.id, r.status])).toEqual([[1, 'held'], [2, 'skipped'], [3, 'held'], [4, 'attaching'], [5, 'attached']]);
    expect(rows[0]).toMatchObject({ resolvedBy: null, resolvedAt: null });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toMatch(/3 "Add to ticket" claim\(s\) older than 10 minutes/);
    // Every update is conditional on the row still being 'attaching' (safe across instances).
    for (const [arg] of prismaMock.mailboxHeldMessage.updateMany.mock.calls) expect(arg.where.status).toBe('attaching');
    // A second run (another instance) finds nothing and says nothing.
    expect(await holdService.resetStaleClaims({ now })).toBe(0);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  test('the held list resets first and shows a live claim as "being filed"; the count includes it', async () => {
    rows.push(
      row({ id: 1, status: 'attaching', resolvedBy: 'attaching:held', resolvedAt: new Date(Date.now() - CLAIM_STALE_MS - MIN) }),
      row({ id: 2, status: 'attaching', resolvedBy: 'attaching:held', resolvedAt: new Date() }),
      row({ id: 3 }),
    );
    const list = await holdService.list(2, { status: 'held' });
    expect(list.map((r) => [r.id, r.status, r.filing === true])).toEqual([[1, 'held', false], [2, 'attaching', true], [3, 'held', false]]);
    expect(await holdService.count(2, 'held')).toBe(3);
  });
});
