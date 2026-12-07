import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * Perf Phase 2D — the ticket page's routes:
 *  GET /api/tickets/:id            paged thread (threadView 'page') + closed-tab counts
 *  GET /api/tickets/:id/thread     "Load earlier messages"
 *  GET /api/tickets/:id/related    cached; ?fresh=1 recomputes
 *  GET /api/tickets/:id/entries/:entryId/full-mail
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  workspaceAccess: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  assignmentConfig: { findUnique: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  $queryRaw: jest.fn(),
};
const ticketServiceMock = {
  getTicket: jest.fn(), detailSideCounts: jest.fn(), getThreadPage: jest.fn(), relatedTickets: jest.fn(), getQuotedOriginal: jest.fn(),
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: ticketServiceMock }));
jest.unstable_mockModule('../src/services/ticketWorkflowRunsService.js', () => ({ default: {}, listTicketWorkflowRuns: jest.fn().mockResolvedValue([]) }));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { evaluate: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: { listForTicket: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  default: { emitTicketEvent: jest.fn(), emitTicketLifecycleNotifications: jest.fn() },
}));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: { sendEmail: jest.fn() } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({ default: { runPipeline: jest.fn() } }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { getUserProfile: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({
  default: { enqueueTicketCreate: jest.fn(), enqueueFieldSync: jest.fn(), enqueueThreadEntry: jest.fn(), getClient: jest.fn(), getInteractiveClient: jest.fn() },
}));
jest.unstable_mockModule('../src/services/ticketMergeService.js', () => ({ default: { mergedInto: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/scheduledTicketService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/customFieldService.js', () => ({ default: { listDefinitions: jest.fn().mockResolvedValue([]) } }));
jest.unstable_mockModule('../src/middleware/workspace.js', () => ({
  requireWorkspace: (req, _res, next) => { req.workspaceId = 7; next(); },
}));

const { default: ticketsRouter } = await import('../src/routes/tickets.routes.js');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: { email: 'ada@example.com', name: 'Ada Admin', role: 'admin' } }; next(); });
  app.use('/api/tickets', ticketsRouter);
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ success: false, message: err.message }));
  return app;
}

const TICKET = {
  id: 501, displayRef: 'TP-1076', origin: 'ticketpulse', subject: 'Invoice question', status: 'Open', priority: 2,
  requesterId: 9, requester: { id: 9, name: 'Sam Ortiz', email: 'sortiz@example.com' }, assignedTechId: null,
  thread: [{ id: 1, eventType: 'original_email', meta: {} }], threadPage: { pageSize: 50, hasEarlier: false, before: null },
  pipelineRuns: [], latestPipelineRun: null,
};

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.workspace.findUnique.mockResolvedValue({ id: 7, defaultTimezone: 'America/Vancouver', internalDomains: [] });
  prismaMock.workspaceAccess.findUnique.mockResolvedValue(null);
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.assignmentConfig.findUnique.mockResolvedValue({ aiSuggestionsForBasic: true });
  ticketServiceMock.getTicket.mockImplementation(() => Promise.resolve(JSON.parse(JSON.stringify(TICKET))));
  ticketServiceMock.detailSideCounts.mockResolvedValue({ relationCounts: { links: 2, openTasks: 1 }, sameRequesterCount: 4 });
});

describe('GET /api/tickets/:id', () => {
  test('asks for the paged thread and adds the closed-tab counts', async () => {
    const res = await request(buildApp()).get('/api/tickets/501?reconcile=0').expect(200);
    expect(ticketServiceMock.getTicket).toHaveBeenCalledWith(501, 7, { reconcile: false, threadView: 'page' });
    expect(res.body.data).toMatchObject({ threadPage: { hasEarlier: false }, relationCounts: { links: 2, openTasks: 1 }, sameRequesterCount: 4 });
  });

  test('a failed count never fails the page', async () => {
    ticketServiceMock.detailSideCounts.mockRejectedValue(new Error('db'));
    const res = await request(buildApp()).get('/api/tickets/501').expect(200);
    expect(res.body.data.id).toBe(501);
    expect(res.body.data).not.toHaveProperty('relationCounts');
  });
});

describe('GET /api/tickets/:id/thread', () => {
  test('passes the cursor (and an optional limit) through', async () => {
    ticketServiceMock.getThreadPage.mockResolvedValue({ entries: [{ id: 3 }], page: { hasEarlier: false, before: null } });
    const before = '2026-11-21T10:00:00.000Z,60';
    const res = await request(buildApp()).get(`/api/tickets/501/thread?before=${encodeURIComponent(before)}`).expect(200);
    expect(ticketServiceMock.getThreadPage).toHaveBeenCalledWith(501, 7, { before, limit: undefined });
    expect(res.body.data.entries).toEqual([{ id: 3 }]);
    await request(buildApp()).get(`/api/tickets/501/thread?before=${encodeURIComponent(before)}&limit=20`).expect(200);
    expect(ticketServiceMock.getThreadPage).toHaveBeenLastCalledWith(501, 7, { before, limit: 20 });
  });
});

describe('GET /api/tickets/:id/related', () => {
  test('cached by default; ?fresh=1 asks for a recompute', async () => {
    ticketServiceMock.relatedTickets.mockResolvedValue({ sameRequester: [], nearDuplicates: [], similarByContent: [] });
    await request(buildApp()).get('/api/tickets/501/related').expect(200);
    expect(ticketServiceMock.relatedTickets).toHaveBeenLastCalledWith(501, 7, { fresh: false });
    await request(buildApp()).get('/api/tickets/501/related?fresh=1').expect(200);
    expect(ticketServiceMock.relatedTickets).toHaveBeenLastCalledWith(501, 7, { fresh: true });
  });
});

describe('GET /api/tickets/:id/entries/:entryId/full-mail', () => {
  test('returns the trimmed reply\'s whole e-mail', async () => {
    ticketServiceMock.getQuotedOriginal.mockResolvedValue({ entryId: 61, html: '<p>all of it</p>' });
    const res = await request(buildApp()).get('/api/tickets/501/entries/61/full-mail').expect(200);
    expect(ticketServiceMock.getQuotedOriginal).toHaveBeenCalledWith(501, 7, '61');
    expect(res.body.data.html).toBe('<p>all of it</p>');
  });
});
