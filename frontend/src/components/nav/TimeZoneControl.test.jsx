/** @vitest-environment jsdom */
// eslint-disable-next-line no-unused-vars
import React from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const api = vi.hoisted(() => ({
  myTimeZone: vi.fn(),
  setPref: vi.fn(),
}));

vi.mock('../../services/api', () => ({
  ticketsAPI: { myTimeZone: api.myTimeZone },
  uiPreferencesAPI: { set: api.setPref, get: vi.fn() },
}));

const { default: TimeZoneControl } = await import('./TimeZoneControl');
const { _resetViewerTimeForTests, useViewerTime } = await import('../../utils/viewerTimeZone');

function Watcher() {
  const viewerTime = useViewerTime(null);
  return <span data-testid="watcher">{viewerTime?.zone || 'none'}</span>;
}

const profileToronto = { zone: 'America/Toronto', source: 'profile', preference: 'auto', profileZone: 'America/Toronto' };

beforeEach(() => {
  _resetViewerTimeForTests();
  api.myTimeZone.mockReset();
  api.setPref.mockReset();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// Makes "this computer" report a zone (Intl.DateTimeFormat().resolvedOptions().timeZone).
function stubComputerZone(zone) {
  const real = Intl.DateTimeFormat;
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation((...args) => {
    const f = new real(...args);
    const ro = f.resolvedOptions.bind(f);
    f.resolvedOptions = () => ({ ...ro(), timeZone: zone });
    return f;
  });
}

// The avatar menu's TIME ZONE section: "<zone> · automatic | your choice | from your trip to X" and a Change button.
describe('TimeZoneControl, avatar line', () => {
  test('a Vacation Pulse trip: Halifax · from your trip to Halifax', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: { zone: 'America/Halifax', source: 'trip', place: 'Halifax', preference: 'auto', profileZone: 'America/Vancouver' } });
    render(<TimeZoneControl />);
    await waitFor(() => expect(screen.getByTestId('time-zone-line')).toHaveTextContent('Halifax · from your trip to Halifax'));
    expect(screen.getByText('Time zone')).toBeInTheDocument(); // the section heading
  });

  test('the profile: Toronto · automatic, and Automatic in the picker says where it comes from', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: { ...profileToronto, automatic: { zone: 'America/Toronto', source: 'profile', place: null } } });
    render(<TimeZoneControl />);
    await waitFor(() => expect(screen.getByTestId('time-zone-line')).toHaveTextContent('Toronto · automatic'));
    fireEvent.click(screen.getByRole('menuitem'));
    expect(screen.getByTestId('time-zone-auto')).toHaveTextContent('Automatic — Toronto (from your profile)');
  });

  test('this computer: London · automatic, and the picker says so', async () => {
    stubComputerZone('Europe/London');
    api.myTimeZone.mockResolvedValue({ success: true, data: { zone: null, source: 'browser', preference: 'auto', profileZone: null } });
    render(<TimeZoneControl />);
    await waitFor(() => expect(screen.getByTestId('time-zone-line')).toHaveTextContent('London · automatic'));
    fireEvent.click(screen.getByRole('menuitem'));
    expect(screen.getByTestId('time-zone-auto')).toHaveTextContent('Automatic — London (from this computer)');
    vi.restoreAllMocks();
  });

  test('the Change link is a labelled, focusable button with the focus ring; Enter-click opens the picker and focus returns', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: profileToronto });
    render(<TimeZoneControl />);
    await waitFor(() => expect(screen.getByTestId('time-zone-line')).toHaveTextContent('Toronto'));
    expect(screen.getByText('Time zone').className).toContain('uppercase');
    const change = screen.getByRole('menuitem', { name: 'Change time zone' });
    expect(change.tagName).toBe('BUTTON');
    expect(change.tabIndex).toBe(0);
    expect(change.className).toContain('tp-focus-ring');
    expect(change.className).toContain('text-primary');
    change.focus();
    expect(change).toHaveFocus();
    fireEvent.click(change);
    expect(screen.getByRole('dialog', { name: 'Time zone' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByTestId('time-zone-auto'), { key: 'Escape' });
    await waitFor(() => expect(change).toHaveFocus());
  });

  test('Vancouver reads Pacific (UTC−7), never Mountain', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: { zone: 'America/Vancouver', source: 'preference', preference: 'America/Vancouver', profileZone: 'America/Vancouver' } });
    stubComputerZone('America/Vancouver');
    render(<TimeZoneControl />);
    await waitFor(() => expect(screen.getByTestId('time-zone-line')).toHaveTextContent('Pacific (UTC−7) · your choice'));
    fireEvent.click(screen.getByRole('menuitem'));
    expect(screen.getByTestId('time-zone-auto')).toHaveTextContent('Automatic — Pacific (UTC−7) (from your profile)');
    expect(screen.getByTestId('time-zone-option-America/Vancouver')).toHaveTextContent('Vancouver, Victoria, Kelowna');
    expect(screen.getByTestId('time-zone-option-America/Vancouver')).toHaveTextContent('Pacific (UTC−7)');
    expect(document.body.textContent).not.toMatch(/Mountain/);
    vi.restoreAllMocks();
  });

  test('picking a zone updates the line and every TicketTime listener at once', async () => {
    api.myTimeZone
      .mockResolvedValueOnce({ success: true, data: profileToronto })
      .mockResolvedValueOnce({ success: true, data: { zone: 'Australia/Sydney', source: 'preference', preference: 'Australia/Sydney', profileZone: 'America/Toronto' } });
    api.setPref.mockResolvedValue({ success: true });
    render(<><TimeZoneControl /><Watcher /></>);
    await waitFor(() => expect(screen.getByTestId('time-zone-line')).toHaveTextContent('Toronto · automatic'));
    fireEvent.click(screen.getByRole('menuitem'));
    fireEvent.change(screen.getByPlaceholderText('Search a city or zone'), { target: { value: 'sydney' } });
    await act(async () => { fireEvent.click(screen.getByTestId('time-zone-option-Australia/Sydney')); });
    await waitFor(() => expect(screen.getByTestId('time-zone-line')).toHaveTextContent('Sydney · your choice'));
    expect(screen.getByTestId('watcher')).toHaveTextContent('Australia/Sydney');
  });
});

