import { jest } from '@jest/globals';

// Back from the other team, and silent reopens (8 Dec 2026). An IT agent
// handed a ticket to another team; six days later the requester wrote to IT on
// that thread with a new request. The reopen workflow reopened it, the marker
// went, and it sat open and unassigned with nobody told. Invented people and
// tickets only.

const prismaMock = {
  ticket: { findFirst: jest.fn(), findUnique: jest.fn() },
  ticketActivity: { findFirst: jest.fn(), findMany: jest.fn(), update: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  workspaceAccess: { findMany: jest.fn() },
  requester: { findUnique: jest.fn() },
  workspace: { findUnique: jest.fn() },
  ticketLink: { findFirst: jest.fn() },
  ticketThreadEntry: { findFirst: jest.fn() },
  appSettings: { create: jest.fn(), deleteMany: jest.fn(), findUnique: jest.fn() },
};
const statusServiceMock = { resolveBaseStatus: jest.fn() };
const activityRepoMock = { create: jest.fn() };
const ticketServiceMock = { assignTicket: jest.fn(), updateFsTicket: jest.fn() };
const awayMock = { forTechnician: jest.fn() };
const assignmentRepoMock = { getConfig: jest.fn(), getOpenPipelineRun: jest.fn() };
const pipelineMock = { runPipeline: jest.fn() };
const alertMock = { sendHandBackAlert: jest.fn() };
const teamForwardMock = { partnerForTicketAddress: jest.fn() };
const ownerAwayMock = { exemptionFor: jest.fn() };
const coordinatorsMock = { getEffective: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: statusServiceMock }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityRepoMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: ticketServiceMock }));
jest.unstable_mockModule('../src/services/assigneeAwayService.js', () => ({ default: awayMock }));
jest.unstable_mockModule('../src/services/assignmentRepository.js', () => ({ default: assignmentRepoMock }));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({ default: pipelineMock }));
jest.unstable_mockModule('../src/services/agentAlertService.js', () => ({ default: alertMock }));
jest.unstable_mockModule('../src/services/teamForwardService.js', () => ({ default: teamForwardMock }));
jest.unstable_mockModule('../src/services/ownerAwayRerouteService.js', () => ({ default: ownerAwayMock }));
jest.unstable_mockModule('../src/services/workspaceCoordinatorService.js', () => ({ default: coordinatorsMock }));
jest.unstable_mockModule('../src/services/handOverReplyNoticeService.js', () => ({ replyExcerpt: (t) => String(t || '').slice(0, 300) }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ sseManager: { broadcast: jest.fn() } }));

const {
  default: service, handOverFromEvent, handBackFromActivities, RETURNED_FROM_TEAM_ACTIVITY, REOPEN_ASSIGNMENT_ACTIVITY, REOPEN_TRIGGER_SOURCE,
  HAND_BACK_ACTOR, RECENT_REOPEN_MS, CLAIM_GRACE_MS, returnClaimKey, bareEmail, giveBackResult,
} = await import('../src/services/handBackService.js');

const NOW = new Date('2026-12-08T18:00:00Z');
const HANDED_AT = '2026-12-02T19:00:00.000Z';
const BEFORE = {
  id: 900, workspaceId: 1, status: 'Closed', origin: 'ticketpulse', nativeNumber: 4321, subject: 'Laptop dock flickers',
  handedOverTo: 'Example Solutions', handedOverBy: 'jordan.lee@example.com', handedOverAt: new Date(HANDED_AT),
  requesterId: 55, requester: { name: 'Alex Example', email: 'alex@example.com' }, resolvedAt: null, closedAt: new Date(HANDED_AT),
};
const EXTRA = { entryId: 7001, from: 'alex@example.com', fromName: 'Alex Example' };
const ENTRY = {
  id: 7001, occurredAt: new Date(NOW.getTime() - 60e3), actorEmail: 'alex@example.com', actorName: 'Alex Example', authorType: 'requester', rawPayload: {},
  bodyText: 'Hi, could I also get a design software licence please?',
};
const OPEN_ROW = {
  id: 900, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 4321, freshserviceTicketId: null, subject: 'Laptop dock flickers', status: 'Open',
  assignedTechId: null, isNoise: false, noiseRuleMatched: null, triageMode: null, reopenedAt: NOW, handedOverTo: null, groupId: null, internalGroupId: null,
};
const JORDAN = { id: 7, name: 'Jordan Lee', email: 'jordan.lee@example.com', isActive: true };
const OVER_ROW = { id: 4400, performedAt: new Date(HANDED_AT), performedBy: 'Jordan Lee', details: { teamLabel: 'Example Solutions', actorEmail: 'jordan.lee@example.com', closed: true } };
const uniqueViolation = () => Object.assign(new Error('Unique constraint failed on the fields: (`key`)'), { code: 'P2002' });

