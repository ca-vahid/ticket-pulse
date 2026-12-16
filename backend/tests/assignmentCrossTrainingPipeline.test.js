import { jest } from '@jest/globals';

/**
 * Cross-training in the pipeline (QA 12-15 item 2), with the REAL
 * cross-training service and its settings in a fake app_settings store.
 *
 *   off      nothing saved, or every rule off: the run is exactly the same —
 *            same update, same steps, same prompt, same events;
 *   prompt   a rule on asks the AI for the level only (Level match off);
 *   Shadow   the record and a step; nobody's ticket changes;
 *   Live     the learner is assigned (auto) or suggested first (PA's
 *            suggest-only), the share pick gives way and is released;
 *   never    advanced/expert, urgent, escalation, leave and shift give the
 *            same assignee on and off.
 * Harness from assignmentTimezoneFitPipeline.test.js. Invented people.
 */
const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: { findUnique: jest.fn(), update: jest.fn(), count: jest.fn(), findMany: jest.fn() },
  noiseRule: { findMany: jest.fn(), findFirst: jest.fn() },
  assignmentPipelineRun: { findUnique: jest.fn(), update: jest.fn() },
  assignmentPipelineStep: { aggregate: jest.fn() },
  ticketAssignmentEpisode: { findFirst: jest.fn(), findMany: jest.fn() },
  autoHelpSettings: { findUnique: jest.fn() },
  technician: { findMany: jest.fn(), findFirst: jest.fn() },
  technicianCompetency: { findMany: jest.fn() },
  technicianLeave: { findMany: jest.fn() },
  competencyCategory: { findFirst: jest.fn(), findMany: jest.fn() },
  ticketHandBack: { findFirst: jest.fn() },
  $queryRaw: jest.fn(),
};
const sdrEvaluate = jest.fn();
const sdrRoute = jest.fn();
const store = new Map();
const settingsRepositoryMock = {
  get: jest.fn(async (key) => (store.has(key) ? store.get(key) : null)),
  set: jest.fn(async (key, value) => { store.set(key, value); }),
};
const assignmentRepositoryMock = {
  getConfig: jest.fn(),
  getOpenPipelineRun: jest.fn(),
  createQueuedRun: jest.fn(),
  createPipelineStep: jest.fn(),
  updatePipelineStep: jest.fn(),
  updatePipelineRun: jest.fn(),
  getPipelineRun: jest.fn(),
  touchPipelineRun: jest.fn(),
};
const promptRepositoryMock = { getPublished: jest.fn() };
const providerGatewayMock = { runToolTurn: jest.fn(), sendJson: jest.fn() };
const freshServiceActionServiceMock = {
  execute: jest.fn().mockResolvedValue({}),
  executePriorityWriteback: jest.fn().mockResolvedValue(null),
  executeTicketTypeWriteback: jest.fn().mockResolvedValue(null),
  executeCategoryWriteback: jest.fn().mockResolvedValue(null),
};
const guardAutoAssignment = jest.fn();
const spreadGuard = jest.fn();
const beginRelease = jest.fn();
const applyToRun = jest.fn();
const releaseShare = jest.fn();
const levelGuard = jest.fn();
const levelIsActive = jest.fn();
const tzGuard = jest.fn();
const escalationGuardFn = jest.fn();
const executeTool = jest.fn();
const loggerMock = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/noiseCloseGuard.js', () => ({
  evaluateNoiseCloseGuard: jest.fn().mockResolvedValue({ hold: false, reason: null, message: null }),
  parkHeldHrNotice: jest.fn().mockResolvedValue(null),
  holdMessage: jest.fn(() => 'held'),
  NOISE_CLOSE_HOLD_REASONS: { HR_NOTICE: 'hr_notice' },
}));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: loggerMock }));
jest.unstable_mockModule('@anthropic-ai/sdk', () => ({ default: jest.fn() }));
jest.unstable_mockModule('../src/config/index.js', () => ({ default: { anthropic: { apiKey: 'test-key' } } }));
jest.unstable_mockModule('../src/services/assignmentRepository.js', () => ({ default: assignmentRepositoryMock }));
jest.unstable_mockModule('../src/services/promptRepository.js', () => ({ default: promptRepositoryMock }));
jest.unstable_mockModule('../src/services/availabilityService.js', () => ({ default: { isBusinessHours: jest.fn() } }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsRepositoryMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/assignmentTools.js', () => ({
  TOOL_SCHEMAS: [],
  executeTool,
  applyWorkspaceTicketTypes: jest.fn(async (tools) => ({ tools, autoType: null })),
}));
jest.unstable_mockModule('../src/services/freshServiceActionService.js', () => ({ default: freshServiceActionServiceMock }));
jest.unstable_mockModule('../src/services/competencyFeedbackService.js', () => ({ default: { processDecisionFeedback: jest.fn() } }));
jest.unstable_mockModule('../src/services/afterHoursUrgentEscalationService.js', () => ({ default: { queueForPriorityRun: jest.fn().mockResolvedValue({ queued: 0 }) } }));
jest.unstable_mockModule('../src/integrations/freshservice.js', () => ({ createFreshServiceClient: jest.fn() }));
jest.unstable_mockModule('../src/services/aiProviders/providerGateway.js', () => ({ default: providerGatewayMock }));
jest.unstable_mockModule('../src/services/assignmentRecommendationValidation.js', () => ({
  normalizeSubmitRecommendationPayload: jest.fn(async (input) => ({ ...input })),
}));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: { listStatuses: jest.fn(async () => []) } }));
jest.unstable_mockModule('../src/services/autoHelpIntakeService.js', () => ({ default: { onIntakeSettled: jest.fn(async () => ({ id: 1 })) } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ emitTicketEvent: jest.fn(async () => ({})), default: { emitTicketEvent: jest.fn(async () => ({})) } }));
jest.unstable_mockModule('../src/services/autoHelpContextService.js', () => ({ pipelineContextFor: jest.fn(async () => null), default: { pipelineContextFor: jest.fn(async () => null) } }));
jest.unstable_mockModule('../src/services/urgentResponse/urgentResponseService.js', () => ({ default: { guardAutoAssignment } }));
jest.unstable_mockModule('../src/services/assignmentSpread/spreadService.js', () => ({ default: { guardAutoAssignment: spreadGuard, beginRelease } }));
jest.unstable_mockModule('../src/services/assignmentShares/sharesService.js', () => ({ default: { applyToRun, release: releaseShare } }));
jest.unstable_mockModule('../src/services/assignmentLevelMatch/levelMatchService.js', () => ({ default: { guard: levelGuard, isActive: levelIsActive } }));
jest.unstable_mockModule('../src/services/assignmentTimezoneFit/timezoneFitService.js', () => ({ default: { guard: tzGuard } }));
jest.unstable_mockModule('../src/services/escalation/escalationService.js', () => ({ default: { guard: escalationGuardFn, contextFor: jest.fn(async () => null) } }));
jest.unstable_mockModule('../src/services/assignmentFollowUp/sameDayRepeatService.js', () => ({
  default: { evaluate: sdrEvaluate, route: sdrRoute, addMergeNote: jest.fn(async () => true) },
}));

