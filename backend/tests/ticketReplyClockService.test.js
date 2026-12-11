import { jest } from '@jest/globals';
import { Prisma } from '@prisma/client';

/**
 * QA 09-18 #5 — reply clocks derived from the conversation: who spoke last,
 * when the requester last wrote, when an agent last replied.
 */
const queryRaw = jest.fn();
const appSettings = { findUnique: jest.fn(), create: jest.fn(), update: jest.fn() };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: { $queryRaw: queryRaw, appSettings } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const svc = await import('../src/services/ticketReplyClockService.js');

const t = (iso) => new Date(iso);

beforeEach(() => { queryRaw.mockReset(); });

describe('replyClocksFor', () => {
  test('reads the newest requester and agent messages per ticket from a newest-first stream', async () => {
    queryRaw.mockResolvedValue([
      // ticket 1: agent replied last, requester wrote before that
      { ticket_id: 1, id: 30, incoming: false, author_type: 'agent', occurred_at: t('2026-09-18T10:00:00Z') },
      { ticket_id: 1, id: 20, incoming: true, author_type: null, occurred_at: t('2026-09-17T10:00:00Z') },
      { ticket_id: 1, id: 10, incoming: false, author_type: 'agent', occurred_at: t('2026-09-16T10:00:00Z') },
      // ticket 2: requester spoke last
      { ticket_id: 2, id: 41, incoming: null, author_type: 'requester', occurred_at: t('2026-09-18T12:00:00Z') },
      { ticket_id: 2, id: 40, incoming: false, author_type: 'agent', occurred_at: t('2026-09-18T11:00:00Z') },
    ]);
    const clocks = await svc.replyClocksFor([1, 2, 3, 3, 'x']);
    expect(clocks.get(1)).toEqual({ lastRequesterReplyAt: t('2026-09-17T10:00:00Z'), lastAgentReplyAt: t('2026-09-18T10:00:00Z'), lastAgentEntryId: 30, latestIsAgent: true });
    expect(clocks.get(2)).toEqual({ lastRequesterReplyAt: t('2026-09-18T12:00:00Z'), lastAgentReplyAt: t('2026-09-18T11:00:00Z'), lastAgentEntryId: 40, latestIsAgent: false });
    expect(clocks.has(3)).toBe(false);
  });

  test('an empty id list never queries; a failed query yields an empty map', async () => {
    expect((await svc.replyClocksFor([])).size).toBe(0);
    expect(queryRaw).not.toHaveBeenCalled();
    queryRaw.mockRejectedValue(new Error('boom'));
    expect((await svc.replyClocksFor([1])).size).toBe(0);
  });
});

describe('replyClockMinutes + minutesSince', () => {
  test('minutes since each clock, null when it never happened', async () => {
    const now = t('2026-09-18T12:00:00Z').getTime();
    queryRaw.mockResolvedValue([{ ticket_id: 5, id: 1, incoming: false, author_type: 'agent', occurred_at: t('2026-09-18T09:00:00Z') }]);
    expect(await svc.replyClockMinutes(5, now)).toEqual({ lastRequesterReplyMinutes: null, lastAgentReplyMinutes: 180 });
    expect(svc.minutesSince(null)).toBeNull();
    expect(svc.minutesSince('not a date')).toBeNull();
  });
});

