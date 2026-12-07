import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { formatInTimeZone } from 'date-fns-tz';

/**
 * Analytics performance (Dec 2026: visiting Analytics slowed the whole site):
 *   - at most two analytics computations at once (semaphore), queued ones
 *     leave on abort without touching the database
 *   - an aborted request's computation is abandoned and never cached
 *   - stale hits serve stale and recompute at most once per key; long ranges
 *     keep a 20-minute stale window and recompute at most every 10 minutes
 *   - Insights built from stale sections carries their age (dataAsOf)
 *   - Insights reuses cached (fresh or stale) sections instead of recomputing
 *   - insight drilldowns carry ids/counts, team rows no photos
 *   - the analytics pool URL, the fast local-date bucketing, the request
 *     abort signal (res 'close', never req 'close')
 * All data invented.
 */

// A permissive Prisma stand-in: every model method resolves empty unless a
// test overrides it; every call is recorded.
const calls = [];
const overrides = new Map();
const emptyFor = (method) => {
  if (method === 'count') return 0;
  if (method === 'findUnique' || method === 'findFirst') return null;
  return [];
};
const modelProxy = (model) => new Proxy({}, {
  get: (_t, method) => (...args) => {
    calls.push(`${model}.${String(method)}`);
    const fn = overrides.get(`${model}.${String(method)}`);
    return fn ? fn(...args) : Promise.resolve(emptyFor(String(method)));
  },
});
const prismaMock = new Proxy({}, {
  get: (_t, prop) => {
    if (prop === '$queryRaw' || prop === '$queryRawUnsafe') {
      return () => { calls.push(String(prop)); return Promise.resolve([]); };
    }
    if (prop === 'then') return undefined;
    return modelProxy(String(prop));
  },
});

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const BASES = { Open: ['Open'], Pending: ['Pending'], Resolved: ['Resolved'], Closed: ['Closed'] };
jest.unstable_mockModule('../src/services/statusService.js', () => ({
  default: {
    statusNamesForBase: jest.fn(async (_ws, bases) => (Array.isArray(bases) ? bases : [bases]).flatMap((b) => BASES[b] || [])),
    resolveBaseStatus: jest.fn(async (_ws, s) => s),
    baseStatusSets: jest.fn(async () => null),
  },
}));

