import { jest } from '@jest/globals';

/**
 * Multi-entity search service (QA 08-04 #2, Phase 7): section fan-out,
 * per-section caps, and — above all — workspace isolation.
 */

const prismaMock = {
  ticketTask: { findMany: jest.fn() },
  technician: { findMany: jest.fn() },
  requester: { findMany: jest.fn() },
};
const listTicketsMock = jest.fn();

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({
  default: { listTickets: listTicketsMock },
}));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const { default: globalSearchService, parseSearchTypes, SEARCH_SECTIONS, DEFAULT_SECTIONS, _resetSearchCaches } =
  await import('../src/services/globalSearchService.js');

// A cross-workspace task fixture: the mock honours the where-clause's
// workspaceId filters the same way Postgres would, so a scoping regression in
// the service (dropping either filter) surfaces as a ws2 leak here.
const TASK_ROWS = [
  {
    id: 1, workspaceId: 1, title: 'Replace printer toner', status: 'open', dueAt: null,
    assignedTech: { id: 9, name: 'Mehdi' },
    ticket: { id: 100, workspaceId: 1, subject: 'Printer down', origin: 'ticketpulse', nativeNumber: 42, freshserviceTicketId: null },
  },
  {
    id: 2, workspaceId: 2, title: 'Replace printer fuser', status: 'done', dueAt: null,
    assignedTech: null,
    ticket: { id: 200, workspaceId: 2, subject: 'AP printer', origin: 'freshservice', nativeNumber: null, freshserviceTicketId: 555n },
  },
];

