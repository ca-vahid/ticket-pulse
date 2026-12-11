import { jest } from '@jest/globals';

/**
 * "Check who owes the next step" (10 Dec 2026) — the trigger switch in the
 * engine and the definition:
 *   - Live + the team owes it (high confidence) stops the run at the trigger:
 *     no recipient, template or send step runs; the step says why;
 *   - Shadow, Off, a doubtful answer or no answer: the reminder runs as before;
 *   - preview never stops (marked dryRun);
 *   - definition validation, and the reminder template installs in Shadow.
 * Invented names and example.com only.
 */
const prismaMock = {
  notificationWorkflowRun: { create: jest.fn(), update: jest.fn(), findMany: jest.fn() },
  notificationWorkflowStepRun: { create: jest.fn(), update: jest.fn() },
  notificationDelivery: { create: jest.fn(), findFirst: jest.fn() },
  notificationLlmToolPolicy: { findUnique: jest.fn() },
  notificationEmailSignature: { findUnique: jest.fn() },
  publicTicketStatusSettings: { upsert: jest.fn() },
  publicTicketStatusLink: { findUnique: jest.fn(), upsert: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn() },
  requester: { findUnique: jest.fn() },
};
const BASES = { open: 'Open', pending: 'Pending', 'pending response': 'Pending', resolved: 'Resolved', closed: 'Closed' };
const statusServiceMock = {
  resolveBaseStatus: jest.fn(async (_ws, s) => BASES[String(s || '').toLowerCase()] || null),
  baseStatusOf: jest.fn(async (_ws, s) => BASES[String(s || '').toLowerCase()] || null),
  normalizeStatusName: jest.fn(async (_ws, s) => (BASES[String(s || '').toLowerCase()] ? s : null)),
  listStatuses: jest.fn(async () => []),
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/notificationDeliveryService.js', () => ({ processDelivery: jest.fn() }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { warn: jest.fn(), info: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({
  default: statusServiceMock,
  BASE_STATUSES: ['Open', 'Pending', 'Resolved', 'Closed'],
  TERMINAL_BASE_STATUSES: ['Resolved', 'Closed'],
  heuristicBaseStatus: (s) => s,
  invalidateStatusCache: jest.fn(),
}));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: { enqueueFieldSync: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { updateFsTicket: jest.fn(), _emitFieldsUpdated: jest.fn() } }));
jest.unstable_mockModule('../src/services/emailHealthService.js', () => ({ default: { recordFailure: jest.fn().mockResolvedValue({}), recordSuccess: jest.fn().mockResolvedValue({}) } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  emitTicketEvent: jest.fn(), default: { emitTicketEvent: jest.fn(), emitTicketLifecycleNotifications: jest.fn() },
}));

const { WORKFLOW_TEMPLATES, validateWorkflowDefinition, buildDefaultWorkflowDefinition } = await import('../src/services/notificationWorkflowDefinition.js');
const { default: engine, executeDefinition } = await import('../src/services/notificationWorkflowEngine.js');
const rules = await import('../src/services/nextStepGuardRules.js');

beforeEach(() => {
  jest.clearAllMocks();
  let stepId = 1000;
  prismaMock.notificationWorkflowRun.create.mockImplementation(({ data }) => Promise.resolve({ id: 900, ...data }));
  prismaMock.notificationWorkflowRun.update.mockResolvedValue({});
  prismaMock.notificationWorkflowRun.findMany.mockResolvedValue([]);
  prismaMock.notificationWorkflowStepRun.create.mockImplementation(({ data }) => Promise.resolve({ id: stepId += 1, ...data }));
  prismaMock.notificationWorkflowStepRun.update.mockResolvedValue({});
  prismaMock.notificationDelivery.create.mockImplementation(({ data }) => Promise.resolve({ id: 77, ...data }));
  prismaMock.notificationDelivery.findFirst.mockResolvedValue(null);
  prismaMock.notificationLlmToolPolicy.findUnique.mockResolvedValue(null);
  prismaMock.notificationEmailSignature.findUnique.mockResolvedValue(null);
  prismaMock.publicTicketStatusSettings.upsert.mockResolvedValue({ enabled: false });
  prismaMock.publicTicketStatusLink.findUnique.mockResolvedValue(null);
  prismaMock.ticket.findFirst.mockResolvedValue({ id: 100, workspaceId: 1 });
  prismaMock.ticket.findMany.mockResolvedValue([]);
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
  prismaMock.requester.findUnique.mockResolvedValue(null);
});

