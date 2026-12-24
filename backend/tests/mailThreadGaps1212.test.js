/**
 * Mail thread gaps (12 Dec 2026). A ticket started by copying the IT mailbox
 * on an outside thread with a vendor lost four messages to the hold queue:
 * an agent's reply-all from Outlook on the web (no In-Reply-To / References,
 * no [TP-n]) and three replies after it whose subject the vendor's gateway
 * rewrote to "Re: [ext] *** Re: ...". All shared one Outlook conversation id.
 *
 * Real ingest and real hold service; Prisma and side services mocked.
 * Invented people and companies only (Northwind Forensics, ourco.example).
 */
import { jest } from '@jest/globals';

const prismaMock = {
  mailboxHeldMessage: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn(), create: jest.fn() },
  mailboxConnection: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  ticketThreadEntry: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  ticketThreadEntryOriginal: { create: jest.fn() },
  approvalMessage: { findFirst: jest.fn() },
  ticket: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  ticketLink: { findFirst: jest.fn() },
  requester: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  notificationDelivery: { findFirst: jest.fn() },
  workspace: { findUnique: jest.fn() },
  $queryRaw: jest.fn(),
};
const settingsMock = { get: jest.fn(async () => null), set: jest.fn(), delete: jest.fn() };
const ticketServiceMock = { createTicket: jest.fn(), addPrivateNote: jest.fn() };
const mirrorServiceMock = { enqueueThreadEntry: jest.fn(), enqueueFieldSync: jest.fn(), getInteractiveClient: jest.fn(async () => null) };
const activityMock = { create: jest.fn() };
const lifecycleMock = { emitTicketEvent: jest.fn(async () => ({ status: 'ok' })) };
const statusMock = {
  resolveBaseStatus: jest.fn(async (_ws, name) => (/closed/i.test(name) ? 'Closed' : /resolved/i.test(name) ? 'Resolved' : 'Open')),
  statusNamesForBase: jest.fn(async () => ['Open', 'Pending']),
};
const graphMock = {
  isConfigured: jest.fn(() => true),
  getMessageAttachments: jest.fn(async () => ({ files: [], skipped: [] })),
  sendMailAsMailbox: jest.fn(),
  conversationIdForInternetMessageId: jest.fn(async () => null),
};
const deliverMock = jest.fn();

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsMock }));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLinkService.js', () => ({ default: { link: jest.fn() } }));
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({ default: { isConfigured: () => false, upload: jest.fn(), buffersForThreadEntry: jest.fn(async () => []) } }));
jest.unstable_mockModule('../src/services/fsHelpdeskAddressService.js', () => ({
  fsHelpdeskAddresses: jest.fn(async () => new Set()), isFreshserviceTenantAddress: () => false, freshserviceWillIngest: async () => false,
}));
jest.unstable_mockModule('../src/services/fsModeService.js', () => ({
  isFreshServiceOff: async () => false, fsGate: async () => true, getModeRecord: async () => ({ mode: 'connected' }), getMode: async () => 'connected',
}));
jest.unstable_mockModule('../src/services/fsTicketPrefixService.js', () => ({ fsTicketPrefixes: async () => [], default: {} }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: graphMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: ticketServiceMock }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: statusMock }));
jest.unstable_mockModule('../src/services/requesterReplyCopyService.js', () => ({ default: {}, copyAgentsOnRequesterReply: jest.fn(async () => ({ sent: true })) }));
jest.unstable_mockModule('../src/services/watcherNotificationService.js', () => ({ default: { notify: jest.fn(async () => null) } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: lifecycleMock, emitTicketEvent: lifecycleMock.emitTicketEvent }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: mirrorServiceMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => ({ deliverTransactionalEmail: deliverMock, sendTransactionalEmail: deliverMock }));
jest.unstable_mockModule('../src/services/autoHelpReplyOwner.js', () => ({ claimForAgentReply: jest.fn(async () => null) }));
jest.unstable_mockModule('../src/services/requesterReplyReopenService.js', () => ({ default: { writeQuietLine: jest.fn(async () => null) }, WHY_LINES: { mail_review: () => 'quiet' } }));
jest.unstable_mockModule('../src/services/approvalConversationService.js', () => ({ default: { answer: jest.fn() }, plusAddressApprovalKey: () => null }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { default: holdService } = await import('../src/services/mailboxHoldService.js');
const { default: ingest } = await import('../src/services/mailboxIngestService.js');
const { invalidateOwnMailboxCache } = await import('../src/services/originalRecipientsService.js');
const { invalidateAliasCache } = await import('../src/services/mailboxAliasService.js');
const { sqlText } = await import('../src/services/mailConversationService.js');

const MAILBOX = 'it-intake@ourco.example';
const ALEX = 'alex.kim@ourco.example'; // the owner, who copied the mailbox
const PRIYA = 'priya.nair@ourco.example'; // the agent replying from Outlook on the web
const DANA = 'dana.lee@northwind.example'; // the vendor, the ticket's requester
const SAM = 'sam.ortiz@northwind.example';
const CONV = 'AAQkAGNorthwindConversation==';
const connection = { id: 9, workspaceId: 2, address: MAILBOX, displayName: 'IT Intake', intakeProfile: 'helpdesk', newTicketPolicy: 'hold_unmatched', isEnabled: true };
const actor = { email: ALEX, name: 'Alex Kim' };
const TECHS = { [ALEX]: { id: 31, name: 'Alex Kim', email: ALEX }, [PRIYA]: { id: 32, name: 'Priya Nair', email: PRIYA } };

const TICKET = {
  id: 500, workspaceId: 2, origin: 'ticketpulse', nativeNumber: 4100, subject: 'RE: Incident follow-up', status: 'Open',
  requesterId: 7, requester: { id: 7, email: DANA, name: 'Dana Lee' }, ccEmails: [ALEX], toEmails: [ALEX, MAILBOX], mirrorState: 'pending',
  updatedAt: new Date('2026-12-10T17:00:00Z'), createdAt: new Date('2026-12-09T17:00:00Z'), firstPublicAgentReplyAt: null,
};
const OTHER = { ...TICKET, id: 501, nativeNumber: 4101, subject: 'RE: Incident follow-up (second engagement)', updatedAt: new Date('2026-12-11T17:00:00Z') };
const NEW_TICKET = { ...TICKET, id: 600, nativeNumber: 4200, displayRef: 'TP-4200' };

let tickets = [];
let heldRows = [];
let conversationEntries = [];
let ticketEntries = [];

// Held mail from two days ago (the cascade only moves mail inside its look-back window).
const T = (hour) => new Date(Date.now() - 3 * 86400000 + hour * 3600000);

const heldRow = (over = {}) => ({
  workspaceId: 2, connectionId: 9, connection, status: 'held', bestGuessTicketId: null, candidates: [], decision: { rule: 'x' },
  toEmails: [DANA], ccEmails: [MAILBOX], fromName: null, bodyHtml: '<p>text</p>', resolvedTicketId: null, ...over,
  emailPayload: {
    id: `graph-${over.id}`, subject: over.subject, from: over.fromEmail, to: over.toEmails || [DANA], cc: over.ccEmails || [MAILBOX],
    internetMessageId: over.internetMessageId, conversationId: CONV, receivedAt: over.receivedAt?.toISOString?.(), ...(over.emailPayload || {}),
  },
});

// The production chain, in invented form: #41 the OWA reply-all, #42–#44 the replies after it.
const chain = () => [
  heldRow({ id: 41, reason: 'ambiguous_sender', fromEmail: PRIYA, subject: 'Re: Incident follow-up', internetMessageId: '<owa-1@ourco.example>', receivedAt: T(18), toEmails: [DANA, SAM], ccEmails: [ALEX, MAILBOX] }),
  heldRow({ id: 42, reason: 'unknown_reference', fromEmail: DANA, subject: 'Re: [ext] ***    Re: Incident follow-up', internetMessageId: '<v-1@northwind.example>', receivedAt: T(19), toEmails: [PRIYA], ccEmails: [ALEX, MAILBOX], emailPayload: { inReplyTo: '<owa-1@ourco.example>', references: '<owa-1@ourco.example>' } }),
  heldRow({ id: 43, reason: 'unknown_reference', fromEmail: PRIYA, subject: 'Re: [ext] ***    Re: Incident follow-up', internetMessageId: '<a-2@ourco.example>', receivedAt: T(20), emailPayload: { inReplyTo: '<v-1@northwind.example>', references: '<owa-1@ourco.example> <v-1@northwind.example>' } }),
  heldRow({ id: 44, reason: 'unknown_reference', fromEmail: DANA, subject: 'Re: [ext] ***    Re: Incident follow-up', internetMessageId: '<v-3@northwind.example>', receivedAt: T(21), toEmails: [PRIYA], emailPayload: { inReplyTo: '<a-2@ourco.example>', references: '<owa-1@ourco.example> <v-1@northwind.example> <a-2@ourco.example>' } }),
];

const pathMatch = (cond, row) => {
  const f = cond.emailPayload;
  if (!f) return false;
  const value = row.emailPayload?.[f.path[0]];
  if (f.string_contains !== undefined) return String(value || '').includes(f.string_contains);
  if (f.equals !== undefined) return value === f.equals && (cond.connectionId === undefined || cond.connectionId === row.connectionId);
  return false;
};

function heldFindMany({ where = {} } = {}) {
  let rows = heldRows.filter((r) => !where.workspaceId || r.workspaceId === where.workspaceId);
  if (where.status) rows = rows.filter((r) => (typeof where.status === 'string' ? r.status === where.status : where.status.in.includes(r.status)));
  if (where.id?.in) rows = rows.filter((r) => where.id.in.includes(r.id));
  if (where.id?.notIn) rows = rows.filter((r) => !where.id.notIn.includes(r.id));
  if (where.internetMessageId?.in) rows = rows.filter((r) => where.internetMessageId.in.includes(r.internetMessageId));
  if (where.receivedAt?.gte) rows = rows.filter((r) => r.receivedAt >= where.receivedAt.gte);
  if (where.resolvedBy) rows = rows.filter((r) => r.resolvedBy === where.resolvedBy);
  if (where.resolvedTicketId?.in) rows = rows.filter((r) => where.resolvedTicketId.in.includes(r.resolvedTicketId));
  else if (typeof where.resolvedTicketId === 'number') rows = rows.filter((r) => r.resolvedTicketId === where.resolvedTicketId);
  else if (where.resolvedTicketId?.not === null) rows = rows.filter((r) => r.resolvedTicketId);
  if (where.emailPayload) rows = rows.filter((r) => pathMatch({ emailPayload: where.emailPayload, connectionId: where.connectionId }, r));
  if (where.OR) rows = rows.filter((r) => where.OR.some((c) => pathMatch(c, r)));
  return [...rows].sort((a, b) => a.receivedAt - b.receivedAt);
}

const created = () => prismaMock.ticketThreadEntry.create.mock.calls.map(([arg]) => arg.data);
const heldCreates = () => prismaMock.mailboxHeldMessage.create.mock.calls.map(([arg]) => arg.data);

beforeEach(() => {
  jest.clearAllMocks();
  invalidateOwnMailboxCache();
  invalidateAliasCache();
  ingest._heldMessageIds.clear();
  ingest._pendingReleases = [];
  tickets = [TICKET];
  heldRows = [];
  conversationEntries = [];
  ticketEntries = [];
  settingsMock.get.mockResolvedValue(null);
  prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 9, workspaceId: 2, address: MAILBOX }]);
  prismaMock.mailboxConnection.findFirst.mockResolvedValue(null);
  prismaMock.mailboxHeldMessage.findMany.mockImplementation(async (args) => heldFindMany(args));
  prismaMock.mailboxHeldMessage.findFirst.mockImplementation(async ({ where }) => {
    if (where?.id) return heldRows.find((r) => r.id === Number(where.id)) || null;
    if (where?.internetMessageId?.in) return heldRows.find((r) => where.internetMessageId.in.includes(r.internetMessageId)) || null;
    return null;
  });
  prismaMock.mailboxHeldMessage.update.mockImplementation(async ({ where, data }) => {
    const row = heldRows.find((r) => r.id === where.id);
    if (row) Object.assign(row, data);
    return { ...(row || { id: where.id }), ...data };
  });
  prismaMock.mailboxHeldMessage.create.mockImplementation(async ({ data }) => ({ id: 900, status: data.status || 'held', ...data }));
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
  // The conversation lookups are raw SQL (review I8): answer by table, honouring their filters.
  prismaMock.$queryRaw.mockImplementation(async (query) => {
    const text = sqlText(query);
    const [cid, conn, ws] = query.values;
    if (/FROM ticket_thread_entries/.test(text)) {
      return cid === CONV && conn === '9' && ws === 2 ? conversationEntries.map((e) => ({ ticketId: e.ticketId, lastAt: e.occurredAt })) : [];
    }
    if (/FROM mailbox_held_messages/.test(text)) {
      const [hcid, hws, hconn] = query.values;
      return heldRows
        .filter((r) => r.emailPayload?.conversationId === hcid && r.connectionId === hconn && r.workspaceId === hws && ['attached', 'created'].includes(r.status) && r.resolvedTicketId)
        .map((r) => ({ id: r.id, resolvedTicketId: r.resolvedTicketId, receivedAt: r.receivedAt, resolvedAt: r.resolvedAt || null, status: r.status }));
    }
    return [];
  });
  // The attach claim (review I5): one caller wins a row.
  prismaMock.mailboxHeldMessage.updateMany.mockImplementation(async ({ where, data }) => {
    const row = heldRows.find((r) => r.id === where.id);
    const ok = row && (typeof where.status === 'string' ? row.status === where.status : where.status.in.includes(row.status));
    if (ok) Object.assign(row, data);
    return { count: ok ? 1 : 0 };
  });
  prismaMock.ticketThreadEntry.findMany.mockImplementation(async ({ where = {} } = {}) => {
    if (where.ticketId?.in) {
      return [
        { ticketId: 500, actorEmail: DANA }, { ticketId: 500, actorEmail: ALEX },
        { ticketId: 501, actorEmail: DANA },
      ].filter((e) => where.ticketId.in.includes(e.ticketId));
    }
    if (typeof where.ticketId === 'number' && where.emailMessageId) return ticketEntries;
    return [];
  });
  prismaMock.ticketThreadEntry.create.mockImplementation(async ({ data }) => ({ id: 9100 + created().length, ...data }));
  prismaMock.ticketThreadEntry.update.mockResolvedValue({});
  prismaMock.ticket.findMany.mockImplementation(async ({ where = {} } = {}) => (where.id?.in ? tickets.filter((t) => where.id.in.includes(t.id)) : []));
  prismaMock.ticket.findFirst.mockImplementation(async ({ where = {} } = {}) => (where.id ? tickets.find((t) => t.id === Number(where.id)) || null : null));
  prismaMock.ticket.findUnique.mockImplementation(async ({ where }) => tickets.find((t) => t.id === where.id) || null);
  prismaMock.ticket.update.mockResolvedValue({});
  prismaMock.ticket.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.requester.findUnique.mockResolvedValue({ email: DANA });
  prismaMock.technician.findFirst.mockImplementation(async ({ where }) => TECHS[String(where?.email?.equals || '').toLowerCase()] || null);
  prismaMock.technician.findMany.mockImplementation(async ({ where }) => (where?.email?.in || []).filter((a) => TECHS[a]).map((a) => ({ email: a })));
  prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: ['ourco.example'] });
  prismaMock.notificationDelivery.findFirst.mockResolvedValue(null);
  prismaMock.approvalMessage.findFirst.mockResolvedValue(null);
  prismaMock.ticketLink.findFirst.mockResolvedValue(null);
  activityMock.create.mockResolvedValue({});
  mirrorServiceMock.enqueueThreadEntry.mockResolvedValue({});
});

