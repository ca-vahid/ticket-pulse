import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * Phase DB: duplicateBurstEnabled on the assignment-config API.
 *  - GET /config defaults the field to TRUE when no config row exists yet;
 *  - PUT /config accepts the field, boolean-coerces it (!!), and omits it
 *    from the update entirely when the caller doesn't send it.
 */

const assignmentRepositoryMock = {
  getConfig: jest.fn(),
  upsertConfig: jest.fn(),
};

const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
const categoryStatusMock = jest.fn(() => ({ mode: 'legacy', source: 'default' }));

const requireAdminMock = jest.fn((req, res, next) => {
  req.session = { user: { email: 'admin@test', role: 'admin' } };
  return next();
});

const stub = () => ({ default: {} });
jest.unstable_mockModule('../src/middleware/errorHandler.js', () => ({
  asyncHandler: (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
}));
jest.unstable_mockModule('../src/services/assignmentRepository.js', () => ({ default: assignmentRepositoryMock }));
jest.unstable_mockModule('../src/services/competencyRepository.js', stub);
jest.unstable_mockModule('../src/services/agentCompetencyService.js', stub);
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', stub);
jest.unstable_mockModule('../src/services/competencyAnalysisService.js', stub);
jest.unstable_mockModule('../src/services/competencyPromptRepository.js', stub);
jest.unstable_mockModule('../src/services/freshServiceActionService.js', stub);
jest.unstable_mockModule('../src/services/competencyFeedbackService.js', stub);
jest.unstable_mockModule('../src/services/assignmentDailyReviewService.js', stub);
jest.unstable_mockModule('../src/services/assignmentDailyReviewConsolidationService.js', stub);
jest.unstable_mockModule('../src/services/assignmentCorrectionService.js', stub);
jest.unstable_mockModule('../src/services/skillHierarchyService.js', stub);
jest.unstable_mockModule('../src/services/ticketReclassificationService.js', stub);
jest.unstable_mockModule('../src/services/syncService.js', stub);
jest.unstable_mockModule('../src/services/emailPollingService.js', () => ({
  default: { startForWorkspace: jest.fn(), stopForWorkspace: jest.fn() },
}));
jest.unstable_mockModule('../src/services/promptRepository.js', stub);
jest.unstable_mockModule('../src/services/priorityBackfillService.js', stub);
jest.unstable_mockModule('../src/services/workspaceWebhookService.js', stub);
jest.unstable_mockModule('../src/services/aiProviders/providerGateway.js', () => ({
  default: { isConfigured: jest.fn(() => true) },
}));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({
  default: { isConfigured: jest.fn(() => false) },
}));
jest.unstable_mockModule('../src/services/availabilityService.js', stub);
jest.unstable_mockModule('../src/services/settingsRepository.js', stub);
jest.unstable_mockModule('../src/integrations/freshservice.js', () => ({ createFreshServiceClient: jest.fn() }));
jest.unstable_mockModule('../src/integrations/freshserviceTransformer.js', () => ({ analyzeTicketActivities: jest.fn() }));
jest.unstable_mockModule('../src/utils/timezone.js', () => ({ convertToTimezone: jest.fn() }));
jest.unstable_mockModule('../src/utils/anthropicModels.js', () => ({ DEFAULT_ANTHROPIC_MODEL: 'claude-test' }));
jest.unstable_mockModule('../src/utils/aiProviders.js', () => ({
  normalizeAiModel: jest.fn((m) => m),
  providerForModel: jest.fn(() => 'anthropic'),
}));
jest.unstable_mockModule('../src/utils/sseDisconnect.js', () => ({ attachSseDisconnectAbort: jest.fn() }));
jest.unstable_mockModule('../src/middleware/auth.js', () => ({
  requireAdmin: requireAdminMock,
  requireReviewer: (req, res, next) => next(),
}));
jest.unstable_mockModule('../src/config/index.js', () => ({ default: { freshservice: { domain: 'test' } } }));
jest.unstable_mockModule('../src/utils/workspaceFeatureFlags.js', () => ({
  isSkillHierarchyWorkspace: () => true,
  isCanonicalCategoryWorkspace: () => true,
  isFsTaxonomySyncWorkspace: () => true,
  categorySystemStatus: categoryStatusMock,
}));
const prismaMock = { technician: { count: jest.fn() } };
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));

