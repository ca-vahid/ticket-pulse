/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// QA 12-21 #5: site-visit travel time in the booking card (invented names and places).

// The app switch (Radix) measures itself inside a <form>; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };

const api = vi.hoisted(() => ({ preview: vi.fn(), createRequest: vi.fn(), updateRequest: vi.fn() }));
vi.mock('../../services/api', () => ({ availabilityAPI: api }));

const { default: BookTimeForm } = await import('./BookTimeForm');
const { travelBody, travelDays, travelPreset, travelProblem, travelSummary, emptyTravel } = await import('./TravelTimeStep');

const OFFICES = [{ id: 1, name: 'Vancouver', isActive: true }, { id: 2, name: 'Kelowna', isActive: true }];
const ME = {
  person: { email: 'ari.stone@example.com', name: 'Ari Stone', officeId: 1 },
  leaveTypes: [
    { id: 1, name: 'Vacation', color: 'emerald', unit: 'day', allowHalfDays: true, sortOrder: 1 },
    { id: 4, name: 'Site visit', color: 'amber', unit: 'day', availability: 'ONSITE', allowHalfDays: true, sortOrder: 2 },
  ],
  offices: OFFICES,
  settings: {},
};
const TODAY = '2099-12-02'; // a Wednesday

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  api.preview.mockResolvedValue({ data: { outcome: 'approved', days: 1, dates: [] } });
  api.createRequest.mockResolvedValue({ data: { id: 9101, status: 'approved' } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

const flush = async () => { await act(async () => { vi.advanceTimersByTime(400); }); };
const travelSwitch = () => within(screen.getByTestId('travel-time')).getByRole('switch');
function bookSiteVisit({ office = '2' } = {}) {
  render(<BookTimeForm me={ME} today={TODAY} />);
  fireEvent.click(screen.getByRole('radio', { name: 'Site visit' }));
  fireEvent.change(screen.getByLabelText(/^Which office\?/), { target: { value: office } });
  fireEvent.click(screen.getByRole('button', { name: 'Today' }));
}

describe('the helpers', () => {
  test('preset: 30 min to your own office, 1.5 h elsewhere', () => {
    expect(travelPreset({ personOfficeId: 1, siteOfficeId: '1', offices: OFFICES })).toBe(30);
    expect(travelPreset({ personOfficeId: 1, siteOfficeId: '2', offices: OFFICES })).toBe(90);
    expect(travelPreset({ personOfficeId: null, siteOfficeId: 'other', offices: OFFICES })).toBe(90);
  });

  test('body, summary and problems', () => {
    const t = { ...emptyTravel(), on: true, outStart: '08:00', outMinutes: 90, backStart: '15:30', backMinutes: 90 };
    expect(travelBody(t)).toEqual({ travelOutStartMinute: 480, travelOutMinutes: 90, travelBackStartMinute: 930, travelBackMinutes: 90 });
    expect(travelBody({ ...t, backOn: false })).toEqual({ travelOutStartMinute: 480, travelOutMinutes: 90, travelBackStartMinute: null, travelBackMinutes: null });
    expect(travelBody({ ...t, on: false })).toEqual({ travelOutStartMinute: null, travelOutMinutes: null, travelBackStartMinute: null, travelBackMinutes: null });
    expect(travelSummary(t)).toBe('3 h travel, no tickets');
    // Review round 2: a leg on a non-working day is not counted, and the words say so (Sun 29 Nov – Wed 2 Dec 2099).
    expect(travelSummary(t, { startDate: '2099-11-29', endDate: '2099-12-02' })).toBe('1.5 h travel, no tickets (travel on a non-working day is not counted)');
    expect(travelSummary(t, { startDate: '2099-12-05', endDate: '2099-12-06' })).toBe('Travel on a non-working day only: no tickets held back');
    expect(travelProblem({ ...t, backStart: '09:00' })).toMatch(/before you get there/);
    expect(travelProblem({ ...t, backStart: '09:00' }, { single: false })).toBeNull();
  });

  test('a range draws the first day (travel, then on site) and the last (on site, then travel)', () => {
    const t = { ...emptyTravel(), on: true, outStart: '08:00', outMinutes: 90, backStart: '15:30', backMinutes: 90 };
    const days = travelDays(t, { startDate: '2099-12-01', endDate: '2099-12-03' });
    expect(days.map((d) => d.label.split(' · ')[0])).toEqual(['First day', 'Last day']);
    expect(days[0].segments).toEqual([{ kind: 'travel', from: 480, to: 570 }, { kind: 'site', from: 570, to: 1020 }]);
    expect(days[1].segments).toEqual([{ kind: 'site', from: 480, to: 930 }, { kind: 'travel', from: 930, to: 1020 }]);
  });
});

describe('the booking card', () => {
  test('only a site visit offers travel time; it starts off', () => {
    render(<BookTimeForm me={ME} today={TODAY} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Vacation' }));
    expect(screen.queryByTestId('travel-time')).toBeNull();
    fireEvent.click(screen.getByRole('radio', { name: 'Site visit' }));
    expect(screen.getByTestId('travel-time')).toHaveTextContent('4. Travel time (optional)');
    expect(screen.getByText('Tickets won\'t be assigned to you while you\'re travelling. On site, you stay available.')).toBeInTheDocument();
    expect(travelSwitch()).not.toBeChecked();
    expect(travelSwitch()).toHaveAccessibleName('4. Travel time (optional)');
    expect(screen.getByText('5. Note')).toBeInTheDocument();
  });

  test('a day with travel: the timeline, the summary, and the four fields sent', async () => {
    bookSiteVisit();
    await flush();
    const calls = api.preview.mock.calls.length;
    fireEvent.click(travelSwitch());
    const panel = screen.getByTestId('travel-panel');
    // Kelowna is not Ari's office: 1.5 h each way, back at 15:30.
    expect(within(panel).getByLabelText(/^Getting there: leave at/)).toHaveValue('08:00');
    expect(within(panel).getByLabelText(/^Coming back: leave site at/)).toHaveValue('15:30');
    expect(screen.getByTestId('travel-preset')).toHaveTextContent('Suggested 1.5 h each way.');
    const day = screen.getByTestId('travel-day');
    expect(day).toHaveTextContent('8:00 – 9:30Travelling · no tickets');
    expect(day).toHaveTextContent('9:30 – 15:30On site · available');
    expect(day).toHaveTextContent('15:30 – 17:00Travelling · no tickets');
    // The travel does not change the rules' dry run.
    await flush();
    expect(api.preview.mock.calls.length).toBe(calls);
    expect(await screen.findByTestId('request-check-amount')).toHaveTextContent('1 working day · Site visit · Kelowna · 3 h travel, no tickets ·');
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(api.createRequest).toHaveBeenCalledWith(expect.objectContaining({
      leaveTypeId: 4, siteOfficeId: 2, travelOutStartMinute: 480, travelOutMinutes: 90, travelBackStartMinute: 930, travelBackMinutes: 90,
    })));
  });

  test('to your own office the preset is 30 minutes; a change of length is kept', async () => {
    bookSiteVisit({ office: '1' });
    fireEvent.click(travelSwitch());
    expect(screen.getByRole('group', { name: 'Getting there, travel for' })).toHaveTextContent('30 min');
    expect(screen.getByRole('group', { name: 'Coming back, travel for' })).toHaveTextContent('30 min');
    expect(screen.getAllByText('30 min')).toHaveLength(2);
    expect(screen.getByTestId('travel-preset')).toHaveTextContent('Suggested 30 min each way: the site is your own office.');
    fireEvent.click(screen.getByRole('button', { name: 'Getting there: longer' }));
    expect(screen.getByRole('button', { name: 'Getting there: longer' }).previousSibling).toHaveTextContent('45 min');
    // Changed by hand: the preset no longer moves it, and the note goes.
    fireEvent.change(screen.getByLabelText(/^Which office\?/), { target: { value: '2' } });
    expect(screen.getByRole('button', { name: 'Getting there: longer' }).previousSibling).toHaveTextContent('45 min');
    expect(screen.queryByTestId('travel-preset')).toBeNull();
  });

  test('no coming back: only getting there is sent', async () => {
    bookSiteVisit();
    fireEvent.click(travelSwitch());
    fireEvent.click(screen.getByRole('checkbox', { name: 'Coming back' }));
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(api.createRequest).toHaveBeenCalled());
    const sent = api.createRequest.mock.calls[0][0];
    expect(sent).toMatchObject({ travelOutStartMinute: 480, travelOutMinutes: 90 });
    expect(sent).toMatchObject({ travelBackStartMinute: null, travelBackMinutes: null });
  });

  test('leaving the site before arriving says so and blocks Send', async () => {
    bookSiteVisit();
    fireEvent.click(travelSwitch());
    fireEvent.change(screen.getByLabelText(/^Coming back: leave site at/), { target: { value: '09:00' } });
    expect(screen.getByTestId('travel-problem')).toHaveTextContent('You leave the site before you get there');
    await flush();
    expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
  });

  test('review: times are in the person\'s own zone, and the day follows their shift', async () => {
    const torontoMe = { ...ME, person: { ...ME.person, timezone: 'America/Toronto', workStartTime: '08:30', workEndTime: '16:30' } };
    render(<BookTimeForm me={torontoMe} today={TODAY} />);
    fireEvent.click(screen.getByRole('radio', { name: 'Site visit' }));
    fireEvent.change(screen.getByLabelText(/^Which office\?/), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Today' }));
    fireEvent.click(travelSwitch());
    expect(screen.getByLabelText('Getting there: leave at (your time, Toronto)')).toHaveValue('08:30');
    // Back at the end of their 16:30 shift: leave the site 1.5 h before.
    expect(screen.getByLabelText('Coming back: leave site at (your time, Toronto)')).toHaveValue('15:00');
    expect(screen.getByTestId('travel-panel')).toHaveTextContent('Leave at (your time, Toronto)');
    expect(screen.getByTestId('travel-day')).toHaveTextContent('10:00 – 15:00On site · available');
  });

  test('review: My requests shows the travel after booking', async () => {
    const { default: MyRequestsList } = await import('./MyRequestsList');
    const types = new Map([[4, ME.leaveTypes[1]]]);
    render(<MyRequestsList requests={[{ id: 77, leaveTypeId: 4, startDate: '2099-12-02', endDate: '2099-12-02', dayPart: 'full', days: 1, status: 'approved', source: 'app', siteOfficeId: 2, travelOutStartMinute: 480, travelOutMinutes: 90, travelBackStartMinute: 930, travelBackMinutes: 90 }]} typeById={types} offices={OFFICES} onCancel={vi.fn()} onEdit={vi.fn()} />);
    expect(screen.getByTestId('my-request-travel-77')).toHaveTextContent('3 h travel, no tickets');
  });

  test('Coming up (My time) shows the travel, counting the person\'s own working week', async () => {
    const { default: ComingUpCard } = await import('./ComingUpCard');
    const types = new Map([[4, ME.leaveTypes[1]]]);
    // Tue 1 – Fri 4 Dec 2099, for someone who works Wednesday to Friday: getting there on Tuesday is not counted.
    const visit = { id: 78, leaveTypeId: 4, startDate: '2099-12-01', endDate: '2099-12-04', dayPart: 'full', days: 3, status: 'approved', source: 'app', siteOfficeId: 2, travelOutStartMinute: 480, travelOutMinutes: 90, travelBackStartMinute: 930, travelBackMinutes: 90 };
    const { unmount } = render(<ComingUpCard requests={[visit]} typeById={types} offices={OFFICES} today="2099-11-20" workdays={[3, 4, 5]} />);
    expect(screen.getByTestId('coming-up-78-travel')).toHaveTextContent('1.5 h travel, no tickets (travel on a non-working day is not counted)');
    unmount();
    // Without their week (Monday to Friday), both legs count.
    render(<ComingUpCard requests={[visit]} typeById={types} offices={OFFICES} today="2099-11-20" />);
    expect(screen.getByTestId('coming-up-78-travel')).toHaveTextContent('3 h travel, no tickets');
  });

  test('switched off again, nothing about travel is sent', async () => {
    bookSiteVisit();
    fireEvent.click(travelSwitch());
    fireEvent.click(travelSwitch());
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(api.createRequest).toHaveBeenCalled());
    // All four go as null: a change then clears the travel (left out, it would be kept).
    expect(api.createRequest.mock.calls[0][0]).toMatchObject({ travelOutStartMinute: null, travelOutMinutes: null, travelBackStartMinute: null, travelBackMinutes: null });
  });
});
