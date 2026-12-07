/** @vitest-environment jsdom */
import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { MemoryRouter } from 'react-router-dom';

/**
 * Analytics fetching (Dec 2026 perf work): the page asks only for the open
 * tab's dataset, keeps a per-tab cache, aborts in-flight requests when the
 * tab changes or the page unmounts, and no longer warms other ranges in the
 * background. All data invented.
 */

vi.mock('highcharts', () => ({ default: {} }));
vi.mock('highcharts/highcharts-more', () => ({}));
vi.mock('highcharts/modules/treemap', () => ({}));
vi.mock('highcharts/modules/heatmap', () => ({}));
vi.mock('highcharts/modules/sankey', () => ({}));
vi.mock('highcharts/modules/accessibility', () => ({}));
vi.mock('highcharts-react-official', () => ({ default: () => null }));
const xlsxLog = vi.hoisted(() => ({ sheets: [], writes: 0 }));
vi.mock('xlsx', () => ({
  utils: {
    book_new: () => ({}),
    json_to_sheet: (rows) => rows,
    book_append_sheet: (_wb, rows, name) => { xlsxLog.sheets.push({ name, rows }); },
  },
  writeFile: () => { xlsxLog.writes += 1; },
}));

// Legacy-workspace categories payload (renders the Categories tab).
const CATEGORIES_FIXTURE = {
  metadata: { categoryMode: 'legacy', range: { start: '2026-08-01', end: '2026-08-31', timezone: 'America/Vancouver' } },
  summary: { totalCreated: 12, open: 3, overdue: 0, reviewNeeded: 0, automationFailures: 0, automationRuns: 0 },
  rows: [],
  hierarchy: [],
  trend: [{ period: '2026-08-03', name: 'Invoices', count: 4 }],
  pressure: [],
  agents: [],
};

const TEAM_FIXTURE = {
  metadata: { range: { start: '2026-08-01', end: '2026-08-31', timezone: 'America/Vancouver' } },
  summary: { activeTechnicians: 2, rangeBusinessDays: 21, totalAssigned: 30 },
  technicians: [
    { technicianId: 1, name: 'Alex Example', assigned: 18, closed: 12, closeRatePct: 66.7, openNow: 3, pendingNow: 1, selfPicked: 6, coordinatorAssigned: 8, appAssigned: 4, availableDays: 20, assignedPerAvailableDay: 0.9, leaveDays: 1, wfhDays: 0, leaveTypes: [], csatAverage: null, csatCount: 0 },
    { technicianId: 2, name: 'Blair Sample', assigned: 12, closed: 9, closeRatePct: 75, openNow: 2, pendingNow: 0, selfPicked: 2, coordinatorAssigned: 6, appAssigned: 4, availableDays: 21, assignedPerAvailableDay: 0.6, leaveDays: 0, wfhDays: 0, leaveTypes: [], csatAverage: 4, csatCount: 3 },
  ],
  timeline: [],
  notes: [],
};

let teamImpl = () => Promise.resolve({ data: TEAM_FIXTURE });

vi.mock('../services/api', () => ({
  analyticsAPI: {
    getOverview: vi.fn(() => Promise.resolve({ data: {} })),
    getDemandFlow: vi.fn(() => Promise.resolve({ data: {} })),
    getCategoryIntelligence: vi.fn(() => Promise.resolve({ data: CATEGORIES_FIXTURE })),
    getTeamBalance: vi.fn((...args) => teamImpl(...args)),
    getQuality: vi.fn(() => Promise.resolve({ data: {} })),
    getAutomationOps: vi.fn(() => Promise.resolve({ data: {} })),
    getInsights: vi.fn(() => Promise.resolve({ data: {} })),
    getCategories: vi.fn(() => Promise.resolve({ data: null })),
  },
  getGlobalExcludeNoise: vi.fn(() => false),
  setGlobalExcludeNoise: vi.fn(),
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ currentWorkspace: { id: 2, name: 'Accounting', slug: 'accounting' } }),
}));
vi.mock('../components/AppShell', () => ({ default: ({ children, extraActions }) => <div>{extraActions}{children}</div> }));
vi.mock('../components/analytics/AnalyticsReports', () => ({ default: () => <div>Reports surface</div> }));
vi.mock('../components/CategoryFilter', () => ({ default: () => null }));
vi.mock('../components/CanonicalCategoryFilter', () => ({ default: () => null }));

import { analyticsAPI } from '../services/api';
import Analytics, { TAB_DATASETS, pageCacheGet, pageCacheSet, PAGE_CACHE_MAX_ENTRIES } from './Analytics';

const OTHER_DATASET_CALLS = ['getOverview', 'getDemandFlow', 'getCategoryIntelligence', 'getQuality', 'getAutomationOps', 'getInsights'];