let order;
beforeEach(() => {
  jest.clearAllMocks();
  order = [];
  statusServiceMock.resolveBaseStatus.mockImplementation(async (_ws, s) => ({ Open: 'Open', Closed: 'Closed', Resolved: 'Resolved' }[s] || 'Open'));
  prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN_ROW });
  prismaMock.ticket.findUnique.mockResolvedValue({ handedOverTo: null, reopenedAt: NOW, assignedTechId: null });
  // The hand-over's own history row (its id keys the claim).
  prismaMock.ticketActivity.findFirst.mockImplementation(async ({ where }) => (where.activityType === 'handed_over' ? { ...OVER_ROW } : null));
  prismaMock.ticketActivity.findMany.mockResolvedValue([]);
  prismaMock.ticketActivity.update.mockResolvedValue({});
  prismaMock.technician.findFirst.mockImplementation(async ({ where }) => {
    if (where.isActive === true) return null; // the writer is not one of our agents
    return String(where.email?.equals || '').toLowerCase() === JORDAN.email ? { ...JORDAN } : null;
  });
  prismaMock.workspace.findUnique.mockResolvedValue({ name: 'IT' });
  prismaMock.ticketLink.findFirst.mockResolvedValue(null);
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...ENTRY });
  prismaMock.appSettings.create.mockImplementation(async () => { order.push('claim'); return { id: 1 }; });
  prismaMock.appSettings.deleteMany.mockResolvedValue({ count: 0 });
  prismaMock.appSettings.findUnique.mockResolvedValue(null);
  activityRepoMock.create.mockImplementation(async (row) => { order.push(`activity:${row.activityType}`); return { id: 501, ...row }; });
  ticketServiceMock.assignTicket.mockImplementation(async () => { order.push('assign'); return { changed: true }; });
  ticketServiceMock.updateFsTicket.mockImplementation(async (_id, _ws, input) => { order.push('assign_fs'); return { id: 900, assignedTechId: input.assignedTechId }; });
  awayMock.forTechnician.mockResolvedValue(null);
  assignmentRepoMock.getConfig.mockResolvedValue({ isEnabled: true, dryRunMode: false, autoAssign: true });
  coordinatorsMock.getEffective.mockResolvedValue({ technicianIds: [], mode: 'first_available' });
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.workspaceAccess.findMany.mockResolvedValue([]);
  assignmentRepoMock.getOpenPipelineRun.mockResolvedValue(null);
  pipelineMock.runPipeline.mockImplementation(async () => { order.push('pipeline'); return { id: 1 }; });
  alertMock.sendHandBackAlert.mockImplementation(async () => { order.push('alert'); return { sent: true }; });
  teamForwardMock.partnerForTicketAddress.mockResolvedValue(null);
  ownerAwayMock.exemptionFor.mockResolvedValue(null);
});

describe('handOverFromEvent (pure)', () => {
  test('what the mail intake saw on arrival wins', () => {
    const hand = handOverFromEvent({ before: { ...BEFORE, handedOverTo: null }, statusBaseBefore: 'Open', extra: { handOverAtArrival: { to: 'Example Solutions', by: 'jordan.lee@example.com', at: HANDED_AT } } });
    expect(hand).toEqual({ teamLabel: 'Example Solutions', handedOverBy: 'jordan.lee@example.com', handedOverAt: HANDED_AT, source: 'arrival' });
  });

  test('a redacted `by` (a context stored across a Wait) never wins over the ticket\'s own handed_over_by', () => {
    const hand = handOverFromEvent({ before: BEFORE, statusBaseBefore: 'Closed', extra: { handOverAtArrival: { to: 'Example Solutions', by: '[redacted-email]', at: HANDED_AT } } });
    expect(hand.handedOverBy).toBe('jordan.lee@example.com');
    expect(bareEmail('[redacted-email]')).toBe('');
  });

  test('the event ticket counts only while it was closed (a failed close is not in effect)', () => {
    expect(handOverFromEvent({ before: BEFORE, statusBaseBefore: 'Closed', extra: {} })).toMatchObject({ source: 'event_ticket', teamLabel: 'Example Solutions' });
    expect(handOverFromEvent({ before: BEFORE, statusBaseBefore: 'Open', extra: {} })).toBeNull();
    expect(handOverFromEvent({ before: { ...BEFORE, handedOverTo: null }, statusBaseBefore: 'Closed', extra: {} })).toBeNull();
  });
});

describe('detect: who wrote (read from the thread entry)', () => {
  test('the requester on a ticket still handed over → a return', async () => {
    const hand = await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: EXTRA, now: NOW });
    expect(hand).toMatchObject({ teamLabel: 'Example Solutions', handedOverBy: 'jordan.lee@example.com', writer: { kind: 'requester', name: 'Alex Example' }, entryId: 7001 });
  });

  test('the entry\'s address wins over the event\'s (a redacted or wrong `from` does not matter)', async () => {
    const hand = await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: { entryId: 7001, from: '[redacted-email]' }, now: NOW });
    expect(hand.writer).toEqual({ email: 'alex@example.com', name: 'Alex Example', kind: 'requester' });
  });

  test('someone else who is neither the other team nor our agent → a return too', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...ENTRY, actorEmail: 'sam.other@example.com', actorName: 'Sam Other' });
    const hand = await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: { entryId: 7001 }, now: NOW });
    expect(hand).toMatchObject({ writer: { kind: 'other', email: 'sam.other@example.com', name: 'Sam Other' } });
  });

  test('an unknown writer (no address on the entry or the event, e.g. a FreshService entry with no actor e-mail) → never a return', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...ENTRY, actorEmail: null });
    expect(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: { entryId: 7001, hasFromEmail: true }, now: NOW })).toBeNull();
    expect(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: { entryId: 7001, from: 'not an address' }, now: NOW })).toBeNull();
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
    expect(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: {}, now: NOW })).toBeNull();
  });

  test('a member of the receiving team → not a return', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...ENTRY, actorEmail: 'dev@solutions.example' });
    teamForwardMock.partnerForTicketAddress.mockResolvedValue({ id: 3, label: 'Example Solutions', matchedBy: 'member' });
    expect(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: { entryId: 7001 }, now: NOW })).toBeNull();
    expect(teamForwardMock.partnerForTicketAddress).toHaveBeenCalledWith(1, { handedOverTo: 'Example Solutions' }, 'dev@solutions.example');
  });

  test('one of our own agents, an agent entry, an agent forward, a survey → not a return', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...ENTRY, actorEmail: 'casey@example.com' });
    prismaMock.technician.findFirst.mockResolvedValueOnce({ id: 8 });
    expect(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: { entryId: 7001 }, now: NOW })).toBeNull();
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...ENTRY, authorType: 'agent' });
    expect(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: EXTRA, now: NOW })).toBeNull();
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...ENTRY });
    expect(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: { ...EXTRA, forwardedBy: 'casey@example.com' }, now: NOW })).toBeNull();
    expect(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: { ...EXTRA, senderIsAgent: true }, now: NOW })).toBeNull();
    expect(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: { ...EXTRA, isSurveyResponse: true }, now: NOW })).toBeNull();
  });

  test('a ticket never handed over → no return', async () => {
    const plain = { ...BEFORE, handedOverTo: null, handedOverBy: null, handedOverAt: null };
    expect(await service.detect({ before: plain, statusBaseBefore: 'Closed', extra: EXTRA, now: NOW })).toBeNull();
  });
});

