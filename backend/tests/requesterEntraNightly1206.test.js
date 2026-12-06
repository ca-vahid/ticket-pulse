import { jest } from '@jest/globals';

/**
 * Nightly requester Entra refresh (Dec 2026): who is due, how many, how fast,
 * and when the run stops. The refresh itself (refreshRequesterEntraProfile)
 * and the directory are mocked. Invented addresses only (ourco.example).
 */

const prismaMock = { requester: { findMany: jest.fn(), findFirst: jest.fn() } };
const azureMock = { isConfigured: jest.fn(() => true), getAccessToken: jest.fn(async () => 'token') };
const graphMock = { isConfigured: jest.fn(() => false) };
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: azureMock }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: graphMock }));

const {
  runNightlyEntraRefresh, directoryPreflight, nightlySelectionWhere, nightlyEnabled, ENTRA_NIGHTLY_CRON, NIGHTLY_LIMIT, NIGHTLY_PACE_MS,
  STALE_AFTER_MS, MISS_RECHECK_MS, MAX_CONSECUTIVE_MISSES,
} = await import('../src/services/requesterEntraNightlyService.js');

const NOW = Date.parse('2026-12-06T10:20:00Z');
const DOMAINS = ['ourco.example'];
const rows = (n) => Array.from({ length: n }, (_, i) => ({ id: i + 1, email: `person${i + 1}@ourco.example`, unattended: false, entraProfileSyncedAt: null }));

// A fake clock: every call moves 10 ms; sleep moves it by what was asked.
function fakeTime() {
  let t = NOW;
  const sleeps = [];
  return {
    clock: () => { t += 10; return t; },
    sleep: async (ms) => { sleeps.push(ms); t += ms; },
    sleeps,
    stamp: () => new Date(t + 1),
  };
}

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.requester.findMany.mockResolvedValue(rows(3));
});

describe('selection', () => {
  test('active, not unattended or suppressed, on our domains; never synced or over 7 days; misses only after 30 days', () => {
    const where = nightlySelectionWhere({ domains: ['ourco.example', 'sister.example'], now: NOW });
    expect(where).toMatchObject({ isActive: true, unattended: false, suppressedAt: null });
    expect(where.OR).toEqual([
      { email: { endsWith: '@ourco.example', mode: 'insensitive' } },
      { email: { endsWith: '@sister.example', mode: 'insensitive' } },
    ]);
    expect(where.AND).toEqual([
      { OR: [{ entraProfileSyncedAt: null }, { entraProfileSyncedAt: { lt: new Date(NOW - STALE_AFTER_MS) } }] },
      { OR: [{ entraMissingAt: null }, { entraMissingAt: { lt: new Date(NOW - MISS_RECHECK_MS) } }] },
    ]);
  });

  test('the query: never-synced first, then oldest; capped at 400', async () => {
    const time = fakeTime();
    await runNightlyEntraRefresh({
      now: NOW, domains: DOMAINS, refresh: async (r) => ({ ...r, entraProfileSyncedAt: time.stamp() }), preflight: async () => ({ ok: true }), ...time,
    });
    const query = prismaMock.requester.findMany.mock.calls[0][0];
    expect(query.orderBy).toEqual([{ entraProfileSyncedAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }]);
    expect(query.take).toBe(NIGHTLY_LIMIT);
    expect(NIGHTLY_LIMIT).toBe(400);
    expect(query.where).toEqual(nightlySelectionWhere({ domains: DOMAINS, now: NOW }));
  });

  test('a smaller cap is honoured', async () => {
    const time = fakeTime();
    await runNightlyEntraRefresh({ limit: 2, domains: DOMAINS, refresh: async (r) => r, preflight: async () => ({ ok: true }), ...time });
    expect(prismaMock.requester.findMany.mock.calls[0][0].take).toBe(2);
  });
});

