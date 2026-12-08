import { jest } from '@jest/globals';

/**
 * FreshService exit A4, part 1 (1 Dec 2026): the final import of conversations
 * and files, ticket by ticket, newest first, in quiet hours, even for a
 * workspace switched Off. GETs only; history fires nothing.
 */

const settings = new Map();
const tickets = []; // rows the TICKET_SQL would return, newest first per workspace
const updates = [];
const prismaMock = {
  $queryRawUnsafe: jest.fn(async (sql, ws, beforeId, floorId, a4, a5) => {
    const isCount = /count\(\*\)/.test(sql);
    const scope = isCount ? a4 : a5;
    const rows = tickets.filter((t) => t.workspaceId === ws && t.id < beforeId && t.id > floorId && (scope === 'noise') === Boolean(t.isNoise)).sort((a, b) => b.id - a.id);
    if (isCount) return [{ n: rows.length }];
    return rows.slice(0, a4);
  }),
  ticket: { update: jest.fn(async (args) => { updates.push(args); return {}; }) },
  $executeRawUnsafe: jest.fn(async (sql, ...params) => { updates.push({ sql, params }); return 1; }),
};
const limiterStats = { current: null };
const fsRead = jest.fn();
const fetchTicketConversations = jest.fn();
const createFreshServiceClient = jest.fn(() => ({
  _fetchWithRetry: fsRead,
  fetchTicketConversations,
  limiter: { getStats: () => limiterStats.current },
}));
const bulkUpsert = jest.fn(async (entries) => ({ upserted: entries.length }));
const transform = jest.fn((conversations, ctx) => conversations.map((c) => ({ ticketId: ctx.ticketId, workspaceId: ctx.workspaceId, externalEntryId: `fs-conversation:${c.id}`, source: 'freshservice_conversation' })));
const ingestForFsTicket = jest.fn(async () => 1);
const storeFsFilesFromUrls = jest.fn(async (_id, urls) => ({ total: urls.size, stored: urls.size, alreadyStored: 0, failed: 0, bytes: 1000 * urls.size }));
const fsGate = jest.fn();

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({
  default: {
    get: jest.fn(async (k) => settings.get(k) ?? null),
    set: jest.fn(async (k, v) => { settings.set(k, v); }),
    getFreshServiceConfigForWorkspace: jest.fn(async () => ({ domain: 'example.freshservice.com', apiKey: 'test-key' })),
  },
}));
jest.unstable_mockModule('../src/integrations/freshservice.js', () => ({ createFreshServiceClient }));
jest.unstable_mockModule('../src/integrations/freshserviceTransformer.js', () => ({ transformTicketConversationEntries: transform }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: { bulkUpsert } }));
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({ default: { ingestForFsTicket, storeFsFilesFromUrls } }));
jest.unstable_mockModule('../src/services/fsModeService.js', () => ({ fsGate, isFreshServiceOff: jest.fn(async () => true) }));

const { FsFinalImportService, INCLUDED_CONVERSATIONS, TICKETS_PER_TICK } = await import('../src/services/fsFinalImportService.js');

const NIGHT = new Date('2026-12-02T05:00:00Z'); // Tue 22:00 PT
const NOON = new Date('2026-12-01T20:00:00Z'); // Tue 13:00 PT
const state = () => JSON.parse(settings.get('fs_final_import_state'));
const fsTicket = (id, { files = [], conversations = [] } = {}) => ({ data: { ticket: { id, attachments: files, conversations } } });
const file = (id) => ({ id, name: `f${id}.pdf`, attachment_url: `https://files.example.com/${id}` });

let svc;
beforeEach(() => {
  settings.clear();
  tickets.length = 0;
  updates.length = 0;
  limiterStats.current = { queueDepthByPriority: { high: 0 }, requestsLastMinute: 10, maxRequestsPerMinute: 300 };
  jest.clearAllMocks();
  svc = new FsFinalImportService();
});