const { default: pipeline } = await import('../src/services/assignmentPipelineService.js');
const { default: noiseRuleService } = await import('../src/services/noiseRuleService.js');
const { default: autoHelpPlaybookService } = await import('../src/services/autoHelpPlaybookService.js');
const { default: crossTraining, settingsKey } = await import('../src/services/assignmentCrossTraining/crossTrainingService.js');

const RUN_ID = 9301;
const TICKET_ID = 701;
const WS_ID = 5;
const NOW = new Date('2026-12-15T18:00:00Z'); // Tuesday 10:00 Pacific
const OMAR = 20; const ADA = 21; const NORA = 11;
const flush = () => new Promise((r) => setImmediate(r));
const REAL = {
  recommendations: [
    { rank: 1, techId: OMAR, techName: 'Omar Quill', score: 0.9, reasoning: 'Does these every day.' },
    { rank: 2, techId: ADA, techName: 'Ada Brook', score: 0.8 },
  ],
  ticketClassification: 'Vendor Invoices', internalCategoryId: 10, internalSubcategoryId: null, assessedPriority: 'Medium',
  requiredLevel: 'basic', requiredLevelReason: 'A standard vendor invoice.',
};
const LEARNER = { id: NORA, name: 'Nora Vance', isActive: true, timezone: 'America/Vancouver', workStartTime: '08:00', workEndTime: '16:30' };
const RULE = {
  id: 'r1', name: 'Invoices', mode: 'live', categoryIds: [10], learners: [{ techId: NORA, since: '2026-12-01T08:00:00Z' }],
  maxLevel: 'basic', oneInEvery: 1, perWeek: 5, expertsStepBack: true, end: { kind: 'level', level: 'intermediate' },
};
const saveRule = (over = {}) => store.set(settingsKey(WS_ID), JSON.stringify({ v: 1, seq: 1, rules: [{ ...RULE, ...over }] }));