describe('the run', () => {
  test('one at a time, paced to ~5 a second, counted and summarised in one line', async () => {
    prismaMock.requester.findMany.mockResolvedValue(rows(4));
    const time = fakeTime();
    let inFlight = 0;
    let maxInFlight = 0;
    const refresh = jest.fn(async (r) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      if (r.id === 2) return { ...r, entraMissingAt: time.stamp() };
      if (r.id === 3) return r; // the save failed inside the refresh: unchanged
      return { ...r, entraProfileSyncedAt: time.stamp(), entraMissingAt: null };
    });
    const res = await runNightlyEntraRefresh({ domains: DOMAINS, refresh, preflight: async () => ({ ok: true }), ...time });
    expect(res).toEqual({ due: 4, refreshed: 2, missed: 1, failed: 1 });
    expect(refresh.mock.calls.map(([r]) => r.id)).toEqual([1, 2, 3, 4]);
    expect(maxInFlight).toBe(1);
    // No pause after the last one; each pause tops the lookup up to 200 ms.
    expect(time.sleeps).toHaveLength(3);
    for (const ms of time.sleeps) {
      expect(ms).toBeGreaterThan(0);
      expect(ms).toBeLessThanOrEqual(NIGHTLY_PACE_MS);
    }
    expect(loggerMock.info).toHaveBeenCalledWith('Requester Entra nightly refresh: 2 refreshed, 1 not in the directory, 1 failed (of 4 due)');
  });

  test('a refresh that throws counts as failed and the run goes on', async () => {
    const time = fakeTime();
    const refresh = jest.fn()
      .mockRejectedValueOnce(new Error('boom'))
      .mockImplementation(async (r) => ({ ...r, entraProfileSyncedAt: time.stamp() }));
    const res = await runNightlyEntraRefresh({ domains: DOMAINS, refresh, preflight: async () => ({ ok: true }), ...time });
    expect(res).toMatchObject({ due: 3, refreshed: 2, failed: 1 });
  });

  test('the directory sign-in fails: stopped quietly before anything is read or written', async () => {
    const refresh = jest.fn();
    const res = await runNightlyEntraRefresh({ domains: DOMAINS, refresh, preflight: async () => ({ ok: false, reason: 'auth_failed' }), ...fakeTime() });
    expect(res).toMatchObject({ due: 0, stopped: 'auth_failed' });
    expect(prismaMock.requester.findMany).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(loggerMock.warn).not.toHaveBeenCalled();
  });

  test('25 misses in a row with nobody found tonight: stopped, nothing more stamped', async () => {
    prismaMock.requester.findMany.mockResolvedValue(rows(MAX_CONSECUTIVE_MISSES + 10));
    const time = fakeTime();
    const preflight = jest.fn().mockResolvedValue({ ok: true });
    const refresh = jest.fn(async (r) => ({ ...r, entraMissingAt: time.stamp() }));
    const res = await runNightlyEntraRefresh({ domains: DOMAINS, refresh, preflight, ...time });
    expect(refresh).toHaveBeenCalledTimes(MAX_CONSECUTIVE_MISSES);
    expect(res).toMatchObject({ refreshed: 0, missed: MAX_CONSECUTIVE_MISSES, stopped: 'no_successes' });
    expect(preflight).toHaveBeenCalledTimes(1);
  });

  test('after some were found, a run of 25 misses repeats the known-good lookup and stops when it fails', async () => {
    prismaMock.requester.findMany.mockResolvedValue(rows(MAX_CONSECUTIVE_MISSES + 10));
    const time = fakeTime();
    const preflight = jest.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValue({ ok: false, reason: 'lookup_failed' });
    const refresh = jest.fn(async (r) => (r.id === 1 ? { ...r, entraProfileSyncedAt: time.stamp() } : { ...r, entraMissingAt: time.stamp() }));
    const res = await runNightlyEntraRefresh({ domains: DOMAINS, refresh, preflight, ...time });
    expect(refresh).toHaveBeenCalledTimes(MAX_CONSECUTIVE_MISSES + 1);
    expect(res).toMatchObject({ refreshed: 1, missed: MAX_CONSECUTIVE_MISSES, stopped: 'lookup_failed' });
  });

  test('…and carries on when the known-good lookup answers (people really left)', async () => {
    prismaMock.requester.findMany.mockResolvedValue(rows(MAX_CONSECUTIVE_MISSES + 6));
    const time = fakeTime();
    const preflight = jest.fn().mockResolvedValue({ ok: true });
    const refresh = async (r) => (r.id === 1 ? { ...r, entraProfileSyncedAt: time.stamp() } : { ...r, entraMissingAt: time.stamp() });
    const res = await runNightlyEntraRefresh({ domains: DOMAINS, refresh, preflight, ...time });
    expect(res).toMatchObject({ refreshed: 1, missed: MAX_CONSECUTIVE_MISSES + 5 });
    expect(res.stopped).toBeUndefined();
    expect(preflight).toHaveBeenCalledTimes(2);
  });
  test('ten saves in a row failing stop the run', async () => {
    prismaMock.requester.findMany.mockResolvedValue(rows(30));
    const refresh = jest.fn(async (r) => r);
    const res = await runNightlyEntraRefresh({ domains: DOMAINS, refresh, preflight: async () => ({ ok: true }), ...fakeTime() });
    expect(refresh).toHaveBeenCalledTimes(10);
    expect(res).toMatchObject({ failed: 10, stopped: 'failures' });
  });

  test('never throws: a failed read, no domains', async () => {
    prismaMock.requester.findMany.mockRejectedValue(new Error('db down'));
    await expect(runNightlyEntraRefresh({ domains: DOMAINS, preflight: async () => ({ ok: true }), ...fakeTime() })).resolves.toMatchObject({ stopped: 'read_failed' });
    await expect(runNightlyEntraRefresh({ domains: [], ...fakeTime() })).resolves.toMatchObject({ skipped: 'no_domains' });
  });
});

