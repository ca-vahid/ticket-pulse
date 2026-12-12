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
  heldRow({ id: 41, reason: 'ambiguous_sender', fromEmail: PRIYA, subject: 'Re: Incident follow-up', internetMessageId: '<owa-1@ourco.example>', receivedAt: new Date('2026-12-10T18:00:00Z'), toEmails: [DANA, SAM], ccEmails: [ALEX, MAILBOX] }),
  heldRow({ id: 42, reason: 'unknown_reference', fromEmail: DANA, subject: 'Re: [ext] ***    Re: Incident follow-up', internetMessageId: '<v-1@northwind.example>', receivedAt: new Date('2026-12-10T19:00:00Z'), toEmails: [PRIYA], ccEmails: [ALEX, MAILBOX], emailPayload: { inReplyTo: '<owa-1@ourco.example>', references: '<owa-1@ourco.example>' } }),
  heldRow({ id: 43, reason: 'unknown_reference', fromEmail: PRIYA, subject: 'Re: [ext] ***    Re: Incident follow-up', internetMessageId: '<a-2@ourco.example>', receivedAt: new Date('2026-12-10T20:00:00Z'), emailPayload: { inReplyTo: '<v-1@northwind.example>', references: '<owa-1@ourco.example> <v-1@northwind.example>' } }),
  heldRow({ id: 44, reason: 'unknown_reference', fromEmail: DANA, subject: 'Re: [ext] ***    Re: Incident follow-up', internetMessageId: '<v-3@northwind.example>', receivedAt: new Date('2026-12-10T21:00:00Z'), toEmails: [PRIYA], emailPayload: { inReplyTo: '<a-2@ourco.example>', references: '<owa-1@ourco.example> <v-1@northwind.example> <a-2@ourco.example>' } }),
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
  prismaMock.ticketThreadEntry.findMany.mockImplementation(async ({ where = {} } = {}) => {
    if (where.AND) return conversationEntries;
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
    // Exactly what a header match passes: who wrote it decides the rest (no keepClosed, nothing extra).
    expect(Object.keys(opts).sort()).toEqual(['agent', 'ctx']);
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
    const CLOSED = { ...TICKET, status: 'Closed', closedAt: new Date('2026-12-10T12:00:00Z') };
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
      heldRow({ id: 45, reason: 'unknown_reference', fromEmail: 'eve.stranger@elsewhere.example', toEmails: [MAILBOX], ccEmails: [], subject: 'Re: Incident follow-up', internetMessageId: '<eve@elsewhere.example>', receivedAt: new Date('2026-12-10T22:00:00Z') }),
      // Agents only (Priya to Alex) in the same conversation: an internal discussion stays held.
      heldRow({ id: 46, reason: 'agent_reply_no_requester', fromEmail: PRIYA, toEmails: [ALEX], ccEmails: [MAILBOX], subject: 'Re: Incident follow-up', internetMessageId: '<internal@ourco.example>', receivedAt: new Date('2026-12-10T23:00:00Z') }),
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