const turn = (content, stop = 'tool_use') => ({
  message: { content, stop_reason: stop },
  usage: { totalTokens: 42 }, provider: 'anthropic', model: 'claude-sonnet-4-6-20260217', fallbackUsed: false, fallbackReason: null, attemptNumber: 1,
});
const submit = (input) => providerGatewayMock.runToolTurn.mockResolvedValue(turn([{ type: 'tool_use', id: 'tu_submit', name: 'submit_recommendation', input }]));
const config = (extra = {}) => assignmentRepositoryMock.getConfig.mockResolvedValue({
  isEnabled: true, autoAssign: true, autoCloseNoise: false, priorityAssessmentEnabled: true, dryRunMode: false, llmModel: 'claude-sonnet-4-6-20260217', ...extra,
});
const finalRunUpdate = () => assignmentRepositoryMock.updatePipelineRun.mock.calls.map(([, d]) => d).find((d) => d && Object.prototype.hasOwnProperty.call(d, 'decision'));
const steps = () => assignmentRepositoryMock.createPipelineStep.mock.calls.map(([s]) => s);
const systemPrompt = () => providerGatewayMock.runToolTurn.mock.calls[0][0].systemPrompt;
const run = async () => {
  const events = [];
  await pipeline._executeRun(RUN_ID, TICKET_ID, WS_ID, 'webhook', Date.now(), (e) => events.push(e), null);
  await flush();
  return events;
};
/** Everything the run wrote, to compare two runs. */
const snapshot = (events) => JSON.parse(JSON.stringify({ update: finalRunUpdate(), steps: steps(), prompt: systemPrompt(), events }));
const fresh = () => {
  jest.clearAllMocks();
  setDefaults();
  crossTraining._reset();
};
const shareLive = (techId = OMAR, techName = 'Omar Quill') => applyToRun.mockImplementation(async ({ decision, recommendation }) => ({
  mode: 'live', applied: true, techId, techName, sentence: `Assigned by the share rule to ${techName}.`,
  record: { mode: 'live', applied: true, ruleId: 'r1', pick: { techId, name: techName } },
  step: null,
  ...(decision === 'pending_review' ? {
    recommendations: [{ ...recommendation.recommendations[0], rank: 1, techId, techName, source: 'share_rule' }, ...recommendation.recommendations.slice(1).map((r, i) => ({ ...r, rank: i + 2 }))],
  } : {}),
}));

