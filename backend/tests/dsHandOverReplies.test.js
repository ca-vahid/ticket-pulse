/**
 * Hand over to another team, follow-ups (DS hand-over, Nov 2026).
 *   1. A partner team's reply on a handed-over ticket is still an internal
 *      note (no reopen, no "Requester replied"), and a PERSON's reply also
 *      e-mails the agent who handed it over. Automatic mail (auto-replies,
 *      Auto-Submitted, Precedence bulk, the machine-sender list, the other help
 *      desk's own acknowledgement) is filed without the e-mail. Once per
 *      Message-ID; a reply to the notice goes to the hander, not the ticket.
 *   2. A partner team forwarding someone's request to the mailbox as NEW mail
 *      is filed for that person, like an agent's forward, with the team as the
 *      forwarder. Without an explicit forward signal (the team's help desk
 *      quoting our hand-over in its own notice), automatic, unparseable, for
 *      one of our mailboxes, a machine sender, an outsider, or the requester of
 *      a ticket handed over to that team: today's behaviour.
 * Invented names and addresses only (ourco.example, solutions.example).
 */
import { jest } from '@jest/globals';

const prismaMock = {
  mailboxConnection: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  ticketThreadEntry: { findFirst: jest.fn(), create: jest.fn(), update: jest.fn() },
  approvalMessage: { findFirst: jest.fn() },
  ticket: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  ticketLink: { findFirst: jest.fn() },
  ticketActivity: { findFirst: jest.fn() },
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
const sendMock = jest.fn();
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
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => ({ sendTransactionalEmail: sendMock, deliverTransactionalEmail: deliverMock }));
jest.unstable_mockModule('../src/services/workspaceEmailIdentityService.js', () => ({ resolveFromName: jest.fn(async () => 'IT Help') }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { default: ingest, isForwardMail } = await import('../src/services/mailboxIngestService.js');
const { invalidateOwnMailboxCache } = await import('../src/services/originalRecipientsService.js');
const { invalidateAliasCache } = await import('../src/services/mailboxAliasService.js');
const { invalidateMachineSenderCache, machineSenderSettingKey } = await import('../src/services/machineSenderService.js');
const { invalidateObserverCache } = await import('../src/services/workflowMailObserverService.js');
const { default: teamForwardService } = await import('../src/services/teamForwardService.js');
const { looksLikeHelpdeskAck, ackSubjectWords, ACK_MAX_CHARS } = await import('../src/utils/helpdeskAck.js');
const { replyExcerpt, renderHandOverReplyNotice } = await import('../src/services/handOverReplyNoticeService.js');
const { classifyIntake } = await import('../src/services/agentIntakeService.js');

const IT = 'it@ourco.example';
const OTHER_BOX = 'payables@ourco.example';
const PARTNER = 'helpdesk@solutions.example';
const REQUESTER = 'rita.requester@ourco.example';
const HANDER = 'ada.agent@ourco.example';
const FORMER = 'former.agent@ourco.example';
const itBox = { id: 9, workspaceId: 1, address: IT, intakeProfile: 'helpdesk', newTicketPolicy: 'create', agentCcIntake: true };
const TEAM_ROW = { id: 3, label: 'Example Solutions Team', email: PARTNER };
const TECHS = [
  { id: 7, workspaceId: 1, name: 'Ada Agent', email: HANDER, isActive: true },
  { id: 8, workspaceId: 1, name: 'Former Agent', email: FORMER, isActive: false },
];

const HANDED_OVER = {
  id: 880, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 3101, subject: 'Power app form fails', status: 'Closed',
  ccEmails: [], requesterId: 5, handedOverTo: 'Example Solutions Team', handedOverBy: HANDER, mirrorState: 'mirrored',
};
const HUMAN_REPLY = 'Hi, this one is not ours. The form fails because the network share is offline, which IT looks after.\n\nCould you take it back? Thanks, Sol';
const REAL_ACK = 'We have received your request. Your ticket number is SOL-4411.';

let seq = 0;
const mail = (over = {}) => {
  seq += 1;
  return {
    id: `msg-${seq}`, subject: 'RE: FW: Power app form fails [TP-3101]', from: PARTNER, fromName: 'Solutions Help Desk', to: [IT], cc: [],
    receivedAt: new Date(), bodyHtml: null, bodyText: HUMAN_REPLY, bodyPreview: HUMAN_REPLY.slice(0, 100),
    internetMessageId: `<m-${seq}@solutions.example>`, inReplyTo: null, references: null, ...over,
  };
};
const lastEntry = () => prismaMock.ticketThreadEntry.create.mock.calls.at(-1)[0].data;
const entries = () => prismaMock.ticketThreadEntry.create.mock.calls.map(([{ data }]) => data);
// The activity rows written in this test, and a findFirst that reads them back (JSON path filter).
let activityRows = [];
const noticeRows = () => activityRows.filter((row) => row.activityType === 'alert_sent');
const handerLookups = () => prismaMock.technician.findFirst.mock.calls.map(([q]) => q.where)
  .filter((w) => w?.email?.equals === HANDER || w?.email?.equals === FORMER);

beforeEach(() => {
  jest.clearAllMocks();
  settings.clear();
  activityRows = [];
  invalidateOwnMailboxCache();
  invalidateAliasCache();
  invalidateMachineSenderCache();
  invalidateObserverCache();
  teamForwardService.resetPartnerCache();
  ingest._heldMessageIds?.clear?.();
  prismaMock.teamForward.findMany.mockResolvedValue([{ ...TEAM_ROW }]);
  prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 9, workspaceId: 1, address: IT }, { id: 10, workspaceId: 2, address: OTHER_BOX }]);
  prismaMock.mailboxConnection.findFirst.mockResolvedValue(null);
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
  prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9001, ...data }));
  prismaMock.ticketThreadEntry.update.mockResolvedValue({});
  activityMock.create.mockImplementation(async (row) => { activityRows.push(row); return { id: activityRows.length, ...row }; });
  prismaMock.ticketActivity.findFirst.mockImplementation(async ({ where } = {}) => {
    const path = where?.details?.path?.[0];
    const hit = activityRows.find((r) => r.ticketId === where?.ticketId && r.activityType === where?.activityType
      && path && r.details?.[path] === where.details.equals);
    return hit ? { id: 1 } : null;
  });
  prismaMock.notificationDelivery.findFirst.mockResolvedValue(null);
  prismaMock.approvalMessage.findFirst.mockResolvedValue(null);
  prismaMock.ticket.findFirst.mockResolvedValue(null);
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.ticket.findUnique.mockResolvedValue({ ...HANDED_OVER, requester: { email: REQUESTER } });
  prismaMock.ticket.update.mockResolvedValue({});
  prismaMock.ticket.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.ticketLink.findFirst.mockResolvedValue(null);
  prismaMock.requester.findUnique.mockResolvedValue({ email: REQUESTER });
  prismaMock.workspace.findUnique.mockResolvedValue({ name: 'IT', internalDomains: ['ourco.example'] });
  // Real filtering: the workspace, the address (any case) and isActive when the query asks for it.
  prismaMock.technician.findFirst.mockImplementation(async ({ where } = {}) => {
    const address = String(where?.email?.equals || '').toLowerCase();
    const tech = TECHS.find((t) => t.email === address
      && (where?.workspaceId === undefined || t.workspaceId === where.workspaceId)
      && (where?.isActive === undefined || t.isActive === where.isActive));
    return tech ? { id: tech.id, name: tech.name, email: tech.email } : null;
  });
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.notificationWorkflowRun.findUnique.mockResolvedValue({ workflowId: 16100, eventType: 'ticket.created' });
  holdMock.holdMessage.mockResolvedValue({ id: 31 });
  holdMock.isKnownMessageId.mockResolvedValue(false);
  holdMock.recordSkipped.mockResolvedValue({ id: 77 });
  mirrorServiceMock.enqueueThreadEntry.mockResolvedValue({});
  ticketServiceMock.createTicket.mockImplementation(async () => ({ id: 700 + seq, displayRef: `TP-${3000 + seq}`, workspaceId: 1 }));
  sendMock.mockResolvedValue({ sent: true, via: 'msgraph', messageId: '<tp-1@ourco.example>' });
});

