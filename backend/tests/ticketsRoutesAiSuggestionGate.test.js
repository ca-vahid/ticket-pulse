import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * QA 12-03 #1 — a workspace that keeps AI suggestions to reviewers and admins
 * (assignment_configs.ai_suggestions_for_basic = false) must not ship them in
 * the ticket detail payload either (the preview drawer showed "AI suggests …
 * 94%" to someone viewing as Standard). The list already hid them.
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  workspaceAccess: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  assignmentConfig: { findUnique: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  $queryRaw: jest.fn(),
};
const ticketServiceMock = { getTicket: jest.fn(), listTickets: jest.fn(), getQueueStats: jest.fn() };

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
const { runWithViewAs } = await import('../src/services/viewAsContext.js');
const {
  hideAiSuggestionsFor, actorAlwaysSeesAiSuggestions, withoutAiSuggestions, withoutAwaitingApproval, invalidateAiSuggestionSetting,
} = await import('../src/services/aiSuggestionVisibility.js');

/** user: the session user; viewAs: an optional "View as" marker. */
function buildApp(user, viewAs = null) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { user: { ...user, ...(viewAs ? { viewAs } : {}) } };
    return viewAs ? runWithViewAs(viewAs, user.email, () => next()) : next();
  });
  app.use('/api/tickets', ticketsRouter);
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ success: false, message: err.message }));
  return app;
}

const RUN = {
  id: 77, status: 'completed', decision: 'pending_review', triggerSource: 'webhook',
  recommendation: { recommendations: [{ techId: 4, techName: 'Rowan Example', score: 0.94 }] },
};
const TICKET = {
  id: 501, displayRef: 'TP-1076', origin: 'ticketpulse', subject: 'Invoice question', status: 'Open', priority: 2,
  requester: { id: 9, name: 'Sam Ortiz', email: 'sortiz@example.com' }, assignedTech: null, assignedTechId: null,
  tags: [], customFields: {}, thread: [], pipelineRuns: [RUN], latestPipelineRun: RUN,
};

const ADMIN = { email: 'ada@example.com', name: 'Ada Admin', role: 'admin' };
const STANDARD = { email: 'stan@example.com', name: 'Stan Dard', role: 'viewer' };
const REVIEWER = { email: 'rae@example.com', name: 'Rae Viewer', role: 'viewer' };
const AGENT = { email: 'tech@example.com', name: 'Tia Tech', role: 'agent' };

function accessRoleFor(email) {
  return { 'stan@example.com': 'viewer', 'rae@example.com': 'reviewer' }[email] || null;
}

beforeEach(() => {
  jest.clearAllMocks();
  invalidateAiSuggestionSetting(); // the switch is cached per workspace
  ticketServiceMock.getQueueStats.mockResolvedValue({ open: 12, unassigned: 3, awaitingApproval: 4 });
  prismaMock.workspace.findUnique.mockResolvedValue({ id: 7, defaultTimezone: 'America/Vancouver', internalDomains: [] });
  prismaMock.workspaceAccess.findUnique.mockImplementation(({ where }) => {
    const role = accessRoleFor(where.email_workspaceId.email);
    return Promise.resolve(role ? { role } : null);
  });
  prismaMock.technician.findFirst.mockImplementation(({ where }) => Promise.resolve(
    String(where.email?.equals).toLowerCase() === 'tech@example.com' ? { id: 4, name: 'Tia Tech' } : null,
  ));
  prismaMock.assignmentConfig.findUnique.mockResolvedValue({ aiSuggestionsForBasic: false });
  ticketServiceMock.getTicket.mockImplementation(() => Promise.resolve(JSON.parse(JSON.stringify(TICKET))));
  ticketServiceMock.listTickets.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 25 });
});

function expectNoAi(body) {
  expect(body.data.pipelineRuns).toEqual([]);
  expect(body.data.latestPipelineRun).toBeNull();
  expect(body.data.aiSuggestionsHidden).toBe(true);
  expect(JSON.stringify(body)).not.toMatch(/Rowan Example/);
}

function expectAi(body) {
  expect(body.data.pipelineRuns).toHaveLength(1);
  expect(body.data.latestPipelineRun.id).toBe(77);
  expect(body.data.aiSuggestionsHidden).toBeUndefined();
}

