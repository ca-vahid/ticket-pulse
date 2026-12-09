import { jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';

/** Search results page, task 3: per-workspace search area settings. */

const prismaMock = {
  ticketTask: { findMany: jest.fn(), count: jest.fn() },
  technician: { findMany: jest.fn(), count: jest.fn(), findFirst: jest.fn() },
  requester: { findMany: jest.fn() },
  workspace: { findMany: jest.fn() },
  $queryRaw: jest.fn(),
};
const settingsGet = jest.fn();
const settingsSet = jest.fn();
const getAccessRoleMock = jest.fn();
const listTicketsMock = jest.fn();

jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: prismaMock }));
jest.unstable_mockModule('../src/services/settingsRepository.js', () => ({ default: { get: settingsGet, set: settingsSet } }));
jest.unstable_mockModule('../src/services/workspaceRepository.js', () => ({ default: { getAccessRole: getAccessRoleMock } }));
jest.unstable_mockModule('../src/services/ticketService.js', () => ({ default: { listTickets: listTicketsMock } }));
jest.unstable_mockModule('../src/services/statusService.js', () => ({ default: { statusNamesForBase: jest.fn(async () => ['Open']) } }));
jest.unstable_mockModule('../src/services/semanticSearchService.js', () => ({ similarTickets: jest.fn(async () => ({ rows: [], total: 0 })) }));
jest.unstable_mockModule('../src/utils/logger.js', () => ({
  default: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

const { getSearchSettings, setSearchSettings, _resetSearchSettingsCache } = await import('../src/services/searchSettingsService.js');
const { default: globalSearchService, _resetSearchCaches } = await import('../src/services/globalSearchService.js');
const { default: searchRoutes } = await import('../src/routes/search.routes.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const stored = (obj) => JSON.stringify(obj);

function makeApp(user) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.session = { user }; next(); });
  app.use('/api/search', searchRoutes);
  app.use(errorHandler);
  return app;
}

beforeEach(() => {
  jest.resetAllMocks();
  _resetSearchCaches();
  _resetSearchSettingsCache();
  settingsGet.mockResolvedValue(null);
  settingsSet.mockResolvedValue({});
  getAccessRoleMock.mockResolvedValue('reviewer');
  prismaMock.technician.findFirst.mockResolvedValue(null);
  prismaMock.ticketTask.findMany.mockResolvedValue([]);
  prismaMock.ticketTask.count.mockResolvedValue(0);
  prismaMock.technician.findMany.mockResolvedValue([]);
  prismaMock.technician.count.mockResolvedValue(0);
  prismaMock.requester.findMany.mockResolvedValue([]);
  prismaMock.workspace.findMany.mockResolvedValue([{ id: 1, name: 'IT' }, { id: 2, name: 'AP' }]);
  prismaMock.$queryRaw.mockResolvedValue([]);
  listTicketsMock.mockResolvedValue({ items: [], total: 0 });
});

describe('search settings', () => {
  test('defaults when no row', async () => {
    const s = await getSearchSettings(1);
    expect(s.defaultHistory).toBe('recent');
    expect(Object.values(s.areas).every((v) => v === true)).toBe(true);
    expect(Object.keys(s.areas)).toEqual(['conversations', 'similar', 'knowledge', 'pages', 'requesters', 'agents', 'tasks', 'departments']);
  });

  test('a failing read falls back to defaults', async () => {
    settingsGet.mockRejectedValue(new Error('db down'));
    const s = await getSearchSettings(1);
    expect(s.areas.tasks).toBe(true);
  });

  test('tickets cannot be disabled and unknown keys are dropped', async () => {
    const saved = await setSearchSettings(1, { areas: { tickets: false, tasks: false, bogus: true }, defaultHistory: 'all' }, 'alex@example.com');
    expect(saved.areas.tickets).toBeUndefined();
    expect(saved.areas.bogus).toBeUndefined();
    expect(saved.areas.tasks).toBe(false);
    expect(saved.defaultHistory).toBe('all');
    expect(settingsSet.mock.calls[0][0]).toBe('search_settings_ws1');
    expect(JSON.parse(settingsSet.mock.calls[0][1]).areas.tickets).toBeUndefined();
  });

  test('a failed read makes the save fail and writes nothing', async () => {
    settingsGet.mockRejectedValue(new Error('db down'));
    await expect(setSearchSettings(1, { areas: { tasks: false } }, 'alex@example.com')).rejects.toThrow();
    expect(settingsSet).not.toHaveBeenCalled();
  });

  test('only real booleans are coerced and the cache is not shared', async () => {
    const saved = await setSearchSettings(1, { areas: { tasks: 'false', agents: false } }, 'alex@example.com');
    expect(saved.areas.tasks).toBe(true);
    expect(saved.areas.agents).toBe(false);
    const a = await getSearchSettings(1);
    a.areas.tasks = false;
    expect((await getSearchSettings(1)).areas.tasks).toBe(true);
  });

  test('set clears the cache', async () => {
    await getSearchSettings(1);
    settingsGet.mockResolvedValue(stored({ areas: { tasks: false } }));
    await setSearchSettings(1, { areas: { tasks: false } }, 'alex@example.com');
    expect((await getSearchSettings(1)).areas.tasks).toBe(false);
  });
});

describe('PUT /api/search/settings', () => {
  test('requires workspace admin (reviewer gets 403)', async () => {
    const res = await request(makeApp({ email: 'priya@example.com', role: 'coordinator' }))
      .put('/api/search/settings').set('x-workspace-id', '1').send({ areas: { tasks: false } });
    expect(res.status).toBe(403);
    expect(settingsSet).not.toHaveBeenCalled();
  });

  test('workspace admin and global admin may save', async () => {
    getAccessRoleMock.mockResolvedValue('admin');
    let res = await request(makeApp({ email: 'sam@example.com', role: 'coordinator' }))
      .put('/api/search/settings').set('x-workspace-id', '1').send({ areas: { tasks: false } });
    expect(res.status).toBe(200);
    expect(res.body.data.areas.tasks).toBe(false);
    getAccessRoleMock.mockResolvedValue('reviewer');
    res = await request(makeApp({ email: 'dana@example.com', role: 'admin' }))
      .put('/api/search/settings').set('x-workspace-id', '1').send({ defaultHistory: 'all' });
    expect(res.status).toBe(200);
  });

  test('members can read', async () => {
    const res = await request(makeApp({ email: 'priya@example.com', role: 'coordinator' }))
      .get('/api/search/settings').set('x-workspace-id', '1');
    expect(res.status).toBe(200);
    expect(res.body.data.defaultHistory).toBe('recent');
  });
});

describe('search() honours settings', () => {
  test('disabled section is never run', async () => {
    settingsGet.mockResolvedValue(stored({ areas: { conversations: false } }));
    const spy = jest.spyOn(globalSearchService, '_conversations');
    const res = await globalSearchService.search(1, { q: 'vpn error', types: 'tickets,conversations' });
    expect(spy).not.toHaveBeenCalled();
    expect(res.disabled).toEqual(['conversations']);
    expect(res.sections.conversations).toBeUndefined();
    expect(res.sections.tickets).toEqual([]);
    spy.mockRestore();
  });

  test('current workspace off but another on under scope All: section stays, other rows only', async () => {
    settingsGet.mockImplementation(async (key) => (key === 'search_settings_ws1' ? stored({ areas: { tasks: false } }) : null));
    const spy = jest.spyOn(globalSearchService, '_tasks').mockImplementation(async (ws) => ({ rows: [{ id: ws * 10, rank: 1 }], total: 2 }));
    const res = await globalSearchService.search(1, { q: 'vpn', types: 'tasks', workspaceIds: [1, 2] });
    expect(spy.mock.calls.map((c) => c[0])).toEqual([2]);
    expect(res.sections.tasks.map((r) => r.workspaceId)).toEqual([2]);
    expect(res.disabled).toEqual([]);
    spy.mockRestore();
  });

  test('cross-workspace exclusion drops that workspace\'s rows', async () => {
    settingsGet.mockImplementation(async (key) => (key === 'search_settings_ws2' ? stored({ areas: { tasks: false } }) : null));
    const spy = jest.spyOn(globalSearchService, '_tasks').mockImplementation(async (ws) => ({ rows: [{ id: ws * 10, rank: 1 }], total: 3 }));
    const res = await globalSearchService.search(1, { q: 'vpn', types: 'tasks', workspaceIds: [1, 2] });
    expect(spy.mock.calls.map((c) => c[0])).toEqual([1]);
    expect(res.sections.tasks.map((r) => r.workspaceId)).toEqual([1]);
    expect(res.totals.tasks).toBe(3);
    expect(res.disabled).toEqual([]);
    spy.mockRestore();
  });
});
