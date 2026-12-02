import { jest } from '@jest/globals';

/**
 * QA 12-01 #3 + the add-on: every question / answer / comment on an approval
 * writes an approval_message activity row (author, to whom, audience — never
 * the text, which stays on the ticket note); a question also goes to the
 * people asked on Teams; and
 * the reminder e-mail is the internal e-mail again with "Reminder: " first.
 */

const prismaMock = {
  ticket: { findFirst: jest.fn(), findUnique: jest.fn() },
  approvalCategory: { findFirst: jest.fn(), findUnique: jest.fn() },
  ticketApproval: { findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(), create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), count: jest.fn() },
  approvalMessage: { create: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), findFirst: jest.fn(), update: jest.fn() },
  approvalReplyToken: { create: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  ticketThreadEntry: { create: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  ticketAttachment: { findMany: jest.fn() },
  mailboxConnection: { findFirst: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  workspaceAccess: { findMany: jest.fn() },
  requester: { findFirst: jest.fn() },
};
const activityMock = { create: jest.fn() };
const mailMock = { deliverTransactionalEmail: jest.fn(), sendTransactionalEmail: jest.fn() };
const teamsMock = { notifyApprovalQuestion: jest.fn(), refreshApprovalCards: jest.fn(), notifyApproval: jest.fn() };
const directoryMock = {
  resolvePersonName: jest.fn(async (e) => ({ 'pat.requester@example.com': 'Pat Requester', 'robin.example@example.com': 'Robin Example', 'jordan.test@example.com': 'Jordan Test', 'avery.sample@example.com': 'Avery Sample' }[String(e).toLowerCase()] || null)),
  fillPersonNames: jest.fn(async (rows) => rows),
};
const signatureMock = {
  getEnabledSignatureForSend: jest.fn().mockResolvedValue(null),
  appendSignatureToEmail: jest.fn((email) => email),
  signatureAsSent: jest.fn(() => null),
  trimTrailingBlankHtml: jest.fn((h) => h),
  closeLastParagraphTight: jest.fn((h) => h),
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: { sendEmail: jest.fn() }, sendEmail: jest.fn() }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: { isConfigured: () => false } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: { emitTicketEvent: jest.fn() } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/publicTicketStatusService.js', () => ({ getPublicTicketStatusSettings: jest.fn().mockResolvedValue({ enabled: false }), ensurePublicTicketStatusLink: jest.fn() }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { isConfigured: () => false } }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => mailMock);
jest.unstable_mockModule('../src/services/personDirectoryService.js', () => directoryMock);
jest.unstable_mockModule('../src/services/userSignatureService.js', () => signatureMock);
jest.unstable_mockModule('../src/services/teamsNotificationService.js', () => ({ default: teamsMock }));

const { default: conversation } = await import('../src/services/approvalConversationService.js');

const ticket = { id: 4100, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 55, subject: 'Second monitor', requester: { name: 'Pat Requester', email: 'pat.requester@example.com' } };
const row = (over = {}) => ({
  id: 301, ticketId: 4100, workspaceId: 1, status: 'pending', approvalCategoryId: 7, tier: 1, approverEmail: 'avery.sample@example.com', approverName: 'Avery Sample',
  requestedBy: 'robin.example@example.com', requestGroupId: 'grp-9', requestNote: 'A second monitor', clarificationLog: [], conditions: null, ...over,
});
const flush = async () => { for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r)); };
const messageRows = () => activityMock.create.mock.calls.map((c) => c[0]).filter((r) => r.activityType === 'approval_message');

let seq = 600;
beforeEach(() => {
  jest.clearAllMocks();
  seq = 600;
  activityMock.create.mockResolvedValue({});
  prismaMock.ticket.findUnique.mockResolvedValue(ticket);
  prismaMock.ticket.findFirst.mockResolvedValue(ticket);
  prismaMock.approvalCategory.findUnique.mockResolvedValue({ id: 7, name: 'Hardware' });
  prismaMock.mailboxConnection.findFirst.mockResolvedValue({ id: 3, address: 'help@example.com', mode: 'ingest', isEnabled: true });
  prismaMock.ticketThreadEntry.create.mockResolvedValue({ id: 9 });
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
  prismaMock.ticketThreadEntry.count.mockResolvedValue(0);
  prismaMock.ticketAttachment.findMany.mockResolvedValue([]);
  prismaMock.ticketApproval.findMany.mockResolvedValue([
    { id: 301, approverEmail: 'avery.sample@example.com', approverName: 'Avery Sample', tier: 1, status: 'pending' },
    { id: 302, approverEmail: 'jordan.test@example.com', approverName: 'Jordan Test', tier: 1, status: 'pending' },
  ]);
  prismaMock.ticketApproval.update.mockImplementation(({ where, data }) => Promise.resolve({ id: where.id, ...data }));
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.workspaceAccess.findMany.mockResolvedValue([]);
  prismaMock.requester.findFirst.mockResolvedValue(null);
  prismaMock.approvalMessage.create.mockImplementation(({ data }) => Promise.resolve({ id: ++seq, createdAt: new Date('2025-03-04T02:59:00Z'), ...data }));
  prismaMock.approvalMessage.findMany.mockResolvedValue([]);
  prismaMock.approvalMessage.update.mockResolvedValue({});
  prismaMock.approvalReplyToken.create.mockImplementation(({ data }) => Promise.resolve({ id: 77, ...data }));
  prismaMock.approvalReplyToken.update.mockResolvedValue({});
  mailMock.deliverTransactionalEmail.mockResolvedValue({ sent: true, via: 'graph' });
  teamsMock.notifyApprovalQuestion.mockResolvedValue([]);
});

