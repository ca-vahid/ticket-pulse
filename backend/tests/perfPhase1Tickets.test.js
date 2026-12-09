import { jest } from '@jest/globals';

/**
 * Perf plan Phase 1 (6 Dec 2026) — ticketService:
 *  - header search: requester ids pre-resolved, capped count
 *  - list rows and /tickets/meta carry no technician photos
 *  - /tickets/meta cached per workspace, invalidated on writes; impact/urgency is an existence check
 *  - list facets run in parallel and are cached 15 s per query (paging excluded)
 *  - stat cards: history counts recompute at most once per floor
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  queueCardConfig: { findUnique: jest.fn(), upsert: jest.fn() },
  ticketFormConfig: { findUnique: jest.fn(), upsert: jest.fn(), delete: jest.fn() },
  userPreference: { findUnique: jest.fn(), upsert: jest.fn() },
  customFieldDefinition: { findMany: jest.fn().mockResolvedValue([]) },
  ticket: { create: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn(), count: jest.fn(), findMany: jest.fn(), groupBy: jest.fn() },
  competencyCategory: { findFirst: jest.fn(), findMany: jest.fn() },
  group: { findFirst: jest.fn(), findMany: jest.fn() },
  requester: { findUnique: jest.fn() },
  approvalCategory: { findMany: jest.fn().mockResolvedValue([]) },
  ticketTag: { findMany: jest.fn().mockResolvedValue([]) },
  categoryGroupLink: { findMany: jest.fn().mockResolvedValue([]) },
  ticketTypeDefinition: { findMany: jest.fn().mockResolvedValue([]) },
  ticketStatusDefinition: {
    findMany: jest.fn().mockResolvedValue([
      { id: 1, workspaceId: 7, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
      { id: 2, workspaceId: 7, name: 'Pending', baseStatus: 'Pending', sortOrder: 1, isSystem: true, isActive: true },
      { id: 3, workspaceId: 7, name: 'Resolved', baseStatus: 'Resolved', sortOrder: 2, isSystem: true, isActive: true },
      { id: 4, workspaceId: 7, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
    ]),
  },
  slaPolicy: { findFirst: jest.fn() },
  workspaceAccess: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
  assignmentConfig: { findUnique: jest.fn().mockResolvedValue(null) },
  teamForward: { findMany: jest.fn().mockResolvedValue([]) },
  $queryRaw: jest.fn(),
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { evaluate: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: { listForTicket: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  default: { emitTicketEvent: jest.fn(), emitTicketLifecycleNotifications: jest.fn() },
}));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: { sendEmail: jest.fn() } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({ default: { runPipeline: jest.fn() } }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { getUserProfile: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({
  default: {
    enqueueTicketCreate: jest.fn(), enqueueFieldSync: jest.fn(), enqueueThreadEntry: jest.fn(),
    reconcileTicket: jest.fn(), getClient: jest.fn(), getInteractiveClient: jest.fn(),
  },
}));
jest.unstable_mockModule('../src/services/ticketMergeService.js', () => ({ default: { mergedInto: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/scheduledTicketService.js', () => ({ default: {} }));

const {
  default: ticketService, invalidateTicketMetaCache, markQueueStatsDirty, _resetListFacetsCache,
} = await import('../src/services/ticketService.js');

const empty = () => new Map();
function stubRowLookups() {
  for (const name of ['_lastPublicEntryIncoming', '_aiRunStateByTicket', '_aiBypassByTicket', '_approvalStateByTicket', '_combinedIntoByTicket', '_mentionsOfMeByTicket']) {
    jest.spyOn(ticketService, name).mockResolvedValue(empty());
  }
  jest.spyOn(ticketService, '_openProposalTicketIds').mockResolvedValue(new Set());
  jest.spyOn(ticketService, '_hideAiSuggestionsFor').mockResolvedValue(true);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  prismaMock.workspace.findUnique.mockResolvedValue({ id: 7, name: 'IT', isActive: true, nativeTicketingEnabled: true, defaultTimezone: 'America/Vancouver' });
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.ticket.count.mockResolvedValue(0);
  prismaMock.ticket.groupBy.mockResolvedValue([]);
  prismaMock.ticket.findFirst.mockResolvedValue(null);
  prismaMock.group.findMany.mockResolvedValue([]);
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.competencyCategory.findMany.mockResolvedValue([]);
  _resetListFacetsCache();
  invalidateTicketMetaCache();
});

describe('header search support in listTickets', () => {
  test('pre-resolved requester ids replace the per-row requester subquery', async () => {
    const where = await ticketService.buildListWhere(7, { q: 'dana' }, { qRequesterIds: [3, 4, 'x', -1] });
    const textClause = where.AND.find((c) => Array.isArray(c.OR) && c.OR.some((o) => o.subject));
    expect(textClause.OR).toEqual([
      { subject: { contains: 'dana', mode: 'insensitive' } },
      { requesterId: { in: [3, 4] } },
    ]);
    expect(JSON.stringify(textClause)).not.toContain('"requester"');
  });

  test('without pre-resolved ids the list keeps the requester name/email match', async () => {
    const where = await ticketService.buildListWhere(7, { q: 'dana' });
    const textClause = where.AND.find((c) => Array.isArray(c.OR) && c.OR.some((o) => o.subject));
    expect(textClause.OR).toEqual(expect.arrayContaining([
      { requester: { is: { name: { contains: 'dana', mode: 'insensitive' } } } },
      { requester: { is: { email: { contains: 'dana', mode: 'insensitive' } } } },
    ]));
  });

  test('a query string can never inject requester ids', async () => {
    const where = await ticketService.buildListWhere(7, { q: 'dana', qRequesterIds: ['99'] });
    expect(JSON.stringify(where)).not.toContain('"requesterId"');
  });

  test('countCap reads at most cap + 1 ids and flags the capped total', async () => {
    stubRowLookups();
    prismaMock.ticket.findMany.mockImplementation(async (args) => (
      args.select?.id && !args.include ? Array.from({ length: args.take }, (_, i) => ({ id: i + 1 })) : []
    ));
    const result = await ticketService.listTickets(7, { q: 'password', pageSize: 7 }, { countCap: 200 });
    expect(prismaMock.ticket.count).not.toHaveBeenCalled();
    const idRead = prismaMock.ticket.findMany.mock.calls.find(([a]) => a.select?.id && !a.include)[0];
    expect(idRead.take).toBe(201);
    expect(result.total).toBe(200);
    expect(result.totalCapped).toBe(true);
  });

  test('an uncapped list still counts exactly', async () => {
    stubRowLookups();
    prismaMock.ticket.count.mockResolvedValue(42);
    const result = await ticketService.listTickets(7, { pageSize: 25 });
    expect(result.total).toBe(42);
    expect(result.totalCapped).toBeUndefined();
  });

  test('D1: createdWithin=365d keeps open work plus the last 12 months', async () => {
    const where = await ticketService.buildListWhere(7, { q: 'vpn', createdWithin: '365d' });
    const windowClause = where.AND.find((c) => Array.isArray(c.OR) && c.OR.some((o) => o.createdAt));
    const since = windowClause.OR.find((o) => o.createdAt).createdAt.gte;
    const days = (Date.now() - since.getTime()) / 86400e3;
    expect(days).toBeGreaterThan(364);
    expect(days).toBeLessThan(367);
    expect(windowClause.OR).toEqual(expect.arrayContaining([{ status: { in: ['Open', 'Pending'] } }]));
  });
});

describe('no technician photos in hot JSON', () => {
  test('list rows select the assignee without photoUrl', async () => {
    stubRowLookups();
    await ticketService.listTickets(7, { pageSize: 25 });
    const listRead = prismaMock.ticket.findMany.mock.calls.find(([a]) => a.include)[0];
    expect(listRead.include.assignedTech.select).not.toHaveProperty('photoUrl');
    expect(listRead.include.assignedTech.select).toMatchObject({ id: true, name: true });
  });

  test('/tickets/meta technicians and members carry no photoUrl; photos come from getTechnicianPhotos', async () => {
    prismaMock.technician.findMany.mockImplementation(async ({ select }) => [{ id: 5, name: 'Dana Field', email: 'dana@example.com', origin: 'freshservice', ...(select.photoUrl ? { photoUrl: 'data:image/png;base64,AAA' } : {}) }]);
    prismaMock.workspaceAccess.findMany.mockResolvedValue([{ email: 'dana@example.com', role: 'admin' }]);
    const meta = await ticketService.getMeta(7);
    for (const [args] of prismaMock.technician.findMany.mock.calls) expect(args.select).not.toHaveProperty('photoUrl');
    expect(meta.technicians[0]).not.toHaveProperty('photoUrl');
    expect(meta.members[0]).toMatchObject({ email: 'dana@example.com', technicianId: 5 });
    expect(meta.members[0]).not.toHaveProperty('photoUrl');

    prismaMock.technician.findMany.mockResolvedValueOnce([{ id: 5, name: 'Dana Field', photoUrl: 'data:image/png;base64,AAA' }]);
    await expect(ticketService.getTechnicianPhotos(7)).resolves.toEqual([{ id: 5, name: 'Dana Field', photoUrl: 'data:image/png;base64,AAA' }]);
    expect(prismaMock.technician.findMany.mock.calls.at(-1)[0].where).toEqual({ workspaceId: 7, photoUrl: { not: null } });
  });

  // QA 12-08 #5 (review): the old switch is derived from the visibility level,
  // so meta.aiSuggestionsForBasic can never disagree with what the server sends.
  test('meta.aiSuggestionsForBasic follows the AI visibility level', async () => {
    const cases = [
      [null, true], // no config row: default (shown)
      [{ aiSuggestionsForBasic: true, aiVisibilityLevel: null }, true],
      [{ aiSuggestionsForBasic: false, aiVisibilityLevel: null }, false],
      [{ aiSuggestionsForBasic: true, aiVisibilityLevel: 0 }, false], // drifted row: the level wins
      [{ aiSuggestionsForBasic: false, aiVisibilityLevel: 2 }, true],
    ];
    for (const [row, expected] of cases) {
      prismaMock.assignmentConfig.findUnique.mockResolvedValueOnce(row);
      const meta = await ticketService.getMeta(7);
      expect(meta.aiSuggestionsForBasic).toBe(expected);
    }
    prismaMock.assignmentConfig.findUnique.mockResolvedValue(null);
  });

  test('hasImpactUrgency is an existence check, not a count', async () => {
    prismaMock.ticket.findFirst.mockResolvedValueOnce({ id: 1 });
    const meta = await ticketService.getMeta(7);
    expect(meta.hasImpactUrgency).toBe(true);
    const probe = prismaMock.ticket.findFirst.mock.calls[0][0];
    expect(probe).toEqual({ where: { workspaceId: 7, OR: [{ impact: { not: null } }, { urgency: { not: null } }] }, select: { id: true } });
    expect(prismaMock.ticket.count).not.toHaveBeenCalled();
  });
});

describe('/tickets/meta cache', () => {
  afterEach(() => { ticketService.metaCacheTtlMs = undefined; });

  test('one build per workspace inside the TTL, shared by concurrent asks; invalidation rebuilds', async () => {
    ticketService.metaCacheTtlMs = 60_000;
    const build = jest.spyOn(ticketService, '_buildMeta').mockImplementation(async (ws) => ({ ws, n: build.mock.calls.length }));
    const [a, b] = await Promise.all([ticketService.getMeta(7), ticketService.getMeta(7)]);
    expect(build).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
    await ticketService.getMeta(7);
    expect(build).toHaveBeenCalledTimes(1);
    await ticketService.getMeta(8); // another workspace has its own entry
    expect(build).toHaveBeenCalledTimes(2);
    invalidateTicketMetaCache();
    await ticketService.getMeta(7);
    expect(build).toHaveBeenCalledTimes(3);
  });

  test('a build that an invalidation overtook is not kept', async () => {
    ticketService.metaCacheTtlMs = 60_000;
    let release;
    const build = jest.spyOn(ticketService, '_buildMeta')
      .mockImplementationOnce(() => new Promise((r) => { release = r; }))
      .mockResolvedValue({ fresh: true });
    const first = ticketService.getMeta(7);
    invalidateTicketMetaCache();
    release({ stale: true });
    await expect(first).resolves.toEqual({ stale: true });
    await expect(ticketService.getMeta(7)).resolves.toEqual({ fresh: true });
    expect(build).toHaveBeenCalledTimes(2);
  });
});

describe('list facets', () => {
  afterEach(() => { ticketService.listFacetsTtlMs = undefined; });

  test('the four facet groups start together instead of one after another', async () => {
    const pending = [];
    prismaMock.ticket.groupBy.mockImplementation(() => new Promise((resolve) => { pending.push(resolve); }));
    prismaMock.ticket.count.mockImplementation(() => new Promise((resolve) => { pending.push(() => resolve(0)); }));
    const run = ticketService._listFacets(7, { facets: 'source,parked,status,priority' });
    // Let every group build its where-clause and fire its queries.
    for (let i = 0; i < 20 && prismaMock.ticket.groupBy.mock.calls.length < 4; i += 1) {
      await new Promise((r) => setImmediate(r));
    }
    // source + parked kinds + status + priority are all in flight before any answered.
    expect(prismaMock.ticket.groupBy).toHaveBeenCalledTimes(4);
    pending.forEach((resolve) => resolve([]));
    const out = await run;
    expect(out).toMatchObject({ sources: [], statuses: [], priorities: [], parked: expect.any(Object) });
  });

  test('cached 15 s per (workspace, query), paging and sorting ignored', async () => {
    ticketService.listFacetsTtlMs = 15_000;
    await ticketService._listFacets(7, { facets: 'source', page: 1, sort: 'createdAt' });
    await ticketService._listFacets(7, { facets: 'source', page: 3, sort: 'priority', dir: 'asc' });
    expect(prismaMock.ticket.groupBy).toHaveBeenCalledTimes(1);
    await ticketService._listFacets(7, { facets: 'source', priority: '4' }); // a real filter change
    await ticketService._listFacets(8, { facets: 'source' }); // another workspace
    expect(prismaMock.ticket.groupBy).toHaveBeenCalledTimes(3);
  });

  test('fresh=1 (right after a change on the page) skips the cached counts and refreshes them', async () => {
    ticketService.listFacetsTtlMs = 15_000;
    prismaMock.ticket.groupBy.mockResolvedValueOnce([{ source: 1, _count: { _all: 5 } }]).mockResolvedValueOnce([{ source: 1, _count: { _all: 4 } }]);
    await ticketService._listFacets(7, { facets: 'source', status: 'Open' });
    const fresh = await ticketService._listFacets(7, { facets: 'source', status: 'Open', fresh: '1' });
    expect(fresh.sources).toEqual([{ value: 1, count: 4 }]);
    // The fresh answer replaced the cached one.
    const again = await ticketService._listFacets(7, { facets: 'source', status: 'Open' });
    expect(again.sources).toEqual([{ value: 1, count: 4 }]);
    expect(prismaMock.ticket.groupBy).toHaveBeenCalledTimes(2);
  });

  test('no facets asked, no facet queries', async () => {
    stubRowLookups();
    await ticketService.listTickets(7, { pageSize: 25 });
    expect(prismaMock.ticket.groupBy).not.toHaveBeenCalled();
  });
});

describe('stat cards: history floor', () => {
  afterEach(() => {
    ticketService.queueStatsTtlMs = undefined;
    ticketService.queueStatsHistoryFloorMs = undefined;
  });

  test('a ticket change inside the floor refreshes open-work counts only and keeps the history counts', async () => {
    ticketService.queueStatsTtlMs = 15_000;
    ticketService.queueStatsHistoryFloorMs = 20_000;
    jest.spyOn(ticketService, '_awaitingReplyTicketIds').mockResolvedValue([]);
    const fullScans = [];
    const openScans = [];
    const parkedScans = [];
    prismaMock.$queryRaw.mockImplementation(async (strings) => {
      const sql = String(strings?.join?.('') || '');
      if (!sql.includes('FILTER')) return [];
      if (sql.includes('"all"')) {
        fullScans.push(sql);
        return [{ all: 900, openCount: 10, unresolved: 12, unassigned: 3, dueToday: 1, overdue: 2, resolved: 800, closed: 700, deleted: 4, noise: 5, createdThisWeek: 6, createdThisMonth: 7, createdThisYear: 8, parked: 2, parkedWakingWeek: 1 }];
      }
      if (sql.includes('"parked"')) { parkedScans.push(sql); return [{ parked: 2, parkedWakingWeek: 1 }]; }
      openScans.push(sql);
      return [{ openCount: 11, unresolved: 13, unassigned: 4, dueToday: 1, overdue: 2 }];
    });

    markQueueStatsDirty(91);
    const first = await ticketService.getQueueStats(91);
    expect(first).toMatchObject({ all: 900, open: 10, resolved: 800 });
    expect(fullScans).toHaveLength(1);

    markQueueStatsDirty(91); // a ticket changed
    const second = await ticketService.getQueueStats(91);
    expect(fullScans).toHaveLength(1); // no second workspace scan
    expect(openScans).toHaveLength(1);
    // Perf Phase 2D: open statuses only — the (workspace_id, status) index prefix, no OR.
    expect(openScans[0]).toMatch(/WHERE workspace_id =\s+AND status = ANY\(\)\s*$/);
    expect(parkedScans).toHaveLength(1);
    expect(parkedScans[0]).toMatch(/WHERE workspace_id =\s+AND parked_until IS NOT NULL\s*$/);
    expect(second).toMatchObject({ all: 900, resolved: 800, closed: 700, noise: 5, createdThisYear: 8, open: 11, unassigned: 4, unresolved: 13, parked: 2, parkedWakingWeek: 1 });
  });

  test('a write in Ticket Pulse that moves history counts (status, noise, delete…) skips the floor; a reply keeps it', async () => {
    ticketService.queueStatsTtlMs = 15_000;
    ticketService.queueStatsHistoryFloorMs = 20_000;
    jest.spyOn(ticketService, '_awaitingReplyTicketIds').mockResolvedValue([]);
    let full = 0;
    let open = 0;
    prismaMock.$queryRaw.mockImplementation(async (strings) => {
      const sql = String(strings?.join?.('') || '');
      if (!sql.includes('FILTER')) return [];
      if (sql.includes('"all"')) { full += 1; return [{ all: 100 + full, resolved: 50 + full }]; }
      if (sql.includes('"parked"')) return [{ parked: 0, parkedWakingWeek: 0 }];
      open += 1;
      return [{ openCount: open }];
    });
    const ticket = { id: 1, origin: 'ticketpulse', status: 'Closed' };
    markQueueStatsDirty(93);
    await ticketService.getQueueStats(93);
    expect(full).toBe(1);

    ticketService._broadcast(93, 'reply', ticket); // no history change: floor holds
    await ticketService.getQueueStats(93);
    expect(full).toBe(1);
    expect(open).toBe(1);

    ticketService._broadcast(93, 'status', ticket); // closed from the page: the person sees it at once
    const after = await ticketService.getQueueStats(93);
    expect(full).toBe(2);
    expect(after.resolved).toBe(52);

    // Every date-window entry sees the history change, not only the first one asked.
    markQueueStatsDirty(93);
    await ticketService.getQueueStats(93, { createdWithin: '30d' });
    expect(full).toBe(3); // first read of that window: a full scan anyway
    ticketService._broadcast(93, 'noise', ticket);
    await ticketService.getQueueStats(93);
    await ticketService.getQueueStats(93, { createdWithin: '30d' });
    expect(full).toBe(5);
  });

  // Perf Phase 2D: history counts up to 3 minutes behind background changes;
  // open-work counts follow every ticket change and every sync that touched tickets.
  test('the history window is 3 minutes by default; a sync-driven change refreshes open work only', async () => {
    ticketService.queueStatsTtlMs = 15_000; // history floor left at its default
    jest.spyOn(ticketService, '_awaitingReplyTicketIds').mockResolvedValue([]);
    let full = 0;
    let open = 0;
    prismaMock.$queryRaw.mockImplementation(async (strings) => {
      const sql = String(strings?.join?.('') || '');
      if (!sql.includes('FILTER')) return [];
      if (sql.includes('"all"')) { full += 1; return [{ all: 500, resolved: 400, openCount: 9 }]; }
      if (sql.includes('"parked"')) return [{ parked: 0, parkedWakingWeek: 0 }];
      open += 1;
      return [{ openCount: 9 + open }];
    });
    const now = jest.spyOn(Date, 'now');
    const t0 = 1_800_000_000_000;
    now.mockReturnValue(t0);
    markQueueStatsDirty(94);
    await ticketService.getQueueStats(94);
    expect(full).toBe(1);

    // A sync two and a half minutes later changed tickets (markQueueStatsDirty without history).
    now.mockReturnValue(t0 + 150_000);
    markQueueStatsDirty(94);
    const mid = await ticketService.getQueueStats(94);
    expect(full).toBe(1); // history reused
    expect(mid).toMatchObject({ all: 500, resolved: 400, open: 10 }); // open work is fresh

    // Past 3 minutes the next change brings a full scan again.
    now.mockReturnValue(t0 + 181_000);
    markQueueStatsDirty(94);
    await ticketService.getQueueStats(94);
    expect(full).toBe(2);
    now.mockRestore();
  });

  test('the user-write bypass holds inside the 3-minute window', async () => {
    ticketService.queueStatsTtlMs = 15_000;
    jest.spyOn(ticketService, '_awaitingReplyTicketIds').mockResolvedValue([]);
    let full = 0;
    prismaMock.$queryRaw.mockImplementation(async (strings) => {
      const sql = String(strings?.join?.('') || '');
      if (!sql.includes('FILTER')) return [];
      if (sql.includes('"all"')) { full += 1; return [{ all: 600 + full, resolved: 300 + full }]; }
      return [{}];
    });
    markQueueStatsDirty(95);
    await ticketService.getQueueStats(95);
    ticketService._broadcast(95, 'status', { id: 3, origin: 'ticketpulse', status: 'Resolved' });
    const after = await ticketService.getQueueStats(95);
    expect(full).toBe(2);
    expect(after.resolved).toBe(302);
  });

  test('past the floor a change runs the full scan again', async () => {
    ticketService.queueStatsTtlMs = 15_000;
    ticketService.queueStatsHistoryFloorMs = 0; // floor off
    jest.spyOn(ticketService, '_awaitingReplyTicketIds').mockResolvedValue([]);
    let full = 0;
    prismaMock.$queryRaw.mockImplementation(async (strings) => {
      const sql = String(strings?.join?.('') || '');
      if (!sql.includes('FILTER')) return [];
      if (sql.includes('"all"')) { full += 1; return [{ all: full }]; }
      return [{}];
    });
    markQueueStatsDirty(92);
    await ticketService.getQueueStats(92);
    markQueueStatsDirty(92);
    expect((await ticketService.getQueueStats(92)).all).toBe(2);
    expect(full).toBe(2);
  });
});
