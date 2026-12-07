import { jest } from '@jest/globals';

/**
 * Perf Phase 2D — the ticket page's thread (ticketThreadRepository.listThreadView).
 *
 * $queryRaw is emulated over an in-memory table: the emulator reads the same
 * parameters the SQL gets (ticket, source arm, keyset cursor, direction,
 * limit, whitelisted keys) and applies them the way Postgres would, so the
 * paging logic is checked end to end: newest 50 + the opening message,
 * hasEarlier + cursor, keyset pages that tie on occurred_at broken by id,
 * no raw_payload on the wire, `meta` with only the whitelisted keys.
 */

const prismaMock = { $queryRaw: jest.fn() };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const {
  default: repo, THREAD_META_KEYS, THREAD_PAGE_SIZE, encodeThreadCursor, decodeThreadCursor, _resetThreadSummaryCache,
} = await import('../src/services/ticketThreadRepository.js');

const TICKET = 900;
const BASE = Date.parse('2026-11-01T09:00:00.000Z');
let table = [];

/** 120 messages (id 1 = the opening e-mail) + 10 activity rows; ids 68–74 share one timestamp. */
function seed() {
  table = [];
  for (let id = 1; id <= 120; id += 1) {
    const minute = id >= 68 && id <= 74 ? 68 : id;
    table.push({
      id, ticket_id: TICKET, workspace_id: 1, source: 'freshservice_conversation',
      event_type: id === 1 ? 'original_email' : (id === 30 ? 'forward' : 'reply'),
      occurred_at: new Date(BASE + minute * 60_000),
      body_html: `<p>Message ${id}</p>`, body_text: `Message ${id}`,
      content: id % 2 ? `Message ${id}` : `Preview ${id}`,
      ...(id === 12 ? { actor_email: 'Pat.Example@example.com', actor_name: 'Pat Example' } : {}),
      raw_payload: {
        body: `<p>Message ${id}</p><blockquote>${'quoted '.repeat(50)}</blockquote>`,
        body_text: `Message ${id} quoted...`,
        attachments: [{ name: 'big.pdf', size: 999999 }],
        cc_emails: id === 12 ? ['Pat Example <Pat.Example@example.com>'] : [],
        ...(id === 30 ? { forwardTo: ['vendor@example.com'] } : {}),
        ...(id === 115 ? { tpQuotedHistoryTrimmed: true } : {}),
        ...(id === 116 ? { fullBodyHtml: '<html>whole mail</html>' } : {}),
        source: 0,
      },
    });
  }
  for (let i = 1; i <= 10; i += 1) {
    table.push({
      id: 1000 + i, ticket_id: TICKET, workspace_id: 1, source: 'freshservice_activity', event_type: 'status_event',
      occurred_at: new Date(BASE + (i * 10) * 60_000), body_html: null, body_text: null, content: 'set Status as Open',
      raw_payload: { actor: { name: 'FS' }, sub_contents: ['x'] },
    });
  }
  // Rows the page never shows as messages (review: page fill + counts must skip them).
  const extra = (id, minute, over) => table.push({
    id, ticket_id: TICKET, workspace_id: 1, source: 'freshservice_conversation', event_type: 'reply', is_private: false,
    occurred_at: new Date(BASE + minute * 60_000), body_html: null, body_text: null, content: null, raw_payload: {}, ...over,
  });
  extra(201, 115.5, { event_type: 'note', is_private: true, body_text: 'Reply copied [Ticket Pulse mirror]' }); // mirror echo: nowhere
  extra(202, 50.5, { body_text: 'Rita Example has submitted the survey response', raw_payload: { tpSystemKind: 'survey_response' } });
  extra(203, 118.5, {}); // no body at all
  extra(204, 119.5, { body_text: 'Rita Example has submitted the survey response.' }); // legacy system line
  extra(205, 40.5, { body_text: 'Survey in', raw_payload: { source: 5 } }); // FreshService feedback source
}

// Prisma.sql fragments (tests/__mocks__/prismaClient.js): { strings, values }.
const isSql = (v) => v && typeof v === 'object' && Array.isArray(v.strings);
const sqlOf = (v) => (isSql(v) ? { sql: v.strings.join('?'), values: v.values } : null);
/** The whole fragment's text, nested fragments inlined, parameters as '?'. */
const flat = (v) => (isSql(v) ? v.strings.reduce((out, s, i) => out + s + (i < v.values.length ? flat(v.values[i]) : ''), '') : '?');
const cmp = (a, b) => (a.occurred_at - b.occurred_at) || (a.id - b.id);
const before = (row, c) => row.occurred_at < c.occurredAt || (row.occurred_at.getTime() === c.occurredAt.getTime() && row.id < c.id);
const atOrAfter = (row, c) => row.occurred_at > c.occurredAt || (row.occurred_at.getTime() === c.occurredAt.getTime() && row.id >= c.id);

