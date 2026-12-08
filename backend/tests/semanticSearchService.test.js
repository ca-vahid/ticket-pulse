import { jest } from '@jest/globals';

/**
 * Semantic search (8 Dec 2026): the header search's "Similar meaning"
 * section — query embedding (cache, timeout, failure → unavailable), the
 * pgvector SQL (bound values, scope, workspace filter), the score floor, the
 * column/index gate, row shape, and the globalSearchService wiring. Prisma and
 * OpenAI mocked; invented tickets and people only.
 */
const prismaMock = {
  $queryRaw: jest.fn(),
  $queryRawUnsafe: jest.fn(),
  $executeRawUnsafe: jest.fn((sql) => ({ kind: 'exec', sql })),
  $transaction: jest.fn(),
  ticket: { findMany: jest.fn() },
  workspace: { findMany: jest.fn() },
  ticketLink: { findMany: jest.fn() },
};
const warn = jest.fn();
const statusNamesForBase = jest.fn();
const embedQueryTexts = jest.fn();
let configured = true;
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: { statusNamesForBase } }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { listTickets: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn, error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketEmbeddingService.js', () => ({
  EMBEDDING_MODEL: 'text-embedding-3-small',
  EMBEDDING_DIMENSIONS: 256,
  embedQueryTexts,
  isEmbeddingConfigured: () => configured,
  isEmbeddingSandbox: (ws) => [6, 7, 8, 9].includes(Number(ws)),
}));

const semantic = await import('../src/services/semanticSearchService.js');
const {
  similarTickets, embedSearchQuery, buildSimilarSql, vectorLiteral, vecSearchReady, _resetSemanticSearch,
  SIMILAR_MIN_SCORE, SIMILAR_CANDIDATES, SIMILAR_EF_SEARCH, QUERY_CACHE_MAX, QUERY_EMBED_TIMEOUT_MS, VEC_READY_SQL, VEC_INDEX,
} = semantic;
const { default: globalSearchService, parseSearchTypes, DEFAULT_SECTIONS } = await import('../src/services/globalSearchService.js');

const VEC = Array.from({ length: 256 }, (_, i) => (i % 7) / 10);
const OPEN_NAMES = ['Open', 'In Progress', 'Pending'];

// Flatten a (mock) Prisma.sql the way Prisma does: nested fragments inline.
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
const norm = (s) => s.replace(/\s+/g, ' ').trim();
const textOf = (sql) => norm(flatten(sql).strings.join('?'));
const valuesOf = (sql) => flatten(sql).values;

const hit = (ticketId, score, workspaceId = 1) => ({ ticket_id: ticketId, workspace_id: workspaceId, score });
const ticket = (id, extra = {}) => ({
  id, workspaceId: 1, subject: `Invented subject ${id}`, status: 'Open', priority: 2, createdAt: new Date('2026-11-20T17:00:00Z'),
  origin: 'ticketpulse', nativeNumber: id, freshserviceTicketId: null,
  requester: { name: 'Avery Quill' }, assignedTech: { name: 'Jules Hart' }, ...extra,
});

let lastSql = null;
function mockSearch(hits, tickets = null) {
  prismaMock.$transaction.mockImplementation(async (ops) => {
    lastSql = ops[3];
    return [0, 0, 0, hits];
  });
  prismaMock.$queryRaw.mockImplementation((sql) => sql);
  prismaMock.ticket.findMany.mockResolvedValue(tickets || hits.map((h) => ticket(h.ticket_id, { workspaceId: h.workspace_id })));
}

beforeEach(() => {
  jest.clearAllMocks();
  _resetSemanticSearch();
  configured = true;
  lastSql = null;
  prismaMock.$queryRawUnsafe.mockResolvedValue([{ has_column: true, index_valid: true }]);
  prismaMock.workspace.findMany.mockResolvedValue([{ id: 1, name: 'IT' }, { id: 2, name: 'Accounting' }]);
  prismaMock.ticketLink.findMany.mockResolvedValue([]);
  statusNamesForBase.mockResolvedValue(OPEN_NAMES);
  embedQueryTexts.mockResolvedValue([VEC]);
});