function honourTaskScoping(where) {
  return TASK_ROWS.filter((row) => {
    if (where.workspaceId !== undefined && row.workspaceId !== where.workspaceId) return false;
    const joinWs = where.ticket?.is?.workspaceId;
    if (joinWs !== undefined && row.ticket.workspaceId !== joinWs) return false;
    return (row.title || '').toLowerCase().includes(String(where.title?.contains || '').toLowerCase());
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  _resetSearchCaches();
  listTicketsMock.mockResolvedValue({ items: [] });
  prismaMock.ticketTask.findMany.mockImplementation(async ({ where }) => honourTaskScoping(where));
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.requester.findMany.mockResolvedValue([]);
});

describe('parseSearchTypes', () => {
  test('defaults to every DEFAULT section (conversations stay opt-in)', () => {
    expect(parseSearchTypes(undefined)).toEqual(DEFAULT_SECTIONS);
    expect(parseSearchTypes('')).toEqual(DEFAULT_SECTIONS);
    expect(parseSearchTypes('tickets,conversations')).toEqual(['tickets', 'conversations']);
  });

  test('keeps only known sections, case-insensitively', () => {
    expect(parseSearchTypes('Tasks, agents ,bogus')).toEqual(['tasks', 'agents']);
  });

  test('all-unknown input falls back to the default sections', () => {
    expect(parseSearchTypes('bogus,nope')).toEqual(DEFAULT_SECTIONS);
  });
});

describe('globalSearchService.search', () => {
  test('short queries return empty sections without touching the database', async () => {
    const result = await globalSearchService.search(1, { q: 'p' });
    expect(result.sections).toEqual({ tickets: [], tasks: [], agents: [], requesters: [], departments: [] });
    expect(listTicketsMock).not.toHaveBeenCalled();
    expect(prismaMock.ticketTask.findMany).not.toHaveBeenCalled();
  });

  test('types narrows which sections run', async () => {
    const result = await globalSearchService.search(1, { q: 'printer', types: 'tasks' });
    expect(Object.keys(result.sections)).toEqual(['tasks']);
    expect(listTicketsMock).not.toHaveBeenCalled();
    expect(prismaMock.technician.findMany).not.toHaveBeenCalled();
    expect(prismaMock.requester.findMany).not.toHaveBeenCalled();
    expect(prismaMock.ticketTask.findMany).toHaveBeenCalledTimes(1);
  });

  test('tickets section reuses listTickets q semantics and slims the rows', async () => {
    listTicketsMock.mockResolvedValue({
      total: 42,
      items: [{
        id: 7, displayRef: 'TP-7', subject: 'VPN broken', status: 'Open', priority: 3, origin: 'ticketpulse', createdAt: '2026-09-01T00:00:00.000Z',
        requester: { name: 'Ana', email: 'ana@x.com' }, assignedTech: { name: 'Reza' }, description: 'huge body that must not leak',
      }],
    });
    prismaMock.requester.findMany.mockResolvedValueOnce([{ id: 11 }, { id: 12 }]);
    const result = await globalSearchService.search(3, { q: 'vpn', types: 'tickets' });
    // QA 11-09 #5: the header search lets a bare ticket number past the noise/grouping defaults.
    // Perf Phase 1: open + last 12 months (D1), requester ids pre-resolved, count capped at 200.
    expect(listTicketsMock).toHaveBeenCalledWith(
      3,
      { q: 'vpn', pageSize: 7, exactRefAnyState: true, qWords: true, createdWithin: '365d' },
      { qRequesterIds: [11, 12], countCap: 200 },
    );
    expect(result.sections.tickets).toEqual([
      { id: 7, displayRef: 'TP-7', subject: 'VPN broken', status: 'Open', requesterName: 'Ana', priority: 3, assigneeName: 'Reza', createdAt: '2026-09-01T00:00:00.000Z', origin: 'ticketpulse', combinedInto: null },
    ]);
    // Search v2: the match total feeds "View all (N)".
    expect(result.totals.tickets).toBe(42);
  });

  test('QA 11-09 #5: a ticket closed into another carries the "Combined into" target', async () => {
    listTicketsMock.mockResolvedValue({
      total: 1,
      items: [{ id: 119898, displayRef: 'TP-11639', subject: 'Screen issue', status: 'Closed', combinedInto: { id: 119897, displayRef: 'TP-11638', kind: 'combined' } }],
    });
    const result = await globalSearchService.search(3, { q: 'TP-11639', types: 'tickets' });
    expect(result.sections.tickets[0].combinedInto).toEqual({ id: 119897, displayRef: 'TP-11638', kind: 'combined' });
  });

  test('WORKSPACE ISOLATION: a ws2 task never appears in a ws1 search', async () => {
    const result = await globalSearchService.search(1, { q: 'printer', types: 'tasks' });
    expect(result.sections.tasks).toHaveLength(1);
    expect(result.sections.tasks[0]).toMatchObject({
      id: 1, title: 'Replace printer toner', status: 'open', assignedTechName: 'Mehdi',
      ticket: { id: 100, displayRef: 'TP-42', subject: 'Printer down' },
    });
    // Belt AND braces: both the denormalized column and the parent-ticket join
    // must carry the workspace id.
    const { where, take } = prismaMock.ticketTask.findMany.mock.calls[0][0];
    expect(where.workspaceId).toBe(1);
    expect(where.ticket).toEqual({ is: { workspaceId: 1 } });
    expect(where.title).toEqual({ contains: 'printer', mode: 'insensitive' });
    expect(take).toBe(7);
  });

  test('ws2 search sees only the ws2 task, with its FS-born parent ref', async () => {
    const result = await globalSearchService.search(2, { q: 'printer', types: 'tasks' });
    expect(result.sections.tasks).toHaveLength(1);
    expect(result.sections.tasks[0].ticket.displayRef).toBe('#555');
    expect(result.sections.tasks[0].assignedTechName).toBeNull();
  });

  test('agents are workspace-scoped, active-only, and match name OR email', async () => {
    prismaMock.technician.findMany.mockResolvedValue([
      { id: 4, name: 'Gaby', email: 'gaby@bgc.ca', photoUrl: null, location: 'Vancouver' },
    ]);
    const result = await globalSearchService.search(5, { q: 'gaby@', types: 'agents' });
    const args = prismaMock.technician.findMany.mock.calls[0][0];
    expect(args.where.workspaceId).toBe(5);
    expect(args.where.isActive).toBe(true);
    expect(args.where.OR).toEqual([
      { name: { contains: 'gaby@', mode: 'insensitive' } },
      { email: { contains: 'gaby@', mode: 'insensitive' } },
    ]);
    expect(args.take).toBe(7);
    expect(result.sections.agents).toEqual([
      { id: 4, name: 'Gaby', email: 'gaby@bgc.ca', photoUrl: null, location: 'Vancouver' },
    ]);
  });

  test('requesters match by email, are active-only, and skip the Entra directory', async () => {
    prismaMock.requester.findMany.mockResolvedValue([
      { id: 11, name: 'Ana Ruiz', email: 'ana.ruiz@bgc.ca', department: null, entraDepartment: 'Geotech', jobTitle: 'Engineer' },
    ]);
    const result = await globalSearchService.search(1, { q: 'ana.ruiz@', types: 'requesters' });
    const args = prismaMock.requester.findMany.mock.calls[0][0];
    expect(args.where.isActive).toBe(true);
    expect(args.where.OR).toEqual([
      { name: { contains: 'ana.ruiz@', mode: 'insensitive' } },
      { email: { contains: 'ana.ruiz@', mode: 'insensitive' } },
    ]);
    expect(args.take).toBe(21); // over-fetch, then rank + cap at 7
    // entraDepartment backfills the department display field
    expect(result.sections.requesters).toEqual([
      { id: 11, name: 'Ana Ruiz', email: 'ana.ruiz@bgc.ca', department: 'Geotech', jobTitle: 'Engineer', ticketCount: 0 },
    ]);
  });

  test('requesters: a name that starts with the query outranks a contains hit; ticket count breaks ties and is workspace-scoped', async () => {
    prismaMock.requester.findMany.mockResolvedValue([
      { id: 1, name: 'Rosabina Lee', email: 'rl@bgc.ca' },
      { id: 2, name: 'Sabina Greer', email: 'sg@bgc.ca' },
      { id: 3, name: 'Sabina Alvarez', email: 'sa@bgc.ca' },
      { id: 4, name: 'Zed Sabina', email: 'zs@bgc.ca' },
    ]);
    prismaMock.ticket = { groupBy: jest.fn().mockResolvedValue([{ requesterId: 2, _count: { _all: 12 } }, { requesterId: 3, _count: { _all: 3 } }]) };
    const result = await globalSearchService.search(1, { q: 'sabina', types: 'requesters' });
    expect(prismaMock.ticket.groupBy.mock.calls[0][0].where).toEqual({ workspaceId: 1, requesterId: { in: [1, 2, 3, 4] } });
    expect(result.sections.requesters.map((r) => r.name)).toEqual(['Sabina Greer', 'Sabina Alvarez', 'Zed Sabina', 'Rosabina Lee']);
    expect(result.sections.requesters[0].ticketCount).toBe(12);
  });

  test('departments merge both columns case-insensitively, scoped to requesters with tickets here', async () => {
    prismaMock.requester.findMany
      .mockResolvedValueOnce([{ department: 'Accounting' }, { department: 'accounts payable' }, { department: '  ' }])
      .mockResolvedValueOnce([{ entraDepartment: 'ACCOUNTING' }, { entraDepartment: 'Accounting Ops' }]);
    const result = await globalSearchService.search(2, { q: 'acc', types: 'departments' });
    expect(result.sections.departments).toEqual([
      { name: 'Accounting' }, { name: 'Accounting Ops' }, { name: 'accounts payable' },
    ]);
    for (const call of prismaMock.requester.findMany.mock.calls) {
      expect(call[0].where.tickets).toEqual({ some: { workspaceId: 2 } });
    }
  });

  test('departments cap at 7 after merging', async () => {
    prismaMock.requester.findMany
      .mockResolvedValueOnce(Array.from({ length: 6 }, (_, i) => ({ department: `Dept ${i}` })))
      .mockResolvedValueOnce(Array.from({ length: 6 }, (_, i) => ({ entraDepartment: `Entra Dept ${i}` })));
    const result = await globalSearchService.search(1, { q: 'dep', types: 'departments' });
    expect(result.sections.departments).toHaveLength(7);
  });
});

describe('perf Phase 1 (6 Dec 2026)', () => {
  test('departments: the distinct list loads once per workspace and is filtered in memory', async () => {
    prismaMock.requester.findMany
      .mockResolvedValueOnce([{ department: 'Geotechnical' }, { department: 'Finance' }])
      .mockResolvedValueOnce([{ entraDepartment: 'Geomatics' }]);
    const first = await globalSearchService.search(4, { q: 'geo', types: 'departments' });
    const second = await globalSearchService.search(4, { q: 'fin', types: 'departments' });
    expect(first.sections.departments).toEqual([{ name: 'Geomatics' }, { name: 'Geotechnical' }]);
    expect(second.sections.departments).toEqual([{ name: 'Finance' }]);
    // Two reads (one per column) for both searches together, with no text filter in SQL.
    expect(prismaMock.requester.findMany).toHaveBeenCalledTimes(2);
    for (const [args] of prismaMock.requester.findMany.mock.calls) {
      expect(args.where.tickets).toEqual({ some: { workspaceId: 4 } });
      expect(JSON.stringify(args.where)).not.toContain('contains');
    }
  });

  test('D1: "Search all history" drops the 12-month window', async () => {
    await globalSearchService.search(3, { q: 'vpn', types: 'tickets', history: 'all' });
    const [, query] = listTicketsMock.mock.calls[0];
    expect(query.createdWithin).toBeUndefined();
  });

  test('ticket search: matching requester ids come from one capped ILIKE query, shared across workspaces', async () => {
    prismaMock.workspace = { findMany: jest.fn().mockResolvedValue([{ id: 1, name: 'IT' }, { id: 2, name: 'AP' }]) };
    prismaMock.requester.findMany.mockResolvedValueOnce([{ id: 5 }]);
    listTicketsMock.mockResolvedValue({ items: [], total: 0 });
    await globalSearchService.search(1, { q: 'ana', types: 'tickets', workspaceIds: [1, 2] });
    expect(prismaMock.requester.findMany).toHaveBeenCalledTimes(1);
    const args = prismaMock.requester.findMany.mock.calls[0][0];
    expect(args.take).toBe(200);
    expect(args.select).toEqual({ id: true });
    expect(args.orderBy).toEqual({ id: 'asc' }); // the same query always picks the same people
    expect(args.where.OR).toEqual([
      { name: { contains: 'ana', mode: 'insensitive' } },
      { email: { contains: 'ana', mode: 'insensitive' } },
    ]);
    // Only people with a ticket in the searched workspaces (EXISTS on tickets.requester_id).
    expect(args.where.tickets).toEqual({ some: { workspaceId: { in: [1, 2] } } });
    expect(listTicketsMock.mock.calls.map((c) => c[2].qRequesterIds)).toEqual([[5], [5]]);
    delete prismaMock.workspace;
  });

  test('one workspace: the people lookup is scoped to it; hitting the 200-person cap marks the count "200+"', async () => {
    prismaMock.requester.findMany.mockResolvedValueOnce(Array.from({ length: 200 }, (_, i) => ({ id: i + 1 })));
    listTicketsMock.mockResolvedValue({ items: [{ id: 1, displayRef: 'TP-1', subject: 'x', status: 'Open' }], total: 57 });
    const result = await globalSearchService.search(3, { q: 'an', types: 'tickets' });
    expect(prismaMock.requester.findMany.mock.calls[0][0].where.tickets).toEqual({ some: { workspaceId: 3 } });
    expect(result.totals.tickets).toBe(57);
    expect(result.totalsCapped).toEqual({ tickets: true });
  });

  test('a capped ticket count is passed through as totalsCapped ("200+")', async () => {
    listTicketsMock.mockResolvedValue({ items: [{ id: 1, displayRef: 'TP-1', subject: 'Password reset', status: 'Open' }], total: 200, totalCapped: true });
    const result = await globalSearchService.search(1, { q: 'password', types: 'tickets' });
    expect(result.totals.tickets).toBe(200);
    expect(result.totalsCapped).toEqual({ tickets: true });
    expect(result.history).toBe('recent');
  });
});
