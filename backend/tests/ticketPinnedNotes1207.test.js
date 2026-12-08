import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * QA 12-07 #1: pin an internal note to the top of a ticket. The workspace
 * switch (pinned_notes_ws<N>), the pin / unpin routes (who, which entries,
 * the limit, the audit rows), the ticket page payload (pinnedNotes from the
 * live entry, only when the switch is on) and the surfaces that must never
 * carry a pinned note (API v1, the public token pages, e-mails).
 */

const prismaMock = {
  workspace: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  workspaceAccess: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn() },
  ticketThreadEntry: { findFirst: jest.fn(), findMany: jest.fn() },
  ticketPinnedCard: { findMany: jest.fn(), create: jest.fn(), deleteMany: jest.fn() },
  $queryRaw: jest.fn(),
  $transaction: jest.fn(),
};
const settings = new Map();
const settingsRepositoryMock = {
  get: jest.fn(async (key) => (settings.has(key) ? settings.get(key) : null)),
  set: jest.fn(async (key, value) => { settings.set(key, value); }),
};
const activityMock = { create: jest.fn() };
const broadcastMock = jest.fn();
const ticketServiceMock = { getTicket: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: settingsRepositoryMock }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: ticketServiceMock }));
jest.unstable_mockModule('../src/services/ticketParkService.js', () => ({
  default: { activePark: jest.fn(), wakeZoneFor: jest.fn().mockResolvedValue(null) },
  parkView: () => null,
}));
jest.unstable_mockModule('../src/services/ticketWorkflowRunsService.js', () => ({ listTicketWorkflowRuns: jest.fn().mockResolvedValue([]) }));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { evaluate: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketActivityRepository.js', () => ({ default: activityMock }));
jest.unstable_mockModule('../src/services/ticketThreadRepository.js', () => ({ default: { listForTicket: jest.fn() } }));
jest.unstable_mockModule('../src/services/ticketLifecycleNotificationService.js', () => ({
  default: { emitTicketEvent: jest.fn(), emitTicketLifecycleNotifications: jest.fn() },
}));
jest.unstable_mockModule('../src/services/requesterRepository.js', () => ({ default: { findByEmail: jest.fn(), createNative: jest.fn() } }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ default: { sendEmail: jest.fn() } }));
jest.unstable_mockModule('../src/routes/sse.routes.js', () => ({ default: {}, sseManager: { broadcast: broadcastMock } }));
jest.unstable_mockModule('../src/services/assignmentPipelineService.js', () => ({ default: { runPipeline: jest.fn() } }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { getUserProfile: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/mirrorService.js', () => ({
  default: { enqueueTicketCreate: jest.fn(), enqueueFieldSync: jest.fn(), enqueueThreadEntry: jest.fn(), getClient: jest.fn(), getInteractiveClient: jest.fn() },
}));
jest.unstable_mockModule('../src/services/ticketMergeService.js', () => ({ default: { mergedInto: jest.fn().mockResolvedValue(null) } }));
jest.unstable_mockModule('../src/services/scheduledTicketService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/middleware/workspace.js', () => ({
  requireWorkspace: (req, _res, next) => { req.workspaceId = 1; next(); },
}));

const { default: ticketsRouter } = await import('../src/routes/tickets.routes.js');
const { default: pinnedNotes, MAX_PINNED_NOTES, settingKey, isPinnableNote } = await import('../src/services/ticketPinnedNoteService.js');

const ADMIN = { email: 'ada@example.com', name: 'Ada Admin', role: 'admin' };
let sessionUser = ADMIN;

function buildApp() {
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

const TICKET = { id: 42, workspaceId: 1, origin: 'ticketpulse', status: 'Open', assignedTechId: null, nativeNumber: 1042, freshserviceTicketId: null };
const NOTE = { id: 900, eventType: 'note', isPrivate: true };
const switchOn = () => settings.set(settingKey(1), JSON.stringify({ enabled: true }));
const pin = (entryId = 900) => request(buildApp()).post('/api/tickets/42/pinned-notes').send({ entryId });
const unpin = (entryId = 900) => request(buildApp()).delete(`/api/tickets/42/pinned-notes/${entryId}`);
const pinRow = (id, entryId) => ({ id, payload: { entryId, pinnedBy: 'sam@example.com', pinnedByName: 'Sam Ortiz', pinnedAt: '2026-12-07T17:00:00.000Z' } });

beforeEach(() => {
  jest.clearAllMocks();
  settings.clear();
  pinnedNotes._resetCache();
  sessionUser = ADMIN;
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, nativeTicketingEnabled: true });
  prismaMock.workspaceAccess.findUnique.mockResolvedValue(null);
  prismaMock.workspaceAccess.findFirst.mockResolvedValue(null);
  prismaMock.ticket.findFirst.mockResolvedValue({ ...TICKET });
  prismaMock.ticketThreadEntry.findFirst.mockResolvedValue({ ...NOTE });
  prismaMock.ticketThreadEntry.findMany.mockResolvedValue([]);
  prismaMock.ticketPinnedCard.findMany.mockResolvedValue([]);
  prismaMock.ticketPinnedCard.create.mockImplementation(({ data }) => Promise.resolve({ id: 77, payload: data.payload }));
  prismaMock.ticketPinnedCard.deleteMany.mockResolvedValue({ count: 1 });
  prismaMock.$queryRaw.mockResolvedValue([{ id: 42 }]);
  prismaMock.$transaction.mockImplementation((fn) => fn(prismaMock));
  activityMock.create.mockResolvedValue({});
});

