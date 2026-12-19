/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TicketPreview from './TicketPreview';
import { ticketsAPI } from '../../services/api';

// Dec 2026: the peek's "Pick up" reads "Assign to me". It may still take a
// ticket from someone else (as before), but never a resolved, closed, deleted,
// spam or handed-over one.

vi.mock('../../services/api', () => ({
  ticketsAPI: {
    get: vi.fn(),
    assign: vi.fn().mockResolvedValue({ data: {} }),
    requesterPhoto: vi.fn().mockResolvedValue({ data: { photo: null } }),
    requesterStats: vi.fn().mockResolvedValue({ data: null }),
  },
  assignmentAPI: {},
}));
vi.mock('./AssigneePicker', () => ({ default: () => null }));
vi.mock('./AiAssignModal', () => ({ default: () => null }));
vi.mock('./FsSyncConfirm', () => ({ default: () => null }));
vi.mock('../nav/navDestinations', () => ({ useWorkspaceRole: () => 'admin' }));
vi.mock('../../hooks/useTicketTypes', () => ({
  useTicketTypes: () => ({ types: [], activeTypes: [], defaultType: null, typeByName: () => null, loading: false, refresh: () => {} }),
  invalidateTicketTypesCache: () => {},
}));

const TP_BORN = {
  id: 7, displayRef: 'TP-2001', origin: 'ticketpulse', nativeNumber: 2001, freshserviceTicketId: null, mirrorState: 'none',
  subject: 'Printer jams on tray 2', status: 'Open', priority: 2, createdAt: '2026-12-01T10:00:00.000Z',
  dueBy: null, frDueBy: null, firstPublicAgentReplyAt: null, resolvedAt: null, closedAt: null,
  assignedTechId: null, assignedTech: null, requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  thread: [], activities: [], pipelineRuns: [], tags: [],
};
const META = {
  nativeTicketingEnabled: true,
  technicians: [{ id: 5, name: 'Kim Lee', email: 'kim@example.com' }, { id: 8, name: 'Dana Example', email: 'dana@example.com' }],
  groups: [], sources: [],
  statuses: [{ name: 'Open', baseStatus: 'Open' }, { name: 'Resolved', baseStatus: 'Resolved' }, { name: 'Closed', baseStatus: 'Closed' }, { name: 'Done', baseStatus: 'Closed' }],
  actor: { technicianId: 5 },
};

const renderPreview = (patch = {}) => {
  ticketsAPI.get.mockResolvedValue({ data: { ...TP_BORN, ...patch } });
  return render(
    <MemoryRouter initialEntries={['/tickets?peek=7']}>
      <TicketPreview ticketId={7} onClose={vi.fn()} meta={META} />
    </MemoryRouter>,
  );
};
const ready = () => waitFor(() => expect(screen.getByText('Printer jams on tray 2')).toBeInTheDocument());

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('peek: Assign to me', () => {
  test('an open, unassigned ticket: "Assign to me", confirm, then assign', async () => {
    renderPreview();
    await ready();
    const button = screen.getByTestId('peek-assign-to-me');
    expect(button).toHaveTextContent('Assign to me');
    expect(screen.queryByText('Pick up')).not.toBeInTheDocument();
    fireEvent.click(button);
    expect(button).toHaveTextContent('Confirm?');
    fireEvent.click(button);
    await waitFor(() => expect(ticketsAPI.assign).toHaveBeenCalledWith(7, 5));
  });

  test('still takes a ticket from someone else, as before', async () => {
    renderPreview({ assignedTechId: 8, assignedTech: { id: 8, name: 'Dana Example' } });
    await ready();
    const button = screen.getByTestId('peek-assign-to-me');
    fireEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(ticketsAPI.assign).toHaveBeenCalledWith(7, 5));
  });

  test.each([
    ['already mine', { assignedTechId: 5, assignedTech: { id: 5, name: 'Kim Lee' } }],
    ['resolved', { status: 'Resolved' }],
    ['closed', { status: 'Closed' }],
    ['a custom status whose base is Closed', { status: 'Done' }],
    ['deleted', { status: 'Deleted' }],
    ['spam', { status: 'Spam' }],
    ['handed over (open)', { handedOverTo: 'Example Solutions Team' }],
    ['handed over and closed, held by someone else', { status: 'Closed', handedOverTo: 'Example Solutions Team', assignedTechId: 8, assignedTech: { id: 8, name: 'Dana Example' } }],
  ])('hidden when %s', async (_label, patch) => {
    renderPreview(patch);
    await ready();
    expect(screen.queryByTestId('peek-assign-to-me')).not.toBeInTheDocument();
  });
});

// QA 12-18 #4 (review round 1): "Assign to me" on a family parent asks first.
describe('peek: Assign to me on a family parent', () => {
  const FAMILY = { kind: 'offboarding', personName: 'Robin Roe', ownerTechId: 8, ownerName: 'Dana Example' };

  test('asks the family question; Assign anyway sends confirmFamilyParent', async () => {
    renderPreview({ assignedTechId: null, familyParent: FAMILY });
    await ready();
    const button = screen.getByTestId('peek-assign-to-me');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByTestId('family-parent-confirm')).toHaveTextContent('This is the Offboarding family ticket for Robin Roe. Family tickets stay with Dana Example. Assign anyway?');
    expect(ticketsAPI.assign).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Assign anyway' }));
    await waitFor(() => expect(ticketsAPI.assign).toHaveBeenCalledWith(7, 5, { confirmFamilyParent: true }));
  });

  test('Cancel writes nothing', async () => {
    renderPreview({ assignedTechId: null, familyParent: FAMILY });
    await ready();
    const button = screen.getByTestId('peek-assign-to-me');
    fireEvent.click(button);
    fireEvent.click(button);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByTestId('family-parent-confirm')).toBeNull());
    expect(ticketsAPI.assign).not.toHaveBeenCalled();
  });
});