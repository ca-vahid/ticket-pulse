import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * QA 12-08 #5 — what non-admins see about AI assignment, per workspace level:
 *   0 hidden · 1 top 3 names · 2 + reasoning · 3 + stages and the read-only run.
 * Reviewers and admins always see everything (scores included). Below reviewer
 * nobody ever gets a score (team-safe). Enforced server-side on the ticket
 * detail payload, the AI runs card endpoint and the read-only run view.
 *
 * QA 12-08 #4 — "Portal" is retired as a NEW pick in the app (create, Source
 * field); a ticket that carries it keeps it.
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  workspaceAccess: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  assignmentConfig: { findUnique: jest.fn() },
  assignmentPipelineRun: { findMany: jest.fn(), findFirst: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  $queryRaw: jest.fn(),
};
const ticketServiceMock = {
  getTicket: jest.fn(), listTickets: jest.fn(), getQueueStats: jest.fn(),
  createTicket: jest.fn(), updateTicketFields: jest.fn(),
};
const assignmentRepositoryMock = { getPipelineRun: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: ticketServiceMock }));
jest.unstable_mockModule('../src/services/assignmentRepository.js', () => ({ default: assignmentRepositoryMock }));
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
  levelFromConfig, aiVisibilityFor, scrubRunForLevel, withoutAiScores, invalidateAiSuggestionSetting, hideAiSuggestionsFor,
} = await import('../src/services/aiSuggestionVisibility.js');
const ticketFormConfigService = (await import('../src/services/ticketFormConfigService.js')).default;
const { isRetiredInAppSource, AGENT_SELECTABLE_SOURCES } = await import('../src/utils/ticketOrigin.js');

function buildApp(user, viewAs = null) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.session = { user: { ...user, ...(viewAs ? { viewAs } : {}) } };
    return viewAs ? runWithViewAs(viewAs, user.email, () => next()) : next();
  });
  app.use('/api/tickets', ticketsRouter);
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ success: false, message: err.message, code: err.code }));
  return app;
}

// Invented people and ticket.
const REC = {
  recommendations: [
    { techId: 4, techName: 'Rowan Example', score: 0.94, reasoning: 'Closed four VPN tickets this month.' },
    { techId: 5, techName: 'Sam Ortiz', score: 0.81, reasoning: 'Works from the same office.' },
    { techId: 6, techName: 'Lee Park', score: 0.66, reasoning: 'Has the Networking competency.' },
    { techId: 8, techName: 'Kit Fourth', score: 0.4, reasoning: 'Fourth choice.' },
  ],
  overallReasoning: 'A VPN request from the Vancouver office.',
  agentBriefingHtml: '<p>Please check the VPN client.</p>',
  confidence: 0.9,
};
const RUN = {
  id: 77, ticketId: 501, workspaceId: 7, status: 'completed', decision: 'pending_review', triggerSource: 'webhook',
  createdAt: '2026-12-08T17:00:00.000Z', decidedAt: null, assignedTechId: null, syncStatus: null,
  recommendation: REC, errorMessage: null, queuedReason: null, decidedByEmail: null,
  llmProvider: 'anthropic', llmModel: 'model-x', totalTokensUsed: 1200, totalDurationMs: 5400,
  overrideReason: 'Rowan is on leave', decisionNote: null,
  fullTranscript: '## Transcript\nRowan Example 0.94',
  steps: [{ id: 1, stepNumber: 1, stepName: 'classification', status: 'completed', durationMs: 900, tokensUsed: 300, llmPrompt: 'SECRET PROMPT', llmResponse: '{"score":0.94}', output: { score: 0.94 }, input: { a: 1 } }],
  ticket: { id: 501, workspaceId: 7, subject: 'VPN drops every hour', status: 'Open', priority: 2, createdAt: '2026-12-08T16:00:00.000Z', requester: { name: 'Jo Example', email: 'jo@example.com', department: 'Finance' } },
};
const TICKET = {
  id: 501, displayRef: 'TP-1076', origin: 'ticketpulse', subject: 'VPN drops every hour', status: 'Open', priority: 2, source: 1,
  requester: { id: 9, name: 'Jo Example', email: 'jo@example.com' }, assignedTech: null, assignedTechId: null,
  tags: [], customFields: {}, thread: [], pipelineRuns: [RUN], latestPipelineRun: RUN,
};

