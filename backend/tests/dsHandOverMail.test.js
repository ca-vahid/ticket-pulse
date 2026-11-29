/**
 * Hand over to another team (DS hand-over, Nov 2026): mail to and from a
 * partner team — the address of an enabled hand-over row in Team forwards.
 *   1. Sending: no workflow e-mail goes to a partner address that is the
 *      requester (or on the ticket's requester side), and no acknowledgement
 *      ("Ticket received", "Requester replied") goes to it at all. Recorded as
 *      skipped, reason partner_team. A deliberate notice to the team, and
 *      everybody else, still go out.
 *   2. Intake: the partner's reply on a ticket handed over to a team is an
 *      internal note "Reply from <team>": no "Requester replied", so no
 *      reopen. On a ticket never handed over it is a reply like anyone's. New
 *      (non-reply) mail from the partner is still a ticket.
 * Invented addresses only (ourco.example, solutions.example).
 */
import { jest } from '@jest/globals';

const prismaMock = {
  mailboxConnection: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  ticketThreadEntry: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
  approvalMessage: { findFirst: jest.fn() },
  ticket: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  ticketLink: { findFirst: jest.fn() },
  requester: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  notificationDelivery: { findFirst: jest.fn(), update: jest.fn() },
  notificationWorkflowRun: { findUnique: jest.fn() },
  workspace: { findUnique: jest.fn() },
  teamForward: { findMany: jest.fn() },
};
const settings = new Map();
const settingsMock = {
  get: jest.fn(async (key) => (settings.has(key) ? settings.get(key) : null)),
  set: jest.fn(async (key, value) => { settings.set(key, String(value)); }),
  delete: jest.fn(async (key) => settings.delete(key)),
};
const holdMock = { holdMessage: jest.fn(), isKnownMessageId: jest.fn(), recordSkipped: jest.fn() };
const graphMock = { isConfigured: jest.fn(() => true), getInboxMessagesForIngest: jest.fn(), getMessageAttachments: jest.fn(async () => ({ files: [], skipped: [] })) };
const ticketServiceMock = { createTicket: jest.fn() };
const mirrorServiceMock = { enqueueThreadEntry: jest.fn(), enqueueFieldSync: jest.fn(), getInteractiveClient: jest.fn(async () => null) };
const activityMock = { create: jest.fn() };
const lifecycleMock = { emitTicketEvent: jest.fn(async () => ({ status: 'ok' })) };
const statusMock = {
  resolveBaseStatus: jest.fn(async (_ws, name) => (/closed/i.test(name) ? 'Closed' : /resolved/i.test(name) ? 'Resolved' : 'Open')),
  statusNamesForBase: jest.fn(async () => ['Open', 'Pending']),
};
const approvalMock = { answer: jest.fn(), plusAddressApprovalKey: jest.fn(() => null) };
const deliverMock = jest.fn();

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsMock }));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLinkService.js', () => ({ default: { link: jest.fn() } }));
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({ default: { isConfigured: () => false, upload: jest.fn(), buffersForThreadEntry: jest.fn(async () => []) } }));
jest.unstable_mockModule('../src/services/approvalConversationService.js', () => ({
  default: { answer: (...args) => approvalMock.answer(...args) },
  plusAddressApprovalKey: (...args) => approvalMock.plusAddressApprovalKey(...args),
}));
jest.unstable_mockModule('../src/services/fsHelpdeskAddressService.js', () => ({
  fsHelpdeskAddresses: jest.fn(async () => new Set()), isFreshserviceTenantAddress: () => false, freshserviceWillIngest: async () => false,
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
jest.unstable_mockModule('../src/services/mailboxHoldService.js', () => ({ default: holdMock }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => ({ deliverTransactionalEmail: deliverMock }));
jest.unstable_mockModule('../src/services/workspaceEmailIdentityService.js', () => ({ resolveFromName: jest.fn(async () => 'IT Help') }));
jest.unstable_mockModule('../src/services/twilioNotificationService.js', () => ({ placeVoiceCall: jest.fn(), sendSms: jest.fn(), sendWhatsApp: jest.fn() }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { default: ingest } = await import('../src/services/mailboxIngestService.js');
const { processDelivery, partnerSplitForDelivery } = await import('../src/services/notificationDeliveryService.js');
const { invalidateOwnMailboxCache } = await import('../src/services/originalRecipientsService.js');
const { invalidateAliasCache } = await import('../src/services/mailboxAliasService.js');
const { invalidateMachineSenderCache } = await import('../src/services/machineSenderService.js');
const { invalidateObserverCache } = await import('../src/services/workflowMailObserverService.js');
const { default: teamForwardService } = await import('../src/services/teamForwardService.js');

const IT = 'it@ourco.example';
const PARTNER = 'helpdesk@solutions.example';
const REQUESTER = 'rita.requester@ourco.example';
const itBox = { id: 9, workspaceId: 1, address: IT, intakeProfile: 'helpdesk', newTicketPolicy: 'create', agentCcIntake: true };
const TEAM_ROW = { id: 3, label: 'Example Solutions Team', email: PARTNER };

const HANDED_OVER = {
  id: 880, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 3101, subject: 'Power app form fails', status: 'Closed',
  ccEmails: [], requesterId: 5, handedOverTo: 'Example Solutions Team', mirrorState: 'mirrored',
};

let seq = 0;
const mail = (over = {}) => {
  seq += 1;
  return {
    id: `msg-${seq}`, subject: 'RE: FW: Power app form fails [TP-3101]', from: PARTNER, fromName: 'Solutions Help Desk', to: [IT], cc: [],
    receivedAt: new Date(), bodyHtml: null, bodyText: 'Received. Your reference is SOL-4411.', bodyPreview: 'Received.',
    internetMessageId: `<m-${seq}@solutions.example>`, inReplyTo: null, references: null, ...over,
  };
};
const delivery = (over = {}) => ({
  id: 701, workspaceId: 1, ticketId: 880, channel: 'email', workflowRunId: 91, recipient: PARTNER,
  toRecipients: [PARTNER], ccRecipients: [], bccRecipients: [], subject: 'Ticket received [TP-3101]',
  htmlBody: '<p>We received your request.</p>', textBody: 'We received your request.', payload: { node: 'send' }, ...over,
});
const lastEntry = () => prismaMock.ticketThreadEntry.create.mock.calls.at(-1)[0].data;
const updateData = () => prismaMock.notificationDelivery.update.mock.calls[0][0].data;

beforeEach(() => {
  jest.clearAllMocks();
  settings.clear();
  invalidateOwnMailboxCache();
  invalidateAliasCache();
  invalidateMachineSenderCache();
  invalidateObserverCache();
  teamForwardService.resetPartnerCache();
  ingest._heldMessageIds?.clear?.();
  prismaMock.teamForward.findMany.mockResolvedValue([{ ...TEAM_ROW }]);
  prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 9, workspaceId: 1, address: IT }]);
  prismaMock.mailboxConnection.findFirst.mockResolvedValue(null);
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
  prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9001, ...data }));
  prismaMock.ticketThreadEntry.update.mockResolvedValue({});
  prismaMock.notificationDelivery.findFirst.mockResolvedValue(null);
  prismaMock.notificationDelivery.update.mockResolvedValue({});
  prismaMock.approvalMessage.findFirst.mockResolvedValue(null);
  prismaMock.ticket.findFirst.mockResolvedValue(null);
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.ticket.findUnique.mockResolvedValue({ ...HANDED_OVER, requester: { email: REQUESTER } });
  prismaMock.ticket.update.mockResolvedValue({});
  prismaMock.ticket.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.ticketLink.findFirst.mockResolvedValue(null);
  prismaMock.requester.findUnique.mockResolvedValue({ email: REQUESTER });
  prismaMock.workspace.findUnique.mockResolvedValue({ internalDomains: ['ourco.example'] });
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.notificationWorkflowRun.findUnique.mockResolvedValue({ workflowId: 16100, eventType: 'ticket.created' });
  holdMock.holdMessage.mockResolvedValue({ id: 31 });
  holdMock.isKnownMessageId.mockResolvedValue(false);
  holdMock.recordSkipped.mockResolvedValue({ id: 77 });
  activityMock.create.mockResolvedValue({});
  mirrorServiceMock.enqueueThreadEntry.mockResolvedValue({});
  ticketServiceMock.createTicket.mockImplementation(async () => ({ id: 700 + seq, displayRef: `TP-${3000 + seq}`, workspaceId: 1 }));
  deliverMock.mockResolvedValue({ provider: 'msgraph', providerMessageId: '<tp-1@ourco.example>', messageId: '<tp-1@ourco.example>', via: 'msgraph', from: IT });
});

