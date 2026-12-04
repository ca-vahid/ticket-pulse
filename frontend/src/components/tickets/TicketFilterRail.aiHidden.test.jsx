/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../services/api', () => ({
  ticketsAPI: new Proxy({}, { get: () => () => new Promise(() => {}) }),
}));
vi.mock('../../hooks/useTicketTypes', () => ({
  useTicketTypes: () => ({ activeTypes: [], types: [], defaultType: null, typeByName: () => null, loading: false, refresh: vi.fn() }),
}));

import TicketFilterRail from './TicketFilterRail';

const META = { workspaceId: 1, technicians: [], groups: [], categoryTree: [], actor: {} };

afterEach(cleanup);

// QA 12-03 #1 (review): the "Awaiting AI approval" view lists exactly the
// tickets with a pending AI suggestion, so it goes when the viewer may not see them.
describe('TicketFilterRail "Awaiting AI approval" view', () => {
  test('shown by default (canSeeAi)', () => {
    render(<MemoryRouter><TicketFilterRail meta={META} stats={{ awaitingApproval: 2 }} /></MemoryRouter>);
    expect(screen.getByRole('button', { name: /Awaiting AI approval/ })).toBeInTheDocument();
  });

  test('hidden when the viewer may not see AI suggestions', () => {
    render(<MemoryRouter><TicketFilterRail meta={META} stats={{ awaitingApproval: 2 }} canSeeAi={false} /></MemoryRouter>);
    expect(screen.queryByRole('button', { name: /Awaiting AI approval/ })).not.toBeInTheDocument();
  });
});