describe('detect: order robustness (the marker cleared before the event read it)', () => {
  const cleared = { ...BEFORE, status: 'Open', handedOverTo: null, handedOverBy: null, handedOverAt: null };
  const overRow = { performedAt: new Date(HANDED_AT), performedBy: 'Jordan Lee', details: { teamLabel: 'Example Solutions', actorEmail: 'jordan.lee@example.com', closed: true } };
  const reopenBy = (row) => prismaMock.ticketActivity.findMany.mockImplementation(async ({ where }) => (
    Array.isArray(where.activityType?.in) && where.activityType.in.includes('status_changed') ? [row] : []));
  const overOnly = () => prismaMock.ticketActivity.findFirst.mockImplementation(async ({ where }) => (where.activityType === 'handed_over' ? overRow : null));

  test('a recent reopen by the reopen workflow, after the hand-over, caused by this reply → read from the hand-over row', async () => {
    overOnly();
    reopenBy({ activityType: 'workflow_updated_ticket', details: { changes: { status: { from: 'Closed', to: 'Open' } }, actorKind: 'workflow' } });
    const hand = await service.detect({ before: cleared, statusBaseBefore: 'Open', extra: EXTRA, now: NOW });
    expect(hand).toMatchObject({ source: 'history', teamLabel: 'Example Solutions', handedOverBy: 'jordan.lee@example.com' });
  });

  test('the FreshService sync reopening it counts; a FreshService agent or a person here reopening it does not', async () => {
    overOnly();
    reopenBy({ activityType: 'status_changed', details: { oldStatus: 'Closed', newStatus: 'Open', actorKind: 'freshservice_sync', actorFsId: null } });
    expect(await service.detect({ before: cleared, statusBaseBefore: 'Open', extra: EXTRA, now: NOW })).toMatchObject({ source: 'history' });

    reopenBy({ activityType: 'status_changed', details: { oldStatus: 'Closed', newStatus: 'Open', actorKind: 'freshservice_sync', actorFsId: '5550001' } });
    prismaMock.technician.findFirst.mockImplementation(async ({ where }) => (where.freshserviceId ? { id: 8 } : null));
    expect(await service.detect({ before: cleared, statusBaseBefore: 'Open', extra: EXTRA, now: NOW })).toBeNull();

    reopenBy({ activityType: 'status_changed', details: { oldStatus: 'Closed', newStatus: 'Open', actorKind: 'human', actorEmail: 'casey@example.com' } });
    expect(await service.detect({ before: cleared, statusBaseBefore: 'Open', extra: EXTRA, now: NOW })).toBeNull();
  });

  test('a reply written after the reopen, an old reopen, a return already recorded, or a hand-over that never closed → nothing', async () => {
    overOnly();
    reopenBy({ activityType: 'workflow_updated_ticket', details: { changes: { status: { to: 'Open' } } } });
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValueOnce({ ...ENTRY, occurredAt: new Date(NOW.getTime() + 10 * 60e3) });
    expect(await service.detect({ before: cleared, statusBaseBefore: 'Open', extra: EXTRA, now: NOW })).toBeNull();

    prismaMock.ticket.findUnique.mockResolvedValueOnce({ handedOverTo: null, reopenedAt: new Date(NOW.getTime() - RECENT_REOPEN_MS - 1000) });
    expect(await service.detect({ before: cleared, statusBaseBefore: 'Open', extra: EXTRA, now: NOW })).toBeNull();

    prismaMock.ticketActivity.findFirst.mockImplementation(async ({ where }) => (where.activityType === 'handed_over' ? overRow : { id: 1 }));
    expect(await service.detect({ before: cleared, statusBaseBefore: 'Open', extra: EXTRA, now: NOW })).toBeNull();

    prismaMock.ticketActivity.findFirst.mockImplementation(async ({ where }) => (where.activityType === 'handed_over' ? { ...overRow, details: { ...overRow.details, closed: false } } : null));
    expect(await service.detect({ before: cleared, statusBaseBefore: 'Open', extra: EXTRA, now: NOW })).toBeNull();
  });
});