function setDefaults() {
  config();
  promptRepositoryMock.getPublished.mockResolvedValue({ id: 55, version: 33, systemPrompt: 'You are the assignment pipeline.', toolConfig: { enableWebSearch: false } });
  prismaMock.workspace.findUnique.mockResolvedValue({ defaultTimezone: 'America/Vancouver' });
  prismaMock.assignmentPipelineRun.findUnique.mockResolvedValue({ reboundFrom: null });
  prismaMock.assignmentPipelineRun.update.mockResolvedValue({});
  prismaMock.ticket.findUnique.mockResolvedValue({
    id: TICKET_ID, groupId: null, origin: 'ticketpulse', subject: 'Invoice 4410', description: null, descriptionText: 'please pay', category: null, status: 'Open',
    internalCategoryId: 10, internalSubcategoryId: null, internalCategory: { name: 'Vendor Invoices' }, internalSubcategory: null, priority: 2, assessedPriorityId: null,
  });
  prismaMock.ticket.update.mockResolvedValue({});
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.noiseRule.findMany.mockResolvedValue([]);
  noiseRuleService.invalidateCache();
  prismaMock.technician.findMany.mockResolvedValue([LEARNER]);
  prismaMock.technicianCompetency.findMany.mockResolvedValue([]);
  prismaMock.technicianLeave.findMany.mockResolvedValue([]);
  prismaMock.ticketAssignmentEpisode.findMany.mockResolvedValue([]);
  prismaMock.ticketAssignmentEpisode.findFirst.mockResolvedValue(null);
  prismaMock.competencyCategory.findFirst.mockResolvedValue({ id: 10, name: 'Vendor Invoices' });
  prismaMock.competencyCategory.findMany.mockResolvedValue([]);
  prismaMock.$queryRaw.mockResolvedValue([]);
  assignmentRepositoryMock.updatePipelineRun.mockResolvedValue({});
  assignmentRepositoryMock.updatePipelineStep.mockResolvedValue({});
  assignmentRepositoryMock.createPipelineStep.mockResolvedValue({ id: 1 });
  assignmentRepositoryMock.getPipelineRun.mockResolvedValue({ id: RUN_ID, status: 'completed' });
  prismaMock.autoHelpSettings.findUnique.mockResolvedValue({ workspaceId: WS_ID, enabled: false, enabledAt: null });
  autoHelpPlaybookService._enabledCache.clear();
  guardAutoAssignment.mockResolvedValue({ outcome: 'keep', techId: OMAR, sentence: null, shadow: false });
  spreadGuard.mockImplementation(async ({ techId, techName }) => ({ techId, techName, changed: false, moved: false, rule: 'none', sentence: null, record: null, step: null }));
  beginRelease.mockResolvedValue({ staggered: false, wait: false });
  applyToRun.mockResolvedValue(null);
  levelIsActive.mockResolvedValue(false);
  levelGuard.mockResolvedValue(null);
  tzGuard.mockResolvedValue(null);
  escalationGuardFn.mockResolvedValue(null);
  prismaMock.ticketHandBack.findFirst.mockResolvedValue(null);
  sdrEvaluate.mockResolvedValue(null);
  sdrRoute.mockResolvedValue(null);
  providerGatewayMock.sendJson.mockResolvedValue({ parsed: { requiredLevel: 'basic', requiredLevelReason: 'A routine invoice.' } });
  executeTool.mockResolvedValue({ candidates: [] });
  submit(REAL);
}

let spies = [];
beforeAll(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: ['hrtime', 'nextTick', 'performance', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'],
  });
});
afterAll(() => jest.useRealTimers());
beforeEach(() => {
  store.clear();
  fresh();
  spies = [
    jest.spyOn(pipeline, '_persistInternalClassification').mockResolvedValue(),
    jest.spyOn(pipeline, '_persistPriorityAssessment').mockResolvedValue(),
    jest.spyOn(pipeline, '_persistTicketTypeAssessment').mockResolvedValue(),
    jest.spyOn(pipeline, '_broadcastRunUpdate').mockImplementation(() => {}),
  ];
});
afterEach(() => spies.forEach((s) => s.mockRestore()));

/** The same run twice: cross-training off, then with the rule. Returns both final updates. */
async function onAndOff(setup = () => {}, rule = {}) {
  store.clear();
  fresh();
  setup();
  await run();
  const off = finalRunUpdate();
  store.clear();
  fresh();
  setup();
  saveRule(rule);
  await run();
  const on = finalRunUpdate();
  return { off, on };
}

describe('off: the run is exactly as before', () => {
  test('nothing saved and every rule off give the same run, with no trace of the rule', async () => {
    const eventsA = await run();
    const a = snapshot(eventsA);
    fresh();
    saveRule({ mode: 'off' });
    const eventsB = await run();
    const b = snapshot(eventsB);
    expect(b).toEqual(a);
    expect(a.update).toMatchObject({ decision: 'auto_assigned', assignedTechId: OMAR });
    expect(a.update.recommendation.crossTraining).toBeUndefined();
    expect(a.steps.some((s) => s.stepName === 'cross_training')).toBe(false);
    expect(a.events.some((e) => e.type === 'cross_training')).toBe(false);
    expect(a.prompt).not.toContain('Level Needed For This Request');
    // The rule read nothing but its own (empty) setting.
    expect(prismaMock.technicianLeave.findMany).not.toHaveBeenCalled();
    expect(prismaMock.$queryRaw).not.toHaveBeenCalled();
  });

  test('a rule in Shadow for category A: a category-B ticket’s prompt and run are identical', async () => {
    const a = snapshot(await run());
    fresh();
    saveRule({ mode: 'shadow', categoryIds: [99] });
    const b = snapshot(await run());
    expect(b).toEqual(a);
    expect(providerGatewayMock.sendJson).not.toHaveBeenCalled();
  });

  test('a rule in Shadow: a Live time-zone fit is asked exactly as without it', async () => {
    submit({ ...REAL, requiredLevel: undefined, requiredLevelReason: undefined });
    await run();
    const offArgs = tzGuard.mock.calls[0][0];
    fresh();
    submit({ ...REAL, requiredLevel: undefined, requiredLevelReason: undefined });
    saveRule({ mode: 'shadow' });
    await run();
    const onArgs = tzGuard.mock.calls[0][0];
    // The level is cross-training's: tagged, so time-zone fit (and Level match) ignore it.
    expect(onArgs.recommendation).toMatchObject({ requiredLevel: 'basic', requiredLevelSource: 'cross_training' });
    expect(onArgs.techId).toBe(offArgs.techId);
    expect(onArgs.locked).toBe(offArgs.locked);
  });
});