describe('requesterSilentCandidates', () => {
  test('maps rows and refuses to run without statuses or a cutoff', async () => {
    expect(await svc.requesterSilentCandidates(1, { statuses: [], cutoff: new Date() })).toEqual([]);
    expect(await svc.requesterSilentCandidates(1, { statuses: ['Pending'], cutoff: 'nope' })).toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
    queryRaw.mockResolvedValue([{ ticket_id: 9, entry_id: 77, occurred_at: t('2026-09-15T10:00:00Z') }]);
    const rows = await svc.requesterSilentCandidates(1, { statuses: ['Pending Response'], cutoff: t('2026-09-18T10:00:00Z') });
    expect(rows).toEqual([{
      ticketId: 9, lastAgentEntryId: 77, lastAgentReplyAt: t('2026-09-15T10:00:00Z'),
      statusEnteredAt: null, silentSince: t('2026-09-15T10:00:00Z'), clockFrom: 'agent_reply',
    }]);
    expect(queryRaw).toHaveBeenCalledTimes(1);
  });

  // QA 12-01 #2 — replied Monday, set to Pending Response, moved to plain
  // Pending, parked/reopened, set back to Pending a week later: the silence
  // counts from that last status entry, never from the week-old reply.
  test('the clock never starts before the ticket entered its current status', async () => {
    queryRaw.mockResolvedValue([
      // Re-entered Pending a week after our reply → counts from the entry.
      { ticket_id: 11, entry_id: 501, occurred_at: t('2025-03-03T17:56:00Z'), entered_at: t('2025-03-10T14:54:00Z') },
      // Set to Pending a minute after our reply → still the reply's clock (stamp unchanged).
      { ticket_id: 12, entry_id: 502, occurred_at: t('2025-03-03T17:56:00Z'), entered_at: t('2025-03-03T17:55:00Z') },
    ]);
    const rows = await svc.requesterSilentCandidates(1, { statuses: ['Pending'], cutoff: t('2025-03-14T00:00:00Z'), run: { workflowId: 5, workflowVersion: 1, silentHours: 96 } });
    expect(rows[0]).toMatchObject({ ticketId: 11, lastAgentEntryId: 501, statusEnteredAt: t('2025-03-10T14:54:00Z'), silentSince: t('2025-03-10T14:54:00Z'), clockFrom: 'status_entered' });
    expect(rows[1]).toMatchObject({ ticketId: 12, lastAgentEntryId: 502, silentSince: t('2025-03-03T17:56:00Z'), clockFrom: 'agent_reply' });
    const [strings, ...values] = queryRaw.mock.calls[0];
    const sql = [...strings].join('?');
    // The latest REAL entry into the current status (same-status rows skipped)…
    expect(sql).toContain("a.details->>'newStatus' = latest.ticket_status");
    expect(sql).toContain("a.details->>'oldStatus' <> latest.ticket_status");
    // …must itself be at or before the cutoff, and the order is by the later of the two.
    expect(sql).toMatch(/sa\.performed_at <= \?/);
    expect(sql).toContain('GREATEST(latest.occurred_at, sa.performed_at)');
    expect(values.filter((v) => v instanceof Date && v.getTime() === t('2025-03-14T00:00:00Z').getTime())).toHaveLength(2);
    // The already-fired anti-join still keys on the reply's stamp: nothing refires.
    expect(JSON.stringify(queryRaw.mock.calls[0])).toContain('silent:96h:');
    expect(JSON.stringify(queryRaw.mock.calls[0])).not.toContain('silent:96h:status:');
  });

  test('replyClockStart: the later of our reply and the status entry', () => {
    const reply = t('2025-03-03T17:56:00Z');
    expect(svc.replyClockStart(reply, null)).toEqual({ silentSince: reply, clockFrom: 'agent_reply' });
    expect(svc.replyClockStart(reply, t('2025-03-03T17:00:00Z'))).toEqual({ silentSince: reply, clockFrom: 'agent_reply' });
    expect(svc.replyClockStart(reply, t('2025-03-10T14:54:00Z'))).toEqual({ silentSince: t('2025-03-10T14:54:00Z'), clockFrom: 'status_entered' });
    expect(svc.replyClockStart(reply, 'garbage')).toEqual({ silentSince: reply, clockFrom: 'agent_reply' });
  });

  test('no hand-over filter in the scan: an open ticket whose hand-over close failed keeps its clock (the engine holds only closed ones)', async () => {
    queryRaw.mockResolvedValue([]);
    await svc.requesterSilentCandidates(1, { statuses: ['Pending'], cutoff: t('2026-09-18T10:00:00Z') });
    expect([...queryRaw.mock.calls[0][0]].join('?')).not.toContain('handed_over');
  });

  test('with the workflow given, tickets it already fired for leave the scan (no LIMIT starvation)', async () => {
    queryRaw.mockResolvedValue([]);
    await svc.requesterSilentCandidates(1, { statuses: ['Pending'], cutoff: t('2026-09-18T10:00:00Z'), run: { workflowId: 21, workflowVersion: 3, silentHours: 72 } });
    const flat = JSON.stringify(queryRaw.mock.calls[0]);
    expect(flat).toContain('NOT EXISTS');
    expect(flat).toContain('notification-workflow:21:3:%');
    expect(flat).toContain('silent:72h:');
    // Without it (older callers): no anti-join.
    queryRaw.mockClear();
    await svc.requesterSilentCandidates(1, { statuses: ['Pending'], cutoff: t('2026-09-18T10:00:00Z') });
    expect(JSON.stringify(queryRaw.mock.calls[0])).not.toContain('NOT EXISTS');
  });

  test('review I1 (10 Dec 2026): with anyVersion, a stamp fired under ANY published version leaves the scan (a republish never re-reminds)', async () => {
    queryRaw.mockResolvedValue([]);
    await svc.requesterSilentCandidates(1, { statuses: ['Pending'], cutoff: t('2026-09-18T10:00:00Z'), run: { workflowId: 21, workflowVersion: 3, silentHours: 72, anyVersion: true } });
    const flat = JSON.stringify(queryRaw.mock.calls[0]);
    expect(flat).toContain('notification-workflow:21:%');
    expect(flat).not.toContain('notification-workflow:21:3:%');
    // The pure builder: the version-free prefix, the stamp suffix.
    // Nested fragments inlined, other values as $n (real Prisma.Sql or the test double).
    const render = (fragment) => {
      const values = [];
      const walk = (s) => s.strings.reduce((out, str, i) => {
        let next = out + str;
        if (i < s.values.length) {
          const v = s.values[i];
          if (v && Array.isArray(v.strings)) next += walk(v);
          else { values.push(v); next += `$${values.length}`; }
        }
        return next;
      }, '');
      return { text: walk(fragment).replace(/\s+/g, ' '), values };
    };
    const sql = render(svc.alreadyRanSql({ workflowId: 21, workflowVersion: 3, anyVersion: true }, Prisma.sql`t.id`, Prisma.sql`${'silent:72h:'}::text || x.id::text`));
    expect(sql.values).toEqual([21, 'notification-workflow:21:%', 'silent:72h:']);
    expect(sql.text).toContain('r.ticket_id = t.id');
    expect(sql.text).toContain("r.dedupe_key LIKE $2::text AND r.dedupe_key LIKE ('%:' || $3::text || x.id::text)");
    expect(render(svc.alreadyRanSql({ workflowId: 21, workflowVersion: 3 }, Prisma.sql`t.id`, Prisma.sql`'x'`)).values).toEqual([21, 'notification-workflow:21:3:%']);
  });
});