// The page's visibility rules (ticketThreadRepository shownMessageSql), in JS.
const SURVEY = /^\s*.{1,120}\bhas submitted the survey response\.?\s*$/i;
const textOf = (r) => r.body_text || r.content || '';
const echo = (r) => r.source === 'freshservice_conversation' && (r.body_text || r.body_html || '').includes('[Ticket Pulse mirror]');
const hasBody = (r) => Boolean(r.body_text || r.content || r.body_html);
const systemLine = (r) => r.source.startsWith('freshservice') && textOf(r).length <= 500
  && (Boolean(r.raw_payload.tpSystemKind) || (r.is_private !== true && (String(r.raw_payload.source) === '5' || (textOf(r).length <= 200 && SURVEY.test(textOf(r))))));
const shownRow = (r) => r.source !== 'freshservice_activity' && !echo(r) && hasBody(r) && !systemLine(r);
const hiddenRow = (r) => r.source !== 'freshservice_activity' && !echo(r) && (!hasBody(r) || systemLine(r));

function emulate(strings, ...values) {
  const text = strings.join('?');
  const older = values.map((v) => (isSql(v) && flat(v).includes('t.ticket_id =') ? v : null)).find(Boolean);
  if (older) {
    const [tid, , at, , id, openingId] = older.values;
    const rows = table.filter((r) => r.ticket_id === tid && shownRow(r) && before(r, { occurredAt: at, id }) && r.id !== openingId);
    if (!text.includes('count(DISTINCT t.id)')) return [{ n: rows.length }];
    const cc = new Set();
    const to = new Set();
    const fwd = new Set();
    const actors = new Set();
    for (const r of rows) {
      for (const a of r.raw_payload.cc_emails || []) cc.add(a.toLowerCase());
      for (const a of r.raw_payload.to_emails || []) to.add(a.toLowerCase());
      if (r.event_type === 'forward' && !r.raw_payload.directReply) for (const a of r.raw_payload.forwardTo || []) fwd.add(a.toLowerCase());
      if (r.actor_email) actors.add(`${r.actor_email.toLowerCase()}\t${r.actor_name || ''}`);
    }
    return [{ n: rows.length, cc: [...cc], to: [...to], fwd: [...fwd], actors: [...actors] }];
  }
  const tid = values[0];
  const source = flat(values[1]);
  const keyset = values.map(sqlOf).find((v) => v && v.sql.includes('t.occurred_at <'));
  const lower = values.map(sqlOf).find((v) => v && v.sql.includes('t.occurred_at >'));
  const dir = values.map(sqlOf).find((v) => v && (v.sql === 'ASC' || v.sql === 'DESC')).sql;
  const take = values.find((v, i) => i > 0 && typeof v === 'number');
  const keys = values.find((v) => Array.isArray(v));
  const pick = !source.includes('COALESCE') ? (r) => r.source === 'freshservice_activity'
    : (source.includes('AND (NOT (COALESCE') ? hiddenRow : shownRow);
  let rows = table.filter((r) => r.ticket_id === tid && pick(r));
  if (keyset) rows = rows.filter((r) => before(r, { occurredAt: keyset.values[0], id: keyset.values[2] }));
  if (lower) rows = rows.filter((r) => atOrAfter(r, { occurredAt: lower.values[0], id: lower.values[2] }));
  rows.sort(dir === 'ASC' ? cmp : (a, b) => cmp(b, a));
  return rows.slice(0, take).map((r) => {
    const meta = Object.fromEntries(Object.entries(r.raw_payload).filter(([k]) => keys.includes(k)));
    return {
      id: r.id, ticketId: r.ticket_id, workspaceId: r.workspace_id, source: r.source, eventType: r.event_type,
      actorFreshserviceId: null, bodyHtml: r.body_html, bodyText: r.body_text,
      content: r.content === r.body_text ? null : r.content, occurredAt: r.occurred_at,
      meta: Object.keys(meta).length ? meta : null,
      legacyFullBody: Boolean(r.raw_payload.fullBodyHtml || r.raw_payload.fullBodyText),
    };
  });
}

beforeEach(() => {
  seed();
  _resetThreadSummaryCache();
  prismaMock.$queryRaw.mockReset();
  prismaMock.$queryRaw.mockImplementation(emulate);
});