describe('the workspace switch', () => {
  test('off by default: pinning is refused with 403 and a clear message', async () => {
    const res = await pin().expect(403);
    expect(res.body.code).toBe('pinned_notes_off');
    expect(res.body.message).toMatch(/switched off.*Settings → Ticket Ops/);
    expect(prismaMock.ticketPinnedCard.create).not.toHaveBeenCalled();
  });

  test('admins turn it on; others cannot; /meta carries it', async () => {
    const put = await request(buildApp()).put('/api/tickets/pinned-notes-settings').send({ enabled: true }).expect(200);
    expect(put.body.data).toMatchObject({ enabled: true, changedBy: 'ada@example.com', maxPerTicket: MAX_PINNED_NOTES });
    expect(JSON.parse(settings.get('pinned_notes_ws1'))).toMatchObject({ enabled: true });
    expect(await pinnedNotes.isEnabled(1)).toBe(true);
    await request(buildApp()).put('/api/tickets/pinned-notes-settings').send({ enabled: 'yes' }).expect(400);
  });

  test('a non-admin member cannot change it', async () => {
    sessionUser = { email: 'kim@example.com', name: 'Kim Lee', role: 'user' };
    prismaMock.technician.findFirst.mockResolvedValue({ id: 5, name: 'Kim Lee' });
    const res = await request(buildApp()).put('/api/tickets/pinned-notes-settings').send({ enabled: true }).expect(403);
    expect(res.body.message).toMatch(/admin/);
    expect(settings.has('pinned_notes_ws1')).toBe(false);
  });

  test('a settings read that fails counts as off', async () => {
    settingsRepositoryMock.get.mockRejectedValueOnce(new Error('db down'));
    expect(await pinnedNotes.isEnabled(1)).toBe(false);
  });
});

