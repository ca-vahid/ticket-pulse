import { jest } from '@jest/globals';

/**
 * Perf Phase 3G (7 Dec 2026): conversation search reads the stored tsvectors
 * in ticket_thread_search when switched on, falls back to the old query on
 * any failure, and answers in exactly the old shape. Both sources apply the
 * D1 scope (open tickets + the last 12 months; history=all drops it). Prisma
 * mocked; invented people and text only.
 */
const prismaMock = {
  workspace: { findMany: jest.fn() },
  appSettings: { findUnique: jest.fn() },
  $queryRaw: jest.fn(),
  // The GIN-index validity check (pg_index.indisvalid) behind the switch.
  $queryRawUnsafe: jest.fn(),
};
const warn = jest.fn();
const statusNamesForBase = jest.fn();
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { listTickets: jest.fn() } }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: { statusNamesForBase } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn, error: jest.fn(), debug: jest.fn() } }));

const {
  default: globalSearchService, threadSearchTableOn, THREAD_SEARCH_SETTING_KEY, THREAD_SEARCH_INDEX, _resetSearchCaches, buildConversationSql,
} = await import('../src/services/globalSearchService.js');

// The workspace's open-work statuses (Open + Pending bases), incl. a custom one.
const OPEN_NAMES = ['Open', 'In Progress', 'Pending'];

const ROW = {
  entry_id: 5n, ticket_id: 10, actor_name: 'Dana Field', occurred_at: new Date('2026-11-01T18:00:00Z'), event_type: 'customer_reply',
  rank: 0.5, snippet: 'reset my [[password]]', subject: 'Login', status: 'Open', origin: 'ticketpulse', native_number: 42, freshservice_ticket_id: null, total: 201n,
};
const DESCRIPTION_ROW = {
  entry_id: null, ticket_id: 11, actor_name: null, occurred_at: new Date('2026-10-01T18:00:00Z'), event_type: 'description',
  rank: 0.2, snippet: '[[password]] expired', subject: 'Expired', status: 'Closed', origin: 'freshservice', native_number: null, freshservice_ticket_id: 777n, total: 201n,
};

// $queryRaw receives one Prisma.sql object (buildConversationSql). The jest
// Prisma mock (tests/__mocks__/prismaClient.js) keeps nested fragments as
// values; real Prisma flattens them. Flatten here the way Prisma does.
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
const ticketHalf = (sql) => sql.slice(sql.indexOf('UNION ALL'), sql.indexOf('visible AS'));
const norm = (s) => s.replace(/\s+/g, ' ');

const savedEnv = process.env.THREAD_SEARCH_TABLE;
beforeEach(() => {
  jest.clearAllMocks();
  _resetSearchCaches();
  delete process.env.THREAD_SEARCH_TABLE;
  prismaMock.appSettings.findUnique.mockResolvedValue(null);
  prismaMock.workspace.findMany.mockResolvedValue([{ id: 1, name: 'IT' }, { id: 2, name: 'Accounting' }]);
  statusNamesForBase.mockResolvedValue(OPEN_NAMES);
  // Only the message table's index is valid here, so these tests cover the
  // message half alone (the description half keeps the tickets expression);
  // tests/descriptionSearchTable.test.js covers the description table.
  prismaMock.$queryRawUnsafe.mockResolvedValue([{ name: THREAD_SEARCH_INDEX, valid: true }]);
});
// Warnings about the message table only (a missing description index logs its own line once).
const messageWarns = () => warn.mock.calls.filter((c) => !/ticket_description_search_tsv_idx/.test(c[0]));
afterAll(() => {
  if (savedEnv === undefined) delete process.env.THREAD_SEARCH_TABLE;
  else process.env.THREAD_SEARCH_TABLE = savedEnv;
});