describe('looksLikeHelpdeskAck (the other help desk\'s own receipt)', () => {
  test('real receipts match: help-desk phrasing in the subject or the first line, and short', () => {
    expect(looksLikeHelpdeskAck({ subject: 'RE: FW: Power app form fails [TP-3101]', text: REAL_ACK })).toBe(true);
    expect(looksLikeHelpdeskAck({ subject: 'Your request has been received', text: 'Someone will be in touch.' })).toBe(true);
    expect(looksLikeHelpdeskAck({ subject: 'RE: Power app', text: 'Your ticket has been logged.\nRef SOL-4411' })).toBe(true);
    expect(looksLikeHelpdeskAck({ subject: 'RE: Power app', text: 'We\'ve received your request and will reply soon.' })).toBe(true);
    expect(looksLikeHelpdeskAck({ subject: '[SOL-4411] Case created', text: 'Thank you for contacting the solutions desk.' })).toBe(true);
    expect(looksLikeHelpdeskAck({ subject: 'RE: Power app', text: 'Your request number is SOL-4411.' })).toBe(true);
  });

  test('when unsure it is not an acknowledgement: hand-backs and questions still notify', () => {
    // The ticket's own subject says "received"; the mail itself is a hand-back.
    expect(looksLikeHelpdeskAck({ subject: 'RE: FW: Parcel not received [TP-3101]', text: 'not ours, take it back', ticketSubject: 'Parcel not received' })).toBe(false);
    expect(looksLikeHelpdeskAck({ subject: 'RE: FW: Power app form fails [TP-3101]', text: 'Received, thanks. This one is not ours, it is a network issue.' })).toBe(false);
    expect(looksLikeHelpdeskAck({ subject: 'RE: FW: Power app form fails [TP-3101]', text: 'What is the ticket number on your side?' })).toBe(false);
    expect(looksLikeHelpdeskAck({ subject: 'RE: FW: Power app form fails [TP-3101]', text: HUMAN_REPLY })).toBe(false);
    const long = `We have received your request. ${'We looked at the form and the share it writes to. '.repeat(15)}`;
    expect(long.length).toBeGreaterThan(ACK_MAX_CHARS);
    expect(looksLikeHelpdeskAck({ subject: 'RE: Power app', text: long })).toBe(false);
    expect(looksLikeHelpdeskAck({})).toBe(false);
  });

  test('the subject is judged without its RE:/FW: chain, our token and the ticket\'s own subject', () => {
    expect(ackSubjectWords('RE: FW: Parcel not received [TP-3101]', 'Parcel not received')).toBe('');
    expect(ackSubjectWords('RE: [EXT] FW: Request received - Power app [TP-3101]', 'Power app')).toBe('Request received -');
  });
});