describe('POST /api/tickets/:id/pinned-notes', () => {
  beforeEach(switchOn);

  test('pins an internal note: one row of kind note, audited with the actor, broadcast', async () => {
    const res = await pin().expect(201);
    expect(res.body.data).toEqual({ pinned: true, entryId: 900, cardId: 77 });
    expect(prismaMock.$queryRaw).toHaveBeenCalled(); // the ticket row is locked first
    expect(prismaMock.ticketPinnedCard.create).toHaveBeenCalledWith({
      data: {
        ticketId: 42,
        kind: 'note',
        payload: { entryId: 900, pinnedBy: 'ada@example.com', pinnedByName: 'Ada Admin', pinnedAt: expect.any(String) },
      },
      select: { id: true, payload: true },
    });
    expect(activityMock.create).toHaveBeenCalledWith(expect.objectContaining({
      ticketId: 42,
      activityType: 'note_pinned',
      performedBy: 'Ada Admin',
      details: expect.objectContaining({ entryId: 900, actorEmail: 'ada@example.com' }),
    }));
    // No note text in the activity row.
    expect(JSON.stringify(activityMock.create.mock.calls[0][0].details)).not.toMatch(/body|text/i);
    expect(broadcastMock).toHaveBeenCalledWith('ticket-change', expect.objectContaining({ action: 'pinned-note', ticketId: 42, entryId: 900 }), 1);
  });

  test('pinning a pinned note is a quiet success (200), no second row', async () => {
    prismaMock.ticketPinnedCard.findMany.mockResolvedValue([pinRow(70, 900)]);
    const res = await pin().expect(200);
    expect(res.body.data).toMatchObject({ pinned: true, alreadyPinned: true });
    expect(prismaMock.ticketPinnedCard.create).not.toHaveBeenCalled();
    expect(activityMock.create).not.toHaveBeenCalled();
  });

  test.each([
    ['a reply', { id: 900, eventType: 'reply', isPrivate: false }],
    ['a forward (private, but not a note)', { id: 900, eventType: 'forward', isPrivate: true }],
    ['a requester message', { id: 900, eventType: 'incoming', isPrivate: false }],
    ['a public note', { id: 900, eventType: 'note', isPrivate: false }],
  ])('%s is refused with 400', async (_label, entry) => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(entry);
    const res = await pin().expect(400);
    expect(res.body.message).toBe('Only internal notes can be pinned');
    expect(prismaMock.ticketPinnedCard.create).not.toHaveBeenCalled();
  });

  test('a note of another ticket is 404 (the lookup is scoped to this ticket)', async () => {
    prismaMock.ticketThreadEntry.findFirst.mockResolvedValue(null);
    const res = await pin(901).expect(404);
    expect(res.body.message).toMatch(/not found on this ticket/);
    expect(prismaMock.ticketThreadEntry.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: 901, ticketId: 42, workspaceId: 1 },
    }));
  });

  test('a ticket of another workspace is 404', async () => {
    prismaMock.ticket.findFirst.mockResolvedValue(null);
    await pin().expect(404);
  });

  test('a missing or bad entryId is 400', async () => {
    await request(buildApp()).post('/api/tickets/42/pinned-notes').send({}).expect(400);
    await pin('abc').expect(400);
  });

  test(`the ${MAX_PINNED_NOTES + 1}th pin is refused with 409`, async () => {
    const rows = [1, 2, 3, 4, 5].map((n) => pinRow(n, 800 + n));
    prismaMock.ticketPinnedCard.findMany.mockResolvedValue(rows);
    prismaMock.ticketThreadEntry.findMany.mockResolvedValue(rows.map((r) => ({ id: r.payload.entryId })));
    const res = await pin().expect(409);
    expect(res.body.message).toBe(`A ticket can have up to ${MAX_PINNED_NOTES} pinned notes. Unpin one first.`);
    expect(prismaMock.ticketPinnedCard.create).not.toHaveBeenCalled();
  });

  test('pins whose note was deleted do not count toward the limit and are tidied away', async () => {
    const rows = [1, 2, 3, 4, 5].map((n) => pinRow(n, 800 + n));
    prismaMock.ticketPinnedCard.findMany.mockResolvedValue(rows);
    // Two of the five notes are gone.
    prismaMock.ticketThreadEntry.findMany.mockResolvedValue([{ id: 801 }, { id: 802 }, { id: 803 }]);
    await pin().expect(201);
    expect(prismaMock.ticketPinnedCard.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [4, 5] } } });
    expect(prismaMock.ticketPinnedCard.create).toHaveBeenCalled();
  });

  test('a stray dismissed row never blocks re-pinning or counts toward the limit', async () => {
    await pin().expect(201);
    expect(prismaMock.ticketPinnedCard.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ticketId: 42, kind: 'note', dismissedAt: null },
    }));
    prismaMock.ticketPinnedCard.findMany.mockClear();
    switchOn();
    await unpin().expect(200);
    expect(prismaMock.ticketPinnedCard.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { ticketId: 42, kind: 'note', dismissedAt: null },
    }));
  });

  test('read-only access is refused by the service too', async () => {
    await expect(pinnedNotes.pin(42, 1, 900, { email: 'ro@example.com', role: 'user', workspaceRole: 'readonly' }))
      .rejects.toMatchObject({ statusCode: 403, code: 'read_only' });
  });

  test('native ticketing off: refused like adding a note', async () => {
    prismaMock.workspace.findUnique.mockResolvedValue({ id: 1, nativeTicketingEnabled: false });
    await pin().expect(400);
    expect(prismaMock.ticketPinnedCard.create).not.toHaveBeenCalled();
  });
});

describe('DELETE /api/tickets/:id/pinned-notes/:entryId', () => {
  test('switch off: 403', async () => {
    await unpin().expect(403);
  });

  test('unpins (deletes the row) and audits note_unpinned with the actor', async () => {
    switchOn();
    prismaMock.ticketPinnedCard.findMany.mockResolvedValue([pinRow(70, 900), pinRow(71, 901)]);
    const res = await unpin().expect(200);
    expect(res.body.data).toEqual({ unpinned: true, entryId: 900 });
    expect(prismaMock.ticketPinnedCard.deleteMany).toHaveBeenCalledWith({ where: { id: { in: [70] }, ticketId: 42 } });
    expect(activityMock.create).toHaveBeenCalledWith(expect.objectContaining({
      activityType: 'note_unpinned', performedBy: 'Ada Admin', details: expect.objectContaining({ entryId: 900 }),
    }));
  });

  test('unpinning a note that is not pinned is a quiet success', async () => {
    switchOn();
    const res = await unpin().expect(200);
    expect(res.body.data).toMatchObject({ alreadyUnpinned: true });
    expect(prismaMock.ticketPinnedCard.deleteMany).not.toHaveBeenCalled();
    expect(activityMock.create).not.toHaveBeenCalled();
  });
});