describe('a question', () => {
  test('one approval_message row that reads on its own', async () => {
    await conversation.postMessage(row(), { kind: 'question', mode: 'internal', to: ['robin.example@example.com', 'jordan.test@example.com'], bodyText: 'Which desk is it for?', author: { email: 'avery.sample@example.com', name: 'Avery Sample' } });
    const [r] = messageRows();
    expect(r.performedBy).toBe('Avery Sample');
    expect(r.details).toMatchObject({
      approvalId: 301, requestGroupId: 'grp-9', messageId: 601, kind: 'question', audience: 'internal', via: 'app',
      author: { name: 'Avery Sample', email: 'avery.sample@example.com', role: 'approver' },
      toPeople: [{ name: 'Robin Example', email: 'robin.example@example.com' }, { name: 'Jordan Test', email: 'jordan.test@example.com' }],
      summary: 'Avery Sample asked Robin Example and Jordan Test a question (seen only by approvers and the agent) in Ticket Pulse',
    });
    // Review: never the message text on the row (it goes out through the API).
    expect(r.details).not.toHaveProperty('excerpt');
    expect(JSON.stringify(r)).not.toContain('Which desk');
  });

  test('also goes to the people asked on Teams (never the requester), with the category', async () => {
    await conversation.postMessage(row(), { kind: 'question', mode: 'internal', to: ['robin.example@example.com'], bodyText: 'Which desk is it for?', author: { email: 'avery.sample@example.com', name: 'Avery Sample' } });
    await flush();
    expect(teamsMock.notifyApprovalQuestion).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 1, messageId: 601, recipients: [{ email: 'robin.example@example.com', name: 'Robin Example' }],
      askedByName: 'Avery Sample', askedByEmail: 'avery.sample@example.com', excerpt: 'Which desk is it for?', categoryName: 'Hardware',
    }));
    expect(teamsMock.notifyApprovalQuestion.mock.calls[0][0].ticket).toMatchObject({ id: 4100 });

    teamsMock.notifyApprovalQuestion.mockClear();
    await conversation.postMessage(row(), { kind: 'question', mode: 'requester', bodyText: 'Which desk?', author: { email: 'avery.sample@example.com', name: 'Avery Sample' } });
    await flush();
    expect(teamsMock.notifyApprovalQuestion).not.toHaveBeenCalled(); // only the requester was in To
  });

  test('a comment writes its row but sends no Teams card', async () => {
    await conversation.postMessage(row(), { kind: 'comment', mode: 'internal', to: ['robin.example@example.com'], bodyText: 'FYI the budget is fine', author: { email: 'avery.sample@example.com', name: 'Avery Sample' } });
    await flush();
    expect(messageRows()[0].details).toMatchObject({ kind: 'comment', summary: 'Avery Sample commented to Robin Example (seen only by approvers and the agent) in Ticket Pulse' });
    expect(JSON.stringify(messageRows()[0])).not.toContain('budget');
    expect(teamsMock.notifyApprovalQuestion).not.toHaveBeenCalled();
  });
});

describe('an answer', () => {
  test('writes its row, addressed to the asker', async () => {
    const question = { id: 650, requestGroupId: 'grp-9', kind: 'question', audience: 'internal', authorEmail: 'avery.sample@example.com', authorName: 'Avery Sample', authorRole: 'approver', bodyText: 'Which desk?', toEmails: ['robin.example@example.com'], ccEmails: [] };
    prismaMock.approvalMessage.findUnique.mockResolvedValue(question);
    prismaMock.ticketApproval.findFirst.mockResolvedValue(row());
    await conversation.answer({ inReplyToId: 650, senderEmail: 'robin.example@example.com', senderName: 'Robin Example', bodyText: 'Desk 4 in the north wing', via: 'app' });
    const [r] = messageRows();
    expect(r.performedBy).toBe('Robin Example');
    expect(r.details).toMatchObject({ kind: 'answer', inReplyToId: 650, toPeople: [{ name: 'Avery Sample', email: 'avery.sample@example.com' }] });
    expect(JSON.stringify(r)).not.toContain('north wing');
  });
});

describe('the reminder e-mail', () => {
  test('the internal e-mail again, with a fresh reply token and "Reminder: " before the subject', async () => {
    const question = { id: 650, workspaceId: 1, ticketId: 4100, requestGroupId: 'grp-9', kind: 'question', audience: 'internal', authorEmail: 'avery.sample@example.com', authorName: 'Avery Sample', authorRole: 'approver', bodyText: 'Which desk?', via: 'app', toEmails: ['robin.example@example.com'], ccEmails: [] };
    const parts = await conversation.participants(row());
    const ok = await conversation.sendQuestionReminder(row(), parts, question, parts.agent, { reminder: 2 });
    expect(ok).toBe(true);
    expect(prismaMock.approvalReplyToken.create).toHaveBeenCalledWith({ data: expect.objectContaining({ messageId: 650, recipientEmail: 'robin.example@example.com' }) });
    const mail = mailMock.deliverTransactionalEmail.mock.calls[0][0];
    expect(mail.to).toEqual(['robin.example@example.com']);
    expect(mail.subject).toMatch(/^Reminder: /);
    expect(mail.subject).toContain('TP-55');
    expect(mail.label).toBe('approval question reminder');
  });

  test('never to the requester, never for a requester-audience question', async () => {
    const parts = await conversation.participants(row());
    const q = { id: 650, kind: 'question', audience: 'internal', authorEmail: 'avery.sample@example.com', requestGroupId: 'grp-9' };
    expect(await conversation.sendQuestionReminder(row(), parts, q, parts.requester)).toBe(false);
    expect(await conversation.sendQuestionReminder(row(), parts, { ...q, audience: 'requester' }, parts.agent)).toBe(false);
    expect(mailMock.deliverTransactionalEmail).not.toHaveBeenCalled();
  });
});
