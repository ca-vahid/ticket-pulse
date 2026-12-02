import { jest } from '@jest/globals';

/**
 * QA 12-01 #3 — "approval requests are not visible in the activity: who
 * requested what, and what happened then." Every approval step writes ONE
 * ticket_activities row that reads on its own: performedBy is the person,
 * details carry the ids, the people as { name, email } and a `summary`.
 */

const prismaMock = {
  ticket: { findFirst: jest.fn(), findUnique: jest.fn() },
  approvalCategory: { findFirst: jest.fn(), findUnique: jest.fn() },
  ticketApproval: {
    findFirst: jest.fn(), findUnique: jest.fn(), findMany: jest.fn(),
    create: jest.fn(), update: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn(), count: jest.fn(),
  },
  ticketThreadEntry: { create: jest.fn() },
  technician: { findFirst: jest.fn() },
  requester: { findFirst: jest.fn() },
};
const activityMock = { create: jest.fn() };
const lifecycleMock = { emitTicketEvent: jest.fn() };
const mailMock = { sendTransactionalEmail: jest.fn(), deliverTransactionalEmail: jest.fn() };
const assetronMock = { touch: jest.fn(), forGroup: jest.fn(async () => []), normalizeHardwareList: jest.fn(() => []) };
const teamsMock = { refreshApprovalCards: jest.fn(), notifyApproval: jest.fn() };
const conversationMock = { signatureFor: jest.fn(async () => null) };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: lifecycleMock }));
jest.unstable_mockModule('../src/services/transactionalEmailService.js', () => ({ ...mailMock, default: mailMock }));
jest.unstable_mockModule('../src/services/assetronReservationService.js', () => ({ default: assetronMock }));
jest.unstable_mockModule('../src/services/teamsNotificationService.js', () => ({ default: teamsMock }));
jest.unstable_mockModule('../src/services/approvalConversationService.js', () => ({ default: conversationMock }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/personDirectoryService.js', () => ({ resolvePersonName: jest.fn(async () => null) }));

const { default: ticketApprovalService } = await import('../src/services/ticketApprovalService.js');
const { approvalActivitySummary, excerpt, recordApprovalActivity } = await import('../src/services/approvalActivityLog.js');

process.env.TP_SUPPRESS_APPROVAL_EMAIL = '1';

const rowsOf = (type) => activityMock.create.mock.calls.map((c) => c[0]).filter((r) => r.activityType === type);
const row = (over = {}) => ({
  id: 301, ticketId: 4100, workspaceId: 1, status: 'pending', approverEmail: 'avery.sample@example.com', approverName: 'Avery Sample',
  requestedBy: 'robin.example@example.com', requestGroupId: 'grp-9', tier: 1, isFinal: false, amount: null, conditions: null,
  approvalCategoryId: 7, requestNote: 'A second monitor for the design desk', ...over,
});

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.ticket.findUnique.mockResolvedValue({ id: 4100, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 55, status: 'Open', subject: 'Monitor' });
  prismaMock.ticket.findFirst.mockResolvedValue({ id: 4100, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 55, status: 'Open', subject: 'Monitor', requester: { name: 'Pat Requester', email: 'pat.requester@example.com' } });
  prismaMock.approvalCategory.findUnique.mockResolvedValue({ id: 7, name: 'Hardware' });
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.requester.findFirst.mockResolvedValue(null);
  prismaMock.ticketApproval.findMany.mockResolvedValue([]);
  prismaMock.ticketApproval.updateMany.mockResolvedValue({ count: 0 });
  prismaMock.ticketThreadEntry.create.mockResolvedValue({ id: 9 });
  activityMock.create.mockResolvedValue({});
});