describe('the notice itself', () => {
  test('the excerpt is about 500 characters, cut at a word', () => {
    expect(replyExcerpt('Short one.')).toBe('Short one.');
    const cut = replyExcerpt('word '.repeat(300));
    expect(cut.length).toBeLessThanOrEqual(501);
    expect(cut.endsWith('…')).toBe(true);
    expect(cut).not.toMatch(/wor…$/);
  });

  test('the words, the link and the excerpt; the reply text is escaped; no ticket number in the subject', () => {
    const { subject, html } = renderHandOverReplyNotice({
      teamLabel: 'Example Solutions Team', ref: 'TP-3101', subject: 'Power app form fails',
      appUrl: 'https://tp.example.com/it/TP-3101', excerpt: 'Not ours <b>at all</b>', workspaceName: 'IT',
    });
    expect(subject).toBe('Example Solutions Team replied on a ticket you handed over: Power app form fails');
    expect(subject).not.toMatch(/TP-\d/);
    expect(html).toContain('Example Solutions Team replied on TP-3101 (Power app form fails) after you handed it over.');
    expect(html).toContain('It\'s on the ticket as a note: open it to see whether it needs IT again.');
    expect(html).toContain('href="https://tp.example.com/it/TP-3101"');
    expect(html).toContain('Not ours &lt;b&gt;at all&lt;/b&gt;');
  });
});