const owaReply = (over = {}) => ({
  id: 'graph-owa-1',
  subject: 'Re: Incident follow-up',
  from: PRIYA,
  fromName: 'Priya Nair',
  to: [DANA, SAM],
  cc: [ALEX, MAILBOX],
  receivedAt: new Date('2026-12-10T18:00:00Z'),
  bodyHtml: '<p>Thanks Dana, we will send the logs today.</p><hr><p>From: Alex Kim &lt;alex.kim@ourco.example&gt;<br>Sent: Wednesday<br>To: Dana Lee<br>Subject: Incident follow-up</p><p>Looping in our intake.</p>',
  bodyText: null,
  bodyPreview: 'Thanks Dana, we will send the logs today.',
  internetMessageId: '<owa-1@ourco.example>',
  conversationId: CONV,
  inReplyTo: null,
  references: null,
  ...over,
});

const vendorReply = (over = {}) => ({
  id: 'graph-v-1',
  subject: 'Re: [ext] ***    Re: Incident follow-up',
  from: DANA,
  fromName: 'Dana Lee',
  to: [PRIYA],
  cc: [ALEX, MAILBOX],
  receivedAt: new Date('2026-12-10T19:00:00Z'),
  bodyHtml: '<p>Logs received, thank you.</p>',
  bodyText: null,
  bodyPreview: 'Logs received, thank you.',
  internetMessageId: '<v-1@northwind.example>',
  conversationId: CONV,
  inReplyTo: '<owa-1@ourco.example>',
  references: '<owa-1@ourco.example>',
  ...over,
});

