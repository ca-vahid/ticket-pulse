/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import SideRail from './SideRail';

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="loc">{`${location.pathname}${location.search}`}</output>;
}

const authState = { user: { email: 'me@x.com', role: 'admin' } };
const wsState = { currentWorkspace: { id: 1 }, availableWorkspaces: [{ id: 1, role: 'admin' }] };
vi.mock('../../contexts/AuthContext', () => ({ useAuth: () => authState }));
vi.mock('../../contexts/WorkspaceContext', () => ({ useWorkspace: () => wsState }));

const approvalCount = vi.fn(() => 0);
vi.mock('../../hooks/useApprovalCount', () => ({ useApprovalCount: () => approvalCount() }));
const availabilityCount = vi.fn(() => 0);
vi.mock('../../hooks/useAvailabilityApprovalCount', () => ({ useAvailabilityApprovalCount: () => availabilityCount() }));
const questionCount = vi.fn(() => 0);
vi.mock('../../hooks/useApprovalsWaitingOnMe', () => ({ useApprovalsWaitingOnMe: () => ({ count: questionCount(), items: [] }) }));

afterEach(() => {
  cleanup();
  authState.user = { email: 'me@x.com', role: 'admin' };
  wsState.availableWorkspaces = [{ id: 1, role: 'admin' }];
  approvalCount.mockReturnValue(0);
  availabilityCount.mockReturnValue(0);
  questionCount.mockReturnValue(0);
});

const asMember = (role) => {
  authState.user = { email: 'member@x.com', role: 'viewer' };
  wsState.availableWorkspaces = [{ id: 1, role }];
};

const ADMIN_ONLY_LABELS = ['Dashboard', 'Timeline', 'Analytics', 'Assignment', 'Mail Workflows', 'Agent Maps'];

function renderRail(path = '/dashboard') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SideRail />
    </MemoryRouter>,
  );
}

