/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

// Review fix (perf Phase 1): the technician photo map must never carry real
// photos into demo-mode (scrubbed) responses, or demo photos into real ones.
const getMock = vi.hoisted(() => vi.fn());
vi.mock('axios', () => {
  const instance = () => ({
    get: getMock,
    post: vi.fn(),
    interceptors: { request: { use: vi.fn() }, response: { use: vi.fn() } },
    defaults: { headers: { common: {} } },
  });
  return { default: { create: instance, isCancel: () => false }, create: instance };
});

const { technicianPhotoMap, photoCacheMode, _resetTechnicianPhotoCache } = await import('./api');
const { setDemoMode } = await import('../utils/demoMode');

describe('technician photo cache and demo mode', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    _resetTechnicianPhotoCache();
    getMock.mockReset();
  });
  afterEach(() => setDemoMode(false));

  test('the cache key carries the demo state, seed and photo switch', () => {
    expect(photoCacheMode()).toBe('real');
    setDemoMode(true);
    expect(photoCacheMode()).toMatch(/^demo:\d+:photos$/);
    localStorage.setItem('tp_demoPhotosEnabled', 'false');
    expect(photoCacheMode()).toMatch(/^demo:\d+:nophotos$/);
  });

  test('turning demo mode on empties the map: the next merge uses a freshly fetched (scrubbed) map', async () => {
    getMock.mockResolvedValueOnce({ data: { technicians: [{ id: 5, name: 'Dana Field', photoUrl: 'real-photo' }] } });
    const real = await technicianPhotoMap();
    expect(real.get(5)).toBe('real-photo');
    await technicianPhotoMap();
    expect(getMock).toHaveBeenCalledTimes(1); // cached

    getMock.mockResolvedValueOnce({ data: { technicians: [{ id: 5, name: 'Fake Person', photoUrl: 'demo-avatar' }] } });
    setDemoMode(true);
    const demo = await technicianPhotoMap();
    expect(getMock).toHaveBeenCalledTimes(2);
    expect(demo.get(5)).toBe('demo-avatar');

    // And back: the real map is fetched again, never the demo one reused.
    getMock.mockResolvedValueOnce({ data: { technicians: [{ id: 5, name: 'Dana Field', photoUrl: 'real-photo' }] } });
    setDemoMode(false);
    expect((await technicianPhotoMap()).get(5)).toBe('real-photo');
    expect(getMock).toHaveBeenCalledTimes(3);
  });
});
