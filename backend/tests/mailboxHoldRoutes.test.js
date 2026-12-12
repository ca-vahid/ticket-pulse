import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * Phase RL (RL-4 / RL-7) — the hold-queue routes against the real tickets
 * router: staff gate (admin + agent yes, viewer no), list/attach/create/
 * discard delegate to mailboxHoldService, PATCH /mailboxes/:id accepts the
 * new policy fields, GET /mailboxes carries the Graph send-lane state, and
 * the Test endpoint passes the mailbox mode through for capability checks.
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  workspaceAccess: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  mailboxConnection: { findMany: jest.fn(), findFirst: jest.fn(), update: jest.fn(), create: jest.fn(), delete: jest.fn() },
  $queryRaw: jest.fn(),
};
// The mail-loop guard's "our own mailboxes" cache (24 Nov 2026).
const invalidateOwnMock = jest.fn();
jest.unstable_mockModule('../src/services/originalRecipientsService.js', () => ({ invalidateOwnMailboxCache: invalidateOwnMock }));
const holdMock = {
  list: jest.fn(), count: jest.fn(), attach: jest.fn(), createTicket: jest.fn(), discard: jest.fn(),
  listGroups: jest.fn(), bulk: jest.fn(), getBurstFoldMode: jest.fn(), setBurstFoldMode: jest.fn(),
};
const emailHealthMock = { getGraphSendLane: jest.fn() };
const graphMock = { isConfigured: jest.fn(() => true), testConnection: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/mailboxHoldService.js', () => ({
  default: holdMock, NEW_TICKET_POLICIES: ['create', 'replies_only', 'hold_unmatched'],
}));
jest.unstable_mockModule('../src/services/emailHealthService.js', () => ({ default: emailHealthMock }));
jest.unstable_mockModule('../src/integrations/graphMailClient.js', () => ({ default: graphMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { evaluate: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: { create: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: { listForTicket: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  default: { emitTicketEvent: jest.fn(), emitTicketLifecycleNotifications: jest.fn() },
}));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: { sendEmail: jest.fn() } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: jest.fn() } }));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({ default: { runPipeline: jest.fn() } }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { getUserProfile: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({
  default: { enqueueTicketCreate: jest.fn(), enqueueFieldSync: jest.fn(), enqueueThreadEntry: jest.fn(), getClient: jest.fn(), getInteractiveClient: jest.fn() },
}));
jest.unstable_mockModule('../src/services/ticketMergeService.js', () => ({ default: { mergedInto: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/scheduledTicketService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/middleware/workspace.js', () => ({
  requireWorkspace: (req, _res, next) => { req.workspaceId = 7; next(); },
}));

const { default: ticketsRouter } = await import('../src/routes/tickets.routes.js');

const AGENT = { email: 'ari@example.com', name: 'Ari Agent', role: 'agent' };
const ADMIN = { email: 'root@example.com', name: 'Root', role: 'admin' };
const VIEWER = { email: 'viewer@example.com', name: 'Viewer', role: 'user' };

function buildApp(sessionUser) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user: sessionUser }; next(); });
  app.use('/api/tickets', ticketsRouter);
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    res.status(err.statusCode || 500).json({ success: false, message: err.message, code: err.code });
  });
  return app;
}

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.workspaceAccess.findUnique.mockResolvedValue(null);
  prismaMock.workspaceAccess.findFirst.mockResolvedValue(null);
  prismaMock.workspace.findUnique.mockResolvedValue({ id: 7, nativeTicketingEnabled: true, defaultTimezone: 'America/Vancouver', internalDomains: [] });
  holdMock.list.mockResolvedValue([{ id: 501, reason: 'unknown_reference', status: 'held' }]);
  holdMock.count.mockResolvedValue(1);
  emailHealthMock.getGraphSendLane.mockResolvedValue(null);
});

function asAgent() {
  prismaMock.technician.findFirst.mockResolvedValue({ id: 3, name: 'Ari Agent' });
  return buildApp(AGENT);
}
function asViewer() {
  prismaMock.workspaceAccess.findUnique.mockResolvedValue({ role: 'viewer' });
  prismaMock.workspaceAccess.findFirst.mockResolvedValue({ role: 'viewer' });
  return buildApp(VIEWER);
}