describe('summaries read on their own', () => {
  test('requested, decided, superseded, hand-off, conversation, reminder', () => {
    expect(approvalActivitySummary('approval_requested', {
      category: 'Hardware', approverPeople: [{ name: 'Avery Sample' }, { name: 'Jordan Test' }], amount: 1200, amountCurrency: 'CAD', note: 'Two monitors',
    }, 'Robin Example')).toBe('Robin Example asked Avery Sample and Jordan Test to approve "Hardware" (CAD 1200): "Two monitors"');
    expect(approvalActivitySummary('approval_approved', { category: 'Hardware', via: 'link' }, 'Avery Sample'))
      .toBe('Avery Sample approved "Hardware" from the e-mail link');
    expect(approvalActivitySummary('approval_rejected', { category: 'Hardware', via: 'email', note: 'No budget' }, 'Avery Sample'))
      .toBe('Avery Sample declined "Hardware" by e-mail reply: "No budget"');
    expect(approvalActivitySummary('approval_superseded', { decidedByName: 'Avery Sample', verdict: 'approved', people: [{ name: 'Jordan Test' }] }, 'Avery Sample'))
      .toBe('Avery Sample approved, so Jordan Test\'s approval is no longer needed');
    expect(approvalActivitySummary('approval_superseded', { decidedByName: 'Avery Sample', verdict: 'rejected', people: [{ name: 'Jordan Test' }] }, 'Avery Sample'))
      .toBe('Avery Sample declined, so Jordan Test\'s approval is no longer needed');
    expect(approvalActivitySummary('approval_superseded', { decidedByName: 'Avery Sample', verdict: 'approved', people: [{ name: 'Jordan Test' }, { name: 'Casey Placeholder' }] }, 'Avery Sample'))
      .toBe('Avery Sample approved, so Jordan Test\'s and Casey Placeholder\'s approvals are no longer needed');
    expect(approvalActivitySummary('approval_forwarded', { category: 'Hardware', toPeople: [{ name: 'Casey Placeholder' }], note: 'Away this week' }, 'Avery Sample'))
      .toBe('Avery Sample forwarded "Hardware" to Casey Placeholder: "Away this week"');
    expect(approvalActivitySummary('approval_escalated', { category: 'Hardware', toTierName: 'Directors', toPeople: [{ name: 'Casey Placeholder' }], note: 'Over budget' }, 'Avery Sample'))
      .toBe('Avery Sample escalated "Hardware" to Directors (Casey Placeholder): "Over budget"');
    expect(approvalActivitySummary('approval_message', { kind: 'question', audience: 'internal', toPeople: [{ name: 'Robin Example' }, { name: 'Jordan Test' }], excerpt: 'Which desk?' }, 'Avery Sample'))
      .toBe('Avery Sample asked Robin Example and Jordan Test a question (seen only by approvers and the agent)');
    expect(approvalActivitySummary('approval_message', { kind: 'answer', audience: 'internal', toPeople: [{ name: 'Avery Sample' }], via: 'email', excerpt: 'Desk 4' }, 'Robin Example'))
      .toBe('Robin Example answered Avery Sample (seen only by approvers and the agent) by e-mail reply');
    expect(approvalActivitySummary('approval_message', { kind: 'comment', audience: 'requester', toPeople: [{ name: 'Pat Requester' }] }, 'Avery Sample'))
      .toBe('Avery Sample commented to Pat Requester');
    // Never the message text, even when a caller passes it (review, QA 12-01).
    expect(approvalActivitySummary('approval_question_reminder', { reminder: 2, maxReminders: 3, recipient: { name: 'Robin Example' }, channels: ['e-mail', 'Teams'], askedByName: 'Avery Sample', excerpt: 'Which desk?' }, 'Ticket Pulse'))
      .toBe('Reminder 2 of 3 sent to Robin Example (e-mail and Teams) about Avery Sample\'s question');
    expect(approvalActivitySummary('approval_closed', { via: 'ticket_closed', closed: 2 })).toBe('The ticket closed, so 2 open approvals were cancelled');
    expect(approvalActivitySummary('approval_closed', { via: 'ticket_closed', closed: 1 })).toBe('The ticket closed, so the open approval was cancelled');
    expect(approvalActivitySummary('approval_decision_changed', { category: 'Hardware', changedFrom: 'approved', to: 'rejected' }, 'Avery Sample'))
      .toBe('Avery Sample changed the decision on "Hardware" from approved to declined');
  });

  test('excerpt keeps the first ~200 characters', () => {
    const long = 'word '.repeat(80);
    expect(excerpt(long).length).toBeLessThanOrEqual(200);
    expect(excerpt(long).endsWith('…')).toBe(true);
    expect(excerpt('  short\n text ')).toBe('short text');
  });

  test('the public API drops any message excerpt from approval rows, and leaves other rows alone', async () => {
    const { publicActivityDetails } = await import('../src/services/approvalActivityLog.js');
    expect(publicActivityDetails({ activityType: 'approval_message', details: { kind: 'question', excerpt: 'internal words', messageId: 7 } }))
      .toEqual({ kind: 'question', messageId: 7 });
    expect(publicActivityDetails({ activityType: 'status_changed', details: { excerpt: 'kept', newStatus: 'Open' } }))
      .toEqual({ excerpt: 'kept', newStatus: 'Open' });
    expect(publicActivityDetails({ activityType: 'approval_requested', details: null })).toBeNull();
    const api = (await import('node:fs')).readFileSync(new URL('../src/routes/apiV1.routes.js', import.meta.url), 'utf8');
    expect(api).toMatch(/details: publicActivityDetails\(a, \{ privateNotes: readScope\(req\)\.privateNotes \}\)/);
  });

  test('a key that may not read private notes gets no approval notes, and the summary loses its quote', async () => {
    const { publicActivityDetails } = await import('../src/services/approvalActivityLog.js');
    const row = { activityType: 'approval_approved', details: { note: 'Fine, go ahead', summary: 'Robin Example approved "Hardware": "Fine, go ahead"', approvalId: 4 } };
    expect(publicActivityDetails(row, { privateNotes: false })).toEqual({ summary: 'Robin Example approved "Hardware"', approvalId: 4 });
    expect(publicActivityDetails(row, { privateNotes: true })).toEqual(row.details);
    expect(publicActivityDetails({ activityType: 'status_changed', details: { note: 'kept' } }, { privateNotes: false })).toEqual({ note: 'kept' });
  });

  test('a failed write never throws', async () => {
    activityMock.create.mockRejectedValueOnce(new Error('db down'));
    await expect(recordApprovalActivity({ ticketId: 1, type: 'approval_requested', performedBy: 'x', details: {} })).resolves.toBeNull();
  });
});