describe('the switch', () => {
  test('off by default: no env, no setting', async () => {
    expect(await threadSearchTableOn()).toBe(false);
    expect(prismaMock.appSettings.findUnique).toHaveBeenCalledWith({ where: { key: THREAD_SEARCH_SETTING_KEY }, select: { value: true } });
    expect(THREAD_SEARCH_SETTING_KEY).toBe('thread_search_table');
  });

  test('app setting "on" turns it on; read once a minute, not per search', async () => {
    prismaMock.appSettings.findUnique.mockResolvedValue({ value: 'on' });
    expect(await threadSearchTableOn(1_000)).toBe(true);
    prismaMock.appSettings.findUnique.mockResolvedValue({ value: 'off' });
    expect(await threadSearchTableOn(30_000)).toBe(true); // cached
    expect(await threadSearchTableOn(61_001)).toBe(false); // re-read after 60 s
    expect(prismaMock.appSettings.findUnique).toHaveBeenCalledTimes(2);
  });

  test('env wins both ways, without reading the setting', async () => {
    process.env.THREAD_SEARCH_TABLE = 'on';
    expect(await threadSearchTableOn()).toBe(true);
    prismaMock.appSettings.findUnique.mockResolvedValue({ value: 'on' });
    process.env.THREAD_SEARCH_TABLE = 'off';
    expect(await threadSearchTableOn()).toBe(false);
    expect(prismaMock.appSettings.findUnique).not.toHaveBeenCalled();
  });

  test('an unreadable setting means off, never a failed search', async () => {
    prismaMock.appSettings.findUnique.mockRejectedValue(new Error('relation "app_settings" does not exist'));
    expect(await threadSearchTableOn()).toBe(false);
  });

  test('off (and no catalog read) when not asked for', async () => {
    expect(await threadSearchTableOn()).toBe(false);
    expect(prismaMock.$queryRawUnsafe).not.toHaveBeenCalled();
  });

  test('asked for but the GIN index is missing → refuses (off) and logs once', async () => {
    prismaMock.appSettings.findUnique.mockResolvedValue({ value: 'on' });
    prismaMock.$queryRawUnsafe.mockResolvedValue([]);
    expect(await threadSearchTableOn(1_000)).toBe(false);
    // One catalog query for both search indexes (Phase 3H), each judged on its own row.
    expect(prismaMock.$queryRawUnsafe.mock.calls[0][0]).toMatch(/SELECT c\.relname AS name, i\.indisvalid AS valid\s+FROM pg_index i\s+JOIN pg_class c ON c\.oid = i\.indexrelid/);
    expect(prismaMock.$queryRawUnsafe.mock.calls[0][0]).toContain(`c.relname IN ('${THREAD_SEARCH_INDEX}', 'ticket_description_search_tsv_idx')`);
    expect(THREAD_SEARCH_INDEX).toBe('ticket_thread_search_tsv_idx');
    expect(messageWarns()).toHaveLength(1);
    expect(messageWarns()[0][0]).toMatch(/ticket_thread_search_tsv_idx is missing or invalid — using the old query \(run backfill-thread-search\.mjs --build-index\)/);
    // Re-checked a minute later; still missing → still off, not logged again.
    expect(await threadSearchTableOn(62_000)).toBe(false);
    expect(messageWarns()).toHaveLength(1);
  });

  test('an INVALID index (a failed CONCURRENTLY build) counts as missing, also when env forces on', async () => {
    process.env.THREAD_SEARCH_TABLE = 'on';
    prismaMock.$queryRawUnsafe.mockResolvedValue([{ name: THREAD_SEARCH_INDEX, valid: false }]);
    expect(await threadSearchTableOn()).toBe(false);
    _resetSearchCaches();
    prismaMock.$queryRawUnsafe.mockRejectedValue(new Error('permission denied for table pg_index'));
    expect(await threadSearchTableOn()).toBe(false);
  });

  test('the index check is cached with the switch (once a minute), and turns on once the index is valid', async () => {
    prismaMock.appSettings.findUnique.mockResolvedValue({ value: 'on' });
    prismaMock.$queryRawUnsafe.mockResolvedValueOnce([{ name: THREAD_SEARCH_INDEX, valid: false }]);
    expect(await threadSearchTableOn(1_000)).toBe(false);
    expect(await threadSearchTableOn(30_000)).toBe(false); // cached: no second catalog read
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    expect(await threadSearchTableOn(61_001)).toBe(true); // --build-index finished meanwhile
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledTimes(2);
  });

  test('a search with the switch asked for but no valid index runs the old query only', async () => {
    process.env.THREAD_SEARCH_TABLE = 'on';
    prismaMock.$queryRawUnsafe.mockResolvedValue([]);
    prismaMock.$queryRaw.mockResolvedValueOnce([ROW]);
    await globalSearchService.search(1, { q: 'password', types: 'conversations' });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    expect(sqlOf(prismaMock.$queryRaw.mock.calls[0])).not.toMatch(/ticket_thread_search/);
  });
});

describe('switch off: the old source', () => {
  test('ranks by re-parsing ticket_thread_entries.body_text; never touches ticket_thread_search', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([ROW]);
    const res = await globalSearchService.search(1, { q: 'password', types: 'conversations' });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    const sql = sqlOf(prismaMock.$queryRaw.mock.calls[0]);
    expect(sql).not.toMatch(/ticket_thread_search/);
    expect(messageHalf(sql)).toMatch(/FROM ticket_thread_entries e/);
    expect(messageHalf(sql)).toMatch(/to_tsvector\('english', coalesce\(e\.body_text, ''\)\)/);
    expect(res.totals.conversations).toBe(200);
    expect(res.totalsCapped).toEqual({ conversations: true });
  });
});

