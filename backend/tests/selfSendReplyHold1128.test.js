/**
 * Mail review can add a SKIPPED mail to a ticket (28 Nov 2026).
 *   - a reply the team mailbox sent itself in Outlook → the team's public reply,
 *     row attached, the ticket keeps its status (closed stays closed, open stays open);
 *   - any other skipped mail → the ordinary attach, as for held mail;
 *   - a mail already on a ticket (the same Message-ID) is never added twice;
 *   - a skipped mail from one of our own mailboxes never becomes a ticket.
 * Real hold service and real ingest; Prisma and the side services mocked.
 * Invented addresses only (ourco.example, client.example).
 */
import { jest } from '@jest/globals';

const prismaMock = {
  mailboxHeldMessage: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  mailboxConnection: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  ticketThreadEntry: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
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
const graphMock = { isConfigured: jest.fn(() => true), getMessageAttachments: jest.fn(async () => ({ files: [], skipped: [] })), sendMailAsMailbox: jest.fn() };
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
const copyAgentsMock = jest.fn(async () => ({ sent: true }));
jest.unstable_mockModule('../src/services/requesterReplyCopyService.js', () => ({ default: {}, copyAgentsOnRequesterReply: copyAgentsMock }));
jest.unstable_mockModule('../src/services/watcherNotificationService.js', () => ({ default: { notify: jest.fn(async () => null) } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: lifecycleMock, emitTicketEvent: lifecycleMock.emitTicketEvent }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: mirrorServiceMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => ({ deliverTransactionalEmail: deliverMock, sendTransactionalEmail: deliverMock }));
jest.unstable_mockModule('../src/services/autoHelpReplyOwner.js', () => ({ claimForAgentReply: jest.fn(async () => null) }));
jest.unstable_mockModule('../src/services/requesterReplyReopenService.js', () => ({ default: { writeQuietLine: jest.fn(async () => null) }, WHY_LINES: { mail_review: () => 'quiet' } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { default: holdService } = await import('../src/services/mailboxHoldService.js');
const { invalidateOwnMailboxCache } = await import('../src/services/originalRecipientsService.js');
const { invalidateAliasCache } = await import('../src/services/mailboxAliasService.js');

const IT = 'it@ourco.example';
const OTHER = 'facilities@ourco.example';
const CLIENT = 'jo.park@client.example';
const connection = { id: 9, workspaceId: 2, address: IT, displayName: 'IT Helpdesk', intakeProfile: 'helpdesk', newTicketPolicy: 'create', isEnabled: true };
const actor = { email: 'pat.example@ourco.example', name: 'Pat Example' };

const CLOSED = { id: 881, workspaceId: 2, origin: 'ticketpulse', nativeNumber: 3102, subject: 'Laptop will not start', status: 'Closed', closedAt: new Date('2026-11-25T18:00:00Z'), ccEmails: [], requesterId: 5, requester: { id: 5, email: CLIENT, name: 'Jo Park' }, mirrorState: 'pending' };
const OPEN = { ...CLOSED, id: 880, nativeNumber: 3101, status: 'Open', closedAt: null };

const skippedRow = (over = {}) => ({
  id: 41,
  workspaceId: 2,
  connectionId: 9,
  connection,
  status: 'skipped',
  reason: 'self_send',
  fromEmail: IT,
  fromName: 'IT Helpdesk',
  subject: 'RE: Laptop will not start',
  internetMessageId: '<SN6PR01MB2001@SN6PR01MB.prod.outlook.example>',
  bodyHtml: '<p>Please hold the power button for ten seconds.</p>',
  emailPayload: {
    id: 'msg-41', subject: 'RE: Laptop will not start', from: IT, fromName: 'IT Helpdesk', to: [CLIENT], cc: [IT],
    bodyText: 'Please hold the power button for ten seconds.', internetMessageId: '<SN6PR01MB2001@SN6PR01MB.prod.outlook.example>',
    receivedAt: '2026-11-28T17:30:00.000Z', inReplyTo: '<question@client.example>',
  },
  receivedAt: new Date('2026-11-28T17:30:00Z'),
  ...over,
});

let alreadyOnTicket = false;
beforeEach(() => {
  jest.clearAllMocks();
  alreadyOnTicket = false;
  invalidateOwnMailboxCache();
  invalidateAliasCache();
  prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 9, workspaceId: 2, address: IT }, { id: 10, workspaceId: 3, address: OTHER }]);
  prismaMock.mailboxConnection.findFirst.mockResolvedValue(null);
  prismaMock.mailboxHeldMessage.update.mockImplementation(async ({ where, data }) => ({ id: where.id, ...data }));
  // The attach claim (mail thread gaps review, Dec 2026): this caller wins the row.
  prismaMock.mailboxHeldMessage.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.ticketThreadEntry.findFirst.mockImplementation(async () => (alreadyOnTicket ? { id: 5, ticketId: OPEN.id } : null));
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
  prismaMock.ticketThreadEntry.create.mockImplementation(async ({ data }) => ({ id: 9100, ...data }));
  prismaMock.ticketThreadEntry.update.mockResolvedValue({});
  prismaMock.ticket.update.mockResolvedValue({});
  prismaMock.ticket.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.requester.findUnique.mockResolvedValue({ email: CLIENT });
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: ['ourco.example'] });
  activityMock.create.mockResolvedValue({});
  mirrorServiceMock.enqueueThreadEntry.mockResolvedValue({});
  ticketServiceMock.createTicket.mockImplementation(async () => ({ id: 990, displayRef: 'TP-3200', workspaceId: 2 }));
});

