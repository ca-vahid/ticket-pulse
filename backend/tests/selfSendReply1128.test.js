/**
 * Replies sent from a team mailbox in Outlook (28 Nov 2026). A person answers a
 * ticket's mail AS the team mailbox with the mailbox on Cc: the copy comes back
 * From the mailbox itself (`self_send`). Until now it was always skipped, so the
 * reply never reached the ticket.
 *   - provably ours (our header, a Message-ID our sends recorded) → skipped as before;
 *   - not proven, and it names its ticket strictly (In-Reply-To/References, TP-n,
 *     a plus-address) → the team's public reply: no send, no reply_received, no
 *     reopen, first response stamped, the FreshService side as a note;
 *   - not proven and naming no ticket → skipped as before (never a new ticket);
 *   - the same Message-ID twice → one entry;
 *   - the workspace switch off → skipped as before.
 * Invented addresses only (ourco.example, client.example).
 */
import { jest } from '@jest/globals';

const prismaMock = {
  mailboxConnection: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  ticketThreadEntry: { findFirst: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn() },
  approvalMessage: { findFirst: jest.fn() },
  ticket: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  ticketLink: { findFirst: jest.fn() },
  requester: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  notificationDelivery: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  workspace: { findUnique: jest.fn() },
  mailboxHeldMessage: { findFirst: jest.fn() },
};
const settings = new Map();
const settingsMock = {
  get: jest.fn(async (key) => (settings.has(key) ? settings.get(key) : null)),
  set: jest.fn(async (key, value) => { settings.set(key, String(value)); }),
  delete: jest.fn(async (key) => settings.delete(key)),
};
const holdMock = { holdMessage: jest.fn(), isKnownMessageId: jest.fn(), recordSkipped: jest.fn() };
const graphMock = {
  isConfigured: jest.fn(() => true),
  getInboxMessagesForIngest: jest.fn(),
  getMessageAttachments: jest.fn(async () => ({ files: [], skipped: [] })),
  sendMailAsMailbox: jest.fn(),
};
const ticketServiceMock = { createTicket: jest.fn() };
const fsClient = { addNote: jest.fn() };
const mirrorServiceMock = { enqueueThreadEntry: jest.fn(), enqueueFieldSync: jest.fn(), getInteractiveClient: jest.fn(async () => fsClient) };
const activityMock = { create: jest.fn() };
const lifecycleMock = { emitTicketEvent: jest.fn(async () => ({ status: 'ok' })) };
const statusMock = {
  resolveBaseStatus: jest.fn(async (_ws, name) => (/closed/i.test(name) ? 'Closed' : /resolved/i.test(name) ? 'Resolved' : 'Open')),
  statusNamesForBase: jest.fn(async () => ['Open', 'Pending']),
};
const deliverMock = jest.fn();
const copyAgentsMock = jest.fn(async () => ({ sent: true }));

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsMock }));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLinkService.js', () => ({ default: { link: jest.fn() } }));
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({ default: { isConfigured: () => false, upload: jest.fn(), buffersForThreadEntry: jest.fn(async () => []) } }));
const apKeyMock = jest.fn(() => null);
jest.unstable_mockModule('../src/services/approvalConversationService.js', () => ({
  default: { answer: jest.fn() },
  plusAddressApprovalKey: (...args) => apKeyMock(...args),
}));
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
jest.unstable_mockModule('../src/services/requesterReplyCopyService.js', () => ({ default: {}, copyAgentsOnRequesterReply: copyAgentsMock }));
jest.unstable_mockModule('../src/services/watcherNotificationService.js', () => ({ default: { notify: jest.fn(async () => null) } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: lifecycleMock, emitTicketEvent: lifecycleMock.emitTicketEvent }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: mirrorServiceMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/services/mailboxHoldService.js', () => ({ default: holdMock }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => ({ deliverTransactionalEmail: deliverMock, sendTransactionalEmail: deliverMock }));
jest.unstable_mockModule('../src/services/autoHelpReplyOwner.js', () => ({ claimForAgentReply: jest.fn(async () => null) }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const {
  default: ingest, selfSendFilingKey, selfSendReplyFilingEnabled, mailboxAuthor,
} = await import('../src/services/mailboxIngestService.js');
const { invalidateOwnMailboxCache } = await import('../src/services/originalRecipientsService.js');
const { invalidateAliasCache } = await import('../src/services/mailboxAliasService.js');
const { clearRecentSentMessageIds, rememberSentMessageId } = await import('../src/utils/recentSentMessageIds.js');

const IT = 'it@ourco.example';
const OTHER = 'facilities@ourco.example';
const CLIENT = 'jo.park@client.example';
const BOXES = [
  { id: 9, workspaceId: 2, address: IT, isEnabled: true },
  { id: 10, workspaceId: 3, address: OTHER, isEnabled: true },
];
const itBox = { id: 9, workspaceId: 2, address: IT, displayName: 'IT Helpdesk', intakeProfile: 'helpdesk', newTicketPolicy: 'create' };
const plainBox = { id: 9, workspaceId: 2, address: IT, displayName: null, newTicketPolicy: 'create' };

const OPEN_TICKET = {
  id: 880, workspaceId: 2, origin: 'ticketpulse', nativeNumber: 3101, subject: 'Laptop will not start', status: 'Open',
  ccEmails: [], requesterId: 5, firstPublicAgentReplyAt: null, createdAt: new Date('2026-11-20T16:00:00Z'), mirrorState: 'pending',
};
const CLOSED_TICKET = { ...OPEN_TICKET, id: 881, nativeNumber: 3102, status: 'Closed', closedAt: new Date('2026-11-25T18:00:00Z') };
const FS_TICKET = {
  ...OPEN_TICKET, id: 882, origin: 'freshservice', nativeNumber: null, freshserviceTicketId: 5001, requesterFreshserviceId: 77, mirrorState: 'none',
};
const TICKETS = [OPEN_TICKET, CLOSED_TICKET, FS_TICKET];

const threadRefs = new Map(); // a Message-ID stored on a ticket's thread -> ticketId
const sentEntryIds = new Set(); // Message-IDs of our own reply entries (source ticketpulse_user)
const filed = new Map(); // emailMessageId -> entry, for what this test run wrote

let seq = 0;
// The copy of a reply a person sent as it@ in Outlook, with it@ on Cc.
const selfSent = (over = {}) => {
  seq += 1;
  return {
    id: `msg-${seq}`, subject: 'RE: Laptop will not start', from: IT, fromName: 'IT Helpdesk', sender: IT, to: [CLIENT], cc: [IT],
    receivedAt: new Date('2026-11-28T17:30:00Z'), bodyHtml: null, bodyText: 'Please hold the power button for ten seconds.', bodyPreview: 'Please hold',
    internetMessageId: `<SN6PR01MB${1000 + seq}@SN6PR01MB.prod.outlook.example>`, inReplyTo: null, references: null, ...over,
  };
};

beforeEach(() => {
  jest.clearAllMocks();
  settings.clear();
  threadRefs.clear();
  sentEntryIds.clear();
  filed.clear();
  invalidateOwnMailboxCache();
  invalidateAliasCache();
  clearRecentSentMessageIds();
  ingest._heldMessageIds?.clear?.();
  prismaMock.mailboxConnection.findMany.mockImplementation(async () => BOXES.map(({ id, workspaceId, address }) => ({ id, workspaceId, address })));
  prismaMock.mailboxConnection.findFirst.mockResolvedValue(null);
  prismaMock.ticketThreadEntry.findFirst.mockImplementation(async ({ where }) => {
    const raw = where?.emailMessageId;
    const ids = typeof raw === 'string' ? [raw] : (raw?.in || []);
    if (where?.source === 'ticketpulse_user') return ids.some((id) => sentEntryIds.has(id)) ? { id: 1 } : null;
    const mine = ids.find((id) => filed.has(id));
    if (mine) return { id: filed.get(mine).id, ticketId: filed.get(mine).ticketId };
    const hit = ids.find((id) => threadRefs.has(id));
    return hit ? { id: 2, ticketId: threadRefs.get(hit) } : null;
  });
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
  prismaMock.ticketThreadEntry.create.mockImplementation(async ({ data }) => {
    const entry = { id: 9000 + filed.size + 1, ...data };
    if (data.emailMessageId) filed.set(data.emailMessageId, entry);
    return entry;
  });
  prismaMock.ticketThreadEntry.update.mockResolvedValue({});
  prismaMock.approvalMessage.findFirst.mockResolvedValue(null);
  prismaMock.notificationDelivery.findFirst.mockResolvedValue(null);
  prismaMock.ticket.findUnique.mockImplementation(async ({ where }) => TICKETS.find((t) => t.id === where?.id) || null);
  prismaMock.ticket.findFirst.mockImplementation(async ({ where }) => TICKETS.find((t) => where?.nativeNumber && t.nativeNumber === where.nativeNumber && t.origin === where.origin) || null);
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.ticket.update.mockResolvedValue({});
  prismaMock.ticket.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.ticketLink.findFirst.mockResolvedValue(null);
  prismaMock.requester.findUnique.mockResolvedValue({ email: CLIENT });
  prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: ['ourco.example'] });
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue(null);
  holdMock.holdMessage.mockResolvedValue({ id: 31 });
  holdMock.isKnownMessageId.mockResolvedValue(false);
  holdMock.recordSkipped.mockResolvedValue({ id: 77 });
  activityMock.create.mockResolvedValue({});
  mirrorServiceMock.enqueueThreadEntry.mockResolvedValue({});
  fsClient.addNote.mockResolvedValue({ conversation: { id: 4242 } });
});

const created = () => prismaMock.ticketThreadEntry.create.mock.calls.map(([arg]) => arg.data);
const skipped = () => holdMock.recordSkipped.mock.calls.map(([, , reason, opts]) => ({ reason, ...(opts?.decision || {}) }));
const statusWrites = () => prismaMock.ticket.update.mock.calls.filter(([arg]) => arg?.data && 'status' in arg.data);
const expectNothingSent = () => {
  expect(graphMock.sendMailAsMailbox).not.toHaveBeenCalled();
  expect(deliverMock).not.toHaveBeenCalled();
  expect(copyAgentsMock).not.toHaveBeenCalled();
};

describe('the switch', () => {
  test('on when unset; off only when switched off; a failed read is on', async () => {
    expect(await selfSendReplyFilingEnabled(2)).toBe(true);
    settings.set(selfSendFilingKey(2), 'false');
    expect(await selfSendReplyFilingEnabled(2)).toBe(false);
    expect(await selfSendReplyFilingEnabled(3)).toBe(true);
    settingsMock.get.mockRejectedValueOnce(new Error('db down'));
    expect(await selfSendReplyFilingEnabled(3)).toBe(true);
  });

  test('the author is the mailbox: its name, else the name on From, else its address', () => {
    expect(mailboxAuthor(itBox, { fromName: 'Helpdesk' })).toEqual({ name: 'IT Helpdesk', email: IT, address: IT });
    expect(mailboxAuthor(plainBox, { fromName: 'Helpdesk' }).name).toBe('Helpdesk');
    expect(mailboxAuthor(plainBox, {}).name).toBe(IT);
  });
});

describe('intake: mail From the mailbox itself', () => {
  test('proven ours (our header): skipped as before, the proof kept, nothing filed', async () => {
    threadRefs.set('<earlier@client.example>', OPEN_TICKET.id);
    const ack = selfSent({ ticketPulseMail: 'notice', inReplyTo: '<earlier@client.example>' });
    expect(await ingest.processEmail(itBox, ack)).toBe('skipped');
    expect(created()).toEqual([]);
    expect(skipped()).toEqual([{ reason: 'self_send', rule: 'self_send', details: { why: 'our_own_mail', proof: 'header' } }]);
  });

  test('proven ours (a reply entry recorded its Exchange Message-ID, or the send remembered it): skipped, even though it threads', async () => {
    threadRefs.set('<earlier@client.example>', OPEN_TICKET.id);
    const stored = selfSent({ inReplyTo: '<earlier@client.example>' });
    sentEntryIds.add(stored.internetMessageId);
    expect(await ingest.processEmail(itBox, stored)).toBe('skipped');
    const remembered = selfSent({ inReplyTo: '<earlier@client.example>' });
    rememberSentMessageId(remembered.internetMessageId);
    expect(await ingest.processEmail(itBox, remembered)).toBe('skipped');
    expect(created()).toEqual([]);
    expect(skipped().map((s) => s.details.proof)).toEqual(['sent_message_id', 'recently_sent']);
  });

  test('proven ours (an agent reply sent by SendGrid: its wire Message-ID carries the delivery’s x-message-id): skipped', async () => {
    threadRefs.set('<earlier@client.example>', OPEN_TICKET.id);
    prismaMock.notificationDelivery.findFirst.mockImplementation(async ({ where }) => (
      (where?.providerMessageId?.in || []).includes('Xy7Qp2LmN4aBcDeF') ? { id: 3 } : null));
    const viaSendgrid = selfSent({ internetMessageId: '<Xy7Qp2LmN4aBcDeF@geopod-ismtpd-3>', inReplyTo: '<earlier@client.example>' });
    expect(await ingest.processEmail(itBox, viaSendgrid)).toBe('skipped');
    expect(created()).toEqual([]);
    expect(skipped()[0].details).toEqual({ why: 'our_own_mail', proof: 'sent_message_id' });
  });

  test('not proven, threaded by In-Reply-To: the team’s public reply, nothing sent, no reply_received, no reopen', async () => {
    threadRefs.set('<question@client.example>', OPEN_TICKET.id);
    const reply = selfSent({ inReplyTo: '<question@client.example>', references: '<question@client.example>' });
    expect(await ingest.processEmail(itBox, reply)).toBe('reply');
    const [entry] = created();
    expect(entry).toMatchObject({
      ticketId: OPEN_TICKET.id,
      actorName: 'IT Helpdesk',
      actorEmail: IT,
      authorType: 'agent',
      incoming: false,
      isPrivate: false,
      visibility: 'public',
      eventType: 'reply',
      emailMessageId: reply.internetMessageId,
      rawPayload: expect.objectContaining({
        deliveryState: 'external',
        teamMailbox: { address: IT, name: 'IT Helpdesk', sentFrom: 'outlook' },
        agentIntake: expect.objectContaining({ kind: 'team_mailbox_reply', technicianId: null }),
      }),
    });
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    expect(statusWrites()).toEqual([]);
    expectNothingSent();
    expect(holdMock.recordSkipped).not.toHaveBeenCalled();
    // First response, only while empty.
    expect(prismaMock.ticket.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: OPEN_TICKET.id, firstPublicAgentReplyAt: null }, data: { firstPublicAgentReplyAt: reply.receivedAt },
    }));
    // TP-born: the FreshService copy gets it through the mirror queue (a public note, as for an agent reply).
    expect(mirrorServiceMock.enqueueThreadEntry).toHaveBeenCalledWith(2, OPEN_TICKET.id, filed.get(reply.internetMessageId).id);
    expect(activityMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'agent_reply', details: expect.objectContaining({ teamMailbox: IT, deliveryState: 'external' }),
    }));
  });

  test('a closed ticket stays closed', async () => {
    threadRefs.set('<thanks@client.example>', CLOSED_TICKET.id);
    expect(await ingest.processEmail(itBox, selfSent({ inReplyTo: '<thanks@client.example>' }))).toBe('reply');
    expect(created()[0]).toMatchObject({ ticketId: CLOSED_TICKET.id, authorType: 'agent' });
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    expect(statusWrites()).toEqual([]);
  });

  test('threaded by a TP-n reference in the subject: an entry', async () => {
    expect(await ingest.processEmail(itBox, selfSent({ subject: 'RE: Laptop will not start [TP-3101]' }))).toBe('reply');
    expect(created()[0]).toMatchObject({ ticketId: OPEN_TICKET.id, authorType: 'agent' });
  });

  test('threaded by our plus-address: an entry', async () => {
    expect(await ingest.processEmail(itBox, selfSent({ subject: 'Your laptop', cc: ['it+tp3101@ourco.example'] }))).toBe('reply');
    expect(created()[0]).toMatchObject({ ticketId: OPEN_TICKET.id });
  });

  test('not proven and naming no ticket: skipped as before, never a ticket, never matched by subject or sender', async () => {
    // The ticket's own subject, and a client with an open ticket: neither is a reference.
    prismaMock.ticket.findMany.mockResolvedValue([OPEN_TICKET]);
    const loose = selfSent({ subject: 'Laptop will not start' });
    expect(await ingest.processEmail(itBox, loose)).toBe('skipped');
    expect(created()).toEqual([]);
    expect(ticketServiceMock.createTicket).not.toHaveBeenCalled();
    expect(holdMock.holdMessage).not.toHaveBeenCalled();
    expect(skipped()).toEqual([{ reason: 'self_send', rule: 'self_send', details: { why: 'no_ticket_reference' } }]);
  });

  test('a standard mailbox: the reply is filed the same way; unthreaded mail is skipped, with a row so it is never filed later', async () => {
    threadRefs.set('<question@client.example>', OPEN_TICKET.id);
    expect(await ingest.processEmail(plainBox, selfSent({ inReplyTo: '<question@client.example>' }))).toBe('reply');
    expect(created()[0]).toMatchObject({ actorName: 'IT Helpdesk' }); // the name Outlook put on From
    expect(await ingest.processEmail(plainBox, selfSent({ subject: 'Note to self' }))).toBe('skipped');
    expect(skipped()).toEqual([{ reason: 'self_send', rule: 'self_send', details: { why: 'no_ticket_reference' } }]);
  });

  test.each([
    ['an Outlook recall notice', { subject: 'Recall: Laptop will not start' }, 'recall_notice'],
    ['an automatic reply', { subject: 'Automatic reply: Laptop will not start' }, 'automatic_mail'],
    ['Auto-Submitted: auto-replied', { autoSubmitted: 'auto-replied' }, 'automatic_mail'],
    ['Precedence: bulk', { precedence: 'bulk' }, 'automatic_mail'],
    ['Precedence: list', { precedence: 'list' }, 'automatic_mail'],
  ])('%s that threads: skipped, never filed', async (_label, over, why) => {
    threadRefs.set('<question@client.example>', OPEN_TICKET.id);
    expect(await ingest.processEmail(itBox, selfSent({ inReplyTo: '<question@client.example>', ...over }))).toBe('skipped');
    expect(created()).toEqual([]);
    expect(skipped()[0]).toMatchObject({ reason: 'self_send', details: expect.objectContaining({ why }) });
  });

  test('a meeting invite from the mailbox that threads: skipped', async () => {
    threadRefs.set('<question@client.example>', OPEN_TICKET.id);
    const invite = selfSent({ subject: 'Laptop handover', inReplyTo: '<question@client.example>', meetingMessageType: 'meetingRequest' });
    expect(await ingest.processEmail(itBox, invite)).toBe('skipped');
    expect(created()).toEqual([]);
    expect(skipped()[0].details.why).toBe('meeting_invite');
  });

  test('a mail that already has a skipped or held row (a restart, a read/unread flip): never filed later, no second row', async () => {
    threadRefs.set('<question@client.example>', OPEN_TICKET.id);
    prismaMock.mailboxHeldMessage.findFirst.mockResolvedValue({ id: 41 });
    const again = selfSent({ inReplyTo: '<question@client.example>' });
    expect(await ingest.processEmail(itBox, again)).toBe('skipped');
    expect(created()).toEqual([]);
    expect(holdMock.recordSkipped).not.toHaveBeenCalled();
    expect(prismaMock.mailboxHeldMessage.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { internetMessageId: again.internetMessageId, OR: [{ connectionId: 9 }, { workspaceId: 2 }] },
    }));
  });

  test('"send on behalf of": the mailbox stays the sender, the person is named on the label', async () => {
    threadRefs.set('<question@client.example>', OPEN_TICKET.id);
    const onBehalf = selfSent({ sender: 'pat.example@ourco.example', senderName: 'Pat Example', inReplyTo: '<question@client.example>' });
    expect(await ingest.processEmail(itBox, onBehalf)).toBe('reply');
    expect(created()[0]).toMatchObject({
      actorEmail: IT, actorName: 'IT Helpdesk',
      rawPayload: expect.objectContaining({ teamMailbox: expect.objectContaining({ writer: { email: 'pat.example@ourco.example', name: 'Pat Example' } }) }),
    });
  });

  test('sent to someone on the ticket’s "Also for" but not the requester: public', async () => {
    const withCc = { ...OPEN_TICKET, id: 883, ccEmails: ['lee.manager@client.example'] };
    TICKETS.push(withCc);
    try {
      threadRefs.set('<cc-question@client.example>', withCc.id);
      const reply = selfSent({ to: ['lee.manager@client.example'], cc: [IT], inReplyTo: '<cc-question@client.example>' });
      expect(await ingest.processEmail(itBox, reply)).toBe('reply');
      expect(created()[0]).toMatchObject({ isPrivate: false, visibility: 'public' });
      expect(created()[0].rawPayload.teamMailbox.notToRequester).toBeUndefined();
    } finally {
      TICKETS.pop();
    }
  });

  test('the early 24 Nov proof branch keeps the proof on its skipped row too', async () => {
    const fromOther = selfSent({ from: OTHER, fromName: 'Facilities', sender: OTHER, ticketPulseMail: 'workflow' });
    expect(await ingest.processEmail(itBox, fromOther)).toBe('skipped');
    expect(skipped()).toEqual([{ reason: 'self_send', rule: 'self_send', details: { why: 'our_own_mail', proof: 'header' } }]);
  });

  test('the same Message-ID delivered twice: one entry', async () => {
    threadRefs.set('<question@client.example>', OPEN_TICKET.id);
    const reply = selfSent({ inReplyTo: '<question@client.example>' });
    expect(await ingest.processEmail(itBox, reply)).toBe('reply');
    expect(await ingest.processEmail(itBox, { ...reply, id: 'msg-again' })).toBe('skipped');
    expect(created()).toHaveLength(1);
    expect(holdMock.recordSkipped).not.toHaveBeenCalled();
  });

  test('switch off: skipped exactly as before', async () => {
    settings.set(selfSendFilingKey(2), 'false');
    threadRefs.set('<question@client.example>', OPEN_TICKET.id);
    expect(await ingest.processEmail(itBox, selfSent({ inReplyTo: '<question@client.example>' }))).toBe('skipped');
    expect(created()).toEqual([]);
    expect(skipped()).toEqual([{ reason: 'self_send' }]);
    expect(prismaMock.ticket.updateMany).not.toHaveBeenCalled();
  });

  test('FreshService-born ticket: FreshService gets a private note "Reply sent from … in Outlook", never a public reply', async () => {
    threadRefs.set('<fs-question@client.example>', FS_TICKET.id);
    expect(await ingest.processEmail(itBox, selfSent({ inReplyTo: '<fs-question@client.example>' }))).toBe('reply');
    expect(fsClient.addNote).toHaveBeenCalledTimes(1);
    const [fsId, body, opts] = fsClient.addNote.mock.calls[0];
    expect(fsId).toBe(5001);
    expect(body).toContain(`Reply sent from ${IT} in Outlook`);
    expect(opts).toMatchObject({ isPrivate: true, incoming: false });
    expect(opts.userId).toBeUndefined();
    expect(mirrorServiceMock.enqueueThreadEntry).not.toHaveBeenCalled();
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    expectNothingSent();
  });

  test('sent to a colleague only (not the requester): filed for the team, private, not a first response', async () => {
    threadRefs.set('<question@client.example>', OPEN_TICKET.id);
    const internal = selfSent({ to: ['pat.colleague@ourco.example'], cc: [IT], inReplyTo: '<question@client.example>' });
    expect(await ingest.processEmail(itBox, internal)).toBe('reply');
    expect(created()[0]).toMatchObject({
      isPrivate: true, visibility: 'private', authorType: 'agent', incoming: false,
      rawPayload: expect.objectContaining({ teamMailbox: expect.objectContaining({ notToRequester: true }) }),
    });
    expect(prismaMock.ticket.updateMany).not.toHaveBeenCalled();
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    expectNothingSent();
  });

  test('an answer to an approval question (+ap key) is never filed as a reply: skipped as before', async () => {
    apKeyMock.mockReturnValueOnce('k7Q2');
    const answer = selfSent({ subject: 'RE: Approval needed [TP-3101]', to: ['it+apk7Q2@ourco.example'] });
    expect(await ingest.processEmail(itBox, answer)).toBe('skipped');
    expect(created()).toEqual([]);
    expect(skipped()).toEqual([{ reason: 'self_send', rule: 'self_send', details: { why: 'approval_answer' } }]);
  });

  test('mail From another of our mailboxes keeps the 24 Nov rules (this change is for the mailbox itself only)', async () => {
    threadRefs.set('<question@client.example>', OPEN_TICKET.id);
    const fromOther = selfSent({ from: OTHER, fromName: 'Facilities', sender: OTHER, inReplyTo: '<question@client.example>' });
    expect(await ingest.processEmail(itBox, fromOther)).toBe('reply');
    expect(created()[0]).toMatchObject({ authorType: 'requester', actorEmail: OTHER });
    expect(created()[0].rawPayload?.teamMailbox).toBeUndefined();
  });
});

