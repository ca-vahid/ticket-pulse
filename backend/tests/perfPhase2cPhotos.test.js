import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * Perf Phase 2C (Dec 2026): the dashboard (daily / weekly), the agent map
 * list and the timeline no longer embed each technician's ~11 KB photo data
 * URL. The web app merges photos from the shared, cached
 * GET /api/tickets/meta/photos map; single-technician pages keep theirs.
 */

jest.unstable_mockModule('../src/services/prisma.js', () => ({
  default: { ticketStatusDefinition: { findMany: jest.fn().mockResolvedValue([]) } },
}));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
const getAllActive = jest.fn();
jest.unstable_mockModule('../src/services/technicianRepository.js', () => ({
  default: { getAll: jest.fn().mockResolvedValue([]), getAllActive, update: jest.fn() },
}));
jest.unstable_mockModule('../src/middleware/auth.js', () => ({
  requireAuth: (_req, _res, next) => next(),
  requireAdmin: (_req, _res, next) => next(),
}));

const {
  calculateDailyDashboard, calculateWeeklyDashboard, calculateTechnicianDetail,
} = await import('../src/services/statsCalculator.js');
const { default: visualsRouter } = await import('../src/routes/visuals.routes.js');

const PHOTO = 'data:image/png;base64,EXAMPLEPHOTO';
const tech = {
  id: 7, name: 'Terry Example', email: 'terry@example.test', photoUrl: PHOTO, timezone: 'America/Vancouver', tickets: [],
};
const now = new Date();
const start = new Date(now.getTime() - 12 * 3600 * 1000);
const end = new Date(now.getTime() + 12 * 3600 * 1000);

describe('dashboard list payloads carry no photo', () => {
  test('daily dashboard rows', () => {
    const out = calculateDailyDashboard([tech], start, end, true);
    expect(out.technicians[0]).toMatchObject({ id: 7, name: 'Terry Example' });
    expect(out.technicians[0]).not.toHaveProperty('photoUrl');
    expect(JSON.stringify(out)).not.toContain('EXAMPLEPHOTO');
  });

  test('weekly dashboard rows', () => {
    const out = calculateWeeklyDashboard([tech], start, end, 'America/Vancouver');
    expect(out.technicians[0]).toMatchObject({ id: 7 });
    expect(out.technicians[0]).not.toHaveProperty('photoUrl');
  });

  test('the single-technician page keeps its photo', () => {
    const out = calculateTechnicianDetail(tech, start, end, true);
    expect(out.photoUrl).toBe(PHOTO);
  });
});

describe('GET /api/visuals/agents', () => {
  test('agents come without photoUrl (the client merges the photo map)', async () => {
    getAllActive.mockResolvedValue([{ ...tech, location: 'Vancouver', showOnMap: true, isActive: true }]);
    const app = express();
    app.use('/api/visuals', visualsRouter);
    const res = await request(app).get('/api/visuals/agents');
    expect(res.status).toBe(200);
    expect(res.body.data.agents[0]).toMatchObject({ id: 7, name: 'Terry Example', location: 'Vancouver' });
    expect(res.body.data.agents[0]).not.toHaveProperty('photoUrl');
  });
});
