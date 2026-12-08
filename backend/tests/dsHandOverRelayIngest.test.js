/**
 * DS hand-over relay (Dec 2026): the team's members and reply-alls.
 *   B. A hand-over row lists its members' own addresses (memberEmails:
 *      lowercase, valid, no repeats, at most 20, never the team address). A
 *      member counts as the team ONLY on a ticket handed over to that team: a
 *      member's reply there is the team's note (no reopen), and they get no
 *      workflow e-mail about it. On their own ticket, or one not handed over,
 *      they are an ordinary person.
 *   D. On a handed-over, closed ticket, anyone's reply that still went to the
 *      team (its address or a member's on To/Cc) is an internal note "Reply on
 *      the <team> conversation (IT copied):" — no "Requester replied", so no
 *      reopen. A reply to IT alone flows exactly as before.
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
  teamForward: {
    findMany: jest.fn(), deleteMany: jest.fn(), update: jest.fn(), create: jest.fn(),
  },
  $transaction: jest.fn(),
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
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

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
jest.unstable_mockModule('../src/services/twilioNotificationService.js', () => ({ placeVoiceCall: jest.fn(), sendSms: jest.fn(), sendWhatsApp: jest.fn() }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));

const { default: ingest } = await import('../src/services/mailboxIngestService.js');
const { partnerSplitForDelivery, processDelivery } = await import('../src/services/notificationDeliveryService.js');
const { WORKFLOW_DARK_MODE_CSS } = await import('../src/utils/emailHtmlHardening.js');
const { invalidateOwnMailboxCache } = await import('../src/services/originalRecipientsService.js');
const { invalidateAliasCache } = await import('../src/services/mailboxAliasService.js');
const { invalidateMachineSenderCache } = await import('../src/services/machineSenderService.js');
const { invalidateObserverCache } = await import('../src/services/workflowMailObserverService.js');
const {
  default: teamForwardService, cleanMemberEmails, handedOverToTeam, MAX_MEMBER_EMAILS,
} = await import('../src/services/teamForwardService.js');

const IT = 'it@ourco.example';
const PARTNER = 'helpdesk@solutions.example';
const MEMBER = 'rafael.example@personal.example';
const REQUESTER = 'alice.example@ourco.example';
const COLLEAGUE = 'carol.example@ourco.example';
const BOB = 'bob.example@ourco.example';
const itBox = { id: 9, workspaceId: 1, address: IT, intakeProfile: 'helpdesk', newTicketPolicy: 'create', agentCcIntake: true };
const TEAM_ROW = { id: 3, label: 'Example Solutions Team', email: PARTNER, memberEmails: [MEMBER] };

const HANDED_OVER = {
  id: 880, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 3101, subject: 'Power app form fails', status: 'Closed',
  ccEmails: [COLLEAGUE, MEMBER], requesterId: 5, handedOverTo: 'Example Solutions Team', handedOverBy: null, mirrorState: 'mirrored',
};

let seq = 0;
const mail = (over = {}) => {
  seq += 1;
  return {
    id: `msg-${seq}`, subject: 'RE: Power app form fails [TP-3101]', from: COLLEAGUE, fromName: 'Carol Example', to: [IT], cc: [],
    receivedAt: new Date(), bodyHtml: null, bodyText: 'Thanks all, that works for me.', bodyPreview: 'Thanks all',
    internetMessageId: `<m-${seq}@ourco.example>`, inReplyTo: null, references: null, ...over,
  };
};
const lastEntry = () => prismaMock.ticketThreadEntry.create.mock.calls.at(-1)[0].data;
const replyEvents = () => lifecycleMock.emitTicketEvent.mock.calls.filter(([type]) => type === 'ticket.reply_received');

beforeEach(() => {
  jest.clearAllMocks();
  settings.clear();
  invalidateOwnMailboxCache();
  invalidateAliasCache();
  invalidateMachineSenderCache();
  invalidateObserverCache();
  teamForwardService.resetPartnerCache();
  teamForwardService.resetMemberColumnState();
  ingest._heldMessageIds?.clear?.();
  prismaMock.teamForward.findMany.mockResolvedValue([{ ...TEAM_ROW }]);
  prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 9, workspaceId: 1, address: IT }]);
  prismaMock.mailboxConnection.findFirst.mockResolvedValue(null);
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
  prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9001, ...data }));
  prismaMock.ticketThreadEntry.update.mockResolvedValue({});
  prismaMock.ticketActivity.findFirst.mockResolvedValue(null);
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
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.notificationWorkflowRun.findUnique.mockResolvedValue({ workflowId: 16100, eventType: 'ticket.handed_over' });
  holdMock.holdMessage.mockResolvedValue({ id: 31 });
  holdMock.isKnownMessageId.mockResolvedValue(false);
  holdMock.recordSkipped.mockResolvedValue({ id: 77 });
  activityMock.create.mockResolvedValue({});
  mirrorServiceMock.enqueueThreadEntry.mockResolvedValue({});
  sendMock.mockResolvedValue({ sent: true, via: 'msgraph', messageId: '<tp-1@ourco.example>' });
  prismaMock.notificationDelivery.update.mockResolvedValue({});
  deliverMock.mockResolvedValue({ provider: 'msgraph', providerMessageId: '<tp-2@ourco.example>', messageId: '<tp-2@ourco.example>', via: 'msgraph', from: IT });
});

describe('B. memberEmails on a team row', () => {
  test('lowercased, trimmed, "Name <a@b>" unwrapped, repeats dropped; a string splits on new lines and commas', () => {
    expect(cleanMemberEmails([' Rafael.Example@Personal.example ', 'Dana Example <dana.example@personal.example>', 'rafael.example@personal.example']))
      .toEqual([MEMBER, 'dana.example@personal.example']);
    expect(cleanMemberEmails('a.one@example.com\nb.two@example.com, c.three@example.com;a.one@example.com'))
      .toEqual(['a.one@example.com', 'b.two@example.com', 'c.three@example.com']);
    expect(cleanMemberEmails(undefined)).toEqual([]);
    expect(cleanMemberEmails('')).toEqual([]);
  });

  test('refuses a non-address, the team\'s own address and more than 20', () => {
    expect(() => cleanMemberEmails(['not an address'], { label: 'Example Solutions Team' })).toThrow(/is not an e-mail address/);
    expect(() => cleanMemberEmails([PARTNER.toUpperCase()], { label: 'Example Solutions Team', teamEmail: PARTNER })).toThrow(/team's own address/);
    const many = Array.from({ length: MAX_MEMBER_EMAILS + 1 }, (_, i) => `person${i}@example.com`);
    expect(() => cleanMemberEmails(many, { label: 'X' })).toThrow(/at most 20/);
    expect(cleanMemberEmails(many.slice(0, MAX_MEMBER_EMAILS))).toHaveLength(MAX_MEMBER_EMAILS);
  });

  test('replace() saves the cleaned list on each row', async () => {
    prismaMock.teamForward.findMany.mockResolvedValueOnce([{ id: 3 }]).mockResolvedValue([{ ...TEAM_ROW }]);
    prismaMock.$transaction.mockResolvedValue([]);
    await teamForwardService.replace(1, [{
      id: 3, label: 'Example Solutions Team', email: PARTNER, handoverEnabled: true, memberEmails: ['RAFAEL.example@personal.example', MEMBER],
    }]);
    expect(prismaMock.teamForward.update).toHaveBeenCalledWith({ where: { id: 3 }, data: expect.objectContaining({ memberEmails: [MEMBER] }) });
  });

  test('the member-aware lookup: a member counts only on a ticket handed over to their team', async () => {
    expect(handedOverToTeam({ handedOverTo: 'example solutions team' }, TEAM_ROW)).toBe(true);
    expect(await teamForwardService.partnerForTicketAddress(1, HANDED_OVER, `Rafael Example <${MEMBER}>`))
      .toMatchObject({ id: 3, matchedBy: 'member' });
    // Their own new IT ticket / a ticket not handed over / handed over elsewhere: a normal person.
    expect(await teamForwardService.partnerForTicketAddress(1, { ...HANDED_OVER, handedOverTo: null }, MEMBER)).toBeNull();
    expect(await teamForwardService.partnerForTicketAddress(1, { ...HANDED_OVER, handedOverTo: 'Another Team' }, MEMBER)).toBeNull();
    expect(await teamForwardService.partnerForAddress(1, MEMBER)).toBeNull();
    // The shared address behaves as before.
    expect(await teamForwardService.partnerForTicketAddress(1, HANDED_OVER, PARTNER)).toMatchObject({ id: 3, matchedBy: 'team_address' });
    expect(await teamForwardService.partnerForAddress(1, PARTNER)).toMatchObject({ id: 3 });
  });
});

describe('B. a member\'s reply on the handed-over ticket', () => {
  test('filed as the team\'s internal note, nothing reopens', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail({ from: MEMBER, fromName: 'Rafael Example', to: [IT] }), 'threading_headers', {});
    expect(lastEntry()).toMatchObject({ isPrivate: true, title: 'Reply from Example Solutions Team' });
    expect(lastEntry().rawPayload.partnerReply).toMatchObject({ teamForwardId: 3, member: true });
    expect(replyEvents()).toHaveLength(0);
  });

  test('a member writing on a ticket that is NOT handed over: a reply like anyone\'s', async () => {
    const open = { ...HANDED_OVER, status: 'Open', handedOverTo: null };
    await ingest.ingestReply(itBox, open, mail({ from: MEMBER, fromName: 'Rafael Example' }), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(false);
    expect(replyEvents()).toHaveLength(1);
  });

  test('a member who is this ticket\'s own requester stays the requester', async () => {
    prismaMock.requester.findUnique.mockResolvedValue({ email: MEMBER });
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail({ from: MEMBER, fromName: 'Rafael Example' }), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(false);
    expect(replyEvents()).toHaveLength(1);
  });
});

describe('D. reply-all after a hand-over', () => {
  test('a reply that still copies a team member: an internal note with the prefix, no "Requester replied"', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail({ to: [MEMBER], cc: [IT, BOB] }), 'threading_headers', {});
    const entry = lastEntry();
    expect(entry).toMatchObject({ isPrivate: true, visibility: 'private' });
    expect(entry.bodyText.startsWith('Reply on the Example Solutions Team conversation (IT copied):')).toBe(true);
    expect(entry.bodyText).toContain('Thanks all, that works for me.');
    expect(entry.rawPayload).toMatchObject({ keepClosed: true, partnerCopied: { teamForwardId: 3, matched: [MEMBER] } });
    expect(replyEvents()).toHaveLength(0);
    // Not mailed to the hander, nobody added to "Also for".
    expect(sendMock).not.toHaveBeenCalled();
    expect(prismaMock.ticket.update.mock.calls.some(([q]) => q.data?.ccEmails)).toBe(false);
    expect(loggerMock.info).toHaveBeenCalledWith(expect.stringMatching(/ticket 880\).*partner_conversation_copied/));
  });

  test('the team\'s shared address on Cc counts too; an HTML body gets the prefix on top', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail({
      to: [IT], cc: [`Solutions <${PARTNER}>`], bodyText: null, bodyHtml: '<p>Over to you, Solutions.</p>',
    }), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(true);
    expect(lastEntry().bodyHtml).toMatch(/^<p><em>Reply on the Example Solutions Team conversation \(IT copied\):<\/em><\/p><p>Over to you/);
    expect(replyEvents()).toHaveLength(0);
  });

  test('a reply to IT alone flows exactly as before (public, "Requester replied" fires)', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail({ to: [IT], cc: [BOB] }), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(false);
    expect(lastEntry().bodyText).toBe('Thanks all, that works for me.');
    expect(replyEvents()).toHaveLength(1);
  });

  test('8 Dec 2026: the hand-over in effect on arrival rides on the reply event and its history row (the reopen clears the marker)', async () => {
    const handed = { ...HANDED_OVER, handedOverBy: 'jordan.lee@ourco.example', handedOverAt: new Date('2026-12-02T19:00:00Z') };
    await ingest.ingestReply(itBox, handed, mail({ from: REQUESTER, fromName: 'Alice Example', to: [IT] }), 'threading_headers', {});
    const arrival = { to: 'Example Solutions Team', by: 'jordan.lee@ourco.example', at: '2026-12-02T19:00:00.000Z' };
    expect(replyEvents()[0][2].extra).toMatchObject({ handOverAtArrival: arrival });
    expect(activityMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'requester_reply', details: expect.objectContaining({ handOverAtArrival: arrival }),
    }));
    // An open ticket (the hand-over's close failed) or one never handed over carries nothing.
    lifecycleMock.emitTicketEvent.mockClear();
    await ingest.ingestReply(itBox, { ...handed, status: 'Open' }, mail({ from: REQUESTER, to: [IT] }), 'threading_headers', {});
    await ingest.ingestReply(itBox, { ...handed, handedOverTo: null }, mail({ from: REQUESTER, to: [IT] }), 'threading_headers', {});
    expect(replyEvents().map(([, , opts]) => opts.extra.handOverAtArrival)).toEqual([undefined, undefined]);
  });

  test('an open ticket, or one never handed over: unchanged even when the team is copied', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER, status: 'Open' }, mail({ cc: [MEMBER] }), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(false);
    await ingest.ingestReply(itBox, { ...HANDED_OVER, handedOverTo: null }, mail({ cc: [PARTNER] }), 'threading_headers', {});
    expect(lastEntry().isPrivate).toBe(false);
    expect(replyEvents()).toHaveLength(2);
  });
});

describe('B. no workflow e-mail to a member about a ticket handed over to their team', () => {
  const delivery = (over = {}) => ({
    id: 702, workspaceId: 1, ticketId: 880, channel: 'email', workflowRunId: 92, recipient: REQUESTER,
    toRecipients: [REQUESTER], ccRecipients: [COLLEAGUE, MEMBER], bccRecipients: [], ...over,
  });

  test('handed over to their team: the member comes off; everyone else stays', async () => {
    const split = await partnerSplitForDelivery(delivery(), [REQUESTER], [COLLEAGUE, MEMBER], []);
    expect(split.to).toEqual([REQUESTER]);
    expect(split.cc).toEqual([COLLEAGUE]);
    expect(split.removed).toEqual([{ address: MEMBER, field: 'cc', team: 'Example Solutions Team', member: true }]);
  });

  test('not handed over (or to another team): the member is a person like anyone', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...HANDED_OVER, handedOverTo: null, requester: { email: REQUESTER } });
    expect((await partnerSplitForDelivery(delivery(), [REQUESTER], [MEMBER], [])).removed).toEqual([]);
    prismaMock.ticket.findUnique.mockResolvedValue({ ...HANDED_OVER, handedOverTo: 'Another Team', requester: { email: REQUESTER } });
    expect((await partnerSplitForDelivery(delivery(), [REQUESTER], [MEMBER], [])).removed).toEqual([]);
  });
});

// Review, 6 Dec 2026 ---------------------------------------------------------

describe('deployed before the migration: no member_emails column yet', () => {
  const missing = () => Object.assign(new Error('The column `team_forwards.member_emails` does not exist in the current database.'), { code: 'P2022' });

  test('partner addresses still load (no members), and the missing column is remembered', async () => {
    prismaMock.teamForward.findMany.mockReset();
    prismaMock.teamForward.findMany
      .mockRejectedValueOnce(missing())
      .mockImplementation(async ({ select }) => (select.memberEmails ? Promise.reject(missing()) : [{ id: 3, label: 'Example Solutions Team', email: PARTNER }]));
    expect(await teamForwardService.partnerTeams(1)).toEqual([{ id: 3, label: 'Example Solutions Team', email: PARTNER, memberEmails: [] }]);
    expect(prismaMock.teamForward.findMany.mock.calls[1][0].select).not.toHaveProperty('memberEmails');
    // Remembered: the next read does not ask for the column again.
    teamForwardService.resetPartnerCache();
    await teamForwardService.partnerTeams(1);
    expect(prismaMock.teamForward.findMany.mock.calls[2][0].select).not.toHaveProperty('memberEmails');
    // A partner reply on a handed-over ticket is still the team's note (nothing reopens).
    await ingest.ingestReply(itBox, { ...HANDED_OVER }, mail({ from: PARTNER, fromName: 'Solutions Desk' }), 'threading_headers', {});
    expect(lastEntry()).toMatchObject({ isPrivate: true, title: 'Reply from Example Solutions Team' });
    expect(replyEvents()).toHaveLength(0);
  });

  test('Settings list and the hand-over row read without the column', async () => {
    prismaMock.teamForward.findMany.mockReset();
    prismaMock.teamForward.findMany.mockImplementation(async ({ select }) => (select.memberEmails ? Promise.reject(missing()) : [{ ...TEAM_ROW, memberEmails: undefined, enabled: true, handoverEnabled: true }]));
    const listed = await teamForwardService.list(1);
    expect(listed).toEqual([expect.objectContaining({ id: 3, memberEmails: [] })]);
    prismaMock.teamForward.findFirst = jest.fn(async ({ select }) => (select.memberEmails ? Promise.reject(missing()) : { id: 3, label: 'Example Solutions Team', email: PARTNER, enabled: true, handoverEnabled: true }));
    teamForwardService.resetMemberColumnState();
    expect(await teamForwardService.findHandoverTeam(1, 3)).toMatchObject({ id: 3, memberEmails: [] });
  });

  test('saving: without members it saves (no column written or read back); with members it says why it cannot', async () => {
    prismaMock.teamForward.findMany.mockResolvedValue([{ id: 3 }]);
    prismaMock.$transaction.mockReset();
    prismaMock.$transaction.mockRejectedValueOnce(missing()).mockResolvedValue([]);
    await teamForwardService.replace(1, [{ id: 3, label: 'Example Solutions Team', email: PARTNER, handoverEnabled: true }]);
    const lastUpdate = prismaMock.teamForward.update.mock.calls.at(-1)[0];
    expect(lastUpdate.data).not.toHaveProperty('memberEmails');
    expect(lastUpdate.select).toEqual({ id: true });
    await expect(teamForwardService.replace(1, [{ id: 3, label: 'Example Solutions Team', email: PARTNER, handoverEnabled: true, memberEmails: [MEMBER] }]))
      .rejects.toThrow(/can't be saved yet/);
  });

  test('a different database error is not mistaken for the missing column', async () => {
    prismaMock.teamForward.findMany.mockReset();
    prismaMock.teamForward.findMany.mockRejectedValue(new Error('connection reset'));
    expect(await teamForwardService.partnerTeams(1)).toEqual([]);
    await expect(teamForwardService.partnerTeams(1, { strict: true })).rejects.toThrow('connection reset');
  });
});

describe('D. the requester\'s own reply-all after a hand-over', () => {
  const HANDER = 'ada.agent@ourco.example';
  beforeEach(() => {
    prismaMock.technician.findFirst.mockImplementation(async ({ where } = {}) => (
      String(where?.email?.equals || '').toLowerCase() === HANDER && where?.isActive === true ? { id: 7, name: 'Ada Agent', email: HANDER } : null));
  });

  test('a note, no reopen, AND the agent who handed it over is e-mailed', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER, handedOverBy: HANDER }, mail({
      from: REQUESTER, fromName: 'Alice Example', to: [MEMBER], cc: [IT], bodyText: 'It is still broken this morning.',
    }), 'threading_headers', {});
    expect(lastEntry()).toMatchObject({ isPrivate: true });
    expect(replyEvents()).toHaveLength(0);
    expect(sendMock).toHaveBeenCalledTimes(1);
    const sent = sendMock.mock.calls[0][0];
    expect(sent.to).toEqual([HANDER]);
    expect(sent.subject).toBe('Alice Example replied on a ticket you handed over: Power app form fails');
    expect(sent.html).toContain('Alice Example replied on TP-3101 (Power app form fails) after it was handed over to Example Solutions Team (the team was copied).');
    expect(sent.html).toContain('It\'s on the ticket as a note');
    expect(sent.html).toContain('It is still broken this morning.');
  });

  test('a Cc\'d colleague\'s reply-all stays a silent note', async () => {
    await ingest.ingestReply(itBox, { ...HANDED_OVER, handedOverBy: HANDER }, mail({ to: [MEMBER], cc: [IT] }), 'threading_headers', {});
    expect(lastEntry()).toMatchObject({ isPrivate: true });
    expect(sendMock).not.toHaveBeenCalled();
    expect(replyEvents()).toHaveLength(0);
  });
});

describe('workflow e-mail at the transport: dark mode is opt-in', () => {
  const delivery = (htmlBody) => ({
    id: 703, workspaceId: 1, ticketId: 880, channel: 'email', workflowRunId: 93, recipient: REQUESTER,
    toRecipients: [REQUESTER], ccRecipients: [], bccRecipients: [], subject: 'Now with the team',
    htmlBody, textBody: 'Hi', payload: { node: 'send' },
  });

  test('a template using a tp-dm- class leaves with the dark-mode head (once); the stored body is untouched', async () => {
    const body = '<div class="tp-dm-clear" style="background:#eef2ff"><p class="tp-dm-text">Hi</p></div>';
    const row = delivery(body);
    await processDelivery(row);
    const html = deliverMock.mock.calls[0][0].html;
    expect(html.split('<style').length - 1).toBe(1);
    expect(html).toContain(WORKFLOW_DARK_MODE_CSS);
    expect(html).toContain('<meta name="color-scheme" content="light dark">');
    expect(html).toContain(body);
    expect(row.htmlBody).toBe(body);
    expect(deliverMock.mock.calls[0][0].text).toBe('Hi');
  });

  test('a template without tp-dm- classes leaves exactly as written', async () => {
    await processDelivery(delivery('<p>Hi</p>'));
    expect(deliverMock.mock.calls[0][0].html).toBe('<p>Hi</p>');
  });
});

describe('a team member who is the ticket\'s own requester', () => {
  test('is never taken off the ticket\'s workflow e-mail', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({ ...HANDED_OVER, requester: { email: MEMBER } });
    const split = await partnerSplitForDelivery({ id: 704, workspaceId: 1, ticketId: 880, workflowRunId: 94 }, [MEMBER], [COLLEAGUE], []);
    expect(split.to).toEqual([MEMBER]);
    expect(split.removed).toEqual([]);
  });
});