describe('when it runs', () => {
  test('idle until a plan is armed; quiet hours only; the pause switch holds it', async () => {
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'not_armed' });
    await svc.arm([1, 2]);
    expect(await svc.tick(NOON)).toEqual({ skipped: 'working_hours' });
    settings.set('fs_final_import_enabled', 'false');
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'disabled' });
    expect(fsRead).not.toHaveBeenCalled();
  });

  test('yields when people are waiting on FreshService or the budget is 60% used', async () => {
    await svc.arm([1]);
    tickets.push({ id: 10, workspaceId: 1, fsId: '5010' });
    limiterStats.current = { queueDepthByPriority: { high: 2 }, requestsLastMinute: 10, maxRequestsPerMinute: 300 };
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'freshservice_busy' });
    limiterStats.current = { queueDepthByPriority: { high: 0 }, requestsLastMinute: 190, maxRequestsPerMinute: 300 };
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'freshservice_busy' });
    // A history backfill month has ~1,500 reads queued: let it drain.
    limiterStats.current = { queueDepthByPriority: { high: 0, low: 900 }, requestsLastMinute: 120, maxRequestsPerMinute: 300 };
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'freshservice_busy' });
    expect(fsRead).not.toHaveBeenCalled();
  });
});

describe('one ticket', () => {
  test('reads it with its conversations, stores the entries silently, records and copies every file, marks it pulled', async () => {
    await svc.arm([1]);
    tickets.push({ id: 10, workspaceId: 1, fsId: '5010', fsUpdatedAt: new Date('2025-06-01T00:00:00Z') });
    fsRead.mockResolvedValue(fsTicket(5010, { files: [file(1)], conversations: [{ id: 77, attachments: [file(2)] }] }));
    const out = await svc.tick(NIGHT);

    // One GET, with the conversations included; never the Off switch, never a write to FreshService.
    expect(fsRead).toHaveBeenCalledWith('/tickets/5010?include=conversations');
    expect(fsGate).not.toHaveBeenCalled();
    expect(createFreshServiceClient).toHaveBeenCalledWith('example.freshservice.com', 'test-key', expect.objectContaining({ priority: 'low', source: 'fs-final-import' }));
    // History fires nothing.
    expect(bulkUpsert).toHaveBeenCalledWith([expect.objectContaining({ ticketId: 10, externalEntryId: 'fs-conversation:77' })], { silent: true });
    expect(ingestForFsTicket).toHaveBeenCalledWith({ id: 10, workspaceId: 1 }, expect.objectContaining({ conversations: [expect.objectContaining({ id: 77 })] }));
    // Both files are copied with the links this read returned.
    const urls = storeFsFilesFromUrls.mock.calls[0][1];
    expect([...urls.entries()]).toEqual([[1, 'https://files.example.com/1'], [2, 'https://files.example.com/2']]);
    // Marked as read with plain SQL that never touches updated_at (API v1 "changed since" readers).
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(updates).toHaveLength(1);
    expect(updates[0].sql).toMatch(/^UPDATE tickets SET fs_thread_pulled_at = now\(\), conversations_sync_freshservice_updated_at = /);
    expect(updates[0].sql).not.toMatch(/(^|[\s,])updated_at\s*=/);
    expect(updates[0].params).toEqual([10, new Date('2025-06-01T00:00:00Z')]);
    expect(out.totals).toMatchObject({ tickets: 1, entries: 1, filesStored: 2, bytes: 2000 });
    expect(state().plan[0]).toMatchObject({ beforeId: 10, done: false });
  });

  test(`a ticket with ${INCLUDED_CONVERSATIONS} or more conversations gets its full list read`, async () => {
    await svc.arm([1]);
    tickets.push({ id: 11, workspaceId: 1, fsId: '5011' });
    const ten = Array.from({ length: INCLUDED_CONVERSATIONS }, (_, i) => ({ id: i + 1 }));
    fsRead.mockResolvedValue(fsTicket(5011, { conversations: ten }));
    fetchTicketConversations.mockResolvedValue([...ten, { id: 11 }, { id: 12 }]);
    await svc.tick(NIGHT);
    expect(fetchTicketConversations).toHaveBeenCalledWith(5011);
    expect(bulkUpsert.mock.calls[0][0]).toHaveLength(12);
  });

  test('gone from FreshService (404): counted and marked, the walk goes on', async () => {
    await svc.arm([1]);
    tickets.push({ id: 12, workspaceId: 1, fsId: '5012' }, { id: 9, workspaceId: 1, fsId: '5009' });
    fsRead.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { response: { status: 404 } }));
    fsRead.mockResolvedValueOnce(fsTicket(5009));
    const out = await svc.tick(NIGHT);
    expect(out.totals).toMatchObject({ tickets: 2, gone: 1 });
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(bulkUpsert).not.toHaveBeenCalled();
    expect(storeFsFilesFromUrls).not.toHaveBeenCalled();
    expect(state().plan[0].beforeId).toBe(9);
  });

  test('any other failure stops the batch and the same ticket is taken again next tick', async () => {
    await svc.arm([1]);
    tickets.push({ id: 13, workspaceId: 1, fsId: '5013' }, { id: 8, workspaceId: 1, fsId: '5008' });
    fsRead.mockResolvedValueOnce(fsTicket(5013));
    fsRead.mockRejectedValueOnce(Object.assign(new Error('timeout'), { response: { status: 503 } }));
    const first = await svc.tick(NIGHT);
    expect(first.totals).toMatchObject({ tickets: 1, failed: 1 });
    expect(state().plan[0].beforeId).toBe(13);
    fsRead.mockResolvedValueOnce(fsTicket(5008));
    await svc.tick(NIGHT);
    expect(fsRead).toHaveBeenLastCalledWith('/tickets/5008?include=conversations');
    expect(state().plan[0].beforeId).toBe(8);
  });
});