const ADMIN = { email: 'ada@example.com', name: 'Ada Admin', role: 'admin' };
const WS_ADMIN = { email: 'wanda@example.com', name: 'Wanda Admin', role: 'viewer' };
const REVIEWER = { email: 'rae@example.com', name: 'Rae Viewer', role: 'viewer' };
const STANDARD = { email: 'stan@example.com', name: 'Stan Dard', role: 'viewer' };
const READONLY = { email: 'rho@example.com', name: 'Rho Only', role: 'viewer' };
const AGENT = { email: 'tech@example.com', name: 'Tia Tech', role: 'agent' };

const ROLE_BY_EMAIL = {
  'wanda@example.com': 'admin', 'rae@example.com': 'reviewer', 'stan@example.com': 'viewer', 'rho@example.com': 'readonly',
};

let config = { aiSuggestionsForBasic: true, aiVisibilityLevel: null };
function setLevel(level) {
  config = { aiSuggestionsForBasic: level > 0, aiVisibilityLevel: level };
  invalidateAiSuggestionSetting();
}

beforeEach(() => {
  jest.clearAllMocks();
  config = { aiSuggestionsForBasic: true, aiVisibilityLevel: null };
  invalidateAiSuggestionSetting();
  prismaMock.workspace.findUnique.mockResolvedValue({ id: 7, defaultTimezone: 'America/Vancouver', internalDomains: [], nativeTicketingEnabled: true });
  prismaMock.workspaceAccess.findUnique.mockImplementation(({ where }) => {
    const role = ROLE_BY_EMAIL[where.email_workspaceId.email];
    return Promise.resolve(role ? { role } : null);
  });
  prismaMock.technician.findFirst.mockImplementation(({ where }) => Promise.resolve(
    String(where.email?.equals).toLowerCase() === 'tech@example.com' ? { id: 4, name: 'Tia Tech' } : null,
  ));
  prismaMock.assignmentConfig.findUnique.mockImplementation(() => Promise.resolve(config));
  prismaMock.assignmentPipelineRun.findMany.mockImplementation(() => Promise.resolve([JSON.parse(JSON.stringify(RUN))]));
  ticketServiceMock.getTicket.mockImplementation(() => Promise.resolve(JSON.parse(JSON.stringify(TICKET))));
  // A scoped read: the run only when id, ticket and workspace all match.
  prismaMock.assignmentPipelineRun.findFirst.mockImplementation(({ where }) => Promise.resolve(
    where.id === RUN.id && where.ticketId === RUN.ticketId && where.workspaceId === RUN.workspaceId
      ? JSON.parse(JSON.stringify(RUN)) : null,
  ));
});

const NON_ADMINS = [['Standard', STANDARD], ['Read-only', READONLY], ['Basic access', AGENT]];
const FULL_VIEWERS = [['super admin', ADMIN], ['workspace admin', WS_ADMIN], ['reviewer', REVIEWER]];

function expectNoScores(body) {
  expect(JSON.stringify(body)).not.toMatch(/"score"/);
  expect(JSON.stringify(body)).not.toMatch(/0\.94/);
}