describe('claim: one return per hand-over, across instances', () => {
  const hand = { teamLabel: 'Example Solutions', handedOverAt: HANDED_AT, handOverActivityId: 4400, entryId: 7001 };
  // A tiny app_settings: its unique key makes a second insert fail (P2002).
  const keys = new Set();
  const realStore = () => {
    keys.clear();
    prismaMock.appSettings.create.mockImplementation(async ({ data }) => {
      if (keys.has(data.key)) throw uniqueViolation();
      keys.add(data.key);
      return { id: keys.size, ...data };
    });
    prismaMock.appSettings.deleteMany.mockImplementation(async ({ where }) => {
      const had = typeof where.key === 'string' && keys.delete(where.key);
      return { count: had ? 1 : 0 };
    });
  };

  test('the key is the hand-over\'s own history row id (the marker time only when it has none); the second insert loses', async () => {
    expect(returnClaimKey(900, hand)).toBe('returned_from_team:t900:h4400');
    expect(returnClaimKey(900, { handedOverAt: HANDED_AT })).toBe(`returned_from_team:t900:at${Date.parse(HANDED_AT)}`);
    expect(await service.claim({ before: BEFORE, statusBaseBefore: 'Closed', handBack: hand, now: NOW })).toBe(true);
    expect(prismaMock.appSettings.create).toHaveBeenCalledWith({ data: expect.objectContaining({ key: 'returned_from_team:t900:h4400' }) });
    // Old claims are tidied away on each new one.
    expect(prismaMock.appSettings.deleteMany).toHaveBeenCalledWith({ where: { key: { startsWith: 'returned_from_team:' }, updatedAt: { lt: expect.any(Date) } } });
    prismaMock.appSettings.create.mockRejectedValueOnce(uniqueViolation());
    expect(await service.claim({ before: BEFORE, statusBaseBefore: 'Closed', handBack: hand, now: NOW })).toBe(false);
  });

  test('reply A through the marker and reply B through the history fallback make ONE claim', async () => {
    realStore();
    const a = await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: EXTRA, now: NOW });
    expect(a).toMatchObject({ source: 'event_ticket', handOverActivityId: 4400 });
    expect(await service.claim({ before: BEFORE, statusBaseBefore: 'Closed', handBack: a, now: NOW })).toBe(true);

    const cleared = { ...BEFORE, status: 'Open', handedOverTo: null, handedOverBy: null, handedOverAt: null };
    prismaMock.ticketActivity.findMany.mockImplementation(async ({ where }) => (
      Array.isArray(where.activityType?.in) && where.activityType.in.includes('status_changed')
        ? [{ activityType: 'workflow_updated_ticket', details: { changes: { status: { to: 'Open' } } } }] : []));
    const b = await service.detect({ before: cleared, statusBaseBefore: 'Open', extra: { ...EXTRA, entryId: 7002 }, now: NOW });
    expect(b).toMatchObject({ source: 'history', handOverActivityId: 4400 });
    expect(await service.claim({ before: cleared, statusBaseBefore: 'Open', handBack: b, now: NOW })).toBe(false);
    expect([...keys]).toEqual(['returned_from_team:t900:h4400']);
  });

  test('never claimed for a ticket the reply left closed', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN_ROW, status: 'Closed' });
    expect(await service.claim({ before: BEFORE, statusBaseBefore: 'Closed', handBack: hand, now: NOW })).toBeNull();
    expect(prismaMock.appSettings.create).not.toHaveBeenCalled();
  });

  test('a second reply on the same hand-over, the return recorded: no second row, assignment or alert', async () => {
    prismaMock.appSettings.create.mockRejectedValue(uniqueViolation());
    prismaMock.ticketActivity.findMany.mockImplementation(async ({ where }) => (
      where.activityType?.in?.includes('returned_from_team') ? [{ details: { handOverActivityId: 4400 } }] : []));
    const out = await service.afterReplyReopen({ before: BEFORE, statusBaseBefore: 'Closed', stamp: 'reply:7002', extra: { ...EXTRA, entryId: 7002 }, now: NOW });
    expect(out).toEqual({ skipped: 'already_returned' });
    expect(activityRepoMock.create).not.toHaveBeenCalled();
    expect(ticketServiceMock.assignTicket).not.toHaveBeenCalled();
    expect(pipelineMock.runPipeline).not.toHaveBeenCalled();
    expect(alertMock.sendHandBackAlert).not.toHaveBeenCalled();
  });

  test('a second reply while the holder is still at work (fresh claim, no row yet) → nothing; a stale claim with no row → a plain reopen', async () => {
    prismaMock.appSettings.create.mockRejectedValue(uniqueViolation());
    prismaMock.appSettings.findUnique.mockResolvedValue({ value: JSON.stringify({ claimedAt: new Date(NOW.getTime() - 30e3).toISOString() }), updatedAt: NOW });
    const args = { before: BEFORE, statusBaseBefore: 'Closed', stamp: 'reply:7002', extra: { ...EXTRA, entryId: 7002 }, now: NOW };
    expect(await service.afterReplyReopen(args)).toEqual({ skipped: 'return_in_progress' });

    prismaMock.appSettings.findUnique.mockResolvedValue({ value: JSON.stringify({ claimedAt: new Date(NOW.getTime() - CLAIM_GRACE_MS - 60e3).toISOString() }), updatedAt: NOW });
    expect(await service.afterReplyReopen(args)).toEqual({ sentForAssignment: true, outcome: 'queued' });
    expect(activityRepoMock.create.mock.calls.map(([r]) => r.activityType)).toEqual([REOPEN_ASSIGNMENT_ACTIVITY]);
    expect(ticketServiceMock.assignTicket).not.toHaveBeenCalled();
  });

  test('a claim taken but never acted on is released: busy ticket, not open, an error', async () => {
    realStore();
    // Busy: another follow-up for this ticket is running in this process.
    service._inFlight.add(900);
    expect(await service.afterReplyReopen({ before: BEFORE, statusBaseBefore: 'Closed', stamp: 'reply:7001', extra: EXTRA, now: NOW })).toEqual({ skipped: 'in_progress' });
    service._inFlight.delete(900);
    expect(keys.size).toBe(0);

    // Closed again by the time the work runs (the claim was taken by the caller).
    keys.add('returned_from_team:t900:h4400');
    prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN_ROW, status: 'Closed' });
    const claimed = { ...(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: EXTRA, now: NOW })), claimed: true };
    expect(await service.afterReplyReopen({ before: BEFORE, statusBaseBefore: 'Closed', stamp: 'reply:7001', extra: EXTRA, handBack: claimed, now: NOW })).toEqual({ skipped: 'not_open' });
    expect(keys.size).toBe(0);

    // The history row cannot be written.
    prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN_ROW });
    activityRepoMock.create.mockRejectedValueOnce(new Error('db down'));
    expect(await service.afterReplyReopen({ before: BEFORE, statusBaseBefore: 'Closed', stamp: 'reply:7001', extra: EXTRA, now: NOW })).toMatchObject({ skipped: 'error' });
    expect(keys.size).toBe(0);
    // …so the next reply is a return again.
    expect(await service.afterReplyReopen({ before: BEFORE, statusBaseBefore: 'Closed', stamp: 'reply:7003', extra: { ...EXTRA, entryId: 7003 }, now: NOW })).toMatchObject({ outcome: 'assigned_back' });
    expect(keys.size).toBe(1);
  });

  test('a claim that cannot be written → handled as a plain reopen (an assignment run), never as a return', async () => {
    prismaMock.appSettings.create.mockRejectedValue(new Error('connection reset'));
    const out = await service.afterReplyReopen({ before: BEFORE, statusBaseBefore: 'Closed', stamp: 'reply:7001', extra: EXTRA, now: NOW });
    expect(out).toEqual({ sentForAssignment: true, outcome: 'queued' });
    expect(ticketServiceMock.assignTicket).not.toHaveBeenCalled();
  });
});
describe('afterReplyReopen: give it back', () => {
  const run = (more = {}) => service.afterReplyReopen({
    before: BEFORE, statusBaseBefore: 'Closed', stamp: 'reply:7001', extra: EXTRA, now: NOW, ...more,
  });

  test('active and here → claim, history row, assigned back (only if still unassigned) with the note, then alerted', async () => {
    const out = await run({ newRequest: { suggested: true, reason: 'Asks for a design software licence, not the dock.' } });

    expect(out).toMatchObject({ handBack: true, outcome: 'assigned_back', assignedTechId: 7 });
    expect(order).toEqual(['claim', `activity:${RETURNED_FROM_TEAM_ACTIVITY}`, 'assign', 'alert']);
    const row = activityRepoMock.create.mock.calls[0][0];
    expect(row).toMatchObject({
      ticketId: 900,
      activityType: 'returned_from_team',
      performedBy: 'Alex Example',
      details: expect.objectContaining({
        teamLabel: 'Example Solutions', fromName: 'Alex Example', fromEmail: 'alex@example.com', entryId: 7001, replyStamp: 'reply:7001',
        handedOverBy: 'jordan.lee@example.com', handedOverAt: HANDED_AT, workspaceName: 'IT', writerKind: 'requester',
      }),
    });
    expect(ticketServiceMock.assignTicket).toHaveBeenCalledWith(900, 1, 7, HAND_BACK_ACTOR, {
      suppressRequesterMail: true, handBackAlertTo: 7, onlyIfUnassigned: true, auditNote: 'Back from Example Solutions: Alex Example wrote to IT',
    });
    expect(pipelineMock.runPipeline).not.toHaveBeenCalled();
    expect(alertMock.sendHandBackAlert).toHaveBeenCalledWith(expect.objectContaining({
      technician: expect.objectContaining({ id: 7 }),
      writerName: 'Alex Example',
      teamLabel: 'Example Solutions',
      handedOverAt: HANDED_AT,
      workspaceName: 'IT',
      suggestion: { reason: 'Asks for a design software licence, not the dock.' },
      key: 'entry:7001',
      excerpt: expect.stringContaining('design software licence'),
    }));
    expect(prismaMock.ticketActivity.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 501 }, data: { details: expect.objectContaining({ outcome: 'assigned_back', assignedTechId: 7, assignedTechName: 'Jordan Lee' }) },
    }));
  });

  test('someone took it between the check and the write → theirs: recorded, nobody alerted, no run', async () => {
    ticketServiceMock.assignTicket.mockResolvedValue({ changed: false, raced: true });
    const out = await run();
    expect(out).toMatchObject({ outcome: 'already_assigned', raced: true });
    expect(alertMock.sendHandBackAlert).not.toHaveBeenCalled();
    expect(pipelineMock.runPipeline).not.toHaveBeenCalled();
  });

  test('no suggestion → the alert carries none', async () => {
    await run({ newRequest: { suggested: false, reason: 'not_a_new_request' } });
    expect(alertMock.sendHandBackAlert).toHaveBeenCalledWith(expect.objectContaining({ suggestion: null }));
  });

  test('a FreshService-born ticket goes back through the FreshService write path, only if still unassigned, by what the write really did', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN_ROW, origin: 'freshservice', freshserviceTicketId: BigInt(888001) });
    expect(await run()).toMatchObject({ outcome: 'assigned_back', assignedTechId: 7 });
    expect(ticketServiceMock.updateFsTicket).toHaveBeenCalledWith(900, 1, { assignedTechId: 7 }, HAND_BACK_ACTOR, {
      suppressRequesterMail: true, handBackAlertTo: 7, onlyIfUnassigned: true, auditDetails: { note: 'Back from Example Solutions: Alex Example wrote to IT' },
    });
  });

  test('FreshService-born: refused because someone has it → theirs; imported history left as it is → nobody has it (coordinators)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN_ROW, origin: 'freshservice', freshserviceTicketId: BigInt(888001) });
    ticketServiceMock.updateFsTicket.mockResolvedValueOnce({ id: 900, assignedTechId: 12, raced: true, skipped: 'already_assigned' });
    expect(await run()).toMatchObject({ outcome: 'already_assigned', raced: true });
    expect(alertMock.sendHandBackAlert).not.toHaveBeenCalled();

    jest.clearAllMocks();
    prismaMock.appSettings.create.mockResolvedValue({ id: 2 });
    activityRepoMock.create.mockResolvedValue({ id: 502, details: {} });
    assignmentRepoMock.getConfig.mockResolvedValue({ isEnabled: false });
    coordinatorsMock.getEffective.mockResolvedValue({ technicianIds: [2] });
    prismaMock.technician.findMany.mockResolvedValue([{ id: 2, name: 'Cora Coordinator', email: 'cora@example.com' }]);
    ticketServiceMock.updateFsTicket.mockResolvedValueOnce({ id: 900, assignedTechId: null, noChanges: true, skipped: 'freshservice_off_imported' });
    const out = await run({ extra: { ...EXTRA, entryId: 7009 }, stamp: 'reply:7009' });
    expect(out).toMatchObject({ outcome: 'sent_for_assignment', notGivenBack: 'not_writable', assignment: 'pipeline_disabled', coordinators: { sent: 1 } });
    expect(alertMock.sendHandBackAlert).toHaveBeenCalledWith(expect.objectContaining({ audience: 'coordinator', whyNotHander: expect.stringMatching(/could not be changed here/) }));
  });

  test('giveBackResult reads the write, never assumes it', () => {
    expect(giveBackResult({ assignedTechId: 7 }, 7)).toBe('assigned');
    expect(giveBackResult({ assignedTechId: 12 }, 7)).toBe('raced');
    expect(giveBackResult({ raced: true }, 7)).toBe('raced');
    expect(giveBackResult({ skipped: 'freshservice_off_imported', assignedTechId: null }, 7)).toBe('not_assigned');
    expect(giveBackResult({ noChanges: true, assignedTechId: null }, 7)).toBe('not_assigned');
    expect(giveBackResult(null, 7)).toBe('not_assigned');
  });
  test.each([
    ['away', () => awayMock.forTechnician.mockResolvedValue({ backOn: '2026-12-14' }), 'hander_away'],
    ['inactive', () => prismaMock.technician.findFirst.mockImplementation(async ({ where }) => (where.isActive === true ? null : { ...JORDAN, isActive: false })), 'hander_inactive'],
    ['unknown', () => prismaMock.technician.findFirst.mockResolvedValue(null), 'hander_unknown'],
  ])('%s → the normal assignment run (live: nobody else alerted)', async (_label, arrange, reason) => {
    arrange();
    const out = await run();
    expect(out).toMatchObject({ outcome: 'sent_for_assignment', notGivenBack: reason, assignment: 'queued' });
    expect(ticketServiceMock.assignTicket).not.toHaveBeenCalled();
    expect(pipelineMock.runPipeline).toHaveBeenCalledWith(900, 1, REOPEN_TRIGGER_SOURCE);
    expect(alertMock.sendHandBackAlert).not.toHaveBeenCalled();
    expect(activityRepoMock.create.mock.calls[0][0].details).toMatchObject({ notGivenBack: reason });
  });

  test('assigning fails → the assignment run instead', async () => {
    ticketServiceMock.assignTicket.mockRejectedValue(new Error('Technician not found in this workspace'));
    const out = await run();
    expect(out).toMatchObject({ outcome: 'sent_for_assignment', assignment: 'queued', notGivenBack: 'assign_failed' });
    expect(pipelineMock.runPipeline).toHaveBeenCalledTimes(1);
    expect(alertMock.sendHandBackAlert).not.toHaveBeenCalled();
  });

  test('a noise ticket that cannot go back is never sent to the assignment run', async () => {
    awayMock.forTechnician.mockResolvedValue({ backOn: '2026-12-14' });
    prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN_ROW, isNoise: true });
    const out = await run();
    expect(out).toMatchObject({ outcome: 'sent_for_assignment', assignment: 'noise' });
    expect(pipelineMock.runPipeline).not.toHaveBeenCalled();
  });

  describe('nobody has it: the agent cannot take it and no AI run will give it an owner', () => {
    const CORA = { id: 2, name: 'Cora Coordinator', email: 'cora@example.com' };

    test.each([
      ['the pipeline is off', { isEnabled: false }, 'pipeline_disabled'],
      ['the pipeline is in dry-run', { isEnabled: true, dryRunMode: true, autoAssign: true }, 'queued'],
      ['auto-assign is off (review queue)', { isEnabled: true, dryRunMode: false, autoAssign: false }, 'queued'],
    ])('%s → the coordinators get the alert with "Nobody has it yet", one key each', async (_label, cfg, assignment) => {
      awayMock.forTechnician.mockResolvedValue({ backOn: '2026-12-14' });
      assignmentRepoMock.getConfig.mockResolvedValue(cfg);
      coordinatorsMock.getEffective.mockResolvedValue({ technicianIds: [2, 7], mode: 'all' });
      prismaMock.technician.findMany.mockResolvedValue([CORA, { ...JORDAN }]);
      const out = await run({ newRequest: { suggested: true, reason: 'Asks for a licence.' } });

      expect(out).toMatchObject({ outcome: 'sent_for_assignment', assignment, coordinators: { sent: 1, recipients: 1 } });
      // Jordan (away, the one who handed it over) is left out; Cora hears.
      expect(alertMock.sendHandBackAlert).toHaveBeenCalledTimes(1);
      expect(alertMock.sendHandBackAlert).toHaveBeenCalledWith(expect.objectContaining({
        technician: CORA,
        audience: 'coordinator',
        handerName: 'Jordan Lee',
        whyNotHander: 'Jordan Lee is away until Mon 14 Dec.',
        suggestion: { reason: 'Asks for a licence.' },
        key: 'entry:7001:coordinator:cora@example.com',
      }));
      expect(prismaMock.ticketActivity.update).toHaveBeenLastCalledWith(expect.objectContaining({
        data: { details: expect.objectContaining({ outcome: 'sent_for_assignment', assignment, coordinatorsAlerted: 1 }) },
      }));
    });

    test('no coordinators → the active workspace admins (e-mail alone for one with no technician row; an inactive agent is skipped)', async () => {
      prismaMock.technician.findFirst.mockResolvedValue(null); // the hander is unknown
      assignmentRepoMock.getConfig.mockResolvedValue({ isEnabled: false });
      prismaMock.workspaceAccess.findMany.mockResolvedValue([{ email: 'Admin.One@example.com' }, { email: 'cora@example.com' }, { email: 'gone@example.com' }]);
      prismaMock.technician.findMany.mockResolvedValue([{ ...CORA, isActive: true }, { id: 9, name: 'Gone Person', email: 'gone@example.com', isActive: false }]);
      await run();
      const people = alertMock.sendHandBackAlert.mock.calls.map(([args]) => args.technician);
      expect(people).toEqual([{ id: null, name: null, email: 'admin.one@example.com' }, CORA]);
      expect(alertMock.sendHandBackAlert.mock.calls[0][0]).toMatchObject({ audience: 'coordinator', whyNotHander: expect.stringMatching(/not one of this workspace's agents/) });
    });
  });

  test('already assigned (the workflow assigned someone) → recorded, nobody moved, nobody alerted', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN_ROW, assignedTechId: 12 });
    const out = await run();
    expect(out).toMatchObject({ outcome: 'already_assigned' });
    expect(ticketServiceMock.assignTicket).not.toHaveBeenCalled();
    expect(pipelineMock.runPipeline).not.toHaveBeenCalled();
    expect(alertMock.sendHandBackAlert).not.toHaveBeenCalled();
  });

  test('once per message: a row for this reply already → nothing', async () => {
    prismaMock.ticketActivity.findMany.mockResolvedValue([{ performedAt: NOW, details: { entryId: 7001 } }]);
    const out = await run({ handBack: { ...(await service.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: EXTRA, now: NOW })), claimed: true } });
    expect(out).toMatchObject({ skipped: 'duplicate' });
    expect(activityRepoMock.create).not.toHaveBeenCalled();
    expect(ticketServiceMock.assignTicket).not.toHaveBeenCalled();
  });

  test('a reply that left it closed does nothing (and claims nothing)', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN_ROW, status: 'Closed' });
    expect(await run()).toEqual({ skipped: 'not_open' });
    expect(prismaMock.appSettings.create).not.toHaveBeenCalled();
    expect(activityRepoMock.create).not.toHaveBeenCalled();
  });
});

