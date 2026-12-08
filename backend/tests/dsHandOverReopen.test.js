import { jest } from '@jest/globals';

/**
 * Hand over to another team (DS hand-over, Nov 2026): a ticket that reopens
 * is the team's ticket again, so every terminal → open move clears the
 * hand-over marker (handedOverTo / handedOverAt / handedOverBy) through one
 * helper (utils/handOverMarker.js):
 *   - the workflow engine's update-ticket step (TP-born);
 *   - the FreshService upsert (ticketRepository) when the ticket comes back open;
 *   - (changeStatus, updateFsTicket and the on-open reconcile have their own tests).
 * A requester reply on a handed-over, closed ticket still reopens it through
 * the reopen workflow — that is the workflow step below. Invented names only.
 */

const prismaMock = {
  notificationWorkflowRun: { create: jest.fn(), update: jest.fn(), findMany: jest.fn() },
  notificationWorkflowStepRun: { create: jest.fn(), update: jest.fn() },
  notificationDelivery: { create: jest.fn(), findFirst: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn(), create: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn() },
  requester: { findUnique: jest.fn() },
};
const BASES = { open: 'Open', pending: 'Pending', resolved: 'Resolved', closed: 'Closed' };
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
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({ default: { enqueueFieldSync: jest.fn().mockResolvedValue({}), getInteractiveClient: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { updateFsTicket: jest.fn(), _emitFieldsUpdated: jest.fn() } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  emitTicketEvent: jest.fn(), default: { emitTicketEvent: jest.fn(), emitTicketLifecycleNotifications: jest.fn() },
}));
jest.unstable_mockModule('../src/services/autoCloseResolvedService.js', () => ({ default: { closedInsteadOfResolved: jest.fn(async (_ws, s) => s) } }));
jest.unstable_mockModule('../src/services/ticketRollUpService.js', () => ({ default: { openChildrenOf: jest.fn(async () => []) } }));
jest.unstable_mockModule('../src/services/ticketReopenService.js', () => ({ default: { observeStatusTransition: jest.fn(async () => ({})) } }));
jest.unstable_mockModule('../src/services/reviewQueueSettleService.js', () => ({ default: { settleOnChange: jest.fn(async () => ({})) } }));
const followUpMock = { afterRequesterReplyEvent: jest.fn(async () => ({})) };
jest.unstable_mockModule('../src/services/requesterReplyFollowUp.js', () => ({ ...followUpMock, default: followUpMock }));

const { handOverClearedOnReopen, terminalBaseByName, HAND_OVER_CLEARED } = await import('../src/utils/handOverMarker.js');
const { executeUpdateTicketNode } = await import('../src/services/notificationWorkflowEngine.js');
const { default: ticketRepository } = await import('../src/services/ticketRepository.js');

const HANDED = { handedOverTo: 'Example Solutions Team', handedOverAt: new Date('2026-11-27T18:00:00Z'), handedOverBy: 'ada@example.com' };

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.ticket.update.mockImplementation(({ data }) => Promise.resolve({ id: 100, ...data }));
  prismaMock.ticket.updateMany.mockResolvedValue({ count: 1 });
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
});

describe('handOverClearedOnReopen', () => {
  test('clears only a handed-over ticket moving from a terminal base to an open one', () => {
    expect(handOverClearedOnReopen(HANDED, { fromBase: 'Closed', toBase: 'Open', toStatus: 'Open' })).toEqual({ ...HAND_OVER_CLEARED });
    expect(handOverClearedOnReopen(HANDED, { fromBase: 'Resolved', toBase: 'Pending', toStatus: 'Pending Response' })).toEqual({ ...HAND_OVER_CLEARED });
    expect(handOverClearedOnReopen(HANDED, { fromBase: 'Resolved', toBase: 'Closed' })).toEqual({});
    expect(handOverClearedOnReopen(HANDED, { fromBase: 'Open', toBase: 'Pending' })).toEqual({});
    expect(handOverClearedOnReopen(HANDED, { fromBase: 'Closed', toBase: null, toStatus: 'Deleted' })).toEqual({});
    expect(handOverClearedOnReopen({ handedOverTo: null }, { fromBase: 'Closed', toBase: 'Open' })).toEqual({});
  });

  test('base by name for the FreshService paths (labels and codes)', () => {
    expect(terminalBaseByName('Closed')).toBe('Closed');
    expect(terminalBaseByName('Resolved')).toBe('Resolved');
    expect(terminalBaseByName('5')).toBe('Closed');
    expect(terminalBaseByName('Pending Response')).toBe('Open');
    expect(terminalBaseByName('')).toBeNull();
  });
});