describe('levelFromConfig — the default mapping', () => {
  test('no level saved: the old switch decides (off → 0 Hidden, on → 1 Top 3)', () => {
    expect(levelFromConfig(null)).toBe(1); // no config row = column defaults (switch on)
    expect(levelFromConfig({ aiSuggestionsForBasic: true, aiVisibilityLevel: null })).toBe(1);
    expect(levelFromConfig({ aiSuggestionsForBasic: false, aiVisibilityLevel: null })).toBe(0);
  });

  test('a saved level wins', () => {
    expect(levelFromConfig({ aiSuggestionsForBasic: true, aiVisibilityLevel: 3 })).toBe(3);
    expect(levelFromConfig({ aiSuggestionsForBasic: true, aiVisibilityLevel: 2 })).toBe(2);
    expect(levelFromConfig({ aiSuggestionsForBasic: false, aiVisibilityLevel: 0 })).toBe(0);
  });

  test('a garbage level falls back to the switch', () => {
    expect(levelFromConfig({ aiSuggestionsForBasic: false, aiVisibilityLevel: 9 })).toBe(0);
    expect(levelFromConfig({ aiSuggestionsForBasic: true, aiVisibilityLevel: -1 })).toBe(1);
  });

  test('reviewers and admins are full whatever the level; a failed read hides from the rest', async () => {
    setLevel(0);
    expect(await aiVisibilityFor(7, { kind: 'member', workspaceRole: 'reviewer' })).toEqual({ level: 3, full: true });
    expect(await aiVisibilityFor(7, { kind: 'admin', role: 'admin' })).toEqual({ level: 3, full: true });
    expect(await aiVisibilityFor(7, { kind: 'member', workspaceRole: 'viewer' })).toEqual({ level: 0, full: false });
    prismaMock.assignmentConfig.findUnique.mockRejectedValueOnce(new Error('db down'));
    invalidateAiSuggestionSetting();
    expect(await aiVisibilityFor(7, { kind: 'agent', workspaceRole: null })).toEqual({ level: 0, full: false });
    expect(await aiVisibilityFor(7, null)).toEqual({ level: 0, full: false });
  });

  test('hideAiSuggestionsFor is level 0 only', async () => {
    const viewer = { kind: 'member', workspaceRole: 'viewer' };
    for (const [level, hidden] of [[0, true], [1, false], [2, false], [3, false]]) {
      setLevel(level);
      expect(await hideAiSuggestionsFor(7, viewer)).toBe(hidden);
    }
  });
});

describe('scrubRunForLevel', () => {
  test('level 1: top 3 names in rank order, nothing else', () => {
    const out = scrubRunForLevel(RUN, 1);
    expect(out.recommendation).toEqual({ recommendations: [
      { techId: 4, techName: 'Rowan Example' }, { techId: 5, techName: 'Sam Ortiz' }, { techId: 6, techName: 'Lee Park' },
    ] });
    expect(out).not.toHaveProperty('steps');
    expect(out).not.toHaveProperty('overrideReason');
    expect(out).not.toHaveProperty('llmModel');
    expect(out).not.toHaveProperty('fullTranscript');
    expect(out).toMatchObject({ id: 77, status: 'completed', decision: 'pending_review', visibilityLevel: 1 });
  });

  test('level 2: + per-pick and overall reasoning, still no stages or scores', () => {
    const out = scrubRunForLevel(RUN, 2);
    expect(out.recommendation.recommendations[0]).toEqual({ techId: 4, techName: 'Rowan Example', reasoning: 'Closed four VPN tickets this month.' });
    expect(out.recommendation.overallReasoning).toBe('A VPN request from the Vancouver office.');
    expect(out.recommendation).not.toHaveProperty('agentBriefingHtml');
    expect(out.overrideReason).toBe('Rowan is on leave');
    expect(out).not.toHaveProperty('steps');
    expectNoScores(out);
  });

  test('level 3: + stage names and run facts, never prompts, step data or the transcript', () => {
    const out = scrubRunForLevel(RUN, 3);
    expect(out.steps).toEqual([{ id: 1, stepNumber: 1, stepName: 'classification', status: 'completed', durationMs: 900 }]);
    expect(out.llmModel).toBe('model-x');
    expect(out.recommendation.agentBriefingHtml).toBe('<p>Please check the VPN client.</p>');
    expect(out).not.toHaveProperty('fullTranscript');
    expect(JSON.stringify(out)).not.toMatch(/SECRET PROMPT/);
    expect(out.recommendation).not.toHaveProperty('confidence');
    expectNoScores(out);
  });

  test('level 0: nothing', () => {
    expect(scrubRunForLevel(RUN, 0)).toBeNull();
  });

  test('a recommendation stored as a JSON string still scrubs', () => {
    const out = scrubRunForLevel({ ...RUN, recommendation: { recommendations: JSON.stringify(REC.recommendations) } }, 1);
    expect(out.recommendation.recommendations.map((r) => r.techName)).toEqual(['Rowan Example', 'Sam Ortiz', 'Lee Park']);
  });

  test('withoutAiScores keeps names and order, drops scores (queue rows)', () => {
    const ai = { runId: 77, state: 'suggested', techId: 4, techName: 'Rowan Example', score: 0.94, candidates: [{ techId: 4, techName: 'Rowan Example', score: 0.94 }, { techId: 5, techName: 'Sam Ortiz', score: 0.81 }] };
    const out = withoutAiScores(ai);
    expect(out.score).toBeNull();
    expect(out.candidates.map((c) => [c.techName, c.score])).toEqual([['Rowan Example', null], ['Sam Ortiz', null]]);
    expect(ai.score).toBe(0.94); // never mutates
  });
});

