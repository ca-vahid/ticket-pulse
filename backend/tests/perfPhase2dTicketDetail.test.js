import { jest } from '@jest/globals';

/**
 * Perf Phase 2D (Dec 2026) — ticketService for the ticket page:
 *  - getTicket({ threadView: 'page' }): the paged, slim thread + threadPage;
 *    the default (API v1, resubmission) keeps the legacy oldest-300 read
 *  - getThreadPage: "Load earlier messages"
 *  - getQuotedOriginal: the trimmed-reply full e-mail on demand
 *  - detailSideCounts: closed-tab badges + the header's other-tickets count
 *  - relatedTickets: 10-minute per-ticket cache, fresh bypass, never waits on
 *    the embedding API
 * Harness: the real ticketService over mocked Prisma rows (as in
 * apiV1ConversationsOriginalEmail.test.js).
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: { create: jest.fn(), findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn(), count: jest.fn(), findMany: jest.fn(), groupBy: jest.fn() },
  competencyCategory: { findFirst: jest.fn(), findMany: jest.fn() },
  group: { findFirst: jest.fn(), findMany: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  requester: { findUnique: jest.fn(), findMany: jest.fn() },
  ticketThreadEntry: { create: jest.fn(), findMany: jest.fn() },
  ticketActivity: { findMany: jest.fn() },
  ticketApproval: { findMany: jest.fn() },
  ticketAttachment: { findMany: jest.fn() },
  ticketPinnedCard: { findMany: jest.fn() },
  ticketLink: { findMany: jest.fn() },
  ticketTask: { count: jest.fn() },
  ticketTypeDefinition: { findMany: jest.fn().mockResolvedValue([]) },
  ticketStatusDefinition: {
    findMany: jest.fn().mockResolvedValue([
      { id: 1, workspaceId: 5, name: 'Open', baseStatus: 'Open', color: 'blue', sortOrder: 0, isSystem: true, isActive: true },
      { id: 2, workspaceId: 5, name: 'Closed', baseStatus: 'Closed', color: 'slate', sortOrder: 1, isSystem: true, isActive: true },
    ]),
  },
  $queryRaw: jest.fn(),
};
const threadRepoMock = { listForTicket: jest.fn(), listThreadView: jest.fn() };
const embeddingMock = { similarByContent: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { evaluate: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: threadRepoMock }));
jest.unstable_mockModule('../src/services/ticketEmbeddingService.js', () => ({ default: embeddingMock }));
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

const { default: ticketService, invalidateRelatedTicketsCache } = await import('../src/services/ticketService.js');

const TICKET_ROW = {
  id: 901, workspaceId: 5, origin: 'ticketpulse', status: 'Open', nativeNumber: 1042, freshserviceTicketId: null,
  subject: 'Laptop will not start', priority: 2, ticketType: 'Incident', requesterId: 40,
  requester: { id: 40, name: 'Eli Park', email: 'eli.park@example.com', unattended: false },
  tagLinks: [], pipelineRuns: [], assignmentEpisodes: [],
  createdAt: new Date('2026-11-20T17:00:00.000Z'), updatedAt: new Date('2026-11-20T18:00:00.000Z'),
  lastRealActivityAt: null, freshserviceUpdatedAt: null,
};

const view = (over) => ({
  ticketId: 901, workspaceId: 5, actorFreshserviceId: null, actorEmail: null, incoming: false, isPrivate: false,
  visibility: 'public', source: 'ticketpulse_user', bodyHtml: null, content: null, meta: {}, ...over,
});
const OPENING = view({ id: 1, eventType: 'original_email', actorName: 'Eli Park', actorEmail: 'eli.park@example.com', authorType: 'requester', incoming: true, source: 'email_inbound', bodyText: 'It will not start', occurredAt: new Date('2026-11-20T17:00:00.000Z') });
const NEWEST = Array.from({ length: 3 }, (_, i) => view({ id: 60 + i, eventType: 'reply', actorName: 'Dana Fox', authorType: 'agent', bodyText: `Reply ${i}`, occurredAt: new Date(Date.parse('2026-11-21T10:00:00.000Z') + i * 60e3), meta: { cc_emails: ['pat@example.com'] } }));
const ECHO = view({ id: 63, source: 'freshservice_conversation', eventType: 'note', isPrivate: true, bodyText: 'Copied [Ticket Pulse mirror]', occurredAt: new Date('2026-11-21T10:05:00.000Z') });
const ACTIVITY = view({ id: 1001, source: 'freshservice_activity', eventType: 'status_event', content: 'set Status as Open', bodyText: null, occurredAt: new Date('2026-11-20T17:01:00.000Z') });
const PAGE = { pageSize: 50, hasEarlier: true, before: '2026-11-21T10:00:00.000Z,60', earlierCount: 57, openingId: 1, participants: { ccAddresses: [], forwardRecipients: ['vendor@example.com'] } };

beforeEach(() => {
  jest.clearAllMocks();
  invalidateRelatedTicketsCache();
  ticketService.relatedCacheTtlMs = undefined;
  prismaMock.ticket.findFirst.mockResolvedValue({ ...TICKET_ROW });
  threadRepoMock.listThreadView.mockResolvedValue({ entries: [OPENING, ...NEWEST, ECHO], activity: [ACTIVITY], page: PAGE });
  threadRepoMock.listForTicket.mockResolvedValue([{ ...OPENING, rawPayload: { body: '<p>x</p>' } }]);
  prismaMock.ticketActivity.findMany.mockResolvedValue([]);
  prismaMock.ticketApproval.findMany.mockResolvedValue([]);
  prismaMock.ticketAttachment.findMany.mockResolvedValue([]);
  prismaMock.ticketPinnedCard.findMany.mockResolvedValue([]);
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.requester.findMany.mockResolvedValue([]);
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.ticket.count.mockResolvedValue(0);
  prismaMock.ticketLink.findMany.mockResolvedValue([]);
  prismaMock.ticketTask.count.mockResolvedValue(0);
  prismaMock.$queryRaw.mockResolvedValue([]);
  prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: [] });
  embeddingMock.similarByContent.mockResolvedValue([]);
});

describe("getTicket — threadView 'page' (the ticket page)", () => {
  test('the newest page + opening message + activity rows, with threadPage; no legacy read', async () => {
    const ticket = await ticketService.getTicket(901, 5, { reconcile: false, threadView: 'page' });
    expect(threadRepoMock.listThreadView).toHaveBeenCalledWith(901);
    expect(threadRepoMock.listForTicket).not.toHaveBeenCalled();
    expect(ticket.threadPage).toEqual(PAGE);
    // The mirror's own echo on a Ticket Pulse ticket stays off screen.
    expect(ticket.thread.map((e) => e.id)).toEqual([1, 60, 61, 62, 1001]);
    for (const e of ticket.thread) expect(e).not.toHaveProperty('rawPayload');
    expect(ticket.thread[1].meta).toEqual({ cc_emails: ['pat@example.com'] });
  });

  test('every file says whether it came on a private entry (the page cannot look older entries up)', async () => {
    prismaMock.ticketAttachment.findMany.mockResolvedValue([
      { id: 1, fileName: 'invoice.pdf', threadEntryId: 12 }, // public reply, outside the loaded page
      { id: 2, fileName: 'notes.pdf', threadEntryId: 13 }, // internal note
      { id: 3, fileName: 'fwd.pdf', threadEntryId: 14 }, // a forward (stored private)
      { id: 4, fileName: 'gone.pdf', threadEntryId: 15 }, // entry deleted: fail safe
      { id: 5, fileName: 'description.pdf', threadEntryId: null },
    ]);
    prismaMock.ticketThreadEntry.findMany.mockResolvedValue([
      { id: 12, isPrivate: false, visibility: 'public', eventType: 'reply' },
      { id: 13, isPrivate: true, visibility: 'private', eventType: 'note' },
      { id: 14, isPrivate: false, visibility: null, eventType: 'forward' },
    ]);
    const ticket = await ticketService.getTicket(901, 5, { reconcile: false, threadView: 'page' });
    expect(ticket.attachments.map((a) => [a.id, a.isPrivate])).toEqual([[1, false], [2, true], [3, true], [4, true], [5, false]]);
    expect(prismaMock.ticketThreadEntry.findMany.mock.calls[0][0].where).toMatchObject({ ticketId: 901, workspaceId: 5, id: { in: [12, 13, 14, 15] } });
  });

  test('a failed privacy lookup marks every message file private', async () => {
    prismaMock.ticketAttachment.findMany.mockResolvedValue([{ id: 1, fileName: 'a.pdf', threadEntryId: 12 }]);
    prismaMock.ticketThreadEntry.findMany.mockRejectedValue(new Error('db'));
    const ticket = await ticketService.getTicket(901, 5, { reconcile: false, threadView: 'page' });
    expect(ticket.attachments[0].isPrivate).toBe(true);
  });

  test('without it (API v1, resubmission) the legacy thread read and shape stay', async () => {
    const ticket = await ticketService.getTicket(901, 5, { reconcile: false });
    expect(threadRepoMock.listForTicket).toHaveBeenCalledWith(901, { limit: 300 });
    expect(threadRepoMock.listThreadView).not.toHaveBeenCalled();
    expect(ticket).not.toHaveProperty('threadPage');
    expect(ticket.thread[0].rawPayload).toEqual({ body: '<p>x</p>' });
    expect(prismaMock.ticketThreadEntry.findMany).not.toHaveBeenCalled(); // no isPrivate pass for the API
  });
});

describe('getThreadPage — Load earlier messages', () => {
  test('the page just older than the cursor, echoes out, actors resolved', async () => {
    threadRepoMock.listThreadView.mockResolvedValue({
      entries: [view({ id: 10, eventType: 'reply', actorName: 'eli.park@example.com', actorEmail: 'eli.park@example.com', incoming: true, bodyText: 'Any news?', occurredAt: new Date('2026-11-20T19:00:00.000Z') }), ECHO],
      // A system line in the page's range rides along for History.
      activity: [view({ id: 11, source: 'freshservice_conversation', eventType: 'reply', bodyText: 'Eli Park has submitted the survey response', meta: { tpSystemKind: 'survey_response' }, occurredAt: new Date('2026-11-20T19:05:00.000Z') })],
      page: { pageSize: 50, hasEarlier: false, before: null, earlierCount: 0, openingId: 1 },
    });
    const out = await ticketService.getThreadPage(901, 5, { before: PAGE.before });
    expect(threadRepoMock.listThreadView).toHaveBeenCalledWith(901, { before: PAGE.before, limit: undefined, withActivity: false });
    expect(out.entries.map((e) => e.id)).toEqual([10, 11]);
    expect(out.entries[0].actorName).toBe('Eli Park'); // the bare address resolved to the requester's name
    expect(out.page).toMatchObject({ hasEarlier: false, before: null });
  });

  test('a missing or malformed cursor is refused; another workspace\'s ticket is not found', async () => {
    await expect(ticketService.getThreadPage(901, 5, {})).rejects.toThrow(/cursor/);
    await expect(ticketService.getThreadPage(901, 5, { before: 'yesterday' })).rejects.toThrow(/cursor/);
    prismaMock.ticket.findFirst.mockResolvedValue(null);
    await expect(ticketService.getThreadPage(901, 6, { before: PAGE.before })).rejects.toThrow(/not found/);
    expect(threadRepoMock.listThreadView).not.toHaveBeenCalled();
  });
});

describe('getQuotedOriginal', () => {
  test('returns the trimmed reply\'s whole e-mail, scoped to the ticket and workspace', async () => {
    prismaMock.$queryRaw.mockResolvedValue([{ id: 61, html: '<p>Reply</p><blockquote>earlier</blockquote>' }]);
    await expect(ticketService.getQuotedOriginal(901, 5, '61')).resolves.toEqual({ entryId: 61, html: '<p>Reply</p><blockquote>earlier</blockquote>' });
    const [strings, ...values] = prismaMock.$queryRaw.mock.calls[0];
    expect(strings.join('?')).toContain("tpQuotedHistoryTrimmed') = 'true'");
    expect(values).toEqual([61, 901, 5]);
  });

  test('nothing stored → 404; a bad id → 400', async () => {
    prismaMock.$queryRaw.mockResolvedValue([]);
    await expect(ticketService.getQuotedOriginal(901, 5, 61)).rejects.toThrow(/No full e-mail/);
    await expect(ticketService.getQuotedOriginal(901, 5, 'x')).rejects.toThrow(/Invalid entry id/);
  });
});

describe('detailSideCounts', () => {
  test('distinct related tickets over every link, open tasks, the requester\'s other tickets', async () => {
    prismaMock.ticketLink.findMany.mockResolvedValue([
      { ticketId: 901, relatedTicketId: 902 }, // parent_of child 902
      { ticketId: 900, relatedTicketId: 901 }, // 900 is the parent
      { ticketId: 901, relatedTicketId: 902 }, // also related_to 902: counted once
      { ticketId: 903, relatedTicketId: 901 },
    ]);
    prismaMock.ticketTask.count.mockResolvedValue(2);
    prismaMock.ticket.count.mockResolvedValue(7);
    const out = await ticketService.detailSideCounts({ id: 901, requesterId: 40 }, 5);
    expect(out).toEqual({ relationCounts: { links: 3, openTasks: 2 }, sameRequesterCount: 7 });
    expect(prismaMock.ticketTask.count.mock.calls[0][0].where).toEqual({ ticketId: 901, workspaceId: 5, status: { not: 'done' } });
    expect(prismaMock.ticket.count.mock.calls[0][0].where).toMatchObject({ workspaceId: 5, requesterId: 40, id: { not: 901 }, isNoise: false });
  });

  test('a failed count is null (the page falls back to reading the list), never an error', async () => {
    prismaMock.ticketLink.findMany.mockRejectedValue(new Error('db'));
    prismaMock.ticketTask.count.mockRejectedValue(new Error('db'));
    const out = await ticketService.detailSideCounts({ id: 901, requesterId: null }, 5);
    expect(out).toEqual({ relationCounts: { links: null, openTasks: null }, sameRequesterCount: 0 });
  });
});

describe('relatedTickets — cache + no synchronous embedding', () => {
  test('never asks the embedding API to embed on the request', async () => {
    await ticketService.relatedTickets(901, 5);
    expect(embeddingMock.similarByContent).toHaveBeenCalledWith(901, 5, { limit: 12, embedMissing: 'later' });
  });

  test('cached per ticket for the TTL: a second open reads nothing; fresh recomputes; another ticket misses', async () => {
    ticketService.relatedCacheTtlMs = 600_000;
    const first = await ticketService.relatedTickets(901, 5);
    const reads = prismaMock.ticket.findFirst.mock.calls.length;
    const again = await ticketService.relatedTickets(901, 5);
    expect(again).toBe(first);
    expect(prismaMock.ticket.findFirst.mock.calls.length).toBe(reads);
    expect(embeddingMock.similarByContent).toHaveBeenCalledTimes(1);

    await ticketService.relatedTickets(901, 5, { fresh: true });
    expect(embeddingMock.similarByContent).toHaveBeenCalledTimes(2);
    await ticketService.relatedTickets(902, 5);
    expect(embeddingMock.similarByContent).toHaveBeenCalledTimes(3);
  });

  test('an answer given while the embedding was still queued is kept only a minute', async () => {
    ticketService.relatedCacheTtlMs = 600_000;
    embeddingMock.similarByContent.mockResolvedValueOnce(Object.assign([], { pending: true }));
    const now = jest.spyOn(Date, 'now');
    const t0 = 1_800_000_000_000;
    now.mockReturnValue(t0);
    await ticketService.relatedTickets(901, 5);
    now.mockReturnValue(t0 + 30_000);
    await ticketService.relatedTickets(901, 5);
    expect(embeddingMock.similarByContent).toHaveBeenCalledTimes(1); // still inside the minute
    now.mockReturnValue(t0 + 61_000);
    await ticketService.relatedTickets(901, 5);
    expect(embeddingMock.similarByContent).toHaveBeenCalledTimes(2); // asked again: similarity may be ready
    now.mockRestore();
  });

  test('invalidateRelatedTicketsCache(ticketId) drops that ticket only', async () => {
    ticketService.relatedCacheTtlMs = 600_000;
    await ticketService.relatedTickets(901, 5);
    await ticketService.relatedTickets(902, 5);
    invalidateRelatedTicketsCache(901);
    await ticketService.relatedTickets(901, 5);
    await ticketService.relatedTickets(902, 5);
    expect(embeddingMock.similarByContent).toHaveBeenCalledTimes(3);
  });
});
