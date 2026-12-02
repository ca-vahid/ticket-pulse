import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * QA 12-01 — GET /api/approvals/waiting-on-me (same gate as the approvals
 * inbox: a workspace member or an active technician), and the Approvals tab's
 * GET /api/tickets/:id/approvals/messages gaining `waitingOnMe`.
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  workspaceAccess: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  $queryRaw: jest.fn(),
};
const questionsMock = { waitingOnMe: jest.fn(), waitingOnMeForTicket: jest.fn() };
const conversationMock = { listForTicket: jest.fn() };
const workspaceRepoMock = { getAccessRole: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { evaluate: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: { listForTicket: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: { emitTicketEvent: jest.fn(), emitTicketLifecycleNotifications: jest.fn() } }));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: { sendEmail: jest.fn() } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({ default: { runPipeline: jest.fn() } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: { enqueueTicketCreate: jest.fn(), enqueueFieldSync: jest.fn(), enqueueThreadEntry: jest.fn(), getClient: jest.fn(), getInteractiveClient: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketMergeService.js', () => ({ default: { mergedInto: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/scheduledTicketService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/workspaceRepository.js', () => ({ default: workspaceRepoMock }));
jest.unstable_mockModule('../src/services/approvalQuestionService.js', () => ({ ...questionsMock, default: questionsMock }));
jest.unstable_mockModule('../src/services/approvalConversationService.js', () => ({ default: conversationMock }));
jest.unstable_mockModule('../src/middleware/workspace.js', () => ({
  requireWorkspace: (req, _res, next) => { req.workspaceId = 7; next(); },
}));

const { default: ticketsRouter, approvalsRouter } = await import('../src/routes/tickets.routes.js');

let user = { email: 'Robin.Example@example.com', name: 'Robin Example', role: 'user' };
function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user }; next(); });
  app.use('/api/approvals', approvalsRouter);
  app.use('/api/tickets', ticketsRouter);
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ success: false, message: err.message }));
  return app;
}

const ITEM = { ticketId: 4100, ticketRef: 'TP-55', subject: 'Second monitor', approvalId: 301, questionId: 77, excerpt: 'Which desk?', askedByName: 'Avery Sample', askedAt: '2025-03-04T02:59:00.000Z' };

beforeEach(() => {
  jest.clearAllMocks();
  user = { email: 'Robin.Example@example.com', name: 'Robin Example', role: 'user' };
  workspaceRepoMock.getAccessRole.mockResolvedValue(null);
  prismaMock.technician.findFirst.mockResolvedValue({ id: 12, name: 'Robin Example' }); // an agent: no access row, active technician
  questionsMock.waitingOnMe.mockResolvedValue([ITEM]);
  questionsMock.waitingOnMeForTicket.mockResolvedValue({ questionId: 77, askedByName: 'Avery Sample', askedAt: ITEM.askedAt, excerpt: 'Which desk?' });
  conversationMock.listForTicket.mockResolvedValue([{ id: 77, kind: 'question' }]);
});

test('GET /api/approvals/waiting-on-me: the signed-in person\'s questions, in the contract shape', async () => {
  const res = await request(buildApp()).get('/api/approvals/waiting-on-me').expect(200);
  expect(res.body).toEqual({ success: true, data: { items: [ITEM] } });
  expect(questionsMock.waitingOnMe).toHaveBeenCalledWith(7, 'robin.example@example.com');
});

test('the same answer under /api/tickets/approvals/waiting-on-me', async () => {
  const res = await request(buildApp()).get('/api/tickets/approvals/waiting-on-me').expect(200);
  expect(res.body.data.items).toEqual([ITEM]);
});

test('someone with no access to the workspace gets a 403, never anyone else\'s list', async () => {
  prismaMock.technician.findFirst.mockResolvedValue(null);
  await request(buildApp()).get('/api/approvals/waiting-on-me').expect(403);
  expect(questionsMock.waitingOnMe).not.toHaveBeenCalled();
});

test('the Approvals tab payload keeps data as the list and adds waitingOnMe', async () => {
  const res = await request(buildApp()).get('/api/tickets/4100/approvals/messages').expect(200);
  expect(res.body).toEqual({
    success: true,
    data: [{ id: 77, kind: 'question' }],
    waitingOnMe: { questionId: 77, askedByName: 'Avery Sample', askedAt: ITEM.askedAt, excerpt: 'Which desk?' },
  });
  expect(questionsMock.waitingOnMeForTicket).toHaveBeenCalledWith(7, 'robin.example@example.com', 4100);
  questionsMock.waitingOnMeForTicket.mockResolvedValue(null);
  const none = await request(buildApp()).get('/api/tickets/4100/approvals/messages').expect(200);
  expect(none.body.waitingOnMe).toBeNull();
});