describe('the re-check preview applies the live checks', () => {
  test('an approval answer, a deleted ticket and a mail with a row already: what the live path would do; nothing written', async () => {
    const DELETED = { ...OPEN_TICKET, id: 884, status: 'Deleted' };
    TICKETS.push(DELETED);
    try {
      threadRefs.set('<question@client.example>', OPEN_TICKET.id);
      threadRefs.set('<gone@client.example>', DELETED.id);
      const answer = selfSent({ subject: 'RE: Approval needed [TP-3101]', to: ['it+apk7Q2@ourco.example'] });
      const gone = selfSent({ inReplyTo: '<gone@client.example>' });
      const rowed = selfSent({ inReplyTo: '<question@client.example>' });
      const fresh = selfSent({ inReplyTo: '<question@client.example>' });
      apKeyMock.mockImplementation((email) => (email === answer ? 'k7Q2' : null));
      prismaMock.mailboxHeldMessage.findFirst.mockImplementation(async ({ where }) => (where.internetMessageId === rowed.internetMessageId ? { id: 41 } : null));
      graphMock.getInboxMessagesForIngest.mockResolvedValue([answer, gone, rowed, fresh]);
      const res = await ingest.recheckInbox(itBox, { since: '2026-11-28T00:00:00Z', dryRun: true });
      expect(res.results.map((r) => [r.outcome, r.why || r.via || null])).toEqual([
        ['skipped', 'approval_answer'], ['skipped', 'ticket_deleted'], ['already_ingested', null], ['reply', 'threading_headers'],
      ]);
      expect(created()).toEqual([]);
      expect(holdMock.recordSkipped).not.toHaveBeenCalled();
    } finally {
      TICKETS.pop();
      apKeyMock.mockImplementation(() => null);
    }
  });
});