describe('1. sending: no workflow e-mail to a partner team as the requester or the sender', () => {
  test('"Ticket received" to the partner (it is the requester): not sent, skipped, reason partner_team', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...HANDED_OVER, status: 'Open', handedOverTo: null, requester: { email: PARTNER } });
    const res = await processDelivery(delivery());
    expect(res).toMatchObject({ success: true, skipped: 'partner_team' });
    expect(deliverMock).not.toHaveBeenCalled();
    expect(updateData()).toMatchObject({
      status: 'skipped',
      payload: expect.objectContaining({ skippedReason: 'partner_team', partnerRemoved: [{ address: PARTNER, field: 'to', team: 'Example Solutions Team' }] }),
    });
  });

  test('an acknowledgement of a reply ("Requester replied") never goes to the partner, requester side or not', async () => {
    prismaMock.notificationWorkflowRun.findUnique.mockResolvedValue({ workflowId: 16200, eventType: 'ticket.reply_received' });
    const res = await processDelivery(delivery());
    expect(res.skipped).toBe('partner_team');
    expect(deliverMock).not.toHaveBeenCalled();
  });

  test('the real requester still gets the notice; the partner comes off Cc', async () => {
    const res = await processDelivery(delivery({ recipient: REQUESTER, toRecipients: [REQUESTER], ccRecipients: [PARTNER] }));
    expect(res.skipped).toBeUndefined();
    expect(deliverMock).toHaveBeenCalledTimes(1);
    expect(deliverMock.mock.calls[0][0]).toMatchObject({ to: [REQUESTER], cc: [] });
    expect(updateData()).toMatchObject({ status: 'sent', payload: expect.objectContaining({ partnerRemoved: [{ address: PARTNER, field: 'cc', team: 'Example Solutions Team' }] }) });
  });

  test('a workflow that names the team on purpose (not the requester, not an acknowledgement) still reaches it', async () => {
    prismaMock.notificationWorkflowRun.findUnique.mockResolvedValue({ workflowId: 16300, eventType: 'ticket.status_changed' });
    const res = await processDelivery(delivery({ subject: 'Status update for the team' }));
    expect(res.skipped).toBeUndefined();
    expect(deliverMock.mock.calls[0][0].to).toEqual([PARTNER]);
  });

  test('a hand-over row switched off (or not a hand-over row) is not a partner: nothing is taken off', async () => {
    prismaMock.teamForward.findMany.mockResolvedValue([]);
    const split = await partnerSplitForDelivery(delivery(), [PARTNER], [], []);
    expect(split).toEqual({ to: [PARTNER], cc: [], bcc: [], removed: [] });
    // Enabled hand-over rows only are asked for.
    expect(prismaMock.teamForward.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { workspaceId: 1, enabled: true, handoverEnabled: true, email: { not: null } },
    }));
  });

  test('a failed partner read takes nothing off (and the mail goes)', async () => {
    prismaMock.teamForward.findMany.mockRejectedValue(new Error('db down'));
    const res = await processDelivery(delivery({ recipient: REQUESTER, toRecipients: [REQUESTER] }));
    expect(res.skipped).toBeUndefined();
    expect(deliverMock).toHaveBeenCalledTimes(1);
  });
});