const statusWrites = () => prismaMock.ticket.update.mock.calls.filter(([arg]) => arg?.data && 'status' in arg.data);
const heldUpdate = () => prismaMock.mailboxHeldMessage.update.mock.calls.at(-1)?.[0];

describe('attach a skipped mail', () => {
  test.each([
    ['closed', CLOSED],
    ['open', OPEN],
  ])('the mailbox’s own Outlook reply on a %s ticket: the team’s reply, row attached, the status kept', async (_label, ticket) => {
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow());
    prismaMock.ticket.findFirst.mockResolvedValue(ticket);
    const result = await holdService.attach(41, ticket.id, actor, { workspaceId: 2 });
    expect(prismaMock.ticketThreadEntry.create).toHaveBeenCalledTimes(1);
    expect(prismaMock.ticketThreadEntry.create.mock.calls[0][0].data).toMatchObject({
      ticketId: ticket.id, authorType: 'agent', incoming: false, isPrivate: false, actorName: 'IT Helpdesk', actorEmail: IT,
      rawPayload: expect.objectContaining({ teamMailbox: expect.objectContaining({ address: IT }) }),
    });
    expect(heldUpdate()).toMatchObject({ where: { id: 41 }, data: { status: 'attached', resolvedTicketId: ticket.id, resolvedBy: actor.email } });
    expect(result.ticket).toEqual({ id: ticket.id, displayRef: `TP-${ticket.nativeNumber}` });
    expect(statusWrites()).toEqual([]);
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    expect(graphMock.sendMailAsMailbox).not.toHaveBeenCalled();
    expect(deliverMock).not.toHaveBeenCalled();
  });

  test('reopen: true from the page is ignored for the mailbox’s own reply', async () => {
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow());
    prismaMock.ticket.findFirst.mockResolvedValue(CLOSED);
    await holdService.attach(41, CLOSED.id, actor, { workspaceId: 2, reopen: true });
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    expect(statusWrites()).toEqual([]);
  });

  test('another skipped mail (a client’s automatic reply) is added like held mail: a requester reply', async () => {
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow({
      reason: 'autoreply_subject', fromEmail: CLIENT, fromName: 'Jo Park', subject: 'Automatic reply: Laptop will not start',
      emailPayload: { ...skippedRow().emailPayload, from: CLIENT, fromName: 'Jo Park', to: [IT], cc: [], subject: 'Automatic reply: Laptop will not start' },
    }));
    prismaMock.ticket.findFirst.mockResolvedValue(OPEN);
    await holdService.attach(41, OPEN.id, actor, { workspaceId: 2 });
    const data = prismaMock.ticketThreadEntry.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ authorType: 'requester', incoming: true, actorEmail: CLIENT });
    expect(data.rawPayload?.teamMailbox).toBeUndefined();
    expect(lifecycleMock.emitTicketEvent).toHaveBeenCalledWith('ticket.reply_received', OPEN.id, expect.anything());
    expect(heldUpdate().data).toMatchObject({ status: 'attached' });
  });

  test('a mail already on a ticket (the same Message-ID) is refused', async () => {
    alreadyOnTicket = true;
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow());
    prismaMock.ticket.findFirst.mockResolvedValue(OPEN);
    await expect(holdService.attach(41, OPEN.id, actor, { workspaceId: 2 })).rejects.toThrow('already on a ticket');
    expect(prismaMock.ticketThreadEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.mailboxHeldMessage.update).not.toHaveBeenCalled();
  });

  test('bulk attach takes a skipped row too', async () => {
    prismaMock.mailboxHeldMessage.findMany.mockResolvedValue([{ id: 41, subject: 'RE: Laptop will not start', fromEmail: IT, receivedAt: new Date() }]);
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow());
    prismaMock.ticket.findFirst.mockResolvedValue(OPEN);
    const res = await holdService.bulk(2, [41], 'attach', { ticketId: OPEN.id, actor });
    expect(res).toMatchObject({ action: 'attach', count: 1 });
    expect(prismaMock.mailboxHeldMessage.findMany.mock.calls[0][0].where.status).toEqual({ in: ['held', 'skipped'] });
    expect(prismaMock.ticketThreadEntry.create.mock.calls[0][0].data).toMatchObject({ authorType: 'agent', actorEmail: IT });
  });

  test.each([
    ['the proof intake kept on the row', { decision: { rule: 'self_send', details: { why: 'our_own_mail', proof: 'sent_message_id' } } }],
    ['our header, proven again now (an older row with no proof)', { emailPayload: { ...skippedRow().emailPayload, ticketPulseMail: 'notice' } }],
  ])('Ticket Pulse’s own mail is refused: %s', async (_label, over) => {
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow(over));
    prismaMock.ticket.findFirst.mockResolvedValue(OPEN);
    await expect(holdService.attach(41, OPEN.id, actor, { workspaceId: 2 })).rejects.toMatchObject({
      statusCode: 400, message: expect.stringContaining('Ticket Pulse sent this itself'), details: expect.objectContaining({ code: 'sent_by_ticket_pulse' }),
    });
    expect(prismaMock.ticketThreadEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.mailboxHeldMessage.update).not.toHaveBeenCalled();
  });

  test('a skipped mail from ANOTHER of our mailboxes: that mailbox’s reply, no "Requester replied", no copy to the agents', async () => {
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow({
      fromEmail: OTHER, fromName: 'Facilities',
      emailPayload: { ...skippedRow().emailPayload, from: OTHER, fromName: 'Facilities', sender: OTHER },
    }));
    prismaMock.ticket.findFirst.mockResolvedValue(OPEN);
    await holdService.attach(41, OPEN.id, actor, { workspaceId: 2 });
    expect(prismaMock.ticketThreadEntry.create.mock.calls[0][0].data).toMatchObject({
      authorType: 'agent', incoming: false, actorEmail: OTHER, actorName: 'Facilities',
      rawPayload: expect.objectContaining({ teamMailbox: expect.objectContaining({ address: OTHER }) }),
    });
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    expect(copyAgentsMock).not.toHaveBeenCalled();
  });

  test('a spam ticket is refused', async () => {
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow());
    prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN, status: 'Spam' });
    await expect(holdService.attach(41, OPEN.id, actor, { workspaceId: 2 })).rejects.toThrow('spam');
  });

  test('bulk attach of several: Ticket Pulse’s own skipped mail is left out and counted', async () => {
    prismaMock.mailboxHeldMessage.findMany
      .mockResolvedValueOnce([
        { id: 41, subject: 'RE: Laptop', fromEmail: IT, receivedAt: new Date('2026-11-28T17:00:00Z'), status: 'skipped' },
        { id: 42, subject: 'Ticket received', fromEmail: IT, receivedAt: new Date('2026-11-28T17:05:00Z'), status: 'skipped' },
        { id: 43, subject: 'RE: Laptop', fromEmail: CLIENT, receivedAt: new Date('2026-11-28T17:10:00Z'), status: 'held' },
      ])
      .mockResolvedValueOnce([
        skippedRow({ id: 41 }),
        skippedRow({ id: 42, decision: { details: { proof: 'header' } } }),
      ]);
    prismaMock.mailboxHeldMessage.updateMany.mockResolvedValue({ count: 2 });
    prismaMock.ticket.findFirst.mockResolvedValue(OPEN);
    prismaMock.ticket.findUnique.mockResolvedValue({ occurrenceCount: 1, lastOccurrenceAt: null });
    prismaMock.workspace.findUnique.mockResolvedValue({ defaultTimezone: 'America/Vancouver' });
    const res = await holdService.bulk(2, [41, 42, 43], 'attach', { ticketId: OPEN.id, actor });
    expect(res).toMatchObject({ action: 'attach', count: 2, refused: 1 });
    expect(prismaMock.mailboxHeldMessage.updateMany.mock.calls[0][0].where.id).toEqual({ in: [41, 43] });
  });

  test('discard still takes held rows only', async () => {
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow());
    await expect(holdService.discard(41, actor, { workspaceId: 2 })).rejects.toThrow('already skipped');
  });
});

