import { jest } from '@jest/globals';
import zlib from 'node:zlib';

/**
 * FreshService exit A4, part 3 (7 Dec 2026): the raw archive. FreshService will not
 * export the account, so everything it holds is kept as returned, in private blob
 * storage: per ticket (fields, conversations, activity log, time entries, survey),
 * and the account's lists once. GETs only; Ticket Pulse rows are never changed.
 */

const settings = new Map();
const tickets = []; // FS-born rows, any status
const blobs = new Map();
const prismaMock = {
  $queryRawUnsafe: jest.fn(async (sql, ws, beforeId, limit) => {
    const rows = tickets.filter((t) => t.workspaceId === ws && t.id < beforeId).sort((a, b) => b.id - a.id);
    if (/count\(\*\)/.test(sql)) return [{ n: rows.length }];
    return rows.slice(0, limit);
  }),
  $executeRawUnsafe: jest.fn(),
  ticket: { update: jest.fn(), updateMany: jest.fn() },
};
const limiterStats = { current: null };
const fsRead = jest.fn();
const fetchTicketConversations = jest.fn();
const listCustomObjectRecords = jest.fn(async () => [{ data: { bo_display_id: '1' } }, { data: { bo_display_id: '2' } }]);
const createFreshServiceClient = jest.fn(() => ({ _fetchWithRetry: fsRead, fetchTicketConversations, listCustomObjectRecords, limiter: { getStats: () => limiterStats.current } }));
const container = { getBlockBlobClient: jest.fn((name) => ({ uploadData: jest.fn(async (buf, opts) => { blobs.set(name, { buf, type: opts?.blobHTTPHeaders?.blobContentType }); }) })) };
const attachmentService = { isConfigured: () => true, _container: () => container };
const axiosGet = jest.fn(async () => ({ data: Buffer.from('file-bytes'), headers: { 'content-type': 'application/pdf' } }));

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
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({ default: attachmentService }));
jest.unstable_mockModule('axios', () => ({ default: { get: axiosGet } }));

const { FsRawArchiveService, blobNameFor, accountBlobName, startTokenFrom, INCLUDED_CONVERSATIONS, TICKETS_PER_TICK, TICKET_INCLUDE, ACCOUNT_LISTS, MAX_ACTIVITY_PAGES, ARCHIVE_CONCURRENCY } = await import('../src/services/fsRawArchiveService.js');

const NIGHT = new Date('2026-12-09T05:00:00Z'); // Tue 22:00 PT
const NOON = new Date('2026-12-08T20:00:00Z'); // Tue 13:00 PT
const state = () => JSON.parse(settings.get('fs_raw_archive_state'));
const unzip = (name) => JSON.parse(zlib.gunzipSync(blobs.get(name).buf).toString('utf8'));
const notFound = () => Object.assign(new Error('Not Found'), { response: { status: 404 } });

