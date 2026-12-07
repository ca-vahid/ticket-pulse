/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// Perf Phase 2C: the dashboard (daily / weekly / monthly), Timeline Explorer,
// the technician picker list and the agent map stopped embedding ~11 KB photo
// data URLs per person. The client merges them back from the one cached
// /tickets/meta/photos map, so every avatar keeps reading `photoUrl`.
const getMock = vi.hoisted(() => vi.fn());
vi.mock('axios', () => {
  const instance = () => ({
    get: getMock,
    post: vi.fn(),
    patch: vi.fn(),
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
    defaults: { headers: { common: {} } },
  });
  return { default: { create: instance, isCancel: () => false }, create: instance };
});

const {
  dashboardAPI, visualsAPI, mergePeoplePhotos, mergeTimelinePhotos, withPhotosFromMap, technicianPhotoMap, _resetTechnicianPhotoCache,
} = await import('./api');
const { setDemoMode, maybeScrub, isDemoMode } = await import('../utils/demoMode');

const REAL_PHOTO = 'data:image/png;base64,REALPHOTO';
const photos = new Map([[5, REAL_PHOTO], [9, 'data:image/png;base64,LEE']]);

// The axios instance is mocked, so emulate the response interceptor (scrub in
// demo mode) the real client applies to every body.
function routeGets(byUrl) {
  getMock.mockImplementation(async (url) => {
    const body = byUrl[url];
    if (!body) throw new Error(`unexpected GET ${url}`);
    return maybeScrub(structuredClone(body), isDemoMode());
  });
}

const PHOTO_MAP = { success: true, data: { technicians: [{ id: 5, name: 'Dana Field', photoUrl: REAL_PHOTO }] } };
const dashboardBody = { success: true, data: { technicians: [{ id: 5, name: 'Dana Field', tickets: [] }, { id: 6, name: 'No Photo', tickets: [] }], statistics: {} } };

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  _resetTechnicianPhotoCache();
  getMock.mockReset();
});
afterEach(() => setDemoMode(false));

describe('mergePeoplePhotos', () => {
  test('fills photoUrl by id, leaves people without one (initials) and the input alone', () => {
    const res = { success: true, data: { technicians: [{ id: 5, name: 'Dana' }, { id: 6, name: 'No Photo' }], statistics: { open: 3 } } };
    const out = mergePeoplePhotos(res, photos);
    expect(out.data.technicians[0].photoUrl).toBe(REAL_PHOTO);
    expect(out.data.technicians[1]).not.toHaveProperty('photoUrl');
    expect(out.data.statistics).toBe(res.data.statistics);
    expect(res.data.technicians[0]).not.toHaveProperty('photoUrl');
  });

  test('the agent map uses `agents`; an empty map or odd shape returns the response as is', () => {
    expect(mergePeoplePhotos({ data: { agents: [{ id: 9 }] } }, photos, 'agents').data.agents[0].photoUrl).toBe('data:image/png;base64,LEE');
    const res = { data: { technicians: [{ id: 5 }] } };
    expect(mergePeoplePhotos(res, new Map())).toBe(res);
    expect(mergePeoplePhotos({ data: {} }, photos)).toEqual({ data: {} });
  });
});

describe('mergeTimelinePhotos', () => {
  test('fills the technicians and every ownership episode by techId', () => {
    const res = {
      data: {
        technicians: [{
          id: 5,
          name: 'Dana',
          avoidance: {
            days: [{
              date: '2026-12-01',
              tickets: [{ id: 1, assignmentEpisodes: [{ techId: 9, techName: 'Lee' }, { techId: 7, techName: 'Gone' }] }],
              extendedTickets: [{ id: 2, assignmentEpisodes: [{ techId: 5, techName: 'Dana' }] }],
            }],
          },
        }],
        periodType: 'daily',
      },
    };
    const out = mergeTimelinePhotos(res, photos);
    const day = out.data.technicians[0].avoidance.days[0];
    expect(out.data.technicians[0].photoUrl).toBe(REAL_PHOTO);
    expect(day.tickets[0].assignmentEpisodes[0].techPhotoUrl).toBe('data:image/png;base64,LEE');
    expect(day.tickets[0].assignmentEpisodes[1]).not.toHaveProperty('techPhotoUrl');
    expect(day.extendedTickets[0].assignmentEpisodes[0].techPhotoUrl).toBe(REAL_PHOTO);
    expect(out.data.periodType).toBe('daily');
  });
});

