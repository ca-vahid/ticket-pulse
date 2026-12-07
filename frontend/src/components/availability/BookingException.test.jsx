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

const { default: BookTimeForm, bookingBody, skippedRules } = await import('./BookTimeForm');
const { ComingUpRow } = await import('./ComingUpCard');
const { exceptionWords } = await import('./availabilityUi');
const { entryWords } = await import('./teamViews');

const TYPES = [
  { id: 1, name: 'Vacation', color: 'emerald', unit: 'day', allowHalfDays: true, sortOrder: 1, tracksBalance: true },
  { id: 3, name: 'Working from home', color: 'sky', unit: 'day', availability: 'WFH', sortOrder: 2 },
];
const ADMIN_ME = { person: { email: 'sam.admin@example.com', name: 'Sam Admin' }, isAdmin: true, adminHere: true, leaveTypes: TYPES, settings: {} };
const PEOPLE = [
  { email: 'sam.admin@example.com', name: 'Sam Admin' },
  { email: 'lee.park@example.com', name: 'Lee Park' },
  { email: 'kim.ng@example.com', name: 'Kim Ng' },
];
const TODAY = '2099-12-14';
const WINDOW_MSG = 'Working from home can be booked this week and next only';

/** The server's dry run, as the tests need it. */
function checkFor(body) {
  if (body.exception) return { outcome: 'exception', days: 1, fired: [], warnings: [] };
  if (body.leaveTypeId === 1) return { outcome: 'pending', days: 1, reason: 'Vacation needs approval.', fired: [], warnings: [] };
  // Kim's booking passes the rules; Lee's is refused by the booking window.
  if (body.onBehalfOf === 'kim.ng@example.com') return { outcome: 'approved', days: 1, reason: "Working from home doesn't need approval.", fired: [], warnings: [] };
  return {
    outcome: 'refused',
    days: 1,
    reason: WINDOW_MSG,
    warnings: [],
    fired: [
      { ruleId: 1, name: 'WFH booking window', outcome: 'refuse', message: WINDOW_MSG },
      { ruleId: 2, name: 'Busy week heads-up', outcome: 'warn', message: 'Several people are away' },
    ],
  };
}

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  api.preview.mockImplementation(async (body) => ({ data: checkFor(body) }));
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
    render(<BookTimeForm me={{ ...ADMIN_ME, isAdmin: false, adminHere: false }} people={PEOPLE} today={TODAY} />);
    expect(screen.queryByLabelText('Booking for')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'One-time exception' })).not.toBeInTheDocument();
  });

  test('not offered to an admin of another workspace looking at this one', () => {
    render(<BookTimeForm me={{ ...ADMIN_ME, adminHere: false }} people={PEOPLE} today={TODAY} />);
    expect(screen.queryByLabelText('Booking for')).not.toBeInTheDocument();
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
    expect(box).toHaveAccessibleDescription(/^Skips the rules and doesn't count toward office limits\. Approved straight away in your name\./);
    expect(screen.queryByLabelText(/Why the exception/)).not.toBeInTheDocument();
  });

  test("the person's name is on the heading and the button", async () => {
    render(<BookTimeForm me={ADMIN_ME} people={PEOPLE} today={TODAY} />);
    expect(screen.getByTestId('booking-heading')).toHaveTextContent('Book time away');
    expect(screen.getByRole('button', { name: 'Send request' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Booking for'), { target: { value: 'kim.ng@example.com' } });
    expect(screen.getByTestId('booking-heading')).toHaveTextContent('Booking for Kim Ng');
    expect(screen.getByRole('form', { name: 'Book time away for Kim Ng' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Book for Kim' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'One-time exception' }));
    expect(screen.getByRole('button', { name: 'Book exception for Kim' })).toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: 'Book for Lee' })).toBeDisabled();
    // Beside the checkbox: the rules an exception would skip (not the warning).
    expect(screen.getByTestId('exception-skips')).toHaveTextContent(`Skips: WFH booking window — ${WINDOW_MSG}`);
    expect(screen.getByTestId('exception-skips')).not.toHaveTextContent('Busy week');

    fireEvent.click(screen.getByRole('checkbox', { name: 'One-time exception' }));
    await flushPreview();
    // Both checks ran: with the exception (the footer) and without it (what it skips).
    const calls = api.preview.mock.calls.map((c) => c[0]);
    expect(calls).toContainEqual(expect.objectContaining({ onBehalfOf: 'lee.park@example.com', exception: true }));
    expect(calls.filter((c) => !c.exception).length).toBeGreaterThanOrEqual(2);
    expect(await screen.findByText('Approved straight away as a one-time exception')).toBeInTheDocument();
    expect(screen.getByTestId('exception-skips')).toHaveTextContent(`Skips: WFH booking window — ${WINDOW_MSG}`);

    const send = screen.getByRole('button', { name: 'Book exception for Lee' });
    expect(send).toBeEnabled();
    fireEvent.click(send);
    // No reason yet: refused in place, focus on the reason, nothing sent.
    const reason = screen.getByLabelText(/Why the exception/);
    expect(await screen.findByRole('alert')).toHaveTextContent('Say why this is an exception');
    expect(reason).toHaveAttribute('aria-invalid', 'true');
    expect(reason).toHaveFocus();
    expect(api.createRequest).not.toHaveBeenCalled();

    fireEvent.change(reason, { target: { value: '  Fixed holiday stretch  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Book exception for Lee' }));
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

  test('"Skips" follows the person: nothing to skip for Kim, the booking window for Lee', async () => {
    render(<BookTimeForm me={ADMIN_ME} people={PEOPLE} today={TODAY} />);
    const select = screen.getByLabelText('Booking for');
    fireEvent.change(select, { target: { value: 'kim.ng@example.com' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'One-time exception' }));
    expect(screen.getByTestId('exception-skips')).toHaveTextContent('Pick the days to see which rules it skips.');
    pickWfhDay();
    await flushPreview();
    expect(api.preview).toHaveBeenCalledWith({ leaveTypeId: 3, startDate: '2099-12-15', endDate: '2099-12-15', dayPart: 'full', onBehalfOf: 'kim.ng@example.com' });
    const skips = screen.getByTestId('exception-skips');
    expect(skips).toHaveTextContent("No rule stops this booking; it doesn't need an exception.");
    expect(skips).not.toHaveTextContent('Skips:');
    fireEvent.change(select, { target: { value: 'lee.park@example.com' } });
    await flushPreview();
    expect(screen.getByTestId('exception-skips')).toHaveTextContent(`Skips: WFH booking window — ${WINDOW_MSG}`);
  });

  test('skippedRules: stopping rules by name, else the check\'s reason, else nothing', () => {
    expect(skippedRules({ outcome: 'approved', fired: [{ name: 'Auto', outcome: 'auto_approve' }] })).toEqual([]);
    expect(skippedRules({ outcome: 'pending', fired: [{ name: '1 WFH day a week', outcome: 'needs_approval', message: 'Second home day this week' }, { name: 'Heads-up', outcome: 'warn' }] }))
      .toEqual(['1 WFH day a week — Second home day this week']);
    expect(skippedRules({ outcome: 'pending', fired: [], reason: 'Vacation needs approval.' })).toEqual(['Vacation needs approval.']);
    expect(skippedRules(null)).toEqual([]);
  });

  test('another person starts over: the tick and the reason go', () => {
    render(<BookTimeForm me={ADMIN_ME} people={PEOPLE} today={TODAY} />);
    const select = screen.getByLabelText('Booking for');
    fireEvent.change(select, { target: { value: 'lee.park@example.com' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'One-time exception' }));
    fireEvent.change(screen.getByLabelText(/Why the exception/), { target: { value: 'Fixed holiday stretch' } });
    fireEvent.change(select, { target: { value: 'kim.ng@example.com' } });
    expect(screen.getByRole('checkbox', { name: 'One-time exception' })).not.toBeChecked();
    fireEvent.click(screen.getByRole('checkbox', { name: 'One-time exception' }));
    expect(screen.getByLabelText(/Why the exception/)).toHaveValue('');
  });

  test('on behalf: "Goes to their approvers"; a balance type says its days still count', async () => {
    render(<BookTimeForm me={ADMIN_ME} people={PEOPLE} today={TODAY} />);
    fireEvent.change(screen.getByLabelText('Booking for'), { target: { value: 'lee.park@example.com' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Vacation' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tomorrow' }));
    await flushPreview();
    expect(await screen.findByTestId('availability-verdict')).toHaveTextContent('Goes to their approvers');
    expect(screen.getByTestId('exception-skips')).toHaveTextContent('Skips: Vacation needs approval.');
    expect(screen.getByRole('checkbox', { name: 'One-time exception' })).toHaveAccessibleDescription(/Days still come off their balance\./);
    fireEvent.click(screen.getByRole('radio', { name: 'Working from home' }));
    expect(screen.getByRole('checkbox', { name: 'One-time exception' })).not.toHaveAccessibleDescription(/balance/);
  });

  test('a past start: the "an approver confirms" sentence goes once the exception is ticked', () => {
    render(<BookTimeForm me={ADMIN_ME} people={PEOPLE} today={TODAY} />);
    fireEvent.change(screen.getByLabelText('Booking for'), { target: { value: 'lee.park@example.com' } });
    fireEvent.click(screen.getByRole('radio', { name: 'Vacation' }));
    fireEvent.click(screen.getByRole('gridcell', { name: /^\w+ 10 December/ }));
    expect(screen.getByTestId('pick-past')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: 'One-time exception' }));
    expect(screen.queryByTestId('pick-past')).not.toBeInTheDocument();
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
    decision: { outcome: 'exception', exception: true, reason: 'Fixed holiday stretch', fired: [], by: 'sam.admin@example.com', byName: 'Sam Admin' },
  };
  const WORDS = 'Exception · approved by Sam Admin: Fixed holiday stretch';

  test('My time: a quiet word beside the status; tooltip and details say who approved it and why', () => {
    render(<ul><ComingUpRow r={exceptionRequest} type={TYPES[1]} today={TODAY} /></ul>);
    const label = screen.getByTestId('coming-up-9101-exception');
    expect(label).toHaveTextContent('Exception');
    expect(label.className).not.toMatch(/rounded-full|bg-/);
    expect(label).toHaveAttribute('title', WORDS);
    expect(screen.getByTestId('coming-up-9101-status')).toHaveTextContent(/Approved\s*·\s*Exception/);
    fireEvent.click(screen.getByRole('button', { name: /Details for/ }));
    expect(screen.getByTestId('coming-up-9101-exception-words')).toHaveTextContent(WORDS);
  });

  test('exceptionWords: the people list first, then the kept name, then the e-mail', () => {
    const d = exceptionRequest.decision;
    expect(exceptionWords(d, (e) => (e === 'sam.admin@example.com' ? 'Samantha Admin' : null))).toBe('Exception · approved by Samantha Admin: Fixed holiday stretch');
    expect(exceptionWords({ ...d, byName: null })).toBe('Exception · approved by Sam Admin: Fixed holiday stretch');
    expect(exceptionWords({ reason: 'Holidays' })).toBe('Exception: Holidays');
  });

  test('an ordinary request has no label', () => {
    render(<ul><ComingUpRow r={{ ...exceptionRequest, decision: { outcome: 'approved', fired: [] } }} type={TYPES[1]} today={TODAY} /></ul>);
    expect(screen.queryByTestId('coming-up-9101-exception')).not.toBeInTheDocument();
  });

  test('calendar tooltips say so', () => {
    const entry = {
      email: 'lee.park@example.com', label: 'Working from home', startDate: '2099-12-21', endDate: '2099-12-21', status: 'approved',
      exception: true, exceptionBy: 'sam.admin@example.com', exceptionByName: 'Sam Admin', exceptionReason: 'Fixed holiday stretch',
    };
    expect(entryWords(entry, 'Lee Park')).toMatch(/^Lee Park, Working from home, .*, Exception · approved by Sam Admin: Fixed holiday stretch$/);
    const roster = new Map([['sam.admin@example.com', { name: 'Samantha Admin' }]]);
    expect(entryWords(entry, 'Lee Park', roster)).toMatch(/approved by Samantha Admin: Fixed holiday stretch$/);
    expect(entryWords({ ...entry, exception: undefined }, 'Lee Park')).not.toMatch(/exception/);
  });
});
