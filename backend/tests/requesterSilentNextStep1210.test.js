import { jest } from '@jest/globals';

/**
 * "Check who owes the next step" (10 Dec 2026) in the time-trigger worker,
 * with the review fixes:
 *   - Off (every workflow saved before the switch existed): no question, the
 *     event exactly as before;
 *   - I2: the answers of a pass come from ONE capped batch; a ticket past the
 *     cap is not fired this pass (it is picked again next pass);
 *   - M1: Live writes the nudge BEFORE the event; the facts ride on the event
 *     only when the nudge is on the ticket (fail open otherwise);
 *   - C1: a requester-silent workflow that CLOSES skips a ticket whose
 *     reminder was held (or when that cannot be read);
 *   - I1: the scans leave out stamps fired under any published version.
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
const nudgeMock = { judgeBatch: jest.fn(), beforeReminderEmit: jest.fn(), afterReminderRun: jest.fn(), heldReminderSince: jest.fn(), heldStamps: jest.fn() };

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

const workflow = (data = {}, id = 21, extraNodes = []) => ({
  id,
  workspaceId: 1,
  triggerType: 'ticket.requester_silent_for',
  publishedVersion: 3,
  enabledAt: new Date(0),
  publishedDefinition: { nodes: [{ id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.requester_silent_for', silentHours: 72, ...data } }, ...extraNodes] },
});
const closeNode = { id: 'close', type: 'update_ticket', data: { setStatus: 'Closed', note: 'Closed automatically' } };
const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000);
const FACTS = { owes: 'team', workDone: true, promisedUpdate: true, confidence: 'high', via: 'model' };
const GUARD = { mode: 'live', judgement: { ...FACTS }, eventFacts: FACTS };
const REPLY_AT = hoursAgo(100);
const ENTERED_AT = hoursAgo(80);

beforeEach(() => {
  jest.clearAllMocks();
  invalidateStatusCache?.();
  prismaMock.ticketStatusDefinition.findMany.mockResolvedValue([]);
  candidatesMock.mockResolvedValue([{ ticketId: 80, lastAgentEntryId: 12, lastAgentReplyAt: REPLY_AT, silentSince: REPLY_AT, clockFrom: 'agent_reply' }]);
  statusCandidatesMock.mockResolvedValue([{ ticketId: 81, statusActivityId: 501, statusEnteredAt: ENTERED_AT, silentSince: ENTERED_AT }]);
  emitMock.mockResolvedValue(RESULT);
  nudgeMock.judgeBatch.mockImplementation(async ({ items }) => new Map(items.map((i) => [i.stamp, GUARD])));
  nudgeMock.beforeReminderEmit.mockResolvedValue({ eventFacts: FACTS, held: true, outcome: 'nudged' });
  nudgeMock.afterReminderRun.mockResolvedValue({ mode: 'live', outcome: 'held' });
  nudgeMock.heldReminderSince.mockResolvedValue(false);
  nudgeMock.heldStamps.mockResolvedValue(new Set());
});

describe('requester-silent trigger + "who owes the next step"', () => {
  test('Off (no switch on the trigger): no question, the event exactly as before; scans dedupe across versions (I1)', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow()]);
    await timeTriggerService.tick();
    expect(nudgeMock.judgeBatch).not.toHaveBeenCalled();
    expect(nudgeMock.beforeReminderEmit).not.toHaveBeenCalled();
    expect(emitMock).toHaveBeenCalledTimes(2);
    for (const [, , opts] of emitMock.mock.calls) expect(opts.extra.nextStep).toBeUndefined();
    expect(candidatesMock.mock.calls[0][1].run).toEqual({ workflowId: 21, workflowVersion: 3, silentHours: 72, anyVersion: true });
    expect(statusCandidatesMock.mock.calls[0][1].run).toMatchObject({ anyVersion: true });
  });

  test('Live: one batch for the pass, the nudge before each event, the facts on the event, Shadow follow-up after', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ nextStepCheck: 'live' })]);
    await timeTriggerService.tick();
    expect(nudgeMock.judgeBatch).toHaveBeenCalledTimes(1);
    const batch = nudgeMock.judgeBatch.mock.calls[0][0];
    expect(batch.items).toEqual([{ ticketId: 80, stamp: 'silent:72h:12' }, { ticketId: 81, stamp: 'silent:72h:status:501' }]);
    expect(batch.budget).toEqual({ calls: 10 });
    expect(nudgeMock.beforeReminderEmit.mock.invocationCallOrder[0]).toBeLessThan(emitMock.mock.invocationCallOrder[0]);
    const [type, ticketId, opts] = emitMock.mock.calls[0];
    expect(type).toBe('ticket.requester_silent_for');
    expect(ticketId).toBe(80);
    expect(opts).toMatchObject({ dedupeStamp: 'silent:72h:12', onlyWorkflowId: 21, extra: { thresholdHours: 72, nextStep: FACTS } });
    expect(nudgeMock.afterReminderRun).toHaveBeenCalledWith(expect.objectContaining({ ticketId: 80, result: RESULT, stamp: 'silent:72h:12' }));
  });

  test('I2: a ticket past the pass cap is not fired this pass (no event, so the next pass picks it again)', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ nextStepCheck: 'live' })]);
    nudgeMock.judgeBatch.mockResolvedValue(new Map([['silent:72h:12', GUARD], ['silent:72h:status:501', { mode: 'live', deferred: true }]]));
    await timeTriggerService.tick();
    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock.mock.calls[0][1]).toBe(80);
  });

  test('M1: the nudge could not be written → no facts on the event (the reminder goes out)', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ nextStepCheck: 'live' })]);
    nudgeMock.beforeReminderEmit.mockResolvedValue({ eventFacts: null, held: false, outcome: 'fail_open' });
    await timeTriggerService.tick();
    expect(emitMock).toHaveBeenCalledTimes(2);
    for (const [, , opts] of emitMock.mock.calls) expect(opts.extra.nextStep).toBeUndefined();
    expect(nudgeMock.afterReminderRun).not.toHaveBeenCalled();
  });

  test('a batch that throws: the reminders go out as before', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ nextStepCheck: 'shadow' })]);
    nudgeMock.judgeBatch.mockRejectedValue(new Error('boom'));
    await timeTriggerService.tick();
    expect(emitMock).toHaveBeenCalledTimes(2);
    for (const [, , opts] of emitMock.mock.calls) expect(opts.extra.nextStep).toBeUndefined();
  });

  test('C1: a workflow that closes never closes a ticket whose reminder was held, nor one it cannot tell about', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 96 }, 22, [closeNode])]);
    nudgeMock.heldReminderSince.mockImplementation(async (ticketId) => (ticketId === 80 ? true : null));
    await timeTriggerService.tick();
    expect(emitMock).not.toHaveBeenCalled();
    // The check counts from the agent reply / the status entry.
    expect(nudgeMock.heldReminderSince).toHaveBeenCalledWith(80, REPLY_AT);
    expect(nudgeMock.heldReminderSince).toHaveBeenCalledWith(81, ENTERED_AT);
    // Not held: closes as before.
    nudgeMock.heldReminderSince.mockResolvedValue(false);
    await timeTriggerService.tick();
    expect(emitMock).toHaveBeenCalledTimes(2);
    expect(emitMock.mock.calls[0][2].dedupeStamp).toBe('silent:96h:12');
  });

  test('C1: a reminder workflow (no close step) never asks whether a reminder was held', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ nextStepCheck: 'live' })]);
    await timeTriggerService.tick();
    expect(nudgeMock.heldReminderSince).not.toHaveBeenCalled();
  });

  test('fix round 3: no answer for a ticket (an app mailbox requester) → that reminder goes out exactly as today', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ nextStepCheck: 'live' })]);
    nudgeMock.judgeBatch.mockResolvedValue(new Map([['silent:72h:12', null], ['silent:72h:status:501', GUARD]]));
    await timeTriggerService.tick();
    expect(nudgeMock.beforeReminderEmit).toHaveBeenCalledTimes(1);
    expect(nudgeMock.beforeReminderEmit.mock.calls[0][0].ticketId).toBe(81);
    const unattended = emitMock.mock.calls.find((c) => c[1] === 80);
    expect(unattended[2].extra.nextStep).toBeUndefined();
    expect(nudgeMock.afterReminderRun.mock.calls.some((c) => c[0].ticketId === 80)).toBe(false);
  });

  test('fix round 2 (I-A): a mock-mode workflow is never asked — no model call, no nudge — and its (dry) runs go out as before', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([{ ...workflow({ nextStepCheck: 'live' }), mockModeEnabled: true }]);
    await timeTriggerService.tick();
    expect(prismaMock.notificationWorkflow.findMany.mock.calls[0][0].select.mockModeEnabled).toBe(true);
    expect(nudgeMock.judgeBatch).not.toHaveBeenCalled();
    expect(nudgeMock.heldStamps).not.toHaveBeenCalled();
    expect(nudgeMock.beforeReminderEmit).not.toHaveBeenCalled();
    expect(emitMock).toHaveBeenCalledTimes(2);
    for (const [, , opts] of emitMock.mock.calls) expect(opts.extra.nextStep).toBeUndefined();
  });

  test('fix round 2 (I-A): a stamp this workflow already held is not asked, nudged or fired again', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ nextStepCheck: 'live' })]);
    nudgeMock.heldStamps.mockResolvedValue(new Set(['silent:72h:12']));
    await timeTriggerService.tick();
    expect(nudgeMock.heldStamps).toHaveBeenCalledWith(21, expect.arrayContaining([expect.objectContaining({ ticketId: 80, stamp: 'silent:72h:12' })]));
    expect(nudgeMock.judgeBatch.mock.calls[0][0].items).toEqual([{ ticketId: 81, stamp: 'silent:72h:status:501' }]);
    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock.mock.calls[0][1]).toBe(81);
    // A failed read keeps every ticket (the per-stamp check in the service still writes no second row).
    jest.clearAllMocks();
    nudgeMock.heldStamps.mockRejectedValue(new Error('pool timeout'));
    nudgeMock.judgeBatch.mockImplementation(async ({ items }) => new Map(items.map((i) => [i.stamp, GUARD])));
    nudgeMock.beforeReminderEmit.mockResolvedValue({ eventFacts: FACTS, held: true, outcome: 'already_held' });
    emitMock.mockResolvedValue(RESULT);
    await timeTriggerService.tick();
    expect(emitMock).toHaveBeenCalledTimes(2);
  });
});