describe('switch on: ticket_thread_search', () => {
  beforeEach(() => { process.env.THREAD_SEARCH_TABLE = 'on'; });

  test('ranks on the stored tsv (no body re-parse), top 7, snippets for those 7 only, count capped at 201', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([ROW, DESCRIPTION_ROW]);
    await globalSearchService.search(3, { q: 'password', types: 'conversations', history: 'all' });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(1);
    const call = prismaMock.$queryRaw.mock.calls[0];
    const sql = sqlOf(call);
    const hits = messageHalf(sql);
    expect(hits).toMatch(/FROM ticket_thread_search s/);
    expect(hits).toMatch(/ts_rank\(s\.tsv, plainto_tsquery\('english', \?\)\)/);
    expect(hits).toMatch(/s\.tsv @@ plainto_tsquery\('english', \?\)/);
    expect(hits).toMatch(/s\.workspace_id = \?/);
    // The 1.65 GB table is not in the ranking at all...
    expect(hits).not.toMatch(/ticket_thread_entries/);
    expect(hits).not.toMatch(/body_text/);
    // ...only joined for the 7 picked rows, where ts_headline reads the original body.
    expect(sql.match(/ts_headline/g)).toHaveLength(1);
    expect(sql.indexOf('ts_headline')).toBeGreaterThan(sql.indexOf('top_hits AS'));
    expect(sql).toMatch(/LEFT JOIN ticket_thread_entries e ON e\.id = th\.entry_id/);
    expect(sql).toMatch(/LIMIT \?\s*\)\s*SELECT th\.entry_id/);
    expect(sql).not.toMatch(/count\(\*\) OVER/);
    const values = valuesOf(call);
    expect(values).toEqual(expect.arrayContaining([7, 201, 3, 'password']));
    // history=all: the only workspace placeholders are the two halves', both this workspace.
    expect(values.filter((v) => typeof v === 'number' && v !== 7 && v !== 201)).toEqual([3, 3]);
  });

  test('same filters as the old source: noise/grouping rule kept; no privacy filter (decided 7 Dec)', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    await globalSearchService.search(1, { q: 'password', types: 'conversations' });
    process.env.THREAD_SEARCH_TABLE = 'off';
    await globalSearchService.search(1, { q: 'password', types: 'conversations' });
    const [table, old] = prismaMock.$queryRaw.mock.calls.map(sqlOf);
    for (const sql of [table, old]) {
      expect(sql).toMatch(/\(t\.is_noise = false OR t\.noise_rule_matched LIKE 'Grouped: same request%'\)/);
      expect(sql).not.toMatch(/is_private|visibility/);
    }
    // Everything after the message half is the same SQL on both sources.
    expect(norm(table.slice(table.indexOf('UNION ALL')))).toBe(norm(old.slice(old.indexOf('UNION ALL'))));
    // And the values line up one for one (same window, same names, same workspace).
    const [tv, ov] = prismaMock.$queryRaw.mock.calls.map(valuesOf);
    expect(tv).toEqual(ov);
  });

  test('the response shape is identical to the old source', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([ROW, DESCRIPTION_ROW]);
    const onPath = await globalSearchService.search(1, { q: 'password', types: 'conversations' });
    process.env.THREAD_SEARCH_TABLE = 'off';
    prismaMock.$queryRaw.mockResolvedValueOnce([ROW, DESCRIPTION_ROW]);
    const offPath = await globalSearchService.search(1, { q: 'password', types: 'conversations' });
    expect(onPath).toEqual(offPath);
    expect(onPath.sections.conversations).toEqual([
      { id: 5, entryId: 5, ticketId: 10, displayRef: 'TP-42', subject: 'Login', status: 'Open', where: 'conversation', authorName: 'Dana Field', at: ROW.occurred_at, snippet: 'reset my [[password]]' },
      { id: 't-11', entryId: null, ticketId: 11, displayRef: '#777', subject: 'Expired', status: 'Closed', where: 'description', authorName: null, at: DESCRIPTION_ROW.occurred_at, snippet: '[[password]] expired' },
    ]);
    expect(onPath.totals.conversations).toBe(200);
    expect(onPath.totalsCapped).toEqual({ conversations: true });
  });

  test('an uncapped count stays exact', async () => {
    prismaMock.$queryRaw.mockResolvedValueOnce([{ ...ROW, total: 3n }]);
    const res = await globalSearchService.search(1, { q: 'password', types: 'conversations' });
    expect(res.totals.conversations).toBe(3);
    expect(res.totalsCapped).toEqual({});
  });

  test('fallback: a failing table query is answered by the old query, with one warning', async () => {
    prismaMock.$queryRaw
      .mockRejectedValueOnce(new Error('relation "ticket_thread_search" does not exist'))
      .mockResolvedValueOnce([ROW]);
    const res = await globalSearchService.search(1, { q: 'password', types: 'conversations' });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
    expect(messageHalf(sqlOf(prismaMock.$queryRaw.mock.calls[0]))).toMatch(/FROM ticket_thread_search s/);
    expect(messageHalf(sqlOf(prismaMock.$queryRaw.mock.calls[1]))).toMatch(/FROM ticket_thread_entries e/);
    // The fallback keeps the same scope.
    expect(valuesOf(prismaMock.$queryRaw.mock.calls[1])).toEqual(valuesOf(prismaMock.$queryRaw.mock.calls[0]));
    expect(res.sections.conversations).toHaveLength(1);
    expect(res.sections.conversations[0]).toMatchObject({ entryId: 5, displayRef: 'TP-42' });
    expect(messageWarns()).toHaveLength(1);
    expect(messageWarns()[0][0]).toMatch(/: ticket_thread_search query failed, using the old query/);
    // A second failure within the minute falls back again but does not log again.
    prismaMock.$queryRaw.mockRejectedValueOnce(new Error('canceling statement due to statement timeout')).mockResolvedValueOnce([]);
    await globalSearchService.search(1, { q: 'password', types: 'conversations' });
    expect(messageWarns()).toHaveLength(1);
  });

  test('both queries failing leaves the section empty and marked unavailable, as before', async () => {
    prismaMock.$queryRaw.mockRejectedValue(new Error('boom'));
    const res = await globalSearchService.search(1, { q: 'password', types: 'conversations' });
    expect(res.sections.conversations).toEqual([]);
    expect(res.totals.conversations).toBe(0);
  });

  test('all-workspaces scope runs the table query once per workspace, each scoped to its own id', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    await globalSearchService.search(1, { q: 'password', types: 'conversations', workspaceIds: [1, 2] });
    expect(prismaMock.$queryRaw).toHaveBeenCalledTimes(2);
    // Message half, open-ticket list, ticket half: three workspace placeholders, all the same id.
    const scoped = prismaMock.$queryRaw.mock.calls.map((c) => valuesOf(c).filter((v) => typeof v === 'number' && v !== 7 && v !== 201));
    expect(scoped.sort()).toEqual([[1, 1, 1], [2, 2, 2]]);
    expect(statusNamesForBase.mock.calls.map((c) => c[0]).sort()).toEqual([1, 2]);
    for (const c of prismaMock.$queryRaw.mock.calls) expect(messageHalf(sqlOf(c))).toMatch(/FROM ticket_thread_search s/);
  });

  test('D3 still applies: under 3 characters nothing runs', async () => {
    const res = await globalSearchService.search(1, { q: 'pw', types: 'conversations' });
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
    expect(res.sections.conversations).toEqual([]);
  });
});

