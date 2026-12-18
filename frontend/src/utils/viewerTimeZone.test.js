/** @vitest-environment jsdom */
import { describe, expect, test, vi } from 'vitest';

// The shared refresh asks the server through the API module.
vi.mock('../services/api', () => ({ ticketsAPI: { myTimeZone: vi.fn(async () => ({ success: true, data: null })) } }));
import { resolveViewerZone, searchZones, sourceWords, zoneOffsetLabel } from './viewerTimeZone';
import { ticketZones } from '../components/tickets/TicketTime';

// QA 12-17 #1 — the zone ticket times read in follows the person.
describe('resolveViewerZone', () => {
  test('their own choice wins (even Vancouver over a different browser)', () => {
    expect(resolveViewerZone({ viewerTime: { zone: 'America/Vancouver', source: 'preference' }, browser: 'America/Toronto' }))
      .toEqual({ zone: 'America/Vancouver', source: 'preference', place: null });
  });

  test('a Vacation Pulse trip wins over the profile and the browser', () => {
    const out = resolveViewerZone({ viewerTime: { zone: 'America/Halifax', source: 'trip', place: 'Halifax', profileZone: 'America/Toronto' }, browser: 'America/Edmonton' });
    expect(out).toEqual({ zone: 'America/Halifax', source: 'trip', place: 'Halifax' });
    expect(sourceWords(out)).toBe('from your Vacation Pulse trip to Halifax');
  });

  test('profile: used as is unless it is the Vancouver default and the browser differs', () => {
    expect(resolveViewerZone({ viewerTime: { source: 'profile', zone: 'America/Toronto', profileZone: 'America/Toronto' }, browser: 'America/Edmonton' }))
      .toMatchObject({ zone: 'America/Toronto', source: 'profile' });
    expect(resolveViewerZone({ viewerTime: { source: 'profile', zone: 'America/Vancouver', profileZone: 'America/Vancouver' }, browser: 'America/Edmonton' }))
      .toMatchObject({ zone: 'America/Edmonton', source: 'browser' });
  });

  test('BC: a Los Angeles browser beside a Vancouver profile stays Vancouver (BC is UTC−7 all year)', () => {
    expect(resolveViewerZone({ viewerTime: { source: 'profile', zone: 'America/Vancouver', profileZone: 'America/Vancouver' }, browser: 'America/Los_Angeles' }))
      .toMatchObject({ zone: 'America/Vancouver', source: 'profile' });
    expect(ticketZones({ profileZone: 'America/Vancouver', workspaceZone: 'America/Vancouver' }).viewerZone).not.toBe('America/Los_Angeles');
  });

  test('nothing on the server → this computer; nothing at all → Pacific', () => {
    expect(resolveViewerZone({ viewerTime: { source: 'browser', zone: null, profileZone: null }, browser: 'Europe/London' }))
      .toMatchObject({ zone: 'Europe/London', source: 'browser' });
    expect(sourceWords({ source: 'browser' })).toBe('this computer');
    expect(resolveViewerZone({ viewerTime: null, profileZone: null, browser: null })).toMatchObject({ zone: 'America/Vancouver', source: 'default' });
  });

  test('ticketZones feeds the existing helper; the workspace zone stays for the tooltip', () => {
    const zones = ticketZones({ profileZone: 'America/Vancouver', viewerTime: { zone: 'America/Halifax', source: 'trip', place: 'Halifax' }, workspaceZone: 'America/Vancouver' });
    expect(zones).toEqual({ viewerZone: 'America/Halifax', workspaceZone: 'America/Vancouver' });
    // without the server's answer: today's rule
    expect(ticketZones({ profileZone: 'America/Halifax', workspaceZone: 'America/Vancouver' }).viewerZone).toBe('America/Halifax');
    // before meta: the workspace zone (no flash)
    expect(ticketZones({ viewerTime: { zone: 'America/Halifax', source: 'trip' }, workspaceZone: 'America/Vancouver', ready: false }).viewerZone).toBe('America/Vancouver');
  });
});

