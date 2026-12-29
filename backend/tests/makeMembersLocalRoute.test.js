import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * FreshService exit (29 Dec 2026): POST /settings/technicians/make-local turns a
 * workspace's FreshService members into local ones, only once FreshService is off there.
 */
const repo = { getAll: jest.fn(), makeMembersLocal: jest.fn() };
const fsMode = { isFreshServiceOff: jest.fn() };
const recordAccessEvent = jest.fn(async () => null);

const stub = () => ({ default: {} });
jest.unstable_mockModule('../src/middleware/errorHandler.js', () => ({
  asyncHandler: (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next),
}));
jest.unstable_mockModule('../src/middleware/auth.js', () => ({
  requireAuth: (_req, _res, next) => next(),
  requireAdmin: (req, res, next) => (req.headers['x-test-role'] === 'admin' ? next() : res.status(403).json({ success: false })),
  requireReviewer: (_req, _res, next) => next(),
  requireWorkspaceAccess: (_req, _res, next) => next(),
  requireWorkspaceMemberOrAgent: (_req, _res, next) => next(),
}));
jest.unstable_mockModule('../src/middleware/workspace.js', () => ({
  requireWorkspace: (req, _res, next) => { req.workspaceId = 4; next(); },
}));
jest.unstable_mockModule('../src/services/settingsRepository.js', stub);
jest.unstable_mockModule('../src/services/prisma.js', stub);
jest.unstable_mockModule('../src/services/technicianRepository.js', () => ({ default: repo }));
jest.unstable_mockModule('../src/services/fsModeService.js', () => ({ default: fsMode, isFreshServiceOff: fsMode.isFreshServiceOff, getMode: jest.fn(), getModeRecord: jest.fn(), fsGate: jest.fn() }));
jest.unstable_mockModule('../src/services/accessAuditService.js', () => ({ recordAccessEvent, ACTIONS: { MEMBERS_MADE_LOCAL: 'members_made_local' } }));
jest.unstable_mockModule('../src/services/groupRepository.js', stub);
jest.unstable_mockModule('../src/services/approvalCategoryService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/azureAdService.js', stub);
jest.unstable_mockModule('../src/services/syncService.js', stub);
jest.unstable_mockModule('../src/services/scheduledSyncService.js', stub);
jest.unstable_mockModule('../src/services/dashboardReadCache.js', () => ({ clearReadCache: jest.fn() }));
jest.unstable_mockModule('../src/services/sendgridNotificationService.js', () => ({ sendAssignmentEmail: jest.fn() }));
jest.unstable_mockModule('../src/services/emailHealthService.js', stub);
jest.unstable_mockModule('../src/services/twilioNotificationService.js', () => ({
  placeVoiceCall: jest.fn(), sendSms: jest.fn(), sendWhatsApp: jest.fn(),
}));
jest.unstable_mockModule('../src/services/publicTicketStatusService.js', () => ({
  buildPublicTicketStatusUrl: jest.fn(),
  ensurePublicTicketStatusLink: jest.fn(),
  getPublicTicketStatusSettings: jest.fn(),
  previewPublicTicketStatus: jest.fn(),
  resetPublicTicketStatusLink: jest.fn(),
  revokePublicTicketStatusLink: jest.fn(),
  updatePublicTicketStatusSettings: jest.fn(),
}));
jest.unstable_mockModule('../src/services/publicFeedbackService.js', () => ({
  getFeedbackSettings: jest.fn(),
  updateFeedbackSettings: jest.fn(),
  listFeedbackSubmissions: jest.fn(),
  deleteFeedbackSubmission: jest.fn(),
}));
jest.unstable_mockModule('../src/services/afterHoursUrgentEscalationService.js', stub);
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));


const { default: settingsRouter } = await import('../src/routes/settings.routes.js');
const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.session = { user: { email: 'admin@example.com' } }; next(); });
app.use('/settings', settingsRouter);

beforeEach(() => { jest.clearAllMocks(); });
const post = (role = 'admin') => request(app).post('/settings/technicians/make-local').set('x-test-role', role);

test('refused while FreshService is still on: the sync owns these members', async () => {
  fsMode.isFreshServiceOff.mockResolvedValue(false);
  const res = await post();
  expect(res.status).toBe(409);
  expect(res.body.message).toMatch(/Turn FreshService off/);
  expect(repo.makeMembersLocal).not.toHaveBeenCalled();
});

test('admins only', async () => {
  fsMode.isFreshServiceOff.mockResolvedValue(true);
  expect((await post('viewer')).status).toBe(403);
  expect(repo.makeMembersLocal).not.toHaveBeenCalled();
});

test('changes this workspace only, and records who did it', async () => {
  fsMode.isFreshServiceOff.mockResolvedValue(true);
  repo.makeMembersLocal.mockResolvedValue([{ id: 7, name: 'Sam Rivera' }, { id: 8, name: 'Ana Lee' }]);
  const res = await post();
  expect(res.body.data).toEqual({ changed: 2 });
  expect(repo.makeMembersLocal).toHaveBeenCalledWith(4);
  expect(recordAccessEvent).toHaveBeenCalledWith(expect.objectContaining({
    workspaceId: 4, actorEmail: 'admin@example.com', action: 'members_made_local', details: { count: 2, technicianIds: [7, 8] },
  }));
});

test('a second run changes nothing and writes no history', async () => {
  fsMode.isFreshServiceOff.mockResolvedValue(true);
  repo.makeMembersLocal.mockResolvedValue([]);
  expect((await post()).body.data).toEqual({ changed: 0 });
  expect(recordAccessEvent).not.toHaveBeenCalled();
});

test('the member list says whether FreshService is off here', async () => {
  fsMode.isFreshServiceOff.mockResolvedValue(true);
  repo.getAll.mockResolvedValue([{ id: 7, name: 'Sam Rivera', origin: 'freshservice', isActive: true }]);
  const res = await request(app).get('/settings/technicians').set('x-test-role', 'admin');
  expect(res.body.freshServiceOff).toBe(true);
  expect(res.body.data).toHaveLength(1);
});