describe('the workflow update-ticket step (TP-born): a reopen clears the marker', () => {
  const NODE = { id: 'reopen', type: 'update_ticket', data: { setStatus: 'Open', note: 'Reopened automatically — the requester replied.' } };
  const CTX = { event: { type: 'ticket.reply_received' }, ticket: { id: 100, workspaceId: 1 }, workspace: { id: 1 } };
  const ACTOR = { name: 'Ticket Pulse', kind: 'workflow' };

  test('the requester reply reopens the handed-over ticket and the marker goes', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({
      id: 100, workspaceId: 1, origin: 'ticketpulse', status: 'Closed', createdAt: new Date('2026-11-20T17:00:00Z'),
      resolvedAt: new Date('2026-11-27T18:00:00Z'), closedAt: new Date('2026-11-27T18:00:00Z'), resolvedByKind: 'handover', ...HANDED,
    });
    await executeUpdateTicketNode(NODE, CTX, { actor: ACTOR });
    const patch = prismaMock.ticket.update.mock.calls.map(([{ data }]) => data).find((d) => d.status === 'Open');
    expect(patch).toMatchObject({ status: 'Open', resolvedByKind: null, handedOverTo: null, handedOverAt: null, handedOverBy: null });
  });

  test('a ticket never handed over gets no marker fields in its patch', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue({
      id: 100, workspaceId: 1, origin: 'ticketpulse', status: 'Closed', createdAt: new Date('2026-11-20T17:00:00Z'), handedOverTo: null,
    });
    await executeUpdateTicketNode(NODE, CTX, { actor: ACTOR });
    const patch = prismaMock.ticket.update.mock.calls.map(([{ data }]) => data).find((d) => d.status === 'Open');
    expect(patch).not.toHaveProperty('handedOverTo');
  });

  // 8 Dec 2026: the reply follow-ups (hand-back, nobody-has-it) after a reopen
  // that came after a Wait step — the first pass left the ticket closed.
  const flush = async () => { for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r)); };
  const closedHanded = () => ({
    id: 100, workspaceId: 1, origin: 'ticketpulse', status: 'Closed', createdAt: new Date('2026-11-20T17:00:00Z'), ...HANDED,
  });

  test('a resumed reply run that reopens runs the follow-ups with the row as it was (marker included)', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue(closedHanded());
    const ctx = { ...CTX, event: { type: 'ticket.reply_received', dedupeStamp: 'reply:7001', extra: { entryId: 7001, from: 'alex@example.com' } } };
    await executeUpdateTicketNode(NODE, ctx, { actor: ACTOR, resumed: true });
    await flush();
    expect(followUpMock.afterRequesterReplyEvent).toHaveBeenCalledTimes(1);
    expect(followUpMock.afterRequesterReplyEvent).toHaveBeenCalledWith({
      before: expect.objectContaining({ id: 100, handedOverTo: 'Example Solutions Team', handedOverBy: 'ada@example.com' }),
      statusBaseBefore: 'Closed',
      stamp: 'reply:7001',
      extra: { entryId: 7001, from: 'alex@example.com' },
    });
  });

  test('the first pass (not resumed) and other events leave it to the event door', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue(closedHanded());
    await executeUpdateTicketNode(NODE, CTX, { actor: ACTOR });
    prismaMock.ticket.findUnique.mockResolvedValue(closedHanded());
    await executeUpdateTicketNode(NODE, { ...CTX, event: { type: 'ticket.updated' } }, { actor: ACTOR, resumed: true });
    await flush();
    expect(followUpMock.afterRequesterReplyEvent).not.toHaveBeenCalled();
  });
});

describe('the FreshService upsert (sync): the ticket comes back open', () => {
  const row = (over = {}) => ({
    id: 501, workspaceId: 1, origin: 'freshservice', freshserviceTicketId: 246810n, subject: 'Power app form fails', status: 'Closed', priority: 2,
    ...HANDED, ...over,
  });
  const payload = (status) => ({ freshserviceTicketId: 246810, workspaceId: 1, subject: 'Power app form fails', status, priority: 2, spam: false, deleted: false });

  test('reopened in FreshService: the marker is cleared in the same write', async () => {
    prismaMock.ticket.findUnique.mockResolvedValueOnce(row()).mockResolvedValueOnce(row({ status: 'Open', handedOverTo: null }));
    await ticketRepository.upsert(payload('Open'));
    expect(prismaMock.ticket.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'Open', handedOverTo: null, handedOverAt: null, handedOverBy: null }),
    }));
  });

  test('still closed (or moving between closed statuses): untouched', async () => {
    prismaMock.ticket.findUnique.mockResolvedValue(row({ status: 'Resolved' }));
    await ticketRepository.upsert(payload('Closed'));
    expect(prismaMock.ticket.updateMany.mock.calls[0][0].data).not.toHaveProperty('handedOverTo');
  });
});
