import { jest } from '@jest/globals';

/**
 * Perf Phase 3H (8 Dec 2026): the conversation search's description half
 * ranks on the stored tsvectors in ticket_description_search when the switch
 * is on AND that table's own GIN index is valid — independently of the
 * message table — falls back to the old query on any failure, and answers in
 * exactly the old shape with the same D1 scope. Prisma mocked; invented
 * people and text only.
 */
const prismaMock = {
  workspace: { findMany: jest.fn() },
  appSettings: { findUnique: jest.fn() },
  $queryRaw: jest.fn(),
  $queryRawUnsafe: jest.fn(),
};
const warn = jest.fn();
const statusNamesForBase = jest.fn();
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { listTickets: jest.fn() } }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: { statusNamesForBase } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn, error: jest.fn(), debug: jest.fn() } }));

const {
  default: globalSearchService, searchTablesOn, threadSearchTableOn, descriptionSearchTableOn,
  THREAD_SEARCH_INDEX, DESCRIPTION_SEARCH_INDEX, _resetSearchCaches, buildConversationSql,
} = await import('../src/services/globalSearchService.js');

const OPEN_NAMES = ['Open', 'In Progress', 'Pending'];
const BOTH = [{ name: THREAD_SEARCH_INDEX, valid: true }, { name: DESCRIPTION_SEARCH_INDEX, valid: true }];
const DESCRIPTIONS_ONLY = [{ name: THREAD_SEARCH_INDEX, valid: false }, { name: DESCRIPTION_SEARCH_INDEX, valid: true }];

const ROW = {
  entry_id: 5n, ticket_id: 10, actor_name: 'Dana Field', occurred_at: new Date('2026-11-01T18:00:00Z'), event_type: 'customer_reply',
  rank: 0.5, snippet: 'reset my [[printer]]', subject: 'Login', status: 'Open', origin: 'ticketpulse', native_number: 42, freshservice_ticket_id: null, total: 201n,
};
const DESCRIPTION_ROW = {
  entry_id: null, ticket_id: 11, actor_name: null, occurred_at: new Date('2026-10-01T18:00:00Z'), event_type: 'description',
  rank: 0.2, snippet: '[[printer]] jammed', subject: 'Jammed', status: 'Closed', origin: 'freshservice', native_number: null, freshservice_ticket_id: 777n, total: 201n,
};