const template = WORKFLOW_TEMPLATES.find((t) => t.key === 'pending_response_reminder');
const reminderDef = (mode) => {
  const def = template.build();
  const trigger = def.nodes.find((n) => n.type === 'trigger');
  if (mode === undefined) delete trigger.data.nextStepCheck;
  else trigger.data.nextStepCheck = mode;
  return def;
};
const TEAM_OWES = { owes: 'team', workDone: true, promisedUpdate: true, confidence: 'high', via: 'model' };
const silentContext = (nextStep) => ({
  event: {
    type: 'ticket.requester_silent_for', source: 'time_trigger', occurredAt: '2026-12-10T18:00:00.000Z',
    extra: { thresholdHours: 72, clockFrom: 'agent_reply', ...(nextStep ? { nextStep } : {}) },
  },
  workspace: { id: 1, name: 'IT', timezone: 'America/Vancouver' },
  ticket: { id: 100, workspaceId: 1, subject: 'Docking station', status: 'Pending Response', statusBase: 'Pending', origin: 'ticketpulse' },
  requester: { name: 'Alex Kim', email: 'alex.kim@example.com' },
  assignedAgent: { name: 'Priya Nair', email: 'priya.nair@example.com' },
  previousAgent: null,
});
const workflow = { id: 4410, workspaceId: 1, triggerType: 'ticket.requester_silent_for', publishedVersion: 1 };
const preview = (definition, ctx) => engine.executePreview({
  workflow: { ...workflow, draftDefinition: definition, publishedVersion: 0, versions: [] }, definition, eventContext: ctx,
});

describe('the pure rules', () => {
  test('modes: anything unknown is Off', () => {
    expect(rules.nextStepCheckMode({})).toBe('off');
    expect(rules.nextStepCheckMode({ nextStepCheck: 'bogus' })).toBe('off');
    expect(rules.nextStepCheckMode({ nextStepCheck: 'shadow' })).toBe('shadow');
    expect(rules.nextStepCheckMode({ nextStepCheck: 'live' })).toBe('live');
  });

  test('only "team" at HIGH confidence acts; Live stops, Shadow marks, a preview never stops', () => {
    const event = (nextStep) => ({ type: 'ticket.requester_silent_for', extra: { nextStep } });
    expect(rules.nextStepGuardEffect({ nextStepCheck: 'live' }, event(TEAM_OWES))).toEqual({ mode: 'live', configured: 'live', stop: true, workDone: true });
    expect(rules.nextStepGuardEffect({ nextStepCheck: 'shadow' }, event(TEAM_OWES))).toEqual({ mode: 'shadow', configured: 'shadow', stop: false, workDone: true });
    expect(rules.nextStepGuardEffect({ nextStepCheck: 'live' }, event(TEAM_OWES), { dryRun: true })).toMatchObject({ mode: 'shadow', stop: false, dryRun: true });
    for (const nextStep of [
      { ...TEAM_OWES, confidence: 'medium' }, { ...TEAM_OWES, confidence: 'low' }, { ...TEAM_OWES, confidence: null },
      { ...TEAM_OWES, owes: 'requester' }, { ...TEAM_OWES, owes: 'unclear' }, undefined,
    ]) {
      expect(rules.nextStepGuardEffect({ nextStepCheck: 'live' }, event(nextStep))).toBeNull();
    }
    expect(rules.nextStepGuardEffect({}, event(TEAM_OWES))).toBeNull();
    expect(rules.nextStepGuardEffect({ nextStepCheck: 'live' }, { type: 'ticket.aging', extra: { nextStep: TEAM_OWES } })).toBeNull();
  });
});

