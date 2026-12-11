import { jest } from '@jest/globals';

/**
 * QA 11-30 #1 — `ticket.requester_silent_for` counts from our last public
 * reply, or from when the ticket was set to Pending if we haven't replied.
 * The worker side: both clocks per workflow, Pending-base statuses only for
 * the new one, stamp `silent:<h>h:status:<activityId>` (once per status
 * entry), the old stamp unchanged, one dispatch per ticket per tick, and the
 * backlog-guard moment handed to the scan. Handed-over tickets are out of
 * every time-trigger scan (QA 11-30 #2).
 */

const prismaMock = {
  notificationWorkflow: { findMany: jest.fn() },
  ticket: { findMany: jest.fn(), count: jest.fn() },
  ticketTask: { findMany: jest.fn() },
  workspace: { findMany: jest.fn() },
  ticketStatusDefinition: { findMany: jest.fn().mockResolvedValue([]) },
  ticketActivity: { groupBy: jest.fn().mockResolvedValue([]) },
};
const emitMock = jest.fn().mockResolvedValue({ status: 'completed', workflowCount: 1 });
const replyClock = jest.fn();
const statusClock = jest.fn();
const fallbackSince = jest.fn();

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/ticketTaskService.js', () => ({ default: { sendDueReminder: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  default: { emitTicketEvent: emitMock },
  emitTicketEvent: emitMock,
}));
jest.unstable_mockModule('../src/services/notificationWorkflowEngine.js', () => ({
  default: { executeForEvent: jest.fn() },
  executeForEvent: jest.fn(),
}));
jest.unstable_mockModule('../src/services/ticketReplyClockService.js', () => ({
  default: {},
  requesterSilentCandidates: replyClock,
  requesterSilentStatusCandidates: statusClock,
  silenceStatusFallbackSince: fallbackSince,
}));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const calendarMock = { loadCalendar: jest.fn(), addBusinessMinutes: jest.fn(), addBusinessDayMinutes: jest.fn() };
jest.unstable_mockModule('../src/services/businessCalendarService.js', () => ({ default: calendarMock }));

const { default: timeTriggerService, statusClockFloor } = await import('../src/services/notificationTimeTriggerService.js');
const { invalidateStatusCache } = await import('../src/services/statusService.js');
const { WORKFLOW_TEMPLATES } = await import('../src/services/notificationWorkflowDefinition.js');

