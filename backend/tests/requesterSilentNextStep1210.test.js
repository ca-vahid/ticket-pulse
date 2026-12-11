import { jest } from '@jest/globals';

/**
 * "Check who owes the next step" (10 Dec 2026) in the time-trigger worker:
 * with the trigger switch on, ONE answer per ticket rides on the event
 * (event.extra.nextStep, no draft text) and the worker hands the run's
 * result to the nudge service afterwards. Off (every workflow saved before
 * the switch existed): no question, the event exactly as before.
 */
const prismaMock = {
  notificationWorkflow: { findMany: jest.fn() },
  ticket: { findMany: jest.fn(), count: jest.fn() },
  ticketTask: { findMany: jest.fn() },
  workspace: { findMany: jest.fn() },
  ticketStatusDefinition: { findMany: jest.fn().mockResolvedValue([]) },
  ticketActivity: { groupBy: jest.fn().mockResolvedValue([]) },
};
const RESULT = { status: 'completed', workflowCount: 1, results: [{ workflowId: 21, status: 'completed', state: {} }] };
const emitMock = jest.fn().mockResolvedValue(RESULT);
const candidatesMock = jest.fn();
const statusCandidatesMock = jest.fn();
const nudgeMock = { judgeForReminder: jest.fn(), afterReminderRun: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketTaskService.js', () => ({ default: { sendDueReminder: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({ default: { emitTicketEvent: emitMock }, emitTicketEvent: emitMock }));
jest.unstable_mockModule('../src/services/notificationWorkflowEngine.js', () => ({ default: { executeForEvent: jest.fn() }, executeForEvent: jest.fn() }));
jest.unstable_mockModule('../src/services/ticketReplyClockService.js', () => ({
  default: { requesterSilentCandidates: candidatesMock },
  requesterSilentCandidates: candidatesMock,
  requesterSilentStatusCandidates: statusCandidatesMock,
  silenceStatusFallbackSince: jest.fn(async () => new Date(0)),
}));
jest.unstable_mockModule('../src/services/followUpNudgeService.js', () => ({ default: nudgeMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/businessCalendarService.js', () => ({ default: { loadCalendar: jest.fn(), addBusinessMinutes: jest.fn(), addBusinessDayMinutes: jest.fn() } }));

const { default: timeTriggerService } = await import('../src/services/notificationTimeTriggerService.js');
const { invalidateStatusCache } = await import('../src/services/statusService.js');

const workflow = (data = {}, id = 21) => ({
  id,
  workspaceId: 1,
  triggerType: 'ticket.requester_silent_for',
  publishedVersion: 3,
  enabledAt: new Date(0),
  publishedDefinition: { nodes: [{ id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.requester_silent_for', silentHours: 72, ...data } }] },
});
const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000);
const FACTS = { owes: 'team', workDone: true, promisedUpdate: true, confidence: 'high', via: 'model' };

beforeEach(() => {
  jest.clearAllMocks();
  invalidateStatusCache?.();
  prismaMock.ticketStatusDefinition.findMany.mockResolvedValue([]);
  candidatesMock.mockResolvedValue([{ ticketId: 80, lastAgentEntryId: 12, lastAgentReplyAt: hoursAgo(100), silentSince: hoursAgo(100), clockFrom: 'agent_reply' }]);
  statusCandidatesMock.mockResolvedValue([{ ticketId: 81, statusActivityId: 501, statusEnteredAt: hoursAgo(80), silentSince: hoursAgo(80) }]);
  emitMock.mockResolvedValue(RESULT);
  nudgeMock.judgeForReminder.mockResolvedValue({ mode: 'live', judgement: { ...FACTS, draftReply: 'Hi Alex, it is done.' }, eventFacts: FACTS });
  nudgeMock.afterReminderRun.mockResolvedValue({ mode: 'live', outcome: 'nudged' });
});

describe('requester-silent trigger + "who owes the next step"', () => {
  test('Off (no switch on the trigger): no question, the event exactly as before', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow()]);
    await timeTriggerService.tick();
    expect(nudgeMock.judgeForReminder).not.toHaveBeenCalled();
    expect(nudgeMock.afterReminderRun).not.toHaveBeenCalled();
    expect(emitMock).toHaveBeenCalledTimes(2);
    for (const [, , opts] of emitMock.mock.calls) expect(opts.extra.nextStep).toBeUndefined();
  });

  test('Live: one answer per ticket on the event (no draft), the result handed over afterwards — both clocks', async () => {
    const wf = workflow({ nextStepCheck: 'live' });
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([wf]);
    await timeTriggerService.tick();
    expect(nudgeMock.judgeForReminder).toHaveBeenCalledTimes(2);
    expect(nudgeMock.judgeForReminder.mock.calls[0][0]).toMatchObject({ workflow: expect.objectContaining({ id: 21 }), ticketId: 80, stamp: 'silent:72h:12', config: expect.objectContaining({ nextStepCheck: 'live' }) });
    expect(nudgeMock.judgeForReminder.mock.calls[1][0]).toMatchObject({ ticketId: 81, stamp: 'silent:72h:status:501' });
    const [type, ticketId, opts] = emitMock.mock.calls[0];
    expect(type).toBe('ticket.requester_silent_for');
    expect(ticketId).toBe(80);
    expect(opts).toMatchObject({ dedupeStamp: 'silent:72h:12', onlyWorkflowId: 21, extra: { thresholdHours: 72, nextStep: FACTS } });
    expect(JSON.stringify(opts.extra)).not.toMatch(/Hi Alex/);
    expect(nudgeMock.afterReminderRun).toHaveBeenCalledWith(expect.objectContaining({ ticketId: 80, result: RESULT, stamp: 'silent:72h:12', guard: expect.objectContaining({ mode: 'live' }) }));
    expect(nudgeMock.afterReminderRun).toHaveBeenCalledTimes(2);
  });

  test('a check that gives nothing (null) or throws: the reminder goes out as before', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ nextStepCheck: 'shadow' })]);
    nudgeMock.judgeForReminder.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('boom'));
    await timeTriggerService.tick();
    expect(emitMock).toHaveBeenCalledTimes(2);
    for (const [, , opts] of emitMock.mock.calls) expect(opts.extra.nextStep).toBeUndefined();
    expect(nudgeMock.afterReminderRun).not.toHaveBeenCalled();
  });
});
