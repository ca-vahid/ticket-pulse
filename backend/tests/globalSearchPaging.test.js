import { jest } from '@jest/globals';

/**
 * Search results page, task 1: offset/limit paging, totals and hasMore for
 * every section, plus the ticketStatus / conversationSource filters.
 */

const prismaMock = {
  ticketTask: { findMany: jest.fn(), count: jest.fn() },
  technician: { findMany: jest.fn(), count: jest.fn() },
  requester: { findMany: jest.fn() },
  workspace: { findMany: jest.fn() },
  $queryRaw: jest.fn(),
};
const listTicketsMock = jest.fn();
const statusNamesMock = jest.fn();
const similarTicketsMock = jest.fn();

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { listTickets: listTicketsMock } }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: { statusNamesForBase: statusNamesMock } }));
jest.unstable_mockModule('../src/services/semanticSearchService.js', () => ({ similarTickets: similarTicketsMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const { default: globalSearchService, buildConversationSql, _resetSearchCaches } =
  await import('../src/services/globalSearchService.js');

const ticketRow = (id, createdAt) => ({ id, displayRef: `TP-${id}`, subject: `Ticket ${id}`, status: 'Open', createdAt });

beforeEach(() => {
  jest.resetAllMocks();
  _resetSearchCaches();
  listTicketsMock.mockResolvedValue({ items: [], total: 0 });
  statusNamesMock.mockResolvedValue(['Open', 'Pending']);
  prismaMock.ticketTask.findMany.mockResolvedValue([]);
  prismaMock.ticketTask.count.mockResolvedValue(0);
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.technician.count.mockResolvedValue(0);
  prismaMock.requester.findMany.mockResolvedValue([]);
  prismaMock.workspace.findMany.mockResolvedValue([{ id: 1, name: 'IT' }, { id: 2, name: 'AP' }]);
  prismaMock.$queryRaw.mockResolvedValue([]);
});

describe('tickets paging', () => {
  test('returns offset/limit slices with hasMore', async () => {
    listTicketsMock.mockResolvedValue({ items: [ticketRow(5, '2026-12-01T00:00:00Z'), ticketRow(4, '2026-11-30T00:00:00Z')], total: 60 });
    const res = await globalSearchService.search(1, { q: 'vpn', types: 'tickets', offset: 25, limit: 25 });
    const [, query] = listTicketsMock.mock.calls[0];
    expect(query.page).toBe(2);
    expect(query.pageSize).toBe(25);
    expect(res.sections.tickets.map((t) => t.id)).toEqual([5, 4]);
    expect(res.totals.tickets).toBe(60);
    // 25 + 2 rows seen of 60: more to come.
    expect(res.hasMore).toEqual({ tickets: true });
  });

  test('the last page has no more', async () => {
    listTicketsMock.mockResolvedValue({ items: [ticketRow(1, '2026-12-01T00:00:00Z')], total: 26 });
    const res = await globalSearchService.search(1, { q: 'vpn', types: 'tickets', offset: 25, limit: 25 });
    expect(res.hasMore).toEqual({ tickets: false });
  });

  test('a non-multiple offset is rounded down to a multiple of the limit', async () => {
    await globalSearchService.search(1, { q: 'vpn', types: 'tickets', offset: 30, limit: 25 });
    expect(listTicketsMock.mock.calls[0][1].page).toBe(2);
  });

  test('limit is clamped to 1..50 and offset to 0..1000', async () => {
    await globalSearchService.search(1, { q: 'vpn', types: 'tickets', offset: 99999, limit: 500 });
    const [, query] = listTicketsMock.mock.calls[0];
    expect(query.pageSize).toBe(50);
    expect(query.page).toBe(1000 / 50 + 1);
  });

  test('without offset/limit the dropdown call is unchanged (no page key, 7 rows)', async () => {
    await globalSearchService.search(1, { q: 'vpn', types: 'tickets' });
    expect(listTicketsMock.mock.calls[0][1]).toEqual({ q: 'vpn', pageSize: 7, exactRefAnyState: true, qWords: true, createdWithin: '365d' });
  });

  test('ticketStatus open filters to the open status names', async () => {
    statusNamesMock.mockResolvedValue(['Open', 'Pending', 'Waiting on vendor']);
    await globalSearchService.search(1, { q: 'vpn', types: 'tickets', ticketStatus: 'open' });
    expect(statusNamesMock).toHaveBeenCalledWith(1, ['Open', 'Pending']);
    expect(listTicketsMock.mock.calls[0][1].status).toEqual(['Open', 'Pending', 'Waiting on vendor']);
  });

  test('ticketStatus closed filters to Resolved and Closed; any adds no filter', async () => {
    statusNamesMock.mockResolvedValue(['Resolved', 'Closed']);
    await globalSearchService.search(1, { q: 'vpn', types: 'tickets', ticketStatus: 'closed' });
    expect(statusNamesMock).toHaveBeenCalledWith(1, ['Resolved', 'Closed']);
    expect(listTicketsMock.mock.calls[0][1].status).toEqual(['Resolved', 'Closed']);
    await globalSearchService.search(1, { q: 'vpn', types: 'tickets', ticketStatus: 'any' });
    expect(listTicketsMock.mock.calls[1][1].status).toBeUndefined();
    await globalSearchService.search(1, { q: 'vpn', types: 'tickets', ticketStatus: 'bogus' });
    expect(listTicketsMock.mock.calls[2][1].status).toBeUndefined();
  });

  test('caps q at 200 chars', async () => {
    const res = await globalSearchService.search(1, { q: `${'a'.repeat(250)}`, types: 'tickets' });
    expect(res.query).toHaveLength(200);
    expect(listTicketsMock.mock.calls[0][1].q).toHaveLength(200);
  });
});

describe('totals for tasks, agents and departments', () => {
  test('tasks: a full page reads a capped count; 201 marks totalCapped at 200', async () => {
    const task = (id) => ({ id, title: `Task ${id}`, status: 'open', dueAt: null, assignedTech: null, ticket: { id: 9, subject: 's', origin: 'ticketpulse', nativeNumber: 1, freshserviceTicketId: null } });
    prismaMock.ticketTask.findMany.mockResolvedValue(Array.from({ length: 7 }, (_, i) => task(i + 1)));
    prismaMock.ticketTask.count.mockResolvedValue(201);
    const res = await globalSearchService.search(1, { q: 'toner', types: 'tasks' });
    expect(prismaMock.ticketTask.count.mock.calls[0][0].take).toBe(201);
    expect(res.totals.tasks).toBe(200);
    expect(res.totalsCapped).toEqual({ tasks: true });
    expect(res.hasMore.tasks).toBe(true);
  });

  test('tasks: offset becomes skip, a short page needs no count', async () => {
    prismaMock.ticketTask.findMany.mockResolvedValue([{ id: 1, title: 'T', status: 'open', dueAt: null, assignedTech: null, ticket: { id: 9, subject: 's', origin: 'ticketpulse', nativeNumber: 1, freshserviceTicketId: null } }]);
    const res = await globalSearchService.search(1, { q: 'toner', types: 'tasks', offset: 25, limit: 25 });
    const args = prismaMock.ticketTask.findMany.mock.calls[0][0];
    expect(args.skip).toBe(25);
    expect(args.take).toBe(25);
    expect(prismaMock.ticketTask.count).not.toHaveBeenCalled();
    expect(res.totals.tasks).toBe(26);
    expect(res.hasMore.tasks).toBe(false);
  });

  test('agents: skip/take and a capped total', async () => {
    const agent = (id) => ({ id, name: `Agent ${id}`, email: `a${id}@example.com`, photoUrl: null, location: null });
    prismaMock.technician.findMany.mockResolvedValue(Array.from({ length: 25 }, (_, i) => agent(i + 1)));
    prismaMock.technician.count.mockResolvedValue(60);
    const res = await globalSearchService.search(1, { q: 'agent', types: 'agents', offset: 25, limit: 25 });
    const args = prismaMock.technician.findMany.mock.calls[0][0];
    expect(args.skip).toBe(25);
    expect(args.take).toBe(25);
    expect(res.totals.agents).toBe(60);
    expect(res.hasMore.agents).toBe(true);
  });

  test('departments: slice with total', async () => {
    prismaMock.requester.findMany
      .mockResolvedValueOnce(Array.from({ length: 12 }, (_, i) => ({ department: `Dept ${String(i).padStart(2, '0')}` })))
      .mockResolvedValueOnce([]);
    const res = await globalSearchService.search(1, { q: 'dept', types: 'departments', offset: 5, limit: 5 });
    expect(res.sections.departments.map((d) => d.name)).toEqual(['Dept 05', 'Dept 06', 'Dept 07', 'Dept 08', 'Dept 09']);
    expect(res.totals.departments).toBe(12);
    expect(res.hasMore.departments).toBe(true);
  });
});

describe('requesters', () => {
  test('page over up to 200 ranked candidates', async () => {
    const people = Array.from({ length: 200 }, (_, i) => ({ id: i + 1, name: `Person ${String(i + 1).padStart(3, '0')} Sam`, email: `p${i + 1}@example.com` }));
    people.push({ id: 999, name: 'Sam First', email: 'sam@example.com' });
    prismaMock.requester.findMany.mockResolvedValue(people.slice(0, 200).concat([]));
    prismaMock.requester.findMany.mockResolvedValue([{ id: 999, name: 'Sam First', email: 'sam@example.com' }, ...people.slice(0, 199)]);
    const res = await globalSearchService.search(1, { q: 'sam', types: 'requesters', offset: 25, limit: 25 });
    const args = prismaMock.requester.findMany.mock.calls[0][0];
    expect(args.take).toBe(200);
    expect(res.sections.requesters).toHaveLength(25);
    // Rank 0 (name starts with "sam") is the first row overall, so it sits on page 1, not here.
    expect(res.sections.requesters.map((r) => r.id)).not.toContain(999);
    expect(res.totals.requesters).toBe(200);
    expect(res.totalsCapped).toEqual({ requesters: true });
    expect(res.hasMore.requesters).toBe(true);
  });

  test('the dropdown call still over-fetches 21 and returns 7', async () => {
    prismaMock.requester.findMany.mockResolvedValue(Array.from({ length: 10 }, (_, i) => ({ id: i + 1, name: `Sam ${i}`, email: `s${i}@example.com` })));
    const res = await globalSearchService.search(1, { q: 'sam', types: 'requesters' });
    expect(prismaMock.requester.findMany.mock.calls[0][0].take).toBe(21);
    expect(res.sections.requesters).toHaveLength(7);
  });
});

describe('conversations', () => {
  // The jest Prisma mock (tests/__mocks__/prismaClient.js) keeps nested
  // fragments as values; real Prisma flattens them. Flatten the same way.
  const isSql = (v) => v && typeof v === 'object' && Array.isArray(v.strings) && Array.isArray(v.values);
  const flatten = (obj) => {
    const strings = [obj.strings[0]];
    const values = [];
    obj.values.forEach((v, i) => {
      const next = obj.strings[i + 1];
      if (isSql(v)) {
        const inner = flatten(v);
        strings[strings.length - 1] += inner.strings[0];
        inner.values.forEach((iv, j) => { values.push(iv); strings.push(inner.strings[j + 1]); });
        strings[strings.length - 1] += next;
      } else {
        values.push(v);
        strings.push(next);
      }
    });
    return { strings, values };
  };
  const sqlText = (q) => flatten(q).strings.join('?');
  const valuesOf = (q) => flatten(q).values;
  const MESSAGE_HALF = "ts_rank(to_tsvector('english', coalesce(e.body_text";
  const DESCRIPTION_HALF = 'NULL AS entry_id';

  test('conversation SQL carries OFFSET and LIMIT', () => {
    const sql = buildConversationSql({ workspaceId: 1, q: 'password', offset: 50, limit: 25 });
    expect(sqlText(sql)).toMatch(/LIMIT \?\s+OFFSET \?/);
    expect(valuesOf(sql)).toEqual(expect.arrayContaining([25, 50]));
    const dflt = buildConversationSql({ workspaceId: 1, q: 'password' });
    // Page one carries no OFFSET at all (the dropdown query is unchanged).
    expect(valuesOf(dflt)).toEqual(expect.arrayContaining([7]));
    expect(sqlText(dflt)).not.toContain('OFFSET');
  });

  test('conversationSource omits the other half of the UNION', () => {
    const messages = sqlText(buildConversationSql({ workspaceId: 1, q: 'password', conversationSource: 'messages' }));
    expect(messages).toContain(MESSAGE_HALF);
    expect(messages).not.toContain(DESCRIPTION_HALF);
    expect(messages).not.toContain('UNION ALL');
    const descriptions = sqlText(buildConversationSql({ workspaceId: 1, q: 'password', conversationSource: 'descriptions' }));
    expect(descriptions).toContain(DESCRIPTION_HALF);
    expect(descriptions).not.toContain(MESSAGE_HALF);
    expect(descriptions).not.toContain('UNION ALL');
    const all = sqlText(buildConversationSql({ workspaceId: 1, q: 'password' }));
    expect(all).toContain('UNION ALL');
    expect(all).toContain(DESCRIPTION_HALF);
  });

  test('search passes offset, limit and source to the query', async () => {
    await globalSearchService.search(1, { q: 'password', types: 'conversations', offset: 25, limit: 25, conversationSource: 'messages' });
    const sql = prismaMock.$queryRaw.mock.calls[0][0];
    expect(valuesOf(sql)).toEqual(expect.arrayContaining([25]));
    expect(sqlText(sql)).not.toContain('UNION ALL');
  });

  test('hasMore follows the capped count', async () => {
    const row = (n) => ({ entry_id: n, ticket_id: 10 + n, origin: 'ticketpulse', native_number: n, subject: 's', status: 'Open', event_type: 'reply', actor_name: 'Alex Kim', occurred_at: '2026-12-01', snippet: 'x', total: 80 });
    prismaMock.$queryRaw.mockResolvedValue(Array.from({ length: 25 }, (_, i) => row(i + 1)));
    const res = await globalSearchService.search(1, { q: 'password', types: 'conversations', offset: 25, limit: 25 });
    expect(res.totals.conversations).toBe(80);
    expect(res.hasMore.conversations).toBe(true);
    expect(res.sections.conversations[0]).not.toHaveProperty('rank');
  });
});

describe('similar', () => {
  test('ignores offset and returns up to 25', async () => {
    const rows = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, displayRef: `TP-${i + 1}`, subject: 's', score: 0.9 }));
    similarTicketsMock.mockResolvedValue({ rows });
    const res = await globalSearchService.search(1, { q: 'vpn keeps dropping', types: 'similar', offset: 50, limit: 25 });
    expect(res.sections.similar).toHaveLength(25);
    expect(res.hasMore.similar).toBe(false);
  });
});

