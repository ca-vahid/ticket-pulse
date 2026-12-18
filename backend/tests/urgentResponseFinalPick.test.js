import { jest } from '@jest/globals';

/**
 * QA 12-17 review item 2: Level match, Time-zone fit and Spread run AFTER the
 * urgent rule's layer-1 guard, so they could hand an Urgent / High ticket to
 * someone whose shift is about to end. The pipeline now asks the urgent rule
 * about the FINAL pick (isAvailableForAssign, reads only) and, in Live, puts
 * the ticket back with the person it had before those rules.
 * Harness from urgentResponseGuard.test.js; invented names.
 */
const prismaMock = {
  workspace: { findUnique: jest.fn() },
  ticket: { findUnique: jest.fn(), update: jest.fn(), count: jest.fn() },
  noiseRule: { findMany: jest.fn(), findFirst: jest.fn() },
  assignmentPipelineRun: { findUnique: jest.fn(), update: jest.fn() },
  assignmentPipelineStep: { aggregate: jest.fn() },
  ticketAssignmentEpisode: { findFirst: jest.fn() },
  autoHelpSettings: { findUnique: jest.fn() },
};
const assignmentRepositoryMock = {
  getConfig: jest.fn(),
  getOpenPipelineRun: jest.fn(),
  createQueuedRun: jest.fn(),
  createPipelineStep: jest.fn(),
  updatePipelineRun: jest.fn(),
  getPipelineRun: jest.fn(),
  touchPipelineRun: jest.fn(),
};
const promptRepositoryMock = { getPublished: jest.fn() };
const providerGatewayMock = { runToolTurn: jest.fn() };
const freshServiceActionServiceMock = {
  execute: jest.fn().mockResolvedValue({}),
  executePriorityWriteback: jest.fn().mockResolvedValue(null),
  executeTicketTypeWriteback: jest.fn().mockResolvedValue(null),
  executeCategoryWriteback: jest.fn().mockResolvedValue(null),
};
const guardAutoAssignment = jest.fn();
const isAvailableForAssign = jest.fn();
const levelMatchGuard = jest.fn();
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
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/assignmentTools.js', () => ({
  TOOL_SCHEMAS: [],
  executeTool: jest.fn(),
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
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/autoHelpIntakeService.js', () => ({ default: { onIntakeSettled: jest.fn(async () => ({ id: 1 })) } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ emitTicketEvent: jest.fn(async () => ({})), default: { emitTicketEvent: jest.fn(async () => ({})) } }));
jest.unstable_mockModule('../src/services/autoHelpContextService.js', () => ({ pipelineContextFor: jest.fn(async () => null), default: { pipelineContextFor: jest.fn(async () => null) } }));
jest.unstable_mockModule('../src/services/urgentResponse/urgentResponseService.js', () => ({ default: { guardAutoAssignment, isAvailableForAssign } }));
jest.unstable_mockModule('../src/services/assignmentLevelMatch/levelMatchService.js', () => ({
  default: { guard: levelMatchGuard, isActive: jest.fn(async () => false) },
}));
jest.unstable_mockModule('../src/services/assignmentTimezoneFit/timezoneFitService.js', () => ({ default: { guard: jest.fn(async () => null) } }));
jest.unstable_mockModule('../src/services/assignmentSpread/spreadService.js', () => ({ default: { guardAutoAssignment: jest.fn(async () => null) } }));

const { default: pipeline } = await import('../src/services/assignmentPipelineService.js');
const { default: noiseRuleService } = await import('../src/services/noiseRuleService.js');
const { default: autoHelpPlaybookService } = await import('../src/services/autoHelpPlaybookService.js');