describe('GET /api/tickets/mailboxes/held', () => {
  test('agents (technician profile) and admins can list; the response carries heldCount', async () => {
    const res = await request(asAgent()).get('/api/tickets/mailboxes/held?status=held').expect(200);
    // triageMode (Mail review, 11 Nov 2026): Off unless the workspace turned Mail triage on.
    expect(res.body).toEqual({ success: true, data: [{ id: 501, reason: 'unknown_reference', status: 'held' }], meta: { heldCount: 1, triageMode: 'off' } });
    expect(holdMock.list).toHaveBeenCalledWith(7, { status: 'held' });

    await request(buildApp(ADMIN)).get('/api/tickets/mailboxes/held').expect(200);
  });

  test('a workspace viewer (no technician profile, non-admin) is refused', async () => {
    // 403, never 401: the Tickets page asks for this on every load, and a 401
    // would push a signed-in viewer into the credential-recovery loop.
    const res = await request(asViewer()).get('/api/tickets/mailboxes/held').expect(403);
    expect(res.body.message).toMatch(/Agent or admin access required/);
    expect(res.body.code).toBe('staff_required');
    expect(holdMock.list).not.toHaveBeenCalled();
  });

  test('non-held statuses still report the live held count', async () => {
    holdMock.list.mockResolvedValue([]);
    holdMock.count.mockResolvedValue(4);
    const res = await request(asAgent()).get('/api/tickets/mailboxes/held?status=discarded').expect(200);
    expect(res.body.meta).toEqual({ heldCount: 4, triageMode: 'off' });
    expect(holdMock.count).toHaveBeenCalledWith(7, 'held');
  });
});

describe('alert bursts grouped by device (QA 10-26 #3)', () => {
  test('GET /held/groups is the grouped queue and is never read as a held id', async () => {
    holdMock.listGroups.mockResolvedValue({ groups: [{ sender: 'nas@x.io', count: 63 }], singles: [], total: 63, mode: 'shadow' });
    const res = await request(asAgent()).get('/api/tickets/mailboxes/held/groups').expect(200);
    expect(res.body.data).toEqual({ groups: [{ sender: 'nas@x.io', count: 63 }], singles: [], total: 63, mode: 'shadow' });
    expect(holdMock.listGroups).toHaveBeenCalledWith(7);
    prismaMock.technician.findFirst.mockResolvedValue(null);
    await request(asViewer()).get('/api/tickets/mailboxes/held/groups').expect(403);
  });

  test('POST /held/bulk: attach needs a ticketId; the service gets ids, action, ticket and actor', async () => {
    await request(asAgent()).post('/api/tickets/mailboxes/held/bulk').send({ ids: [1, 2], action: 'attach' }).expect(400);
    holdMock.bulk.mockResolvedValue({ action: 'attach', count: 2, ticket: { id: 42, displayRef: 'TP-1204' } });
    const res = await request(asAgent()).post('/api/tickets/mailboxes/held/bulk').send({ ids: [1, 2], action: 'attach', ticketId: 42 }).expect(200);
    expect(res.body.data.count).toBe(2);
    expect(holdMock.bulk).toHaveBeenCalledWith(7, [1, 2], 'attach', { ticketId: 42, actor: expect.objectContaining({ technicianId: 3 }) });
    holdMock.bulk.mockResolvedValue({ action: 'discard', count: 2 });
    await request(asAgent()).post('/api/tickets/mailboxes/held/bulk').send({ ids: [1, 2], action: 'discard' }).expect(200);
    expect(holdMock.bulk).toHaveBeenLastCalledWith(7, [1, 2], 'discard', expect.objectContaining({ ticketId: null }));
  });

  test('burst grouping mode: staff read it, only admins change it', async () => {
    holdMock.getBurstFoldMode.mockResolvedValue('shadow');
    const read = await request(asAgent()).get('/api/tickets/mailboxes/burst-grouping').expect(200);
    expect(read.body.data).toEqual({ mode: 'shadow' });
    await request(asAgent()).put('/api/tickets/mailboxes/burst-grouping').send({ mode: 'on' }).expect(403);
    holdMock.setBurstFoldMode.mockResolvedValue('on');
    const write = await request(buildApp(ADMIN)).put('/api/tickets/mailboxes/burst-grouping').send({ mode: 'on' }).expect(200);
    expect(write.body.data).toEqual({ mode: 'on' });
    expect(holdMock.setBurstFoldMode).toHaveBeenCalledWith(7, 'on');
  });
});