describe('the level for a ticket classified during the run', () => {
  test('no category before the run, covered after it: one short question, for this ticket only', async () => {
    saveRule({ mode: 'shadow' });
    prismaMock.ticket.findUnique.mockResolvedValue({
      id: TICKET_ID, groupId: null, origin: 'ticketpulse', subject: 'Invoice 4410', description: null, descriptionText: 'please pay', category: null, status: 'Open',
      internalCategoryId: null, internalSubcategoryId: null, internalCategory: null, internalSubcategory: null, priority: 2, assessedPriorityId: null,
    });
    submit({ ...REAL, requiredLevel: undefined, requiredLevelReason: undefined });
    await run();
    expect(systemPrompt()).not.toContain('Level Needed For This Request');
    expect(providerGatewayMock.sendJson).toHaveBeenCalledTimes(1);
    // Its own operation label: a failure never marks the assignment pipeline's provider unhealthy.
    expect(providerGatewayMock.sendJson.mock.calls[0][0]).toMatchObject({ operation: 'cross_training_level', workspaceId: WS_ID, runLinks: { assignmentPipelineRunId: RUN_ID } });
    const update = finalRunUpdate();
    expect(update.recommendation).toMatchObject({ requiredLevel: 'basic', requiredLevelSource: 'cross_training' });
    expect(update.recommendation.crossTraining).toMatchObject({ outcome: 'trained', requiredLevel: 'basic' });
  });

  test('an Urgent ticket (priority assessment off) is never asked the extra question', async () => {
    config({ priorityAssessmentEnabled: false });
    saveRule();
    prismaMock.ticket.findUnique.mockResolvedValue({
      id: TICKET_ID, groupId: null, origin: 'ticketpulse', subject: 'Payment run blocked', description: null, descriptionText: 'now', category: null, status: 'Open',
      internalCategoryId: null, internalSubcategoryId: null, internalCategory: null, internalSubcategory: null, priority: 4, assessedPriorityId: null,
    });
    submit({ ...REAL, requiredLevel: undefined, requiredLevelReason: undefined, assessedPriority: 'Medium' });
    await run();
    expect(providerGatewayMock.sendJson).not.toHaveBeenCalled();
    expect(finalRunUpdate().recommendation.crossTraining.outcome).toBe('priority');
  });

  test('the question fails: no level, no learner, nothing else changes', async () => {
    saveRule();
    submit({ ...REAL, requiredLevel: undefined, requiredLevelReason: undefined });
    providerGatewayMock.sendJson.mockRejectedValue(new Error('provider down'));
    await run();
    const update = finalRunUpdate();
    expect(update.assignedTechId).toBe(OMAR);
    expect(update.recommendation.crossTraining.outcome).toBe('no_level');
  });
});

describe('the prompt', () => {
  test('a rule on, Level match off: the AI is asked for the level only', async () => {
    saveRule({ mode: 'shadow' });
    await run();
    expect(systemPrompt()).toContain('Ticket Pulse uses this level only to decide whether the request is routine enough for someone who is still learning');
    expect(systemPrompt()).not.toContain('This overrides the "higher proficiency wins" rule');
  });

  test('Level match on: its own section, once', async () => {
    saveRule({ mode: 'shadow' });
    levelIsActive.mockResolvedValue(true);
    await run();
    expect(systemPrompt()).toContain('This overrides the "higher proficiency wins" rule');
    expect(systemPrompt()).not.toContain('still learning');
    expect(systemPrompt().split('## Level Needed For This Request').length).toBe(2);
  });
});