function renderAt(tab) {
  return render(
    <MemoryRouter initialEntries={[`/analytics?tab=${tab}`]}>
      <Analytics />
    </MemoryRouter>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
  teamImpl = () => Promise.resolve({ data: TEAM_FIXTURE });
  xlsxLog.sheets.length = 0;
  xlsxLog.writes = 0;
});

describe('Analytics fetches only the open tab', () => {
  test('every tab maps to its own dataset; Capacity shares Team Balance; Reports needs none', () => {
    expect(TAB_DATASETS.capacity).toEqual(['team']);
    expect(TAB_DATASETS.reports).toEqual([]);
    for (const tab of ['overview', 'demand', 'categories', 'team', 'quality', 'ops', 'insights']) {
      expect(TAB_DATASETS[tab]).toHaveLength(1);
    }
  });

  test('opening Team Balance requests team-balance and nothing else', async () => {
    renderAt('team');
    expect(await screen.findByText('Workload by Agent')).toBeInTheDocument();
    expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(1);
    for (const name of OTHER_DATASET_CALLS) expect(analyticsAPI[name]).not.toHaveBeenCalled();
    // The request carries an AbortSignal.
    const [, config] = analyticsAPI.getTeamBalance.mock.calls[0];
    expect(config.signal).toBeInstanceOf(AbortSignal);
  });

  test('switching to a tab fetches that tab; revisits within a minute come from the page cache', async () => {
    renderAt('reports');
    expect(await screen.findByText('Reports surface')).toBeInTheDocument();
    expect(analyticsAPI.getTeamBalance).not.toHaveBeenCalled();
    for (const name of OTHER_DATASET_CALLS) expect(analyticsAPI[name]).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Team Balance' }));
    expect(await screen.findByText('Workload by Agent')).toBeInTheDocument();
    expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(1);

    // Capacity reads the same dataset: no new request.
    fireEvent.click(screen.getByRole('button', { name: 'Capacity' }));
    expect(await screen.findByText('Balance Score')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
    fireEvent.click(screen.getByRole('button', { name: 'Team Balance' }));
    expect(await screen.findByText('Workload by Agent')).toBeInTheDocument();
    expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(1);
  });

  test('the refresh button refetches the open tab', async () => {
    renderAt('team');
    expect(await screen.findByText('Workload by Agent')).toBeInTheDocument();
    fireEvent.click(screen.getByTitle('Refresh analytics'));
    await waitFor(() => expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(2));
    for (const name of OTHER_DATASET_CALLS) expect(analyticsAPI[name]).not.toHaveBeenCalled();
  });
});

describe('Analytics aborts what nobody will read', () => {
  test('unmounting the page aborts the request in flight', async () => {
    teamImpl = () => new Promise(() => {}); // never answers
    const { unmount } = renderAt('team');
    await waitFor(() => expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(1));
    const { signal } = analyticsAPI.getTeamBalance.mock.calls[0][1];
    expect(signal.aborted).toBe(false);
    unmount();
    expect(signal.aborted).toBe(true);
  });

  test('switching tab aborts the previous tab\'s request', async () => {
    teamImpl = () => new Promise(() => {});
    renderAt('team');
    await waitFor(() => expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(1));
    const { signal } = analyticsAPI.getTeamBalance.mock.calls[0][1];
    fireEvent.click(screen.getByRole('button', { name: 'Reports' }));
    expect(await screen.findByText('Reports surface')).toBeInTheDocument();
    expect(signal.aborted).toBe(true);
  });

  test('changing the range aborts the old request and asks for the new range only', async () => {
    teamImpl = () => new Promise(() => {});
    renderAt('team');
    await waitFor(() => expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(1));
    const first = analyticsAPI.getTeamBalance.mock.calls[0];
    expect(first[0].range).toBe('30d');
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '90d' } });
    await waitFor(() => expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(2));
    expect(first[1].signal.aborted).toBe(true);
    expect(analyticsAPI.getTeamBalance.mock.calls[1][0].range).toBe('90d');
  });
});

describe('no background warm-up', () => {
  test('nothing else is requested after the tab has painted, however long the page stays open', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderAt('team');
    expect(await screen.findByText('Workload by Agent')).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(60_000); });
    expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(1);
    for (const name of OTHER_DATASET_CALLS) expect(analyticsAPI[name]).not.toHaveBeenCalled();
    // In particular no 12-month (or any other range) request.
    expect(analyticsAPI.getTeamBalance.mock.calls.every(([params]) => params.range === '30d')).toBe(true);
  });
});


describe('Team Balance and Capacity share one request', () => {
  test('switching between them neither aborts nor restarts the in-flight request', async () => {
    let answer;
    teamImpl = () => new Promise((resolve) => { answer = resolve; });
    renderAt('team');
    await waitFor(() => expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(1));
    const { signal } = analyticsAPI.getTeamBalance.mock.calls[0][1];
    fireEvent.click(screen.getByRole('button', { name: 'Capacity' }));
    fireEvent.click(screen.getByRole('button', { name: 'Team Balance' }));
    fireEvent.click(screen.getByRole('button', { name: 'Capacity' }));
    expect(signal.aborted).toBe(false);
    expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(1);
    await act(async () => { answer({ data: TEAM_FIXTURE }); });
    expect(await screen.findByText('Balance Score')).toBeInTheDocument();
  });
});