describe('2. intake: the partner team\'s mail', () => {
  test('its reply on a handed-over ticket is an internal note "Reply from <team>"; no "Requester replied", so no reopen', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail(), 'threading_headers', {});
    const e = lastEntry();
    expect(e).toMatchObject({ isPrivate: true, visibility: 'private', incoming: true, title: 'Reply from Example Solutions Team', eventType: 'reply' });
    expect(e.rawPayload).toMatchObject({ keepClosed: true, partnerReply: { teamForwardId: 3, teamLabel: 'Example Solutions Team', from: PARTNER } });
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    // The FreshService copy is queued as a note (keepClosed), never as an incoming reply.
    expect(mirrorServiceMock.enqueueThreadEntry).toHaveBeenCalledWith(1, 880, 9001);
    expect(activityMock.create).toHaveBeenCalledWith(expect.objectContaining({
      details: expect.objectContaining({ keptClosed: true, partnerReply: { teamForwardId: 3, teamLabel: 'Example Solutions Team' } }),
    }));
  });

  test('on a closed ticket never handed over (the team\'s own request) its reply is a requester reply like anyone\'s', async () => {
    // The team asked IT for something, it was resolved, the team writes "still broken".
    prismaMock.requester.findUnique.mockResolvedValue({ email: PARTNER });
    await ingest.ingestReply(itBox, { ...HANDED_OVER, handedOverTo: null }, mail({ bodyText: 'Still broken.' }), 'subject_ref', {});
    expect(lastEntry()).toMatchObject({ isPrivate: false, visibility: 'public' });
    expect(lastEntry().rawPayload?.partnerReply).toBeUndefined();
    expect(lifecycleMock.emitTicketEvent).toHaveBeenCalledWith('ticket.reply_received', 880, expect.anything());
  });

  test('a partner reply on an open ticket that was never handed over is a reply as before', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER, status: 'Open', handedOverTo: null }, mail(), 'threading_headers', {});
    expect(lastEntry()).toMatchObject({ isPrivate: false, visibility: 'public' });
    expect(lifecycleMock.emitTicketEvent).toHaveBeenCalledWith('ticket.reply_received', 880, expect.anything());
  });

  test('the requester replying on the handed-over ticket is unchanged: "Requester replied" fires', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail({ from: REQUESTER, fromName: 'Rita Requester' }), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(false);
    expect(lifecycleMock.emitTicketEvent).toHaveBeenCalledWith('ticket.reply_received', 880, expect.anything());
  });

  test('new mail (not a reply) from the partner is still a ticket for it', async () => {
    const fresh = mail({ subject: 'New request from the solutions team', bodyText: 'Please reset the shared printer.' });
    expect(await ingest.processEmail(itBox, fresh)).toBe('created');
    expect(ticketServiceMock.createTicket.mock.calls[0][1]).toMatchObject({ requesterEmail: PARTNER });
  });
});
