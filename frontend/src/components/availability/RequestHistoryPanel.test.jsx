/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const historySpy = vi.fn();
vi.mock('../../services/api', () => ({
  availabilityAPI: { requestHistory: (...args) => historySpy(...args) },
}));

const { default: RequestHistoryPanel } = await import('./RequestHistoryPanel');

const config = {
  leaveTypes: [
    { id: 1, name: 'Vacation', color: 'emerald', unit: 'day' },
    { id: 8, name: 'Banked time', color: 'teal', unit: 'day' },
  ],
  people: [
    { email: 'mo@example.com', name: 'Mo Example', inWorkspace: true },
    { email: 'away@example.com', name: 'Other Team', inWorkspace: false },
    // An admin of another team (not offered in the Person filter, still named in the trail).
    { email: 'sam.admin@example.com', name: 'Sam Admin', inWorkspace: false },
  ],
};

const banked = {
  id: 161,
  email: 'mo@example.com',
  name: 'Mo Example',
  leaveTypeId: 8,
  startDate: '2026-10-21',
  endDate: '2026-10-21',
  dayPart: 'full',
  days: 1,
  hours: 8,
  status: 'approved',
  source: 'app',
  createdAt: '2026-10-20T19:21:09.434Z',
  vacationTracker: { state: 'skipped', label: 'Not in Vacation Tracker: it has no "Banked time" leave type' },
  events: [
    { kind: 'created', actor: 'mo@example.com', createdAt: '2026-10-20T19:21:09.434Z' },
    { kind: 'auto_approved', actor: 'rules', createdAt: '2026-10-20T19:21:09.434Z' },
    { kind: 'vt_write_skipped', actor: 'vacation_tracker', details: { reason: 'No Vacation Tracker leave type matches "Banked time"' }, createdAt: '2026-10-20T19:21:10.343Z' },
  ],
};

beforeEach(() => {
  historySpy.mockReset();
  historySpy.mockResolvedValue({ data: { requests: [banked], truncated: false } });
});
afterEach(cleanup);

describe('RequestHistoryPanel (QA 10-21 #1)', () => {
  test('lists the team\'s requests with how each reached Vacation Tracker', async () => {
    render(<RequestHistoryPanel me={{ leaveTypes: [] }} config={config} />);
    const row = await screen.findByTestId('history-161');
    expect(within(row).getByText('Mo Example')).toBeInTheDocument();
    expect(within(row).getByText(/Banked time · 1 day/)).toBeInTheDocument();
    expect(within(row).getByTestId('history-vt')).toHaveTextContent('it has no "Banked time" leave type');
    expect(within(row).getByText(/Booked by Mo Example/)).toBeInTheDocument();
    expect(historySpy).toHaveBeenCalledWith({});
    // Only people in this team are offered.
    const person = screen.getByLabelText('Person', { selector: 'select' });
    expect(within(person).queryByText('Other Team')).not.toBeInTheDocument();
  });

  test('Details opens the trail: booked, approved by the rules, and the skip reason', async () => {
    render(<RequestHistoryPanel me={{ leaveTypes: [] }} config={config} />);
    const row = await screen.findByTestId('history-161');
    fireEvent.click(within(row).getByRole('button', { name: /Show the history/ }));
    const trail = within(row).getByRole('list', { name: 'Request history' });
    expect(within(trail).getByText('Approved by the rules')).toBeInTheDocument();
    expect(within(trail).getByText('Not added to Vacation Tracker')).toBeInTheDocument();
    expect(within(trail).getByText(/No Vacation Tracker leave type matches "Banked time"/)).toBeInTheDocument();
  });

  test('filters go to the server: person, status, type and dates', async () => {
    render(<RequestHistoryPanel me={{ leaveTypes: [] }} config={config} />);
    await screen.findByTestId('history-161');
    fireEvent.change(screen.getByLabelText('Person', { selector: 'select' }), { target: { value: 'mo@example.com' } });
    fireEvent.change(screen.getByLabelText('Status', { selector: 'select' }), { target: { value: 'approved' } });
    fireEvent.change(screen.getByLabelText('Type', { selector: 'select' }), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText('From', { selector: 'input' }), { target: { value: '2026-10-01' } });
    await waitFor(() => expect(historySpy).toHaveBeenLastCalledWith({ email: 'mo@example.com', status: 'approved', leaveTypeId: '8', from: '2026-10-01' }));
  });

  // Dec 2026: an admin's one-time exception says so, with the admin's reason in the trail.
  test('a one-time exception shows "Exception" and its reason', async () => {
    const exception = {
      ...banked,
      id: 162,
      leaveTypeId: 1,
      decidedBy: 'sam.admin@example.com',
      decision: { outcome: 'exception', exception: true, reason: 'Fixed holiday stretch', fired: [], by: 'sam.admin@example.com' },
      events: [
        { kind: 'created', actor: 'sam.admin@example.com', createdAt: '2026-12-07T19:21:09.434Z' },
        { kind: 'exception_approved', actor: 'sam.admin@example.com', details: { reason: 'Fixed holiday stretch' }, createdAt: '2026-12-07T19:21:09.434Z' },
      ],
    };
    historySpy.mockResolvedValue({ data: { requests: [banked, exception], truncated: false } });
    render(<RequestHistoryPanel me={{ leaveTypes: [] }} config={config} />);
    const row = await screen.findByTestId('history-162');
    expect(within(row).getByTestId('history-162-exception')).toHaveTextContent('Exception');
    // The admin named as the trail names actors (the people list), with their reason.
    const words = 'Exception · approved by Sam Admin: Fixed holiday stretch';
    expect(within(row).getByTestId('history-162-exception')).toHaveAttribute('title', words);
    expect(within(row).getByTestId('history-162-exception-words')).toHaveTextContent(words);
    expect(within(await screen.findByTestId('history-161')).queryByText('Exception')).not.toBeInTheDocument();
    fireEvent.click(within(row).getByRole('button', { name: /Show the history/ }));
    const trail = within(row).getByRole('list', { name: 'Request history' });
    expect(within(trail).getByText('Approved as a one-time exception')).toBeInTheDocument();
    expect(within(trail).getByText('Fixed holiday stretch')).toBeInTheDocument();
  });

  test('an empty result says so', async () => {
    historySpy.mockResolvedValue({ data: { requests: [], truncated: false } });
    render(<RequestHistoryPanel me={{ leaveTypes: [] }} config={config} />);
    expect(await screen.findByText('No requests match.')).toBeInTheDocument();
  });
});