// QA 12-17 #1 — "Time zone" in the account menu.
describe('TimeZoneControl', () => {
  test('loads: Automatic · the trip city, with why', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: { zone: 'America/Halifax', source: 'trip', place: 'Halifax', preference: 'auto', profileZone: 'America/Vancouver' } });
    render(<TimeZoneControl variant="row" />);
    await waitFor(() => expect(screen.getByTestId('time-zone-value')).toHaveTextContent('Automatic · Halifax'));
    expect(screen.getByText('from your Vacation Pulse trip to Halifax')).toBeInTheDocument();
  });

  test('a saved zone shows as the zone, set by you', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: { zone: 'America/St_Johns', source: 'preference', preference: 'America/St_Johns', profileZone: null } });
    render(<TimeZoneControl variant="row" />);
    await waitFor(() => expect(screen.getByTestId('time-zone-value')).toHaveTextContent("St. John's"));
    expect(screen.getByText('set by you')).toBeInTheDocument();
  });

  test('picking a zone saves ui.timeZone, and the ticket pages hear of it at once', async () => {
    api.myTimeZone
      .mockResolvedValueOnce({ success: true, data: { zone: 'America/Vancouver', source: 'profile', preference: 'auto', profileZone: 'America/Vancouver', automatic: { zone: 'America/Vancouver', source: 'profile', place: null } } })
      .mockResolvedValueOnce({ success: true, data: { zone: 'Australia/Sydney', source: 'preference', preference: 'Australia/Sydney', profileZone: 'America/Vancouver' } });
    api.setPref.mockResolvedValue({ success: true });
    render(<><TimeZoneControl variant="row" /><Watcher /></>);
    await waitFor(() => expect(api.myTimeZone).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getByRole('menuitem'));
    expect(screen.getByRole('dialog', { name: 'Time zone' })).toBeInTheDocument();
    expect(screen.getByTestId('time-zone-auto')).toHaveAttribute('aria-selected', 'true');

    fireEvent.change(screen.getByPlaceholderText('Search a city or zone'), { target: { value: 'sydney' } });
    await act(async () => { fireEvent.click(screen.getByTestId('time-zone-option-Australia/Sydney')); });

    expect(api.setPref).toHaveBeenCalledWith('ui.timeZone', 'Australia/Sydney');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByTestId('time-zone-value')).toHaveTextContent('Sydney');
    expect(screen.getByTestId('watcher')).toHaveTextContent('Australia/Sydney');
    // focus returns to the row that opened the picker
    await waitFor(() => expect(screen.getByRole('menuitem')).toHaveFocus());
  });

  test('choosing Automatic saves "auto"', async () => {
    api.myTimeZone
      .mockResolvedValueOnce({ success: true, data: { zone: 'Europe/London', source: 'preference', preference: 'Europe/London', profileZone: 'America/Toronto', automatic: { zone: 'America/Toronto', source: 'profile', place: null } } })
      .mockResolvedValueOnce({ success: true, data: profileToronto });
    api.setPref.mockResolvedValue({ success: true });
    render(<TimeZoneControl variant="row" />);
    await waitFor(() => expect(screen.getByTestId('time-zone-value')).toHaveTextContent('London'));
    fireEvent.click(screen.getByRole('menuitem'));
    expect(screen.getByTestId('time-zone-auto')).toHaveTextContent('Automatic — Toronto (from your profile)');
    await act(async () => { fireEvent.click(screen.getByTestId('time-zone-auto')); });
    expect(api.setPref).toHaveBeenCalledWith('ui.timeZone', 'auto');
    await waitFor(() => expect(screen.getByTestId('time-zone-value')).toHaveTextContent('Automatic · Toronto'));
  });

  test('a failed save says so and keeps the picker open', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: profileToronto });
    api.setPref.mockRejectedValue(new Error('Network Error'));
    render(<TimeZoneControl variant="row" />);
    await waitFor(() => expect(api.myTimeZone).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('menuitem'));
    await act(async () => { fireEvent.click(screen.getByTestId('time-zone-option-Europe/London')); });
    expect(screen.getByRole('alert')).toHaveTextContent('Network Error');
    expect(screen.getByRole('alert')).toHaveClass('text-destructive');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  test('one listbox: roving tabindex, arrows move, Enter picks; Escape closes and focus returns', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: profileToronto });
    api.setPref.mockResolvedValue({ success: true });
    render(<TimeZoneControl variant="row" />);
    await waitFor(() => expect(api.myTimeZone).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('menuitem'));

    expect(screen.getAllByRole('listbox')).toHaveLength(1);
    expect(screen.queryByRole('radiogroup')).toBeNull();
    // fine pointer: the search has focus
    expect(screen.getByPlaceholderText('Search a city or zone')).toHaveFocus();
    const options = screen.getAllByRole('option');
    expect(options.filter((o) => o.tabIndex === 0)).toHaveLength(1);
    expect(screen.getByTestId('time-zone-auto').tabIndex).toBe(0);

    fireEvent.keyDown(screen.getByPlaceholderText('Search a city or zone'), { key: 'ArrowDown' });
    expect(screen.getByTestId('time-zone-auto')).toHaveFocus();
    fireEvent.keyDown(screen.getByTestId('time-zone-auto'), { key: 'ArrowDown' });
    const vancouver = screen.getByTestId('time-zone-option-America/Vancouver');
    expect(vancouver).toHaveFocus();
    expect(vancouver.tabIndex).toBe(0);
    expect(screen.getByTestId('time-zone-auto').tabIndex).toBe(-1);

    fireEvent.keyDown(vancouver, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(screen.getByRole('menuitem')).toHaveFocus());

    fireEvent.click(screen.getByRole('menuitem'));
    fireEvent.keyDown(screen.getByPlaceholderText('Search a city or zone'), { key: 'ArrowDown' });
    fireEvent.keyDown(screen.getByTestId('time-zone-auto'), { key: 'End' });
    const last = screen.getAllByRole('option').at(-1);
    expect(last).toHaveFocus();
    await act(async () => { fireEvent.keyDown(last, { key: 'Enter' }); });
    expect(api.setPref).toHaveBeenCalledWith('ui.timeZone', 'UTC');
  });

  test('Tab stays inside the dialog', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: profileToronto });
    render(<TimeZoneControl variant="row" />);
    await waitFor(() => expect(api.myTimeZone).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('menuitem'));
    const close = screen.getByRole('button', { name: 'Close' });
    const auto = screen.getByTestId('time-zone-auto');
    auto.focus();
    fireEvent.keyDown(auto, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: 'Tab', shiftKey: true });
    expect(auto).toHaveFocus();
  });

  test('touch screens: the search is not focused (no keyboard pop-up); the chosen option is', async () => {
    vi.stubGlobal('matchMedia', (q) => ({ matches: q.includes('coarse'), media: q, addEventListener() {}, removeEventListener() {} }));
    api.myTimeZone.mockResolvedValue({ success: true, data: profileToronto });
    render(<TimeZoneControl variant="row" />);
    await waitFor(() => expect(api.myTimeZone).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('menuitem'));
    expect(screen.getByPlaceholderText('Search a city or zone')).not.toHaveFocus();
    expect(screen.getByTestId('time-zone-auto')).toHaveFocus();
  });
});