describe('dashboard and agent-map requests merge the shared photo map', () => {
  test('the dashboard never waits for photos: rows first, map fetched in the background, merged once cached', async () => {
    let releasePhotos;
    getMock.mockImplementation(async (url) => {
      if (url === '/tickets/meta/photos') {
        await new Promise((r) => { releasePhotos = r; });
        return structuredClone(PHOTO_MAP);
      }
      return structuredClone(dashboardBody);
    });
    const first = await dashboardAPI.getDashboard('America/Vancouver');
    expect(first.data.technicians[0].photoUrl).toBeUndefined(); // rows came back while photos were still in flight
    expect(getMock.mock.calls.filter(([url]) => url === '/tickets/meta/photos')).toHaveLength(1);

    releasePhotos();
    await technicianPhotoMap();
    const weekly = await dashboardAPI.getWeeklyDashboard('2026-11-30');
    const monthly = await dashboardAPI.getMonthlyDashboard('2026-12-01');
    expect(weekly.data.technicians[0].photoUrl).toBe(REAL_PHOTO);
    expect(monthly.data.technicians[0].photoUrl).toBe(REAL_PHOTO);
    expect(getMock.mock.calls.filter(([url]) => url === '/tickets/meta/photos')).toHaveLength(1);
  });

  test('the photo request carries the workspace in its URL (per-workspace browser cache)', async () => {
    routeGets({ '/tickets/meta/photos': PHOTO_MAP });
    await technicianPhotoMap();
    const call = getMock.mock.calls.find(([url]) => url === '/tickets/meta/photos');
    expect(call[1]).toEqual({ params: { ws: undefined } });
  });

  test('withPhotosFromMap fills rows at render time and keeps the same object for the same inputs', () => {
    const rows = [{ id: 5, name: 'Dana' }, { id: 6, name: 'No Photo' }];
    const out = withPhotosFromMap(rows, photos);
    expect(out[0].photoUrl).toBe(REAL_PHOTO);
    expect(out[1]).toBe(rows[1]);
    expect(withPhotosFromMap(rows, photos)).toBe(out);
    expect(withPhotosFromMap(rows, new Map())).toBe(rows);
  });

  test('the agent map list gets photos under `agents`', async () => {
    routeGets({
      '/tickets/meta/photos': PHOTO_MAP,
      '/visuals/agents': { success: true, data: { agents: [{ id: 5, name: 'Dana Field' }] } },
    });
    const res = await visualsAPI.getAgents();
    expect(res.data.agents[0].photoUrl).toBe(REAL_PHOTO);
  });

  test('a failing photo map never fails the dashboard: rows come back with initials', async () => {
    getMock.mockImplementation(async (url) => {
      if (url === '/tickets/meta/photos') throw new Error('offline');
      return structuredClone(dashboardBody);
    });
    const res = await dashboardAPI.getDashboard('America/Vancouver');
    expect(res.data.technicians.map((t) => t.photoUrl)).toEqual([undefined, undefined]);
  });

  test('demo mode: the real photo never reaches a scrubbed dashboard', async () => {
    routeGets({ '/tickets/meta/photos': PHOTO_MAP, '/dashboard': dashboardBody });
    await technicianPhotoMap(); // real map cached
    const real = await dashboardAPI.getDashboard('America/Vancouver');
    expect(real.data.technicians[0].photoUrl).toBe(REAL_PHOTO);

    setDemoMode(true);
    const demo = await dashboardAPI.getDashboard('America/Vancouver');
    // The real map is never reused under the demo key; a scrubbed one is fetched.
    expect(demo.data.technicians[0].name).not.toBe('Dana Field');
    expect(JSON.stringify(demo)).not.toContain('REALPHOTO');
    const demoMap = await technicianPhotoMap();
    expect(getMock.mock.calls.filter(([url]) => url === '/tickets/meta/photos')).toHaveLength(2);
    expect([...demoMap.values()]).not.toContain(REAL_PHOTO);
  });
});