describe('the rows each step writes', () => {
  test('request: who asked whom, for what, with ids', async () => {
    prismaMock.approvalCategory.findFirst.mockResolvedValue({ id: 7, name: 'Hardware', managerEmails: ['avery.sample@example.com', 'jordan.test@example.com'], tiers: null, hasAmount: false, isActive: true });
    prismaMock.ticketApproval.findFirst.mockResolvedValue(null);
    let n = 400;
    prismaMock.ticketApproval.create.mockImplementation(async ({ data }) => ({ ...data, id: (n += 1), approverName: data.approverEmail.startsWith('avery') ? 'Avery Sample' : null }));
    await ticketApprovalService.request(4100, 1, { approvalCategoryId: 7, note: 'A second monitor', notifyApprover: false }, { email: 'robin.example@example.com', name: 'Robin Example' });
    const [r] = rowsOf('approval_requested');
    expect(r.performedBy).toBe('Robin Example');
    expect(r.details).toMatchObject({
      category: 'Hardware', approvalIds: [401, 402],
      approverPeople: [{ name: 'Avery Sample', email: 'avery.sample@example.com' }, { name: 'jordan.test', email: 'jordan.test@example.com' }],
      requestedBy: { name: 'Robin Example', email: 'robin.example@example.com' }, note: 'A second monitor',
    });
    expect(r.details.requestGroupId).toEqual(expect.any(String));
    expect(r.details.summary).toBe('Robin Example asked Avery Sample and jordan.test to approve "Hardware": "A second monitor"');
  });

  test('decision: one row for the verdict and ONE "no longer needed" row for the siblings', async () => {
    prismaMock.ticketApproval.findFirst.mockResolvedValue(row());
    prismaMock.ticketApproval.update.mockImplementation(async ({ data }) => ({ ...row(), ...data }));
    prismaMock.ticketApproval.findMany.mockResolvedValue([
      { id: 302, approverEmail: 'jordan.test@example.com', approverName: 'Jordan Test' },
      { id: 303, approverEmail: 'casey.placeholder@example.com', approverName: null },
    ]);
    await ticketApprovalService.decideInApp(4100, 1, 301, 'approved', 'Fine by me', { email: 'avery.sample@example.com', name: 'Avery Sample' });
    const [decided] = rowsOf('approval_approved');
    expect(decided.performedBy).toBe('Avery Sample');
    expect(decided.details).toMatchObject({
      approvalId: 301, requestGroupId: 'grp-9', via: 'app', category: 'Hardware',
      approver: { name: 'Avery Sample', email: 'avery.sample@example.com' }, note: 'Fine by me',
      summary: 'Avery Sample approved "Hardware" in Ticket Pulse: "Fine by me"',
    });
    const sup = rowsOf('approval_superseded');
    expect(sup).toHaveLength(1);
    expect(sup[0].details).toMatchObject({
      approvalId: 301, requestGroupId: 'grp-9', verdict: 'approved', approvalIds: [302, 303],
      people: [{ name: 'Jordan Test', email: 'jordan.test@example.com' }, { name: 'casey.placeholder', email: 'casey.placeholder@example.com' }],
      summary: 'Avery Sample approved, so Jordan Test\'s and casey.placeholder\'s approvals are no longer needed',
    });
  });

  test('a decision with nobody else on the request writes no "no longer needed" row', async () => {
    prismaMock.ticketApproval.findFirst.mockResolvedValue(row());
    prismaMock.ticketApproval.update.mockImplementation(async ({ data }) => ({ ...row(), ...data }));
    await ticketApprovalService.decideInApp(4100, 1, 301, 'rejected', 'No budget', { email: 'avery.sample@example.com', name: 'Avery Sample' });
    expect(rowsOf('approval_rejected')).toHaveLength(1);
    expect(rowsOf('approval_superseded')).toHaveLength(0);
  });

  test('cancel names the approvers who were still asked', async () => {
    prismaMock.ticketApproval.findFirst.mockResolvedValue(row());
    prismaMock.ticketApproval.findMany.mockResolvedValue([{ id: 301, approverEmail: 'avery.sample@example.com', approverName: 'Avery Sample' }]);
    await ticketApprovalService.cancel(4100, 1, 301, { email: 'robin.example@example.com', name: 'Robin Example' });
    const [r] = rowsOf('approval_cancelled');
    expect(r.details).toMatchObject({ approvalId: 301, requestGroupId: 'grp-9', approvalIds: [301], approverPeople: [{ name: 'Avery Sample', email: 'avery.sample@example.com' }], summary: 'Robin Example cancelled "Hardware"' });
  });

  test('delete keeps who was asked and how it stood, read before the rows go', async () => {
    prismaMock.ticketApproval.findFirst.mockResolvedValue(row());
    prismaMock.ticketApproval.findMany.mockResolvedValue([{ id: 301, approverEmail: 'avery.sample@example.com', approverName: 'Avery Sample', status: 'pending' }]);
    prismaMock.ticketApproval.deleteMany.mockResolvedValue({ count: 1 });
    await ticketApprovalService.deleteRequest(4100, 1, 301, { email: 'robin.example@example.com', name: 'Robin Example', role: 'admin' });
    const [r] = rowsOf('approval_deleted');
    expect(prismaMock.ticketApproval.findMany.mock.invocationCallOrder[0]).toBeLessThan(prismaMock.ticketApproval.deleteMany.mock.invocationCallOrder[0]);
    expect(r.details).toMatchObject({ removed: 1, category: 'Hardware', rows: [{ approvalId: 301, status: 'pending', name: 'Avery Sample', email: 'avery.sample@example.com' }], requestNote: 'A second monitor for the design desk' });
  });

  test('forward: from whom to whom, and who stepped aside', async () => {
    prismaMock.ticketApproval.findFirst.mockResolvedValue(row());
    prismaMock.approvalCategory.findUnique.mockResolvedValue({ id: 7, name: 'Hardware', managerEmails: ['avery.sample@example.com', 'jordan.test@example.com'], tiers: null });
    prismaMock.ticketApproval.update.mockImplementation(async ({ data }) => ({ ...row(), ...data }));
    prismaMock.ticketApproval.findMany.mockResolvedValue([{ id: 302, approverEmail: 'jordan.test@example.com', approverName: 'Jordan Test' }]);
    prismaMock.ticketApproval.create.mockImplementation(async ({ data }) => ({ ...data, id: 500, approverName: 'Casey Placeholder' }));
    await ticketApprovalService.forward(4100, 1, 301, { toEmail: 'casey.placeholder@example.com', note: 'Away this week' }, { email: 'avery.sample@example.com', name: 'Avery Sample' });
    const [r] = rowsOf('approval_forwarded');
    expect(r.details).toMatchObject({
      approvalId: 301, requestGroupId: 'grp-9', from: { name: 'Avery Sample', email: 'avery.sample@example.com' },
      toPeople: [{ name: 'Casey Placeholder', email: 'casey.placeholder@example.com' }], newApprovalIds: [500],
      steppedAside: [{ approvalId: 302, name: 'Jordan Test', email: 'jordan.test@example.com' }],
      summary: 'Avery Sample forwarded "Hardware" to Casey Placeholder: "Away this week"',
    });
  });
});