const { default: assignmentRouter } = await import('../src/routes/assignment.routes.js');

function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = 1; next(); });
  app.use('/assignment', assignmentRouter);
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode || 500).json({ success: false, error: err.message });
  });
  return app;
}

describe('assignment config duplicateBurstEnabled', () => {
  const app = buildApp();

  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('GET /config defaults duplicateBurstEnabled to true when no config row exists', async () => {
    assignmentRepositoryMock.getConfig.mockResolvedValue(null);

    const res = await request(app).get('/assignment/config');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.duplicateBurstEnabled).toBe(true);
  });

  test('GET /config passes through a stored false', async () => {
    assignmentRepositoryMock.getConfig.mockResolvedValue({ isEnabled: true, duplicateBurstEnabled: false });

    const res = await request(app).get('/assignment/config');

    expect(res.status).toBe(200);
    expect(res.body.data.duplicateBurstEnabled).toBe(false);
  });

  // QA 12-01 #1: the per-workspace category system, for the Settings switch.
  test('GET /config reports categorySystem { mode, source, canChange } — locked when env sets it', async () => {
    assignmentRepositoryMock.getConfig.mockResolvedValue(null);
    let res = await request(app).get('/assignment/config');
    expect(res.body.categorySystem).toEqual({ mode: 'legacy', source: 'default', canChange: true });
    expect(categoryStatusMock).toHaveBeenCalledWith(1);
    categoryStatusMock.mockReturnValueOnce({ mode: 'modern', source: 'setting' });
    res = await request(app).get('/assignment/config');
    expect(res.body.categorySystem).toEqual({ mode: 'modern', source: 'setting', canChange: true });
    categoryStatusMock.mockReturnValueOnce({ mode: 'modern', source: 'env' });
    res = await request(app).get('/assignment/config');
    expect(res.body.categorySystem).toEqual({ mode: 'modern', source: 'env', canChange: false });
  });

  // QA 12-03 #2: the panel warns when no active technician has a competency.
  test('GET /config reports competencyCoverage { activeTechnicians, withCompetencies }', async () => {
    assignmentRepositoryMock.getConfig.mockResolvedValue({ isEnabled: false, autoAssign: true });
    prismaMock.technician.count
      .mockResolvedValueOnce(5) // active
      .mockResolvedValueOnce(0); // with ≥1 competency
    const res = await request(app).get('/assignment/config');
    expect(res.status).toBe(200);
    expect(res.body.competencyCoverage).toEqual({ activeTechnicians: 5, withCompetencies: 0 });
    expect(prismaMock.technician.count).toHaveBeenCalledWith({ where: { workspaceId: 1, isActive: true } });
    expect(prismaMock.technician.count).toHaveBeenCalledWith({ where: { workspaceId: 1, isActive: true, competencies: { some: { competencyCategory: { isActive: true } } } } });
  });

  test('GET /config: a failed count is null, never a failed panel', async () => {
    assignmentRepositoryMock.getConfig.mockResolvedValue(null);
    prismaMock.technician.count.mockRejectedValue(new Error('db down'));
    const res = await request(app).get('/assignment/config');
    expect(res.status).toBe(200);
    expect(res.body.competencyCoverage).toBeNull();
    prismaMock.technician.count.mockReset();
  });

  test('PUT /config round-trips the toggle with boolean coercion', async () => {
    assignmentRepositoryMock.upsertConfig.mockImplementation(async (_wsId, data) => ({ id: 1, ...data }));

    const offRes = await request(app).put('/assignment/config').send({ duplicateBurstEnabled: false });
    expect(offRes.status).toBe(200);
    expect(assignmentRepositoryMock.upsertConfig).toHaveBeenCalledWith(1, { duplicateBurstEnabled: false });
    expect(offRes.body.data.duplicateBurstEnabled).toBe(false);

    // Truthy non-boolean input coerces to a real boolean (!! convention).
    await request(app).put('/assignment/config').send({ duplicateBurstEnabled: 1 });
    expect(assignmentRepositoryMock.upsertConfig).toHaveBeenLastCalledWith(1, { duplicateBurstEnabled: true });
  });

  // QA 12-08 #5: "What non-admins see about AI assignment".
  test('GET /config reports the AI visibility level as it applies today', async () => {
    assignmentRepositoryMock.getConfig.mockResolvedValue(null);
    let res = await request(app).get('/assignment/config');
    expect(res.body.data.aiVisibilityLevel).toBe(1); // no row: switch default on → Top 3
    assignmentRepositoryMock.getConfig.mockResolvedValue({ aiSuggestionsForBasic: false, aiVisibilityLevel: null });
    res = await request(app).get('/assignment/config');
    expect(res.body.data.aiVisibilityLevel).toBe(0);
    assignmentRepositoryMock.getConfig.mockResolvedValue({ aiSuggestionsForBasic: true, aiVisibilityLevel: null });
    res = await request(app).get('/assignment/config');
    expect(res.body.data.aiVisibilityLevel).toBe(1);
    assignmentRepositoryMock.getConfig.mockResolvedValue({ aiSuggestionsForBasic: true, aiVisibilityLevel: 3 });
    res = await request(app).get('/assignment/config');
    expect(res.body.data.aiVisibilityLevel).toBe(3);
  });

  test('PUT /config saves a level and keeps the old switch in step', async () => {
    assignmentRepositoryMock.upsertConfig.mockImplementation(async (_wsId, data) => ({ id: 1, ...data }));
    await request(app).put('/assignment/config').send({ aiVisibilityLevel: 2, aiSuggestionsForBasic: true }).expect(200);
    expect(assignmentRepositoryMock.upsertConfig).toHaveBeenLastCalledWith(1, { aiVisibilityLevel: 2, aiSuggestionsForBasic: true });
    await request(app).put('/assignment/config').send({ aiVisibilityLevel: 3 }).expect(200);
    expect(assignmentRepositoryMock.upsertConfig).toHaveBeenLastCalledWith(1, { aiVisibilityLevel: 3, aiSuggestionsForBasic: true });
    await request(app).put('/assignment/config').send({ aiVisibilityLevel: 0 }).expect(200);
    expect(assignmentRepositoryMock.upsertConfig).toHaveBeenLastCalledWith(1, { aiVisibilityLevel: 0, aiSuggestionsForBasic: false });
  });

  test('PUT /config: a stale tab whose level and switch disagree — the switch wins', async () => {
    assignmentRepositoryMock.upsertConfig.mockImplementation(async (_wsId, data) => ({ id: 1, ...data }));
    // Switch OFF beats a level above Hidden.
    await request(app).put('/assignment/config').send({ aiVisibilityLevel: 2, aiSuggestionsForBasic: false }).expect(200);
    expect(assignmentRepositoryMock.upsertConfig).toHaveBeenLastCalledWith(1, { aiVisibilityLevel: 0, aiSuggestionsForBasic: false });
    // Switch ON beats Hidden: the level is derived from the switch again.
    await request(app).put('/assignment/config').send({ aiVisibilityLevel: 0, aiSuggestionsForBasic: true }).expect(200);
    expect(assignmentRepositoryMock.upsertConfig).toHaveBeenLastCalledWith(1, { aiVisibilityLevel: null, aiSuggestionsForBasic: true });
  });

  test('PUT /config: the old switch alone clears the level (derived again)', async () => {
    assignmentRepositoryMock.upsertConfig.mockImplementation(async (_wsId, data) => ({ id: 1, ...data }));
    await request(app).put('/assignment/config').send({ aiSuggestionsForBasic: false }).expect(200);
    expect(assignmentRepositoryMock.upsertConfig).toHaveBeenLastCalledWith(1, { aiSuggestionsForBasic: false, aiVisibilityLevel: null });
  });

  test('PUT /config refuses a level outside 0–3', async () => {
    const res = await request(app).put('/assignment/config').send({ aiVisibilityLevel: 7 });
    expect(res.status).toBe(400);
    expect(assignmentRepositoryMock.upsertConfig).not.toHaveBeenCalled();
  });

  test('PUT /config leaves the field untouched when not sent', async () => {
    assignmentRepositoryMock.upsertConfig.mockResolvedValue({ id: 1, autoCloseNoise: true });

    const res = await request(app).put('/assignment/config').send({ autoCloseNoise: true });

    expect(res.status).toBe(200);
    expect(assignmentRepositoryMock.upsertConfig).toHaveBeenCalledWith(1, { autoCloseNoise: true });
    expect(assignmentRepositoryMock.upsertConfig.mock.calls[0][1]).not.toHaveProperty('duplicateBurstEnabled');
  });
});