describe('the section', () => {
  test('embeds the query once, ranks by vec <=> query with every value bound, sets HNSW search options in one transaction', async () => {
    mockSearch([hit(11, 0.71), hit(12, 0.52)]);
    const out = await similarTickets(1, '  laptop   will not start ');
    expect(embedQueryTexts).toHaveBeenCalledWith(['laptop will not start'], { timeout: QUERY_EMBED_TIMEOUT_MS, maxRetries: 0 });
    const ops = prismaMock.$transaction.mock.calls[0][0];
    expect(ops[0].sql).toBe(`SET LOCAL hnsw.ef_search = ${SIMILAR_EF_SEARCH}`);
    expect(ops[1].sql).toBe("SET LOCAL hnsw.iterative_scan = 'relaxed_order'");
    expect(ops[2].sql).toBe("SET LOCAL statement_timeout = '3s'");
    const text = textOf(lastSql);
    expect(text).toMatch(/WITH nearest AS MATERIALIZED \( SELECT e\.ticket_id, e\.workspace_id, e\.vec <=> \?::vector AS distance FROM ticket_embeddings e JOIN tickets t ON t\.id = e\.ticket_id/);
    expect(text).toMatch(/WHERE e\.workspace_id IN \(\?\) AND t\.workspace_id = e\.workspace_id AND e\.model = \? AND e\.vec IS NOT NULL/);
    expect(text).toMatch(/AND t\.is_noise = false AND t\.status NOT IN \('Deleted', 'Spam'\)/);
    expect(text).toMatch(/ORDER BY distance LIMIT \? \) SELECT ticket_id, workspace_id, 1 - distance AS score FROM nearest ORDER BY distance \+ 0$/);
    const values = valuesOf(lastSql);
    // Nothing interpolated: the vector, workspace, model and limit are all parameters.
    expect(values[0]).toBe(vectorLiteral(VEC));
    expect(values).toContain(1);
    expect(values).toContain('text-embedding-3-small');
    expect(values[values.length - 1]).toBe(SIMILAR_CANDIDATES);
    expect(text).not.toContain('0.1,');
    expect(out.rows.map((r) => r.id)).toEqual([11, 12]);
    expect(out.unavailable).toBeUndefined();
  });

  test('default scope: open work (the workspace Open + Pending names) OR created in the last 12 months', async () => {
    mockSearch([hit(11, 0.6)]);
    const now = new Date('2026-12-08T20:00:00Z');
    await similarTickets(1, 'printer offline', { now });
    expect(statusNamesForBase).toHaveBeenCalledWith(1, ['Open', 'Pending']);
    const text = textOf(lastSql);
    expect(text).toMatch(/AND \(\(t\.workspace_id = \? AND \(t\.created_at >= \? OR t\.status IN \(\?, \?, \?\)\)\)\)/);
    const values = valuesOf(lastSql);
    const start = values.find((v) => v instanceof Date);
    expect(start.getFullYear()).toBe(2025); // 365 days back, local midnight
    expect(values).toEqual(expect.arrayContaining(OPEN_NAMES));
  });

  test('history=all removes the window (noise and Deleted/Spam stay out)', async () => {
    mockSearch([hit(11, 0.6)]);
    await similarTickets(1, 'printer offline', { allHistory: true });
    const text = textOf(lastSql);
    expect(text).not.toMatch(/created_at/);
    expect(text).toMatch(/t\.is_noise = false AND t\.status NOT IN \('Deleted', 'Spam'\)/);
    expect(statusNamesForBase).not.toHaveBeenCalled();
  });

  test('"All my workspaces": one query over the allowed workspaces minus sandboxes, a window per workspace, rows tagged', async () => {
    mockSearch([hit(21, 0.8, 2), hit(11, 0.6, 1)]);
    const out = await similarTickets(1, 'invoice approval', { workspaceIds: [1, 2, 6, 7] });
    const text = textOf(lastSql);
    expect(text).toMatch(/e\.workspace_id IN \(\?, \?\)/);
    expect(text).toMatch(/\(t\.workspace_id = \? AND .*\) OR \(t\.workspace_id = \? AND /);
    const values = valuesOf(lastSql);
    expect(values).not.toContain(6);
    expect(values).not.toContain(7);
    expect(statusNamesForBase).toHaveBeenCalledWith(2, ['Open', 'Pending']);
    expect(out.rows.map((r) => [r.id, r.workspaceId, r.workspaceName])).toEqual([[21, 2, 'Accounting'], [11, 1, 'IT']]);
  });

  test('a sandbox workspace is never searched (no embedding call, no query)', async () => {
    const out = await similarTickets(6, 'printer offline');
    expect(out).toEqual({ rows: [] });
    expect(embedQueryTexts).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  test('drops hits below the score floor; rows look like ticket rows plus score', async () => {
    mockSearch([hit(11, 0.81234), hit(12, SIMILAR_MIN_SCORE), hit(13, SIMILAR_MIN_SCORE - 0.01)]);
    prismaMock.ticketLink.findMany.mockResolvedValue([
      { ticketId: 12, kind: 'merged_into', relatedTicket: { id: 99, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 99, freshserviceTicketId: null } },
    ]);
    const out = await similarTickets(1, 'monitor flickers');
    expect(out.rows.map((r) => r.id)).toEqual([11, 12]);
    expect(prismaMock.ticket.findMany.mock.calls[0][0].where).toEqual({ id: { in: [11, 12] }, workspaceId: { in: [1] } });
    expect(out.rows[0]).toEqual({
      id: 11, displayRef: 'TP-11', subject: 'Invented subject 11', status: 'Open', requesterName: 'Avery Quill', priority: 2,
      assigneeName: 'Jules Hart', createdAt: new Date('2026-11-20T17:00:00Z'), origin: 'ticketpulse', combinedInto: null, score: 0.812,
    });
    expect(out.rows[1].combinedInto).toEqual({ id: 99, displayRef: 'TP-99', kind: 'merged' });
  });

  test('a hit whose ticket is now in another workspace is dropped', async () => {
    mockSearch([hit(11, 0.7)], [ticket(11, { workspaceId: 2 })]);
    const out = await similarTickets(1, 'monitor flickers');
    expect(out.rows).toEqual([]);
  });

  test('under 3 characters: empty, no embedding call', async () => {
    const out = await similarTickets(1, 'ab');
    expect(out).toEqual({ rows: [] });
    expect(embedQueryTexts).not.toHaveBeenCalled();
  });

  test('missing column or invalid index (pre-migration, mid-build): quietly empty, no embedding call', async () => {
    prismaMock.$queryRawUnsafe.mockResolvedValue([{ has_column: false, index_valid: null }]);
    expect(await similarTickets(1, 'printer offline')).toEqual({ rows: [] });
    _resetSemanticSearch();
    prismaMock.$queryRawUnsafe.mockResolvedValue([{ has_column: true, index_valid: false }]);
    expect(await similarTickets(1, 'printer offline')).toEqual({ rows: [] });
    _resetSemanticSearch();
    prismaMock.$queryRawUnsafe.mockRejectedValue(new Error('relation does not exist'));
    expect(await similarTickets(1, 'printer offline')).toEqual({ rows: [] });
    expect(embedQueryTexts).not.toHaveBeenCalled();
    expect(prismaMock.$transaction).not.toHaveBeenCalled();
  });

  test('the readiness check reads the column and the named index, and is cached a minute', async () => {
    expect(VEC_READY_SQL).toContain(`c.relname = '${VEC_INDEX}'`);
    expect(VEC_READY_SQL).toMatch(/a\.attname = 'vec'/);
    expect(VEC_READY_SQL).toMatch(/indisvalid/);
    expect(await vecSearchReady(1_000)).toBe(true);
    expect(await vecSearchReady(30_000)).toBe(true);
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledTimes(1);
    await vecSearchReady(70_000);
    expect(prismaMock.$queryRawUnsafe).toHaveBeenCalledTimes(2);
  });

  test('OpenAI failure → empty and unavailable, never an error; 2 outage failures in a row → a 30 s backoff without calls', async () => {
    embedQueryTexts.mockRejectedValue(Object.assign(new Error('Rate limit'), { status: 429 }));
    expect(await similarTickets(1, 'printer offline')).toEqual({ rows: [], unavailable: true });
    // One failure is not an outage yet: the next query still asks.
    expect(await similarTickets(1, 'scanner jammed')).toEqual({ rows: [], unavailable: true });
    expect(embedQueryTexts).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledTimes(1); // the backoff starts
    expect(await similarTickets(1, 'toner low')).toEqual({ rows: [], unavailable: true });
    expect(embedQueryTexts).toHaveBeenCalledTimes(2);
  });

  test('a success in between resets the count; 5xx and timeouts count, a 400 never trips the backoff', async () => {
    embedQueryTexts
      .mockRejectedValueOnce(Object.assign(new Error('Bad gateway'), { status: 502 }))
      .mockResolvedValueOnce([VEC])
      .mockRejectedValueOnce(Object.assign(new Error('Bad gateway'), { status: 502 }))
      .mockRejectedValueOnce(Object.assign(new Error('too long'), { status: 400 }))
      .mockRejectedValueOnce(Object.assign(new Error('too long'), { status: 400 }))
      .mockResolvedValue([VEC]);
    await embedSearchQuery('q one');
    await embedSearchQuery('q two'); // success: count back to 0
    await embedSearchQuery('q three'); // 502: 1
    await embedSearchQuery('q four'); // 400: not counted
    await embedSearchQuery('q five'); // 400: not counted
    expect(await embedSearchQuery('q six')).toBe(VEC); // still asking
    expect(embedQueryTexts).toHaveBeenCalledTimes(6);
    expect(semantic.isOutageError({ status: 503 })).toBe(true);
    expect(semantic.isOutageError(new Error('embeddings call took over 2500 ms'))).toBe(true);
    expect(semantic.isOutageError({ status: 400 })).toBe(false);
    expect(semantic.isOutageError({ status: 401 })).toBe(false);
  });

  test('the text embedded is cut at 500 characters', async () => {
    await embedSearchQuery(`${'word '.repeat(300)}end`);
    const sent = embedQueryTexts.mock.calls[0][0][0];
    expect(sent.length).toBeLessThanOrEqual(semantic.QUERY_MAX_CHARS);
    expect(sent.endsWith(' ')).toBe(false);
  });

  test('at most 4 embedding calls in flight across the process; the 5th is unavailable', async () => {
    const releases = [];
    embedQueryTexts.mockImplementation(() => new Promise((r) => { releases.push(() => r([VEC])); }));
    const calls = ['alpha', 'bravo', 'charlie', 'delta'].map((q) => embedSearchQuery(q));
    expect(await embedSearchQuery('echo')).toBeNull();
    expect(embedQueryTexts).toHaveBeenCalledTimes(semantic.MAX_CONCURRENT_EMBEDS);
    releases.forEach((r) => r());
    await Promise.all(calls);
    embedQueryTexts.mockResolvedValue([VEC]);
    expect(await embedSearchQuery('echo')).toBe(VEC); // room again
  });

  test('per person: 30 embedding calls a minute, cache hits free, others unaffected', async () => {
    const now = 100_000;
    for (let i = 0; i < semantic.USER_EMBEDS_PER_MINUTE; i += 1) await embedSearchQuery(`ask ${i}`, { now, userKey: 'Avery@Example.test' });
    expect(await embedSearchQuery('one too many', { now, userKey: 'avery@example.test' })).toBeNull();
    expect(await embedSearchQuery('ask 3', { now, userKey: 'avery@example.test' })).toBe(VEC); // cached
    expect(await embedSearchQuery('someone else', { now, userKey: 'rowan@example.test' })).toBe(VEC);
    expect(await embedSearchQuery('a minute later', { now: now + 60_001, userKey: 'avery@example.test' })).toBe(VEC);
  });

  test('the route-level userKey reaches the rate limit through the search', async () => {
    mockSearch([hit(11, 0.7)]);
    for (let i = 0; i < semantic.USER_EMBEDS_PER_MINUTE; i += 1) await embedSearchQuery(`warm ${i}`, { userKey: 'jules@example.test' });
    const out = await globalSearchService.search(1, { q: 'brand new words', types: 'similar', userKey: 'jules@example.test' });
    expect(out.unavailable).toEqual({ similar: true });
  });

  test('status lookup fails → the date window alone (no invented open names)', async () => {
    mockSearch([hit(11, 0.6)]);
    statusNamesForBase.mockRejectedValue(new Error('registry down'));
    await similarTickets(1, 'printer offline');
    const text = textOf(lastSql);
    expect(text).toMatch(/AND \(\(t\.workspace_id = \? AND t\.created_at >= \?\)\)/);
    expect(valuesOf(lastSql)).not.toContain('Open');
  });

  test('no OpenAI key → unavailable', async () => {
    configured = false;
    expect(await similarTickets(1, 'printer offline')).toEqual({ rows: [], unavailable: true });
  });

  test('a slow embeddings call times out at 2.5 s → unavailable', async () => {
    jest.useFakeTimers();
    try {
      embedQueryTexts.mockImplementation(() => new Promise(() => {}));
      const pending = similarTickets(1, 'printer offline');
      await jest.advanceTimersByTimeAsync(QUERY_EMBED_TIMEOUT_MS + 10);
      expect(await pending).toEqual({ rows: [], unavailable: true });
    } finally {
      jest.useRealTimers();
    }
  });

  test('a failing vector query → empty (not unavailable, not thrown)', async () => {
    prismaMock.$transaction.mockRejectedValue(new Error('operator does not exist: double precision[] <=> vector'));
    prismaMock.$queryRaw.mockImplementation((sql) => sql);
    expect(await similarTickets(1, 'printer offline')).toEqual({ rows: [] });
  });
});

describe('the query cache', () => {
  test('same text (case and spacing aside) within 10 minutes = one API call; after 10 minutes, a new one', async () => {
    await embedSearchQuery('Printer Offline', { now: 1_000 });
    await embedSearchQuery('  printer   offline ', { now: 2_000 });
    expect(embedQueryTexts).toHaveBeenCalledTimes(1);
    await embedSearchQuery('printer offline', { now: 1_000 + 10 * 60_000 + 1 });
    expect(embedQueryTexts).toHaveBeenCalledTimes(2);
  });

  test('concurrent asks for one text share one call', async () => {
    let release;
    embedQueryTexts.mockImplementation(() => new Promise((r) => { release = () => r([VEC]); }));
    const a = embedSearchQuery('vpn drops');
    const b = embedSearchQuery('VPN drops');
    release();
    expect(await a).toBe(VEC);
    expect(await b).toBe(VEC);
    expect(embedQueryTexts).toHaveBeenCalledTimes(1);
  });

  test('holds at most 500 queries, evicting the least recently used', async () => {
    const now = 5_000;
    for (let i = 0; i < QUERY_CACHE_MAX; i += 1) await embedSearchQuery(`query ${i}`, { now });
    await embedSearchQuery('query 0', { now }); // touch: now most recent
    await embedSearchQuery('one more', { now }); // evicts "query 1"
    embedQueryTexts.mockClear();
    await embedSearchQuery('query 0', { now });
    expect(embedQueryTexts).not.toHaveBeenCalled();
    await embedSearchQuery('query 1', { now });
    expect(embedQueryTexts).toHaveBeenCalledTimes(1);
  });

  test('a wrong-sized vector is not cached and reads as unavailable', async () => {
    embedQueryTexts.mockResolvedValue([[0.1, 0.2]]);
    expect(await embedSearchQuery('printer offline')).toBeNull();
  });
});

describe('buildSimilarSql', () => {
  test('a workspace with no open names keeps the date window only', () => {
    const sql = buildSimilarSql({ workspaceIds: [3], queryVector: '[1,0]', windows: [{ workspaceId: 3, start: new Date('2025-12-08T08:00:00Z'), openNames: [] }] });
    expect(textOf(sql)).toMatch(/AND \(\(t\.workspace_id = \? AND t\.created_at >= \?\)\)/);
  });
});

describe('globalSearchService wiring', () => {
  test("'similar' is opt-in: not in the default sections, accepted when asked", () => {
    expect(DEFAULT_SECTIONS).not.toContain('similar');
    expect(parseSearchTypes('similar')).toEqual(['similar']);
    expect(parseSearchTypes(undefined)).not.toContain('similar');
  });

  test('?types=similar answers the rows and passes `unavailable` through', async () => {
    mockSearch([hit(11, 0.7)]);
    const ok = await globalSearchService.search(1, { q: 'printer offline', types: 'similar' });
    expect(ok.sections.similar.map((r) => r.id)).toEqual([11]);
    expect(ok.unavailable).toBeUndefined();

    _resetSemanticSearch();
    embedQueryTexts.mockRejectedValue(new Error('timeout'));
    const down = await globalSearchService.search(1, { q: 'printer offline', types: 'similar' });
    expect(down.sections.similar).toEqual([]);
    expect(down.unavailable).toEqual({ similar: true });
  });

  test('history=all and the "all" scope reach the section', async () => {
    mockSearch([hit(21, 0.7, 2)]);
    await globalSearchService.search(1, { q: 'printer offline', types: 'similar', history: 'all', workspaceIds: [1, 2] });
    const text = textOf(lastSql);
    expect(text).toMatch(/e\.workspace_id IN \(\?, \?\)/);
    expect(text).not.toMatch(/created_at/);
  });
});
