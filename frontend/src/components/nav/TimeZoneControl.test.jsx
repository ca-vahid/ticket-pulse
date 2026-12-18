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

// QA 12-17 #1 — "Time zone" in the account menu.
describe('TimeZoneControl', () => {
  test('loads: Automatic · the trip city, with why', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: { zone: 'America/Halifax', source: 'trip', place: 'Halifax', preference: 'auto', profileZone: 'America/Vancouver' } });
    render(<TimeZoneControl />);
    await waitFor(() => expect(screen.getByTestId('time-zone-value')).toHaveTextContent('Automatic · Halifax'));
    expect(screen.getByText('from your Vacation Pulse trip to Halifax')).toBeInTheDocument();
  });

  test('a saved zone shows as the zone, set by you', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: { zone: 'America/St_Johns', source: 'preference', preference: 'America/St_Johns', profileZone: null } });
    render(<TimeZoneControl />);
    await waitFor(() => expect(screen.getByTestId('time-zone-value')).toHaveTextContent("St. John's"));
    expect(screen.getByText('set by you')).toBeInTheDocument();
  });

  test('picking a zone saves ui.timeZone, and the ticket pages hear of it at once', async () => {
    api.myTimeZone
      .mockResolvedValueOnce({ success: true, data: { zone: 'America/Vancouver', source: 'profile', preference: 'auto', profileZone: 'America/Vancouver', automatic: { zone: 'America/Vancouver', source: 'profile', place: null } } })
      .mockResolvedValueOnce({ success: true, data: { zone: 'Australia/Sydney', source: 'preference', preference: 'Australia/Sydney', profileZone: 'America/Vancouver' } });
    api.setPref.mockResolvedValue({ success: true });
    render(<><TimeZoneControl /><Watcher /></>);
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
    render(<TimeZoneControl />);
    await waitFor(() => expect(screen.getByTestId('time-zone-value')).toHaveTextContent('London'));
    fireEvent.click(screen.getByRole('menuitem'));
    expect(screen.getByTestId('time-zone-auto')).toHaveTextContent('Now Toronto, your profile');
    await act(async () => { fireEvent.click(screen.getByTestId('time-zone-auto')); });
    expect(api.setPref).toHaveBeenCalledWith('ui.timeZone', 'auto');
    await waitFor(() => expect(screen.getByTestId('time-zone-value')).toHaveTextContent('Automatic · Toronto'));
  });

  test('a failed save says so and keeps the picker open', async () => {
    api.myTimeZone.mockResolvedValue({ success: true, data: profileToronto });
    api.setPref.mockRejectedValue(new Error('Network Error'));
    render(<TimeZoneControl />);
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
    render(<TimeZoneControl />);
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
    render(<TimeZoneControl />);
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
    render(<TimeZoneControl />);
    await waitFor(() => expect(api.myTimeZone).toHaveBeenCalled());
    fireEvent.click(screen.getByRole('menuitem'));
    expect(screen.getByPlaceholderText('Search a city or zone')).not.toHaveFocus();
    expect(screen.getByTestId('time-zone-auto')).toHaveFocus();
  });
});