const RUN_ID = 9101;
const TICKET_ID = 601;
const WS_ID = 1;
const flush = () => new Promise((r) => setImmediate(r));
// 16:35 PT: the AI's pick (Dana) works until 18:00; Level match prefers Eli (lower level, 09:00–17:00, 25 minutes left).
const REAL = {
  recommendations: [{ techId: 5, techName: 'Dana Ross', score: 0.9 }, { techId: 6, techName: 'Eli Park', score: 0.8 }], ticketClassification: 'Security > Malware',
  internalCategoryId: 10, internalSubcategoryId: 101, assessedPriority: 'Urgent', priorityRationale: 'Suspected infection', requiredLevel: 'intermediate',
};
const LM_SENTENCE = 'Needs intermediate: Eli Park (intermediate, 1 today, 3 open) instead of Dana Ross (expert, 4 today, 9 open) — the lowest qualified level gets it; expert is kept for harder requests.';
const moveByLevelMatch = () => levelMatchGuard.mockResolvedValue({
  techId: 6, moved: true, applied: true, sentence: LM_SENTENCE,
  record: { mode: 'live', outcome: 'moved', applied: true, to: { techId: 6, techName: 'Eli Park' }, sentence: LM_SENTENCE },
  step: { stepName: 'level_match', status: 'completed', durationMs: 0, output: { kind: 'level_match' } },
});

function submit(input) {
  providerGatewayMock.runToolTurn.mockResolvedValue({
    message: { content: [{ type: 'tool_use', id: 'tu_1', name: 'submit_recommendation', input }], stop_reason: 'tool_use' },
    usage: { totalTokens: 42 }, provider: 'anthropic', model: 'claude-sonnet-4-6-20260217', fallbackUsed: false, fallbackReason: null, attemptNumber: 1,
  });
}
const config = (extra = {}) => assignmentRepositoryMock.getConfig.mockResolvedValue({
  isEnabled: true, autoAssign: true, autoCloseNoise: false, priorityAssessmentEnabled: true, dryRunMode: false, llmModel: 'claude-sonnet-4-6-20260217', ...extra,
});
const finalRunUpdate = () => assignmentRepositoryMock.updatePipelineRun.mock.calls.map(([, d]) => d).find((d) => d && Object.prototype.hasOwnProperty.call(d, 'decision'));
const stepNamed = (name) => assignmentRepositoryMock.createPipelineStep.mock.calls.map(([s]) => s).find((s) => s.stepName === name);
const run = async (events = []) => {
  await pipeline._executeRun(RUN_ID, TICKET_ID, WS_ID, 'webhook', Date.now(), (e) => events.push(e), null);
  await flush();
  return events;
};

let spies = [];
beforeEach(() => {
  jest.clearAllMocks();
  config();
  promptRepositoryMock.getPublished.mockResolvedValue({ id: 55, version: 33, systemPrompt: 'You are the assignment pipeline.', toolConfig: { enableWebSearch: false } });
  prismaMock.workspace.findUnique.mockResolvedValue({ defaultTimezone: 'America/Vancouver' });
  prismaMock.assignmentPipelineRun.findUnique.mockResolvedValue({ reboundFrom: null });
  prismaMock.assignmentPipelineRun.update.mockResolvedValue({});
  prismaMock.ticket.findUnique.mockResolvedValue({
    groupId: null, origin: 'ticketpulse', subject: 'Virus warning, please call me', description: null, descriptionText: 'please', category: null, status: 'Open',
    internalCategoryId: 10, internalSubcategoryId: 101, internalCategory: { name: 'Security' }, internalSubcategory: { name: 'Malware' },
  });
  prismaMock.ticket.update.mockResolvedValue({});
  prismaMock.noiseRule.findMany.mockResolvedValue([]);
  noiseRuleService.invalidateCache();
  assignmentRepositoryMock.updatePipelineRun.mockResolvedValue({});
  assignmentRepositoryMock.createPipelineStep.mockResolvedValue({ id: 1 });
  assignmentRepositoryMock.getPipelineRun.mockResolvedValue({ id: RUN_ID, status: 'completed' });
  prismaMock.autoHelpSettings.findUnique.mockResolvedValue({ workspaceId: WS_ID, enabled: false, enabledAt: null });
  autoHelpPlaybookService._enabledCache.clear();
  guardAutoAssignment.mockResolvedValue({ outcome: 'keep', techId: 5, sentence: null, shadow: false });
  isAvailableForAssign.mockResolvedValue({ inScope: false });
  levelMatchGuard.mockResolvedValue(null);
  submit(REAL);
  spies = [
    jest.spyOn(pipeline, '_persistInternalClassification').mockResolvedValue(),
    jest.spyOn(pipeline, '_persistPriorityAssessment').mockResolvedValue(),
    jest.spyOn(pipeline, '_persistTicketTypeAssessment').mockResolvedValue(),
    jest.spyOn(pipeline, '_broadcastRunUpdate').mockImplementation(() => {}),
  ];
});
afterEach(() => spies.forEach((s) => s.mockRestore()));

