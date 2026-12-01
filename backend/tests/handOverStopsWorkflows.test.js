import { jest } from '@jest/globals';

/**
 * QA 11-30 #2 — a hand-over stops the ticket's other workflows (engine side).
 *  - No run starts for a handed-over ticket except `ticket.handed_over` itself,
 *    a requester's reply (the reopen road; a reopen clears the marker) and a
 *    deliberate manual run.
 *  - A run parked BEFORE the hand-over does not resume after it; one that
 *    started after it (a requester reply's) carries on.
 * Invented names only.
 */

const prismaMock = {
  ticket: { findUnique: jest.fn() },
  notificationWorkflow: { findUnique: jest.fn() },
  notificationWorkflowVersion: { findUnique: jest.fn() },
  notificationWorkflowRun: { findMany: jest.fn(), update: jest.fn(), findFirst: jest.fn() },
};
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const {
  handedOverHoldSkip, handedOverSkip, executeForEvent, resumeWaitingRuns, HAND_OVER_ALLOWED_EVENTS,
} = await import('../src/services/notificationWorkflowEngine.js');

const TEAM = 'Example Solutions Team';
const context = (type, handedOverTo = TEAM, statusBase = 'Closed') => ({
  event: { type }, workspace: { id: 1 }, ticket: { id: 501, workspaceId: 1, status: statusBase, statusBase, handedOverTo },
});

beforeEach(() => { jest.clearAllMocks(); });

describe('handedOverHoldSkip (no new runs on a handed-over ticket)', () => {
  test('every other event is held: status, fields, notes, time triggers, approvals', () => {
    for (const type of ['ticket.status_changed', 'ticket.fields_updated', 'ticket.note_added', 'ticket.requester_silent_for', 'ticket.aging', 'approval.decided', 'ticket.public_reply_added']) {
      expect(handedOverHoldSkip(context(type))).toMatch(/Handed over to Example Solutions Team/);
    }
    // Time-trigger dispatches target one workflow, and are held all the same.
    expect(handedOverHoldSkip(context('ticket.requester_silent_for'), { onlyWorkflowId: 9, triggerSource: 'time_trigger' })).not.toBeNull();
  });

  test('allowed: the hand-over\'s own event, a requester reply, and a manual run', () => {
    expect(HAND_OVER_ALLOWED_EVENTS).toEqual(['ticket.handed_over', 'ticket.reply_received']);
    expect(handedOverHoldSkip(context('ticket.handed_over'))).toBeNull();
    expect(handedOverHoldSkip(context('ticket.reply_received'))).toBeNull();
    expect(handedOverHoldSkip(context('ticket.status_changed'), { onlyWorkflowId: 9, triggerSource: 'manual' })).toBeNull();
  });

  test('held only while closed here: a handed-over ticket still open (its close failed) keeps its workflows', () => {
    expect(handedOverHoldSkip(context('ticket.status_changed', TEAM, 'Open'))).toBeNull();
    expect(handedOverHoldSkip(context('ticket.aging', TEAM, 'Pending'))).toBeNull();
    expect(handedOverHoldSkip(context('ticket.status_changed', TEAM, 'Resolved'))).not.toBeNull();
    expect(handedOverHoldSkip(context('ticket.status_changed', TEAM, null))).toBeNull();
  });

  test('a ticket that is not (or no longer: reopened) handed over runs as usual', () => {
    expect(handedOverHoldSkip(context('ticket.status_changed', ''))).toBeNull();
    expect(handedOverHoldSkip(context('ticket.reopened', null))).toBeNull();
    expect(handedOverHoldSkip({ event: { type: 'schedule.time' }, ticket: null })).toBeNull();
  });

  test('"resolved or closed" keeps its own reason (4.4.30)', () => {
    expect(handedOverSkip(context('ticket.resolved_closed'))).toMatch(/resolved e-mail/);
  });
});

describe('executeForEvent', () => {
  test('a handed-over closed ticket: skipped before any workflow is looked up', async () => {
    const res = await executeForEvent(context('ticket.status_changed'), { triggerSource: 'ticketpulse_native' });
    expect(res).toMatchObject({ status: 'skipped', skippedReason: 'handed_over' });
    expect(res.reason).toMatch(/until it is reopened/);
  });

  test('no statusBase on the context: the base is looked up from the status name', async () => {
    const ctx = context('ticket.status_changed');
    delete ctx.ticket.statusBase;
    expect(await executeForEvent(ctx, {})).toMatchObject({ skippedReason: 'handed_over' });
  });
});

describe('resumeWaitingRuns', () => {
  const handedOverAt = new Date('2026-11-30T18:00:00Z');
  const run = (over = {}) => ({
    id: 81, workflowId: 5, workflowVersionId: null, ticketId: 501, eventType: 'ticket.created', status: 'waiting',
    resumeAt: new Date('2026-11-30T19:00:00Z'), resumeNodeId: 'send', resumeState: { state: {} },
    eventContext: { event: { type: 'ticket.created' }, workspace: { id: 1 }, ticket: { id: 501 } },
    triggerSource: 'ticketpulse_native', executionMode: 'live', dryRun: false,
    startedAt: new Date('2026-11-30T17:00:00Z'), ...over,
  });

  beforeEach(() => {
    prismaMock.notificationWorkflow.findUnique.mockResolvedValue({ id: 5, name: 'Remind later', publishedDefinition: { nodes: [], edges: [] } });
    prismaMock.notificationWorkflowRun.update.mockResolvedValue({});
  });

  test('parked before the hand-over: stays asleep, marked like a hand-over cancel', async () => {
    prismaMock.notificationWorkflowRun.findMany.mockResolvedValue([run()]);
    prismaMock.ticket.findUnique.mockResolvedValue({ handedOverTo: TEAM, handedOverAt, status: 'Closed', workspaceId: 1 });
    const out = await resumeWaitingRuns();
    expect(out).toEqual({ due: 1, resumed: 1 });
    expect(prismaMock.notificationWorkflowRun.update).toHaveBeenCalledTimes(1);
    expect(prismaMock.notificationWorkflowRun.update).toHaveBeenCalledWith({
      where: { id: 81 },
      data: expect.objectContaining({
        status: 'skipped', resumeAt: null, resumeNodeId: null, completedAt: expect.any(Date),
        error: 'handed_over: cancelled — the ticket was handed over to Example Solutions Team',
      }),
    });
  });

  test('started after the hand-over (a requester reply\'s run), the hand-over\'s own run, not handed over, or still open (close failed): not stopped by it', async () => {
    const notByHandOver = () => !prismaMock.notificationWorkflowRun.update.mock.calls
      .some(([q]) => String(q?.data?.error || '').startsWith('handed_over'));
    const closed = { handedOverTo: TEAM, handedOverAt, status: 'Closed', workspaceId: 1 };
    for (const [r, ticket] of [
      [run({ startedAt: new Date('2026-11-30T18:30:00Z'), eventType: 'ticket.reply_received' }), closed],
      [run({ eventType: 'ticket.handed_over' }), closed],
      [run(), { handedOverTo: null, handedOverAt: null, status: 'Closed', workspaceId: 1 }],
      [run(), { ...closed, status: 'Open' }],
    ]) {
      jest.clearAllMocks();
      prismaMock.notificationWorkflowRun.findMany.mockResolvedValue([r]);
      prismaMock.ticket.findUnique.mockResolvedValue(ticket);
      await resumeWaitingRuns().catch(() => {});
      expect(notByHandOver()).toBe(true);
    }
  });
});