describe('afterReplyReopen: a reopen nobody has (the general gap)', () => {
  const plain = { ...BEFORE, handedOverTo: null, handedOverBy: null, handedOverAt: null, status: 'Resolved' };
  const run = (more = {}) => service.afterReplyReopen({
    before: plain, statusBaseBefore: 'Resolved', stamp: 'reply:8001', extra: { entryId: 8001, from: 'alex@example.com' }, handBack: null, now: NOW, ...more,
  });

  test('reopened by a requester reply, unassigned → one assignment run like a new ticket, one history row', async () => {
    const out = await run();
    expect(out).toEqual({ sentForAssignment: true, outcome: 'queued' });
    expect(pipelineMock.runPipeline).toHaveBeenCalledWith(900, 1, 'requester_reopen');
    expect(activityRepoMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: REOPEN_ASSIGNMENT_ACTIVITY, details: expect.objectContaining({ replyStamp: 'reply:8001', triggerSource: 'requester_reopen' }),
    }));
  });

  test('dedupe: the same reply, or another row since this reopen → nothing; an open run → nothing', async () => {
    prismaMock.ticketActivity.findMany.mockResolvedValueOnce([{ performedAt: new Date('2026-11-01T00:00:00Z'), details: { replyStamp: 'reply:8001' } }]);
    expect(await run()).toEqual({ skipped: 'already_sent' });
    prismaMock.ticketActivity.findMany.mockResolvedValueOnce([{ performedAt: NOW, details: { replyStamp: 'reply:other' } }]);
    expect(await run()).toEqual({ skipped: 'already_sent' });
    assignmentRepoMock.getOpenPipelineRun.mockResolvedValueOnce({ id: 44, status: 'queued' });
    expect(await run()).toEqual({ skipped: 'open_run_exists' });
    expect(pipelineMock.runPipeline).not.toHaveBeenCalled();
    expect(activityRepoMock.create).not.toHaveBeenCalled();
  });

  test.each([
    ['noise', { isNoise: true }, 'noise'],
    ['a grouped copy', { noiseRuleMatched: 'Grouped: into TP-4000' }, 'grouped_copy'],
    ['assigned', { assignedTechId: 3 }, 'assigned'],
  ])('never for %s', async (_label, row, reason) => {
    prismaMock.ticket.findFirst.mockResolvedValue({ ...OPEN_ROW, ...row });
    expect(await run()).toEqual({ skipped: reason });
    expect(pipelineMock.runPipeline).not.toHaveBeenCalled();
  });

  test('never for a merged / duplicate copy, an onboarding family, or a workspace with the pipeline off', async () => {
    prismaMock.ticketLink.findFirst.mockResolvedValueOnce({ id: 1 });
    expect(await run()).toEqual({ skipped: 'merged_or_duplicate' });
    ownerAwayMock.exemptionFor.mockResolvedValueOnce('onboarding_family');
    expect(await run()).toEqual({ skipped: 'onboarding_family' });
    assignmentRepoMock.getConfig.mockResolvedValueOnce({ isEnabled: false });
    expect(await run()).toEqual({ skipped: 'pipeline_disabled' });
    expect(pipelineMock.runPipeline).not.toHaveBeenCalled();
  });

  test('not a reopen (it was open already), or the owner-away reroute already sent it → nothing', async () => {
    expect(await run({ statusBaseBefore: 'Open' })).toEqual({ skipped: 'not_a_reopen' });
    expect(await run({ ownerAway: { rerouted: true } })).toEqual({ skipped: 'owner_away_rerouted' });
    expect(pipelineMock.runPipeline).not.toHaveBeenCalled();
  });
});