describe('the urgent rule checks the final pick', () => {
  test('16:35 PT, Live: Level match moved it to someone with 25 minutes left — it goes back to the AI pick', async () => {
    moveByLevelMatch();
    isAvailableForAssign.mockResolvedValue({
      inScope: true, shadow: false, available: false, reason: 'shift_ending', phrase: 'Eli has only 25 minutes of shift left', techName: 'Eli Park',
    });
    const events = await run();
    expect(isAvailableForAssign).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: WS_ID, techId: 6, assessedPriorityId: 4, dryRun: false }));
    const update = finalRunUpdate();
    expect(update).toMatchObject({ decision: 'auto_assigned', assignedTechId: 5 });
    const sentence = 'Kept with Dana Ross by the urgent rule instead of Eli Park (chosen by Level match): Eli has only 25 minutes of shift left.';
    expect(update.decisionNote).toBe(sentence);
    expect(update.recommendation.urgentRecheck).toMatchObject({ reverted: true, movedBy: 'Level match', reason: 'shift_ending', from: { techId: 6 }, to: { techId: 5 } });
    expect(stepNamed('urgent_response_recheck').output).toMatchObject({ kind: 'urgent_response_recheck', sentence });
    expect(events).toContainEqual({ type: 'urgent_response_recheck', message: sentence });
  });

  test('the person Level match chose is available: the move stands', async () => {
    moveByLevelMatch();
    isAvailableForAssign.mockResolvedValue({ inScope: true, shadow: false, available: true, reason: 'at_work', phrase: null, techName: 'Eli Park' });
    await run();
    expect(finalRunUpdate()).toMatchObject({ assignedTechId: 6, decisionNote: LM_SENTENCE });
    expect(stepNamed('urgent_response_recheck')).toBeUndefined();
  });

  test('a Medium ticket (out of the rule\'s scope) is unaffected', async () => {
    submit({ ...REAL, assessedPriority: 'Medium' });
    moveByLevelMatch();
    await run();
    expect(isAvailableForAssign).toHaveBeenCalledWith(expect.objectContaining({ assessedPriorityId: 2 }));
    expect(finalRunUpdate()).toMatchObject({ assignedTechId: 6 });
  });

  test('Shadow urgent rule: recorded on the run, nothing changes', async () => {
    moveByLevelMatch();
    isAvailableForAssign.mockResolvedValue({
      inScope: true, shadow: true, available: false, reason: 'shift_ending', phrase: 'Eli has only 25 minutes of shift left', techName: 'Eli Park',
    });
    await run();
    const update = finalRunUpdate();
    expect(update.assignedTechId).toBe(6);
    expect(update.recommendation.urgentRecheck).toMatchObject({ shadow: true, reverted: false });
    expect(update.recommendation.urgentRecheck.sentence).toMatch(/^Shadow: the urgent rule would have kept it with Dana Ross/);
    expect(stepNamed('urgent_response_recheck')).toBeUndefined();
  });

  test('no later move: not asked at all; an error leaves the pick alone', async () => {
    await run();
    expect(isAvailableForAssign).not.toHaveBeenCalled();
    jest.clearAllMocks();
    moveByLevelMatch();
    isAvailableForAssign.mockRejectedValue(new Error('engine down'));
    await run();
    expect(finalRunUpdate()).toMatchObject({ assignedTechId: 6 });
  });
});