const analytics = await import('../src/services/analyticsService.js');
const {
  getTeamBalance, getOverview, getDemandFlow, getQuality, getAutomationOps, getCategoryIntelligence, getInsights,
  analyticsLimiter, _resetAnalyticsCache, _analyticsCacheState, isLongRangeQuery, groupKey,
  categoryDrilldownRows, technicianDrilldownRows,
} = analytics;
const { createLimiter } = await import('../src/utils/concurrencyLimiter.js');
const { requestAbortSignal, RequestAbortedError, isAbortError } = await import('../src/utils/requestAbort.js');
const {
  buildAnalyticsDatabaseUrl, usesPgBouncer, expectedSessionSettings, describeSessionCheck, pgDurationMs, pgMemoryKb,
} = await import('../src/services/analyticsPrisma.js');
const {
  localDateParts, _tzDatePartsCacheStats, _resetTzDatePartsCache, MAX_ZONES, MAX_TOTAL_SLOTS,
} = await import('../src/utils/tzDateParts.js');
const { default: analyticsRouter } = await import('../src/routes/analytics.routes.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const TZ = 'America/Vancouver';
const week = (start = '2026-09-01', end = '2026-09-07') => ({ range: 'custom', start, end, timezone: TZ, compare: 'none' });
const count = (name) => calls.filter((c) => c === name).length;
const flush = async (n = 6) => { for (let i = 0; i < n; i += 1) await new Promise((r) => setImmediate(r)); };
const waitFor = async (cond, ms = 1000) => {
  const until = performance.now() + ms;
  while (!cond() && performance.now() < until) await new Promise((r) => setTimeout(r, 5));
};
function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

let now = 1_800_000_000_000;
beforeEach(() => {
  calls.length = 0;
  overrides.clear();
  _resetAnalyticsCache();
  now = 1_800_000_000_000;
  jest.spyOn(Date, 'now').mockImplementation(() => now);
});
afterEach(() => {
  jest.restoreAllMocks();
});

describe('concurrency limiter', () => {
  test('runs at most `max` tasks at once, FIFO', async () => {
    const limiter = createLimiter(2);
    let running = 0;
    let peak = 0;
    const gates = [deferred(), deferred(), deferred(), deferred()];
    const order = [];
    const tasks = gates.map((gate, i) => limiter.run(async () => {
      running += 1; peak = Math.max(peak, running); order.push(i);
      await gate.promise;
      running -= 1;
      return i;
    }));
    await flush();
    expect(limiter.active).toBe(2);
    expect(limiter.waiting).toBe(2);
    gates.forEach((g) => g.resolve());
    expect(await Promise.all(tasks)).toEqual([0, 1, 2, 3]);
    expect(peak).toBe(2);
    expect(order).toEqual([0, 1, 2, 3]);
    expect(limiter.active).toBe(0);
  });

  test('a queued task whose signal fires leaves the queue and never runs', async () => {
    const limiter = createLimiter(1);
    const gate = deferred();
    const first = limiter.run(() => gate.promise);
    const controller = new AbortController();
    const ran = jest.fn();
    const queued = limiter.run(ran, { signal: controller.signal });
    await flush();
    expect(limiter.waiting).toBe(1);
    controller.abort();
    await expect(queued).rejects.toBeInstanceOf(RequestAbortedError);
    expect(limiter.waiting).toBe(0);
    gate.resolve('done');
    await expect(first).resolves.toBe('done');
    expect(ran).not.toHaveBeenCalled();
  });

  test('Analytics allows two computations per instance', () => {
    expect(analyticsLimiter.max).toBe(2);
  });
});

describe('semaphore around analytics computations', () => {
  test('four different Team Balance computes: at most two hit the database at once', async () => {
    let inFlight = 0;
    let peak = 0;
    const gates = [];
    overrides.set('technician.findMany', () => {
      inFlight += 1; peak = Math.max(peak, inFlight);
      const gate = deferred();
      gates.push(gate);
      return gate.promise.then(() => { inFlight -= 1; return []; });
    });
    const runs = ['01', '08', '15', '22'].map((d) => getTeamBalance(1, week(`2026-08-${d}`, `2026-08-${String(Number(d) + 6).padStart(2, '0')}`)));
    await flush();
    expect(peak).toBe(2);
    expect(analyticsLimiter.active).toBe(2);
    expect(analyticsLimiter.waiting).toBe(2);
    for (let i = 0; i < 4; i += 1) {
      for (let k = 0; k < 50 && !gates[i]; k += 1) await flush(1);
      expect(inFlight).toBeLessThanOrEqual(2);
      gates[i].resolve();
    }
    const results = await Promise.all(runs);
    expect(results).toHaveLength(4);
    expect(peak).toBe(2);
    expect(analyticsLimiter.active).toBe(0);
  });
});

describe('aborted requests', () => {
  test('an aborted compute rejects at once, is abandoned, and is never cached', async () => {
    const gate = deferred();
    overrides.set('technician.findMany', () => gate.promise.then(() => [{ id: 5, name: 'Dana Example', email: 'dana@example.test' }]));
    const controller = new AbortController();
    const pending = getTeamBalance(1, week(), { signal: controller.signal });
    await flush();
    controller.abort();
    expect(isAbortError(await (pending).catch((e) => e))).toBe(true);
    expect(_analyticsCacheState().pending).toBe(0);
    // The database read finishes later; the abandoned compute stops at its
    // next stage check and caches nothing.
    gate.resolve();
    await flush();
    expect(analyticsLimiter.active).toBe(0);
    const before = count('technician.findMany');
    overrides.delete('technician.findMany');
    const fresh = await getTeamBalance(1, week());
    expect(count('technician.findMany')).toBe(before + 1); // recomputed, not served from cache
    expect(fresh.technicians).toEqual([]);
  });

  test('one leaving waiter does not abandon a compute another request still waits on', async () => {
    const gate = deferred();
    overrides.set('technician.findMany', () => gate.promise.then(() => []));
    const a = new AbortController();
    const first = getTeamBalance(1, week(), { signal: a.signal });
    const second = getTeamBalance(1, week(), { signal: new AbortController().signal });
    await flush();
    a.abort();
    expect(isAbortError(await (first).catch((e) => e))).toBe(true);
    gate.resolve();
    await expect(second).resolves.toMatchObject({ summary: expect.any(Object) });
    expect(count('technician.findMany')).toBe(1);
    // ...and that completed result is cached.
    await getTeamBalance(1, week());
    expect(count('technician.findMany')).toBe(1);
  });

  test('an already-aborted request starts nothing', async () => {
    const controller = new AbortController();
    controller.abort();
    expect(isAbortError(await (getOverview(1, week(), { signal: controller.signal })).catch((e) => e))).toBe(true);
    expect(calls).toHaveLength(0);
  });
});

describe('stale-while-revalidate', () => {
  test('a stale hit serves stale and starts at most ONE recompute per key', async () => {
    await getTeamBalance(1, week());
    expect(count('technician.findMany')).toBe(1);
    now += 61_000;
    const gate = deferred();
    overrides.set('technician.findMany', () => gate.promise.then(() => []));
    const [a, b, c] = await Promise.all([getTeamBalance(1, week()), getTeamBalance(1, week()), getTeamBalance(1, week())]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    await flush();
    expect(count('technician.findMany')).toBe(2);
    gate.resolve();
    await flush();
    expect(_analyticsCacheState().pending).toBe(0);
  });

  test('an aborted request never starts a stale recompute', async () => {
    await getTeamBalance(1, week());
    now += 61_000;
    const controller = new AbortController();
    controller.abort();
    expect(isAbortError(await (getTeamBalance(1, week(), { signal: controller.signal })).catch((e) => e))).toBe(true);
    await flush();
    expect(count('technician.findMany')).toBe(1);
  });

  test('long ranges do not recompute on a stale hit within 10 minutes', async () => {
    const longRange = week('2026-02-01', '2026-08-31');
    expect(isLongRangeQuery(longRange)).toBe(true);
    expect(isLongRangeQuery({ range: '12m' })).toBe(true);
    expect(isLongRangeQuery({ range: '90d' })).toBe(false);
    expect(isLongRangeQuery(week())).toBe(false);

    const first = await getTeamBalance(1, longRange);
    expect(count('technician.findMany')).toBe(1);
    for (const step of [61_000, 120_000, 200_000, 150_000]) {
      now += step; // up to ~9 minutes later: stale, but no recompute
      expect(await getTeamBalance(1, longRange)).toBe(first);
      await flush();
    }
    expect(count('technician.findMany')).toBe(1);
    // Past 10 minutes: still served stale (20-minute window), and ONE
    // background recompute starts — no cold foreground compute.
    now += 70_000;
    expect(await getTeamBalance(1, longRange)).toBe(first);
    expect(await getTeamBalance(1, longRange)).toBe(first);
    await flush();
    expect(count('technician.findMany')).toBe(2);
  });

  test('a long-range entry is still served stale at 19 minutes', async () => {
    const longRange = { range: '12m', timezone: TZ, compare: 'none' };
    const first = await getQuality(1, longRange);
    now += 19 * 60_000;
    expect(await getQuality(1, longRange)).toBe(first);
  });
});

describe('Insights reuses cached sections', () => {
  test('with all six sections cached, Insights reads nothing from the database', async () => {
    const q = week();
    await Promise.all([
      getOverview(1, q), getDemandFlow(1, q), getTeamBalance(1, q),
      getQuality(1, q), getAutomationOps(1, q), getCategoryIntelligence(1, q),
    ]);
    const before = calls.length;
    const result = await getInsights(1, q);
    expect(result.insights).toBeDefined();
    expect(calls.length).toBe(before);
  });

  test('stale sections are used as they are: no section recompute from Insights', async () => {
    const q = week();
    await getInsights(1, q); // cold: computes the six sections once
    const before = calls.length;
    now += 90_000; // everything stale now
    await getInsights(1, q);
    await flush(12);
    // Insights' own background refresh reused the stale sections.
    expect(calls.length).toBe(before);
    expect(_analyticsCacheState().pending).toBe(0);
  });

  test('Insights built from stale sections says how old its data is (metadata.dataAsOf)', async () => {
    const q = week();
    const t0 = now;
    await Promise.all([
      getOverview(1, q), getDemandFlow(1, q), getTeamBalance(1, q),
      getQuality(1, q), getAutomationOps(1, q), getCategoryIntelligence(1, q),
    ]);
    now += 120_000; // sections are 2 minutes old (stale)
    const result = await getInsights(1, q);
    expect(result.metadata.dataAsOf).toBe(new Date(t0).toISOString());
    // ...and the insights entry is dated by it: already stale, so the next
    // read starts a (database-free) refresh instead of counting it as fresh.
    const again = await getInsights(1, q);
    expect(again).toBe(result);
    await flush(12);
    expect(_analyticsCacheState().pending).toBe(0);
  });
});

describe('payload trimming', () => {
  test('team rows carry no photo; the technician read does not select one', async () => {
    let select = null;
    overrides.set('technician.findMany', (args) => {
      select = args.select;
      return Promise.resolve([{ id: 7, name: 'Robin Example', email: 'robin@example.test', photoUrl: 'data:image/png;base64,AAAA' }]);
    });
    const res = await getTeamBalance(1, week());
    expect(select.photoUrl).toBeUndefined();
    expect(res.technicians[0]).not.toHaveProperty('photoUrl');
    expect(res.technicians[0]).toMatchObject({ technicianId: 7, name: 'Robin Example' });
  });

  test('category drilldowns are ids + counts (no recent-ticket lists), capped at 15', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      key: `subcategory:${i}`, categoryKey: 'category:1', categoryId: 1, subcategoryId: i, name: `Cat ${i}`,
      created: 30 - i, open: 2, overdue: 1, reviewNeeded: 0, unmapped: 0, resolutionSample: 5,
      medianResolutionHours: 3, p90ResolutionHours: 80, automationRuns: 6, automationFailures: 2, automationFailureRatePct: 33.3,
      recentTickets: Array.from({ length: 15 }, (_, n) => ({ id: n, subject: 'Invented ticket' })),
      assignmentMix: { selfPicked: 1 },
    }));
    const out = categoryDrilldownRows(rows);
    expect(out).toHaveLength(15);
    expect(out[0]).not.toHaveProperty('recentTickets');
    expect(out[0]).not.toHaveProperty('assignmentMix');
    expect(out[0]).toMatchObject({ key: 'subcategory:0', name: 'Cat 0', created: 30, p90ResolutionHours: 80, automationFailureRatePct: 33.3 });
  });

  test('technician drilldowns keep the panel columns and drop everything else', () => {
    const [row] = technicianDrilldownRows([{
      technicianId: 3, name: 'Sam Example', email: 'sam@example.test', photoUrl: 'data:x', assigned: 9, openNow: 2,
      pendingNow: 1, parkedNow: 0, closed: 6, rejected: 0, availableDays: 4, assignedPerAvailableDay: 2.3,
      leaveDays: 1, wfhDays: 0, topCategories: [{ name: 'X', count: 3 }],
    }]);
    expect(row).toEqual({
      technicianId: 3, name: 'Sam Example', assigned: 9, openNow: 2, pendingNow: 1, parkedNow: 0, closed: 6,
      rejected: 0, availableDays: 4, assignedPerAvailableDay: 2.3, leaveDays: 1, wfhDays: 0,
    });
  });

  test('Overview reads the range rows once (periodCounts reuses the shared read)', async () => {
    await getOverview(1, week());
    // shared range read + open tickets + csat read = 3 findMany, plus 1 count.
    expect(count('ticket.findMany')).toBe(3);
    expect(count('ticket.count')).toBe(1);
  });

  test('Demand & Flow reads created and range rows once each (no demand-only copy)', async () => {
    await getDemandFlow(1, week());
    expect(count('ticket.findMany')).toBe(2);
  });
});