describe('GET /api/tickets/:id — AI suggestion gate (QA 12-03 #1)', () => {
  test('switch off: a Standard member gets no AI runs or recommendation', async () => {
    const res = await request(buildApp(STANDARD)).get('/api/tickets/501?reconcile=0').expect(200);
    expectNoAi(res.body);
  });

  test('switch off: a basic-access technician (no access row) gets none either', async () => {
    const res = await request(buildApp(AGENT)).get('/api/tickets/501?reconcile=0').expect(200);
    expectNoAi(res.body);
  });

  test('switch off: a super admin "viewing as Standard" gets none (the QA case)', async () => {
    const viewAs = { mode: 'role', role: 'viewer', workspaceId: 7, by: 'ada@example.com', label: 'Standard in Accounting' };
    const res = await request(buildApp({ ...ADMIN, role: 'viewer' }, viewAs)).get('/api/tickets/501?reconcile=0').expect(200);
    expectNoAi(res.body);
  });

  test('switch off: reviewers and admins still get the AI runs', async () => {
    expectAi((await request(buildApp(REVIEWER)).get('/api/tickets/501').expect(200)).body);
    expectAi((await request(buildApp(ADMIN)).get('/api/tickets/501').expect(200)).body);
  });

  test('switch off: an admin viewing as Reviewer still gets them', async () => {
    const viewAs = { mode: 'role', role: 'reviewer', workspaceId: 7, by: 'ada@example.com', label: 'Reviewer in Accounting' };
    const res = await request(buildApp({ ...ADMIN, role: 'viewer' }, viewAs)).get('/api/tickets/501').expect(200);
    expectAi(res.body);
  });

  test('switch on (the default): Standard and basic-access see the suggestion', async () => {
    prismaMock.assignmentConfig.findUnique.mockResolvedValue({ aiSuggestionsForBasic: true });
    expectAi((await request(buildApp(STANDARD)).get('/api/tickets/501').expect(200)).body);
    expectAi((await request(buildApp(AGENT)).get('/api/tickets/501').expect(200)).body);
  });

  test('the list passes the same actor, so listTickets applies the same rule', async () => {
    await request(buildApp(STANDARD)).get('/api/tickets').expect(200);
    const opts = ticketServiceMock.listTickets.mock.calls[0][2];
    expect(opts.actor).toMatchObject({ email: 'stan@example.com', kind: 'member', workspaceRole: 'viewer' });
  });

  test('the CSV export passes the actor too', async () => {
    await request(buildApp(STANDARD)).get('/api/tickets/export.csv').expect(200);
    const opts = ticketServiceMock.listTickets.mock.calls[0][2];
    expect(opts.actor).toMatchObject({ email: 'stan@example.com', workspaceRole: 'viewer' });
  });
});

describe('GET /api/tickets/stats — "awaiting AI approval" count (QA 12-03 #1 review)', () => {
  test('a Standard member gets the stats without awaitingApproval; a reviewer keeps it', async () => {
    const std = await request(buildApp(STANDARD)).get('/api/tickets/stats?probe=1').expect(200);
    expect(std.body.data).toEqual({ open: 12, unassigned: 3 });
    // Same URL, same workspace — a cache hit — and the reviewer still sees the count:
    // the shared cache keeps the full body; stripping happens on the way out.
    const rev = await request(buildApp(REVIEWER)).get('/api/tickets/stats?probe=1').expect(200);
    expect(rev.body.data.awaitingApproval).toBe(4);
    expect(ticketServiceMock.getQueueStats).toHaveBeenCalledTimes(1);
  });

  test('a cache hit filled by a reviewer is still stripped for a hidden viewer', async () => {
    await request(buildApp(REVIEWER)).get('/api/tickets/stats?probe=2').expect(200);
    const agent = await request(buildApp(AGENT)).get('/api/tickets/stats?probe=2').expect(200);
    expect(agent.body.data).not.toHaveProperty('awaitingApproval');
    expect(ticketServiceMock.getQueueStats).toHaveBeenCalledTimes(1);
  });

  test('switch on: Standard keeps the count', async () => {
    prismaMock.assignmentConfig.findUnique.mockResolvedValue({ aiSuggestionsForBasic: true });
    const res = await request(buildApp(STANDARD)).get('/api/tickets/stats?probe=3').expect(200);
    expect(res.body.data.awaitingApproval).toBe(4);
  });
});