describe('Shadow', () => {
  test('the record and the step are written; the assignee does not change', async () => {
    saveRule({ mode: 'shadow' });
    const events = await run();
    const update = finalRunUpdate();
    expect(update).toMatchObject({ decision: 'auto_assigned', assignedTechId: OMAR });
    expect(update.decisionNote).toBeUndefined();
    expect(update.recommendation.crossTraining).toMatchObject({
      mode: 'shadow', applied: false, outcome: 'trained', requiredLevel: 'basic', ruleId: 'r1',
      pick: { techId: NORA, name: 'Nora Vance' }, from: { techId: OMAR, source: 'ai' },
    });
    expect(steps().find((s) => s.stepName === 'cross_training')).toMatchObject({ pipelineRunId: RUN_ID, output: { kind: 'cross_training', applied: false, toTechId: NORA } });
    expect(events.find((e) => e.type === 'cross_training')).toMatchObject({ applied: false });
    expect(spreadGuard).toHaveBeenCalledWith(expect.objectContaining({ techId: OMAR, locked: false }));
  });
});

describe('Live', () => {
  test('auto-assign over a share pick: the learner gets it, the share pick is released, later rules are locked', async () => {
    saveRule();
    shareLive();
    await run();
    const update = finalRunUpdate();
    expect(update).toMatchObject({ decision: 'auto_assigned', assignedTechId: NORA });
    expect(update.decisionNote).toMatch(/^Cross-training: Nora Vance is learning Vendor Invoices\./);
    expect(update.decisionNote).not.toMatch(/share rule/);
    expect(update.recommendation.share).toMatchObject({ applied: false, yieldedTo: 'cross_training', pick: { techId: OMAR } });
    expect(update.recommendation.crossTraining).toMatchObject({ mode: 'live', applied: true, from: { techId: OMAR, source: 'share' } });
    expect(releaseShare).toHaveBeenCalledWith(WS_ID, TICKET_ID);
    expect(spreadGuard).toHaveBeenCalledWith(expect.objectContaining({ techId: NORA, techName: 'Nora Vance', locked: true }));
  });

  test('a Level match after it never moves the learner', async () => {
    saveRule();
    levelGuard.mockResolvedValue(null);
    await run();
    expect(levelGuard).toHaveBeenCalledWith(expect.objectContaining({ techId: NORA, locked: true }));
  });

  test('suggest-only (PA): the learner is suggested first, the share pick second; nobody is assigned', async () => {
    config({ autoAssign: false });
    saveRule();
    shareLive();
    await run();
    const update = finalRunUpdate();
    expect(update.decision).toBe('pending_review');
    expect(update.assignedTechId).toBeUndefined();
    expect(update.recommendation.recommendations.map((r) => r.techId)).toEqual([NORA, OMAR, ADA]);
    expect(update.recommendation.recommendations[0]).toMatchObject({ source: 'cross_training' });
    expect(update.recommendation.recommendations[0].reasoning).toMatch(/^Cross-training: Nora Vance is learning Vendor Invoices\./);
    expect(update.recommendation.share).toMatchObject({ applied: false, yieldedTo: 'cross_training' });
  });

  test('not a learner’s turn: the share pick stays as it was', async () => {
    saveRule({ expertsStepBack: false, oneInEvery: 3 });
    shareLive();
    prismaMock.$queryRaw.mockResolvedValue([{ ticketId: 690, at: new Date('2026-12-14T18:00:00Z'), outcome: 'trained', mode: 'live', techId: String(NORA) }]);
    await run();
    const update = finalRunUpdate();
    expect(update.assignedTechId).toBe(OMAR);
    expect(update.recommendation.share.applied).toBe(true);
    expect(releaseShare).not.toHaveBeenCalled();
  });
});