/** A FreshService that answers the archive's reads for ticket `fsId`s. */
function fakeFreshService({ conversations = 2, activityPages = 1, timeEntries = 0, gone = [], fail = [] } = {}) {
  fsRead.mockImplementation(async (path, opts = {}) => {
    const params = opts?.params || {};
    const m = path.match(/^\/tickets\/(\d+)(\/(\w+))?$/);
    if (m) {
      const id = Number(m[1]);
      if (gone.includes(id)) throw notFound();
      if (fail.includes(id)) throw Object.assign(new Error('boom'), { response: { status: 500 } });
      if (!m[3]) return { data: { ticket: { id, subject: `T${id}`, custom_fields: { cost_centre: 'X1' }, conversations: Array.from({ length: conversations }, (_, i) => ({ id: i + 1 })) } } };
      if (m[3] === 'activities') {
        // FreshService: start_token in next_page_url; a page parameter is ignored.
        const page = params.start_token ? Number(String(params.start_token).replace('tok', '')) : 1;
        const next = page < activityPages ? `https://example.freshservice.com/api/v2/tickets/${id}/activities?start_token=tok${page + 1}` : null;
        return { data: { activities: [{ content: `a${page}` }], next_page_url: next } };
      }
      if (m[3] === 'time_entries') return { data: { time_entries: Array.from({ length: timeEntries }, (_, i) => ({ id: i + 1, time_spent: '01:00' })) } };
      if (m[3] === 'csat_response') return { data: { csat_response: { id: 9, overall_rating: 1 } } };
    }
    // Account lists: one short page each.
    if (path === '/solutions/categories') return { data: { categories: [{ id: 1 }] } };
    if (path === '/objects') return { data: { custom_objects: [{ id: 70, title: 'Broken' }, { id: 71, title: 'Responders' }] } };
    if (path === '/objects/70') throw Object.assign(new Error('Forbidden'), { response: { status: 403 } });
    if (path === '/objects/71') return { data: { custom_object: { id: 71, title: 'Responders', fields: [{ name: 'name' }] } } };
    if (path === '/solutions/folders') return { data: { folders: [{ id: 11 }] } };
    if (path === '/solutions/articles') return { data: { articles: [{ id: 111 }] } };
    if (path === '/solutions/articles/111') return { data: { article: { id: 111, description: '<p>x</p>', attachments: [{ id: 5, name: 'guide.pdf', attachment_url: 'https://files.example.com/5' }] } } };
    if (path === '/service_catalog/items') return { data: { service_items: [{ id: 3, display_id: 3 }] } };
    if (path === '/service_catalog/items/3') return { data: { service_item: { id: 3, custom_fields: [{ name: 'laptop' }] } } };
    if (path === '/assets') throw Object.assign(new Error('Forbidden'), { response: { status: 403 } });
    return { data: { items: [{ id: 1 }] } };
  });
  fetchTicketConversations.mockImplementation(async () => Array.from({ length: 25 }, (_, i) => ({ id: i + 1 })));
}

let svc;
beforeEach(() => {
  settings.clear();
  tickets.length = 0;
  blobs.clear();
  limiterStats.current = { queueDepthByPriority: { high: 0 }, requestsLastMinute: 10, maxRequestsPerMinute: 300 };
  jest.clearAllMocks();
  svc = new FsRawArchiveService();
});

describe('when it runs', () => {
  test('idle until armed; quiet hours only; the pause switch holds it; waits for the final import to finish', async () => {
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'not_armed' });
    await svc.arm([1], { account: false });
    expect(await svc.tick(NOON)).toEqual({ skipped: 'working_hours' });
    settings.set('fs_final_import_state', JSON.stringify({ plan: [{ workspaceId: 3 }], done: false }));
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'waiting_for_final_import' });
    settings.set('fs_final_import_state', JSON.stringify({ plan: [{ workspaceId: 3 }], done: true }));
    settings.set('fs_raw_archive_enabled', 'false');
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'disabled' });
  });

  test('yields when people are waiting on FreshService', async () => {
    await svc.arm([1], { account: false });
    tickets.push({ id: 5, workspaceId: 1, fsId: '505', hasCsat: false });
    limiterStats.current = { queueDepthByPriority: { high: 2 }, requestsLastMinute: 10, maxRequestsPerMinute: 300 };
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'freshservice_busy' });
    expect(fsRead).not.toHaveBeenCalled();
  });
});

