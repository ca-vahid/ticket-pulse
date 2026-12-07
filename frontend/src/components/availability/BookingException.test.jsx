/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

/**
 * One-time exception (owner request, Dec 2026): an admin booking for someone
 * else can tick "One-time exception" with a reason; it skips the rules and
 * is approved straight away. The request then says "Exception" quietly on
 * My time and in History. Invented people only (example.com).
 */

const api = vi.hoisted(() => ({
  preview: vi.fn(),
  createRequest: vi.fn(),
  updateRequest: vi.fn(),
}));
vi.mock('../../services/api', () => ({ availabilityAPI: api }));

const { default: BookTimeForm, bookingBody } = await import('./BookTimeForm');
const { ComingUpRow } = await import('./ComingUpCard');
const { entryWords } = await import('./teamViews');

const TYPES = [
  { id: 1, name: 'Vacation', color: 'emerald', unit: 'day', allowHalfDays: true, sortOrder: 1 },
  { id: 3, name: 'Working from home', color: 'sky', unit: 'day', availability: 'WFH', sortOrder: 2 },
];
const ADMIN_ME = { person: { email: 'sam.admin@example.com', name: 'Sam Admin' }, isAdmin: true, leaveTypes: TYPES, settings: {} };
const PEOPLE = [
  { email: 'sam.admin@example.com', name: 'Sam Admin' },
  { email: 'lee.park@example.com', name: 'Lee Park' },
  { email: 'kim.ng@example.com', name: 'Kim Ng' },
];
const TODAY = '2099-12-14';

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  api.preview.mockImplementation(async (body) => ({
    data: body.exception
      ? { outcome: 'exception', days: 1, fired: [], warnings: [] }
      : { outcome: 'refused', days: 1, reason: 'Working from home can be booked this week and next only', fired: [] },
  }));
  api.createRequest.mockResolvedValue({ data: { id: 9101, status: 'approved' } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

const flushPreview = async () => { await act(async () => { vi.advanceTimersByTime(400); }); };
const pickWfhDay = () => {
  fireEvent.click(screen.getByRole('radio', { name: 'Working from home' }));
  fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }));
};

describe('who sees "Booking for" and "One-time exception"', () => {
  test('not offered to someone who is not an admin', () => {
    render(<BookTimeForm me={{ ...ADMIN_ME, isAdmin: false }} people={PEOPLE} today={TODAY} />);
    expect(screen.queryByLabelText('Booking for')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'One-time exception' })).not.toBeInTheDocument();
  });

  test('an admin booking for themselves gets no exception; for someone else it appears', () => {
    render(<BookTimeForm me={ADMIN_ME} people={PEOPLE} today={TODAY} />);
    const select = screen.getByLabelText('Booking for');
    // "Myself" first, then the team without the admin.
    expect(within(select).getAllByRole('option').map((o) => o.textContent)).toEqual(['Myself', 'Kim Ng', 'Lee Park']);
    expect(screen.queryByRole('checkbox', { name: 'One-time exception' })).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'lee.park@example.com' } });
    const box = screen.getByRole('checkbox', { name: 'One-time exception' });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription("Skips the rules and doesn't count toward office limits. Approved straight away in your name.");
    expect(screen.queryByLabelText(/Why the exception/)).not.toBeInTheDocument();
  });

  test('not offered while changing a waiting request', () => {
    const waiting = { id: 210, leaveTypeId: 1, startDate: '2099-12-15', endDate: '2099-12-15', dayPart: 'full', status: 'pending', source: 'app', editable: true };
    render(<BookTimeForm me={ADMIN_ME} people={PEOPLE} today={TODAY} editing={waiting} onStopEditing={vi.fn()} />);
    expect(screen.queryByLabelText('Booking for')).not.toBeInTheDocument();
  });
});

