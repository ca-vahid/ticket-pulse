import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * QA 12-21 (review round 1): the "I'm on it" link — a short signed token bound
 * to the ticket, the person it was sent to and the channel. E-mail and Teams
 * links need the owner signed in; a text link works signed out but expires at
 * the next deadline (at most an hour). Opening never marks; the press does.
 */

const prismaMock = { ticket: { findUnique: jest.fn() } };
const engineMock = { acknowledge: jest.fn() };
const settingsMock = { technicianForEmail: jest.fn(), getSettings: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));
jest.unstable_mockModule('../src/services/urgentResponse/urgentResponseService.js', () => ({ default: engineMock }));
jest.unstable_mockModule('../src/services/urgentResponse/settingsService.js', () => ({ default: settingsMock, soft: (fn, fb = null) => Promise.resolve().then(fn).catch(() => fb) }));
jest.unstable_mockModule('../src/services/urgentResponse/onCallService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/workspaceCoordinatorService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/routes/ispInfo.routes.js', () => ({ default: express.Router() }));

const {
  createAckToken, readAckToken, ackUrl, smsExpiry, SMS_MAX_MINUTES,
} = await import('../src/services/urgentResponse/ackToken.js');
const { urgentAckPublicRouter } = await import('../src/routes/urgentResponse.routes.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const NOW = new Date('2026-12-21T14:00:00Z');
const PARTS = /^([0-9a-z]+)-([0-9a-z]+)-([0-9a-z]+)-([ets])-(.{16})$/;

function app(sessionUser = null) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { req.session = sessionUser ? { user: sessionUser } : {}; next(); });
  a.use('/api/urgent-ack/public', urgentAckPublicRouter);
  a.use(errorHandler);
  return a;
}

const OWNER = { email: 'andrew@example.com', name: 'Andrew Fong' };

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.ticket.findUnique.mockResolvedValue({
    id: 501, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042, freshserviceTicketId: null, subject: 'Backup job failed', assignedTechId: 11, assignedTech: { name: 'Andrew Fong' },
  });
  settingsMock.technicianForEmail.mockImplementation(async (_ws, email) => (email === OWNER.email ? { id: 11 } : { id: 22 }));
  engineMock.acknowledge.mockResolvedValue({ acknowledged: true, message: 'Thanks.', ticket: { id: 501 } });
});