describe('one ticket', () => {
  test('keeps the full ticket, every conversation, the whole activity log, time entries and the survey, gzipped, and changes nothing in Ticket Pulse', async () => {
    await svc.arm([1], { account: false });
    tickets.push({ id: 7, workspaceId: 1, fsId: '707', hasCsat: true });
    fakeFreshService({ conversations: INCLUDED_CONVERSATIONS, activityPages: 3, timeEntries: 2 });
    const r = await svc.tick(NIGHT);
    expect(fsRead).toHaveBeenCalledWith('/tickets/707', { params: { include: TICKET_INCLUDE } });
    expect(fetchTicketConversations).toHaveBeenCalledWith(707);
    const name = blobNameFor(1, '707');
    expect(name).toBe('fs-archive/ws-1/ticket-707.json.gz');
    expect(blobs.get(name).type).toBe('application/gzip');
    const doc = unzip(name);
    expect(doc).toMatchObject({ source: 'freshservice', workspaceId: 1, ticketId: 7, fsId: 707, ticket: { id: 707, custom_fields: { cost_centre: 'X1' } } });
    expect(doc.ticket.conversations).toBeUndefined();
    expect(doc.conversations).toHaveLength(25);
    expect(doc.activities.map((a) => a.content)).toEqual(['a1', 'a2', 'a3']);
    expect(doc.activitiesTruncated).toBe(false);
    expect(fsRead).toHaveBeenCalledWith('/tickets/707/activities', { params: { start_token: 'tok2' } });
    expect(fsRead.mock.calls.filter(([p]) => p === '/tickets/707/activities')).toHaveLength(3);
    expect(doc.timeEntries).toHaveLength(2);
    expect(doc.csatResponse).toEqual({ csat_response: { id: 9, overall_rating: 1 } });
    expect(r.totals).toMatchObject({ tickets: 1, conversations: 25, activities: 3, timeEntries: 2, ticketsWithTime: 1, csat: 1, gone: 0, failed: 0 });
    expect(prismaMock.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(prismaMock.ticket.updateMany).not.toHaveBeenCalled();
  });

  test('no survey call when the ticket has no survey response', async () => {
    await svc.arm([1], { account: false });
    tickets.push({ id: 8, workspaceId: 1, fsId: '808', hasCsat: false });
    fakeFreshService();
    await svc.tick(NIGHT);
    expect(fsRead.mock.calls.some(([p]) => /csat_response/.test(p))).toBe(false);
    expect(unzip(blobNameFor(1, '808')).csatResponse).toBeNull();
  });

  test('a deleted ticket that opens but whose activities and time entries are 404 is kept, with the gaps noted, and the walk goes on (13 Dec 2026)', async () => {
    await svc.arm([1], { account: false });
    tickets.push({ id: 9, workspaceId: 1, fsId: '909' }, { id: 8, workspaceId: 1, fsId: '808' });
    fakeFreshService();
    const real = fsRead.getMockImplementation();
    fsRead.mockImplementation(async (path, opts) => {
      if (/^\/tickets\/909\/(activities|time_entries)$/.test(path)) throw notFound();
      if (path === '/tickets/909') return { data: { ticket: { id: 909, deleted: true, conversations: [] } } };
      return real(path, opts);
    });
    const r = await svc.tick(NIGHT);
    expect(r).toMatchObject({ cursor: 8, totals: { tickets: 2, failed: 0, gone: 0 } });
    const doc = unzip(blobNameFor(1, '909'));
    expect(doc).toMatchObject({ ticket: { id: 909, deleted: true }, activities: [], activitiesUnavailable: true, timeEntries: [], timeEntriesUnavailable: true });
    expect(unzip(blobNameFor(1, '808')).activitiesUnavailable).toBeUndefined();
  });

  test('gone from FreshService (404): counted, nothing stored, the walk goes on', async () => {
    await svc.arm([1], { account: false });
    tickets.push({ id: 9, workspaceId: 1, fsId: '909' }, { id: 8, workspaceId: 1, fsId: '808' });
    fakeFreshService({ gone: [909] });
    const r = await svc.tick(NIGHT);
    expect(r.totals).toMatchObject({ tickets: 2, gone: 1 });
    expect(blobs.has(blobNameFor(1, '909'))).toBe(false);
    expect(blobs.has(blobNameFor(1, '808'))).toBe(true);
  });

  test('any other failure stops the batch and the same ticket is taken again next tick', async () => {
    await svc.arm([1], { account: false });
    tickets.push({ id: 9, workspaceId: 1, fsId: '909' }, { id: 8, workspaceId: 1, fsId: '808' });
    fakeFreshService({ fail: [808] });
    const r = await svc.tick(NIGHT);
    expect(r).toMatchObject({ cursor: 9, totals: { tickets: 1, failed: 1 } });
    fakeFreshService();
    const again = await svc.tick(NIGHT);
    expect(again.cursor).toBe(8);
    expect(blobs.has(blobNameFor(1, '808'))).toBe(true);
  });
});

describe('activity pages (8 Dec 2026: FreshService pages them by start_token)', () => {
  test('reads the token from next_page_url', () => {
    expect(startTokenFrom('https://example.freshservice.com/api/v2/tickets/1/activities?start_token=1808821196530178192')).toBe('1808821196530178192');
    expect(startTokenFrom('/api/v2/tickets/1/activities?start_token=abc')).toBe('abc');
    expect(startTokenFrom(null)).toBeNull();
    expect(startTokenFrom('https://example.freshservice.com/api/v2/tickets/1/activities?page=2')).toBeNull();
  });

  test('a token that does not move, or an empty page, ends the read: one call, no repeats', async () => {
    await svc.arm([1], { account: false });
    tickets.push({ id: 6, workspaceId: 1, fsId: '606' });
    fakeFreshService();
    fsRead.mockImplementation(async (path) => {
      if (path === '/tickets/606') return { data: { ticket: { id: 606, conversations: [] } } };
      if (path === '/tickets/606/activities') return { data: { activities: [{ content: 'only' }], next_page_url: null } };
      return { data: { time_entries: [] } };
    });
    await svc.tick(NIGHT);
    expect(unzip(blobNameFor(1, '606')).activities).toEqual([{ content: 'only' }]);
    expect(fsRead.mock.calls.filter(([p]) => p === '/tickets/606/activities')).toHaveLength(1);
  });

  test(`a very long log stops at ${MAX_ACTIVITY_PAGES} pages and says so`, async () => {
    await svc.arm([1], { account: false });
    tickets.push({ id: 5, workspaceId: 1, fsId: '505' });
    fakeFreshService({ activityPages: MAX_ACTIVITY_PAGES + 10 });
    await svc.tick(NIGHT);
    const doc = unzip(blobNameFor(1, '505'));
    expect(doc.activities).toHaveLength(MAX_ACTIVITY_PAGES);
    expect(doc.activitiesTruncated).toBe(true);
  });
});

describe('the account, once', () => {
  test('saves every list, each catalog item’s form, the knowledge base with its files, and a summary; a refused list is noted, not fatal', async () => {
    await svc.arm([1]);
    fakeFreshService();
    const r = await svc.tick(NIGHT);
    expect(r.errors).toEqual({ assets: 403, custom_object_70: 403 });
    for (const [name] of ACCOUNT_LISTS.filter(([n]) => n !== 'assets')) expect(blobs.has(accountBlobName(name))).toBe(true);
    expect(unzip(accountBlobName('service_catalog_item_details'))[0]).toMatchObject({ custom_fields: [{ name: 'laptop' }] });
    expect(unzip(accountBlobName('solution_articles'))[0]).toMatchObject({ id: 111 });
    expect(blobs.get('fs-archive/account/kb-files/article-111/5-guide.pdf').type).toBe('application/pdf');
    expect(unzip(accountBlobName('_summary'))).toMatchObject({ lists: { solution_articles: 1, kb_files: 1 }, errors: { assets: 403, custom_object_70: 403 } });
    expect(state().account).toMatchObject({ done: true });
    // Next tick goes on to the tickets.
    tickets.push({ id: 4, workspaceId: 1, fsId: '404' });
    expect(await svc.tick(NIGHT)).toMatchObject({ workspaceId: 1, cursor: 4 });
  });
});

describe(`${ARCHIVE_CONCURRENCY} at a time (13 Dec 2026)`, () => {
  test('reads several tickets at once, and stores each of them', async () => {
    await svc.arm([1], { account: false });
    for (const id of [30, 29, 28, 27, 26, 25]) tickets.push({ id, workspaceId: 1, fsId: String(3000 + id) });
    fakeFreshService();
    const real = fsRead.getMockImplementation();
    let inFlight = 0;
    let most = 0;
    fsRead.mockImplementation(async (path, opts) => {
      if (/^\/tickets\/\d+$/.test(path)) {
        inFlight += 1; most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 5));
        inFlight -= 1;
      }
      return real(path, opts);
    });
    const r = await svc.tick(NIGHT);
    expect(most).toBe(ARCHIVE_CONCURRENCY);
    expect(r).toMatchObject({ cursor: 25, totals: { tickets: 6, failed: 0 } });
    for (const id of [30, 29, 28, 27, 26, 25]) expect(blobs.has(blobNameFor(1, String(3000 + id)))).toBe(true);
  });

  test('a failure in a group stops the cursor before it; the ones after it are not counted twice', async () => {
    await svc.arm([1], { account: false });
    for (const id of [9, 8, 7]) tickets.push({ id, workspaceId: 1, fsId: String(900 + id) });
    fakeFreshService({ fail: [908] });
    const first = await svc.tick(NIGHT);
    expect(first).toMatchObject({ cursor: 9, totals: { tickets: 1, failed: 1 } });
    fakeFreshService();
    const again = await svc.tick(NIGHT);
    expect(again).toMatchObject({ cursor: 7, totals: { tickets: 3, failed: 1 } });
  });
});