describe('aiSuggestionVisibility', () => {
  test('only reviewers and admins always see suggestions', () => {
    expect(actorAlwaysSeesAiSuggestions({ kind: 'admin', role: 'admin' })).toBe(true);
    expect(actorAlwaysSeesAiSuggestions({ kind: 'member', workspaceRole: 'admin' })).toBe(true);
    expect(actorAlwaysSeesAiSuggestions({ kind: 'member', workspaceRole: 'reviewer' })).toBe(true);
    expect(actorAlwaysSeesAiSuggestions({ kind: 'member', workspaceRole: 'viewer' })).toBe(false);
    expect(actorAlwaysSeesAiSuggestions({ kind: 'member', workspaceRole: 'readonly' })).toBe(false);
    expect(actorAlwaysSeesAiSuggestions({ kind: 'agent', workspaceRole: null })).toBe(false);
    // A personal API key's actor (capped role) follows the same rule.
    expect(actorAlwaysSeesAiSuggestions({ kind: 'member', role: 'viewer', workspaceRole: 'viewer', via: { kind: 'personal_key' } })).toBe(false);
  });

  test('fails closed: a config read failure hides from non-reviewers; reviewers and admins still see', async () => {
    prismaMock.assignmentConfig.findUnique.mockRejectedValue(new Error('db down'));
    expect(await hideAiSuggestionsFor(7, { kind: 'member', workspaceRole: 'viewer' })).toBe(true);
    expect(await hideAiSuggestionsFor(7, { kind: 'agent', workspaceRole: null })).toBe(true);
    expect(await hideAiSuggestionsFor(7, { kind: 'member', workspaceRole: 'reviewer' })).toBe(false);
    expect(await hideAiSuggestionsFor(7, { kind: 'admin', role: 'admin' })).toBe(false);
    // A failed read is not cached: the next read decides afresh.
    prismaMock.assignmentConfig.findUnique.mockResolvedValue({ aiSuggestionsForBasic: true });
    expect(await hideAiSuggestionsFor(7, { kind: 'member', workspaceRole: 'viewer' })).toBe(false);
  });

  test('no actor = hidden (fail closed), without reading the config', async () => {
    expect(actorAlwaysSeesAiSuggestions(null)).toBe(false);
    expect(await hideAiSuggestionsFor(7, null)).toBe(true);
    expect(prismaMock.assignmentConfig.findUnique).not.toHaveBeenCalled();
  });

  test('the switch is read once per workspace while cached; invalidate re-reads it', async () => {
    const viewer = { kind: 'member', workspaceRole: 'viewer' };
    expect(await hideAiSuggestionsFor(7, viewer)).toBe(true);
    expect(await hideAiSuggestionsFor(7, viewer)).toBe(true);
    expect(prismaMock.assignmentConfig.findUnique).toHaveBeenCalledTimes(1);
    prismaMock.assignmentConfig.findUnique.mockResolvedValue({ aiSuggestionsForBasic: true });
    invalidateAiSuggestionSetting(7);
    expect(await hideAiSuggestionsFor(7, viewer)).toBe(false);
    expect(prismaMock.assignmentConfig.findUnique).toHaveBeenCalledTimes(2);
  });

  test('withoutAwaitingApproval copies, never mutates the (cached) body', () => {
    const body = { success: true, data: { open: 1, awaitingApproval: 2 } };
    expect(withoutAwaitingApproval(body)).toEqual({ success: true, data: { open: 1 } });
    expect(body.data.awaitingApproval).toBe(2);
  });

  test('withoutAiSuggestions keeps the rest of the ticket', () => {
    const out = withoutAiSuggestions({ id: 1, subject: 'x', pipelineRuns: [RUN], latestPipelineRun: RUN });
    expect(out).toEqual({ id: 1, subject: 'x', pipelineRuns: [], latestPipelineRun: null, aiSuggestionsHidden: true });
  });
});
