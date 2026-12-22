import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * QA 12-21: the "I'm on it" link — a short signed token bound to the ticket and
 * the person it was sent to, single-use, time-limited — and its public page.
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

const { createAckToken, readAckToken, ackUrl } = await import('../src/services/urgentResponse/ackToken.js');
const { urgentAckPublicRouter } = await import('../src/routes/urgentResponse.routes.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const NOW = new Date('2026-12-21T14:00:00Z');

function app(sessionUser = null) {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { req.session = sessionUser ? { user: sessionUser } : {}; next(); });
  a.use('/api/urgent-ack/public', urgentAckPublicRouter);
  a.use(errorHandler);
  return a;
}

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.ticket.findUnique.mockResolvedValue({
    id: 501, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042, freshserviceTicketId: null, subject: 'Backup job failed', assignedTechId: 11, assignedTech: { name: 'Andrew Fong' },
  });
  settingsMock.technicianForEmail.mockResolvedValue(null);
  engineMock.acknowledge.mockResolvedValue({ acknowledged: true, message: 'Thanks.', ticket: { id: 501 } });
});

describe('the token', () => {
  test('round trip: ticket, person, expiry; short enough for a text', () => {
    const token = createAckToken(501, 11, { now: NOW });
    expect(token.length).toBeLessThanOrEqual(45);
    expect(readAckToken(token, { now: NOW })).toMatchObject({ ok: true, ticketId: 501, technicianId: 11, jti: token.slice(-16) });
  });

  test('a changed ticket or person, a bad signature, or an expired token is refused', () => {
    const token = createAckToken(501, 11, { now: NOW });
    const [, t, a, e, sig] = token.match(/^([0-9a-z]+)-([0-9a-z]+)-([0-9a-z]+)-(.{16})$/);
    expect(readAckToken(`${t}-${(12).toString(36)}-${e}-${sig}`, { now: NOW })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(readAckToken(`${(502).toString(36)}-${a}-${e}-${sig}`, { now: NOW })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(readAckToken(`${t}-${a}-${e}-${'A'.repeat(16)}`, { now: NOW })).toEqual({ ok: false, reason: 'bad_signature' });
    expect(readAckToken(token, { now: new Date(NOW.getTime() + 13 * 3600e3) })).toEqual({ ok: false, reason: 'expired' });
    expect(readAckToken('nonsense', { now: NOW })).toEqual({ ok: false, reason: 'malformed' });
  });

  test('the link is /ack/<token> on the public address', () => {
    expect(ackUrl(501, 11, { now: NOW })).toMatch(/\/ack\/[0-9a-z]+-[0-9a-z]+-[0-9a-z]+-[A-Za-z0-9_-]{16}$/);
  });
});

describe('the public page', () => {
  test('GET: ready for the owner, with the ticket; the press marks it (POST, never GET)', async () => {
    const token = createAckToken(501, 11);
    const got = await request(app()).get(`/api/urgent-ack/public/${token}`);
    expect(got.body.data).toMatchObject({ state: 'ready', ticket: { ref: 'TP-1042', subject: 'Backup job failed', ownerFirstName: 'Andrew' } });
    expect(engineMock.acknowledge).not.toHaveBeenCalled();

    const posted = await request(app()).post(`/api/urgent-ack/public/${token}`);
    expect(posted.status).toBe(200);
    expect(posted.body.data).toMatchObject({ state: 'done', acknowledged: true });
    expect(engineMock.acknowledge).toHaveBeenCalledWith({ ticketId: 501, technicianId: 11, via: 'link', jti: token.slice(-16) });
  });

  test('a ticket that has moved on, or a signed-in somebody else: "Only the person it\'s assigned to can mark this"', async () => {
    const token = createAckToken(501, 11);
    prismaMock.ticket.findUnique.mockResolvedValueOnce({
      id: 501, workspaceId: 1, origin: 'ticketpulse', nativeNumber: 1042, subject: 'Backup job failed', assignedTechId: 22, assignedTech: { name: 'Maria Lee' },
    });
    const moved = await request(app()).get(`/api/urgent-ack/public/${token}`);
    expect(moved.body.data).toMatchObject({ state: 'not_owner', message: "Only the person it's assigned to can mark this." });

    settingsMock.technicianForEmail.mockResolvedValue({ id: 22, name: 'Maria Lee' });
    const other = await request(app({ email: 'maria@example.com' })).post(`/api/urgent-ack/public/${token}`);
    expect(other.status).toBe(403);
    expect(other.body.message).toBe("Only the person it's assigned to can mark this");
    expect(engineMock.acknowledge).not.toHaveBeenCalled();
  });

  test('an expired or forged link says so and marks nothing', async () => {
    const old = createAckToken(501, 11, { now: new Date(Date.now() - 13 * 3600e3) });
    expect((await request(app()).get(`/api/urgent-ack/public/${old}`)).body.data).toMatchObject({ state: 'invalid', message: expect.stringContaining('expired') });
    const posted = await request(app()).post(`/api/urgent-ack/public/${old}`);
    expect(posted.status).toBe(410);
    expect(engineMock.acknowledge).not.toHaveBeenCalled();
  });
});