describe('GET /api/tickets/:id — pinnedNotes', () => {
  const ENTRY = {
    id: 900, eventType: 'note', isPrivate: true, authorType: 'agent', actorName: 'Sam Ortiz', actorEmail: 'sam@example.com',
    bodyHtml: '<p>Spare laptop is in locker 4</p>', bodyText: 'Spare laptop is in locker 4', content: null,
    occurredAt: '2026-12-07T16:00:00.000Z', editedAt: null, editedBy: null,
  };
  beforeEach(() => {
    ticketServiceMock.getTicket.mockResolvedValue({ ...TICKET, subject: 'Laptop', pinnedCards: [] });
  });

  test('switch on: the live entry body, author and who pinned it; a deleted note is left out', async () => {
    switchOn();
    prismaMock.ticketPinnedCard.findMany.mockResolvedValue([pinRow(71, 999), pinRow(70, 900)]);
    prismaMock.ticketThreadEntry.findMany.mockResolvedValue([{ ...ENTRY, bodyHtml: '<p>Edited: locker 5</p>', editedAt: '2026-12-07T18:00:00.000Z' }]);
    const res = await request(buildApp()).get('/api/tickets/42?reconcile=0').expect(200);
    expect(res.body.data.pinnedNotes).toEqual([{
      id: 70,
      entryId: 900,
      bodyHtml: '<p>Edited: locker 5</p>',
      bodyText: 'Spare laptop is in locker 4',
      authorName: 'Sam Ortiz',
      authorEmail: 'sam@example.com',
      authorType: 'agent',
      occurredAt: '2026-12-07T16:00:00.000Z',
      editedAt: '2026-12-07T18:00:00.000Z',
      editedBy: null,
      pinnedBy: 'sam@example.com',
      pinnedByName: 'Sam Ortiz',
      pinnedAt: '2026-12-07T17:00:00.000Z',
    }]);
    // Only this ticket's entries of this workspace are read.
    expect(prismaMock.ticketThreadEntry.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { id: { in: [999, 900] }, ticketId: 42, workspaceId: 1 },
    }));
  });

  test('switch off: none, and the table is not read', async () => {
    const res = await request(buildApp()).get('/api/tickets/42?reconcile=0').expect(200);
    expect(res.body.data.pinnedNotes).toEqual([]);
    expect(prismaMock.ticketPinnedCard.findMany).not.toHaveBeenCalled();
  });

  test('a note that stopped being an internal note is not shown', async () => {
    switchOn();
    prismaMock.ticketPinnedCard.findMany.mockResolvedValue([pinRow(70, 900)]);
    prismaMock.ticketThreadEntry.findMany.mockResolvedValue([{ ...ENTRY, isPrivate: false }]);
    expect(await pinnedNotes.listForTicket(42, 1)).toEqual([]);
  });

  test('an agent creator other than the requester rides as createdByAgent', async () => {
    ticketServiceMock.getTicket.mockResolvedValue({ ...TICKET, createdByTechId: 5 });
    prismaMock.technician.findFirst.mockImplementation(({ where }) => Promise.resolve(where?.id === 5 ? { id: 5, name: 'Kim Lee', email: 'kim@example.com' } : null));
    const res = await request(buildApp()).get('/api/tickets/42?reconcile=0').expect(200);
    expect(res.body.data.createdByAgent).toEqual({ id: 5, name: 'Kim Lee', email: 'kim@example.com' });
  });
});

describe('surfaces that must never carry a pinned internal note', () => {
  const src = (rel) => readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'src', rel), 'utf8');

  test('isPinnableNote: internal notes only', () => {
    expect(isPinnableNote({ eventType: 'note', isPrivate: true })).toBe(true);
    expect(isPinnableNote({ eventType: 'private_note', isPrivate: null })).toBe(true);
    expect(isPinnableNote({ eventType: 'forward', isPrivate: true })).toBe(false);
    expect(isPinnableNote({ eventType: 'reply', isPrivate: false })).toBe(false);
    expect(isPinnableNote(null)).toBe(false);
  });

  test('getTicket (API v1, the peek preview) leaves kind note out of pinnedCards', () => {
    expect(src('services/ticketService.js')).toMatch(/ticketPinnedCard\.findMany\(\{\s*where: \{ ticketId: ticket\.id, dismissedAt: null, kind: \{ not: 'note' \} \}/);
  });

  test.each([
    'routes/apiV1.routes.js',
    'routes/publicTicketStatus.routes.js',
    'services/publicTicketStatusService.js',
    'services/approvalEmailTemplate.js',
    'services/notificationWorkflowEngine.js',
  ])('%s never reads pinned notes', (file) => {
    const text = src(file);
    expect(text).not.toMatch(/ticketPinnedCard|pinnedNotes|ticketPinnedNoteService/);
  });
});