describe('handBackFromActivities (the ticket payload)', () => {
  const ticket = { status: 'Open', handedOverTo: null };
  const over = { activityType: 'handed_over', performedAt: '2026-12-02T19:00:00Z', details: {} };
  const back = {
    activityType: 'returned_from_team', performedAt: '2026-12-08T18:00:00Z', performedBy: 'Alex Example',
    details: { teamLabel: 'Example Solutions', fromName: 'Alex Example', workspaceName: 'IT', outcome: 'assigned_back', assignedTechName: 'Jordan Lee' },
  };

  test('newer than the hand-over and open → the line (the first row name, handed_back, still reads)', () => {
    expect(handBackFromActivities([back, over], ticket)).toMatchObject({ teamLabel: 'Example Solutions', fromName: 'Alex Example', workspaceName: 'IT', at: back.performedAt });
    expect(handBackFromActivities([{ ...back, activityType: 'handed_back' }, over], ticket)).toMatchObject({ teamLabel: 'Example Solutions' });
  });

  test('handed over again since, closed again, or still handed over → no line', () => {
    expect(handBackFromActivities([back, { ...over, performedAt: '2026-12-09T10:00:00Z' }], ticket)).toBeNull();
    expect(handBackFromActivities([back, over], ticket, { closed: true })).toBeNull();
    expect(handBackFromActivities([back, over], { ...ticket, handedOverTo: 'Example Solutions' })).toBeNull();
    expect(handBackFromActivities([over], ticket)).toBeNull();
  });
});