describe('the trigger step (engine)', () => {
  test('Live + the team owes it: the run stops at the trigger, nothing is sent, the step says why', async () => {
    const result = await executeDefinition({ workflow, definition: reminderDef('live'), eventContext: silentContext(TEAM_OWES) });
    expect(result.status).toBe('completed');
    expect(result.steps.map((s) => s.nodeId)).toEqual(['trigger']);
    const out = result.steps[0].output;
    expect(out).toMatchObject({ haltRun: true, nextStepGuard: 'live', explain: { source: 'next_step_guard', runStopped: true } });
    expect(out.explain.summary).toMatch(/team owes the next step/);
    expect(out.explain.summary).toMatch(/note says the work is done/);
    expect(result.state.nextStepGuard).toMatchObject({ mode: 'live', stop: true, workDone: true, nodeId: 'trigger' });
    expect(prismaMock.notificationDelivery.create).not.toHaveBeenCalled();
  });

  test('Live + a doubtful or missing answer, Shadow, and Off: the reminder runs exactly as before', async () => {
    const cases = [
      ['live', { ...TEAM_OWES, confidence: 'medium' }],
      ['live', { owes: 'requester', workDone: false, confidence: 'high' }],
      ['live', undefined],
      ['shadow', TEAM_OWES],
      [undefined, TEAM_OWES],
      ['off', TEAM_OWES],
    ];
    for (const [mode, nextStep] of cases) {
      const result = await preview(reminderDef(mode), silentContext(nextStep));
      expect(result.steps.map((s) => s.nodeId)).toEqual(['trigger', 'recipients', 'template', 'send']);
      expect(result.steps[0].output.haltRun).toBeUndefined();
    }
  });

  test('Shadow marks the run state; a preview of Live is marked dry and never stops', async () => {
    const shadow = await executeDefinition({ workflow, definition: reminderDef('shadow'), eventContext: silentContext(TEAM_OWES), dryRun: true, executionMode: 'preview' });
    expect(shadow.state.nextStepGuard).toMatchObject({ mode: 'shadow', stop: false });
    const live = await preview(reminderDef('live'), silentContext(TEAM_OWES));
    expect(live.state.nextStepGuard).toMatchObject({ mode: 'shadow', configured: 'live', dryRun: true });
    expect(live.steps.map((s) => s.nodeId)).toContain('send');
  });
});

describe('the definition', () => {
  test('the reminder template installs in Shadow and validates', () => {
    const def = template.build();
    expect(def.nodes.find((n) => n.type === 'trigger').data.nextStepCheck).toBe('shadow');
    expect(validateWorkflowDefinition(def, { triggerType: 'ticket.requester_silent_for' }).errors).toEqual([]);
    expect(template.description).toMatch(/Check who owes the next step/);
  });

  test('off / shadow / live only, and only on the requester-silent trigger', () => {
    for (const mode of ['off', 'shadow', 'live']) {
      expect(validateWorkflowDefinition(reminderDef(mode), { triggerType: 'ticket.requester_silent_for' }).errors).toEqual([]);
    }
    expect(validateWorkflowDefinition(reminderDef('sometimes'), { triggerType: 'ticket.requester_silent_for' }).errors.join(' '))
      .toMatch(/must be off, shadow or live/);
    const other = buildDefaultWorkflowDefinition('ticket.aging');
    other.nodes.find((n) => n.type === 'trigger').data.nextStepCheck = 'live';
    expect(validateWorkflowDefinition(other, { triggerType: 'ticket.aging' }).errors.join(' '))
      .toMatch(/only works on the "Requester silent for N hours" trigger/);
    other.nodes.find((n) => n.type === 'trigger').data.nextStepCheck = 'off';
    expect(validateWorkflowDefinition(other, { triggerType: 'ticket.aging' }).errors).toEqual([]);
  });
});