describe('the token', () => {
  test('round trip: ticket, person, channel, expiry; short enough for a text', () => {
    const token = createAckToken(501, 11, { now: NOW, channel: 'sms' });
    expect(token.length).toBeLessThanOrEqual(45);
    expect(readAckToken(token, { now: NOW })).toMatchObject({ ok: true, ticketId: 501, technicianId: 11, channel: 'sms', jti: token.slice(-16) });
    expect(readAckToken(createAckToken(501, 11, { now: NOW, channel: 'teams' }), { now: NOW })).toMatchObject({ channel: 'teams' });
  });

  test('a changed ticket, person or channel, a bad signature, or an expired token is refused', () => {
    const token = createAckToken(501, 11, { now: NOW, channel: 'email' });
    const [, t, a, e, c, sig] = token.match(PARTS);
    expect(c).toBe('e');
    expect(readAckToken(`${t}-${(12).toString(36)}-${e}-${c}-${sig}`, { now: NOW })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(readAckToken(`${(502).toString(36)}-${a}-${e}-${c}-${sig}`, { now: NOW })).toEqual({ ok: false, reason: 'bad_signature' });
    // An e-mail link cannot be turned into a sign-in-free text link.
    expect(readAckToken(`${t}-${a}-${e}-s-${sig}`, { now: NOW })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(readAckToken(`${t}-${a}-${e}-${c}-${'A'.repeat(16)}`, { now: NOW })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(readAckToken(token, { now: new Date(NOW.getTime() + 13 * 3600e3) })).toEqual({ ok: false, reason: 'expired' });
    expect(readAckToken('nonsense', { now: NOW })).toEqual({ ok: false, reason: 'malformed' });
  });

  test('a text link expires at the next deadline, never later than an hour', () => {
    const in20 = new Date(NOW.getTime() + 20 * 60000);
    expect(smsExpiry({ now: NOW, deadlines: [in20, new Date(NOW.getTime() + 45 * 60000)] })).toEqual(in20);
    expect(smsExpiry({ now: NOW, deadlines: [new Date(NOW.getTime() + 3 * 3600e3)] })).toEqual(new Date(NOW.getTime() + SMS_MAX_MINUTES * 60000));
    expect(smsExpiry({ now: NOW })).toEqual(new Date(NOW.getTime() + 60 * 60000));
    const token = createAckToken(501, 11, { now: NOW, channel: 'sms', expiresAt: in20 });
    expect(readAckToken(token, { now: new Date(NOW.getTime() + 19 * 60000) }).ok).toBe(true);
    expect(readAckToken(token, { now: new Date(NOW.getTime() + 21 * 60000) })).toEqual({ ok: false, reason: 'expired' });
  });

  test('the link is /ack/<token> on the public address', () => {
    expect(ackUrl(501, 11, { now: NOW, channel: 'email' })).toMatch(/\/ack\/[0-9a-z]+-[0-9a-z]+-[0-9a-z]+-e-[A-Za-z0-9_-]{16}$/);
  });
});

describe('the public page', () => {
  test('e-mail link, signed out: the page asks to sign in and a press is refused with sign_in_required', async () => {
    const token = createAckToken(501, 11, { channel: 'email' });
    const got = await request(app()).get(`/api/urgent-ack/public/${token}`);
    expect(got.body.data).toMatchObject({ state: 'sign_in', ticket: { ref: 'TP-1042' }, channel: 'email' });
    const posted = await request(app()).post(`/api/urgent-ack/public/${token}`);
    expect(posted.status).toBe(401);
    expect(posted.body.code).toBe('sign_in_required');
    expect(engineMock.acknowledge).not.toHaveBeenCalled();
  });

  test('Teams link, the owner signed in: ready, and the press marks it as from Teams (POST, never GET)', async () => {
    const token = createAckToken(501, 11, { channel: 'teams' });
    const got = await request(app(OWNER)).get(`/api/urgent-ack/public/${token}`);
    expect(got.body.data).toMatchObject({ state: 'ready', ticket: { ref: 'TP-1042', subject: 'Backup job failed', ownerFirstName: 'Andrew' } });
    expect(engineMock.acknowledge).not.toHaveBeenCalled();
    const posted = await request(app(OWNER)).post(`/api/urgent-ack/public/${token}`);
    expect(posted.body.data).toMatchObject({ state: 'done', acknowledged: true });
    expect(engineMock.acknowledge).toHaveBeenCalledWith({ ticketId: 501, technicianId: 11, via: 'teams', jti: token.slice(-16), userAgent: null });
  });

  // Phones (iMessage, Android Messages, WhatsApp) and Safe Links fetch a link the moment it arrives:
  // a GET must never mark the ticket, however many times it happens.
  test('a link preview or scanner GET (text link, signed out) leaves the ticket un-acknowledged', async () => {
    const token = createAckToken(501, 11, { channel: 'sms' });
    await request(app()).get(`/api/urgent-ack/public/${token}`).set('User-Agent', 'facebookexternalhit/1.1');
    await request(app()).get(`/api/urgent-ack/public/${token}`).set('User-Agent', 'Microsoft Office/16.0 (SafeLinks)');
    expect(engineMock.acknowledge).not.toHaveBeenCalled();
  });

  test('text link, signed out: works, and the Log gets "from a text link" with the browser', async () => {
    const token = createAckToken(501, 11, { channel: 'sms' });
    expect((await request(app()).get(`/api/urgent-ack/public/${token}`)).body.data).toMatchObject({ state: 'ready', channel: 'sms' });
    await request(app()).post(`/api/urgent-ack/public/${token}`).set('User-Agent', 'Mozilla/5.0 (iPhone)');
    expect(engineMock.acknowledge).toHaveBeenCalledWith(expect.objectContaining({ via: 'sms', userAgent: 'Mozilla/5.0 (iPhone)' }));
  });

  test('a ticket that has moved on, or a signed-in somebody else: "Only the person it\'s assigned to can mark this"', async () => {
    const token = createAckToken(501, 11, { channel: 'sms' });
    prismaMock.ticket.findUnique.mockResolvedValueOnce({
      id: 501, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042, subject: 'Backup job failed', assignedTechId: 22, assignedTech: { name: 'Maria Lee' },
    });
    const moved = await request(app()).get(`/api/urgent-ack/public/${token}`);
    expect(moved.body.data).toMatchObject({ state: 'not_owner', message: "Only the person it's assigned to can mark this." });

    const other = await request(app({ email: 'maria@example.com' })).post(`/api/urgent-ack/public/${token}`);
    expect(other.status).toBe(403);
    expect(other.body.message).toBe("Only the person it's assigned to can mark this");
    expect(engineMock.acknowledge).not.toHaveBeenCalled();
  });

  test('an expired or forged link says so and marks nothing', async () => {
    const old = createAckToken(501, 11, { now: new Date(Date.now() - 2 * 3600e3), channel: 'sms' });
    expect((await request(app()).get(`/api/urgent-ack/public/${old}`)).body.data).toMatchObject({ state: 'invalid', message: expect.stringContaining('expired') });
    const posted = await request(app()).post(`/api/urgent-ack/public/${old}`);
    expect(posted.status).toBe(410);
    expect(engineMock.acknowledge).not.toHaveBeenCalled();
  });
});

describe('view as', () => {
  test('the view heartbeat is a quiet beacon while viewing as someone (204, never a 403 loop); a press is refused', async () => {
    const { requireAuth } = await import('../src/middleware/auth.js');
    const a = express();
    a.use((req, _res, next) => { req.session = { user: { email: 'admin@example.com', role: 'admin', viewAs: { mode: 'person', label: 'Andrew Fong' } } }; next(); });
    const handler = jest.fn((_req, res) => res.json({ ok: true }));
    a.post('/api/urgent-response/tickets/:id/viewing', requireAuth, handler);
    a.post('/api/urgent-response/tickets/:id/ack', requireAuth, handler);
    a.use(errorHandler);
    expect((await request(a).post('/api/urgent-response/tickets/5/viewing')).status).toBe(204);
    expect((await request(a).post('/api/urgent-response/tickets/5/ack')).status).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });
});