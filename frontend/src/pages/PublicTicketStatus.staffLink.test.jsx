/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Q2 (18 Dec 2026): "Open in Ticket Pulse" on the public status page, only
// for a signed-in person with access. Everyone else sees the page as before.

const apiMock = vi.hoisted(() => ({ get: vi.fn(), staffLink: vi.fn() }));
vi.mock('../services/api', () => ({ publicTicketStatusAPI: apiMock }));

import PublicTicketStatus from './PublicTicketStatus';

const payload = {
  workspace: { name: 'IT', timezone: 'America/Vancouver' },
  ticket: {
    displayRef: 'TP-10018', origin: 'ticketpulse', subject: 'Laptop dock does not wake the screens', status: 'Open', statusTone: 'open',
    requester: null, assignedAgent: { name: 'Sam Okafor', photoUrl: null }, createdAt: '2026-10-14T16:00:00.000Z',
  },
  timeline: [{ key: 'received', label: 'Received', at: '2026-10-14T16:00:00.000Z' }],
  eta: {},
  branding: { brandName: 'Example IT Help', accentColor: '#2563eb', logoDataUrl: null },
  link: { expiresAt: null },
  publicActions: {},
  settings: { showRequesterName: false, manualRefreshOnly: true },
  refreshedAt: '2026-10-15T17:00:00.000Z',
};

const renderPage = () => render(
  <MemoryRouter initialEntries={['/ticket-status/tok']}>
    <Routes><Route path="/ticket-status/:token" element={<PublicTicketStatus />} /></Routes>
  </MemoryRouter>,
);
const notFound = () => Object.assign(new Error('Not found'), { status: 404 });

let consoleError;
beforeEach(() => {
  apiMock.get.mockReset();
  apiMock.staffLink.mockReset();
  apiMock.get.mockResolvedValue({ data: payload });
  consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => { cleanup(); consoleError.mockRestore(); });

describe('Open in Ticket Pulse', () => {
  test('signed in with access → the link, to the path the server gave, after the page loaded', async () => {
    apiMock.staffLink.mockResolvedValue({ data: { path: '/it/TP-10018' } });
    renderPage();
    const link = await screen.findByTestId('staff-link');
    expect(link).toHaveTextContent('Open in Ticket Pulse');
    expect(link).toHaveAttribute('href', '/it/TP-10018');
    expect(apiMock.staffLink).toHaveBeenCalledTimes(1);
    expect(apiMock.staffLink).toHaveBeenCalledWith('tok');
    expect(apiMock.get.mock.invocationCallOrder[0]).toBeLessThan(apiMock.staffLink.mock.invocationCallOrder[0]);
  });

  test.each([
    ['signed in without access', notFound()],
    ['no session', notFound()],
    ['expired or invalid token', notFound()],
  ])('%s → nothing, and no console error', async (_label, err) => {
    apiMock.staffLink.mockRejectedValue(err);
    renderPage();
    await screen.findByTestId('ticket-ref');
    await waitFor(() => expect(apiMock.staffLink).toHaveBeenCalled());
    await new Promise((r) => { setTimeout(r, 0); });
    expect(screen.queryByTestId('staff-link')).toBeNull();
    expect(consoleError).not.toHaveBeenCalled();
  });

  test('a path that is not an app path is never linked', async () => {
    apiMock.staffLink.mockResolvedValue({ data: { path: 'https://elsewhere.example.com/x' } });
    renderPage();
    await screen.findByTestId('ticket-ref');
    await waitFor(() => expect(apiMock.staffLink).toHaveBeenCalled());
    expect(screen.queryByTestId('staff-link')).toBeNull();
  });

  test('the public page itself is unchanged: same call, the page stays light', async () => {
    apiMock.staffLink.mockRejectedValue(notFound());
    const { container } = renderPage();
    await screen.findByTestId('ticket-ref');
    expect(apiMock.get).toHaveBeenCalledWith('tok');
    expect(container.querySelector('main')).toHaveClass('tp-light');
  });

  test('the page that failed to load asks for nothing', async () => {
    apiMock.get.mockRejectedValue(Object.assign(new Error('gone'), { status: 403 }));
    renderPage();
    await screen.findByText('This link is no longer active');
    expect(apiMock.staffLink).not.toHaveBeenCalled();
  });
});
