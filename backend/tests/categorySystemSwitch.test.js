import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/**
 * QA 12-01 #1 — the category system, per workspace.
 *  - app_settings `category_system_ws<id>` = { mode, changedBy, changedAt },
 *    loaded into memory (refresh + immediate on write); the synchronous gates
 *    read env OR setting 'modern'.
 *  - An env-listed workspace stays modern whatever the setting says
 *    (source 'env', locked); FreshService taxonomy write-back never follows it.
 *  - PUT /api/workspaces/:id/category-system: admins of THAT workspace only,
 *    other workspaces refused, non-admins 403; audited.
 *  - GET /api/assignment/config reports categorySystem { mode, source, canChange }.
 */

const settings = new Map(); // key -> value (string)
const ACCESS = {
  'admin.one@example.com': { 1: 'admin', 3: 'admin' },
  'casey.viewer@example.com': { 1: 'viewer' },
};

const prismaMock = {
  appSettings: {
    findMany: jest.fn(async ({ where }) => [...settings.entries()]
      .filter(([k]) => k.startsWith(where.key.startsWith))
      .map(([key, value]) => ({ key, value }))),
    findUnique: jest.fn(async ({ where }) => (settings.has(where.key) ? { key: where.key, value: settings.get(where.key) } : null)),
    upsert: jest.fn(async ({ where, create, update }) => {
      settings.set(where.key, settings.has(where.key) ? update.value : create.value);
      return { key: where.key };
    }),
  },
  workspace: {
    findUnique: jest.fn(async ({ where }) => ({ id: where.id, name: `Workspace ${where.id}` })),
  },
};
const recordAccessEvent = jest.fn().mockResolvedValue({});

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/accessAuditService.js', () => ({
  recordAccessEvent,
  listAccessEvents: jest.fn(),
  ACTIONS: { CATEGORY_SYSTEM_CHANGED: 'category_system_changed', DASHBOARD_VIEW_CHANGED: 'dashboard_view_changed' },
}));
jest.unstable_mockModule('../src/services/workspaceRepository.js', () => ({
  default: {
    getAccessRole: jest.fn(async (email, wsId) => ACCESS[String(email).toLowerCase()]?.[wsId] || null),
    getAll: jest.fn().mockResolvedValue([]),
    getMergedWorkspaces: jest.fn().mockResolvedValue([]),
  },
  mergeWorkspaceLists: () => [],
}));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({
  default: { get: jest.fn().mockResolvedValue(null), set: jest.fn(), getFreshServiceConfig: jest.fn() },
}));
jest.unstable_mockModule('../src/routes/auth.routes.js', () => ({ default: express.Router(), resolveUserAccess: jest.fn() }));
jest.unstable_mockModule('../src/services/availabilityService.js', () => ({ default: { initializeDefaultBusinessHours: jest.fn() } }));
jest.unstable_mockModule('../src/services/llmConfigService.js', () => ({ default: { initializeDefaultConfig: jest.fn() } }));
jest.unstable_mockModule('../src/services/noiseRuleService.js', () => ({ default: { seedDefaults: jest.fn() } }));
jest.unstable_mockModule('../src/services/scheduledSyncService.js', () => ({ default: { startForWorkspace: jest.fn() } }));
jest.unstable_mockModule('../src/integrations/freshservice.js', () => ({ createFreshServiceClient: jest.fn() }));
jest.unstable_mockModule('../src/services/azureAdService.js', () => ({ default: { isConfigured: () => false, searchUsers: jest.fn() } }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const flags = await import('../src/utils/workspaceFeatureFlags.js');
const svc = await import('../src/services/categorySystemSettingService.js');
const { default: workspaceRoutes } = await import('../src/routes/workspace.routes.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const USERS = {
  root: { email: 'root@example.com', role: 'admin' },
  admin: { email: 'admin.one@example.com', role: 'viewer', selectedWorkspaceId: 1 },
  casey: { email: 'casey.viewer@example.com', role: 'viewer', selectedWorkspaceId: 1 },
};
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  const who = USERS[req.headers['x-test-user']];
  req.session = who ? { user: { ...who } } : {};
  next();
});
app.use('/api/workspaces', workspaceRoutes);
app.use(errorHandler);
const put = (user, ws, mode, extra = {}) => request(app).put(`/api/workspaces/${ws}/category-system`).set('x-test-user', user).set(extra).send({ mode });

const ENV_KEYS = ['CANONICAL_CATEGORY_WORKSPACE_IDS', 'CATEGORY_ANALYTICS_WORKSPACE_IDS', 'FS_TAXONOMY_SYNC_WORKSPACE_IDS', 'SKILL_HIERARCHY_WORKSPACE_IDS'];
const savedEnv = {};
beforeAll(() => { for (const k of ENV_KEYS) savedEnv[k] = process.env[k]; });
afterAll(() => { for (const k of ENV_KEYS) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; } });

