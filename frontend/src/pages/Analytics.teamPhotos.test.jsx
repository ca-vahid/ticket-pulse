/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { forwardRef } from 'react';

// Perf Phase 2C: Team Balance and Capacity rows carry ids only; their avatars
// come from the shared, cached technician photo map — a photo when the map has
// one, initials otherwise. One map request serves the whole page.
vi.mock('highcharts', () => ({ default: {} }));
vi.mock('highcharts/highcharts-more', () => ({}));
vi.mock('highcharts/modules/treemap', () => ({}));
vi.mock('highcharts/modules/heatmap', () => ({}));
vi.mock('highcharts/modules/sankey', () => ({}));
vi.mock('highcharts/modules/accessibility', () => ({}));
vi.mock('highcharts-react-official', () => ({
  default: forwardRef(function HighchartsReactMock(props, ref) {
    void ref;
    return <div data-testid="highcharts-mock" />;
  }),
}));

const TEAM = {
  summary: { activeTechnicians: 2, rangeBusinessDays: 21, totalAssigned: 30, openAgeBuckets: {} },
  technicians: [
    { technicianId: 1, name: 'Alice Anders', assigned: 20, closed: 10, closeRatePct: 50, openNow: 4, pendingNow: 1, availableDays: 21, assignedPerAvailableDay: 1, leaveTypes: [], csatCount: 0 },
    { technicianId: 2, name: 'Bob Baker', assigned: 10, closed: 8, closeRatePct: 80, openNow: 2, pendingNow: 0, availableDays: 20, assignedPerAvailableDay: 0.5, leaveTypes: [], csatCount: 0 },
  ],
  timeline: [],
  notes: [],
};

const photoMap = vi.hoisted(() => vi.fn());
vi.mock('../services/api', () => ({
  analyticsAPI: {
    getOverview: vi.fn(() => Promise.resolve({ data: {} })),
    getDemandFlow: vi.fn(() => Promise.resolve({ data: {} })),
    getCategoryIntelligence: vi.fn(() => Promise.resolve({ data: {} })),
    getTeamBalance: vi.fn(() => Promise.resolve({ data: TEAM })),
    getQuality: vi.fn(() => Promise.resolve({ data: {} })),
    getAutomationOps: vi.fn(() => Promise.resolve({ data: {} })),
    getInsights: vi.fn(() => Promise.resolve({ data: {} })),
    getCategories: vi.fn(() => Promise.resolve({ data: null })),
  },
  technicianPhotoMap: photoMap,
  getGlobalExcludeNoise: vi.fn(() => false),
  setGlobalExcludeNoise: vi.fn(),
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'IT', slug: 'it' } }),
}));
vi.mock('../components/AppShell', () => ({ default: ({ children }) => <div>{children}</div> }));
vi.mock('../components/analytics/AnalyticsReports', () => ({ default: () => null }));
vi.mock('../components/CategoryFilter', () => ({ default: () => null }));
vi.mock('../components/CanonicalCategoryFilter', () => ({ default: () => null }));

const { default: Analytics } = await import('./Analytics');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function renderTab(tab) {
  return render(
    <MemoryRouter initialEntries={[`/analytics?tab=${tab}`]}>
      <Analytics />
    </MemoryRouter>,
  );
}

const ALICE_PHOTO = 'data:image/png;base64,ALICE';

function avatarInRow(row) {
  return within(row).getByTestId('agent-avatar');
}

describe('Analytics team avatars from the shared photo map', () => {
  test('Capacity: a photo where the map has one, initials where it does not', async () => {
    photoMap.mockResolvedValue(new Map([[1, ALICE_PHOTO]]));
    renderTab('capacity');
    const table = await screen.findByRole('table');
    const [aliceRow, bobRow] = within(table).getAllByRole('row').slice(1);

    await waitFor(() => expect(avatarInRow(aliceRow).querySelector('img')).toHaveAttribute('src', ALICE_PHOTO));
    expect(avatarInRow(bobRow).querySelector('img')).toBeNull();
    expect(avatarInRow(bobRow).querySelector('[data-initials]')).toHaveAttribute('data-initials', 'BB');
    // Decorative: the name printed beside it is what assistive tech reads.
    expect(avatarInRow(aliceRow)).toHaveAttribute('aria-hidden', 'true');
    expect(within(table).getAllByRole('cell')[0]).toHaveTextContent(/^Alice Anders$/);
    expect(photoMap).toHaveBeenCalled();
  });

  test('Team Balance table: same map, initials for everyone when it is empty', async () => {
    photoMap.mockResolvedValue(new Map());
    renderTab('team');
    await screen.findAllByText('Alice Anders');
    const avatars = await screen.findAllByTestId('agent-avatar');
    expect(avatars.length).toBeGreaterThan(0);
    for (const avatar of avatars) expect(avatar.querySelector('img')).toBeNull();
    expect(avatars.map((a) => a.querySelector('[data-initials]').getAttribute('data-initials'))).toEqual(expect.arrayContaining(['AA', 'BB']));
  });

  test('a failing photo map leaves initials and never breaks the tab', async () => {
    photoMap.mockRejectedValue(new Error('offline'));
    renderTab('capacity');
    const table = await screen.findByRole('table');
    expect(within(table).getAllByTestId('agent-avatar').every((a) => !a.querySelector('img'))).toBe(true);
  });
});