// Flatten nested Prisma.sql fragments the way Prisma does (see threadSearchTable.test.js).
const isSql = (v) => v && typeof v === 'object' && Array.isArray(v.strings) && Array.isArray(v.values);
function flatten(sqlObj) {
  const strings = [sqlObj.strings[0]];
  const values = [];
  sqlObj.values.forEach((v, i) => {
    const next = sqlObj.strings[i + 1];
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
}
const sqlOf = (call) => flatten(call[0]).strings.join('?').replace(/\?\s*,\s*(?=\?)/g, '?,');
const valuesOf = (call) => flatten(call[0]).values;
const messageHalf = (sql) => sql.slice(sql.indexOf('WITH hits AS'), sql.indexOf('UNION ALL'));
const descriptionHalf = (sql) => sql.slice(sql.indexOf('UNION ALL'), sql.indexOf('visible AS'));
const afterHits = (sql) => sql.slice(sql.indexOf('visible AS'));
const norm = (s) => s.replace(/\s+/g, ' ');
const wsPlaceholders = (call) => valuesOf(call).filter((v) => typeof v === 'number' && v !== 7 && v !== 201);

const savedEnv = process.env.THREAD_SEARCH_TABLE;
beforeEach(() => {
  jest.clearAllMocks();
  _resetSearchCaches();
  delete process.env.THREAD_SEARCH_TABLE;
  prismaMock.appSettings.findUnique.mockResolvedValue(null);
  prismaMock.workspace.findMany.mockResolvedValue([{ id: 1, name: 'IT' }, { id: 2, name: 'Accounting' }]);
  statusNamesForBase.mockResolvedValue(OPEN_NAMES);
  prismaMock.$queryRawUnsafe.mockResolvedValue(BOTH);
});
afterAll(() => {
  if (savedEnv === undefined) delete process.env.THREAD_SEARCH_TABLE;
  else process.env.THREAD_SEARCH_TABLE = savedEnv;
});

describe('the switch: each half on its own index', () => {
  test('off by default, both halves; no catalog read', async () => {
    expect(await searchTablesOn()).toEqual({ messages: false, descriptions: false });
    expect(prismaMock.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  test('switch on + both indexes valid → both tables, from ONE catalog query', async () => {
    prismaMock.appSettings.findUnique.mockResolvedValue({ value: 'on' });
    expect(await searchTablesOn(1_000)).toEqual({ messages: true, descriptions: true });
    expect(await threadSearchTableOn(2_000)).toBe(true);
    expect(await descriptionSearchTableOn(3_000)).toBe(true);
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledTimes(1); // cached a minute, both answers together
    expect(prismaMock.$queryRawUnsafe.mock.calls[0][0]).toContain(`c.relname IN ('${THREAD_SEARCH_INDEX}', '${DESCRIPTION_SEARCH_INDEX}')`);
    expect(DESCRIPTION_SEARCH_INDEX).toBe('ticket_description_search_tsv_idx');
    expect(warn).not.toHaveBeenCalled();
  });

  test('only the thread index valid → messages on, descriptions off, and one warning naming the description fix', async () => {
    process.env.THREAD_SEARCH_TABLE = 'on';
    prismaMock.$queryRawUnsafe.mockResolvedValue([{ name: THREAD_SEARCH_INDEX, valid: true }]);
    expect(await searchTablesOn(1_000)).toEqual({ messages: true, descriptions: false });
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/ticket_description_search_tsv_idx is missing or invalid — descriptions use the old query \(run backfill-thread-search\.mjs --target descriptions --build-index\)/);
    expect(await searchTablesOn(70_000)).toEqual({ messages: true, descriptions: false });
    expect(warn).toHaveBeenCalledTimes(1); // not again while still missing
  });

  test('only the description index valid → descriptions on, messages off', async () => {
    process.env.THREAD_SEARCH_TABLE = 'on';
    prismaMock.$queryRawUnsafe.mockResolvedValue(DESCRIPTIONS_ONLY);
    expect(await searchTablesOn()).toEqual({ messages: false, descriptions: true });
  });

  test('an INVALID description index (failed CONCURRENTLY build) counts as missing; turns on once valid', async () => {
    process.env.THREAD_SEARCH_TABLE = 'on';
    prismaMock.$queryRawUnsafe.mockResolvedValueOnce([{ name: THREAD_SEARCH_INDEX, valid: true }, { name: DESCRIPTION_SEARCH_INDEX, valid: false }]);
    expect(await descriptionSearchTableOn(1_000)).toBe(false);
    expect(await descriptionSearchTableOn(61_001)).toBe(true); // --build-index finished meanwhile
  });

  test('env off wins over everything; a failing catalog read means both off', async () => {
    process.env.THREAD_SEARCH_TABLE = 'off';
    prismaMock.appSettings.findUnique.mockResolvedValue({ value: 'on' });
    expect(await searchTablesOn()).toEqual({ messages: false, descriptions: false });
    _resetSearchCaches();
    process.env.THREAD_SEARCH_TABLE = 'on';
    prismaMock.$queryRawUnsafe.mockRejectedValue(new Error('permission denied for table pg_index'));
    expect(await searchTablesOn()).toEqual({ messages: false, descriptions: false });
  });
});

describe('the query builder: description half', () => {
  const recent = { start: new Date('2025-12-08T08:00:00Z'), openNames: OPEN_NAMES };

  test("'table': ranks on the stored tsv; no description re-parse anywhere before the top 7", () => {
    const text = sqlOf([buildConversationSql({ workspaceId: 4, q: 'printer', recent: null, source: 'table', descriptionSource: 'table' })]);
    const half = descriptionHalf(text);
    expect(half).toMatch(/SELECT NULL AS entry_id, d\.ticket_id, d\.created_at AS occurred_at,\s+ts_rank\(d\.tsv, plainto_tsquery\('english', \?\)\) AS rank/);
    expect(half).toMatch(/FROM ticket_description_search d/);
    expect(half).toMatch(/d\.workspace_id = \?/);
    expect(half).toMatch(/d\.tsv @@ plainto_tsquery\('english', \?\)/);
    expect(half).not.toMatch(/to_tsvector|description_text|FROM tickets t/);
    // No parsing at all before the pick: only ts_headline reads the description, for the 7 picked rows.
    const beforePick = text.slice(0, text.indexOf('top_hits AS'));
    expect(beforePick).not.toMatch(/to_tsvector|description_text/);
    expect(text.match(/ts_headline/g)).toHaveLength(1);
    expect(text.indexOf('ts_headline')).toBeGreaterThan(text.indexOf('top_hits AS'));
    expect(text).toMatch(/CASE WHEN th\.entry_id IS NULL THEN t\.description_text ELSE e\.body_text END/);
  });

  test("'tickets' (default): the old tickets_fts_idx expression, unchanged", () => {
    const text = sqlOf([buildConversationSql({ workspaceId: 4, q: 'printer', recent: null, source: 'table' })]);
    const half = norm(descriptionHalf(text));
    expect(half).toContain("ts_rank(to_tsvector('english', coalesce(t.subject, '') || ' ' || coalesce(t.description_text, '')), plainto_tsquery('english', ?)) AS rank");
    expect(half).toContain("FROM tickets t WHERE t.workspace_id = ? AND (t.is_noise = false OR t.noise_rule_matched LIKE 'Grouped: same request%')");
    expect(half).toContain("AND to_tsvector('english', coalesce(t.subject, '') || ' ' || coalesce(t.description_text, '')) @@ plainto_tsquery('english', ?)");
    expect(half).not.toMatch(/ticket_description_search/);
  });

  test('the two halves pick their sources independently', () => {
    const mixed = sqlOf([buildConversationSql({ workspaceId: 4, q: 'printer', source: 'entries', descriptionSource: 'table' })]);
    expect(messageHalf(mixed)).toMatch(/FROM ticket_thread_entries e/);
    expect(descriptionHalf(mixed)).toMatch(/FROM ticket_description_search d/);
  });

  test('scope on the table: created in the window OR the ticket is open (the same hashed open-id list as messages)', () => {
    const call = [buildConversationSql({ workspaceId: 4, q: 'printer', recent, source: 'table', descriptionSource: 'table' })];
    const text = sqlOf(call);
    expect(norm(descriptionHalf(text))).toContain(
      'AND (d.created_at >= ? OR d.ticket_id IN (SELECT ot.id FROM tickets ot WHERE ot.workspace_id = ? AND ot.status IN (?,?,?)))',
    );
    expect(valuesOf(call).filter((v) => v instanceof Date)).toEqual([recent.start, recent.start]);
    // Message half + its open list, description half + its open list: all this workspace.
    expect(wsPlaceholders(call)).toEqual([4, 4, 4, 4]);
    // history=all: no window in either half.
    const all = [buildConversationSql({ workspaceId: 4, q: 'printer', recent: null, source: 'table', descriptionSource: 'table' })];
    expect(sqlOf(all)).not.toMatch(/occurred_at >=|created_at >=|tickets ot/);
    expect(wsPlaceholders(all)).toEqual([4, 4]);
    // Open names only, no start (defensive shape the builder accepts): created_at window alone.
    const noOpen = sqlOf([buildConversationSql({ workspaceId: 4, q: 'printer', recent: { start: recent.start, openNames: [] }, descriptionSource: 'table' })]);
    expect(norm(descriptionHalf(noOpen))).toContain('AND d.created_at >= ?');
  });

  test('noise / grouping: filtered for every hit in `visible`, identical text on both description sources', () => {
    const table = sqlOf([buildConversationSql({ workspaceId: 4, q: 'printer', recent, source: 'table', descriptionSource: 'table' })]);
    const old = sqlOf([buildConversationSql({ workspaceId: 4, q: 'printer', recent, source: 'table', descriptionSource: 'tickets' })]);
    expect(norm(afterHits(table))).toBe(norm(afterHits(old)));
    expect(norm(afterHits(table))).toContain(
      "visible AS ( SELECT h.entry_id, h.ticket_id, h.occurred_at, h.rank FROM hits h JOIN tickets t ON t.id = h.ticket_id WHERE (t.is_noise = false OR t.noise_rule_matched LIKE 'Grouped: same request%') )",
    );
    // Same ordering: rank, then date, then unique ids (stable pages), top 7; capped count over `visible`.
    expect(norm(table)).toContain('SELECT * FROM visible ORDER BY rank DESC, occurred_at DESC, ticket_id DESC, entry_id DESC NULLS LAST LIMIT ?');
    expect(norm(table)).toMatch(/ORDER BY th\.rank DESC, th\.occurred_at DESC, th\.ticket_id DESC, th\.entry_id DESC NULLS LAST$/);
    // The message half is untouched by the description source.
    expect(messageHalf(table)).toBe(messageHalf(old));
  });
});

describe('the service', () => {
  beforeEach(() => { process.env.THREAD_SEARCH_TABLE = 'on'; });

  test('both indexes valid: one query, both halves on their tables', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([ROW, DESCRIPTION_ROW]);
    await globalSearchService.search(3, { q: 'printer', types: 'conversations', history: 'all' });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = sqlOf(prismaMock.$queryRaw.mock.calls[0]);
    expect(messageHalf(sql)).toMatch(/FROM ticket_thread_search s/);
    expect(descriptionHalf(sql)).toMatch(/FROM ticket_description_search d/);
    expect(wsPlaceholders(prismaMock.$queryRaw.mock.calls[0])).toEqual([3, 3]);
  });

  test('only the thread index valid: the description half keeps the old expression', async () => {
    prismaMock.$queryRawUnsafe.mockResolvedValue([{ name: THREAD_SEARCH_INDEX, valid: true }]);
    prismaMock.$queryRaw.mockResolvedValueOnce([]);
    await globalSearchService.search(1, { q: 'printer', types: 'conversations' });
    const sql = sqlOf(prismaMock.$queryRaw.mock.calls[0]);
    expect(messageHalf(sql)).toMatch(/FROM ticket_thread_search s/);
    expect(descriptionHalf(sql)).toMatch(/FROM tickets t/);
    expect(sql).not.toMatch(/ticket_description_search/);
  });

  test('only the description index valid: messages re-parse as before, descriptions read the table', async () => {
    prismaMock.$queryRawUnsafe.mockResolvedValue(DESCRIPTIONS_ONLY);
    prismaMock.$queryRaw.mockResolvedValueOnce([]);
    await globalSearchService.search(1, { q: 'printer', types: 'conversations' });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = sqlOf(prismaMock.$queryRaw.mock.calls[0]);
    expect(messageHalf(sql)).toMatch(/FROM ticket_thread_entries e/);
    expect(descriptionHalf(sql)).toMatch(/FROM ticket_description_search d/);
  });

  test('the response shape is identical to the old query', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([ROW, DESCRIPTION_ROW]);
    const onPath = await globalSearchService.search(1, { q: 'printer', types: 'conversations' });
    process.env.THREAD_SEARCH_TABLE = 'off';
    prismaMock.$queryRaw.mockResolvedValueOnce([ROW, DESCRIPTION_ROW]);
    const offPath = await globalSearchService.search(1, { q: 'printer', types: 'conversations' });
    expect(onPath).toEqual(offPath);
    expect(onPath.sections.conversations[1]).toEqual({
      id: 't-11', entryId: null, ticketId: 11, displayRef: '#777', subject: 'Jammed', status: 'Closed', where: 'description', authorName: null, at: DESCRIPTION_ROW.occurred_at, snippet: '[[printer]] jammed',
    });
    expect(onPath.totals.conversations).toBe(200);
    expect(onPath.totalsCapped).toEqual({ conversations: true });
  });

  test('fallback: a failing table query is answered by the old query (both halves re-parsing), one warning naming both tables', async () => {
    prismaMock.$queryRaw
      .mockRejectedValueOnce(new Error('relation "ticket_description_search" does not exist'))
      .mockResolvedValueOnce([DESCRIPTION_ROW]);
    const res = await globalSearchService.search(1, { q: 'printer', types: 'conversations' });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
    const [first, second] = prismaMock.$queryRaw.mock.calls.map(sqlOf);
    expect(descriptionHalf(first)).toMatch(/FROM ticket_description_search d/);
    expect(messageHalf(second)).toMatch(/FROM ticket_thread_entries e/);
    expect(descriptionHalf(second)).toMatch(/FROM tickets t/);
    expect(second).not.toMatch(/ticket_description_search|ticket_thread_search/);
    // The fallback keeps the scope: same window start, same open names, same workspace.
    const fv = valuesOf(prismaMock.$queryRaw.mock.calls[1]);
    expect(fv.filter((v) => v instanceof Date)).toHaveLength(2);
    expect(fv).toEqual(expect.arrayContaining(OPEN_NAMES));
    expect(res.sections.conversations).toEqual([expect.objectContaining({ id: 't-11', where: 'description' })]);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toMatch(/Conversation search: ticket_thread_search \+ ticket_description_search query failed, using the old query/);
  });

  test('fallback with only the description table in use names only that table', async () => {
    prismaMock.$queryRawUnsafe.mockResolvedValue(DESCRIPTIONS_ONLY);
    prismaMock.$queryRaw.mockRejectedValueOnce(new Error('canceling statement due to statement timeout')).mockResolvedValueOnce([]);
    await globalSearchService.search(1, { q: 'printer', types: 'conversations' });
    const failed = warn.mock.calls.map((c) => c[0]).filter((m) => /query failed/.test(m));
    expect(failed).toEqual([expect.stringMatching(/^Conversation search: ticket_description_search query failed, using the old query/)]);
  });

  test('all-workspaces scope: one query per workspace, each half scoped to its own id', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    await globalSearchService.search(1, { q: 'printer', types: 'conversations', workspaceIds: [1, 2] });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
    const scoped = prismaMock.$queryRaw.mock.calls.map(wsPlaceholders);
    expect(scoped.sort()).toEqual([[1, 1, 1, 1], [2, 2, 2, 2]]);
    for (const c of prismaMock.$queryRaw.mock.calls) expect(descriptionHalf(sqlOf(c))).toMatch(/FROM ticket_description_search d/);
  });

  /**
   * A fixture "database" honouring the scope the way Postgres would: a match
   * counts when its date is in the window or its ticket is open; without a
   * window, all match. Noise is the `visible` step's job, on both sources.
   */
  const DAY = 24 * 3600 * 1000;
  const now = Date.now();
  const MATCHES = [
    { entry_id: 101n, ticket_id: 1, status: 'Closed', occurred_at: new Date(now - 30 * DAY), subject: 'Recent closed' },
    { entry_id: null, ticket_id: 4, status: 'Resolved', occurred_at: new Date(now - 800 * DAY), subject: 'Old resolved description' },
    { entry_id: null, ticket_id: 5, status: 'Pending', occurred_at: new Date(now - 800 * DAY), subject: 'Old pending description' },
    { entry_id: null, ticket_id: 6, status: 'Closed', occurred_at: new Date(now - 20 * DAY), subject: 'Recent closed description' },
  ];
  function honourScope(sqlObj) {
    const text = sqlOf([sqlObj]);
    const flat = valuesOf([sqlObj]);
    const start = flat.find((v) => v instanceof Date);
    const open = new Set(flat.filter((v) => typeof v === 'string' && OPEN_NAMES.includes(v)));
    const windowed = /created_at >= \?/.test(descriptionHalf(text));
    const rows = MATCHES.filter((m) => !windowed || m.occurred_at >= start || open.has(m.status));
    return rows.map((m) => ({
      ...m, actor_name: null, event_type: m.entry_id === null ? 'description' : 'customer_reply', rank: 0.1, snippet: '[[printer]]',
      origin: 'ticketpulse', native_number: m.ticket_id, freshservice_ticket_id: null, total: BigInt(rows.length),
    }));
  }

  test.each(['on', 'off'])('switch %s: an old description is found when its ticket is open; an old closed one only with history=all', async (value) => {
    process.env.THREAD_SEARCH_TABLE = value;
    prismaMock.$queryRaw.mockImplementation(async (sqlObj) => honourScope(sqlObj));
    const byDefault = await globalSearchService.search(1, { q: 'printer', types: 'conversations' });
    expect(byDefault.sections.conversations.map((r) => r.subject)).toEqual(['Recent closed', 'Old pending description', 'Recent closed description']);
    const all = await globalSearchService.search(1, { q: 'printer', types: 'conversations', history: 'all' });
    expect(all.sections.conversations).toHaveLength(4);
    const source = value === 'on' ? /FROM ticket_description_search d/ : /FROM tickets t/;
    for (const c of prismaMock.$queryRaw.mock.calls) expect(descriptionHalf(sqlOf(c))).toMatch(source);
  });
});