describe('1. a partner reply on a handed-over ticket', () => {
  test('a person\'s reply: still a note, nothing reopens, and the hander alone is e-mailed', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail(), 'threading_headers', {});

    expect(lastEntry()).toMatchObject({ isPrivate: true, title: 'Reply from Example Solutions Team' });
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    expect(sendMock).toHaveBeenCalledTimes(1);
    const sent = sendMock.mock.calls[0][0];
    expect(sent).toMatchObject({ workspaceId: 1, to: [HANDER], replyTo: HANDER, label: 'hand-over reply notice' });
    expect(sent.cc).toBeUndefined();
    expect(sent.ticket).toBeUndefined(); // no threading into the requester's conversation
    expect(sent.subject).toBe('Example Solutions Team replied on a ticket you handed over: Power app form fails');
    expect(sent.html).toContain('The form fails because the network share is offline');
    expect(sent.html).toContain('/tickets/880');
    // The hander is looked up as an ACTIVE agent of THIS workspace.
    expect(handerLookups()).toEqual([{ workspaceId: 1, isActive: true, email: { equals: HANDER, mode: 'insensitive' } }]);
    // One history row, keyed by the inbound Message-ID.
    expect(noticeRows()).toHaveLength(1);
    expect(noticeRows()[0].details).toMatchObject({ kind: 'handover_reply', technicianId: 7, handoverReplyKey: expect.stringMatching(/^<m-\d+@solutions\.example>$/) });
  });

  test('a reply to the notice goes to the hander, and its subject does not thread onto the ticket', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail(), 'threading_headers', {});
    const notice = sendMock.mock.calls[0][0];
    expect(notice.replyTo).toBe(HANDER);
    // Even if the answer reached the mailbox (reply-all), the subject finds no ticket.
    prismaMock.ticket.findFirst.mockImplementation(async ({ where } = {}) => (where?.nativeNumber === 3101 ? { ...HANDED_OVER } : null));
    const answer = { ...mail({ from: HANDER, fromName: 'Ada Agent', subject: `RE: ${notice.subject}`, bodyText: 'Thanks, I will take it back.' }), to: [IT] };
    const match = await ingest.matchEmailToTicket(1, answer, IT, { helpdesk: true });
    expect(match?.ticket).toBeUndefined();
    // The old subject shape WOULD have matched: the guard is the subject, not luck.
    const old = await ingest.matchEmailToTicket(1, { ...answer, subject: 'RE: Example Solutions Team replied on TP-3101: Power app form fails' }, IT, { helpdesk: true });
    expect(old?.ticket?.id).toBe(880);
  });

  test('an HTML reply: the excerpt comes from what they wrote, not the quoted thread', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail({
      bodyText: null, bodyPreview: 'Not ours',
      bodyHtml: '<div><p>Not ours, please take it back. It is the network share.</p></div>'
        + '<div id="divRplyFwdMsg"><b>From:</b> IT Help<br><b>Subject:</b> FW: Power app form fails [TP-3101]</div><div>Original text that must not appear</div>',
    }), 'threading_headers', {});
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(sendMock.mock.calls[0][0].html).toContain('Not ours, please take it back.');
    expect(sendMock.mock.calls[0][0].html).not.toContain('Original text that must not appear');
  });

  test('hand-backs that mention "received" or a ticket number still notify', async () => {
    for (const [subject, text] of [
      ['RE: FW: Parcel not received [TP-3101]', 'not ours, take it back'],
      ['RE: FW: Power app form fails [TP-3101]', 'Received, thanks. This one is not ours, it is a network issue.'],
      ['RE: FW: Power app form fails [TP-3101]', 'What is the ticket number on your side?'],
    ]) {
      await ingest.ingestReply(itBox, { ...HANDED_OVER, subject: subject.includes('Parcel') ? 'Parcel not received' : HANDED_OVER.subject }, mail({ subject, bodyText: text }), 'threading_headers', {});
    }
    expect(sendMock).toHaveBeenCalledTimes(3);
  });

  test('the other help desk\'s automatic receipt: the note is filed, nobody is e-mailed', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail({ bodyText: REAL_ACK }), 'threading_headers', {});
    expect(lastEntry()).toMatchObject({ isPrivate: true, title: 'Reply from Example Solutions Team' });
    expect(sendMock).not.toHaveBeenCalled();
    expect(noticeRows()).toHaveLength(0);
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
  });

  test('automatic by its headers or subject (Auto-Submitted, Precedence bulk, an auto-reply): no e-mail', async () => {
    for (const over of [
      { autoSubmitted: 'auto-replied' },
      { precedence: 'bulk' },
      { subject: 'Automatic reply: Power app form fails [TP-3101]' },
    ]) {
      await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail(over), 'threading_headers', {});
    }
    expect(prismaMock.ticketThreadEntry.create).toHaveBeenCalledTimes(3);
    expect(sendMock).not.toHaveBeenCalled();
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
  });

  test('the partner address on the workspace\'s machine-sender list: no e-mail', async () => {
    settings.set(machineSenderSettingKey(1), JSON.stringify({ entries: [{ value: PARTNER }] }));
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail(), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(true);
    expect(sendMock).not.toHaveBeenCalled();
  });

  test('nobody handed it over: no e-mail, and nobody is looked up', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER, handedOverBy: null }, mail(), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(true);
    expect(handerLookups()).toEqual([]);
    expect(sendMock).not.toHaveBeenCalled();
  });

  test('the hander is no longer an active agent (the row exists, inactive): no e-mail', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER, handedOverBy: FORMER }, mail(), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(true);
    expect(handerLookups()).toEqual([{ workspaceId: 1, isActive: true, email: { equals: FORMER, mode: 'insensitive' } }]);
    expect(sendMock).not.toHaveBeenCalled();
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
  });

  test('the hander would be the requester or the partner itself: never e-mailed', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER, handedOverBy: REQUESTER }, mail(), 'threading_headers', {});
    await ingest.ingestReply(itBox, { ...HANDED_OVER, handedOverBy: PARTNER.toUpperCase() }, mail(), 'threading_headers', {});
    expect(prismaMock.ticketThreadEntry.create).toHaveBeenCalledTimes(2);
    expect(handerLookups()).toEqual([]);
    expect(prismaMock.technician.findFirst.mock.calls.some(([q]) => [REQUESTER, PARTNER].includes(String(q.where?.email?.equals).toLowerCase()) && q.where?.isActive === true && q.where?.workspaceId === 1)).toBe(false);
    expect(sendMock).not.toHaveBeenCalled();
  });

  test('once per inbound Message-ID: the second copy reads the first run\'s row and sends nothing', async () => {
    const first = mail();
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, first, 'threading_headers', {});
    // The same message again (another Graph copy, same Message-ID).
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, { ...first, id: `${first.id}-copy` }, 'threading_headers', {});
    expect(sendMock).toHaveBeenCalledTimes(1);
    expect(noticeRows()).toHaveLength(1);
    expect(prismaMock.ticketActivity.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { ticketId: 880, activityType: 'alert_sent', details: { path: ['handoverReplyKey'], equals: first.internetMessageId } },
    }));
    // A different message is a new notice.
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail(), 'threading_headers', {});
    expect(sendMock).toHaveBeenCalledTimes(2);
  });

  test('a failed send is recorded without the once-only key, so a later copy retries', async () => {
    sendMock.mockResolvedValueOnce({ sent: false, error: 'mailbox unavailable' });
    const first = mail();
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, first, 'threading_headers', {});
    expect(noticeRows()[0].details.channels).toEqual({ sent: [], failed: [{ channel: 'email', error: 'mailbox unavailable' }], queued: [] });
    expect(noticeRows()[0].details.handoverReplyKey).toBeUndefined();
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, { ...first, id: `${first.id}-copy` }, 'threading_headers', {});
    expect(sendMock).toHaveBeenCalledTimes(2);
    expect(noticeRows()[1].details.handoverReplyKey).toBe(first.internetMessageId);
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
  });

  test('the requester replying on the handed-over ticket: a requester reply as before, no hand-over notice', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail({ from: REQUESTER, fromName: 'Rita Requester', bodyText: 'Any news?' }), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(false);
    expect(lifecycleMock.emitTicketEvent).toHaveBeenCalledWith('ticket.reply_received', 880, expect.anything());
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe('2. a partner team forwarding a request as new mail', () => {
  const ORIGINAL = 'pat.person@ourco.example';
  const forwardBody = (fromLine, note = 'Hi IT, this one is for you: it is about the printer, not our app.') => `${note}\n\n`
    + `From: ${fromLine}\nSent: Monday, November 23, 2026 9:14 AM\nTo: ${PARTNER}\nSubject: Printer won't connect\n\n`
    + 'The printer on the third floor will not connect from my laptop.';
  const forward = (over = {}) => mail({
    subject: 'FW: Printer won\'t connect', bodyText: forwardBody(`Pat Person <${ORIGINAL}>`), bodyPreview: 'Hi IT', ...over,
  });
  const created = () => ticketServiceMock.createTicket.mock.calls[0][1];
  const decide = (email, connection = itBox) => classifyIntake(connection, email, { agent: null, partner: TEAM_ROW, ownAddresses: [IT, OTHER_BOX] });

  test('the quoted original sender is the requester; the team is the forwarder, not the requester or on "Also for"', async () => {
    expect(await ingest.processEmail(itBox, forward())).toBe('created');
    expect(created()).toMatchObject({ requesterEmail: ORIGINAL, requesterName: 'Pat Person', subject: 'Printer won\'t connect' });
    expect(created().ccEmails).toBeUndefined();
    expect(ticketServiceMock.createTicket.mock.calls[0][3]).toMatchObject({ createdVia: 'forward' });

    const original = entries().find((e) => e.eventType === 'original_email');
    expect(original).toMatchObject({ actorEmail: ORIGINAL, authorType: 'requester', isPrivate: false });
    expect(original.rawPayload.forwarded).toMatchObject({
      byEmail: PARTNER, byName: 'Example Solutions Team', byTechnicianId: null, originalFrom: ORIGINAL,
      partnerTeam: { teamForwardId: 3, teamLabel: 'Example Solutions Team' },
    });
    // The team's covering words: a private note in the team's name.
    const note = entries().find((e) => e.eventType === 'note');
    expect(note).toMatchObject({
      isPrivate: true, actorName: 'Example Solutions Team', actorEmail: PARTNER, authorType: 'requester',
      title: 'Forwarding note from Example Solutions Team',
    });
    expect(note.bodyText).toContain('this one is for you');
    expect(activityRows.find((r) => r.activityType === 'forwarded_intake')?.details)
      .toMatchObject({ byEmail: PARTNER, byName: 'Example Solutions Team', originalFrom: ORIGINAL });
  });

  test('the team\'s help desk notice quoting our hand-over ("[SOL-4411] …", no FW:) is never a ticket for the requester', async () => {
    const notice = mail({
      subject: '[SOL-4411] Power app form fails',
      bodyText: 'A new case SOL-4411 is open for this request.\n\n'
        + `From: Rita Requester <${REQUESTER}>\nSent: Friday, November 27, 2026 9:14 AM\nTo: ${IT}\nSubject: Power app form fails\n\nThe form errors on submit.`,
    });
    expect((await decide(notice)).kind).not.toBe('forward');
    expect(await ingest.processEmail(itBox, notice)).toBe('created');
    expect(created().requesterEmail).toBe(PARTNER);
    expect(ticketServiceMock.createTicket.mock.calls.some(([, input]) => input.requesterEmail === REQUESTER)).toBe(false);
  });

  test('an explicit forward signal is needed: FW:/Fwd: or a Gmail / Apple Mail marker', async () => {
    expect((await decide(forward())).decision.rule).toBe('partner_forward');
    const gmail = forward({
      subject: 'Printer won\'t connect',
      bodyText: `Over to you.\n\n---------- Forwarded message ---------\nFrom: Pat Person <${ORIGINAL}>\nDate: Mon, Nov 23, 2026 at 9:14 AM\nSubject: Printer won't connect\nTo: <${PARTNER}>\n\nThe printer will not connect.`,
    });
    expect((await decide(gmail)).decision.rule).toBe('partner_forward');
    expect((await decide(forward({ subject: 'Printer won\'t connect' }))).kind).toBe('fresh');
  });

  test('automatic mail (Auto-Submitted, or an acknowledgement on top) is never a partner forward', async () => {
    expect((await decide(forward({ autoSubmitted: 'auto-generated' }))).kind).toBe('fresh');
    expect((await decide(forward({ bodyText: forwardBody(`Pat Person <${ORIGINAL}>`, REAL_ACK) }))).kind).toBe('fresh');
  });

  test('the requester of a ticket handed over to this team: today\'s behaviour (the team\'s side of our own hand-over)', async () => {
    prismaMock.ticket.findFirst.mockImplementation(async ({ where } = {}) => (
      where?.handedOverTo === 'Example Solutions Team' && where?.requester?.is?.email?.equals === REQUESTER ? { id: 880 } : null));
    const fw = forward({ bodyText: forwardBody(`Rita Requester <${REQUESTER}>`) });
    expect((await decide(fw)).kind).toBe('fresh');
    expect(await ingest.processEmail(itBox, fw)).toBe('created');
    expect(created().requesterEmail).toBe(PARTNER);
    // Someone else, same team: still a partner forward.
    expect((await decide(forward())).decision.rule).toBe('partner_forward');
  });

  test('outside the workspace\'s internal domains, or on the machine-sender list: today\'s behaviour', async () => {
    expect((await decide(forward({ bodyText: forwardBody('Out Sider <out.sider@elsewhere.example>') }))).kind).toBe('fresh');
    settings.set(machineSenderSettingKey(1), JSON.stringify({ entries: [{ value: 'hr-notices@ourco.example' }] }));
    invalidateMachineSenderCache();
    expect((await decide(forward({ bodyText: forwardBody('HR Notices <hr-notices@ourco.example>') }))).kind).toBe('fresh');
    // No internal-domain list configured: any outside address is allowed.
    prismaMock.workspace.findUnique.mockResolvedValue({ name: 'IT', internalDomains: [] });
    expect((await decide(forward({ bodyText: forwardBody('Out Sider <out.sider@elsewhere.example>') }))).decision.rule).toBe('partner_forward');
  });

  test('a forward whose original sender cannot be read: as today, the team is the requester', async () => {
    const res = await ingest.processEmail(itBox, forward({ bodyText: 'Please look at the printer on the third floor.' }));
    expect(res).toBe('created');
    expect(created()).toMatchObject({ requesterEmail: PARTNER });
    expect(entries().some((e) => e.rawPayload?.forwarded)).toBe(false);
  });

  test('a forward of mail from one of our own mailboxes (any workspace\'s): as today', async () => {
    for (const own of [`IT Help <${IT}>`, `Payables <${OTHER_BOX}>`]) {
      jest.clearAllMocks();
      ticketServiceMock.createTicket.mockImplementation(async () => ({ id: 760, displayRef: 'TP-3060', workspaceId: 1 }));
      expect(await ingest.processEmail(itBox, forward({ bodyText: forwardBody(own) }))).toBe('created');
      expect(created()).toMatchObject({ requesterEmail: PARTNER });
    }
  });

  test('someone who is not a partner forwarding: unchanged (they are the requester)', async () => {
    const res = await ingest.processEmail(itBox, forward({ from: 'sam.sender@elsewhere.example', fromName: 'Sam Sender' }));
    expect(res).toBe('created');
    expect(created()).toMatchObject({ requesterEmail: 'sam.sender@elsewhere.example' });
    expect(entries().some((e) => e.rawPayload?.forwarded)).toBe(false);
  });

  test('the decision itself, and a "replies only" mailbox keeps today\'s hold', async () => {
    const fw = await decide(forward());
    expect(fw).toMatchObject({ kind: 'forward', agent: null, partner: { id: 3, label: 'Example Solutions Team', address: PARTNER }, original: { email: ORIGINAL } });
    expect((await decide(forward(), { ...itBox, newTicketPolicy: 'replies_only' })).kind).toBe('external_reply_unknown');
    // The quoted sender is the team itself: not a forward for someone else.
    expect((await decide(forward({ bodyText: forwardBody(`Solutions <${PARTNER}>`) }))).kind).toBe('fresh');
  });

  test('a partner forward can be held for the invoice match, like a fresh forward; an agent\'s cannot', async () => {
    const fw = await decide(forward());
    expect(isForwardMail(forward(), fw)).toBe(true);
    expect(isForwardMail(forward(), { kind: 'forward', decision: { rule: 'agent_forward' } })).toBe(false);
    expect(isForwardMail(forward(), fw, { id: 7, email: HANDER })).toBe(false);
  });

  test('a hand-over row switched off: the address is no partner, so unchanged', async () => {
    prismaMock.teamForward.findMany.mockResolvedValue([]);
    expect(await ingest.processEmail(itBox, forward())).toBe('created');
    expect(created()).toMatchObject({ requesterEmail: PARTNER });
  });
});

// QA 11-30 #4: the partner's triage routes a request to us in a fixed
// "[Handoff]" shape — no FW:, no header block. Filed for the person in the
// Requester row, never for the partner. Invented names and references only.
describe('3. a partner team\'s structured hand-off', () => {
  const ALEX = 'alex.example@ourco.example';
  const SUBJECT = '[Handoff] Issue/Incident request from Alex Example - Laptop problems: VPN keeps dropping [#XS-004321]';
  const ORIGINAL_TEXT = 'My VPN keeps dropping every few minutes since this morning.';
  const handoffHtml = ({ requester = `Alex Example &lt;${ALEX}&gt;`, rows = null, original = true } = {}) => '<div style="font-family:Segoe UI,sans-serif">'
    + '<p>Hi IT Help Desk,</p><p>A support request has come in that falls under your area, so our triage process has routed it to you. Key details:</p>'
    + '<table style="border-collapse:collapse">'
    + (rows ?? [
      requester === null ? '' : `<tr><td style="font-weight:bold;padding:4px 8px">Requester</td><td style="padding:4px 8px">${requester}</td></tr>`,
      '<tr><td><b>Category detected</b></td><td>Issue/Incident</td></tr>',
      '<tr><td>REFERENCE</td><td>#XS-004321</td></tr>',
      '<tr><td>Original subject</td><td>Laptop problems: VPN keeps dropping</td></tr>',
    ].join(''))
    + '</table>'
    + '<p>Please pick this up and reply to the requester directly. Their original message is included below for context.</p>'
    + (original ? `<div style="border-left:3px solid #ccc;padding-left:8px"><div style="font-weight:bold">Original message</div>Hi team,<br>${ORIGINAL_TEXT}<br>Thanks,<br>Alex</div>` : '')
    + '</div>';
  const handoffText = ({ requester = `Alex Example <${ALEX}>`, originalSubjectRow = true } = {}) => [
    'Hi IT Help Desk,', '',
    'A support request has come in that falls under your area, so our triage process has routed it to you. Key details:', '',
    `Requester\t${requester}`,
    'Category detected\tIssue/Incident',
    'Reference\t#XS-004321',
    ...(originalSubjectRow ? ['Original subject\tLaptop problems: VPN keeps dropping'] : []),
    '', 'Please pick this up and reply to the requester directly. Their original message is included below for context.', '',
    'Original message', 'Hi team,', ORIGINAL_TEXT, 'Thanks,', 'Alex',
  ].join('\n');
  const handoff = (over = {}) => mail({ subject: SUBJECT, bodyHtml: handoffHtml(), bodyText: null, bodyPreview: 'Hi IT Help Desk', ...over });
  const created = () => ticketServiceMock.createTicket.mock.calls[0][1];
  const decide = (email, partner = TEAM_ROW) => classifyIntake(itBox, email, { agent: null, partner, ownAddresses: [IT, OTHER_BOX] });

  test('HTML: filed for the Requester row, Original subject as the subject, the original message as the description', async () => {
    expect(await ingest.processEmail(itBox, handoff({ to: [IT, PARTNER], cc: [PARTNER] }))).toBe('created');
    expect(created()).toMatchObject({ requesterEmail: ALEX, requesterName: 'Alex Example', subject: 'Laptop problems: VPN keeps dropping' });
    expect(created().description).toContain(ORIGINAL_TEXT);
    expect(created().description).not.toContain('Hi IT Help Desk');
    // Nobody from the partner side is on the ticket: no Cc, and not on its recipients.
    expect(created().ccEmails).toBeUndefined();
    const toWrites = prismaMock.ticket.update.mock.calls.map(([q]) => q.data?.toEmails).filter(Boolean);
    expect(toWrites.flat()).toContain(IT);
    expect(toWrites.flat()).not.toContain(PARTNER);

    const original = entries().find((e) => e.eventType === 'original_email');
    expect(original).toMatchObject({ actorEmail: ALEX, authorType: 'requester', isPrivate: false });
    expect(original.rawPayload.forwarded).toMatchObject({
      byEmail: PARTNER, byName: 'Example Solutions Team', originalFrom: ALEX,
      partnerTeam: { teamForwardId: 3, teamLabel: 'Example Solutions Team' },
      partnerHandoff: { reference: '#XS-004321', categoryDetected: 'Issue/Incident', originalSubject: 'Laptop problems: VPN keeps dropping' },
    });
    // The reference and category, kept for the team in a private note in the partner's name.
    const note = entries().find((e) => e.eventType === 'note');
    expect(note).toMatchObject({ isPrivate: true, actorEmail: PARTNER, title: 'Hand-off note from Example Solutions Team' });
    expect(note.bodyText).toContain('Reference: #XS-004321');
    expect(note.bodyText).toContain('Category detected: Issue/Incident');
    expect(activityRows.find((r) => r.activityType === 'forwarded_intake')?.details)
      .toMatchObject({ byEmail: PARTNER, originalFrom: ALEX, partnerHandoff: { reference: '#XS-004321' } });
  });

  test('the decision: a partner forward with the hand-off facts in its details', async () => {
    const out = await decide(handoff());
    expect(out).toMatchObject({
      kind: 'forward', agent: null, partner: { id: 3, label: 'Example Solutions Team', address: PARTNER },
      original: { email: ALEX, name: 'Alex Example' }, subject: 'Laptop problems: VPN keeps dropping',
      decision: { rule: 'partner_forward', details: { format: 'partner_handoff', reference: '#XS-004321', categoryDetected: 'Issue/Incident', originalBlock: true } },
    });
  });

  test('text-only: the same filing; without an Original subject row the mail subject is cleaned', async () => {
    const text = await decide(handoff({ bodyHtml: null, bodyText: handoffText() }));
    expect(text).toMatchObject({ kind: 'forward', original: { email: ALEX }, subject: 'Laptop problems: VPN keeps dropping' });
    expect(text.parsed.originalText).toContain(ORIGINAL_TEXT);
    const noSubjectRow = await decide(handoff({ bodyHtml: null, bodyText: handoffText({ originalSubjectRow: false }) }));
    expect(noSubjectRow.subject).toBe('Laptop problems: VPN keeps dropping');
  });

  test('not from a partner team: never a hand-off (the sender is the requester, as today)', async () => {
    expect((await decide(handoff(), null)).kind).toBe('fresh');
    expect(await ingest.processEmail(itBox, handoff({ from: 'sam.sender@elsewhere.example' }))).toBe('created');
    expect(created().requesterEmail).toBe('sam.sender@elsewhere.example');
  });

  test('no Requester row (or one without an address): not a hand-off', async () => {
    expect((await decide(handoff({ bodyHtml: handoffHtml({ requester: null }) }))).kind).toBe('fresh');
    expect((await decide(handoff({ bodyHtml: handoffHtml({ requester: 'Alex Example' }) }))).kind).toBe('fresh');
  });

  test('a Requester row alone is not enough: an Original subject row or the Original message block is required', async () => {
    const bare = handoffHtml({ rows: `<tr><td>Requester</td><td>Alex Example &lt;${ALEX}&gt;</td></tr>`, original: false });
    expect((await decide(handoff({ bodyHtml: bare }))).kind).toBe('fresh');
  });

  test('the same requester checks as a forward: the partner itself, our mailboxes, outsiders, machine senders → not filed for them', async () => {
    for (const who of [`Solutions &lt;${PARTNER}&gt;`, `IT Help &lt;${IT}&gt;`, `Payables &lt;${OTHER_BOX}&gt;`, 'Out Sider &lt;out.sider@elsewhere.example&gt;', 'no-reply@ourco.example']) {
      expect((await decide(handoff({ bodyHtml: handoffHtml({ requester: who }) }))).kind).toBe('fresh');
    }
    settings.set(machineSenderSettingKey(1), JSON.stringify({ entries: [{ value: ALEX }] }));
    invalidateMachineSenderCache();
    expect((await decide(handoff()))).toMatchObject({ kind: 'fresh' });
  });

  test('the "requester of a ticket handed over to this team" rule does not block this format', async () => {
    prismaMock.ticket.findFirst.mockImplementation(async ({ where } = {}) => (
      where?.handedOverTo === 'Example Solutions Team' && where?.requester?.is?.email?.equals === ALEX ? { id: 880 } : null));
    expect((await decide(handoff())).decision.details.format).toBe('partner_handoff');
  });

  test('without the "[Handoff]" tag, both the Requester and the Original subject rows are needed', async () => {
    const plainSubject = 'Laptop problems: VPN keeps dropping';
    expect((await decide(handoff({ subject: plainSubject }))).decision.details.format).toBe('partner_handoff');
    const noSubjectRow = handoffHtml({ rows: `<tr><td>Requester</td><td>Alex Example &lt;${ALEX}&gt;</td></tr><tr><td>Reference</td><td>#XS-004321</td></tr>` });
    expect((await decide(handoff({ subject: plainSubject, bodyHtml: noSubjectRow }))).kind).toBe('fresh');
    expect((await decide(handoff({ bodyHtml: noSubjectRow }))).decision.details.format).toBe('partner_handoff');
  });

  test('the partner help desk\'s own receipt above the rows is not a hand-off', async () => {
    const receipt = handoffHtml().replace('<p>Hi IT Help Desk,</p><p>A support request has come in that falls under your area, so our triage process has routed it to you. Key details:</p>',
      '<p>We have received your request. Your ticket number is XS-004321.</p>');
    expect((await decide(handoff({ subject: 'Laptop problems', bodyHtml: receipt }))).kind).toBe('fresh');
  });

  test('fails CLOSED with no internal domains: only a requester on the partner\'s own domain is accepted', async () => {
    prismaMock.workspace.findUnique.mockResolvedValue({ name: 'IT', internalDomains: [] });
    expect((await decide(handoff()))).toMatchObject({ kind: 'fresh' });
    const samePartnerDomain = handoffHtml({ requester: 'Sol Person &lt;sol.person@solutions.example&gt;' });
    expect((await decide(handoff({ bodyHtml: samePartnerDomain }))).original).toEqual(expect.objectContaining({ email: 'sol.person@solutions.example' }));
  });

  test('a triage system\'s auto-generated mail is the format itself; an automatic reply is not a hand-off', async () => {
    expect((await decide(handoff({ autoSubmitted: 'auto-generated' }))).decision.details.format).toBe('partner_handoff');
    expect((await decide(handoff({ autoSubmitted: 'auto-replied' }))).kind).toBe('fresh');
    expect((await decide(handoff({ subject: `Automatic reply: ${SUBJECT}` }))).kind).toBe('fresh');
  });
});