// QA 11-30 #1 — the status-entry clock: a Pending ticket we never publicly
// answered since the requester last wrote counts from when it entered its
// current status, floored at the backlog-guard moment.
describe('statusSilenceCandidate (the rule for one ticket)', () => {
  const entered = t('2026-11-20T18:00:00Z');
  const cutoff = t('2026-11-26T18:00:00Z');
  const row = (over = {}) => ({
    ticket_id: 41, activity_id: 555, entered_at: entered,
    last_incoming: null, last_author_type: null, last_occurred_at: null, ...over,
  });

  test('only private notes (no public message at all): counts from the status entry', () => {
    expect(svc.statusSilenceCandidate(row(), { cutoff, fallbackSince: t('2026-01-01T00:00:00Z') })).toEqual({
      ticketId: 41, statusActivityId: 555, statusEnteredAt: entered, silentSince: entered,
    });
  });

  test('the requester wrote BEFORE it was set to Pending and we never replied publicly: counts from the status entry', () => {
    const before = row({ last_incoming: true, last_occurred_at: t('2026-11-20T17:00:00Z') });
    expect(svc.statusSilenceCandidate(before, { cutoff })?.silentSince).toEqual(entered);
  });

  test('a requester reply AFTER the status entry stops the clock', () => {
    expect(svc.statusSilenceCandidate(row({ last_author_type: 'requester', last_occurred_at: t('2026-11-21T09:00:00Z') }), { cutoff })).toBeNull();
    expect(svc.statusSilenceCandidate(row({ last_incoming: true, last_occurred_at: t('2026-11-21T09:00:00Z') }), { cutoff })).toBeNull();
  });

  test('our public reply is the latest message: the reply clock owns the ticket (no double count)', () => {
    expect(svc.statusSilenceCandidate(row({ last_incoming: false, last_author_type: 'agent', last_occurred_at: t('2026-11-19T09:00:00Z') }), { cutoff })).toBeNull();
  });

  test('no status entry → no clock', () => {
    expect(svc.statusSilenceCandidate(row({ activity_id: null }), { cutoff })).toBeNull();
    expect(svc.statusSilenceCandidate(row({ entered_at: null }), { cutoff })).toBeNull();
  });

  test('backlog guard: a ticket that entered its status BEFORE the floor never fires on this path — not now, not later', () => {
    const deployedAt = t('2026-11-30T17:00:00Z');
    // Set to Pending on the 20th, the rule shipped on the 30th: no status-entry clock at all.
    for (const at of [cutoff, t('2026-12-04T17:00:00Z'), t('2027-06-01T00:00:00Z')]) {
      expect(svc.statusSilenceCandidate(row(), { cutoff: at, fallbackSince: deployedAt })).toBeNull();
    }
    // Entered at (or after) the floor: counts from its own entry.
    const fresh = row({ entered_at: deployedAt });
    expect(svc.statusSilenceCandidate(fresh, { cutoff: t('2026-12-04T17:00:00Z'), fallbackSince: deployedAt }))
      .toMatchObject({ statusEnteredAt: deployedAt, silentSince: deployedAt });
    // …and is not due before its own threshold.
    expect(svc.statusSilenceCandidate(fresh, { cutoff: t('2026-11-30T16:00:00Z'), fallbackSince: deployedAt })).toBeNull();
  });
});

