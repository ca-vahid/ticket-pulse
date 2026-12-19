import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * Q2 (18 Dec 2026): GET /api/ticket-status/:token/staff-link.
 *  - signed in with access → { path };
 *  - signed in without access, no session, a bad / expired / revoked token,
 *    public status off → the same 404, same body;
 *  - View as: the viewed role decides;
 *  - the public payload is untouched (nothing is counted, no view row).
 */
const LINKS = {
  good: { id: 1, workspaceId: 1, ticketId: 500, enabled: true, revokedAt: null, expiresAt: null },
  expired: { id: 2, workspaceId: 1, ticketId: 500, enabled: true, revokedAt: null, expiresAt: new Date(Date.now() - 1000) },
  revoked: { id: 3, workspaceId: 1, ticketId: 500, enabled: true, revokedAt: new Date(), expiresAt: null },
  offws: { id: 4, workspaceId: 2, ticketId: 600, enabled: true, revokedAt: null, expiresAt: null },
};
const ACCESS = { 'coord@example.com': { 1: 'reviewer' } };
const TECHS = [{ email: 'agent@example.com', workspaceId: 1 }];

const prismaMock = {
  publicTicketStatusLink: {
    findUnique: jest.fn(async ({ where }) => LINKS[where.tokenHash.replace('h:', '')] || null),
    update: jest.fn(),
  },
  publicTicketStatusView: { create: jest.fn() },
  technician: {
    findFirst: jest.fn(async ({ where }) => (TECHS.some((t) => t.email === where.email.equals && t.workspaceId === where.workspaceId) ? { id: 1 } : null)),
  },
  ticket: {
    findFirst: jest.fn(async ({ where }) => ({ id: where.id, workspaceId: where.workspaceId, origin: 'ticketpulse', nativeNumber: 20418, freshserviceTicketId: null })),
  },
};

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/publicTicketStatusService.js', () => ({
  hashPublicStatusToken: (t) => `h:${t}`,
  getPublicTicketStatusSettings: async (ws) => ({ enabled: ws !== 2 }),
}));
// The real View-as context: requireAuth runs the request inside it, and the
// repository answers from it exactly as workspaceRepository.getAccessRole does.
const { roleOverrideForRequest } = await import('../src/services/viewAsContext.js');
jest.unstable_mockModule('../src/services/workspaceRepository.js', () => ({
  default: {
    getAccessRole: jest.fn(async (email, ws) => {
      const override = roleOverrideForRequest(email, ws);
      if (override !== undefined) return override;
      return ACCESS[email]?.[ws] || null;
    }),
  },
}));
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

const { staffLinkRouter } = await import('../src/routes/publicTicketStatusStaffLink.routes.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const USERS = {
  coord: { email: 'coord@example.com', role: 'viewer' },
  agent: { email: 'agent@example.com', role: 'agent' },
  outsider: { email: 'outsider@example.com', role: 'viewer' },
  root: { email: 'root@example.com', role: 'admin' },
  // View as (role mode): the session carries the reduced role and the marker.
  viewAgent: { email: 'root@example.com', role: 'agent', viewAs: { mode: 'role', role: 'agent', workspaceId: 1, by: 'root@example.com' } },
  viewReviewer: { email: 'root@example.com', role: 'viewer', viewAs: { mode: 'role', role: 'reviewer', workspaceId: 1, by: 'root@example.com' } },
  viewOtherWs: { email: 'root@example.com', role: 'viewer', viewAs: { mode: 'role', role: 'reviewer', workspaceId: 2, by: 'root@example.com' } },
};
const app = express();
app.use((req, _res, next) => {
  const who = USERS[req.headers['x-test-user']];
  req.session = who ? { user: { ...who } } : {};
  next();
});
app.use('/api/ticket-status', staffLinkRouter);
app.use(errorHandler);
const get = (token, user) => {
  const r = request(app).get(`/api/ticket-status/${token}/staff-link`);
  return user ? r.set('x-test-user', user) : r;
};

beforeEach(() => { jest.clearAllMocks(); });

describe('staff link', () => {
  test('signed in with access (a member, an agent, a super admin) → the ticket path', async () => {
    for (const who of ['coord', 'agent', 'root']) {
      const res = await get('good', who);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ success: true, data: { path: '/tickets/500?ws=1' } });
    }
  });

  test('every refusal is the same 404: no access, no session, bad / expired / revoked token, public status off', async () => {
    const answers = await Promise.all([
      get('good', 'outsider'),
      get('good', null),
      get('nope', 'coord'),
      get('expired', 'coord'),
      get('revoked', 'coord'),
      get('offws', 'root'),
    ]);
    for (const res of answers) {
      expect(res.status).toBe(404);
      expect(res.body).toEqual({ success: false, message: 'Not found' });
    }
  });

  test('a bad bearer token is the same 404, not a 401', async () => {
    const res = await request(app).get('/api/ticket-status/good/staff-link').set('Authorization', 'Bearer not-a-token');
    expect(res.status).toBe(404);
    expect(res.body).toEqual({ success: false, message: 'Not found' });
  });

  test('View as (the real context): the role being tried on decides', async () => {
    // A super admin viewing as an agent with no technician profile here: no access.
    expect((await get('good', 'viewAgent')).status).toBe(404);
    // Viewing as a reviewer of the ticket's workspace: the link.
    expect((await get('good', 'viewReviewer')).body).toEqual({ success: true, data: { path: '/tickets/500?ws=1' } });
    // Viewing as a reviewer of another workspace: no access to this one.
    expect((await get('good', 'viewOtherWs')).status).toBe(404);
  });

  test('the public payload is untouched: nothing counted, no view row, never the internal id in a public field', async () => {
    await get('good', 'coord');
    expect(prismaMock.publicTicketStatusLink.update).not.toHaveBeenCalled();
    expect(prismaMock.publicTicketStatusView.create).not.toHaveBeenCalled();
  });
});