describe('analytics pool URL', () => {
  test('caps connections, sets pool timeout, application name and session options', () => {
    const url = buildAnalyticsDatabaseUrl('postgresql://user:p%40ss@db.example.test:5432/app?sslmode=require&connection_limit=15');
    const parsed = new URL(url);
    expect(parsed.searchParams.get('connection_limit')).toBe('3');
    expect(parsed.searchParams.get('pool_timeout')).toBe('30');
    expect(parsed.searchParams.get('sslmode')).toBe('require');
    expect(parsed.searchParams.get('application_name')).toBe('ticket-pulse-analytics');
    expect(parsed.searchParams.get('options')).toBe('-c statement_timeout=30000 -c work_mem=32MB');
    // Spaces travel as %20 and '=' as %3D (libpq-style), the password is untouched.
    expect(url).toContain('options=-c%20statement_timeout%3D30000%20-c%20work_mem%3D32MB');
    expect(url).toContain('user:p%40ss@db.example.test:5432/app');
  });

  test('an explicit ANALYTICS_DATABASE_URL keeps its own parameters', () => {
    const url = buildAnalyticsDatabaseUrl('postgres://u:p@h/app?connection_limit=5&options=-c%20statement_timeout%3D10000', { override: false });
    const parsed = new URL(url);
    expect(parsed.searchParams.get('connection_limit')).toBe('5');
    expect(parsed.searchParams.get('options')).toBe('-c statement_timeout=10000 -c work_mem=32MB');
  });

  test('behind PgBouncer (port 6432 or pgbouncer=true) no options are added', () => {
    for (const base of ['postgresql://u:p@db.example.test:6432/app', 'postgresql://u:p@db.example.test:5432/app?pgbouncer=true']) {
      expect(usesPgBouncer(base)).toBe(true);
      const parsed = new URL(buildAnalyticsDatabaseUrl(base));
      expect(parsed.searchParams.has('options')).toBe(false);
      expect(parsed.searchParams.get('connection_limit')).toBe('3');
      expect(expectedSessionSettings(parsed.toString())).toBeNull();
    }
    expect(usesPgBouncer('postgresql://u:p@db.example.test:5432/app')).toBe(false);
  });

  test('the session check compares the effective settings with what the URL asked for', () => {
    const asked = expectedSessionSettings(buildAnalyticsDatabaseUrl('postgresql://u:p@h:5432/app'));
    expect(asked).toEqual({ statementTimeoutMs: 30000, workMemKb: 32768 });
    const good = [{ name: 'statement_timeout', setting: '30000', unit: 'ms' }, { name: 'work_mem', setting: '32768', unit: 'kB' }];
    expect(describeSessionCheck(asked, good).ok).toBe(true);
    const defaults = [{ name: 'statement_timeout', setting: '0', unit: 'ms' }, { name: 'work_mem', setting: '4096', unit: 'kB' }];
    expect(describeSessionCheck(asked, defaults).ok).toBe(false);
    // An explicit URL asking for other values is checked against THOSE values.
    const custom = expectedSessionSettings(buildAnalyticsDatabaseUrl('postgres://u:p@h/app?options=-c%20statement_timeout%3D10s%20-c%20work_mem%3D64MB', { override: false }));
    expect(custom).toEqual({ statementTimeoutMs: 10000, workMemKb: 65536 });
    expect(describeSessionCheck(custom, [{ name: 'statement_timeout', setting: '10000', unit: 'ms' }, { name: 'work_mem', setting: '65536', unit: 'kB' }]).ok).toBe(true);
    expect(pgDurationMs('1min')).toBe(60000);
    expect(pgMemoryKb('1GB')).toBe(1048576);
  });

  test('rejects what is not a Postgres URL', () => {
    expect(buildAnalyticsDatabaseUrl('')).toBeNull();
    expect(buildAnalyticsDatabaseUrl('not a url')).toBeNull();
    expect(buildAnalyticsDatabaseUrl('mysql://u:p@h/db')).toBeNull();
  });
});