describe('POST /api/tickets/mailboxes/held/:id/{attach,create,discard}', () => {
  test('attach requires a ticketId and forwards the actor + workspace scope', async () => {
    await request(asAgent()).post('/api/tickets/mailboxes/held/501/attach').send({}).expect(400);
    holdMock.attach.mockResolvedValue({ held: { id: 501, status: 'attached' }, ticket: { id: 42, displayRef: 'TP-1204' } });
    const res = await request(asAgent()).post('/api/tickets/mailboxes/held/501/attach').send({ ticketId: 42 }).expect(200);
    expect(res.body.data.ticket).toEqual({ id: 42, displayRef: 'TP-1204' });
    expect(holdMock.attach).toHaveBeenCalledWith(501, 42, expect.objectContaining({ email: 'ari@example.com', technicianId: 3 }), { workspaceId: 7 });
  });

  test('create passes the optional requesterEmail; 201 with the ticket', async () => {
    holdMock.createTicket.mockResolvedValue({ held: { id: 501, status: 'created' }, ticket: { id: 700, displayRef: 'TP-1300' } });
    const res = await request(buildApp(ADMIN)).post('/api/tickets/mailboxes/held/501/create').send({ requesterEmail: 'alvina@vendor.example' }).expect(201);
    expect(res.body.data.ticket.displayRef).toBe('TP-1300');
    expect(holdMock.createTicket).toHaveBeenCalledWith(501, expect.objectContaining({ requesterEmail: 'alvina@vendor.example', workspaceId: 7 }));
  });

  test('discard resolves the row; service validation errors surface as 400', async () => {
    holdMock.discard.mockResolvedValue({ id: 501, status: 'discarded' });
    const ok = await request(asAgent()).post('/api/tickets/mailboxes/held/501/discard').expect(200);
    expect(ok.body.data.status).toBe('discarded');
    const { ValidationError } = await import('../src/utils/errors.js');
    holdMock.discard.mockRejectedValue(new ValidationError('This message was already attached'));
    const bad = await request(asAgent()).post('/api/tickets/mailboxes/held/501/discard').expect(400);
    expect(bad.body.message).toMatch(/already attached/);
  });

  test('viewers cannot mutate the queue', async () => {
    await request(asViewer()).post('/api/tickets/mailboxes/held/501/discard').expect(403);
    expect(holdMock.discard).not.toHaveBeenCalled();
  });
});