describe('SideRail', () => {
  test('renders every destination plus Settings for an admin', () => {
    renderRail();
    for (const label of ['Dashboard', 'Tickets', 'Timeline', 'Analytics', 'Assignment', 'Mail Workflows', 'Agent Maps', 'Approvals', 'Settings']) {
      expect(screen.getByRole('button', { name: new RegExp(label) })).toBeInTheDocument();
    }
  });

  test('opens only from its chevron tab, never on hover (16 Sep 2026)', () => {
    renderRail('/dashboard');
    const nav = screen.getByRole('navigation', { name: 'Primary navigation' });
    expect(nav.className).not.toMatch(/hover:w-/);
    expect(nav.className).not.toMatch(/focus-within:w-/);
    expect(nav.className).toMatch(/w-\[58px\]/);
    const tab = screen.getByRole('button', { name: 'Expand navigation' });
    // The notch rides the rail's right border: 58px rail → 44px.
    expect(screen.getByTestId('rail-notch').style.left).toBe('44px');
    fireEvent.click(tab);
    expect(nav.className).toMatch(/tp-side-rail--open/);
    expect(screen.getByTestId('rail-notch').style.left).toBe('196px');
    expect(screen.getByRole('button', { name: 'Collapse navigation' })).toHaveAttribute('aria-expanded', 'true');
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(nav.className).not.toMatch(/tp-side-rail--open/);
  });

  test('marks the current route with aria-current', () => {
    renderRail('/tickets/42');
    expect(screen.getByRole('button', { name: /Tickets/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('button', { name: /Dashboard/ })).not.toHaveAttribute('aria-current');
  });

  test('on a ticket the active Tickets row goes back to the list (QA 10-16 #9)', () => {
    render(
      <MemoryRouter initialEntries={['/tickets/42']}>
        <SideRail />
        <Routes>
          <Route path="/tickets" element={<LocationProbe />} />
          <Route path="/tickets/:id" element={<span>ticket page</span>} />
        </Routes>
      </MemoryRouter>,
    );
    const row = screen.getByRole('button', { name: /Tickets/ });
    expect(row).toHaveAttribute('aria-current', 'page'); // keeps the active look
    expect(row).toHaveAttribute('title', 'Back to Tickets');
    fireEvent.click(row);
    expect(screen.getByTestId('loc')).toHaveTextContent('/tickets');
  });

  test('the list a ticket was opened from (state.from) is where the row goes', () => {
    render(
      <MemoryRouter initialEntries={[{ pathname: '/tickets/42', state: { from: '/tickets?segment=open&page=3' } }]}>
        <SideRail />
        <Routes>
          <Route path="/tickets" element={<LocationProbe />} />
          <Route path="/tickets/:id" element={<span>ticket page</span>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Tickets/ }));
    expect(screen.getByTestId('loc')).toHaveTextContent('/tickets?segment=open&page=3');
  });

  test('on the list itself the active row does nothing', () => {
    render(
      <MemoryRouter initialEntries={['/tickets?segment=open']}>
        <SideRail />
        <Routes><Route path="/tickets" element={<LocationProbe />} /></Routes>
      </MemoryRouter>,
    );
    const row = screen.getByRole('button', { name: /Tickets/ });
    expect(row.className).toContain('cursor-default');
    fireEvent.click(row);
    expect(screen.getByTestId('loc')).toHaveTextContent('/tickets?segment=open');
  });

  test('marks Settings active on /settings', () => {
    renderRail('/settings');
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveAttribute('aria-current', 'page');
  });

  test.each(['viewer', 'reviewer'])('%s sees Tickets + Approvals only — no Settings (v3.7.02 role lockdown)', (role) => {
    asMember(role);
    renderRail('/tickets');
    expect(screen.getByRole('button', { name: /Tickets/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Approvals/ })).toBeInTheDocument();
    for (const label of ADMIN_ONLY_LABELS) {
      expect(screen.queryByRole('button', { name: new RegExp(label) })).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
  });

  test('a workspace admin (global viewer) gets the full rail + Settings', () => {
    asMember('admin');
    renderRail('/dashboard');
    for (const label of [...ADMIN_ONLY_LABELS, 'Tickets', 'Approvals', 'Settings']) {
      expect(screen.getByRole('button', { name: new RegExp(label) })).toBeInTheDocument();
    }
  });

  test('no deep-link escape hatch: a viewer on /dashboard does NOT get a Dashboard tile', () => {
    asMember('viewer');
    renderRail('/dashboard');
    expect(screen.queryByRole('button', { name: /Dashboard/ })).not.toBeInTheDocument();
  });

  test('unresolved role (workspace not in the list yet) fails closed to the ticket surface', () => {
    authState.user = { email: 'member@x.com', role: 'viewer' };
    wsState.availableWorkspaces = [];
    renderRail('/tickets');
    expect(screen.getByRole('button', { name: /Tickets/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Analytics/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
  });

  test('logo button goes home by role: admin → /dashboard, viewer → /tickets', () => {
    renderRail('/tickets');
    expect(screen.getByTitle('Ticket Pulse — Dashboard')).toBeInTheDocument();
    cleanup();
    asMember('viewer');
    renderRail('/tickets');
    expect(screen.getByTitle('Ticket Pulse — Tickets')).toBeInTheDocument();
  });

  test('agents only see Tickets and Approvals', () => {
    authState.user = { email: 'agent@x.com', role: 'agent' };
    renderRail('/tickets');
    expect(screen.getByRole('button', { name: /Tickets/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Approvals/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Analytics/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Mail Workflows/ })).not.toBeInTheDocument();
  });

  test('agents get no Settings entry (Phase A1 — no sections exist for them)', () => {
    authState.user = { email: 'agent@x.com', role: 'agent' };
    renderRail('/tickets');
    expect(screen.queryByRole('button', { name: 'Settings' })).not.toBeInTheDocument();
  });

  test('tickets pages show the full rail by default with the thin-edge collapse at the foot; the notch stays a single circle (QA 07-13 #6)', () => {
    localStorage.removeItem('tp_ticketsRailCollapsed');
    renderRail('/tickets/42');
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).not.toHaveClass('tp-side-rail--peek');
    expect(screen.getByTitle(/Collapse the navigation to a thin edge/i)).toBeInTheDocument();
    expect(screen.getByText(/Collapse rail/)).toBeInTheDocument();
    expect(screen.getByTestId('rail-notch').querySelectorAll('button')).toHaveLength(1);
    fireEvent.click(screen.getByTitle(/Collapse the navigation to a thin edge/i));
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toHaveClass('tp-side-rail--peek');
    expect(screen.getByTestId('rail-notch').style.left).toBe('6px');
    fireEvent.click(screen.getByRole('button', { name: 'Show navigation' }));
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).not.toHaveClass('tp-side-rail--peek');
    cleanup();
    localStorage.removeItem('tp_ticketsRailCollapsed');
    renderRail('/dashboard');
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).not.toHaveClass('tp-side-rail--peek');
    expect(screen.queryByTitle(/Collapse the navigation to a thin edge/i)).not.toBeInTheDocument();
  });

  test('a persisted collapse preference restores peek mode on tickets pages', () => {
    localStorage.setItem('tp_ticketsRailCollapsed', 'true');
    renderRail('/tickets/42');
    expect(screen.getByRole('navigation', { name: 'Primary navigation' })).toHaveClass('tp-side-rail--peek');
    localStorage.removeItem('tp_ticketsRailCollapsed');
  });

  test('shows the pending-approvals badge when the count is positive', () => {
    approvalCount.mockReturnValue(4);
    renderRail();
    expect(screen.getByText('4')).toBeInTheDocument();
  });

  // QA 12-01 add-on: approvers' questions waiting for my answer count on Approvals too.
  test('questions waiting for my answer add to the Approvals badge, and the title says so', () => {
    approvalCount.mockReturnValue(2);
    questionCount.mockReturnValue(1);
    renderRail();
    expect(screen.getByTestId('rail-badge-approvals')).toHaveTextContent('3');
    expect(screen.getByRole('button', { name: /Approvals/ }).getAttribute('title')).toMatch(/ · 3 waiting for you, including 1 question to answer$/);
  });

  test('a question alone shows the Approvals badge (the rail badge style, no new pill) and says so', () => {
    questionCount.mockReturnValue(1);
    renderRail();
    const badge = screen.getByTestId('rail-badge-approvals');
    expect(badge).toHaveTextContent('1');
    expect(badge.className).toMatch(/bg-red-600/);
    const title = screen.getByRole('button', { name: /Approvals/ }).getAttribute('title');
    expect(title).toMatch(/ · 1 question waiting for your answer$/);
    expect(title).not.toMatch(/[()]/);
  });

  // Vahid, 9 Nov 2026: a number on the time-away entry when time away waits for me.
  // MEGA 11-14 Part J: the entry is now "Vacation Pulse"; the badge carries over.
  test('shows the time-away badge on Vacation Pulse, and says it to screen readers', () => {
    availabilityCount.mockReturnValue(2);
    renderRail();
    const badge = screen.getByTestId('rail-badge-availability');
    expect(badge).toHaveTextContent('2');
    expect(badge.className).toMatch(/bg-red-600/);
    const row = screen.getByRole('button', { name: /Vacation Pulse/ });
    expect(row).toHaveAttribute('title', 'Vacation Pulse — Time away, WFH and site visits (2 waiting for you)');
    expect(row).toHaveTextContent('Vacation Pulse');
    expect(row).toHaveTextContent('2 waiting for you');
    expect(row.textContent).not.toMatch(/Availability/);
    expect(screen.queryByTestId('rail-badge-approvals')).not.toBeInTheDocument();
  });

  test('no badge on Vacation Pulse when nothing waits', () => {
    renderRail();
    expect(screen.queryByTestId('rail-badge-availability')).not.toBeInTheDocument();
  });

  test('the entry is active on both addresses, /availability and /vacation-pulse', () => {
    renderRail('/vacation-pulse/approvals');
    expect(screen.getByRole('button', { name: /Vacation Pulse/ })).toHaveAttribute('aria-current', 'page');
    cleanup();
    renderRail('/availability/my-time');
    expect(screen.getByRole('button', { name: /Vacation Pulse/ })).toHaveAttribute('aria-current', 'page');
  });
});

// 2 Oct 2026 (option I): the new icon set, 24 px, 16 px between rows, larger labels.
describe('SideRail — new icons (option I)', () => {
  test('every destination draws its PNG silhouette at 24 px, coloured by the row', () => {
    const { container } = renderRail('/tickets');
    const icons = [...container.querySelectorAll('[data-nav-icon]')];
    expect(icons.map((i) => i.getAttribute('data-nav-icon'))).toEqual(expect.arrayContaining(['dashboard', 'tickets', 'timeline', 'analytics', 'assignments', 'workflows', 'approvals']));
    const tickets = container.querySelector('[data-nav-icon="tickets"]');
    expect(tickets.className).toContain('h-6 w-6');
    expect(tickets.style.backgroundColor).toBe('currentcolor');
    expect(tickets.getAttribute('style')).toContain('/brand/nav/tickets.png');
  });

  test('rows sit 16 px apart and labels are 13.5 px', () => {
    const { container } = renderRail('/dashboard');
    const list = container.querySelector('.tp-side-rail .overflow-y-auto');
    expect(list.className).toContain('gap-4');
    expect(container.querySelector('button[title="Tickets"]').className).toContain('text-[13.5px]');
  });
});