describe('D1 scope: open tickets + the last 12 months, both sources', () => {
  const DAY = 24 * 3600 * 1000;

  test.each(['table', 'entries'])('%s: by default a message counts when written in the window OR its ticket is open work', (source) => {
    const start = new Date('2025-12-07T08:00:00Z');
    const sql = buildConversationSql({ workspaceId: 4, q: 'printer', recent: { start, openNames: OPEN_NAMES }, source });
    const text = sqlOf([sql]);
    const alias = source === 'table' ? 's' : 'e';
    expect(norm(messageHalf(text))).toContain(
      `AND (${alias}.occurred_at >= ? OR ${alias}.ticket_id IN (SELECT ot.id FROM tickets ot WHERE ot.workspace_id = ? AND ot.status IN (?,?,?)))`,
    );
    // Ticket descriptions: exactly the ticket section's rule (created in the window OR open).
    expect(norm(ticketHalf(text))).toContain('AND (t.created_at >= ? OR t.status IN (?,?,?))');
    const values = valuesOf([sql]);
    expect(values.filter((v) => v instanceof Date)).toEqual([start, start]);
    expect(values).toEqual(expect.arrayContaining(OPEN_NAMES));
    expect(values.filter((v) => v === 4)).toHaveLength(3);
  });

  test.each(['table', 'entries'])('%s: history=all (recent = null) has no window at all', (source) => {
    const text = buildConversationSql({ workspaceId: 4, q: 'printer', recent: null, source });
    const text2 = sqlOf([text]);
    expect(text2).not.toMatch(/occurred_at >=|created_at >=|ot\.status|tickets ot/);
  });

  test('the service: default scope reads the open-work names (Open + Pending bases) and a 12-month start; history=all skips both', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    await globalSearchService.search(6, { q: 'printer', types: 'conversations' });
    expect(statusNamesForBase).toHaveBeenCalledWith(6, ['Open', 'Pending']);
    const [start] = valuesOf(prismaMock.$queryRaw.mock.calls[0]).filter((v) => v instanceof Date);
    const ageDays = (Date.now() - start.getTime()) / DAY;
    expect(ageDays).toBeGreaterThan(364);
    expect(ageDays).toBeLessThan(367);
    statusNamesForBase.mockClear();
    await globalSearchService.search(6, { q: 'printer', types: 'conversations', history: 'all' });
    expect(statusNamesForBase).not.toHaveBeenCalled();
    expect(sqlOf(prismaMock.$queryRaw.mock.calls[1])).not.toMatch(/occurred_at >=|created_at >=/);
  });

  test('a status registry failure falls back to the canonical Open + Pending names, never a failed search', async () => {
    statusNamesForBase.mockRejectedValueOnce(new Error('registry down'));
    prismaMock.$queryRaw.mockResolvedValue([]);
    await globalSearchService.search(6, { q: 'printer', types: 'conversations' });
    const values = valuesOf(prismaMock.$queryRaw.mock.calls[0]);
    expect(values).toEqual(expect.arrayContaining(['Open', 'Pending']));
  });

  /**
   * A fixture "database" that honours the scope the way Postgres would: it
   * reads the window start and open names from the query's values and keeps a
   * message when it is recent or its ticket is open (a description when the
   * ticket was created recently or is open). Without a window, all match.
   */
  const now = Date.now();
  const MATCHES = [
    { entry_id: 101n, ticket_id: 1, status: 'Closed', occurred_at: new Date(now - 30 * DAY), subject: 'Recent closed' },
    { entry_id: 102n, ticket_id: 2, status: 'In Progress', occurred_at: new Date(now - 700 * DAY), subject: 'Old but open' },
    { entry_id: 103n, ticket_id: 3, status: 'Closed', occurred_at: new Date(now - 700 * DAY), subject: 'Old and closed' },
    { entry_id: null, ticket_id: 4, status: 'Resolved', occurred_at: new Date(now - 800 * DAY), subject: 'Old resolved description' },
    { entry_id: null, ticket_id: 5, status: 'Pending', occurred_at: new Date(now - 800 * DAY), subject: 'Old pending description' },
  ];
  function honourScope(sqlObj) {
    const text = sqlOf([sqlObj]);
    const flat = valuesOf([sqlObj]);
    const start = flat.find((v) => v instanceof Date);
    const open = new Set(flat.filter((v) => typeof v === 'string' && OPEN_NAMES.includes(v)));
    const windowed = /occurred_at >= \?/.test(text);
    const rows = MATCHES.filter((m) => !windowed || m.occurred_at >= start || open.has(m.status));
    return rows.map((m) => ({
      ...m, actor_name: null, event_type: m.entry_id === null ? 'description' : 'customer_reply', rank: 0.1, snippet: '[[printer]]',
      origin: 'ticketpulse', native_number: m.ticket_id, freshservice_ticket_id: null, total: BigInt(rows.length),
    }));
  }

  test.each(['on', 'off'])('switch %s: an open ticket older than 12 months is still found; an old closed one only with history=all', async (switchValue) => {
    process.env.THREAD_SEARCH_TABLE = switchValue;
    prismaMock.$queryRaw.mockImplementation(async (sqlObj) => honourScope(sqlObj));
    const byDefault = await globalSearchService.search(1, { q: 'printer', types: 'conversations' });
    expect(byDefault.sections.conversations.map((r) => r.subject)).toEqual(['Recent closed', 'Old but open', 'Old pending description']);
    expect(byDefault.totals.conversations).toBe(3);
    expect(byDefault.history).toBe('recent');
    const all = await globalSearchService.search(1, { q: 'printer', types: 'conversations', history: 'all' });
    expect(all.sections.conversations.map((r) => r.subject)).toEqual(['Recent closed', 'Old but open', 'Old and closed', 'Old resolved description', 'Old pending description']);
    expect(all.history).toBe('all');
    const source = switchValue === 'on' ? /FROM ticket_thread_search s/ : /FROM ticket_thread_entries e/;
    for (const c of prismaMock.$queryRaw.mock.calls) expect(messageHalf(sqlOf(c))).toMatch(source);
  });
});