describe('requesterSilentStatusCandidates', () => {
  test('runs one query when the floor allows it and maps the rows through the rule', async () => {
    queryRaw.mockResolvedValue([
      { ticket_id: 41, activity_id: 555, entered_at: t('2026-11-20T18:00:00Z'), last_incoming: null, last_author_type: null, last_occurred_at: null },
      // Defensive: a row the SQL should not have returned is dropped by the rule.
      { ticket_id: 42, activity_id: 556, entered_at: t('2026-11-20T18:00:00Z'), last_incoming: true, last_author_type: null, last_occurred_at: t('2026-11-22T18:00:00Z') },
    ]);
    const rows = await svc.requesterSilentStatusCandidates(1, {
      statuses: ['Pending'], cutoff: t('2026-11-26T18:00:00Z'), fallbackSince: t('2026-11-01T00:00:00Z'),
    });
    expect(rows).toEqual([{ ticketId: 41, statusActivityId: 555, statusEnteredAt: t('2026-11-20T18:00:00Z'), silentSince: t('2026-11-20T18:00:00Z') }]);
    const [strings, ...values] = queryRaw.mock.calls[0];
    const sql = [...strings].join('?');
    expect(sql).toContain('"activityType" = \'status_changed\'');
    expect(sql).toContain("details->>'newStatus' = t.status");
    // Backlog guard in SQL: only entries at or after the floor.
    expect(sql).toMatch(/sa\.performed_at >= \?/);
    expect(values).toContainEqual(t('2026-11-01T00:00:00Z'));
    expect(sql).not.toContain('handed_over');
  });

  test('with the workflow given, entries it already fired for leave the scan', async () => {
    queryRaw.mockResolvedValue([]);
    await svc.requesterSilentStatusCandidates(1, {
      statuses: ['Pending'], cutoff: t('2026-11-26T18:00:00Z'), fallbackSince: t('2026-11-01T00:00:00Z'),
      run: { workflowId: 31, workflowVersion: 2, silentHours: 96 },
    });
    const flat = JSON.stringify(queryRaw.mock.calls[0]);
    expect(flat).toContain('NOT EXISTS');
    expect(flat).toContain('notification-workflow:31:2:%');
    expect(flat).toContain('silent:96h:status:');
  });

  test('fallbackSince after the cutoff: nothing can be due, no query; no statuses / cutoff: no query', async () => {
    expect(await svc.requesterSilentStatusCandidates(1, { statuses: ['Pending'], cutoff: t('2026-11-26T18:00:00Z'), fallbackSince: t('2026-11-30T00:00:00Z') })).toEqual([]);
    expect(await svc.requesterSilentStatusCandidates(1, { statuses: [], cutoff: t('2026-11-26T18:00:00Z') })).toEqual([]);
    expect(await svc.requesterSilentStatusCandidates(1, { statuses: ['Pending'], cutoff: null })).toEqual([]);
    expect(queryRaw).not.toHaveBeenCalled();
  });

  test('a failed query yields nothing', async () => {
    queryRaw.mockRejectedValue(new Error('boom'));
    expect(await svc.requesterSilentStatusCandidates(1, { statuses: ['Pending'], cutoff: t('2026-11-26T18:00:00Z'), fallbackSince: t('2026-11-01T00:00:00Z') })).toEqual([]);
  });
});