const REGISTRY = [
  { name: 'Open', baseStatus: 'Open', isActive: true, isSystem: true },
  { name: 'In triage', baseStatus: 'Open', isActive: true, isSystem: false },
  { name: 'Pending', baseStatus: 'Pending', isActive: true, isSystem: true },
  { name: 'Pending Response', baseStatus: 'Pending', isActive: true, isSystem: false },
];
const workflow = (data = {}, id = 31, over = {}) => ({
  id,
  workspaceId: 1,
  publishedVersion: 4,
  enabledAt: new Date('2026-01-01T00:00:00Z'),
  ...over,
  triggerType: 'ticket.requester_silent_for',
  publishedDefinition: { nodes: [{ id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.requester_silent_for', ...data } }] },
});
const hoursAgo = (h) => new Date(Date.now() - h * 3600 * 1000);
const DEPLOYED = hoursAgo(200);

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.ticketStatusDefinition.findMany.mockResolvedValue(REGISTRY);
  invalidateStatusCache?.();
  replyClock.mockResolvedValue([]);
  statusClock.mockResolvedValue([]);
  fallbackSince.mockResolvedValue(DEPLOYED);
  emitMock.mockResolvedValue({ status: 'completed', workflowCount: 1 });
});

describe('the status-entry clock', () => {
  test('asks for Pending-base statuses only, with the cutoff and the backlog-guard moment', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 96, statusBase: 'any' })]);
    await timeTriggerService.tick();
    expect(fallbackSince).toHaveBeenCalledTimes(1);
    const [ws, opts] = statusClock.mock.calls[0];
    expect(ws).toBe(1);
    expect(opts.statuses.sort()).toEqual(['Pending', 'Pending Response']);
    expect(opts.fallbackSince).toEqual(DEPLOYED);
    expect(Math.abs(Date.now() - 96 * 3600 * 1000 - opts.cutoff.getTime())).toBeLessThan(5000);
    // Both scans get the workflow + version + hours, so already-fired tickets leave the window.
    expect(opts.run).toEqual({ workflowId: 31, workflowVersion: 4, silentHours: 96, anyVersion: true });
    expect(replyClock.mock.calls[0][1].run).toEqual({ workflowId: 31, workflowVersion: 4, silentHours: 96, anyVersion: true });
    // The reply clock keeps every chosen status, as before.
    expect(replyClock.mock.calls[0][1].statuses.sort()).toEqual(['In triage', 'Open', 'Pending', 'Pending Response']);
  });

  test('the tick reads each workflow\'s version and enabledAt', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([]);
    await timeTriggerService.tick();
    expect(prismaMock.notificationWorkflow.findMany.mock.calls[0][0].select).toMatchObject({ publishedVersion: true, enabledAt: true });
  });

  test('a workflow switched on AFTER the deploy: its floor is its enabledAt, so its own backlog never fires', async () => {
    const enabledAt = hoursAgo(10);
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 96 }, 33, { enabledAt })]);
    await timeTriggerService.tick();
    expect(statusClock.mock.calls[0][1].fallbackSince).toEqual(enabledAt);
  });

  test('statusClockFloor: the later of the global floor and enabledAt; nothing usable → now', () => {
    const g = new Date('2026-11-30T17:00:00Z');
    expect(statusClockFloor(g, new Date('2026-11-01T00:00:00Z'))).toEqual(g);
    expect(statusClockFloor(g, new Date('2026-12-02T00:00:00Z'))).toEqual(new Date('2026-12-02T00:00:00Z'));
    expect(statusClockFloor(g, null)).toEqual(g);
    const now = new Date('2026-12-05T00:00:00Z');
    expect(statusClockFloor(null, null, now)).toEqual(now);
  });

  test('an Open-only workflow never runs the status-entry clock (nor reads the guard moment)', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ statusBase: 'Open' }), workflow({ statuses: ['In triage'] }, 32)]);
    await timeTriggerService.tick();
    expect(statusClock).not.toHaveBeenCalled();
    expect(fallbackSince).not.toHaveBeenCalled();
  });

  test('explicit status names: only the Pending-base ones go to the status-entry clock', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ statuses: ['In triage', 'Pending Response'] })]);
    await timeTriggerService.tick();
    expect(statusClock.mock.calls[0][1].statuses).toEqual(['Pending Response']);
  });

  test('fires with its own stamp (once per status entry) and says where the clock started', async () => {
    const statusEnteredAt = hoursAgo(200); // at the floor: only entries from the floor on reach here
    const silentSince = statusEnteredAt;
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 96 })]);
    statusClock.mockResolvedValue([{ ticketId: 701, statusActivityId: 5551, statusEnteredAt, silentSince }]);
    const result = await timeTriggerService.tick();
    expect(result.dispatched).toBe(1);
    expect(emitMock).toHaveBeenCalledWith('ticket.requester_silent_for', 701, expect.objectContaining({
      source: 'time_trigger',
      dedupeStamp: 'silent:96h:status:5551',
      onlyWorkflowId: 31,
      extra: expect.objectContaining({
        thresholdHours: 96, clockFrom: 'status_entered', lastAgentReplyAt: null,
        statusEnteredAt: statusEnteredAt.toISOString(), silentSince: silentSince.toISOString(),
      }),
    }));
    const { silentForMs } = emitMock.mock.calls[0][2].extra;
    expect(silentForMs).toBeGreaterThan(199 * 3600 * 1000);
    expect(silentForMs).toBeLessThan(201 * 3600 * 1000);
  });

  test('dedupe: the stamp is stable across ticks (the engine fires once); a new status entry re-arms it', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 72 })]);
    statusClock.mockResolvedValue([{ ticketId: 702, statusActivityId: 900, statusEnteredAt: hoursAgo(80), silentSince: hoursAgo(80) }]);
    await timeTriggerService.tick();
    await timeTriggerService.tick();
    expect(emitMock.mock.calls.map((c) => c[2].dedupeStamp)).toEqual(['silent:72h:status:900', 'silent:72h:status:900']);
    statusClock.mockResolvedValue([{ ticketId: 702, statusActivityId: 901, statusEnteredAt: hoursAgo(75), silentSince: hoursAgo(75) }]);
    await timeTriggerService.tick();
    expect(emitMock.mock.calls.at(-1)[2].dedupeStamp).toBe('silent:72h:status:901');
  });

  test('the reply clock keeps its old stamp; a ticket on both lists is dispatched once (reply clock wins)', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 72 })]);
    replyClock.mockResolvedValue([{ ticketId: 703, lastAgentEntryId: 4242, lastAgentReplyAt: hoursAgo(90) }]);
    statusClock.mockResolvedValue([
      { ticketId: 703, statusActivityId: 77, statusEnteredAt: hoursAgo(90), silentSince: hoursAgo(90) },
      { ticketId: 704, statusActivityId: 78, statusEnteredAt: hoursAgo(90), silentSince: hoursAgo(90) },
    ]);
    const result = await timeTriggerService.tick();
    expect(emitMock.mock.calls.map((c) => [c[1], c[2].dedupeStamp])).toEqual([
      [703, 'silent:72h:4242'],
      [704, 'silent:72h:status:78'],
    ]);
    expect(emitMock.mock.calls[0][2].extra.clockFrom).toBe('agent_reply');
    expect(result.dispatched).toBe(2);
  });

  test('business clock: counted from the status entry', async () => {
    const entered = hoursAgo(30);
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 24, clock: 'business_hours' })]);
    statusClock.mockResolvedValue([{ ticketId: 705, statusActivityId: 79, statusEnteredAt: entered, silentSince: entered }]);
    calendarMock.loadCalendar.mockResolvedValue({ timezone: 'America/Vancouver', byDay: new Map(), isHolidayDate: () => false });
    calendarMock.addBusinessMinutes.mockResolvedValue(new Date(Date.now() + 3600 * 1000));
    await timeTriggerService.tick();
    expect(calendarMock.addBusinessMinutes).toHaveBeenCalledWith(entered, 24 * 60, expect.objectContaining({ workspaceId: 1 }));
    expect(emitMock).not.toHaveBeenCalled();
  });

  test('nothing on the status-entry clock: the reply clock alone, exactly as before', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 72 })]);
    replyClock.mockResolvedValue([{ ticketId: 706, lastAgentEntryId: 1, lastAgentReplyAt: hoursAgo(100) }]);
    await timeTriggerService.tick();
    expect(emitMock).toHaveBeenCalledTimes(1);
    expect(emitMock.mock.calls[0][2].dedupeStamp).toBe('silent:72h:1');
  });

  // QA 12-01 #2 — the production case: a re-entered Pending counts from the entry.
  test('re-entering the status restarts the reply clock: not due until N hours after the entry; the stamp stays the reply\'s', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 96, clock: 'business_hours' })]);
    const entered = hoursAgo(2);
    replyClock.mockResolvedValue([{
      ticketId: 710, lastAgentEntryId: 4300, lastAgentReplyAt: hoursAgo(170),
      statusEnteredAt: entered, silentSince: entered, clockFrom: 'status_entered',
    }]);
    calendarMock.loadCalendar.mockResolvedValue({ timezone: 'America/Vancouver', byDay: new Map(), isHolidayDate: () => false });
    calendarMock.addBusinessMinutes.mockResolvedValue(new Date(Date.now() + 90 * 3600 * 1000));
    await timeTriggerService.tick();
    // The deadline is worked out from the status entry, not the week-old reply.
    expect(calendarMock.addBusinessMinutes).toHaveBeenCalledWith(entered, 96 * 60, expect.objectContaining({ workspaceId: 1 }));
    expect(emitMock).not.toHaveBeenCalled();
  });

  test('due on the re-entered clock: fires with the reply stamp and says where the clock started', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 96 })]);
    const entered = hoursAgo(97);
    replyClock.mockResolvedValue([{
      ticketId: 711, lastAgentEntryId: 4301, lastAgentReplyAt: hoursAgo(300),
      statusEnteredAt: entered, silentSince: entered, clockFrom: 'status_entered',
    }]);
    await timeTriggerService.tick();
    const opts = emitMock.mock.calls[0][2];
    expect(opts.dedupeStamp).toBe('silent:96h:4301');
    expect(opts.extra).toMatchObject({ clockFrom: 'status_entered', statusEnteredAt: entered.toISOString(), silentSince: entered.toISOString() });
    expect(opts.extra.silentForMs).toBeLessThan(98 * 3600 * 1000);
  });

  test('a "Pending Response" workflow never scans plain "Pending"', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([workflow({ silentHours: 96, statusBase: 'Pending', statuses: ['Pending Response'] })]);
    await timeTriggerService.tick();
    expect(replyClock.mock.calls[0][1].statuses).toEqual(['Pending Response']);
    expect(statusClock.mock.calls[0][1].statuses).toEqual(['Pending Response']);
  });

  test('the Pending Response templates install with statuses ["Pending Response"], dropped where the workspace has none', async () => {
    const { fitTemplateStatuses } = await import('../src/services/notificationWorkflowDefinition.js');
    for (const key of ['pending_response_reminder', 'pending_response_autoclose']) {
      const def = WORKFLOW_TEMPLATES.find((t) => t.key === key).build();
      const trigger = (d) => d.nodes.find((n) => n.type === 'trigger').data;
      expect(trigger(def).statuses).toEqual(['Pending Response']);
      expect(trigger(fitTemplateStatuses(def, ['Open', 'Pending', 'pending response'])).statuses).toEqual(['pending response']);
      const bare = trigger(fitTemplateStatuses(def, ['Open', 'Pending', 'Resolved', 'Closed']));
      expect(bare).not.toHaveProperty('statuses');
      expect(bare.statusBase).toBe('Pending');
      // The template itself is untouched.
      expect(trigger(def).statuses).toEqual(['Pending Response']);
    }
  });

  test('install: statuses unreadable → the list is dropped (the Pending base), never kept', async () => {
    const { fittedTemplateDefinition } = await import('../src/services/notificationWorkflowDefinition.js');
    const template = WORKFLOW_TEMPLATES.find((t) => t.key === 'pending_response_autoclose');
    const trigger = (d) => d.nodes.find((n) => n.type === 'trigger').data;
    const failed = await fittedTemplateDefinition(template, async () => { throw new Error('registry down'); });
    expect(trigger(failed)).not.toHaveProperty('statuses');
    expect(trigger(failed).statusBase).toBe('Pending');
    const fitted = await fittedTemplateDefinition(template, async () => ['Open', 'Pending', 'Pending Response']);
    expect(trigger(fitted).statuses).toEqual(['Pending Response']);
  });

  test('the templates say how the clock counts', () => {
    for (const key of ['pending_response_reminder', 'pending_response_autoclose']) {
      expect(WORKFLOW_TEMPLATES.find((t) => t.key === key).description)
        .toContain('Counts from our last reply, or from when the ticket was set to Pending if we haven\'t replied.');
    }
  });
});

