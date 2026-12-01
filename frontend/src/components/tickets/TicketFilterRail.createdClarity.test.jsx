/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// QA 11-30: the Created section says which chips are the date WINDOW (hides
// finished tickets only) and which are strict created ranges, and every
// calendar preset tells its exact days on hover.
vi.mock('../../services/api', () => ({
  ticketsAPI: new Proxy({}, { get: () => () => new Promise(() => {}) }),
}));
vi.mock('../../hooks/useTicketTypes', () => ({
  useTicketTypes: () => ({ activeTypes: [], types: [], defaultType: null, typeByName: () => null, loading: false, refresh: vi.fn() }),
}));

import TicketFilterRail from './TicketFilterRail';
import { createdRangeTitle, windowChipTitle, WINDOW_CHOICES } from './createdWindow';

const META = { workspaceId: 1, technicians: [], groups: [], categoryTree: [], actor: {} };
const WIN = { key: '30d', custom: false, applied: true, statsKey: '30d', searching: false };

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function openCreated() {
  fireEvent.click(screen.getByRole('button', { name: /Created/ }));
}

describe('Created section clarity (QA 11-30)', () => {
  test('the window chips carry a caption and a plain tooltip each', () => {
    render(
      <MemoryRouter initialEntries={['/tickets']}>
        <TicketFilterRail meta={META} createdWindow={WIN} onCreatedWindow={vi.fn()} />
      </MemoryRouter>,
    );
    openCreated();
    expect(screen.getByTestId('rail-window-caption')).toHaveTextContent('Show finished tickets from the last');
    const group = screen.getByRole('group', { name: 'Show finished tickets from the last' });
    expect(group).toBe(screen.getByTestId('rail-window'));
    expect(within(group).getByRole('button', { name: '7 days' })).toHaveAttribute(
      'title',
      'Hides finished tickets created more than 7 days ago. Open and pending tickets always show.',
    );
    expect(within(group).getByRole('button', { name: 'All time' })).toHaveAttribute('title', 'Shows every ticket, whatever its age.');
    expect(screen.getByText('Open and pending tickets always show, whatever their age.')).toBeInTheDocument();
  });

  test('calendar presets sit under "Exact dates" with their days in the tooltip', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 30, 10, 0, 0)); // Mon 30 Nov 2026, local
    render(
      <MemoryRouter initialEntries={['/tickets']}>
        <TicketFilterRail meta={META} createdWindow={WIN} onCreatedWindow={vi.fn()} />
      </MemoryRouter>,
    );
    openCreated();
    const presets = screen.getByRole('group', { name: 'Exact dates' });
    expect(within(presets).getByRole('button', { name: 'Last week' })).toHaveAttribute('title', 'Created Mon 23 Nov – Sun 29 Nov');
    expect(within(presets).getByRole('button', { name: 'This month' })).toHaveAttribute('title', 'Created Sun 1 Nov – Mon 30 Nov');
    expect(within(presets).getByRole('button', { name: 'Today' })).toHaveAttribute('title', 'Created Mon 30 Nov');
    expect(within(presets).getByRole('button', { name: 'Last month' })).toHaveAttribute('title', 'Created Thu 1 Oct – Sat 31 Oct');
  });

  test('picking a preset keeps the selected-range line', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 30, 10, 0, 0));
    render(
      <MemoryRouter initialEntries={['/tickets?createdFrom=2026-11-23&createdTo=2026-11-29']}>
        <TicketFilterRail meta={META} />
      </MemoryRouter>,
    );
    expect(screen.getByText('2026-11-23 → 2026-11-29')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Last week' })).toHaveClass('font-semibold');
  });
});

describe('createdWindow tooltip helpers', () => {
  test('every window choice has a sentence', () => {
    for (const c of WINDOW_CHOICES) expect(windowChipTitle(c)).toMatch(/\.$/);
    expect(windowChipTitle(null)).toBe('');
  });

  test('a range outside this year shows the year', () => {
    const now = new Date(2027, 0, 4);
    expect(createdRangeTitle(new Date(2026, 11, 1), new Date(2026, 11, 31), now)).toBe('Created Tue 1 Dec 2026 – Thu 31 Dec 2026');
  });
});