describe('the shared answer expires after an hour', () => {
  test('a published answer is used for an hour, then the page falls back to its own (and refreshes)', async () => {
    const { publishViewerTime, useViewerTime, _resetViewerTimeForTests, VIEWER_TIME_TTL_MS } = await import('./viewerTimeZone');
    const { renderHook } = await import('@testing-library/react');
    _resetViewerTimeForTests();
    const trip = { zone: 'America/Halifax', source: 'trip', place: 'Halifax' };
    const fromMeta = { zone: 'America/Toronto', source: 'profile', profileZone: 'America/Toronto' };
    publishViewerTime(trip);
    expect(renderHook(() => useViewerTime(fromMeta)).result.current).toBe(trip);
    publishViewerTime(trip, Date.now() - VIEWER_TIME_TTL_MS - 1);
    expect(renderHook(() => useViewerTime(fromMeta)).result.current).toBe(fromMeta);
    _resetViewerTimeForTests();
  });
});

describe('one shared hourly refresh (review round 2)', () => {
  test('one timer however many screens listen; gone when the last one leaves', async () => {
    const { useViewerTime, _sharedRefreshStateForTests } = await import('./viewerTimeZone');
    const { renderHook, cleanup } = await import('@testing-library/react');
    cleanup(); // hooks left mounted by earlier tests
    const setSpy = vi.spyOn(window, 'setInterval');
    const a = renderHook(() => useViewerTime(null));
    const b = renderHook(() => useViewerTime(null));
    const c = renderHook(() => useViewerTime(null));
    expect(_sharedRefreshStateForTests()).toEqual({ timer: true, listeners: 3 });
    expect(setSpy.mock.calls.filter(([, ms]) => ms === 60 * 60 * 1000)).toHaveLength(1);
    a.unmount(); b.unmount(); c.unmount();
    expect(_sharedRefreshStateForTests()).toEqual({ timer: false, listeners: 0 });
    setSpy.mockRestore();
  });

  test('a refresh already in flight is shared, not repeated', async () => {
    const { refreshViewerTime, _resetViewerTimeForTests } = await import('./viewerTimeZone');
    _resetViewerTimeForTests();
    const first = refreshViewerTime();
    const second = refreshViewerTime();
    expect(second).toBe(first);
    await first;
  });
});

describe('ticketDates.viewerTimeZone keeps the BC rule too', () => {
  test('Vancouver profile + Los Angeles browser → Vancouver; + Edmonton browser → Edmonton', async () => {
    const { viewerTimeZone } = await import('./ticketDates');
    expect(viewerTimeZone('America/Vancouver', 'America/Los_Angeles')).toBe('America/Vancouver');
    expect(viewerTimeZone('America/Vancouver', 'America/Edmonton')).toBe('America/Edmonton');
  });
});

describe('picker list', () => {
  test('the common cities are there, grouped by region', () => {
    const all = searchZones('').flatMap((g) => g.zones.map((z) => z.zone));
    for (const zone of ['America/Vancouver', 'America/Edmonton', 'America/Toronto', 'America/Halifax', 'America/St_Johns', 'America/Santiago', 'Australia/Sydney', 'Europe/London']) {
      expect(all).toContain(zone);
    }
  });

  test('search finds a city by name, accents and case aside', () => {
    expect(searchZones('calgary').flatMap((g) => g.zones.map((z) => z.zone))).toEqual(['America/Edmonton']);
    expect(searchZones("st. john's").flatMap((g) => g.zones.map((z) => z.zone))).toContain('America/St_Johns');
    expect(searchZones('montreal').flatMap((g) => g.zones.map((z) => z.zone))).toContain('America/Toronto');
  });

  test('offset labels read like UTC−8 / UTC+5:30', () => {
    const at = new Date('2026-12-17T12:00:00Z');
    // Los Angeles, not Vancouver: BC is permanent UTC−7 from 1 Nov 2026 (tz 2026e),
    // but older ICU data still reads Vancouver as UTC−8 in December.
    expect(zoneOffsetLabel('America/Los_Angeles', at)).toBe('UTC−8');
    expect(zoneOffsetLabel('Asia/Kolkata', at)).toBe('UTC+5:30');
    expect(zoneOffsetLabel('UTC', at)).toBe('UTC');
  });
});
