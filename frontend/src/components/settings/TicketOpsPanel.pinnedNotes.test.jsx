/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { PinnedNotesSection } from './TicketOpsPanel';
import { ticketsAPI } from '../../services/api';

// QA 12-07 #1 — Settings → Ticket Ops → Pinned notes: the per-workspace switch (default off).

vi.mock('../../services/api', () => ({
  settingsAPI: {},
  ticketsAPI: {
    getPinnedNotesSettings: vi.fn(() => Promise.resolve({ data: { data: { enabled: false } } })),
    updatePinnedNotesSettings: vi.fn((v) => Promise.resolve({ data: { data: { enabled: v } } })),
  },
  workspaceAPI: {},
}));
vi.mock('../../hooks/useTicketTypes', () => ({
  useTicketTypes: () => ({ types: [], activeTypes: [], defaultType: null, refresh: vi.fn() }),
  invalidateTicketTypesCache: vi.fn(),
}));
vi.mock('../../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ currentWorkspace: { id: 1 } }) }));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe('PinnedNotesSection', () => {
  test('off by default, says what it does, and flipping it saves', async () => {
    render(<PinnedNotesSection />);
    const sw = await screen.findByRole('switch', { name: 'Pinned notes off' });
    await waitFor(() => expect(sw).toBeEnabled());
    expect(screen.getByText('Pinned notes — agents can pin an internal note to the top of a ticket')).toBeInTheDocument();
    fireEvent.click(sw);
    await waitFor(() => expect(ticketsAPI.updatePinnedNotesSettings).toHaveBeenCalledWith(true));
    await waitFor(() => expect(screen.getByRole('switch', { name: 'Pinned notes on' })).toHaveAttribute('aria-checked', 'true'));
  });

  test('a refused save shows the server message', async () => {
    ticketsAPI.updatePinnedNotesSettings.mockRejectedValueOnce({ response: { data: { message: 'Changing pinned notes requires admin access.' } } });
    render(<PinnedNotesSection />);
    const sw = await screen.findByRole('switch', { name: 'Pinned notes off' });
    await waitFor(() => expect(sw).toBeEnabled());
    fireEvent.click(sw);
    expect(await screen.findByRole('alert')).toHaveTextContent('requires admin access');
  });
});