describe('mailbox connection routes (RL-2 / RL-4 / RL-7)', () => {
  test('PATCH /mailboxes/:id accepts newTicketPolicy + agentCcIntake and rejects an unknown policy', async () => {
    prismaMock.mailboxConnection.findFirst.mockResolvedValue({ id: 11, workspaceId: 7, mode: 'both' });
    prismaMock.mailboxConnection.update.mockImplementation(({ data }) => Promise.resolve({ id: 11, workspaceId: 7, mode: 'both', isEnabled: true, ...data }));

    const res = await request(buildApp(ADMIN)).patch('/api/tickets/mailboxes/11').send({ newTicketPolicy: 'replies_only', agentCcIntake: false }).expect(200);
    expect(prismaMock.mailboxConnection.update).toHaveBeenCalledWith({ where: { id: 11 }, data: { newTicketPolicy: 'replies_only', agentCcIntake: false } });
    expect(res.body.data).toMatchObject({ newTicketPolicy: 'replies_only', agentCcIntake: false });

    const bad = await request(buildApp(ADMIN)).patch('/api/tickets/mailboxes/11').send({ newTicketPolicy: 'yolo' }).expect(400);
    expect(bad.body.message).toMatch(/newTicketPolicy must be one of create, replies_only, hold_unmatched/);
    // A policy change does not touch which addresses are ours.
    expect(invalidateOwnMock).not.toHaveBeenCalled();
  });

  test('24 Nov 2026: the own-mailbox list is forgotten (last good list kept) when a mailbox is created, enabled/disabled or deleted', async () => {
    prismaMock.mailboxConnection.create.mockImplementation(({ data }) => Promise.resolve({ id: 12, isEnabled: true, ...data }));
    await request(buildApp(ADMIN)).post('/api/tickets/mailboxes').send({ address: 'ar@ourco.example' }).expect(201);
    expect(invalidateOwnMock).toHaveBeenCalledTimes(1);
    expect(invalidateOwnMock).toHaveBeenLastCalledWith({ keepLastGood: true });

    prismaMock.mailboxConnection.findFirst.mockResolvedValue({ id: 12, workspaceId: 7, address: 'ar@ourco.example', mode: 'both', isEnabled: true });
    prismaMock.mailboxConnection.update.mockImplementation(({ data }) => Promise.resolve({ id: 12, workspaceId: 7, mode: 'both', ...data }));
    await request(buildApp(ADMIN)).patch('/api/tickets/mailboxes/12').send({ isEnabled: false }).expect(200);
    expect(invalidateOwnMock).toHaveBeenCalledTimes(2);
    await request(buildApp(ADMIN)).patch('/api/tickets/mailboxes/12').send({ isEnabled: true }).expect(200);
    expect(invalidateOwnMock).toHaveBeenCalledTimes(3);

    prismaMock.mailboxConnection.delete.mockResolvedValue({ id: 12 });
    await request(buildApp(ADMIN)).delete('/api/tickets/mailboxes/12').expect(200);
    expect(invalidateOwnMock).toHaveBeenCalledTimes(4);
  });

  test('GET /mailboxes carries the Graph send-lane state in meta', async () => {
    prismaMock.mailboxConnection.findMany.mockResolvedValue([{ id: 11, workspaceId: 7, address: 'patickets@bgcengineering.ca', mode: 'both', isEnabled: true, clientState: 'secret', deltaLink: 'x' }]);
    emailHealthMock.getGraphSendLane.mockResolvedValue({ status: 'not_granted', errorClass: 'permission_denied', permissionGrantText: 'Grant Mail.ReadWrite (application) to Ticket Pulse Backend …' });
    const res = await request(buildApp(ADMIN)).get('/api/tickets/mailboxes').expect(200);
    expect(res.body.meta.sendLane.status).toBe('not_granted');
    expect(res.body.data[0]).not.toHaveProperty('clientState');
    expect(emailHealthMock.getGraphSendLane).toHaveBeenCalledWith(7);
  });

  test('POST /mailboxes/:id/test passes the mailbox mode so the check proves SEND capability', async () => {
    prismaMock.mailboxConnection.findFirst.mockResolvedValue({ id: 11, workspaceId: 7, address: 'patickets@bgcengineering.ca', mode: 'both' });
    graphMock.testConnection.mockResolvedValue({ success: false, message: 'cannot SEND', canRead: true, canSend: false, canThread: false, roles: ['Mail.Read'] });
    const res = await request(buildApp(ADMIN)).post('/api/tickets/mailboxes/11/test').expect(200);
    expect(graphMock.testConnection).toHaveBeenCalledWith('patickets@bgcengineering.ca', { mode: 'both' });
    expect(res.body.data).toMatchObject({ canRead: true, canSend: false, canThread: false, roles: ['Mail.Read'] });
  });
});

describe('POST /api/tickets/mailboxes/held/conversation-backfill (mail thread gaps, Dec 2026)', () => {
  beforeEach(() => {
    holdMock.conversationBackfill = jest.fn(async (ticketId, ws, opts) => ({ ticket: { id: ticketId }, dryRun: opts.dryRun, plan: [] }));
  });
  afterEach(() => { delete holdMock.conversationBackfill; });

  test('admins only; a dry run unless dryRun is false; a TP reference finds the ticket', async () => {
    await request(asAgent()).post('/api/tickets/mailboxes/held/conversation-backfill').send({ ticketId: 500 }).expect(403);
    expect(holdMock.conversationBackfill).not.toHaveBeenCalled();

    const dry = await request(buildApp(ADMIN)).post('/api/tickets/mailboxes/held/conversation-backfill').send({ ticketId: 500, heldIds: [41, 'x', 42] }).expect(200);
    expect(dry.body.data.dryRun).toBe(true);
    expect(holdMock.conversationBackfill).toHaveBeenLastCalledWith(500, 7, expect.objectContaining({ dryRun: true, heldIds: [41, 42], useGraph: true }));

    prismaMock.ticket.findFirst.mockResolvedValueOnce({ id: 512 });
    await request(buildApp(ADMIN)).post('/api/tickets/mailboxes/held/conversation-backfill').send({ ticketRef: 'TP-4100', dryRun: false }).expect(200);
    expect(prismaMock.ticket.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { workspaceId: 7, origin: 'ticketpulse', nativeNumber: 4100 } }));
    expect(holdMock.conversationBackfill).toHaveBeenLastCalledWith(512, 7, expect.objectContaining({ dryRun: false }));

    await request(buildApp(ADMIN)).post('/api/tickets/mailboxes/held/conversation-backfill').send({}).expect(400);
  });
});
