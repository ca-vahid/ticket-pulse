import { jest } from '@jest/globals';

/**
 * Hand over to another team (DS hand-over, plans/DS_HANDOVER_PLAN.md).
 * ticketService.handOverTicket: one action that forwards the request (with the
 * ticket's files and an Outlook-style original-message header) to a hand-over
 * team row's address, records it, clears the assignee, closes the ticket and
 * fires `ticket.handed_over`. Plus the team-forward rows' new fields.
 * Invented names and example.com addresses only.
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: { findFirst: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  ticketThreadEntry: { create: jest.fn(), findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  ticketAttachment: { findMany: jest.fn(), count: jest.fn() },
  teamForward: { findFirst: jest.fn(), findMany: jest.fn(), deleteMany: jest.fn(), update: jest.fn(), create: jest.fn() },
  notificationDelivery: { create: jest.fn() },
  notificationWorkflow: { count: jest.fn() },
  notificationWorkflowRun: { findMany: jest.fn(), updateMany: jest.fn() },
  mailboxConnection: { findFirst: jest.fn(), findMany: jest.fn() },
  userEmailSignature: { findUnique: jest.fn() },
  ticketActivity: { create: jest.fn(), findMany: jest.fn() },
  appSettings: { findUnique: jest.fn() },
  // QA 12-18 #4 review round 2: a family parent is never handed over.
  hrLifecycleFamily: { findFirst: jest.fn() },
  hrLifecycleSettings: { findUnique: jest.fn() },
  ticketStatusDefinition: {
    findMany: jest.fn().mockResolvedValue([
      { id: 1, workspaceId: 1, name: 'Open', baseStatus: 'Open', sortOrder: 0, isSystem: true, isActive: true },
      { id: 2, workspaceId: 1, name: 'Pending', baseStatus: 'Pending', sortOrder: 1, isSystem: true, isActive: true },
      { id: 3, workspaceId: 1, name: 'Resolved', baseStatus: 'Resolved', sortOrder: 2, isSystem: true, isActive: true },
      { id: 4, workspaceId: 1, name: 'Closed', baseStatus: 'Closed', sortOrder: 3, isSystem: true, isActive: true },
    ]),
  },
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
};
const ticketThreadRepositoryMock = { listForTicket: jest.fn() };
const lifecycleMock = { emitTicketLifecycleNotifications: jest.fn(), emitTicketEvent: jest.fn().mockResolvedValue({ status: 'completed' }) };
const activityMock = { create: jest.fn().mockResolvedValue({ id: 1 }) };
const sendgridMock = { sendEmail: jest.fn() };
const graphMailClientMock = { isConfigured: jest.fn(() => false), sendMailAsMailbox: jest.fn() };
const fsClientMock = { addNote: jest.fn() };
const mirrorServiceMock = {
  enqueueThreadEntry: jest.fn().mockResolvedValue({ id: 3 }),
  enqueueFieldSync: jest.fn(),
  getClient: jest.fn(),
  getInteractiveClient: jest.fn(async () => fsClientMock),
};
const attachmentServiceMock = {
  isConfigured: jest.fn(() => true),
  validateUpload: jest.fn(),
  upload: jest.fn(),
  bufferFor: jest.fn(),
  maxAttachmentsPerTicket: 100,
};
const rollUpMock = { assertNoOpenChildren: jest.fn(), afterChildStatusChange: jest.fn(), recomputeReadiness: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { evaluate: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: ticketThreadRepositoryMock }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: lifecycleMock }));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: sendgridMock }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: graphMailClientMock }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({ default: { runPipeline: jest.fn() } }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { getUserProfile: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: mirrorServiceMock }));
jest.unstable_mockModule('../src/services/ticketRollUpService.js', () => ({ default: rollUpMock }));
jest.unstable_mockModule('../src/services/attachmentService.js', () => ({
  default: attachmentServiceMock,
  MAX_ATTACHMENT_BYTES: 100 * 1024 * 1024,
  MAX_ATTACHMENTS_PER_TICKET: 100,
}));
jest.unstable_mockModule('../src/services/originalRecipientsService.js', () => ({
  ownMailboxAddresses: jest.fn(async () => ['it@example.com']),
  isOwnAddress: (address, own) => (own || []).includes(String(address || '').toLowerCase()),
  bareAddress: (v) => String(v || '').trim().toLowerCase(),
}));

const { default: ticketService, formatPacificLong, MAIL_FILE_BYTES } = await import('../src/services/ticketService.js');
const { default: teamForwardService } = await import('../src/services/teamForwardService.js');
const { clearMailSubjectCache } = await import('../src/services/mailSubjectService.js');

const actor = { email: 'ada@example.com', name: 'Ada Agent', role: 'viewer', workspaceRole: 'viewer', technicianId: 7, kind: 'member' };
const TEAM = {
  id: 3, label: 'Example Solutions Team', email: 'solutions@example.com', enabled: true,
  handoverEnabled: true, showInAssignee: true, notifyRequester: true, updatedAt: new Date(),
};
const TICKET = {
  id: 501, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042, freshserviceTicketId: null, mirrorState: 'mirrored',
  subject: 'Power app form fails', status: 'Open', priority: 2,
  description: '<p>The form errors on submit.</p>', descriptionText: 'The form errors on submit.',
  createdAt: new Date('2026-11-27T17:14:00Z'),
  toEmails: ['it@example.com'], ccEmails: [], replyCcEmails: [],
  requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  assignedTechId: 7, assignedTech: { id: 7, name: 'Ada Agent' },
  internalCategory: null, internalSubcategory: null, handedOverTo: null,
};
const file = (id, over = {}) => ({
  id, ticketId: 501, threadEntryId: null, fileName: `file-${id}.pdf`, contentType: 'application/pdf',
  sizeBytes: 1000, blobName: `t/501/${id}`, source: 'email', displayName: null, ...over,
});
const ENTRIES = [
  { id: 60, isPrivate: false, eventType: 'original_email', visibility: 'public' },
  { id: 61, isPrivate: true, eventType: 'note', visibility: 'private' },
];
let current;

beforeEach(() => {
  jest.clearAllMocks();
  jest.restoreAllMocks();
  teamForwardService.resetPartnerCache();
  current = { ...TICKET };
  prismaMock.ticket.findFirst.mockImplementation(async () => ({ ...current }));
  prismaMock.ticket.update.mockImplementation(async ({ data }) => { current = { ...current, ...data }; return { ...current }; });
  prismaMock.teamForward.findFirst.mockResolvedValue({ ...TEAM });
  prismaMock.ticketThreadEntry.create.mockImplementation(({ data }) => Promise.resolve({ id: 9101, ...data }));
  prismaMock.ticketThreadEntry.update.mockResolvedValue({});
  prismaMock.ticketThreadEntry.findMany.mockImplementation(async ({ where } = {}) => (
    where?.id?.in ? ENTRIES.filter((e) => where.id.in.includes(e.id)) : []
  ));
  prismaMock.ticketAttachment.findMany.mockResolvedValue([]);
  prismaMock.ticketAttachment.count.mockResolvedValue(0);
  prismaMock.mailboxConnection.findFirst.mockResolvedValue(null);
  prismaMock.mailboxConnection.findMany.mockResolvedValue([]);
  prismaMock.userEmailSignature.findUnique.mockResolvedValue(null);
  prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, name: 'IT' });
  prismaMock.appSettings.findUnique.mockResolvedValue(null);
  prismaMock.$queryRaw.mockResolvedValue([]);
  ticketThreadRepositoryMock.listForTicket.mockResolvedValue([]);
  graphMailClientMock.isConfigured.mockReturnValue(false);
  sendgridMock.sendEmail.mockResolvedValue({ status: 'ok', messageId: '<sg-1@example.com>', provider: 'sendgrid' });
  attachmentServiceMock.isConfigured.mockReturnValue(true);
  attachmentServiceMock.bufferFor.mockImplementation(async (r) => Buffer.from(`bytes-of-${r.id}`));
  rollUpMock.assertNoOpenChildren.mockResolvedValue(undefined);
  fsClientMock.addNote.mockResolvedValue({ conversation: { id: 777 } });
  lifecycleMock.emitTicketEvent.mockResolvedValue({ status: 'completed' });
  // A live "Handed over to another team" workflow exists unless a test says not.
  prismaMock.notificationWorkflow.count.mockResolvedValue(1);
  prismaMock.notificationWorkflowRun.findMany.mockResolvedValue([]);
  prismaMock.notificationWorkflowRun.updateMany.mockResolvedValue({ count: 1 });
});

const spyClose = () => ({
  assign: jest.spyOn(ticketService, 'assignTicket').mockImplementation(async () => { current = { ...current, assignedTechId: null, assignedTech: null }; return { changed: true }; }),
  status: jest.spyOn(ticketService, 'changeStatus').mockImplementation(async (_id, _ws, status) => { current = { ...current, status }; return { changed: true }; }),
  fs: jest.spyOn(ticketService, 'updateFsTicket').mockImplementation(async () => { current = { ...current, status: 'Closed', assignedTechId: null }; return { synced: ['status'] }; }),
});
const mailSent = () => sendgridMock.sendEmail.mock.calls[0][0];
const handOverEntry = () => prismaMock.ticketThreadEntry.create.mock.calls.find(([{ data }]) => data.eventType === 'handover')?.[0].data;
const audits = (type) => activityMock.create.mock.calls.map(([row]) => row).filter((row) => row.activityType === type);

describe('formatPacificLong', () => {
  test('Outlook\'s "Sent" shape in BC Pacific time', () => {
    // BC is permanent UTC-7 from 1 Nov 2026: 17:14Z is 10:14 AM, not 9:14 (UTC-8).
    expect(formatPacificLong('2026-11-27T17:14:00Z')).toBe('Friday, November 27, 2026 10:14 AM Pacific');
    expect(formatPacificLong(null)).toBe('');
    expect(formatPacificLong('not a date')).toBe('');
  });
});

describe('handOverTicket: the happy path (TP-born)', () => {
  test('forwards with the header block and the ticket\'s files, marks, unassigns, closes, audits and fires the event', async () => {
    const spies = spyClose();
    prismaMock.ticketAttachment.findMany.mockResolvedValue([
      file(12, { displayName: 'error-screenshot.png', contentType: 'image/png', source: 'upload' }),
      file(13, { threadEntryId: 60, fileName: 'form-export.xlsx' }),
      file(14, { threadEntryId: 61, fileName: 'internal-notes.txt' }),
      file(15, { fileName: 'huge-video.mp4', sizeBytes: MAIL_FILE_BYTES + 1 }),
    ]);

    const res = await ticketService.handOverTicket(501, 1, { teamForwardId: 3, note: 'Please take this one' }, actor);

    // 1. The forward: from the workspace lane, to the team, FW: subject with the ref.
    const mail = mailSent();
    expect(mail.to).toEqual(['solutions@example.com']);
    expect(mail.subject).toBe('FW: Power app form fails [TP-1042]');
    // The note, then the Outlook-style header block, then the original description.
    const html = mail.html;
    expect(html.indexOf('Please take this one')).toBeLessThan(html.indexOf('<b>From:</b>'));
    expect(html).toContain('<b>From:</b> Rita Requester &lt;rita@example.com&gt;');
    expect(html).toContain('<b>Sent:</b> Friday, November 27, 2026 10:14 AM Pacific');
    expect(html).toContain('<b>To:</b> it@example.com');
    expect(html).toContain('<b>Subject:</b> Power app form fails');
    expect(html).toContain('The form errors on submit.');
    // DS hand-over relay: the thread is read public-only, newest first up to the cap.
    expect(ticketThreadRepositoryMock.listForTicket).toHaveBeenCalledWith(501, { limit: 1000, publicOnly: true, newest: true });
    // Default files: the ticket's own, never an internal note's, never one too big to mail.
    expect(mail.attachments.map((a) => a.name)).toEqual(['error-screenshot.png', 'form-export.xlsx']);

    // 2. One private 'handover' entry with the facts, storing the Message-ID; no 'forwarded' audit.
    const entry = handOverEntry();
    expect(entry).toMatchObject({ isPrivate: true, eventType: 'handover', emailMessageId: '<sg-1@example.com>' });
    expect(entry.rawPayload).toMatchObject({
      teamForwardId: 3, teamLabel: 'Example Solutions Team', to: ['solutions@example.com'], files: 2,
      requesterNotified: true, requesterNotice: 'sent', note: 'Please take this one', filesLeftOut: ['huge-video.mp4'],
    });
    expect(audits('forwarded')).toHaveLength(0);

    // 3. The marker, then the unassign (no hand-back reason), then the close.
    expect(prismaMock.ticket.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ handedOverTo: 'Example Solutions Team', handedOverBy: 'ada@example.com', handedOverAt: expect.any(Date) }),
    }));
    expect(spies.assign).toHaveBeenCalledWith(501, 1, null, actor, { handOver: { teamLabel: 'Example Solutions Team' } });
    expect(spies.status).toHaveBeenCalledWith(501, 1, 'Closed', actor, { handedOver: true });
    expect(spies.fs).not.toHaveBeenCalled();
    const markOrder = prismaMock.ticket.update.mock.invocationCallOrder[0];
    expect(markOrder).toBeLessThan(spies.status.mock.invocationCallOrder[0]);

    // The outcome on the card, the audit row, the event.
    expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 9101 },
      data: expect.objectContaining({ rawPayload: expect.objectContaining({ closed: true, unassigned: true }) }),
    }));
    expect(audits('handed_over')[0].details).toMatchObject({ teamLabel: 'Example Solutions Team', files: 2, closed: true, requesterNotified: true });
    await new Promise((r) => setImmediate(r));
    expect(lifecycleMock.emitTicketEvent).toHaveBeenCalledWith('ticket.handed_over', 501, expect.objectContaining({
      dedupeStamp: 'handover:9101',
      extra: expect.objectContaining({ teamLabel: 'Example Solutions Team', notifyRequester: true, handedOverBy: 'ada@example.com' }),
    }));
    expect(res).toMatchObject({ closed: true, unassigned: true, partial: false, files: 2, requesterNotified: true });
  });

  test('a workspace that puts the number first: the hand-over goes as "FW: [TP-n] subject"', async () => {
    spyClose();
    clearMailSubjectCache();
    prismaMock.appSettings.findUnique.mockImplementation(async ({ where }) => (
      where?.key === 'mail_subject_ws1' ? { key: where.key, value: JSON.stringify({ refPosition: 'before' }) } : null));
    await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);
    expect(mailSent().subject).toBe('FW: [TP-1042] Power app form fails');
    clearMailSubjectCache();
  });

  test('the files the dialog ticked go; an empty list sends none', async () => {
    spyClose();
    prismaMock.ticketAttachment.findMany.mockResolvedValue([file(13, { threadEntryId: 60 })]);
    await ticketService.handOverTicket(501, 1, { teamForwardId: 3, includeAttachmentIds: [13] }, actor);
    expect(mailSent().attachments.map((a) => a.name)).toEqual(['file-13.pdf']);

    jest.clearAllMocks();
    current = { ...TICKET };
    spyClose();
    await ticketService.handOverTicket(501, 1, { teamForwardId: 3, includeAttachmentIds: [] }, actor);
    expect(mailSent().attachments || []).toEqual([]);
    expect(handOverEntry().rawPayload.files).toBe(0);
  });

  test('no live hand-over notice workflow: recorded truthfully as not notified', async () => {
    spyClose();
    prismaMock.notificationWorkflow.count.mockResolvedValue(0);
    const res = await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);
    expect(res).toMatchObject({ requesterNotified: false, requesterNotice: 'no_workflow' });
    expect(handOverEntry().rawPayload).toMatchObject({ requesterNotified: false, requesterNotice: 'no_workflow' });
    expect(handOverEntry().bodyText).toContain('requester not notified (no hand-over notice workflow on)');
    expect(prismaMock.notificationWorkflow.count).toHaveBeenCalledWith({ where: expect.objectContaining({
      workspaceId: 1, triggerType: 'ticket.handed_over', isEnabled: true, archivedAt: null, mockModeEnabled: false,
    }) });
  });

  test('notify_requester off: the event still fires, saying so', async () => {
    spyClose();
    prismaMock.teamForward.findFirst.mockResolvedValue({ ...TEAM, notifyRequester: false });
    const res = await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);
    await new Promise((r) => setImmediate(r));
    expect(res.requesterNotified).toBe(false);
    expect(handOverEntry().rawPayload).toMatchObject({ requesterNotified: false, requesterNotice: 'off_for_team' });
    expect(prismaMock.notificationWorkflow.count).not.toHaveBeenCalled();
    expect(lifecycleMock.emitTicketEvent.mock.calls[0][2].extra.notifyRequester).toBe(false);
  });
});

// QA 11-30 #2: a hand-over stops the ticket's other workflows.
describe('handOverTicket: parked workflow runs are cancelled', () => {
  test('every waiting run except the hand-over\'s own is cancelled once the ticket is closed; one log line each', async () => {
    const { default: logger } = await import('../src/utils/logger.js');
    const spies = spyClose();
    prismaMock.notificationWorkflowRun.findMany.mockResolvedValue([
      { id: 71, workflowId: 5, eventType: 'ticket.fields_updated' },
      { id: 72, workflowId: 6, eventType: 'ticket.created' },
    ]);
    await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);

    expect(prismaMock.notificationWorkflowRun.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ticketId: 501, status: 'waiting', eventType: { not: 'ticket.handed_over' } },
    }));
    const updates = prismaMock.notificationWorkflowRun.updateMany.mock.calls.map(([q]) => q);
    expect(updates.map((u) => u.where)).toEqual([{ id: 71, status: 'waiting' }, { id: 72, status: 'waiting' }]);
    for (const { data } of updates) {
      expect(data).toMatchObject({ status: 'skipped', resumeAt: null, resumeNodeId: null, completedAt: expect.any(Date) });
      expect(data.error).toMatch(/^handed_over: cancelled — the ticket was handed over to Example Solutions Team$/);
    }
    const lines = logger.info.mock.calls.map(([m]) => m).filter((m) => /cancelled waiting workflow run/.test(m));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('run 71');
    // After the marker and the successful close (a failed close cancels nothing).
    const markOrder = prismaMock.ticket.update.mock.invocationCallOrder[0];
    const cancelOrder = prismaMock.notificationWorkflowRun.findMany.mock.invocationCallOrder[0];
    expect(markOrder).toBeLessThan(cancelOrder);
    expect(spies.status.mock.invocationCallOrder[0]).toBeLessThan(cancelOrder);
  });

  test('a run the resume worker took meanwhile is left alone (and not logged); a failed read never stops the hand-over', async () => {
    const { default: logger } = await import('../src/utils/logger.js');
    spyClose();
    prismaMock.notificationWorkflowRun.findMany.mockResolvedValue([{ id: 73, workflowId: 5, eventType: 'ticket.created' }]);
    prismaMock.notificationWorkflowRun.updateMany.mockResolvedValue({ count: 0 });
    await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);
    expect(logger.info.mock.calls.some(([m]) => /cancelled waiting workflow run/.test(m))).toBe(false);

    jest.clearAllMocks();
    current = { ...TICKET };
    spyClose();
    prismaMock.notificationWorkflowRun.findMany.mockRejectedValue(new Error('db down'));
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor)).resolves.toMatchObject({ closed: true, partial: false });
  });

  test('the marker did not save: nothing is cancelled (the hand-over stopped there)', async () => {
    spyClose();
    prismaMock.ticket.update.mockRejectedValueOnce(new Error('db down'));
    await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);
    expect(prismaMock.notificationWorkflowRun.findMany).not.toHaveBeenCalled();
  });
});

describe('handOverTicket: guards', () => {
  test('a disabled row, a row without hand-over, a row without an address, another workspace: refused, nothing sent', async () => {
    const spies = spyClose();
    prismaMock.teamForward.findFirst.mockResolvedValueOnce({ ...TEAM, enabled: false });
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor)).rejects.toMatchObject({ statusCode: 400, message: /switched off/ });
    prismaMock.teamForward.findFirst.mockResolvedValueOnce({ ...TEAM, handoverEnabled: false });
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor)).rejects.toMatchObject({ statusCode: 400, message: /Hand-over is not switched on/ });
    prismaMock.teamForward.findFirst.mockResolvedValueOnce({ ...TEAM, email: null });
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor)).rejects.toMatchObject({ statusCode: 400, message: /no e-mail address/ });
    prismaMock.teamForward.findFirst.mockResolvedValueOnce(null);
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor)).rejects.toMatchObject({ statusCode: 404 });
    // The row is looked up in THIS workspace only.
    expect(prismaMock.teamForward.findFirst).toHaveBeenLastCalledWith(expect.objectContaining({ where: { id: 3, workspaceId: 1 } }));
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
    expect(spies.status).not.toHaveBeenCalled();
  });

  test('already handed over: a 409 that says to whom', async () => {
    current = { ...TICKET, handedOverTo: 'Example Solutions Team', handedOverAt: new Date('2026-11-27T18:00:00Z'), status: 'Closed' };
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor))
      .rejects.toMatchObject({ statusCode: 409, message: /already handed over to Example Solutions Team/ });
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
  });

  test('closed, deleted or spam tickets are refused', async () => {
    for (const status of ['Closed', 'Deleted', 'Spam']) {
      current = { ...TICKET, status };
      await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor)).rejects.toMatchObject({ statusCode: 400 });
    }
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
  });

  test('read-only members are refused (403)', async () => {
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, { ...actor, workspaceRole: 'readonly' }))
      .rejects.toMatchObject({ statusCode: 403 });
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
  });

  test('a second hand-over while the first runs is a 409 (double-click)', async () => {
    spyClose();
    let release;
    sendgridMock.sendEmail.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ status: 'ok', messageId: '<sg-2@example.com>' }); }));
    const first = ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);
    await new Promise((r) => setTimeout(r, 20));
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor)).rejects.toMatchObject({ statusCode: 409, message: /being handed over/ });
    release();
    await expect(first).resolves.toMatchObject({ closed: true });
  });

  test('a retry within 10 minutes of a hand-over to the same team: 409, the forward is not sent again', async () => {
    const spies = spyClose();
    prismaMock.ticketThreadEntry.findMany.mockImplementation(async ({ where } = {}) => (where?.eventType === 'handover'
      ? [{ id: 9101, occurredAt: new Date(), rawPayload: { teamForwardId: 3 } }]
      : []));
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor))
      .rejects.toMatchObject({ statusCode: 409, message: /already handed over to Example Solutions Team/ });
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
    expect(spies.status).not.toHaveBeenCalled();
    expect(prismaMock.ticketThreadEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ ticketId: 501, workspaceId: 1, eventType: 'handover', occurredAt: { gte: expect.any(Date) } }),
    }));
  });

  test('a recent hand-over to ANOTHER team does not block this one', async () => {
    spyClose();
    prismaMock.ticketThreadEntry.findMany.mockImplementation(async ({ where } = {}) => (where?.eventType === 'handover'
      ? [{ id: 9100, occurredAt: new Date(), rawPayload: { teamForwardId: 99 } }]
      : []));
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor)).resolves.toMatchObject({ closed: true });
  });

  test('the forward fails: nothing else happens and the error says why', async () => {
    const spies = spyClose();
    sendgridMock.sendEmail.mockRejectedValue(new Error('SendGrid down'));
    await expect(ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor)).rejects.toMatchObject({ statusCode: 400, message: /could not be sent/ });
    expect(prismaMock.ticket.update.mock.calls.some(([{ data }]) => 'handedOverTo' in data)).toBe(false);
    expect(spies.assign).not.toHaveBeenCalled();
    expect(spies.status).not.toHaveBeenCalled();
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    expect(audits('handed_over')).toHaveLength(0);
  });

  test('a step after the forward fails: partial success, the rest stays, the event still fires', async () => {
    const spies = spyClose();
    spies.status.mockRejectedValue(Object.assign(new Error('A child ticket is still open'), { statusCode: 409 }));
    const res = await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);
    await new Promise((r) => setImmediate(r));
    expect(res.partial).toBe(true);
    expect(res.closed).toBe(false);
    expect(res.failures).toEqual([{ step: 'close', message: 'A child ticket is still open' }]);
    expect(res.message).toMatch(/Forwarded to Example Solutions Team, but closing the ticket did not work/);
    expect(audits('handed_over')[0].details).toMatchObject({ closed: false, failedSteps: ['close'], markerCleared: true });
    expect(lifecycleMock.emitTicketEvent).toHaveBeenCalledWith('ticket.handed_over', 501, expect.anything());
  });

  test('QA 11-30 review: the close fails → the marker comes off again, so the open ticket keeps its automation', async () => {
    const spies = spyClose();
    spies.status.mockRejectedValue(new Error('A child ticket is still open'));
    const res = await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);
    const writes = prismaMock.ticket.update.mock.calls.map(([{ data }]) => data);
    expect(writes[0]).toMatchObject({ handedOverTo: 'Example Solutions Team' });
    expect(writes).toContainEqual({ handedOverTo: null, handedOverAt: null, handedOverBy: null });
    expect(current).toMatchObject({ handedOverTo: null, handedOverAt: null, handedOverBy: null, status: 'Open' });
    expect(res.entry.rawPayload).toMatchObject({ closed: false, markerCleared: true });
    // Nothing of the ticket's own automation is cancelled either.
    expect(prismaMock.notificationWorkflowRun.findMany).not.toHaveBeenCalled();
  });

  test('the FreshService close fails the same way: marker off', async () => {
    const spies = spyClose();
    jest.spyOn(ticketService, '_fsBornWritable').mockResolvedValue(true);
    current = { ...TICKET, origin: 'freshservice', nativeNumber: null, freshserviceTicketId: 246810n };
    spies.fs.mockRejectedValue(new Error('FreshService 500'));
    const res = await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);
    expect(res.closed).toBe(false);
    expect(current).toMatchObject({ handedOverTo: null, handedOverAt: null });
  });
});

describe('handOverTicket: FS-born tickets', () => {
  test('a private FreshService note, then the close (and unassign) through the FreshService write-back', async () => {
    const spies = spyClose();
    jest.spyOn(ticketService, '_fsBornWritable').mockResolvedValue(true);
    current = { ...TICKET, origin: 'freshservice', nativeNumber: null, freshserviceTicketId: 246810n };
    const res = await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);

    expect(mailSent().subject).toBe('FW: Power app form fails [#246810]');
    expect(fsClientMock.addNote).toHaveBeenCalledWith(246810, expect.stringContaining('Handed over to Example Solutions Team'), { isPrivate: true });
    expect(spies.fs).toHaveBeenCalledWith(501, 1, { status: 'Closed', assignedTechId: null }, actor, { handOver: true });
    expect(spies.assign).not.toHaveBeenCalled();
    expect(spies.status).not.toHaveBeenCalled();
    // The FS conversation id lands on the hand-over entry (the sync finds it, no twin).
    expect(prismaMock.ticketThreadEntry.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ externalEntryId: 'fs-conversation:777' }),
    }));
    expect(res).toMatchObject({ closed: true, partial: false });
  });

  test('FreshService refusing the note does not stop the close', async () => {
    const spies = spyClose();
    jest.spyOn(ticketService, '_fsBornWritable').mockResolvedValue(true);
    current = { ...TICKET, origin: 'freshservice', nativeNumber: null, freshserviceTicketId: 246810n };
    fsClientMock.addNote.mockRejectedValue(new Error('FreshService 500'));
    const res = await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor);
    expect(spies.fs).toHaveBeenCalled();
    expect(res).toMatchObject({ closed: true, partial: true, failures: [{ step: 'freshservice_note', message: 'FreshService 500' }] });
  });
});

describe('the close and the unassign a hand-over uses', () => {
  beforeEach(() => {
    lifecycleMock.emitTicketLifecycleNotifications.mockResolvedValue({});
    prismaMock.ticketAssignmentEpisode = { updateMany: jest.fn().mockResolvedValue({ count: 1 }), create: jest.fn().mockResolvedValue({}), findFirst: jest.fn(), count: jest.fn() };
    prismaMock.ticketHandBack = { create: jest.fn(), update: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() };
    prismaMock.ticket.update.mockImplementation(async ({ data }) => { current = { ...current, ...data }; return { ...current }; });
  });

  test('changeStatus(handedOver): Closed with resolvedByKind "handover", no resolution reason asked on a Security ticket', async () => {
    current = { ...TICKET, assignedTechId: null, assignedTech: null, internalCategory: { id: 9, name: 'Security' } };
    await ticketService.changeStatus(501, 1, 'Closed', actor, { handedOver: true });
    const patch = prismaMock.ticket.update.mock.calls.map(([{ data }]) => data).find((d) => d.status === 'Closed');
    expect(patch).toMatchObject({ status: 'Closed', resolvedByKind: 'handover', closedAt: expect.any(Date) });
  });

  test('reopening a handed-over ticket clears the marker', async () => {
    current = { ...TICKET, status: 'Closed', assignedTechId: null, handedOverTo: 'Example Solutions Team', handedOverAt: new Date(), handedOverBy: 'ada@example.com' };
    await ticketService.changeStatus(501, 1, 'Open', actor);
    const patch = prismaMock.ticket.update.mock.calls.map(([{ data }]) => data).find((d) => d.status === 'Open');
    expect(patch).toMatchObject({ handedOverTo: null, handedOverAt: null, handedOverBy: null });
  });

  test('a handed-over ticket cannot be given to someone here until it is reopened (TP-15577)', async () => {
    current = { ...TICKET, status: 'Closed', assignedTechId: null, handedOverTo: 'Example Solutions Team', handedOverAt: new Date(), handedOverBy: 'ada@example.com' };
    await expect(ticketService.assignTicket(501, 1, 7, actor, { refuseHandedOver: true })).rejects.toThrow('handed over to Example Solutions Team. Reopen it to take it back');
    expect(prismaMock.ticket.update.mock.calls.find(([{ data }]) => 'assignedTechId' in data)).toBeUndefined();
  });

  test('assignTicket(handOver): a plain unassign even by the assignee — no hand-back, no rebound, no rejection', async () => {
    current = { ...TICKET }; // assigned to the actor (technician 7)
    await ticketService.assignTicket(501, 1, null, actor, { handOver: { teamLabel: 'Example Solutions Team' } });
    expect(prismaMock.ticketAssignmentEpisode.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ endMethod: 'reassigned' }),
    }));
    expect(prismaMock.ticketHandBack.create).not.toHaveBeenCalled();
    const patch = prismaMock.ticket.update.mock.calls.map(([{ data }]) => data).find((d) => 'assignedTechId' in d);
    expect(patch.assignedTechId).toBeNull();
    expect(patch.rejectionCount).toBeUndefined();
    expect(audits('assigned')[0].details.note).toBe('Unassigned — handed over to Example Solutions Team');
  });
});

describe('teamForwardService: the hand-over fields', () => {
  beforeEach(() => {
    prismaMock.teamForward.findMany.mockReset();
    prismaMock.$transaction.mockImplementation(async (ops) => Promise.all(ops));
    prismaMock.teamForward.deleteMany.mockResolvedValue({ count: 0 });
    prismaMock.teamForward.update.mockResolvedValue({});
    prismaMock.teamForward.create.mockResolvedValue({});
  });

  test('replace saves them; list and listForMeta carry them back', async () => {
    prismaMock.teamForward.findMany
      .mockResolvedValueOnce([{ id: 3 }]) // existing ids
      .mockResolvedValueOnce([{ ...TEAM }, { id: 4, label: 'Facilities', email: 'facilities@example.com', enabled: true, handoverEnabled: false, showInAssignee: true, notifyRequester: true }]);
    const saved = await teamForwardService.replace(1, [
      { id: 3, label: 'Example Solutions Team', email: 'Solutions@Example.com', handoverEnabled: true, showInAssignee: true, notifyRequester: false },
      { label: 'Facilities', email: 'facilities@example.com', showInAssignee: true },
    ]);
    expect(prismaMock.teamForward.update).toHaveBeenCalledWith({
      where: { id: 3 },
      data: {
        label: 'Example Solutions Team', email: 'solutions@example.com', enabled: true, handoverEnabled: true, showInAssignee: true, notifyRequester: false, memberEmails: [],
      },
    });
    // "Show in assignee list" needs hand-over on.
    expect(prismaMock.teamForward.create).toHaveBeenCalledWith({
      data: {
        workspaceId: 1, label: 'Facilities', email: 'facilities@example.com', enabled: true, handoverEnabled: false, showInAssignee: false, notifyRequester: true, memberEmails: [],
      },
    });
    expect(saved[1]).toMatchObject({ handoverEnabled: false, showInAssignee: false });

    prismaMock.teamForward.findMany.mockResolvedValueOnce([{ ...TEAM }, { id: 4, label: 'Facilities', email: 'facilities@example.com', enabled: true, handoverEnabled: false, showInAssignee: false, notifyRequester: true }]);
    expect(await teamForwardService.listForMeta(1)).toEqual([
      { id: 3, label: 'Example Solutions Team', email: 'solutions@example.com', handover: true, showInAssignee: true, notifyRequester: true, notifiesRequester: true, memberEmails: [] },
      { id: 4, label: 'Facilities', email: 'facilities@example.com', handover: false, showInAssignee: false, notifyRequester: true, notifiesRequester: false, memberEmails: [] },
    ]);
  });

  test('hand-over needs an address', async () => {
    await expect(teamForwardService.replace(1, [{ label: 'No inbox', handoverEnabled: true }])).rejects.toThrow(/needs the team's e-mail address/);
  });

  test('partner addresses: enabled hand-over rows only, matched in any "Name <a@b>" shape, cached', async () => {
    prismaMock.teamForward.findMany.mockResolvedValue([{ id: 3, label: 'Example Solutions Team', email: 'Solutions@Example.com' }]);
    expect(await teamForwardService.partnerForAddress(1, 'Example Solutions <SOLUTIONS@example.com>')).toMatchObject({ id: 3, label: 'Example Solutions Team' });
    expect(await teamForwardService.partnerForAddress(1, 'rita@example.com')).toBeNull();
    expect(prismaMock.teamForward.findMany).toHaveBeenCalledTimes(1);
    expect(prismaMock.teamForward.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { workspaceId: 1, enabled: true, handoverEnabled: true, email: { not: null } },
    }));
  });
});

describe('a family parent is never handed over (QA 12-18 #4, review round 2)', () => {
  test.each([
    ['TP-born', {}],
    ['FreshService-born', { origin: 'freshservice', freshserviceTicketId: BigInt(90501), nativeNumber: null }],
  ])('%s: refused up front — no forward, no marker, no unassign, no close', async (_label, over) => {
    const { _resetFamilyMemo } = await import('../src/services/familyParentGuard.js');
    _resetFamilyMemo();
    prismaMock.hrLifecycleFamily.findFirst.mockResolvedValue({ id: 9, kind: 'onboarding', personName: 'Avery Quinn', workspaceId: 1 });
    prismaMock.hrLifecycleSettings.findUnique.mockResolvedValue({ parentAssigneeTechId: 501 });
    current = { ...TICKET, ...over };
    const spies = spyClose();
    const writable = jest.spyOn(ticketService, '_fsBornWritable').mockResolvedValue(true);
    const err = await ticketService.handOverTicket(501, 1, { teamForwardId: 3, note: 'Please take this one' }, actor).catch((e) => e);
    expect(err).toMatchObject({ statusCode: 409, code: 'family_parent_locked' });
    expect(err.message).toBe('This is a family ticket: hand over its child tickets instead, or reassign it in Comings & Goings.');
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
    expect(graphMailClientMock.sendMailAsMailbox).not.toHaveBeenCalled();
    expect(prismaMock.ticketThreadEntry.create).not.toHaveBeenCalled();
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(spies.assign).not.toHaveBeenCalled();
    expect(spies.status).not.toHaveBeenCalled();
    expect(spies.fs).not.toHaveBeenCalled();
    expect(fsClientMock.addNote).not.toHaveBeenCalled();
    expect(current.handedOverTo).toBeNull();
    expect(lifecycleMock.emitTicketEvent).not.toHaveBeenCalled();
    writable.mockRestore();
    prismaMock.hrLifecycleFamily.findFirst.mockReset();
    prismaMock.hrLifecycleSettings.findUnique.mockReset();
    _resetFamilyMemo();
  });
});

describe('a family parent is refused before any adoption (QA 12-18 #4, review round 3)', () => {
  test('imported FreshService-born parent (FreshService off): refused, never adopted, nothing sent', async () => {
    const { _resetFamilyMemo } = await import('../src/services/familyParentGuard.js');
    _resetFamilyMemo();
    prismaMock.hrLifecycleFamily.findFirst.mockResolvedValue({ id: 9, kind: 'offboarding', personName: 'Robin Roe', workspaceId: 1 });
    prismaMock.hrLifecycleSettings.findUnique.mockResolvedValue({ parentAssigneeTechId: 501 });
    current = { ...TICKET, origin: 'freshservice', freshserviceTicketId: BigInt(90502), nativeNumber: null };
    const spies = spyClose();
    const writable = jest.spyOn(ticketService, '_fsBornWritable').mockResolvedValue(false);
    const adopt = jest.spyOn(ticketService, '_adoptForWrite').mockResolvedValue({ ...current, origin: 'ticketpulse', mirrorState: 'adopted' });
    const err = await ticketService.handOverTicket(501, 1, { teamForwardId: 3 }, actor).catch((e) => e);
    expect(err).toMatchObject({ statusCode: 409, code: 'family_parent_locked' });
    expect(adopt).not.toHaveBeenCalled();
    expect(sendgridMock.sendEmail).not.toHaveBeenCalled();
    expect(prismaMock.ticket.update).not.toHaveBeenCalled();
    expect(spies.assign).not.toHaveBeenCalled();
    expect(spies.status).not.toHaveBeenCalled();
    expect(spies.fs).not.toHaveBeenCalled();
    writable.mockRestore();
    adopt.mockRestore();
    prismaMock.hrLifecycleFamily.findFirst.mockReset();
    prismaMock.hrLifecycleSettings.findUnique.mockReset();
    _resetFamilyMemo();
  });
});