test('QA 12-01: the approval question reminder sweep rides this worker, with its own off switch', async () => {
  process.env.APPROVAL_QUESTION_REMINDERS_ENABLED = 'false';
  try {
    expect(await timeTriggerService.scanApprovalQuestionReminders()).toEqual({ skipped: true });
  } finally {
    delete process.env.APPROVAL_QUESTION_REMINDERS_ENABLED;
  }
});

describe('hand-over and the time-trigger scans (QA 11-30 #2, review)', () => {
  test('no hand-over filter: the scans read open statuses only, and an open ticket whose hand-over close failed keeps its triggers', async () => {
    prismaMock.notificationWorkflow.findMany.mockResolvedValue([{
      id: 40, workspaceId: 1, triggerType: 'ticket.aging',
      publishedDefinition: { nodes: [{ id: 'trigger', type: 'trigger', data: { triggerType: 'ticket.aging', agingHours: 24 } }] },
    }]);
    prismaMock.ticket.findMany.mockResolvedValue([]);
    await timeTriggerService.tick();
    const { where } = prismaMock.ticket.findMany.mock.calls[0][0];
    expect(where).not.toHaveProperty('handedOverAt');
    expect(where.status.in.sort()).toEqual(['In triage', 'Open', 'Pending', 'Pending Response']);
  });
});
