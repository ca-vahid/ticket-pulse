import { jest } from '@jest/globals';

/** 23 Dec 2026: cancelling a request tells the approvers who were e-mailed about it. */
const prismaMock = {
  ticket: { findFirst: jest.fn(), findUnique: jest.fn() },
  approvalCategory: { findUnique: jest.fn(async () => ({ id: 7, name: 'Hardware <A>' })) },
  ticketApproval: { findFirst: jest.fn(), findMany: jest.fn(), updateMany: jest.fn(), count: jest.fn() },
  approvalMessage: { count: jest.fn() },
  ticketActivity: { findMany: jest.fn() },
  technician: { findFirst: jest.fn(async () => null) },
  requester: { findFirst: jest.fn(async () => null) },
};
const mailMock = { sendTransactionalEmail: jest.fn() };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn(async () => ({})) } }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => ({ ...mailMock, default: mailMock }));
jest.unstable_mockModule('../src/services/assetronReservationService.js', () => ({ default: { touch: jest.fn(), forGroup: jest.fn(async () => []) } }));
jest.unstable_mockModule('../src/services/teamsNotificationService.js', () => ({ default: { refreshApprovalCards: jest.fn() } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/personDirectoryService.js', () => ({ resolvePersonName: jest.fn(async () => null) }));
const { default: service } = await import('../src/services/ticketApprovalService.js');

const actor = { email: 'robin@example.com', name: 'Robin Example' };
const row = (id, email, name, over = {}) => ({ id, approverEmail: email, approverName: name, escalationLog: null, clarificationLog: null, ...over });
const flush = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => { setImmediate(r); }); };
const cancel = async () => { const res = await service.cancel(41, 1, 301, actor); await flush(); return res; };
const sent = () => mailMock.sendTransactionalEmail.mock.calls.map((c) => c[0]);
let suppress;

beforeEach(() => {
  jest.clearAllMocks();
  suppress = process.env.TP_SUPPRESS_APPROVAL_EMAIL; delete process.env.TP_SUPPRESS_APPROVAL_EMAIL;
  const ticket = { id: 41, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 55, subject: 'New laptop', requester: { name: 'Pat Requester', email: 'pat@example.com' } };
  prismaMock.ticket.findFirst.mockResolvedValue(ticket); prismaMock.ticket.findUnique.mockResolvedValue(ticket);
  prismaMock.ticketApproval.findFirst.mockResolvedValue({ id: 301, ticketId: 41, workspaceId: 1, status: 'pending', requestGroupId: 'g9', approvalCategoryId: 7, requestedBy: actor.email, approverEmail: 'avery@example.com' });
  prismaMock.ticketApproval.findMany.mockResolvedValue([row(301, 'avery@example.com', 'Avery Sample'), row(302, 'jordan@example.com', 'Jordan Test')]);
  prismaMock.ticketApproval.updateMany.mockResolvedValue({ count: 2 });
  prismaMock.ticketApproval.count.mockResolvedValue(0); prismaMock.approvalMessage.count.mockResolvedValue(0);
  prismaMock.ticketActivity.findMany.mockResolvedValue([{ details: { requestGroupId: 'other', notified: false } }, { details: { requestGroupId: 'g9', notified: true } }]);
  mailMock.sendTransactionalEmail.mockResolvedValue({ sent: true });
});
afterEach(() => { if (suppress === undefined) delete process.env.TP_SUPPRESS_APPROVAL_EMAIL; else process.env.TP_SUPPRESS_APPROVAL_EMAIL = suppress; });

test('every approver still being asked gets one short e-mail', async () => {
  await cancel();
  expect(sent().map((m) => m.to)).toEqual(['avery@example.com', 'jordan@example.com']);
  const [m] = sent();
  expect(m.subject).toBe('Cancelled: Hardware <A> — New laptop [TP-55]');
  expect(m.html).toContain('Hi Avery,');
  expect(m.html).toContain('Robin Example cancelled the Hardware &lt;A&gt; request for Pat Requester');
  expect(m.text).toContain('Nothing is needed from you');
  expect(m.ticket.id).toBe(41);
});

test('the person who cancels is not told about their own click', async () => {
  prismaMock.ticketApproval.findMany.mockResolvedValue([row(301, 'Robin@example.com', 'Robin Example'), row(302, 'jordan@example.com', 'Jordan Test')]);
  await cancel();
  expect(sent().map((m) => m.to)).toEqual(['jordan@example.com']);
});

test('a request sent without e-mail stays quiet, except for people a hand-off mailed', async () => {
  prismaMock.ticketActivity.findMany.mockResolvedValue([{ details: { requestGroupId: 'g9', notified: false } }]);
  await cancel();
  expect(sent()).toHaveLength(0);
  prismaMock.ticketApproval.findMany.mockResolvedValue([row(303, 'casey@example.com', 'Casey Lead', { escalationLog: [{ kind: 'forwarded' }] })]);
  await cancel();
  expect(sent().map((m) => m.to)).toEqual(['casey@example.com']);
});

test('without e-mail: starting at a higher tier is not a mail; an answered question is one', async () => {
  prismaMock.ticketActivity.findMany.mockResolvedValue([{ details: { requestGroupId: 'g9', notified: false } }]);
  prismaMock.ticketApproval.findMany.mockResolvedValue([row(301, 'avery@example.com', 'Avery Sample', { escalationLog: [{ kind: 'auto_start' }], clarificationLog: [{ question: 'Which one?' }] })]);
  await cancel();
  expect(sent()).toHaveLength(0);
  prismaMock.approvalMessage.count.mockResolvedValue(1);
  await cancel();
  expect(sent().map((m) => m.to)).toEqual(['avery@example.com']);
});

test('one approver decided in the same moment: the others are not told it was cancelled', async () => {
  prismaMock.ticketApproval.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.ticketApproval.count.mockResolvedValue(1);
  await cancel();
  expect(sent()).toHaveLength(0);
});

test('someone decided first: nothing was cancelled, so nothing is sent', async () => {
  prismaMock.ticketApproval.updateMany.mockResolvedValue({ count: 0 });
  await cancel();
  expect(sent()).toHaveLength(0);
});

test('a mail that fails does not undo the cancel, and the history being unreadable still tells people', async () => {
  prismaMock.ticketActivity.findMany.mockRejectedValue(new Error('down'));
  mailMock.sendTransactionalEmail.mockRejectedValue(new Error('smtp'));
  await expect(cancel()).resolves.toEqual({ cancelled: true, requestGroupId: 'g9' });
  expect(sent()).toHaveLength(1);
});