describe('silenceStatusFallbackSince (backlog guard moment, app_settings)', () => {
  beforeEach(() => {
    svc._resetSilenceFallbackCache();
    appSettings.findUnique.mockReset(); appSettings.create.mockReset(); appSettings.update.mockReset();
    jest.useRealTimers();
  });
  afterEach(() => { jest.useRealTimers(); });

  test('the cache lasts about five minutes, then the row is read again', async () => {
    jest.useFakeTimers({ now: t('2026-11-30T17:00:00Z') });
    appSettings.findUnique.mockResolvedValue({ value: '2026-11-30T17:00:00.000Z' });
    await svc.silenceStatusFallbackSince();
    await svc.silenceStatusFallbackSince();
    expect(appSettings.findUnique).toHaveBeenCalledTimes(1);
    jest.setSystemTime(t('2026-11-30T17:05:01Z'));
    await svc.silenceStatusFallbackSince();
    expect(appSettings.findUnique).toHaveBeenCalledTimes(2);
  });

  test('a malformed stored value is logged and replaced with now', async () => {
    const { default: logger } = await import('../src/utils/logger.js');
    appSettings.findUnique.mockResolvedValue({ value: 'not a date' });
    appSettings.update.mockResolvedValue({});
    const now = t('2026-11-30T17:00:00Z');
    expect(await svc.silenceStatusFallbackSince(now)).toEqual(now);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('not a date'));
    expect(appSettings.update).toHaveBeenCalledWith({ where: { key: 'silence_status_fallback_since' }, data: { value: '2026-11-30T17:00:00.000Z' } });
    expect(appSettings.create).not.toHaveBeenCalled();
  });

  test('missing: written lazily with now, then served from memory', async () => {
    const now = t('2026-11-30T17:00:00Z');
    appSettings.findUnique.mockResolvedValue(null);
    appSettings.create.mockResolvedValue({});
    expect(await svc.silenceStatusFallbackSince(now)).toEqual(now);
    expect(appSettings.create).toHaveBeenCalledWith({ data: expect.objectContaining({ key: 'silence_status_fallback_since', value: '2026-11-30T17:00:00.000Z' }) });
    expect(await svc.silenceStatusFallbackSince(t('2026-12-05T00:00:00Z'))).toEqual(now);
    expect(appSettings.findUnique).toHaveBeenCalledTimes(1);
  });

  test('stored: the stored moment wins (a redeploy never moves it)', async () => {
    appSettings.findUnique.mockResolvedValue({ key: 'silence_status_fallback_since', value: '2026-11-30T17:00:00.000Z' });
    expect(await svc.silenceStatusFallbackSince(t('2026-12-10T00:00:00Z'))).toEqual(t('2026-11-30T17:00:00Z'));
    expect(appSettings.create).not.toHaveBeenCalled();
  });

  test('another instance wrote it first: theirs is read back', async () => {
    appSettings.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ value: '2026-11-30T16:59:00.000Z' });
    appSettings.create.mockRejectedValue(new Error('Unique constraint failed'));
    expect(await svc.silenceStatusFallbackSince(t('2026-11-30T17:00:00Z'))).toEqual(t('2026-11-30T16:59:00Z'));
  });

  test('unreadable: now (nothing back-dated can fire), and not remembered', async () => {
    appSettings.findUnique.mockRejectedValue(new Error('db down'));
    const now = t('2026-11-30T17:00:00Z');
    expect(await svc.silenceStatusFallbackSince(now)).toEqual(now);
    appSettings.findUnique.mockResolvedValue({ value: '2026-11-01T00:00:00.000Z' });
    expect(await svc.silenceStatusFallbackSince(now)).toEqual(t('2026-11-01T00:00:00Z'));
  });
});
