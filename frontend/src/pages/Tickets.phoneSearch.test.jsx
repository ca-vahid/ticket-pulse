/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

// The phone search box above the queue (the header box is hidden there): a
// department row lists every ticket mentioning it on the dropdown's scope —
// every status and the dropdown's created window — not the person's stored
// list window (search results page, final review).
const { listSpy, metaSpy, statsSpy, getPrefSpy, setPrefSpy, globalSpy } = vi.hoisted(() => ({
  listSpy: vi.fn(),
  metaSpy: vi.fn(),
  statsSpy: vi.fn(),
  getPrefSpy: vi.fn(),
  setPrefSpy: vi.fn(),
  globalSpy: vi.fn(),
}));

vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy(
    { list: listSpy, meta: metaSpy, stats: statsSpy, getQueuePreference: getPrefSpy, setQueuePreference: setPrefSpy },
    { get: (target, key) => target[key] || (() => new Promise(() => {})) },
  ),
  searchAPI: { global: globalSpy, getSettings: vi.fn(() => Promise.reject(new Error('none'))) },
  uiPreferencesAPI: { get: vi.fn(() => Promise.resolve({ value: [] })), set: vi.fn(() => Promise.resolve({})) },
  assignmentAPI: { decide: vi.fn(), latestRun: vi.fn(() => new Promise(() => {})) },
  getGlobalExcludeNoise: vi.fn(() => false),
  setGlobalExcludeNoise: vi.fn(),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { email: 'qa@example.com', role: 'admin' }, logout: vi.fn() }),
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'IT', slug: 'it' }, availableWorkspaces: [], switchWorkspace: vi.fn() }),
}));
vi.mock('../components/nav/navDestinations', () => ({
  useWorkspaceRole: () => 'viewer',
  NAV_DESTINATIONS: [],
}));
vi.mock('../hooks/useSSE', () => ({ useSSE: vi.fn() }));
vi.mock('../components/AppHeader', () => ({ default: () => <div>AppHeader</div> }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketPreview', () => ({ default: () => null }));
vi.mock('../components/tickets/ScheduledTicketsPanel', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketFilterRail', () => ({
  default: () => null,
  ActiveFilterBar: () => null,
}));
vi.mock('../components/tickets/AiAssignModal', () => ({ default: () => null }));
vi.mock('../components/tickets/MobileAssignSheet', () => ({ default: () => null }));
vi.mock('../assets/tickets-hero.png', () => ({ default: 'hero.png' }));

import Tickets from './Tickets';

function Probe() {
  const location = useLocation();
  return <output data-testid="loc">{location.pathname}{location.search}</output>;
}

function mount(initialEntry = '/tickets') {
  return render(<Tickets />, {
    wrapper: ({ children }) => <MemoryRouter initialEntries={[initialEntry]}>{children}<Probe /></MemoryRouter>,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = vi.fn().mockImplementation((query) => ({
    matches: false, media: query, addListener: vi.fn(), removeListener: vi.fn(),
    addEventListener: vi.fn(), removeEventListener: vi.fn(), dispatchEvent: vi.fn(),
  }));
  listSpy.mockResolvedValue({ data: { items: [], total: 0 } });
  metaSpy.mockResolvedValue({ data: { workspaceId: 1, nativeTicketingEnabled: false, technicians: [], groups: [], categoryTree: [], sources: [], tags: [], actor: { role: 'admin' } } });
  statsSpy.mockResolvedValue({ data: { all: 0, open: 0, byTechnician: {} } });
  getPrefSpy.mockImplementation((key) => Promise.resolve({ data: { value: key === 'queue.createdWindow' ? '7d' : null } }));
  setPrefSpy.mockResolvedValue({ data: {} });
  // Keyword sections answer; conversations / similar stay out.
  globalSpy.mockImplementation((q, types) => (types === undefined
    ? Promise.resolve({ data: { sections: { departments: [{ name: 'Finance' }] }, totals: {}, totalsCapped: {} } })
    : new Promise(() => {})));
});

afterEach(cleanup);

describe('Tickets phone search box', () => {
  test('a department row opens the list on the dropdown\'s scope, not the stored 7-day window', async () => {
    mount('/tickets?segment=open');
    await waitFor(() => expect(listSpy).toHaveBeenCalled());
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'fin' } });
    fireEvent.click(await screen.findByText('filter the list →'));
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe('/tickets?q=Finance&status=any&created=365d'));
    await waitFor(() => expect(listSpy.mock.calls.at(-1)[0].createdWithin).toBe('365d'));
  });
});