beforeEach(() => {
  settings.clear();
  svc._resetCategorySystemSettings();
  jest.clearAllMocks();
  process.env.CANONICAL_CATEGORY_WORKSPACE_IDS = '1';
  process.env.CATEGORY_ANALYTICS_WORKSPACE_IDS = '5';
  process.env.FS_TAXONOMY_SYNC_WORKSPACE_IDS = '1';
});

describe('the gates: env OR setting', () => {
  test('setting modern turns a workspace on for canonical + analytics, never for FS taxonomy sync', () => {
    expect(flags.isCanonicalCategoryWorkspace(10)).toBe(false);
    expect(flags.isCategoryAnalyticsWorkspace(10)).toBe(false);
    flags.setCategorySystemMode(10, 'modern');
    expect(flags.isCanonicalCategoryWorkspace(10)).toBe(true);
    expect(flags.isCategoryAnalyticsWorkspace(10)).toBe(true);
    expect(flags.isFsTaxonomySyncWorkspace(10)).toBe(false);
    expect(flags.categorySystemStatus(10)).toEqual({ mode: 'modern', source: 'setting' });
    flags.setCategorySystemMode(10, 'legacy');
    expect(flags.isCanonicalCategoryWorkspace(10)).toBe(false);
    expect(flags.categorySystemStatus(10)).toEqual({ mode: 'legacy', source: 'setting' });
  });

  test('no setting: legacy by default', () => {
    expect(flags.categorySystemStatus(10)).toEqual({ mode: 'legacy', source: 'default' });
  });

  test('env-listed stays on whatever the setting says, reported as source env', () => {
    flags.setCategorySystemMode(1, 'legacy');
    expect(flags.isCanonicalCategoryWorkspace(1)).toBe(true);
    expect(flags.categorySystemStatus(1)).toEqual({ mode: 'modern', source: 'env' });
  });

  test('only the canonical env list locks: an analytics-only workspace reports its setting and can be switched', () => {
    expect(flags.isCategoryAnalyticsWorkspace(5)).toBe(true); // the env analytics list still counts for analytics
    expect(flags.categorySystemStatus(5)).toEqual({ mode: 'legacy', source: 'default' });
    flags.setCategorySystemMode(5, 'modern');
    expect(flags.categorySystemStatus(5)).toEqual({ mode: 'modern', source: 'setting' });
    expect(flags.isCanonicalCategoryWorkspace(5)).toBe(true); // modern also makes it canonical
    flags.setCategorySystemMode(5, 'legacy');
    expect(flags.isCanonicalCategoryWorkspace(5)).toBe(false);
    expect(flags.isCategoryAnalyticsWorkspace(5)).toBe(true);
  });
});

