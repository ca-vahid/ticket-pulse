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

afterEach(() => { cleanup(); ws.list = [{ id: 1 }]; });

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

  test('on /search the box shows the page text; Enter with the same text still pushes a commit', () => {
    renderAt('/search?q=printer&area=tickets');
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    expect(box).toHaveValue('printer');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(screen.getByTestId('loc').textContent).toBe('/search?q=printer');
    expect(screen.getByTestId('nav').textContent).toBe('PUSH');
    expect(Number(screen.getByTestId('state').textContent)).toBeGreaterThan(0);
  });
});
