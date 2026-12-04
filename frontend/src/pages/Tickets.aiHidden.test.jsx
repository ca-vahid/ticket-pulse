/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

// QA 12-03 #1 (review): a viewer the workspace hides AI suggestions from
// (meta.aiSuggestionsForBasic === false, not a reviewer/admin) gets no
// "awaiting AI approval" chip, and in-flight AI pings never cost them a stats
// load or a list refetch (their rows carry no `ai` block, so every step ping
// used to fall through to both).
const { listSpy, metaSpy, statsSpy, useSSESpy, role } = vi.hoisted(() => ({
  listSpy: vi.fn(),
  metaSpy: vi.fn(),
  statsSpy: vi.fn(),
  useSSESpy: vi.fn(),
  role: { current: 'viewer' },
}));

vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy(
    { list: listSpy, meta: metaSpy, stats: statsSpy },
    { get: (target, key) => target[key] || (() => new Promise(() => {})) },
  ),
  getGlobalExcludeNoise: vi.fn(() => false),
  setGlobalExcludeNoise: vi.fn(),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { email: 'stan@example.com', role: 'viewer' }, logout: vi.fn() }),
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'Accounting', slug: 'acct' }, availableWorkspaces: [] }),
}));
vi.mock('../components/nav/navDestinations', () => ({
  useWorkspaceRole: () => role.current,
  NAV_DESTINATIONS: [],
}));
vi.mock('../hooks/useSSE', () => ({ useSSE: useSSESpy }));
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

const row = (id) => ({
  id, status: 'Open', subject: `Row ${id}`, displayRef: `TP-${id}`, priority: 2, origin: 'ticketpulse',
  freshserviceTicketId: null, assignedTech: null, assignedTechId: null, requester: { name: 'Rita' }, tags: [],
  ai: null, createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', lastActivityAt: '2026-12-01T10:00:00Z',
});

const pipeline = (ticketId, status, extra = {}) => ({ action: 'pipeline', workspaceId: 1, ticketId, runId: 9, status, decision: null, ...extra });
const lastSSEOptions = () => useSSESpy.mock.calls.at(-1)[0];

async function settle() {
  await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
  await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
}

function mount() {
  return render(<Tickets />, {
    wrapper: ({ children }) => <MemoryRouter initialEntries={['/tickets']}>{children}</MemoryRouter>,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  role.current = 'viewer';
  listSpy.mockResolvedValue({ data: { items: [row(1), row(2)], total: 2 } });
  metaSpy.mockResolvedValue({
    data: {
      workspaceId: 1, nativeTicketingEnabled: true, technicians: [], groups: [], categoryTree: [], sources: [], tags: [],
      actor: { role: 'viewer' }, aiSuggestionsForBasic: false,
    },
  });
  statsSpy.mockResolvedValue({
    data: { all: 40, open: 12, unassigned: 3, awaiting: 2, awaitingApproval: 3, dueToday: 1, overdue: 1, resolved: 20, deleted: 0, noise: 0, byTechnician: {} },
  });
});

afterEach(cleanup);

describe('Tickets queue for a viewer the workspace hides AI from', () => {
  test('no "awaiting AI approval" chip, even if a count arrives', async () => {
    mount();
    await settle();
    expect(screen.queryByText(/awaiting AI approval/i)).not.toBeInTheDocument();
  });

  test('a reviewer in the same workspace still gets the chip', async () => {
    role.current = 'reviewer';
    mount();
    await settle();
    await waitFor(() => expect(screen.getByText(/3 awaiting AI approval/i)).toBeInTheDocument());
  });

  test('step, running and queued pings cost no stats load and no list refetch', async () => {
    mount();
    await settle();
    const { onTicketChange } = lastSSEOptions();
    listSpy.mockClear();
    statsSpy.mockClear();

    act(() => {
      onTicketChange(pipeline(1, 'queued'));
      onTicketChange(pipeline(1, 'running'));
      onTicketChange(pipeline(1, 'running', { step: 1, tool: 'get_ticket' }));
      onTicketChange(pipeline(2, 'running', { step: 2, tool: 'find_technicians' }));
      onTicketChange(pipeline(777, 'running', { step: 1, tool: 'get_ticket' })); // off-page
    });

    await act(() => new Promise((resolve) => setTimeout(resolve, 900)));
    expect(listSpy).not.toHaveBeenCalled();
    expect(statsSpy).not.toHaveBeenCalled();
  });

  test('a finished run still refreshes the list (it can move the row)', async () => {
    mount();
    await settle();
    const { onTicketChange } = lastSSEOptions();
    listSpy.mockClear();

    act(() => onTicketChange(pipeline(1, 'completed', { decision: 'auto_assigned' })));

    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(1), { timeout: 2000 });
  });
});