describe('the in-memory map', () => {
  test('refresh loads every stored row; a bad row is ignored; later changes arrive on the next refresh', async () => {
    settings.set('category_system_ws10', JSON.stringify({ mode: 'modern', changedBy: 'a@example.com', changedAt: '2025-03-01T00:00:00.000Z' }));
    settings.set('category_system_ws11', 'not json');
    settings.set('category_system_ws12', JSON.stringify({ mode: 'sideways' }));
    expect(await svc.refreshCategorySystemSettings()).toBe(1);
    expect(flags.isCanonicalCategoryWorkspace(10)).toBe(true);
    expect(flags.categorySystemSettingMode(11)).toBeNull();
    expect(flags.categorySystemSettingMode(12)).toBeNull();
    // Another instance switched it off; this one sees it on the next refresh.
    settings.set('category_system_ws10', JSON.stringify({ mode: 'legacy' }));
    expect(flags.isCanonicalCategoryWorkspace(10)).toBe(true);
    await svc.refreshCategorySystemSettings();
    expect(flags.isCanonicalCategoryWorkspace(10)).toBe(false);
  });

  test('a failed refresh keeps what the map holds', async () => {
    flags.setCategorySystemMode(10, 'modern');
    prismaMock.appSettings.findMany.mockRejectedValueOnce(new Error('db down'));
    expect(await svc.refreshCategorySystemSettings()).toBeNull();
    expect(flags.isCanonicalCategoryWorkspace(10)).toBe(true);
  });

  test('prime loads once and keeps a 5-minute refresh timer', async () => {
    jest.useFakeTimers();
    try {
      settings.set('category_system_ws10', JSON.stringify({ mode: 'modern' }));
      await svc.primeCategorySystemSettings();
      await svc.primeCategorySystemSettings();
      expect(prismaMock.appSettings.findMany).toHaveBeenCalledTimes(1);
      expect(flags.isCanonicalCategoryWorkspace(10)).toBe(true);
      settings.set('category_system_ws10', JSON.stringify({ mode: 'legacy' }));
      await jest.advanceTimersByTimeAsync(svc.CATEGORY_SYSTEM_REFRESH_MS);
      expect(prismaMock.appSettings.findMany).toHaveBeenCalledTimes(2);
      expect(flags.isCanonicalCategoryWorkspace(10)).toBe(false);
    } finally {
      svc._resetCategorySystemSettings();
      jest.useRealTimers();
    }
  });

  test('a write stores the record and updates the map at once', async () => {
    const rec = await svc.writeCategorySystemMode(10, 'modern', { changedBy: 'a@example.com', now: new Date('2025-03-01T00:00:00Z') });
    expect(rec).toEqual({ mode: 'modern', changedBy: 'a@example.com', changedAt: '2025-03-01T00:00:00.000Z' });
    expect(JSON.parse(settings.get('category_system_ws10'))).toEqual(rec);
    expect(flags.isCanonicalCategoryWorkspace(10)).toBe(true);
    await expect(svc.writeCategorySystemMode(10, 'sideways')).rejects.toThrow();
  });

  test('a refresh that started before a write never overwrites the newer value', async () => {
    settings.set('category_system_ws10', JSON.stringify({ mode: 'legacy' }));
    let release;
    prismaMock.appSettings.findMany.mockImplementationOnce(() => new Promise((resolve) => {
      // The read returns the OLD rows, after the write below has landed.
      const stale = [{ key: 'category_system_ws10', value: JSON.stringify({ mode: 'legacy' }) }];
      release = () => resolve(stale);
    }));
    const refreshing = svc.refreshCategorySystemSettings();
    await svc.writeCategorySystemMode(10, 'modern', { changedBy: 'a@example.com' });
    release();
    await refreshing;
    expect(flags.categorySystemSettingMode(10)).toBe('modern');
    // A refresh that starts after the write reads the stored value as usual.
    await svc.refreshCategorySystemSettings();
    expect(flags.categorySystemSettingMode(10)).toBe('modern');
  });
});

describe('PUT /api/workspaces/:id/category-system', () => {
  test('a workspace admin switches their workspace; it is stored, live at once, and audited', async () => {
    const res = await put('admin', 3, 'modern', { 'x-workspace-id': '3' });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ mode: 'modern', source: 'setting', canChange: true, changedBy: 'admin.one@example.com' });
    expect(JSON.parse(settings.get('category_system_ws3'))).toMatchObject({ mode: 'modern', changedBy: 'admin.one@example.com' });
    expect(flags.isCanonicalCategoryWorkspace(3)).toBe(true);
    expect(flags.isFsTaxonomySyncWorkspace(3)).toBe(false);
    expect(recordAccessEvent).toHaveBeenCalledWith(expect.objectContaining({
      workspaceId: 3, actorEmail: 'admin.one@example.com', action: 'category_system_changed', oldValue: 'legacy', newValue: 'modern',
    }));
  });

  test('another workspace\'s id is refused (workspace_mismatch), and so is one they do not administer', async () => {
    let res = await put('admin', 3, 'modern'); // scoped to ws1 by session
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('workspace_mismatch');
    res = await put('admin', 2, 'modern', { 'x-workspace-id': '2' });
    expect(res.status).toBe(403);
    expect(settings.size).toBe(0);
  });

  test('a non-admin member gets 403 and nothing is stored', async () => {
    const res = await put('casey', 1, 'legacy');
    expect(res.status).toBe(403);
    expect(settings.size).toBe(0);
    expect(recordAccessEvent).not.toHaveBeenCalled();
  });

  test('an env-listed workspace is locked (409) — even for a super admin', async () => {
    const res = await put('root', 1, 'legacy');
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('category_system_locked');
    expect(res.body.data).toEqual({ mode: 'modern', source: 'env', canChange: false });
    expect(settings.size).toBe(0);
  });

  test('an analytics-only workspace is not locked: its admin can switch it', async () => {
    const res = await put('root', 5, 'modern');
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ mode: 'modern', source: 'setting', canChange: true });
  });

  test('a bad mode is a 400; a super admin may switch any workspace', async () => {
    expect((await put('admin', 3, 'sideways', { 'x-workspace-id': '3' })).status).toBe(400);
    expect((await put('root', 7, 'modern')).status).toBe(200);
    expect(flags.isCanonicalCategoryWorkspace(7)).toBe(true);
  });
});