describe('fast local-date bucketing', () => {
  test('matches formatInTimeZone exactly across a year, DST edges included', () => {
    // Every ~4h13m through 2026 (plus dense sampling around Vancouver's
    // March change) in zones with odd offsets and DST rules. formatInTimeZone
    // is the slow reference, so the sample stays modest.
    const start = Date.UTC(2026, 0, 1, 0, 7, 13);
    const samples = [];
    for (let ms = start; ms < start + 366 * 864e5; ms += 253 * 60 * 1000 + 11_000) samples.push(ms);
    const edge = Date.UTC(2026, 2, 8, 10, 0, 0);
    for (let ms = edge - 3 * 3600_000; ms < edge + 3 * 3600_000; ms += 7 * 60 * 1000) samples.push(ms);
    const zones = [TZ, 'America/Toronto', 'Asia/Kathmandu', 'Australia/Lord_Howe', 'Pacific/Kiritimati'];
    const mismatches = [];
    for (const zone of zones) {
      for (const ms of samples) {
        const d = new Date(ms);
        const p = localDateParts(d, zone);
        const got = `${p.dayKey} ${p.hour} ${p.weekday} ${p.monthKey}`;
        const want = `${formatInTimeZone(d, zone, 'yyyy-MM-dd')} ${formatInTimeZone(d, zone, 'HH')} ${formatInTimeZone(d, zone, 'EEE')} ${formatInTimeZone(d, zone, 'yyyy-MM')}`;
        if (got !== want) mismatches.push(`${zone} ${d.toISOString()}: ${got} != ${want}`);
      }
    }
    expect(mismatches).toEqual([]);
  });

  test('instants either side of the March 2026 Vancouver change', () => {
    // 2026-03-08 10:00 UTC = 02:00 PST → clocks jump to 03:00 PDT.
    expect(localDateParts(new Date('2026-03-08T09:59:59Z'), TZ)).toMatchObject({ dayKey: '2026-03-08', hour: '01' });
    expect(localDateParts(new Date('2026-03-08T10:00:00Z'), TZ)).toMatchObject({ dayKey: '2026-03-08', hour: '03' });
    // Late evening Pacific is still the same Pacific day, not the UTC day.
    expect(localDateParts(new Date('2026-12-02T06:30:00Z'), TZ).dayKey).toBe(formatInTimeZone(new Date('2026-12-02T06:30:00Z'), TZ, 'yyyy-MM-dd'));
  });

  test('the cache is bounded: at most 8 zones (least recently used goes) and 200k slots in total', () => {
    _resetTzDatePartsCache();
    const zones = ['America/Vancouver', 'America/Toronto', 'Europe/London', 'Asia/Tokyo', 'Australia/Sydney',
      'America/Chicago', 'Europe/Berlin', 'Asia/Kolkata', 'America/Halifax', 'Pacific/Auckland'];
    const d = new Date('2026-06-01T12:00:00Z');
    for (const zone of zones) localDateParts(d, zone);
    localDateParts(d, zones[2]); // touch: London becomes most recently used
    localDateParts(d, 'America/Denver');
    const stats = _tzDatePartsCacheStats();
    expect(MAX_ZONES).toBe(8);
    expect(stats.zones).toBe(8);
    expect(stats.zoneNames).toContain('Europe/London');
    expect(stats.zoneNames).toContain('America/Denver');
    expect(stats.zoneNames).not.toContain('America/Vancouver');
    // An unknown zone throws and caches nothing.
    expect(() => localDateParts(d, 'Not/AZone')).toThrow(RangeError);
    expect(_tzDatePartsCacheStats().zones).toBe(8);

    _resetTzDatePartsCache();
    localDateParts(d, 'Asia/Tokyo');
    const start = Date.UTC(2020, 0, 1);
    for (let i = 0; i < MAX_TOTAL_SLOTS + 5000; i += 1) localDateParts(new Date(start + i * 15 * 60 * 1000), TZ);
    const after = _tzDatePartsCacheStats();
    expect(after.totalSlots).toBeLessThanOrEqual(MAX_TOTAL_SLOTS);
    expect(after.zoneNames).not.toContain('Asia/Tokyo'); // the other zone went first
    // Results stay correct after eviction.
    const probe = new Date('2026-03-08T10:00:00Z');
    expect(localDateParts(probe, TZ)).toMatchObject({ dayKey: '2026-03-08', hour: '03' });
  });

  test('groupKey day / week / month agree with the date-fns answers', () => {
    const d = new Date('2026-09-03T05:15:00Z'); // Sep 2 evening Pacific (a Wednesday)
    expect(groupKey(d, { groupBy: 'day', timezone: TZ })).toBe('2026-09-02');
    expect(groupKey(d, { groupBy: 'week', timezone: TZ })).toBe('2026-08-31');
    expect(groupKey(d, { groupBy: 'month', timezone: TZ })).toBe('2026-09');
    expect(groupKey(null, { groupBy: 'day', timezone: TZ })).toBe('unknown');
  });
});

