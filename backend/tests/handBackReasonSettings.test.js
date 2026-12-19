import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * QA 12-18 #5 — the hand-back reason question, per workspace.
 *  - app_settings `handback_reason_ws<N>` = { mode, skipTechIds, showAdvancedTeam };
 *    default ask, Escalate on only where someone is rated advanced/expert.
 *  - GET/PUT /api/hand-backs/settings: reviewers read, admins change; audited.
 *  - GET /api/tickets/hand-back-policy answers per person (canSkip for the listed).
 *  - skipped / not_asked are "no reason" for the AI and the reviews.
 */

const settings = new Map();
const ACCESS = {
  'admin.one@example.com': { 3: 'admin' },
  'riley.reviewer@example.com': { 3: 'reviewer' },
};
const TECHS = [
  { id: 11, workspaceId: 3, name: 'Alex Doe', isActive: true },
  { id: 12, workspaceId: 3, name: 'Kai Morgan', isActive: true },
  { id: 40, workspaceId: 4, name: 'Other Team', isActive: true },
];
let advancedRow = null;

const prismaMock = {
  appSettings: {
    findUnique: jest.fn(async ({ where }) => (settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null)),
    upsert: jest.fn(async ({ where, create, update }) => {
      settings.set(where.key, settings.has(where.key) ? update.value : create.value);
      return { key: where.key };
    }),
  },
  technician: {
    findMany: jest.fn(async ({ where }) => TECHS
      .filter((t) => t.workspaceId === where.workspaceId)
      .filter((t) => !where.id?.in || where.id.in.includes(t.id))
      .map((t) => ({ id: t.id, name: t.name }))),
  },
  technicianCompetency: {
    findFirst: jest.fn(async () => advancedRow),
  },
};
const recordAccessEvent = jest.fn().mockResolvedValue({});

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/accessAuditService.js', () => ({
  recordAccessEvent,
  ACTIONS: { HANDBACK_REASON_CHANGED: 'handback_reason_changed' },
}));
jest.unstable_mockModule('../src/services/workspaceRepository.js', () => ({
  default: { getAccessRole: jest.fn(async (email, ws) => ACCESS[String(email).toLowerCase()]?.[ws] || null) },
}));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const svcModule = await import('../src/services/handBackReasonSettingsService.js');
const { default: svc, policyFor, validateInput, parseStored, settingKey } = svcModule;
const { default: workspaceRepository } = await import('../src/services/workspaceRepository.js');
const { default: handBacksRoutes } = await import('../src/routes/handBacks.routes.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { normalizeHandBack, isRealReason, reasonForRebound, isNoReasonCode } = await import('../src/services/ticketHandBackService.js');
const { buildHandBackReasonBlock } = await import('../src/services/assignmentUserMessage.js');

const USERS = {
  admin: { email: 'admin.one@example.com', role: 'viewer' },
  riley: { email: 'riley.reviewer@example.com', role: 'viewer' },
};
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const who = USERS[req.headers['x-test-user']];
  req.session = who ? { user: { ...who } } : {};
  req.workspaceId = 3;
  next();
});
app.use('/api/hand-backs', handBacksRoutes);
app.use(errorHandler);

beforeEach(() => {
  settings.clear();
  svc._reset();
  advancedRow = null;
  jest.clearAllMocks();
});

describe('reading the setting', () => {
  test('nothing stored → ask; Escalate follows whether anyone is advanced', async () => {
    expect(await svc.get(3)).toEqual({ mode: 'ask', skipTechIds: [], showAdvancedTeam: false, stored: false });
    svc._reset();
    advancedRow = { id: 1 };
    expect((await svc.get(3)).showAdvancedTeam).toBe(true);
  });

  test('a stored value wins; bad JSON or a bad mode fall back to ask', async () => {
    settings.set(settingKey(3), JSON.stringify({ mode: 'skip_some', skipTechIds: [12, '11', -1], showAdvancedTeam: false }));
    expect(await svc.get(3, { fresh: true })).toMatchObject({ mode: 'skip_some', skipTechIds: [12, 11], showAdvancedTeam: false, stored: true });
    expect(parseStored('{nope')).toBeNull();
    expect(parseStored(JSON.stringify({ mode: 'sometimes' })).mode).toBe('ask');
  });

  test('policyFor: who may skip, and off means not asked', () => {
    const some = { mode: 'skip_some', skipTechIds: [12], showAdvancedTeam: true };
    expect(policyFor(some, 12)).toEqual({ mode: 'skip_some', ask: true, canSkip: true, showAdvancedTeam: true });
    expect(policyFor(some, 11).canSkip).toBe(false);
    expect(policyFor({ ...some, mode: 'skip_all' }, null).canSkip).toBe(true);
    expect(policyFor({ ...some, mode: 'ask' }, 12).canSkip).toBe(false);
    expect(policyFor({ ...some, mode: 'off' }, 12).ask).toBe(false);
  });
});