describe('booking a one-time exception', () => {
  test('the reason is required; the request carries onBehalfOf and the exception', async () => {
    const toast = vi.fn();
    const onBooked = vi.fn();
    render(<BookTimeForm me={ADMIN_ME} people={PEOPLE} today={TODAY} toast={toast} onBooked={onBooked} />);
    fireEvent.change(screen.getByLabelText('Booking for'), { target: { value: 'lee.park@example.com' } });
    pickWfhDay();
    await flushPreview();
    // An ordinary booking for Lee is checked against Lee's rules (and refused here).
    expect(api.preview).toHaveBeenLastCalledWith(expect.objectContaining({ onBehalfOf: 'lee.park@example.com', leaveTypeId: 3 }));
    expect(api.preview.mock.lastCall[0]).not.toHaveProperty('exception');
    expect(await screen.findByTestId('availability-verdict')).toHaveTextContent(/this week and next only/);
    expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();

    fireEvent.click(screen.getByRole('checkbox', { name: 'One-time exception' }));
    await flushPreview();
    expect(api.preview).toHaveBeenLastCalledWith(expect.objectContaining({ onBehalfOf: 'lee.park@example.com', exception: true }));
    expect(await screen.findByText('Approved straight away as a one-time exception')).toBeInTheDocument();

    const send = screen.getByRole('button', { name: 'Book exception' });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    // No reason yet: refused in place, focus on the reason, nothing sent.
    const reason = screen.getByLabelText(/Why the exception/);
    expect(await screen.findByRole('alert')).toHaveTextContent('Say why this is an exception');
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(reason).toHaveFocus();
    expect(api.createRequest).not.toHaveBeenCalled();

    fireEvent.change(reason, { target: { value: '  Fixed holiday stretch  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Book exception' }));
    await waitFor(() => expect(api.createRequest).toHaveBeenCalledTimes(1));
    const body = api.createRequest.mock.calls[0][0];
    expect(body).toMatchObject({
      leaveTypeId: 3, onBehalfOf: 'lee.park@example.com', exception: { reason: 'Fixed holiday stretch' },
    });
    expect(body).not.toHaveProperty('wantsOutlookEvent');
    expect(toast).toHaveBeenCalledWith('Working from home booked for Lee Park as a one-time exception');
    expect(await screen.findByTestId('booking-sent')).toHaveTextContent(/for Lee Park, .*: approved as a one-time exception\./);
    // One-time: the next booking starts as an ordinary one.
    expect(screen.getByRole('checkbox', { name: 'One-time exception' })).not.toBeChecked();
    expect(onBooked).toHaveBeenCalled();
  });

  test('back to "Myself" drops the exception', () => {
    render(<BookTimeForm me={ADMIN_ME} people={PEOPLE} today={TODAY} />);
    const select = screen.getByLabelText('Booking for');
    fireEvent.change(select, { target: { value: 'lee.park@example.com' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'One-time exception' }));
    fireEvent.change(select, { target: { value: '' } });
    expect(screen.queryByRole('checkbox', { name: 'One-time exception' })).not.toBeInTheDocument();
    fireEvent.change(select, { target: { value: 'lee.park@example.com' } });
    expect(screen.getByRole('checkbox', { name: 'One-time exception' })).not.toBeChecked();
  });

  test('bookingBody: only on behalf, the exception with its trimmed reason', () => {
    const base = { leaveTypeId: 3, startDate: '2099-12-15', endDate: '2099-12-15' };
    expect(bookingBody(base)).toEqual(base);
    expect(bookingBody(base, { exception: true, reason: 'x' })).toEqual(base);
    expect(bookingBody(base, { forEmail: 'lee.park@example.com' })).toEqual({ ...base, onBehalfOf: 'lee.park@example.com' });
    expect(bookingBody(base, { forEmail: 'lee.park@example.com', exception: true, reason: ' Holidays ' }))
      .toEqual({ ...base, onBehalfOf: 'lee.park@example.com', exception: { reason: 'Holidays' } });
  });
});

describe('the "Exception" label', () => {
  const exceptionRequest = {
    id: 9101, leaveTypeId: 3, startDate: '2099-12-21', endDate: '2099-12-23', dayPart: 'full', days: 3, status: 'approved', source: 'app',
    decision: { outcome: 'exception', exception: true, reason: 'Fixed holiday stretch', fired: [] },
  };

  test('My time: a quiet word beside the status, the reason in the details', () => {
    render(<ul><ComingUpRow r={exceptionRequest} type={TYPES[1]} today={TODAY} /></ul>);
    const label = screen.getByTestId('coming-up-9101-exception');
    expect(label).toHaveTextContent('Exception');
    expect(label.className).not.toMatch(/rounded-full|bg-/);
    expect(screen.getByTestId('coming-up-9101-status')).toHaveTextContent(/Approved\s*·\s*Exception/);
    fireEvent.click(screen.getByRole('button', { name: /Details for/ }));
    expect(screen.getByTestId('coming-up-9101-details')).toHaveTextContent('One-time exception: Fixed holiday stretch');
  });

  test('an ordinary request has no label', () => {
    render(<ul><ComingUpRow r={{ ...exceptionRequest, decision: { outcome: 'approved', fired: [] } }} type={TYPES[1]} today={TODAY} /></ul>);
    expect(screen.queryByTestId('coming-up-9101-exception')).not.toBeInTheDocument();
  });

  test('calendar tooltips say so', () => {
    const entry = { email: 'lee.park@example.com', label: 'Working from home', startDate: '2099-12-21', endDate: '2099-12-21', status: 'approved', exception: true };
    expect(entryWords(entry, 'Lee Park')).toMatch(/Working from home, .*one-time exception$/);
    expect(entryWords({ ...entry, exception: undefined }, 'Lee Park')).not.toMatch(/exception/);
  });
});