describe('make a ticket from a skipped mail', () => {
  test('from the mailbox itself, or another of our mailboxes: refused, no ticket', async () => {
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow());
    await expect(holdService.createTicket(41, { actor, workspaceId: 2 })).rejects.toMatchObject({
      statusCode: 400, details: { code: 'own_mailbox_sender', sender: IT },
    });
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow({ fromEmail: OTHER, emailPayload: { ...skippedRow().emailPayload, from: OTHER } }));
    await expect(holdService.createTicket(41, { actor, workspaceId: 2, requesterEmail: CLIENT })).rejects.toMatchObject({ statusCode: 400 });
    expect(ticketServiceMock.createTicket).not.toHaveBeenCalled();
    expect(prismaMock.mailboxHeldMessage.update).not.toHaveBeenCalled();
  });

  test('from someone else (a meeting invite a person wants as a ticket): made as for held mail', async () => {
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(skippedRow({
      reason: 'meeting_invite', fromEmail: CLIENT, fromName: 'Jo Park', subject: 'Laptop handover',
      emailPayload: { ...skippedRow().emailPayload, from: CLIENT, fromName: 'Jo Park', to: [IT], cc: [], subject: 'Laptop handover', inReplyTo: null },
    }));
    const res = await holdService.createTicket(41, { actor, workspaceId: 2 });
    expect(ticketServiceMock.createTicket).toHaveBeenCalledTimes(1);
    expect(res.held).toMatchObject({ status: 'created' });
  });
});
