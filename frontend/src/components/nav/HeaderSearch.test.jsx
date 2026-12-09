/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigationType } from 'react-router-dom';

const ws = vi.hoisted(() => ({ list: [{ id: 1 }] }));
vi.mock('../../services/api', () => ({
  searchAPI: { global: vi.fn(() => new Promise(() => {})), getSettings: vi.fn(() => Promise.reject(new Error('none'))) },
  uiPreferencesAPI: { get: vi.fn(() => Promise.resolve({ value: [] })), set: vi.fn(() => Promise.resolve({})) },
  ticketsAPI: { requesterPhoto: vi.fn(() => Promise.resolve({ photoUrl: null })) },
}));
vi.mock('../../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'IT' }, availableWorkspaces: ws.list, switchWorkspace: vi.fn() }),
}));

import HeaderSearch from './HeaderSearch';
import { SEARCH_IDLE_MS } from '../tickets/TicketSearchBox';
import { searchAPI } from '../../services/api';

function Probe() {
  const location = useLocation();
  const type = useNavigationType();
  return (
    <>
      <output data-testid="loc">{location.pathname}{location.search}</output>
      <output data-testid="nav">{type}</output>
      <output data-testid="state">{location.state?.commit ?? ''}</output>
    </>
  );
}

afterEach(() => { cleanup(); ws.list = [{ id: 1 }]; vi.clearAllMocks(); });

function renderAt(path) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <HeaderSearch />
      <Routes>
        <Route path="*" element={<Probe />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('HeaderSearch (Dec 2026: Enter opens the results page)', () => {
  test('Enter from any page opens the results page with the text', () => {
    renderAt('/dashboard');
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'vpn' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByTestId('loc').textContent).toBe('/search?q=vpn');
    expect(screen.getByTestId('nav').textContent).toBe('PUSH');
  });

  test('Enter carries the all-workspaces scope and all history', () => {
    ws.list = [{ id: 1 }, { id: 2 }];
    renderAt('/dashboard');
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'vpn' } });
    fireEvent.click(screen.getByLabelText(/All my workspaces/));
    fireEvent.click(screen.getByTestId('search-scope-link'));
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByTestId('loc').textContent).toBe('/search?q=vpn&scope=all&history=all');
  });

  test('on the queue the box mirrors the URL text and Enter opens the results page', () => {
    renderAt('/tickets?status=Open&q=printer');
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    expect(box).toHaveValue('printer');
    fireEvent.change(box, { target: { value: 'scanner' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByTestId('loc').textContent).toBe('/search?q=scanner');
  });

  test('on /search the header does not copy the page text, so it never runs the page\'s search again', async () => {
    renderAt('/search?q=printer&area=tickets');
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    expect(box).toHaveValue('');
    await new Promise((r) => { setTimeout(r, SEARCH_IDLE_MS + 50); });
    expect(searchAPI.global).not.toHaveBeenCalled();
  });

  test('on /search, Enter with the same text in the header still pushes a commit', () => {
    renderAt('/search?q=printer&area=tickets');
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'printer' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByTestId('loc').textContent).toBe('/search?q=printer');
    expect(screen.getByTestId('nav').textContent).toBe('PUSH');
    expect(Number(screen.getByTestId('state').textContent)).toBeGreaterThan(0);
    // The text moved into the page's box; the header one empties.
    expect(box).toHaveValue('');
  });

  test('the × on the queue clears the queue\'s text filter in place, keeping the other filters', () => {
    renderAt('/tickets?status=Open&q=printer&page=3');
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    expect(box).toHaveValue('printer');
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByTestId('loc').textContent).toBe('/tickets?status=Open');
    expect(screen.getByTestId('nav').textContent).toBe('REPLACE');
    expect(box).toHaveValue('');
  });

  test('a department row opens the list on the dropdown\'s scope (every status, its created window)', async () => {
    searchAPI.global.mockImplementation((q, types) => (types === undefined
      ? Promise.resolve({ data: { sections: { departments: [{ name: 'Finance' }] }, totals: {}, totalsCapped: {} } })
      : new Promise(() => {})));
    renderAt('/dashboard');
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'fin' } });
    fireEvent.click(await screen.findByText('filter the list →'));
    expect(screen.getByTestId('loc').textContent).toBe('/tickets?q=Finance&status=any&created=365d');
    searchAPI.global.mockImplementation(() => new Promise(() => {}));
  });

  test('the × away from the queue goes nowhere', () => {
    renderAt('/dashboard');
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'vpn' } });
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    expect(screen.getByTestId('loc').textContent).toBe('/dashboard');
    expect(box).toHaveValue('');
  });
});