describe('request abort signal', () => {
  function app(handler) {
    const a = express();
    a.get('/probe', handler);
    return a;
  }

  test('a normal request is NOT aborted (req emits close early; res is what we watch)', async () => {
    let aborted = null;
    const res = await request(app(async (req, res) => {
      const signal = requestAbortSignal(req, res);
      await new Promise((r) => setTimeout(r, 30));
      aborted = signal.aborted;
      res.json({ ok: true });
    })).get('/probe');
    expect(res.status).toBe(200);
    expect(aborted).toBe(false);
  });

  test('a client that hangs up fires the signal', async () => {
    const fired = deferred();
    const a = app((req, res) => {
      const signal = requestAbortSignal(req, res);
      signal.addEventListener('abort', () => fired.resolve(signal.reason));
    });
    await request(a).get('/probe').timeout(60).catch(() => {});
    const reason = await fired.promise;
    expect(isAbortError(reason)).toBe(true);
  });
});

describe('analytics routes', () => {
  function analyticsApp() {
    const a = express();
    a.use((req, _res, next) => { req.workspaceId = 1; next(); });
    a.use('/analytics', analyticsRouter);
    a.use(errorHandler);
    return a;
  }

  test('serves a computed section', async () => {
    const res = await request(analyticsApp()).get('/analytics/team-balance').query(week());
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.summary).toBeDefined();
  });

  test('a client that leaves mid-compute abandons it: nothing cached, next visit recomputes', async () => {
    const gate = deferred();
    overrides.set('technician.findMany', () => gate.promise.then(() => []));
    await request(analyticsApp()).get('/analytics/team-balance').query(week()).timeout(80).catch(() => {});
    await waitFor(() => _analyticsCacheState().pending === 0);
    expect(_analyticsCacheState().pending).toBe(0);
    gate.resolve();
    await flush();
    overrides.delete('technician.findMany');
    const before = count('technician.findMany');
    const res = await request(analyticsApp()).get('/analytics/team-balance').query(week());
    expect(res.status).toBe(200);
    expect(count('technician.findMany')).toBe(before + 1);
  });

  test('a statement timeout answers 503 busy, not a 500', async () => {
    overrides.set('technician.findMany', () => Promise.reject(new Error('canceling statement due to statement timeout')));
    const res = await request(analyticsApp()).get('/analytics/team-balance').query(week());
    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
  });
});