describe('the walk', () => {
  test(`newest first, ${TICKETS_PER_TICK} a tick, then the next workspace, then done; status counts what is left`, async () => {
    await svc.arm([1, 2], { account: false });
    for (let i = 1; i <= TICKETS_PER_TICK + 3; i += 1) tickets.push({ id: i, workspaceId: 1, fsId: String(1000 + i) });
    tickets.push({ id: 500, workspaceId: 2, fsId: '9500' });
    fakeFreshService();
    expect(await svc.status()).toMatchObject({ armed: true, ticketsLeft: { 1: TICKETS_PER_TICK + 3, 2: 1 } });
    const first = await svc.tick(NIGHT);
    expect(first.cursor).toBe(4);
    await svc.tick(NIGHT);
    expect(await svc.tick(NIGHT)).toEqual({ finished: 1, done: false });
    await svc.tick(NIGHT);
    expect(await svc.tick(NIGHT)).toEqual({ finished: 2, done: true });
    expect(await svc.tick(NIGHT)).toEqual({ skipped: 'done' });
    expect(blobs.has(blobNameFor(2, '9500'))).toBe(true);
  });
});

describe('the catch-up lap (29 Dec 2026)', () => {
  test('changedSince reaches the ticket query and the progress count; without it every FreshService-born ticket', async () => {
    fakeFreshService();
    await svc.arm([{ workspaceId: 3, changedSince: '2026-12-20' }, 4], { account: false });
    expect(state().plan.map((p) => p.changedSince)).toEqual(['2026-12-20T00:00:00.000Z', undefined]);
    await svc.tick(NIGHT);
    const [sql, ws, , , since] = prismaMock.$queryRawUnsafe.mock.calls[0];
    expect([ws, since]).toEqual([3, '2026-12-20T00:00:00.000Z']);
    expect(sql).toMatch(/mirror_state, ''\) = 'adopted'/);
    await svc.tick(NIGHT);
    expect(prismaMock.$queryRawUnsafe.mock.calls[1][4]).toBeNull();
  });

  test('it writes beside the first copy, never over it', async () => {
    fakeFreshService();
    tickets.push({ id: 5, workspaceId: 3, fsId: '505', hasCsat: false });
    await svc.arm([{ workspaceId: 3, changedSince: '2026-12-20' }], { account: false });
    await svc.tick(NIGHT);
    expect([...blobs.keys()]).toEqual(['fs-archive/ws-3/ticket-505-catchup.json.gz']);
  });

  test('custom objects are kept with their fields and records; one that fails does not lose the others', async () => {
    fakeFreshService();
    await svc.arm([], { account: true });
    await svc.tick(NIGHT);
    expect(unzip(accountBlobName('custom_objects'))).toEqual([{ object: expect.objectContaining({ id: 71, fields: [{ name: 'name' }] }), records: [expect.any(Object), expect.any(Object)] }]);
  });
});