describe('conversation id threading at intake', () => {
  test('the Outlook-on-the-web reply-all (no headers, no tag) joins the ticket as the agent’s reply', async () => {
    conversationEntries = [{ ticketId: 500, occurredAt: new Date('2026-12-09T17:00:00Z') }];
    const spy = jest.spyOn(ingest, 'ingestReply');
    const outcome = await ingest.ingestSingleMessage(connection, owaReply());
    expect(outcome).toBe('reply');
    expect(spy).toHaveBeenCalledTimes(1);
    const [, ticket, , via, opts] = spy.mock.calls[0];
    expect(ticket.id).toBe(500);
    expect(via).toBe('conversation_id');
    // What a header match passes (who wrote it decides the rest), and nobody new joins "Also for" (review I1).
    expect(Object.keys(opts).sort()).toEqual(['agent', 'ctx', 'skipCcMerge']);
    expect(opts.skipCcMerge).toBe(true);
    expect(prismaMock.ticket.update.mock.calls.some(([arg]) => arg?.data?.ccEmails)).toBe(false);
    // The lookup is scoped: this mailbox connection, inbound mail only, inside the look-back window (review).
    const entriesQuery = prismaMock.$queryRaw.mock.calls.map(([q]) => q).find((q) => /FROM ticket_thread_entries/.test(sqlText(q)));
    expect(sqlText(entriesQuery)).toMatch(/\(raw_payload #>> '\{mailThread,conversationId\}'\) = \$1/);
    expect(sqlText(entriesQuery)).toMatch(/\(raw_payload #>> '\{mailThread,connectionId\}'\) = \$2/);
    expect(sqlText(entriesQuery)).toMatch(/source = 'email_inbound'/);
    expect(sqlText(entriesQuery)).toMatch(/occurred_at >= \$4/);
    expect(entriesQuery.values.slice(0, 3)).toEqual([CONV, '9', 2]);
    expect(Date.now() - entriesQuery.values[3].getTime()).toBeGreaterThan(119 * 86400000);
    expect(Date.now() - entriesQuery.values[3].getTime()).toBeLessThan(121 * 86400000);
    const heldQuery = prismaMock.$queryRaw.mock.calls.map(([q]) => q).find((q) => /FROM mailbox_held_messages/.test(sqlText(q)));
    expect(sqlText(heldQuery)).toMatch(/\(email_payload->>'conversationId'\) = \$1/);
    expect(sqlText(heldQuery)).toMatch(/connection_id = \$3/);
    expect(sqlText(heldQuery)).toMatch(/received_at >= \$4/);
    expect(opts.agent).toMatchObject({ id: 32, email: PRIYA });
    const [entry] = created();
    expect(entry).toMatchObject({ ticketId: 500, authorType: 'agent', incoming: false, actorEmail: PRIYA, emailMessageId: '<owa-1@ourco.example>' });
    expect(entry.rawPayload.mailThread).toEqual({ connectionId: 9, conversationId: CONV });
    expect(heldCreates()).toEqual([]);
    spy.mockRestore();
  });

  test('the vendor-tagged reply to it joins too (same conversation, the requester is on it)', async () => {
    conversationEntries = [{ ticketId: 500, occurredAt: new Date('2026-12-10T18:00:00Z') }];
    // Its parent is still held: the reference is "known", so today this was reply_to_known_unthreaded.
    heldRows = [chain()[0]];
    const spy = jest.spyOn(ingest, 'ingestReply');
    const outcome = await ingest.ingestSingleMessage(connection, vendorReply());
    expect(outcome).toBe('reply');
    expect(spy.mock.calls[0][1].id).toBe(500);
    expect(spy.mock.calls[0][3]).toBe('conversation_id');
    expect(created()[0]).toMatchObject({ authorType: 'requester', incoming: true, actorEmail: DANA });
    spy.mockRestore();
  });

  test('a closed ticket: the conversation match does exactly what a header match does (the workflows decide)', async () => {
    // Relative: a ticket closed more than 14 days ago is held on purpose.
    const CLOSED = { ...TICKET, status: 'Closed', closedAt: new Date(Date.now() - 2 * 86400000) };
    tickets = [CLOSED];
    conversationEntries = [{ ticketId: 500, occurredAt: new Date('2026-12-09T17:00:00Z') }];
    const byConversation = await ingest.ingestSingleMessage(connection, vendorReply({ inReplyTo: null, references: null }));
    const conversationEvents = lifecycleMock.emitTicketEvent.mock.calls.map(([event, id, payload]) => [event, id, payload.extra.via]);
    const conversationEntry = created()[0];
    jest.clearAllMocks();
    prismaMock.ticketThreadEntry.findFirst.mockImplementation(async ({ where }) => (where?.emailMessageId?.in ? { ticketId: 500 } : null));
    const byHeader = await ingest.ingestSingleMessage(connection, vendorReply({ internetMessageId: '<v-1b@northwind.example>', inReplyTo: '<standing-by@northwind.example>', references: null }));
    const headerEvents = lifecycleMock.emitTicketEvent.mock.calls.map(([event, id, payload]) => [event, id, payload.extra.via]);
    expect([byConversation, byHeader]).toEqual(['reply', 'reply']);
    expect(conversationEvents).toEqual([['ticket.reply_received', 500, 'conversation_id']]);
    expect(headerEvents).toEqual([['ticket.reply_received', 500, 'threading_headers']]);
    const headerEntry = created()[0];
    for (const key of ['authorType', 'incoming', 'isPrivate', 'visibility']) expect(conversationEntry[key]).toEqual(headerEntry[key]);
    expect(conversationEntry.rawPayload.keepClosed).toBeUndefined();
  });

  test('a reply to held mail already added to a ticket goes to that ticket (no conversation id needed)', async () => {
    heldRows = [{ ...chain()[0], status: 'attached', resolvedTicketId: 500, resolvedAt: new Date() }];
    const spy = jest.spyOn(ingest, 'ingestReply');
    const outcome = await ingest.ingestSingleMessage(connection, vendorReply({ conversationId: null }));
    expect(outcome).toBe('reply');
    expect(spy.mock.calls[0][3]).toBe('held_parent');
    expect(spy.mock.calls[0][1].id).toBe(500);
    spy.mockRestore();
  });

  test('two tickets share the conversation: held, both candidates, the most recent the best guess', async () => {
    tickets = [TICKET, OTHER];
    conversationEntries = [
      { ticketId: 500, occurredAt: new Date('2026-12-09T17:00:00Z') },
      { ticketId: 501, occurredAt: new Date('2026-12-11T17:00:00Z') },
    ];
    const spy = jest.spyOn(ingest, 'ingestReply');
    const outcome = await ingest.ingestSingleMessage(connection, vendorReply({ inReplyTo: null, references: null }));
    expect(outcome).toBe('held');
    expect(spy).not.toHaveBeenCalled();
    const [row] = heldCreates();
    expect(row).toMatchObject({ reason: 'ambiguous_ticket', bestGuessTicketId: 501, status: 'held' });
    expect(row.candidates.map((c) => c.ticketId)).toEqual([501, 500]);
    expect(row.decision).toMatchObject({ rule: 'conversation_ambiguous', details: expect.objectContaining({ tickets: [501, 500] }) });
    spy.mockRestore();
  });

  test('the same conversation with nobody in common is not filed; the ticket is only a candidate', async () => {
    conversationEntries = [{ ticketId: 500, occurredAt: new Date('2026-12-09T17:00:00Z') }];
    const spy = jest.spyOn(ingest, 'ingestReply');
    const outcome = await ingest.ingestSingleMessage(connection, vendorReply({
      from: 'eve.stranger@elsewhere.example', to: [MAILBOX], cc: [], inReplyTo: null, references: null, internetMessageId: '<stranger@elsewhere.example>',
    }));
    expect(outcome).toBe('held');
    expect(spy).not.toHaveBeenCalled();
    const [row] = heldCreates();
    expect(row.reason).toBe('unknown_reference');
    expect(row.candidates).toEqual([expect.objectContaining({ ticketId: 500 })]);
    expect(row.decision.details.threadCandidates[0]).toMatchObject({ ticketId: 500, why: expect.stringContaining('same Outlook conversation') });
    spy.mockRestore();
  });

  test('an agents-only discussion in the same conversation is never filed as a public reply', async () => {
    conversationEntries = [{ ticketId: 500, occurredAt: new Date('2026-12-09T17:00:00Z') }];
    const spy = jest.spyOn(ingest, 'ingestReply');
    const outcome = await ingest.ingestSingleMessage(connection, owaReply({ to: [ALEX], cc: [MAILBOX], internetMessageId: '<internal-1@ourco.example>', bodyHtml: '<p>Can you chase Dana?</p>' }));
    expect(outcome).toBe('held');
    expect(spy).not.toHaveBeenCalled();
    expect(heldCreates()[0]).toMatchObject({ reason: 'agent_reply_no_requester', bestGuessTicketId: 500 });
    spy.mockRestore();
  });

  test('our own mail in the same conversation is never filed: the own-mail guards run first', async () => {
    conversationEntries = [{ ticketId: 500, occurredAt: new Date('2026-12-09T17:00:00Z') }];
    const spy = jest.spyOn(ingest, 'ingestReply');
    // A workflow e-mail of ours (our header), and the mailbox's own copy with no ticket reference.
    expect(await ingest.ingestSingleMessage(connection, vendorReply({ from: 'notifications@ourco.example', ticketPulseMail: 'workflow', internetMessageId: '<ours-1@ourco.example>' }))).toBe('skipped');
    expect(await ingest.ingestSingleMessage(connection, owaReply({ from: MAILBOX, internetMessageId: '<ours-2@ourco.example>' }))).toBe('skipped');
    expect(spy).not.toHaveBeenCalled();
    expect(created()).toEqual([]);
    expect(heldCreates().every((d) => d.status === 'skipped')).toBe(true);
    spy.mockRestore();
  });

  test('a forward of the conversation is never filed by its conversation id', async () => {
    conversationEntries = [{ ticketId: 500, occurredAt: new Date('2026-12-09T17:00:00Z') }];
    ticketServiceMock.createTicket.mockResolvedValueOnce(NEW_TICKET);
    const spy = jest.spyOn(ingest, 'ingestReply');
    const outcome = await ingest.ingestSingleMessage(connection, vendorReply({ subject: 'FW: Incident follow-up', inReplyTo: null, references: null, internetMessageId: '<fw-1@northwind.example>' }));
    expect(outcome).toBe('created'); // a forward is new mail, as before
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test('a header match releases the held replies that answer it, in received order', async () => {
    // The OWA mail arrives late and threads by its In-Reply-To onto the ticket; #42–#44 were waiting for it.
    heldRows = chain().slice(1);
    prismaMock.ticketThreadEntry.findFirst.mockImplementation(async ({ where }) => (where?.emailMessageId?.in?.includes('<standing-by@northwind.example>') ? { ticketId: 500 } : null));
    const outcome = await ingest.ingestSingleMessage(connection, owaReply({ inReplyTo: '<standing-by@northwind.example>', references: '<standing-by@northwind.example>' }));
    expect(outcome).toBe('reply');
    expect(created().map((d) => d.emailMessageId)).toEqual(['<owa-1@ourco.example>', '<v-1@northwind.example>', '<a-2@ourco.example>', '<v-3@northwind.example>']);
    expect(heldRows.map((r) => r.status)).toEqual(['attached', 'attached', 'attached']);
    expect(heldRows[0].resolvedBy).toMatch(/^cascade_from_entry_\d+$/);
  });
});

describe('cascade release after a person attaches held mail', () => {
  test('attaching the OWA reply releases the three replies after it, oldest first, as a manual attach would', async () => {
    heldRows = chain();
    const spy = jest.spyOn(ingest, 'ingestReply');
    const result = await holdService.attach(41, 500, actor, { workspaceId: 2 });
    expect(spy.mock.calls.map((c) => c[2].internetMessageId)).toEqual(['<owa-1@ourco.example>', '<v-1@northwind.example>', '<a-2@ourco.example>', '<v-3@northwind.example>']);
    // The released ones go through the same attach path (no keepClosed, no extra sends).
    for (const call of spy.mock.calls.slice(1)) {
      expect(call[3]).toBe('held_cascade');
      expect(call[4].keepClosed).toBeUndefined();
    }
    expect(result.released.map((r) => r.id)).toEqual([42, 43, 44]);
    expect(heldRows.map((r) => [r.id, r.status, r.resolvedTicketId])).toEqual([[41, 'attached', 500], [42, 'attached', 500], [43, 'attached', 500], [44, 'attached', 500]]);
    expect(heldRows[0].resolvedBy).toBe(ALEX);
    for (const r of heldRows.slice(1)) {
      expect(r.resolvedBy).toBe('cascade_from_held_41');
      expect(r.decision.cascade).toMatchObject({ cause: 'cascade_from_held_41', link: 'reference', triggeredBy: ALEX });
      expect(r.decision.rule).toBe('x'); // the intake decision is kept
    }
    expect(activityMock.create).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 500, activityType: 'held_mail_released', details: expect.objectContaining({ heldIds: [42, 43, 44], cause: 'cascade_from_held_41' }),
    }));
    // The agent's mail is still the agent's reply; the vendor's are requester replies.
    expect(created().map((d) => d.authorType)).toEqual(['agent', 'requester', 'agent', 'requester']);
    spy.mockRestore();
  });

  test('a burst or junk mail in the chain is never released, nor mail in the conversation with nobody in common', async () => {
    heldRows = [
      chain()[0],
      { ...chain()[1], reason: 'sender_burst' },
      heldRow({ id: 45, reason: 'unknown_reference', fromEmail: 'eve.stranger@elsewhere.example', toEmails: [MAILBOX], ccEmails: [], subject: 'Re: Incident follow-up', internetMessageId: '<eve@elsewhere.example>', receivedAt: T(22) }),
      // Agents only (Priya to Alex) in the same conversation: an internal discussion stays held.
      heldRow({ id: 46, reason: 'agent_reply_no_requester', fromEmail: PRIYA, toEmails: [ALEX], ccEmails: [MAILBOX], subject: 'Re: Incident follow-up', internetMessageId: '<internal@ourco.example>', receivedAt: T(23) }),
    ];
    const result = await holdService.attach(41, 500, actor, { workspaceId: 2 });
    expect(result.released).toBeUndefined();
    expect(heldRows.map((r) => r.status)).toEqual(['attached', 'held', 'held', 'held']);
  });

  test('a held mail that becomes a new ticket takes its held replies with it', async () => {
    heldRows = chain();
    tickets = [TICKET, NEW_TICKET];
    const create = jest.spyOn(ingest, 'createTicketFromEmail').mockResolvedValue(NEW_TICKET);
    const result = await holdService.createTicket(41, { actor, workspaceId: 2 });
    expect(result.released.map((r) => r.id)).toEqual([42, 43, 44]);
    expect(heldRows.slice(1).every((r) => r.resolvedTicketId === 600 && r.status === 'attached')).toBe(true);
    create.mockRestore();
  });
});

describe('one-off conversation backfill for a ticket', () => {
  beforeEach(() => {
    heldRows = chain();
    // The ticket's own mail, ingested before conversation ids were kept.
    ticketEntries = [{ id: 7001, emailMessageId: '<standing-by@northwind.example>', source: 'email_inbound', rawPayload: { to_emails: [MAILBOX] } }];
    graphMock.conversationIdForInternetMessageId.mockImplementation(async (mailbox, mid) => (mailbox === MAILBOX && mid === '<standing-by@northwind.example>' ? CONV : null));
  });

  test('dry run: finds the four by the mailbox’s conversation id and the reference chain, writes nothing', async () => {
    const result = await holdService.conversationBackfill(500, 2, { dryRun: true, actor });
    expect(result.dryRun).toBe(true);
    expect(result.plan.map((p) => [p.heldId, p.link.kind])).toEqual([[41, 'conversation'], [42, 'reference'], [43, 'reference'], [44, 'reference']]);
    expect(result.graph).toMatchObject({ found: 1, stamped: 0 });
    expect(created()).toEqual([]);
    expect(prismaMock.ticketThreadEntry.update).not.toHaveBeenCalled();
    expect(heldRows.every((r) => r.status === 'held')).toBe(true);
  });

  test('for real: adds them in received order and stamps the old entry with its conversation', async () => {
    const result = await holdService.conversationBackfill(500, 2, { dryRun: false, actor });
    expect(result.attached).toEqual([41, 42, 43, 44]);
    expect(created().map((d) => d.emailMessageId)).toEqual(['<owa-1@ourco.example>', '<v-1@northwind.example>', '<a-2@ourco.example>', '<v-3@northwind.example>']);
    expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith({ where: { id: 7001 }, data: { rawPayload: { to_emails: [MAILBOX], mailThread: { connectionId: 9, conversationId: CONV } } } });
    expect(heldRows.every((r) => r.status === 'attached' && r.resolvedTicketId === 500 && r.resolvedBy === ALEX)).toBe(true);
    expect(heldRows[0].decision.cascade).toMatchObject({ cause: 'conversation_backfill_ticket_500', link: 'conversation' });
  });

  test('without the mailbox lookup, a person names the first mail and the chain follows by reference', async () => {
    graphMock.conversationIdForInternetMessageId.mockResolvedValue(null);
    const none = await holdService.conversationBackfill(500, 2, { dryRun: true, actor });
    expect(none.plan).toEqual([]);
    const named = await holdService.conversationBackfill(500, 2, { dryRun: true, actor, heldIds: [41] });
    expect(named.plan.map((p) => [p.heldId, p.link.kind])).toEqual([[41, 'named'], [42, 'reference'], [43, 'reference'], [44, 'reference']]);
  });
});

describe('review fixes (12 Dec 2026)', () => {
  const vendorOnly = (over = {}) => heldRow({
    id: 45, reason: 'unknown_reference', fromEmail: DANA, toEmails: [MAILBOX], ccEmails: [], subject: 'Re: [ext] *** Re: Incident follow-up',
    internetMessageId: '<v-9@northwind.example>', receivedAt: T(22), ...over,
  });
  const replyEvents = () => lifecycleMock.emitTicketEvent.mock.calls.filter(([event]) => event === 'ticket.reply_received');

  test('I2: a conversation on two tickets is always held; people in common pick the best guess, not recency', async () => {
    tickets = [TICKET, { ...OTHER, requester: { id: 8, email: 'lee.marsh@elsewhere.example', name: 'Lee Marsh' }, ccEmails: [], toEmails: [] }];
    conversationEntries = [
      { ticketId: 501, occurredAt: new Date('2026-12-11T17:00:00Z') },
      { ticketId: 500, occurredAt: new Date('2026-12-09T17:00:00Z') },
    ];
    const outcome = await ingest.ingestSingleMessage(connection, vendorReply({ inReplyTo: null, references: null }));
    expect(outcome).toBe('held');
    const [row] = heldCreates();
    expect(row).toMatchObject({ reason: 'ambiguous_ticket', bestGuessTicketId: 500 });
    expect(row.candidates.map((c) => c.ticketId)).toEqual([500, 501]);
  });

  test('I1: an agent on the thread does not make a stranger "on the ticket", and a different subject is not filed', async () => {
    conversationEntries = [{ ticketId: 500, occurredAt: new Date('2026-12-09T17:00:00Z') }];
    const spy = jest.spyOn(ingest, 'ingestReply');
    // Alex (an agent who wrote on the ticket) forwarded the thread to a stranger, who answers with Alex in Cc.
    expect(await ingest.ingestSingleMessage(connection, vendorReply({ from: 'eve.stranger@elsewhere.example', to: [ALEX], cc: [MAILBOX], inReplyTo: null, references: null, internetMessageId: '<eve-2@elsewhere.example>' }))).toBe('held');
    // The requester, but about something else in the same Outlook conversation.
    expect(await ingest.ingestSingleMessage(connection, vendorReply({ subject: 'Re: Invoice for the engagement', inReplyTo: null, references: null, internetMessageId: '<v-other@northwind.example>' }))).toBe('held');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  test('I3: a ticket that ended long ago is a possible follow-up, not a reopen', async () => {
    tickets = [{ ...TICKET, status: 'Closed', closedAt: new Date(Date.now() - 30 * 86400000) }];
    conversationEntries = [{ ticketId: 500, occurredAt: new Date(Date.now() - 31 * 86400000) }];
    const spy = jest.spyOn(ingest, 'ingestReply');
    expect(await ingest.ingestSingleMessage(connection, vendorReply({ inReplyTo: null, references: null }))).toBe('held');
    expect(spy).not.toHaveBeenCalled();
    expect(heldCreates()[0]).toMatchObject({ reason: 'possible_follow_up', bestGuessTicketId: 500, decision: expect.objectContaining({ rule: 'conversation_ended_long_ago' }) });
    spy.mockRestore();
  });

  test('I3: an agent\u2019s copied reply against a closed ticket keeps the old path (never attached by conversation)', async () => {
    tickets = [{ ...TICKET, status: 'Closed', closedAt: new Date(Date.now() - 2 * 86400000) }, NEW_TICKET];
    conversationEntries = [{ ticketId: 500, occurredAt: new Date(Date.now() - 3 * 86400000) }];
    ticketServiceMock.createTicket.mockResolvedValue(NEW_TICKET);
    const spy = jest.spyOn(ingest, 'ingestReply');
    const outcome = await ingest.ingestSingleMessage(connection, owaReply({ to: [DANA], cc: [MAILBOX], bodyHtml: '<p>Dana, the logs are attached.</p>', internetMessageId: '<agentcc-1@ourco.example>' }));
    expect(outcome).not.toBe('reply');
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    ticketServiceMock.createTicket.mockReset();
  });

  test('C1: a conversation that is on another ticket too never sweeps held mail by conversation; old held mail never moves', async () => {
    const old = vendorOnly({ id: 47, internetMessageId: '<v-old@northwind.example>', receivedAt: new Date(Date.now() - 200 * 86400000), emailPayload: { inReplyTo: '<owa-1@ourco.example>' } });
    heldRows = [chain()[0], vendorOnly(), old];
    conversationEntries = [{ ticketId: 501, occurredAt: new Date() }];
    tickets = [TICKET, OTHER];
    const result = await holdService.attach(41, 500, actor, { workspaceId: 2 });
    expect(result.released).toBeUndefined();
    expect(heldRows.map((r) => [r.id, r.status])).toEqual([[41, 'attached'], [45, 'held'], [47, 'held']]);
  });

  test('C1 / I1: on this ticket only, the requester\u2019s mail in the conversation follows, adding nobody to "Also for"', async () => {
    heldRows = [chain()[0], vendorOnly({ ccEmails: ['new.person@northwind.example', MAILBOX] })];
    const spy = jest.spyOn(ingest, 'ingestReply');
    const result = await holdService.attach(41, 500, actor, { workspaceId: 2 });
    expect(result.released).toEqual([expect.objectContaining({ id: 45, link: 'conversation' })]);
    expect(spy.mock.calls[1][4]).toMatchObject({ quiet: true, skipCcMerge: true });
    // The follower's Cc never reaches "Also for" (the person's own attach of #41 merges as a header match would).
    expect(prismaMock.ticket.update.mock.calls.some(([arg]) => (arg?.data?.ccEmails || []).includes('new.person@northwind.example'))).toBe(false);
    spy.mockRestore();
  });

  test('C2: "add without reopening" carries to every follower, and no "Requester replied" fires at all', async () => {
    tickets = [{ ...TICKET, status: 'Closed', closedAt: new Date(Date.now() - 86400000) }];
    heldRows = chain();
    const spy = jest.spyOn(ingest, 'ingestReply');
    await holdService.attach(41, 500, actor, { workspaceId: 2, reopen: false });
    for (const call of spy.mock.calls) expect(call[4]).toMatchObject({ keepClosed: true });
    for (const call of spy.mock.calls.slice(1)) expect(call[4]).toMatchObject({ quiet: true });
    expect(replyEvents()).toEqual([]);
    expect(heldRows[1].decision.cascade).toMatchObject({ keptClosed: true });
    spy.mockRestore();
  });

  test('I4: followers are added quietly and ONE "Requester replied" fires, for the newest requester mail', async () => {
    heldRows = chain();
    await holdService.attach(41, 500, actor, { workspaceId: 2 });
    const events = replyEvents();
    expect(events).toHaveLength(1);
    const [, ticketId, payload] = events[0];
    expect(ticketId).toBe(500);
    expect(payload.extra).toMatchObject({ cascade: true, via: 'held_cascade', from: DANA });
    expect(payload.extra.releasedEntryIds).toHaveLength(3);
    // The newest requester mail (#44, the last one released) carries the event.
    expect(payload.extra.entryId).toBe(payload.extra.releasedEntryIds.at(-1));
    expect(heldRows[3].decision.cascade.entryId).toBe(payload.extra.entryId);
  });

  test('I5: two attaches of one row at once: one wins, one is refused, one entry', async () => {
    heldRows = [chain()[0]];
    const results = await Promise.allSettled([holdService.attach(41, 500, actor, { workspaceId: 2 }), holdService.attach(41, 500, actor, { workspaceId: 2 })]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(results.find((r) => r.status === 'rejected').reason.message).toMatch(/already|being added/);
    expect(created()).toHaveLength(1);
    expect(heldRows[0].status).toBe('attached');
  });

  test('I5: a mail already on the ticket (same Message-ID) is not written twice; a failed attach gives the row back', async () => {
    heldRows = [chain()[0]];
    prismaMock.ticketThreadEntry.findFirst.mockImplementation(async ({ where }) => (where?.ticketId === 500 && where?.emailMessageId === '<owa-1@ourco.example>' ? { id: 77, ticketId: 500, authorType: 'agent' } : null));
    const result = await holdService.attach(41, 500, actor, { workspaceId: 2 });
    expect(result.entry.id).toBe(77);
    expect(created()).toEqual([]);
    expect(heldRows[0].status).toBe('attached');

    heldRows = [chain()[0]];
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
    prismaMock.ticketThreadEntry.create.mockRejectedValueOnce(new Error('database went away'));
    await expect(holdService.attach(41, 500, actor, { workspaceId: 2 })).rejects.toThrow('database went away');
    expect(heldRows[0].status).toBe('held');
  });

  test('an agents-only reply in the chain follows as a private note, never a public reply', async () => {
    heldRows = [chain()[0], heldRow({
      id: 48, reason: 'agent_reply_no_requester', fromEmail: PRIYA, toEmails: [ALEX], ccEmails: [MAILBOX], subject: 'Re: Incident follow-up',
      internetMessageId: '<internal-2@ourco.example>', receivedAt: T(19), emailPayload: { inReplyTo: '<owa-1@ourco.example>' },
    })];
    await holdService.attach(41, 500, actor, { workspaceId: 2 });
    const follower = created().find((e) => e.emailMessageId === '<internal-2@ourco.example>');
    expect(follower).toMatchObject({ isPrivate: true, visibility: 'private' });
    expect(heldRows[1].decision.cascade).toMatchObject({ link: 'reference', privateNote: true });
  });

  test('I7: the backfill shows other tickets in the conversation and refuses a real run until the mails are named', async () => {
    heldRows = chain();
    ticketEntries = [{ id: 7001, emailMessageId: '<standing-by@northwind.example>', source: 'email_inbound', rawPayload: {} }];
    graphMock.conversationIdForInternetMessageId.mockResolvedValue(CONV);
    tickets = [TICKET, OTHER];
    conversationEntries = [{ ticketId: 501, occurredAt: new Date() }];
    const dry = await holdService.conversationBackfill(500, 2, { dryRun: true, actor, heldIds: [999] });
    expect(dry.otherTickets).toEqual([expect.objectContaining({ id: 501 })]);
    expect(dry.heldIdsNotFound).toEqual([999]);
    await expect(holdService.conversationBackfill(500, 2, { dryRun: false, actor })).rejects.toMatchObject({ details: { code: 'conversation_on_other_tickets' } });
    expect(created()).toEqual([]);
    const named = await holdService.conversationBackfill(500, 2, { dryRun: false, actor, heldIds: [41, 42, 43, 44] });
    expect(named.attached).toEqual([41, 42, 43, 44]);
    // Quiet by default: no event for days-old mail.
    expect(replyEvents()).toEqual([]);
  });

  test('I7: with reopen: true the backfill fires one "Requester replied" for the lot', async () => {
    heldRows = chain();
    ticketEntries = [{ id: 7001, emailMessageId: '<standing-by@northwind.example>', source: 'email_inbound', rawPayload: {} }];
    graphMock.conversationIdForInternetMessageId.mockResolvedValue(CONV);
    const result = await holdService.conversationBackfill(500, 2, { dryRun: false, actor, reopen: true });
    expect(result.attached).toEqual([41, 42, 43, 44]);
    expect(replyEvents()).toHaveLength(1);
  });
});
describe('round 4 (12 Dec 2026)', () => {
  const SELF = { ...TICKET, id: 502, nativeNumber: 4102, requesterId: 9, requester: { id: 9, email: ALEX, name: 'Alex Kim' }, ccEmails: [], toEmails: [] };

  test('N1: a technician\u2019s own ticket: two agents replying in the conversation are held, never a public reply', async () => {
    tickets = [SELF];
    conversationEntries = [{ ticketId: 502, occurredAt: new Date(Date.now() - 86400000) }];
    const spy = jest.spyOn(ingest, 'ingestReply');
    const outcome = await ingest.ingestSingleMessage(connection, owaReply({ to: [ALEX], cc: [MAILBOX], internetMessageId: '<agents-only@ourco.example>', bodyHtml: '<p>I can take this one.</p>' }));
    expect(outcome).toBe('held');
    expect(spy).not.toHaveBeenCalled();
    expect(created()).toEqual([]);
    spy.mockRestore();
  });

  test('N1: nor does such a mail follow a cascade by conversation', async () => {
    tickets = [SELF];
    heldRows = [
      chain()[0],
      heldRow({ id: 49, reason: 'agent_reply_no_requester', fromEmail: PRIYA, toEmails: [ALEX], ccEmails: [MAILBOX], subject: 'Re: Incident follow-up', internetMessageId: '<agents-2@ourco.example>', receivedAt: T(20) }),
    ];
    const result = await holdService.attach(41, 502, actor, { workspaceId: 2 });
    expect(result.released).toBeUndefined();
    expect(heldRows[1].status).toBe('held');
  });

  test('N2: 12 followers with a cap of 10: 10 now, the other 2 on the next poll', async () => {
    heldRows = Array.from({ length: 12 }, (_, i) => heldRow({
      id: 101 + i, reason: 'unknown_reference', fromEmail: DANA, toEmails: [PRIYA], ccEmails: [MAILBOX], subject: 'Re: [ext] *** Re: Incident follow-up',
      internetMessageId: `<v-${101 + i}@northwind.example>`, receivedAt: T(19 + i / 100), emailPayload: { inReplyTo: '<owa-1@ourco.example>', references: '<owa-1@ourco.example>' },
    }));
    prismaMock.ticketThreadEntry.findFirst.mockImplementation(async ({ where }) => (where?.emailMessageId?.in?.includes('<standing-by@northwind.example>') ? { ticketId: 500 } : null));
    expect(await ingest.ingestSingleMessage(connection, owaReply({ inReplyTo: '<standing-by@northwind.example>', references: '<standing-by@northwind.example>' }))).toBe('reply');
    expect(heldRows.filter((r) => r.status === 'attached')).toHaveLength(10);
    expect(ingest._pendingReleases).toHaveLength(1);
    // The next poll (the mailbox tick runs the queue).
    const more = await ingest._flushReleases();
    expect(more).toHaveLength(2);
    expect(heldRows.every((r) => r.status === 'attached')).toBe(true);
    // A finished job leaves nothing behind.
    expect(ingest._pendingReleases).toHaveLength(0);
  });

  test('N4: the one "Requester replied" carries the workflow-mail and hand-over facts a header match gives', async () => {
    prismaMock.notificationDelivery.findFirst.mockResolvedValue({ workflowRun: { workflow: { name: 'Incident acknowledgement' } } });
    const handedOverAt = new Date('2026-12-08T17:00:00Z');
    const ticket = { ...TICKET, status: 'Closed', closedAt: new Date(Date.now() - 86400000), handedOverTo: 'Forensics Desk', handedOverBy: ALEX, handedOverAt };
    await ingest.emitCascadeReply(ticket, { id: 9200, actorEmail: DANA }, { from: DANA, fromName: 'Dana Lee', inReplyTo: '<wf-1@ourco.example>', references: '<wf-1@ourco.example>' }, { releasedEntryIds: [9199, 9200] });
    const [[event, id, payload]] = lifecycleMock.emitTicketEvent.mock.calls;
    expect([event, id]).toEqual(['ticket.reply_received', 500]);
    expect(payload.extra).toMatchObject({
      replyToWorkflowEmail: true, replyToWorkflow: 'Incident acknowledgement',
      handOverAtArrival: { to: 'Forensics Desk', by: ALEX, at: handedOverAt.toISOString() },
      releasedEntryIds: [9199, 9200], cascade: true,
    });
  });

  test('N7: with other tickets in the conversation, naming one mail adds that one only (and the dry run says so)', async () => {
    heldRows = chain();
    ticketEntries = [{ id: 7001, emailMessageId: '<standing-by@northwind.example>', source: 'email_inbound', rawPayload: {} }];
    graphMock.conversationIdForInternetMessageId.mockResolvedValue(CONV);
    tickets = [TICKET, OTHER];
    conversationEntries = [{ ticketId: 501, occurredAt: new Date() }];
    const dry = await holdService.conversationBackfill(500, 2, { dryRun: true, actor, heldIds: [41] });
    expect(dry.onlyNamed).toBe(true);
    expect(dry.plan.map((p) => [p.heldId, p.willAttach])).toEqual([[41, true], [42, false], [43, false], [44, false]]);
    const real = await holdService.conversationBackfill(500, 2, { dryRun: false, actor, heldIds: [41] });
    expect(real.attached).toEqual([41]);
    expect(heldRows.map((r) => r.status)).toEqual(['attached', 'held', 'held', 'held']);
  });
});