describe('across workspaces', () => {
  const byWs = {
    1: [ticketRow(10, '2026-12-05T00:00:00Z'), ticketRow(8, '2026-12-03T00:00:00Z'), ticketRow(6, '2026-12-01T00:00:00Z'), ticketRow(4, '2026-11-29T00:00:00Z')],
    2: [ticketRow(9, '2026-12-04T00:00:00Z'), ticketRow(7, '2026-12-02T00:00:00Z'), ticketRow(5, '2026-11-30T00:00:00Z'), ticketRow(3, '2026-11-28T00:00:00Z')],
  };

  beforeEach(() => {
    listTicketsMock.mockImplementation(async (ws, query) => {
      const start = ((query.page || 1) - 1) * query.pageSize;
      return { items: byWs[ws].slice(start, start + query.pageSize), total: byWs[ws].length };
    });
  });

  test('pages across workspaces without repeats', async () => {
    const page = (offset) => globalSearchService.search(1, { q: 'vpn', types: 'tickets', workspaceIds: [1, 2], offset, limit: 2 });
    const p1 = await page(0);
    const p2 = await page(2);
    const p3 = await page(4);
    const p4 = await page(6);
    // each workspace is asked for offset+limit rows
    const asked = listTicketsMock.mock.calls.map(([ws, q]) => [ws, q.page, q.pageSize]);
    expect(asked).toEqual(expect.arrayContaining([[1, undefined, 2], [2, undefined, 2], [1, undefined, 4], [2, undefined, 4], [1, undefined, 8], [2, undefined, 8]]));
    const ids = [p1, p2, p3, p4].flatMap((r) => r.sections.tickets.map((t) => t.id));
    expect(ids).toEqual([10, 9, 8, 7, 6, 5, 4, 3]);
    expect(p1.sections.tickets[0].workspaceName).toBe('IT');
    expect(p1.sections.tickets[1].workspaceName).toBe('AP');
    expect(p1.hasMore.tickets).toBe(true);
    expect(p3.hasMore.tickets).toBe(true);
    expect(p4.hasMore.tickets).toBe(false);
    expect(p1.totals.tickets).toBe(8);
  });

  test('per-workspace fetch is capped at 100 rows', async () => {
    await globalSearchService.search(1, { q: 'vpn', types: 'tickets', workspaceIds: [1, 2], offset: 200, limit: 50 });
    for (const [, q] of listTicketsMock.mock.calls) expect(q.pageSize).toBe(100);
  });

  test('the dropdown call across workspaces keeps its old shape: 7 per workspace, up to 14', async () => {
    const res = await globalSearchService.search(1, { q: 'vpn', types: 'tickets', workspaceIds: [1, 2] });
    expect(listTicketsMock.mock.calls.every(([, q]) => q.pageSize === 7 && q.page === undefined)).toBe(true);
    expect(res.sections.tickets.map((t) => t.id)).toEqual([10, 8, 6, 4, 9, 7, 5, 3]);
  });

  test('conversations merge by rank then time and drop the rank key', async () => {
    const row = (entry, ticket, rank, at) => ({ entry_id: entry, ticket_id: ticket, origin: 'ticketpulse', native_number: ticket, subject: 's', status: 'Open', event_type: 'reply', actor_name: 'Priya Nair', occurred_at: at, snippet: 'x', rank, total: 2 });
    prismaMock.$queryRaw
      .mockResolvedValueOnce([row(1, 1, 0.2, '2026-12-01'), row(2, 2, 0.9, '2026-12-01')])
      .mockResolvedValueOnce([row(3, 3, 0.5, '2026-12-02'), row(4, 4, 0.9, '2026-12-03')]);
    const res = await globalSearchService.search(1, { q: 'password', types: 'conversations', workspaceIds: [1, 2], offset: 0, limit: 3 });
    expect(res.sections.conversations.map((r) => r.id)).toEqual([4, 2, 3]);
    expect(res.sections.conversations[0]).not.toHaveProperty('rank');
    expect(res.hasMore.conversations).toBe(true);
  });
});