describe('failures belong to their own tab', () => {
  test('a Team Balance failure shows on Team only, and Retry refetches Team only', async () => {
    teamImpl = () => Promise.reject(new Error('Busy, try again'));
    renderAt('team');
    expect(await screen.findByText('Busy, try again')).toBeInTheDocument();

    // Categories loaded fine: no banner, no error there.
    fireEvent.click(screen.getByRole('button', { name: 'Categories' }));
    expect(await screen.findByText(/legacy Freshservice category values/i)).toBeInTheDocument();
    expect(screen.queryByText('Busy, try again')).not.toBeInTheDocument();
    expect(screen.queryByText(/didn.t refresh/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Team Balance' }));
    expect(await screen.findByText('Busy, try again')).toBeInTheDocument();
    teamImpl = () => Promise.resolve({ data: TEAM_FIXTURE });
    const categoryCalls = analyticsAPI.getCategoryIntelligence.mock.calls.length;
    const teamCalls = analyticsAPI.getTeamBalance.mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Workload by Agent')).toBeInTheDocument();
    expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(teamCalls + 1);
    expect(analyticsAPI.getCategoryIntelligence.mock.calls.length).toBe(categoryCalls);
  });
});

describe('export', () => {
  test('fetches what is missing for the CURRENT filters, then writes all seven datasets', async () => {
    renderAt('team');
    expect(await screen.findByText('Workload by Agent')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /export/i }));
    expect(await screen.findByText('Preparing export…')).toBeInTheDocument();
    await waitFor(() => expect(xlsxLog.writes).toBe(1));
    // Team was already cached for these filters: not fetched again.
    expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(1);
    for (const name of OTHER_DATASET_CALLS) {
      expect(analyticsAPI[name]).toHaveBeenCalledTimes(1);
      expect(analyticsAPI[name].mock.calls[0][0].range).toBe('30d');
    }
    expect(xlsxLog.sheets.map((s) => s.name)).toEqual(expect.arrayContaining(['Team Balance', 'Capacity', 'Category Trend']));
    expect(screen.getByRole('button', { name: /export/i })).toHaveTextContent('Export');
  });

  test('after a range change, export never mixes in the previous range\'s data', async () => {
    renderAt('team');
    expect(await screen.findByText('Workload by Agent')).toBeInTheDocument();
    const NEW_TEAM = { ...TEAM_FIXTURE, technicians: [{ ...TEAM_FIXTURE.technicians[0], name: 'Casey NewRange' }] };
    teamImpl = (params) => Promise.resolve({ data: params.range === '90d' ? NEW_TEAM : TEAM_FIXTURE });
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '90d' } });
    await waitFor(() => expect(analyticsAPI.getTeamBalance).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: /export/i }));
    await waitFor(() => expect(xlsxLog.writes).toBe(1));
    const team = xlsxLog.sheets.find((s) => s.name === 'Team Balance');
    expect(team.rows.map((r) => r.name)).toEqual(['Casey NewRange']);
    for (const name of OTHER_DATASET_CALLS) {
      expect(analyticsAPI[name].mock.calls.every(([params]) => params.range === '90d')).toBe(true);
    }
  });

  test('changing a filter while an export is being prepared cancels it', async () => {
    renderAt('team');
    expect(await screen.findByText('Workload by Agent')).toBeInTheDocument();
    analyticsAPI.getQuality.mockImplementationOnce(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: /export/i }));
    await waitFor(() => expect(analyticsAPI.getQuality).toHaveBeenCalledTimes(1));
    const { signal } = analyticsAPI.getQuality.mock.calls[0][1];
    fireEvent.change(screen.getAllByRole('combobox')[0], { target: { value: '7d' } });
    expect(signal.aborted).toBe(true);
    await waitFor(() => expect(screen.getByRole('button', { name: /export/i })).toHaveTextContent('Export'));
    expect(xlsxLog.writes).toBe(0);
  });
});

describe('page cache is bounded (LRU)', () => {
  test('keeps at most PAGE_CACHE_MAX_ENTRIES, evicting the least recently used', () => {
    const cache = new Map();
    for (let i = 0; i < PAGE_CACHE_MAX_ENTRIES; i += 1) pageCacheSet(cache, `k${i}`, i);
    expect(pageCacheGet(cache, 'k0').data).toBe(0); // touch k0
    pageCacheSet(cache, 'extra', 'x');
    expect(cache.size).toBe(PAGE_CACHE_MAX_ENTRIES);
    expect(cache.has('k0')).toBe(true);
    expect(cache.has('k1')).toBe(false);
    expect(PAGE_CACHE_MAX_ENTRIES).toBe(20);
  });
});