describe('the schedule', () => {
  test('02:20 every night with explicit fields (no stepped ranges); on by default, off by the switch and under tests', () => {
    expect(ENTRA_NIGHTLY_CRON).toBe('20 2 * * *');
    expect(ENTRA_NIGHTLY_CRON).not.toMatch(/\//);
    expect(nightlyEnabled({ NODE_ENV: 'production' })).toBe(true);
    expect(nightlyEnabled({ NODE_ENV: 'production', REQUESTER_ENTRA_NIGHTLY: 'false' })).toBe(false);
    expect(nightlyEnabled({ NODE_ENV: 'test' })).toBe(false);
  });
});

describe('the directory check (a real lookup of a known-good address)', () => {
  beforeEach(() => {
    azureMock.isConfigured.mockReturnValue(true);
    azureMock.getAccessToken.mockResolvedValue('token');
    graphMock.isConfigured.mockReturnValue(false);
    prismaMock.requester.findFirst.mockResolvedValue({ email: 'kim.known@ourco.example' });
  });

  test('looks up the requester synced most recently; a profile back is ok', async () => {
    const lookup = jest.fn(async () => ({ jobTitle: 'Analyst' }));
    expect(await directoryPreflight({ lookup })).toEqual({ ok: true, check: 'lookup' });
    expect(lookup).toHaveBeenCalledWith('kim.known@ourco.example');
    expect(prismaMock.requester.findFirst.mock.calls[0][0]).toMatchObject({
      where: { isActive: true, unattended: false, entraMissingAt: null, entraProfileSyncedAt: { not: null } },
      orderBy: { entraProfileSyncedAt: 'desc' },
    });
  });

  test('a 403/429/5xx (the lookup says "no profile") is a failed check, not a miss', async () => {
    expect(await directoryPreflight({ lookup: async () => null })).toEqual({ ok: false, reason: 'lookup_failed' });
  });

  test('sign-in failing, or no directory configured: not ok', async () => {
    azureMock.getAccessToken.mockRejectedValue(new Error('invalid_client'));
    expect(await directoryPreflight({ lookup: async () => ({}) })).toMatchObject({ ok: false, reason: 'auth_failed' });
    azureMock.isConfigured.mockReturnValue(false);
    expect(await directoryPreflight({ lookup: async () => ({}) })).toEqual({ ok: false, reason: 'not_configured' });
  });

  test('no synced requester yet (a fresh database): a working sign-in is enough', async () => {
    prismaMock.requester.findFirst.mockResolvedValue(null);
    expect(await directoryPreflight({ lookup: async () => null })).toEqual({ ok: true, check: 'sign_in_only' });
  });
});