describe('never changes these: the same assignee on and off', () => {
  test.each(['advanced', 'expert'])('a request judged %s', async (level) => {
    const { off, on } = await onAndOff(() => submit({ ...REAL, requiredLevel: level }), { maxLevel: 'intermediate' });
    expect(on.assignedTechId).toBe(off.assignedTechId);
    expect(on.assignedTechId).toBe(OMAR);
    expect(on.recommendation.crossTraining.outcome).toBe('not_routine');
  });

  test('an Urgent request', async () => {
    const { off, on } = await onAndOff(() => submit({ ...REAL, assessedPriority: 'Urgent' }));
    expect(on.assignedTechId).toBe(off.assignedTechId);
    expect(on.recommendation.crossTraining.outcome).toBe('priority');
  });

  test('a person the urgent rule chose', async () => {
    const urgent = () => guardAutoAssignment.mockResolvedValue({ outcome: 'redirect', techId: ADA, techName: 'Ada Brook', sentence: 'Urgent: Ada Brook is at work.', shadow: false });
    const { off, on } = await onAndOff(urgent);
    expect(off.assignedTechId).toBe(ADA);
    expect(on.assignedTechId).toBe(ADA);
    expect(on.decisionNote).toBe(off.decisionNote);
    expect(on.recommendation.crossTraining).toMatchObject({ outcome: 'yielded', pick: null });
  });

  test('an urgent hold', async () => {
    const hold = () => guardAutoAssignment.mockResolvedValue({ outcome: 'hold', techId: null, sentence: 'Nobody at work.', shadow: false });
    const { off, on } = await onAndOff(hold);
    expect(on.decision).toBe('pending_review');
    expect(on.decision).toBe(off.decision);
    expect(on.recommendation.recommendations).toEqual(off.recommendation.recommendations);
  });

  test('an escalation', async () => {
    const escalate = () => {
      prismaMock.assignmentPipelineRun.findUnique.mockResolvedValue({
        reboundFrom: { previousTechId: 33, reason: { code: 'escalate', escalation: { level: 'basic', techId: 33 } } },
      });
      escalationGuardFn.mockResolvedValue({
        outcome: 'kept', sentence: 'Escalation: Omar Quill is more advanced.', record: { outcome: 'kept' },
        recommendations: REAL.recommendations, step: { stepName: 'escalation_guard', status: 'completed', durationMs: 0, output: {} },
      });
    };
    const { off, on } = await onAndOff(escalate);
    expect(escalationGuardFn).toHaveBeenCalled();
    expect(on.assignedTechId).toBe(off.assignedTechId);
    expect(on.assignedTechId).toBe(OMAR);
    expect(on.recommendation.crossTraining).toMatchObject({ outcome: 'yielded' });
  });

  test('priority assessment off, the ticket Urgent, the AI saying Medium: no learner', async () => {
    const setup = () => {
      config({ priorityAssessmentEnabled: false });
      prismaMock.ticket.findUnique.mockResolvedValue({
        id: TICKET_ID, groupId: null, origin: 'ticketpulse', subject: 'Invoice 4410', description: null, descriptionText: 'please pay', category: null, status: 'Open',
        internalCategoryId: 10, internalSubcategoryId: null, internalCategory: { name: 'Vendor Invoices' }, internalSubcategory: null, priority: 4, assessedPriorityId: null,
      });
      submit({ ...REAL, assessedPriority: 'Medium' });
    };
    const { off, on } = await onAndOff(setup);
    expect(on.assignedTechId).toBe(off.assignedTechId);
    expect(on.recommendation.crossTraining).toMatchObject({ outcome: 'priority', pick: null });
  });

  test('an escalation hand-back even when the escalation guard has nothing to say', async () => {
    const escalate = () => {
      prismaMock.assignmentPipelineRun.findUnique.mockResolvedValue({ reboundFrom: { previousTechId: 33, reason: { code: 'escalate' } } });
      escalationGuardFn.mockResolvedValue(null);
    };
    const { off, on } = await onAndOff(escalate);
    expect(on.assignedTechId).toBe(off.assignedTechId);
    expect(on.recommendation.crossTraining).toMatchObject({ outcome: 'yielded', sentence: 'Left as the escalation rule chose.' });
  });

  test('suggest-only: a same-day follow-up whose owner can take it wins over a learner', async () => {
    const followUp = () => {
      config({ autoAssign: false });
      sdrEvaluate.mockResolvedValue({ related: { ticketId: 650, ref: 'TP-650', owner: { techId: ADA, techName: 'Ada Brook' } }, bump: false, record: null, origin: 'ticketpulse' });
      sdrRoute.mockResolvedValue({
        techId: OMAR, applied: false, sentence: null, step: null,
        record: { mode: 'live', outcome: 'would_route', applied: false, notAppliedReason: 'suggest_only', to: { techId: ADA, techName: 'Ada Brook' }, sentence: 'Would send to Ada Brook.' },
      });
    };
    const { off, on } = await onAndOff(followUp);
    expect(on.recommendation.recommendations).toEqual(off.recommendation.recommendations);
    expect(on.recommendation.crossTraining).toMatchObject({ outcome: 'yielded', sentence: 'Left as the same-day follow-up rule chose.' });
  });

  test('a follow-up rule in Shadow never locks: the learner still gets the ticket in Live', async () => {
    saveRule();
    sdrEvaluate.mockResolvedValue({ related: { ticketId: 650, ref: 'TP-650', owner: { techId: ADA, techName: 'Ada Brook' } }, bump: false, record: null, origin: 'ticketpulse' });
    sdrRoute.mockResolvedValue({
      techId: OMAR, applied: false, sentence: null, step: null,
      record: { mode: 'shadow', outcome: 'would_route', applied: false, notAppliedReason: 'shadow', to: { techId: ADA, techName: 'Ada Brook' }, sentence: 'Would send to Ada Brook.' },
    });
    await run();
    const update = finalRunUpdate();
    expect(update.assignedTechId).toBe(NORA);
    expect(update.recommendation.crossTraining).toMatchObject({ outcome: 'trained', applied: true });
  });

  test('a follow-up rule in Live that routed the ticket: locked, the owner keeps it', async () => {
    saveRule();
    sdrEvaluate.mockResolvedValue({ related: { ticketId: 650, ref: 'TP-650', owner: { techId: ADA, techName: 'Ada Brook' } }, bump: false, record: null, origin: 'ticketpulse' });
    sdrRoute.mockResolvedValue({
      techId: ADA, applied: true, sentence: 'Sent to Ada Brook: same problem as TP-650.', step: null,
      record: { mode: 'live', outcome: 'routed', applied: true, notAppliedReason: null, to: { techId: ADA, techName: 'Ada Brook' }, sentence: 'Sent to Ada Brook.' },
    });
    await run();
    const update = finalRunUpdate();
    expect(update.assignedTechId).toBe(ADA);
    expect(update.recommendation.crossTraining).toMatchObject({ outcome: 'yielded', sentence: 'Left as the same-day follow-up rule chose.' });
  });

  test('a throw anywhere between the decision and the save takes the turn back', async () => {
    saveRule();
    const forget = jest.spyOn(crossTraining, 'forget');
    pipeline._persistInternalClassification.mockRejectedValue(new Error('category write failed'));
    prismaMock.assignmentPipelineRun.findUnique.mockResolvedValue({ reboundFrom: null, id: RUN_ID, status: 'running' });
    await run().catch(() => {});
    expect(forget).toHaveBeenCalledWith(WS_ID, TICKET_ID);
    forget.mockRestore();
  });

  test('the run cannot be saved: the learner’s turn is taken back and the share pick is not released', async () => {
    saveRule();
    shareLive();
    const forget = jest.spyOn(crossTraining, 'forget');
    assignmentRepositoryMock.updatePipelineRun.mockImplementation(async (id, data) => {
      if (data && Object.prototype.hasOwnProperty.call(data, 'decision')) throw new Error('db down');
      return {};
    });
    prismaMock.assignmentPipelineRun.findUnique.mockResolvedValue({ reboundFrom: null, id: RUN_ID, status: 'running' });
    await run().catch(() => {});
    expect(forget).toHaveBeenCalledWith(WS_ID, TICKET_ID);
    expect(releaseShare).not.toHaveBeenCalled();
    forget.mockRestore();
  });

  test('the learner on leave', async () => {
    const leave = () => prismaMock.technicianLeave.findMany.mockResolvedValue([{ technicianId: NORA, leaveDate: new Date('2026-12-15T00:00:00Z'), category: 'VACATION', status: 'APPROVED', isFullDay: true }]);
    const { off, on } = await onAndOff(leave);
    expect(on.assignedTechId).toBe(off.assignedTechId);
    expect(on.recommendation.crossTraining).toMatchObject({ outcome: 'no_learner', pick: null });
  });

  test('the learner off shift', async () => {
    const offShift = () => prismaMock.technician.findMany.mockResolvedValue([{ ...LEARNER, workStartTime: '12:00', workEndTime: '20:00' }]);
    const { off, on } = await onAndOff(offShift);
    expect(on.assignedTechId).toBe(off.assignedTechId);
    expect(on.recommendation.crossTraining.learners[0].out).toBe('outside working hours');
  });
});