describe('listThreadView — first page', () => {
  test('the newest 50 messages plus the opening one, oldest first, with hasEarlier and a cursor', async () => {
    const { entries, activity, page } = await repo.listThreadView(TICKET);
    expect(THREAD_PAGE_SIZE).toBe(50);
    expect(entries).toHaveLength(51);
    expect(entries[0].id).toBe(1); // the opening e-mail stays on top
    expect(entries.slice(1).map((e) => e.id)).toEqual(Array.from({ length: 50 }, (_, i) => 71 + i));
    expect(page).toMatchObject({ pageSize: 50, hasEarlier: true, openingId: 1, earlierCount: 69 });
    expect(page.before).toBe(encodeThreadCursor(entries[1]));
    // The activity feed comes separately (History tab), newest 100, oldest first,
    // with the system lines / empty rows inside this page's range; the echo goes nowhere.
    expect(activity.map((e) => e.id)).toEqual([...Array.from({ length: 10 }, (_, i) => 1001 + i), 203, 204]);
    expect([...entries, ...activity].map((e) => e.id)).not.toContain(201);
  });

  test('a page holds 50 SHOWN messages and "N more" counts only what the page would show', async () => {
    // Echo, system lines and an empty row sit among the newest messages and the older ones.
    const { entries, page } = await repo.listThreadView(TICKET);
    expect(entries.slice(1).every((e) => e.id >= 71 && e.id <= 120)).toBe(true);
    expect(page.earlierCount).toBe(69); // 202 and 205 (system lines) are not counted
    const sql = prismaMock.$queryRaw.mock.calls.map(([s, ...v]) => flat({ strings: s, values: v })).join('\n');
    expect(sql).toContain("t.source = 'freshservice_conversation'"); // the mirror-echo check
    expect(sql).toContain("raw_payload->>'tpSystemKind'"); // the system-line check
    const markerPassed = prismaMock.$queryRaw.mock.calls.some(([, ...v]) => JSON.stringify(v).includes('[Ticket Pulse mirror]'));
    expect(markerPassed).toBe(true);
  });

  test('the first-page summary is kept per ticket while the cursor holds; a new message refreshes it', async () => {
    await repo.listThreadView(TICKET);
    await repo.listThreadView(TICKET); // a live refetch
    const summaries = () => prismaMock.$queryRaw.mock.calls.filter(([s]) => s.join('').includes('count(DISTINCT t.id)')).length;
    expect(summaries()).toBe(1);
    table.push({ ...table.find((r) => r.id === 120), id: 121, occurred_at: new Date(BASE + 121 * 60_000) });
    await repo.listThreadView(TICKET);
    expect(summaries()).toBe(2);
  });

  test('no raw_payload leaves: explicit columns, meta holds only the whitelisted keys', async () => {
    const { entries } = await repo.listThreadView(TICKET);
    for (const e of entries) {
      expect(e).not.toHaveProperty('rawPayload');
      expect(e.meta).not.toHaveProperty('body');
      expect(e.meta).not.toHaveProperty('body_text');
      expect(e.meta).not.toHaveProperty('attachments');
    }
    const trimmed = entries.find((e) => e.id === 115);
    expect(trimmed.meta).toEqual({ cc_emails: [], tpQuotedHistoryTrimmed: true, source: 0 });
    // A full body left in raw_payload by an old row reads as hasOriginalEmail.
    expect(entries.find((e) => e.id === 116).meta).toMatchObject({ hasOriginalEmail: true });
    expect(entries.find((e) => e.id === 116).meta).not.toHaveProperty('fullBodyHtml');
    // `content` only when it differs from bodyText.
    expect(entries.find((e) => e.id === 117).content).toBeNull();
    expect(entries.find((e) => e.id === 118).content).toBe('Preview 118');

    const [strings, ...values] = prismaMock.$queryRaw.mock.calls.find(([s]) => s.join('').includes('jsonb_each'));
    const sql = strings.join('?');
    expect(sql).not.toMatch(/raw_payload AS|e\.raw_payload,|"rawPayload"/);
    expect(sql).toContain('LIMIT');
    const keys = values.find((v) => Array.isArray(v));
    expect(keys).toEqual([...THREAD_META_KEYS]);
    for (const bulky of ['body', 'body_text', 'description', 'attachments', 'editHistory', 'fullBodyHtml', 'fullBodyText']) {
      expect(keys).not.toContain(bulky);
    }
  });

  test('the participants on messages not loaded ride along (Cc + forward recipients)', async () => {
    const { page } = await repo.listThreadView(TICKET);
    expect(page.participants).toEqual({
      ccAddresses: ['pat example <pat.example@example.com>'],
      toAddresses: [],
      forwardRecipients: ['vendor@example.com'],
      actors: [{ email: 'pat.example@example.com', name: 'Pat Example' }],
    });
  });

  test('a short thread: everything, no cursor, no summary query', async () => {
    table = table.filter((r) => r.id <= 20 || r.id > 1000);
    const { entries, page } = await repo.listThreadView(TICKET);
    expect(entries.map((e) => e.id)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    expect(page).toMatchObject({ hasEarlier: false, before: null, earlierCount: 0 });
    expect(prismaMock.$queryRaw.mock.calls.some(([s]) => s.join('').includes('count(DISTINCT'))).toBe(false);
  });

  test('exactly opening + 50: no earlier page', async () => {
    table = table.filter((r) => r.id <= 51 || r.id > 1000);
    const { entries, page } = await repo.listThreadView(TICKET);
    expect(entries).toHaveLength(51);
    expect(page.hasEarlier).toBe(false);
  });
});

describe('listThreadView — earlier pages (keyset)', () => {
  test('pages walk back without gaps or repeats; ties on occurred_at are broken by id', async () => {
    const first = await repo.listThreadView(TICKET);
    const seen = first.entries.map((e) => e.id);
    let cursor = first.page.before;
    const pages = [];
    while (cursor) {
      // eslint-disable-next-line no-await-in-loop
      const next = await repo.listThreadView(TICKET, { before: cursor });
      pages.push(next);
      seen.unshift(...next.entries.map((e) => e.id));
      // No activity feed on earlier pages; only the History-only rows in their own range.
      expect(next.activity.every((e) => e.source !== 'freshservice_activity')).toBe(true);
      expect(next.page).not.toHaveProperty('participants');
      cursor = next.page.before;
    }
    expect(pages).toHaveLength(2);
    expect(pages[0].activity.map((e) => e.id)).toEqual([205, 202]);
    expect(pages[1].activity).toEqual([]);
    // Earlier pages only count: no participant unpacking past the first page.
    const summaryCalls = prismaMock.$queryRaw.mock.calls.filter(([s]) => s.join('').includes('count(DISTINCT t.id)'));
    expect(summaryCalls).toHaveLength(1);
    // Page 2 starts INSIDE the tie group (ids 68–74 share a timestamp; 71 was the first page's oldest).
    expect(pages[0].entries.map((e) => e.id)).toEqual(Array.from({ length: 50 }, (_, i) => 21 + i));
    expect(pages[0].page).toMatchObject({ hasEarlier: true, earlierCount: 19 });
    // The last page stops before the opening message (already on screen).
    expect(pages[1].entries.map((e) => e.id)).toEqual(Array.from({ length: 19 }, (_, i) => 2 + i));
    expect(pages[1].page).toMatchObject({ hasEarlier: false, before: null, earlierCount: 0 });
    const ids = [...new Set(seen)];
    expect(ids).toHaveLength(seen.length);
    expect(ids.sort((a, b) => a - b)).toEqual(Array.from({ length: 120 }, (_, i) => i + 1));
  });

  test('the keyset SQL compares (occurred_at, id) exactly as the cursor says', async () => {
    const cursor = encodeThreadCursor({ id: 71, occurredAt: new Date(BASE + 68 * 60_000) });
    await repo.listThreadView(TICKET, { before: cursor });
    const keysetCall = prismaMock.$queryRaw.mock.calls.find(([, ...values]) => values.some((v) => sqlOf(v)?.sql.includes('t.occurred_at <')));
    const keyset = keysetCall.slice(1).map(sqlOf).find((v) => v?.sql.includes('t.occurred_at <'));
    expect(keyset.sql).toMatch(/t\.occurred_at < \? OR \(t\.occurred_at = \? AND t\.id < \?\)/);
    expect(keyset.values).toEqual([new Date(BASE + 68 * 60_000), new Date(BASE + 68 * 60_000), 71]);
  });

  test('cursor round-trip; a malformed cursor reads as the first page', async () => {
    const c = encodeThreadCursor({ id: 5, occurredAt: '2026-11-01T09:05:00.000Z' });
    expect(c).toBe('2026-11-01T09:05:00.000Z,5');
    expect(decodeThreadCursor(c)).toEqual({ occurredAt: new Date('2026-11-01T09:05:00.000Z'), id: 5 });
    expect(decodeThreadCursor('nonsense')).toBeNull();
    expect(decodeThreadCursor('2026-11-01T09:05:00.000Z,-3')).toBeNull();
    const { entries } = await repo.listThreadView(TICKET, { before: 'nonsense' });
    expect(entries[0].id).toBe(1);
  });
});