describe('GET /api/tickets/:id — the detail payload per level and role', () => {
  test.each(FULL_VIEWERS)('%s gets the whole runs, scores included, at every level', async (_label, user) => {
    for (const level of [0, 1, 3]) {
      setLevel(level);
      const res = await request(buildApp(user)).get('/api/tickets/501?reconcile=0').expect(200);
      expect(res.body.data.pipelineRuns[0].recommendation.recommendations[0].score).toBe(0.94);
      expect(res.body.data.aiVisibility).toEqual({ level: 3, full: true });
    }
  });

  test.each(NON_ADMINS)('%s: level 0 hides the runs', async (_label, user) => {
    setLevel(0);
    const res = await request(buildApp(user)).get('/api/tickets/501?reconcile=0').expect(200);
    expect(res.body.data.pipelineRuns).toEqual([]);
    expect(res.body.data.latestPipelineRun).toBeNull();
    expect(res.body.data.aiSuggestionsHidden).toBe(true);
    expect(JSON.stringify(res.body)).not.toMatch(/Rowan Example/);
  });

  test.each(NON_ADMINS)('%s: level 1 gets names only — no score, no reasoning', async (_label, user) => {
    setLevel(1);
    const res = await request(buildApp(user)).get('/api/tickets/501?reconcile=0').expect(200);
    const run = res.body.data.pipelineRuns[0];
    expect(run.recommendation.recommendations.map((r) => r.techName)).toEqual(['Rowan Example', 'Sam Ortiz', 'Lee Park']);
    expect(JSON.stringify(res.body.data.pipelineRuns)).not.toMatch(/VPN tickets this month/);
    expect(res.body.data.latestPipelineRun.recommendation.recommendations).toHaveLength(3);
    expectNoScores(res.body.data.pipelineRuns);
    expect(res.body.data.aiVisibility).toEqual({ level: 1, full: false });
  });

  test.each(NON_ADMINS)('%s: level 2 adds reasoning, still no score', async (_label, user) => {
    setLevel(2);
    const res = await request(buildApp(user)).get('/api/tickets/501?reconcile=0').expect(200);
    expect(res.body.data.pipelineRuns[0].recommendation.recommendations[0].reasoning).toBe('Closed four VPN tickets this month.');
    expectNoScores(res.body.data.pipelineRuns);
  });

  test('"View as Standard" gets the Standard level (an admin trying it on)', async () => {
    setLevel(1);
    const viewAs = { mode: 'role', role: 'viewer', workspaceId: 7, by: 'ada@example.com', label: 'Standard in Accounting' };
    const res = await request(buildApp({ ...ADMIN, role: 'viewer' }, viewAs)).get('/api/tickets/501?reconcile=0').expect(200);
    expect(res.body.data.aiVisibility).toEqual({ level: 1, full: false });
    expectNoScores(res.body.data.pipelineRuns);
  });
});