describe('validation', () => {
  test.each([
    [{ mode: 'never', skipTechIds: [], showAdvancedTeam: true }, /Choose how to ask/],
    [{ mode: 'ask', skipTechIds: 'x', showAdvancedTeam: true }, /must be a list/],
    [{ mode: 'ask', skipTechIds: ['abc'], showAdvancedTeam: true }, /could not be read/],
    [{ mode: 'skip_some', skipTechIds: [], showAdvancedTeam: true }, /at least one person/],
    [{ mode: 'ask', skipTechIds: [], showAdvancedTeam: 'yes' }, /true or false/],
    [null, /Send the hand-back settings/],
  ])('%j is refused', (input, message) => {
    expect(() => validateInput(input)).toThrow(message);
  });

  test('duplicates collapse', () => {
    expect(validateInput({ mode: 'skip_some', skipTechIds: [12, 12, '11'], showAdvancedTeam: false }).skipTechIds).toEqual([12, 11]);
  });
});

describe('GET/PUT /api/hand-backs/settings', () => {
  test('a reviewer reads it (people of this workspace, canManage false) but cannot change it', async () => {
    const res = await request(app).get('/api/hand-backs/settings').set('x-test-user', 'riley');
    expect(res.status).toBe(200);
    expect(res.body.data.canManage).toBe(false);
    expect(res.body.data.people.map((p) => p.name)).toEqual(['Alex Doe', 'Kai Morgan']);
    const put = await request(app).put('/api/hand-backs/settings').set('x-test-user', 'riley').send({ mode: 'off', skipTechIds: [], showAdvancedTeam: true });
    expect(put.status).toBe(403);
    expect(settings.size).toBe(0);
  });

  test('an admin saves it; it is stored as JSON and audited', async () => {
    const res = await request(app).put('/api/hand-backs/settings').set('x-test-user', 'admin')
      .send({ mode: 'skip_some', skipTechIds: [12], showAdvancedTeam: false });
    expect(res.status).toBe(200);
    expect(res.body.data.settings).toMatchObject({ mode: 'skip_some', skipTechIds: [12], showAdvancedTeam: false });
    expect(JSON.parse(settings.get('handback_reason_ws3'))).toEqual({ mode: 'skip_some', skipTechIds: [12], showAdvancedTeam: false });
    expect(recordAccessEvent).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 3, actorEmail: 'admin.one@example.com', action: 'handback_reason_changed', oldValue: 'ask', newValue: 'skip_some',
    }));
  });

  test('a person from another workspace is refused', async () => {
    const res = await request(app).put('/api/hand-backs/settings').set('x-test-user', 'admin')
      .send({ mode: 'skip_some', skipTechIds: [40], showAdvancedTeam: true });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/not in this workspace/);
    expect(settings.size).toBe(0);
  });

  test('a bad body is a 400 in plain words', async () => {
    const res = await request(app).put('/api/hand-backs/settings').set('x-test-user', 'admin').send({ mode: 'sometimes' });
    expect(res.status).toBe(400);
  });
});

describe('the reason codes recorded', () => {
  test('skipped and not_asked are accepted, carry no note, and are never a reason', () => {
    expect(normalizeHandBack({ code: 'not_asked', note: 'ignored' })).toEqual({ code: 'not_asked', note: null });
    expect(normalizeHandBack({ code: 'skipped' })).toEqual({ code: 'skipped', note: null });
    expect(isNoReasonCode('not_asked')).toBe(true);
    expect(isRealReason('not_asked')).toBe(false);
    expect(isRealReason('skipped')).toBe(false);
    expect(reasonForRebound({ reasonCode: 'not_asked' })).toBeNull();
    expect(reasonForRebound({ reasonCode: 'capacity' })).toMatchObject({ code: 'capacity' });
  });

  test('the assignment AI is never told a skipped / not-asked "reason"', () => {
    expect(buildHandBackReasonBlock({ code: 'not_asked', label: 'Not asked' })).toBe('');
    expect(buildHandBackReasonBlock({ code: 'skipped', label: 'No reason given' })).toBe('');
    expect(buildHandBackReasonBlock({ code: 'capacity', label: 'Capacity full' })).toMatch(/Capacity full/);
  });
});

describe('review round 1', () => {
  test('the admin check failing is a 503 (try again), not a 403', async () => {
    workspaceRepository.getAccessRole
      .mockResolvedValueOnce('admin') // the reviewer gate
      .mockRejectedValueOnce(new Error('connection reset')); // the admin check
    const res = await request(app).put('/api/hand-backs/settings').set('x-test-user', 'admin')
      .send({ mode: 'off', skipTechIds: [], showAdvancedTeam: true });
    expect(res.status).toBe(503);
    expect(settings.size).toBe(0);
  });
});