describe('the walk', () => {
  test(`newest first, ${TICKETS_PER_TICK} a tick, then the next workspace, then done`, async () => {
    await svc.arm([1, 2]);
    for (let i = 1; i <= TICKETS_PER_TICK + 2; i += 1) tickets.push({ id: 100 + i, workspaceId: 1, fsId: String(9000 + i) });
    tickets.push({ id: 7, workspaceId: 2, fsId: '7007' });
    fsRead.mockImplementation(async (path) => fsTicket(Number(path.match(/\d+/)[0])));

    await svc.tick(NIGHT);
    expect(fsRead.mock.calls[0][0]).toBe(`/tickets/${9000 + TICKETS_PER_TICK + 2}?include=conversations`);
    expect(state().plan[0].totals.tickets).toBe(TICKETS_PER_TICK);
    await svc.tick(NIGHT); // the last two of ws1
    expect(await svc.tick(NIGHT)).toEqual({ finished: 1, done: false }); // nothing left in ws1
    expect(state()).toMatchObject({ current: 1, done: false });
    await svc.tick(NIGHT); // ws2's one ticket
    expect(fsRead).toHaveBeenLastCalledWith('/tickets/7007?include=conversations');
    expect(await svc.tick(NIGHT)).toEqual({ finished: 2, done: true });
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'done' });
  });

  test('a catch-up lap only takes tickets newer than its floor', async () => {
    await svc.arm([1], { floorId: 50 });
    tickets.push({ id: 60, workspaceId: 1, fsId: '6060' }, { id: 40, workspaceId: 1, fsId: '4040' });
    fsRead.mockImplementation(async (path) => fsTicket(Number(path.match(/\d+/)[0])));
    await svc.tick(NIGHT);
    expect(fsRead).toHaveBeenCalledTimes(1);
    expect(fsRead).toHaveBeenCalledWith('/tickets/6060?include=conversations');
  });

  test('a noise lap takes only the tickets marked noise, which the first lap skipped (7 Dec 2026)', async () => {
    const state = await svc.arm([2, { workspaceId: 1, scope: 'noise' }]);
    expect(state.plan.map((p) => p.scope)).toEqual(['tickets', 'noise']);
    tickets.push({ id: 70, workspaceId: 1, fsId: '7070', isNoise: true }, { id: 60, workspaceId: 1, fsId: '6060' });
    fsRead.mockImplementation(async (path) => fsTicket(Number(path.match(/\d+/)[0])));
    await svc.tick(NIGHT); // ws2: nothing, finished
    await svc.tick(NIGHT);
    expect(fsRead).toHaveBeenCalledTimes(1);
    expect(fsRead).toHaveBeenCalledWith('/tickets/7070?include=conversations');
    expect(await svc.status()).toMatchObject({ ticketsLeft: { 1: 0 } });
  });

  test('status says how many tickets are left per workspace', async () => {
    await svc.arm([1, 2]);
    tickets.push({ id: 3, workspaceId: 1, fsId: '1' }, { id: 2, workspaceId: 1, fsId: '2' }, { id: 1, workspaceId: 2, fsId: '3' });
    expect(await svc.status()).toMatchObject({ armed: true, ticketsLeft: { 1: 2, 2: 1 } });
  });
});