describe('GET /api/tickets/:id/ai-runs — the AI runs card', () => {
  test.each(NON_ADMINS)('%s: level 0 is refused (403)', async (_label, user) => {
    setLevel(0);
    const res = await request(buildApp(user)).get('/api/tickets/501/ai-runs').expect(403);
    expect(res.body.code).toBe('ai_hidden');
    expect(prismaMock.assignmentPipelineRun.findMany).not.toHaveBeenCalled();
  });

  test.each(NON_ADMINS)('%s: levels 1–3 scrub per level', async (_label, user) => {
    setLevel(1);
    let res = await request(buildApp(user)).get('/api/tickets/501/ai-runs').expect(200);
    expect(res.body.visibility).toEqual({ level: 1, full: false });
    expect(res.body.data[0]).not.toHaveProperty('steps');
    expectNoScores(res.body.data);

    setLevel(2);
    res = await request(buildApp(user)).get('/api/tickets/501/ai-runs').expect(200);
    expect(res.body.data[0].recommendation.overallReasoning).toBe('A VPN request from the Vancouver office.');
    expect(res.body.data[0]).not.toHaveProperty('steps');

    setLevel(3);
    res = await request(buildApp(user)).get('/api/tickets/501/ai-runs').expect(200);
    expect(res.body.data[0].steps.map((s) => s.stepName)).toEqual(['classification']);
    expectNoScores(res.body.data);
  });

  test.each(FULL_VIEWERS)('%s gets the lean full runs, scores kept, even at level 0', async (_label, user) => {
    setLevel(0);
    const res = await request(buildApp(user)).get('/api/tickets/501/ai-runs').expect(200);
    expect(res.body.visibility).toEqual({ level: 3, full: true });
    expect(res.body.data[0].recommendation.recommendations[0].score).toBe(0.94);
  });

  test('runs are read for this ticket in this workspace only', async () => {
    await request(buildApp(REVIEWER)).get('/api/tickets/501/ai-runs').expect(200);
    expect(prismaMock.assignmentPipelineRun.findMany.mock.calls[0][0].where).toEqual({ ticketId: 501, workspaceId: 7 });
  });
});

describe('GET /api/tickets/:id/ai-runs/:runId — the read-only run view guard', () => {
  test.each(NON_ADMINS)('%s below level 3 is refused', async (_label, user) => {
    for (const level of [0, 1, 2]) {
      setLevel(level);
      await request(buildApp(user)).get('/api/tickets/501/ai-runs/77').expect(403);
    }
    expect(prismaMock.assignmentPipelineRun.findFirst).not.toHaveBeenCalled();
  });

  test.each(NON_ADMINS)('%s at level 3 reads it scrubbed (no scores, prompts or transcript)', async (_label, user) => {
    setLevel(3);
    const res = await request(buildApp(user)).get('/api/tickets/501/ai-runs/77').expect(200);
    expect(res.body.data.ticket.subject).toBe('VPN drops every hour');
    expect(res.body.data).not.toHaveProperty('fullTranscript');
    expect(JSON.stringify(res.body)).not.toMatch(/SECRET PROMPT/);
    expectNoScores(res.body.data);
  });

  test('the scrubbed path reads lean: no transcript, no step blobs, no deliveries, scoped to ticket + workspace', async () => {
    setLevel(3);
    await request(buildApp(STANDARD)).get('/api/tickets/501/ai-runs/77').expect(200);
    const args = prismaMock.assignmentPipelineRun.findFirst.mock.calls[0][0];
    expect(args.where).toEqual({ id: 77, ticketId: 501, workspaceId: 7 });
    expect(args.include).toBeUndefined();
    expect(args.select).not.toHaveProperty('fullTranscript');
    expect(args.select).not.toHaveProperty('notificationDeliveries');
    expect(args.select).not.toHaveProperty('aiProviderAttempts');
    expect(Object.keys(args.select.steps.select).sort()).toEqual(['durationMs', 'errorMessage', 'id', 'status', 'stepName', 'stepNumber', 'tokensUsed']);
    expect(args.select.ticket.select).toHaveProperty('subject', true);
  });

  test.each(FULL_VIEWERS)('%s reads the whole run at any level, without deliveries or provider attempts', async (_label, user) => {
    setLevel(0);
    const res = await request(buildApp(user)).get('/api/tickets/501/ai-runs/77').expect(200);
    expect(res.body.data.fullTranscript).toContain('Transcript');
    expect(res.body.visibility.full).toBe(true);
    const args = prismaMock.assignmentPipelineRun.findFirst.mock.calls[0][0];
    expect(args.include.steps).toEqual({ orderBy: { stepNumber: 'asc' } });
    expect(args.include).not.toHaveProperty('notificationDeliveries');
    expect(args.include).not.toHaveProperty('aiProviderAttempts');
  });

  test('no stale-run sweep: the repository is never asked', async () => {
    setLevel(3);
    await request(buildApp(REVIEWER)).get('/api/tickets/501/ai-runs/77').expect(200);
    await request(buildApp(STANDARD)).get('/api/tickets/501/ai-runs/77').expect(200);
    expect(assignmentRepositoryMock.getPipelineRun).not.toHaveBeenCalled();
  });

  test('a run of another ticket or workspace is a 404', async () => {
    setLevel(3);
    await request(buildApp(REVIEWER)).get('/api/tickets/502/ai-runs/77').expect(404);
    prismaMock.assignmentPipelineRun.findFirst.mockResolvedValueOnce(null);
    await request(buildApp(STANDARD)).get('/api/tickets/501/ai-runs/77').expect(404);
  });

  test('an out-of-range or malformed run id is a 404, never a 500, and never reaches the database', async () => {
    setLevel(3);
    for (const id of ['99999999999999999999', '2147483648', '0', '-4', '7e3', 'abc']) {
      await request(buildApp(REVIEWER)).get(`/api/tickets/501/ai-runs/${id}`).expect(404);
    }
    expect(prismaMock.assignmentPipelineRun.findFirst).not.toHaveBeenCalled();
  });
});

