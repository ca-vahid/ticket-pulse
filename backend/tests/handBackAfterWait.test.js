import { jest } from '@jest/globals';

/**
 * Back from the other team AFTER A WAIT (8 Dec 2026 review, must-fix 1). A
 * reopen workflow with a Wait step reopens later; the engine then runs the
 * reply follow-ups with the event from the run's stored AUDIT copy, passed
 * through sanitizeWorkflowAuditPayload: e-mail-looking strings become
 * '[redacted-email]' and `fromEmail` becomes `hasFromEmail`. The return must
 * still be read correctly (addresses from the database), and a writer whose
 * address is gone must be unknown — never assumed to be the requester.
 * Real sanitizer, real handBackService.detect. Invented people only.
 */

const prismaMock = {
  notificationWorkflowRun: { create: jest.fn(), update: jest.fn(), findMany: jest.fn() },
  notificationWorkflowStepRun: { create: jest.fn(), update: jest.fn() },
  notificationDelivery: { create: jest.fn(), findFirst: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
  ticketThreadEntry: { findMany: jest.fn(), findFirst: jest.fn() },
  ticketActivity: { findFirst: jest.fn(), findMany: jest.fn() },
  technician: { findFirst: jest.fn() },
  requester: { findUnique: jest.fn() },
  teamForward: { findMany: jest.fn() },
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
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  emitTicketEvent: jest.fn(), default: { emitTicketEvent: jest.fn(), emitTicketLifecycleNotifications: jest.fn() },
}));

const {
  sanitizeWorkflowAuditPayload, withoutRequesterMailSuppression, requesterMailSuppressedFor, markRetriedRequesterMailSuppression,
} = await import('../src/services/notificationWorkflowEngine.js');
const { default: handBackService } = await import('../src/services/handBackService.js');

const HANDED_AT = '2026-12-02T19:00:00.000Z';
const NOW = new Date('2026-12-08T18:30:00Z');
// The event's ticket row is the database row (never sanitized): its marker is real.
const BEFORE = {
  id: 900, workspaceId: 1, status: 'Closed', origin: 'ticketpulse', requesterId: 55,
  handedOverTo: 'Example Solutions', handedOverBy: 'jordan.lee@example.com', handedOverAt: new Date(HANDED_AT),
};
// What the mail intake put on the reply event.
const MAIL_EXTRA = {
  entryId: 7001, from: 'alex@example.com', fromName: 'Alex Example', via: 'threading_headers', replyToWorkflowEmail: false,
  handOverAtArrival: { to: 'Example Solutions', by: 'jordan.lee@example.com', at: HANDED_AT },
};
const stored = (extra) => sanitizeWorkflowAuditPayload({ event: { type: 'ticket.reply_received', extra, suppressRequesterMail: undefined } }).event.extra;

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.requester.findUnique.mockResolvedValue({ name: 'Alex Example', email: 'alex@example.com' });
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({
    id: 7001, occurredAt: new Date('2026-12-08T18:00:00Z'), actorEmail: 'alex@example.com', actorName: 'Alex Example', authorType: 'requester', rawPayload: {},
  });
  prismaMock.ticketActivity.findFirst.mockResolvedValue(null);
  prismaMock.ticketActivity.findMany.mockResolvedValue([]);
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.teamForward.findMany.mockResolvedValue([]);
  prismaMock.ticket.findUnique.mockResolvedValue({ handedOverTo: null, reopenedAt: new Date('2026-12-08T18:20:00Z') });
});

test('the stored copy really is redacted (the premise)', () => {
  const extra = stored({ ...MAIL_EXTRA, fromEmail: 'alex@example.com' });
  expect(extra.from).toBe('[redacted-email]');
  expect(extra.handOverAtArrival.by).toBe('[redacted-email]');
  expect(extra.fromEmail).toBeUndefined();
  expect(extra.hasFromEmail).toBe(true);
  expect(extra.entryId).toBe(7001);
});

test('after a Wait: the return is read from the database — the writer from the entry, the hander from the ticket row', async () => {
  const hand = await handBackService.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: stored(MAIL_EXTRA), now: NOW });
  expect(hand).toMatchObject({
    teamLabel: 'Example Solutions', handedOverBy: 'jordan.lee@example.com', handedOverAt: HANDED_AT, source: 'arrival',
    writer: { kind: 'requester', email: 'alex@example.com', name: 'Alex Example' }, entryId: 7001,
  });
  expect(prismaMock.ticketThreadEntry.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 7001, ticketId: 900 } }));
});

test('after a Wait, a FreshService entry with no actor e-mail: the writer is unknown → not a return (never the requester by default)', async () => {
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ id: 7001, occurredAt: new Date('2026-12-08T18:00:00Z'), actorEmail: null, actorName: null, authorType: null, rawPayload: {} });
  const fsExtra = stored({ externalEntryId: 'fs-conversation:5550001', entryId: 7001, fromEmail: 'alex@example.com', via: 'freshservice' });
  expect(fsExtra.hasFromEmail).toBe(true);
  expect(await handBackService.detect({ before: BEFORE, statusBaseBefore: 'Closed', extra: fsExtra, now: NOW })).toBeNull();
});

test('after a Wait the requester-mail suppression is dropped (later steps send normally)', () => {
  const ctx = { event: { type: 'ticket.assigned', extra: { suppressRequesterMail: true, actorKind: 'system' } } };
  expect(withoutRequesterMailSuppression(ctx).event.extra).toEqual({ actorKind: 'system' });
  const plain = { event: { type: 'ticket.assigned', extra: { actorKind: 'system' } } };
  expect(withoutRequesterMailSuppression(plain)).toBe(plain);
});

test('a first-pass send that parks to be retried keeps the block when it runs again; later steps do not', () => {
  const ctx = { event: { type: 'ticket.assigned', extra: { suppressRequesterMail: true } } };
  const state = {};
  expect(requesterMailSuppressedFor({ eventContext: ctx, state, nodeId: 'send', resumed: false })).toBe(true);
  // The send parks for a retry (e.g. the Auto-help merge wait) in the first pass.
  markRetriedRequesterMailSuppression(state, { __waitMinutes: 1, __retryNodeId: 'send' }, ctx, false);
  expect(state.requesterMailSuppressedNodes).toEqual(['send']);
  // Resumed: the context no longer carries the flag, the run state does — for that node only.
  const resumedCtx = withoutRequesterMailSuppression(ctx);
  expect(requesterMailSuppressedFor({ eventContext: resumedCtx, state, nodeId: 'send', resumed: true })).toBe(true);
  expect(requesterMailSuppressedFor({ eventContext: resumedCtx, state, nodeId: 'later-send', resumed: true })).toBe(false);
  // A plain Wait (no retry) marks nothing; a resumed pass never marks.
  const plain = {};
  markRetriedRequesterMailSuppression(plain, { __waitMinutes: 60 }, ctx, false);
  markRetriedRequesterMailSuppression(plain, { __waitMinutes: 1, __retryNodeId: 'send' }, ctx, true);
  expect(plain.requesterMailSuppressedNodes).toBeUndefined();
});