describe('Mail review → Skipped, in bulk: a fixed number of queries whatever the number of rows', () => {
  const own = [IT, OTHER];
  test('provenOwnMany: three queries for 40 rows, the same answers as one by one', async () => {
    prismaMock.notificationDelivery.findMany.mockImplementation(async ({ where }) => (where.messageId
      ? (where.messageId.in.includes('<sent-3@ourco.example>') ? [{ messageId: '<sent-3@ourco.example>' }] : [])
      : (where.providerMessageId.in.includes('Xy7Qp2LmN4aBcDeF') ? [{ providerMessageId: 'Xy7Qp2LmN4aBcDeF' }] : [])));
    prismaMock.ticketThreadEntry.findMany.mockImplementation(async ({ where }) => (where.emailMessageId.in.includes('<sent-5@ourco.example>') ? [{ emailMessageId: '<sent-5@ourco.example>' }] : []));
    const items = Array.from({ length: 40 }, (_, n) => ({ key: n, own, email: selfSent({ internetMessageId: `<sent-${n}@ourco.example>` }) }));
    items.push({ key: 'hdr', own, email: selfSent({ ticketPulseMail: 'notice' }) });
    items.push({ key: 'sg', own, email: selfSent({ internetMessageId: '<Xy7Qp2LmN4aBcDeF@geopod-ismtpd-3>' }) });
    items.push({ key: 'client', own, email: selfSent({ from: CLIENT, internetMessageId: '<sent-3@client.example>' }) });
    const proofs = await ingest.provenOwnMany(items);
    expect(prismaMock.notificationDelivery.findMany).toHaveBeenCalledTimes(2);
    expect(prismaMock.ticketThreadEntry.findMany).toHaveBeenCalledTimes(1);
    expect(Object.fromEntries(proofs)).toEqual({ 3: 'sent_message_id', 5: 'sent_message_id', hdr: 'header', sg: 'sent_message_id' });
  });

  test('strictTicketsForMany: at most four queries, the ladder’s order kept', async () => {
    prismaMock.ticketThreadEntry.findMany.mockResolvedValue([{ id: 7, emailMessageId: '<question@client.example>', ticketId: OPEN_TICKET.id }]);
    prismaMock.notificationDelivery.findMany.mockResolvedValue([{ id: 8, messageId: '<ack@ourco.example>', providerMessageId: null, ticketId: CLOSED_TICKET.id }]);
    prismaMock.ticket.findMany.mockImplementation(async ({ where }) => (where.nativeNumber ? [{ id: OPEN_TICKET.id, nativeNumber: 3101 }] : []));
    const items = [
      { key: 'thread', email: selfSent({ inReplyTo: '<question@client.example>', subject: 'RE: x [TP-3101]' }), mailboxAddress: IT },
      { key: 'delivery', email: selfSent({ inReplyTo: '<ack@ourco.example>' }), mailboxAddress: IT },
      { key: 'plus', email: selfSent({ subject: 'x', cc: ['it+tp3101@ourco.example'] }), mailboxAddress: IT },
      { key: 'subject', email: selfSent({ subject: 'RE: x [TP-3101]' }), mailboxAddress: IT },
      { key: 'none', email: selfSent({ subject: 'Laptop will not start' }), mailboxAddress: IT },
      ...Array.from({ length: 30 }, (_, n) => ({ key: `n${n}`, email: selfSent({ inReplyTo: `<other-${n}@client.example>` }), mailboxAddress: IT })),
    ];
    const hints = await ingest.strictTicketsForMany(2, items);
    const calls = prismaMock.ticketThreadEntry.findMany.mock.calls.length + prismaMock.notificationDelivery.findMany.mock.calls.length + prismaMock.ticket.findMany.mock.calls.length;
    expect(calls).toBeLessThanOrEqual(4);
    expect(hints.get('thread')).toEqual({ ticketId: OPEN_TICKET.id, via: 'threading_headers' });
    expect(hints.get('delivery')).toEqual({ ticketId: CLOSED_TICKET.id, via: 'notification_delivery' });
    expect(hints.get('plus')).toEqual({ ticketId: OPEN_TICKET.id, via: 'plus_address' });
    expect(hints.get('subject')).toEqual({ ticketId: OPEN_TICKET.id, via: 'tp_ref' });
    expect(hints.has('none')).toBe(false);
  });
});

describe('matchEmailToTicket strict', () => {
  test('stops after the reference rungs: no FreshService number, no sender recency, no subject words', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue(OPEN_TICKET); // what a loose rung would find
    const email = selfSent({ subject: 'RE: [#5001] Laptop will not start', from: CLIENT });
    const hit = await ingest.matchEmailToTicket(2, email, IT, { strict: true });
    expect(hit).toBeNull();
  });
});