describe('afterReopenRunOutcome: the queued run held it for review', () => {
  const CORA = { id: 2, name: 'Cora Coordinator', email: 'cora@example.com' };
  const RETURN_ROW = {
    id: 501, performedAt: NOW, details: {
      outcome: 'sent_for_assignment', teamLabel: 'Example Solutions', fromName: 'Alex Example', entryId: 7001, replyStamp: 'reply:7001',
      handedOverBy: 'jordan.lee@example.com', handedOverByName: 'Jordan Lee', handedOverAt: HANDED_AT, notGivenBack: 'hander_away', handerBackOn: '2026-12-14', workspaceName: 'IT',
    },
  };
  const arm = (row = RETURN_ROW) => {
    prismaMock.ticketActivity.findFirst.mockImplementation(async ({ where }) => (where.activityType === 'handed_over' ? { ...OVER_ROW } : row));
    coordinatorsMock.getEffective.mockResolvedValue({ technicianIds: [2] });
    prismaMock.technician.findMany.mockResolvedValue([CORA]);
  };

  test('pending review, still nobody on it → the coordinators hear (same per-person key as "nobody has it")', async () => {
    arm();
    const out = await service.afterReopenRunOutcome({ ticketId: 900, workspaceId: 1, runId: 77, decision: 'pending_review', now: NOW });
    expect(out).toEqual({ alerted: 1, recipients: 1 });
    expect(alertMock.sendHandBackAlert).toHaveBeenCalledWith(expect.objectContaining({
      technician: CORA, audience: 'coordinator', key: 'entry:7001:coordinator:cora@example.com',
      whyNotHander: 'Jordan Lee is away until Mon 14 Dec. The assignment run held it for review instead of giving it an owner.',
    }));
    expect(prismaMock.ticketActivity.update).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 501 }, data: { details: expect.objectContaining({ runOutcome: { runId: 77, decision: 'pending_review' }, coordinatorsAlerted: 1 }) },
    }));
  });

  test('auto-assigned, someone has it, no return sent to the run, or handed over again → nothing', async () => {
    arm();
    expect(await service.afterReopenRunOutcome({ ticketId: 900, workspaceId: 1, decision: 'auto_assigned', now: NOW })).toEqual({ skipped: 'assigned' });
    prismaMock.ticket.findFirst.mockResolvedValueOnce({ ...OPEN_ROW, assignedTechId: 12 });
    expect(await service.afterReopenRunOutcome({ ticketId: 900, workspaceId: 1, decision: 'pending_review', now: NOW })).toEqual({ skipped: 'not_unowned' });
    arm({ ...RETURN_ROW, details: { ...RETURN_ROW.details, outcome: 'assigned_back' } });
    expect(await service.afterReopenRunOutcome({ ticketId: 900, workspaceId: 1, decision: 'pending_review', now: NOW })).toEqual({ skipped: 'no_return_sent_for_assignment' });
    arm({ ...RETURN_ROW, performedAt: new Date('2026-12-01T00:00:00Z') });
    expect(await service.afterReopenRunOutcome({ ticketId: 900, workspaceId: 1, decision: 'pending_review', now: NOW })).toEqual({ skipped: 'handed_over_again' });
    expect(alertMock.sendHandBackAlert).not.toHaveBeenCalled();
  });
});