describe('QA 12-08 #4 — Portal is retired as a new pick', () => {
  test('the v1 list keeps Portal; the in-app rule retires it', () => {
    expect(AGENT_SELECTABLE_SOURCES).toContain(2); // API v1 unchanged
    expect(isRetiredInAppSource(2)).toBe(true);
    expect(isRetiredInAppSource('2')).toBe(true);
    expect(isRetiredInAppSource(1)).toBe(false);
    expect(isRetiredInAppSource(null)).toBe(false);
  });

  test('POST /api/tickets with source 2 is refused before the create', async () => {
    const res = await request(buildApp(STANDARD)).post('/api/tickets').send({ subject: 'New laptop', source: 2 }).expect(400);
    expect(res.body.message).toMatch(/Portal is retired/);
    expect(ticketServiceMock.createTicket).not.toHaveBeenCalled();
  });

  test('POST /api/tickets with another source goes through', async () => {
    ticketServiceMock.createTicket.mockResolvedValue({ id: 600 });
    await request(buildApp(STANDARD)).post('/api/tickets').send({ subject: 'New laptop', source: 3 }).expect(201);
    expect(ticketServiceMock.createTicket).toHaveBeenCalled();
  });

  test('PATCH to Portal on a ticket that is not Portal is refused', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ source: 1 });
    await request(buildApp(STANDARD)).patch('/api/tickets/501').send({ source: 2 }).expect(400);
    expect(ticketServiceMock.updateTicketFields).not.toHaveBeenCalled();
  });

  test('a Portal ticket re-sending its own source is not a new pick', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ source: 2 });
    ticketServiceMock.updateTicketFields.mockResolvedValue({ id: 501, source: 2 });
    await request(buildApp(STANDARD)).patch('/api/tickets/501').send({ source: 2 }).expect(200);
    expect(ticketServiceMock.updateTicketFields).toHaveBeenCalled();
  });

  test('PATCH without a source never reads the ticket for it', async () => {
    ticketServiceMock.updateTicketFields.mockResolvedValue({ id: 501 });
    await request(buildApp(STANDARD)).patch('/api/tickets/501').send({ priority: 3 }).expect(200);
    expect(prismaMock.ticket.findFirst).not.toHaveBeenCalled();
  });

  test('the new-ticket form: a saved Portal default resolves to Agent, and cannot be saved again', async () => {
    expect(ticketFormConfigService.resolve({ defaultSource: 2 }).defaultSource).toBe(103);
    expect(ticketFormConfigService.resolve({ defaultSource: 3 }).defaultSource).toBe(3);
    await expect(ticketFormConfigService.update(7, { defaultSource: 2 })).rejects.toThrow(/selectable arrival channels/);
  });
});
