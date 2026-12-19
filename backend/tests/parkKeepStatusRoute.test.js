import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * QA 12-18 #6 (review round 1): DELETE /api/tickets/:id/park.
 *  - plain (the ticket page's Unpark): reopen to where it was, the family wakes;
 *  - ?keepStatus=1 (the board's Parked → Pending drop): the status stays, the
 *    family still wakes;
 * and the service: keepStatus never touches the status but runs the family wake-up.
 */
const prismaMock = {
  workspace: { findUnique: jest.fn() },
  technician: { findFirst: jest.fn(), findMany: jest.fn() },
  workspaceAccess: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn() },
  ticket: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(), update: jest.fn() },
  ticketPark: { findFirst: jest.fn(), updateMany: jest.fn() },
  $queryRaw: jest.fn(),
};
const parkServiceMock = { unpark: jest.fn(), activePark: jest.fn(), history: jest.fn() };

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/services/ticketParkService.js', () => ({ default: parkServiceMock, parkView: (p) => p }));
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
jest.unstable_mockModule('../src/services/ticketMergeService.js', () => ({ default: { mergedInto: jest.fn(), merge: jest.fn() } }));
jest.unstable_mockModule('../src/services/scheduledTicketService.js', () => ({ default: {} }));
jest.unstable_mockModule('../src/middleware/workspace.js', () => ({
  requireWorkspace: (req, _res, next) => { req.workspaceId = 7; next(); },
}));

const { default: ticketsRouter } = await import('../src/routes/tickets.routes.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { req.session = { user: { email: 'ada@example.com', name: 'Ada Admin', role: 'admin' } }; next(); });
app.use('/api/tickets', ticketsRouter);
// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ success: false, message: err.message }));

beforeEach(() => {
  jest.clearAllMocks();
  prismaMock.technician.findFirst.mockResolvedValue(null);
  parkServiceMock.unpark.mockResolvedValue({ unparked: true, reason: 'unparked' });
});

describe('DELETE /api/tickets/:id/park', () => {
  test('plain: back to where it was, the family wakes (the ticket page\'s Unpark)', async () => {
    await request(app).delete('/api/tickets/42/park').expect(200);
    expect(parkServiceMock.unpark).toHaveBeenCalledWith(42, 7, { reason: 'unparked', reopen: true, wake: true }, expect.objectContaining({ email: 'ada@example.com' }));
  });

  test('?keepStatus=1: the status stays, the family still wakes', async () => {
    await request(app).delete('/api/tickets/42/park?keepStatus=1').expect(200);
    expect(parkServiceMock.unpark).toHaveBeenCalledWith(42, 7, { reason: 'unparked', reopen: false, wake: true }, expect.anything());
  });

  test('any other keepStatus value is the plain unpark', async () => {
    await request(app).delete('/api/tickets/42/park?keepStatus=yes').expect(200);
    expect(parkServiceMock.unpark).toHaveBeenCalledWith(42, 7, expect.objectContaining({ reopen: true }), expect.anything());
  });
});
