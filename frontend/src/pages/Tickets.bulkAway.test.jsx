/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// QA 09-25 item 3 (bulk lane): releasing selected tickets asks ONE hand-back
// reason for all, and every per-ticket unassign carries it.
const { listSpy, metaSpy, statsSpy, assignSpy, recordOverrideReasonSpy } = vi.hoisted(() => ({
  listSpy: vi.fn(),
  metaSpy: vi.fn(),
  statsSpy: vi.fn(),
  assignSpy: vi.fn(),
  recordOverrideReasonSpy: vi.fn(),
}));

vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy(
    { list: listSpy, meta: metaSpy, stats: statsSpy, assign: assignSpy },
    { get: (target, key) => target[key] || (() => new Promise(() => {})) },
  ),
  assignmentAPI: { recordOverrideReason: recordOverrideReasonSpy },
  getGlobalExcludeNoise: vi.fn(() => false),
  setGlobalExcludeNoise: vi.fn(),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { email: 'qa@example.com', role: 'admin' }, logout: vi.fn() }),
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'IT', slug: 'it' }, availableWorkspaces: [] }),
}));
vi.mock('../components/nav/navDestinations', () => ({
  useWorkspaceRole: () => ({ role: 'admin', canManage: true, canReview: true }),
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

const tpRow = (id) => ({
  id,
  status: 'Open',
  subject: `Row ${id}`,
  displayRef: `TP-${id}`,
  priority: 2,
  origin: 'ticketpulse',
  nativeNumber: id,
  freshserviceTicketId: null,
  assignedTech: { id: 7, name: 'Terry Tech' },
  assignedTechId: 7,
  requester: { name: 'Rita' },
  tags: [],
  ai: null,
  createdAt: '2026-08-01T10:00:00Z',
  updatedAt: '2026-08-01T10:00:00Z',
  lastActivityAt: '2026-08-01T10:00:00Z',
});

function mount() {
  return render(<Tickets />, {
    wrapper: ({ children }) => <MemoryRouter initialEntries={['/tickets']}>{children}</MemoryRouter>,
  });
}


beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  listSpy.mockResolvedValue({ data: { items: [tpRow(11), tpRow(12)], total: 2 } });
  metaSpy.mockResolvedValue({
    data: {
      workspaceId: 1,
      nativeTicketingEnabled: true,
      technicians: [
        { id: 7, name: 'Terry Tech', origin: 'freshservice', isActive: true },
        { id: 40, name: 'Jordan Example', origin: 'freshservice', assignableOnly: true },
        { id: 2, name: 'Casey Self', origin: 'freshservice', isActive: true, away: { firstDay: '2026-12-21', lastDay: '2026-12-24', backOn: '2026-12-29', workingDaysAway: 4, fromToday: true } },
      ],
      groups: [],
      categoryTree: [],
      sources: [],
      tags: [],
      actor: { role: 'admin', technicianId: 2 },
    },
  });
  statsSpy.mockResolvedValue({
    data: { all: 2, open: 2, unassigned: 0, awaiting: 0, awaitingApproval: 0, dueToday: 0, overdue: 0, resolved: 0, deleted: 0, noise: 0, byTechnician: {} },
  });
  assignSpy.mockResolvedValue({ success: true, data: {} });
});

afterEach(cleanup);

const bulkToCasey = async ({ again = false } = {}) => {
  // After a run the bar shows the result until it is dismissed.
  if (again) fireEvent.click(await screen.findByRole('button', { name: 'Dismiss result' }));
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Select all tickets on this page' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Bulk assign' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Casey Self/ }));
  fireEvent.click(await screen.findByRole('button', { name: /Confirm/ }));
};
describe('Tickets bulk assign to someone away (QA 12-21 review round 2)', () => {
  test('asked once per run; confirmed, every assign carries confirmOnLeave; the next run asks again', async () => {
    mount();
    await screen.findAllByText('Row 11');
    await bulkToCasey();
    expect(await screen.findByTestId('away-assign-confirm')).toBeInTheDocument();
    expect(assignSpy).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Assign anyway' }));
    await waitFor(() => expect(assignSpy).toHaveBeenCalledTimes(2));
    expect(assignSpy).toHaveBeenCalledWith(11, 2, { confirmOnLeave: true });
    expect(assignSpy).toHaveBeenCalledWith(12, 2, { confirmOnLeave: true });
    await waitFor(() => expect(screen.queryByTestId('away-assign-confirm')).toBeNull());

    // A later run to the same person asks again.
    await screen.findAllByText('Row 11');
    await bulkToCasey({ again: true });
    expect(await screen.findByTestId('away-assign-confirm')).toBeInTheDocument();
    expect(assignSpy).toHaveBeenCalledTimes(2);
  });
});