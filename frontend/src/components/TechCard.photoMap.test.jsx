/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TechCard from './TechCard';
import { mergePeoplePhotos } from '../services/api';

vi.mock('../hooks/usePrefetch', () => ({ prefetchTechDetail: vi.fn() }));

afterEach(cleanup);

// Perf Phase 2C: /api/dashboard rows no longer carry photoUrl; dashboardAPI
// merges it from the shared photo map. The card shows the photo when the map
// has one and the initials circle when it does not.
const base = {
  totalTicketsToday: 1, selfPickedToday: 0, appAssignedToday: 0, assignedToday: 1, closedToday: 0,
  rejectedThisPeriod: 0, csatCount: 0, csatAverage: null, openOnlyCount: 1, pendingCount: 0, openTicketCount: 1,
};
const response = {
  success: true,
  data: {
    technicians: [
      { ...base, id: 42, name: 'Avery Chen', email: 'avery@example.com' },
      { ...base, id: 43, name: 'Robin Lee', email: 'robin@example.com' },
    ],
  },
};

describe('dashboard TechCard avatars from the photo map', () => {
  test('photo from the map; initials when the map has none', () => {
    const merged = mergePeoplePhotos(response, new Map([[42, 'data:image/png;base64,AVERY']]));
    const [avery, robin] = merged.data.technicians;

    render(<MemoryRouter><TechCard technician={avery} viewMode="daily" /></MemoryRouter>);
    const averyLink = screen.getByRole('button', { name: "Open Avery Chen's agent page" });
    expect(within(averyLink).getByRole('img')).toHaveAttribute('src', 'data:image/png;base64,AVERY');
    cleanup();

    render(<MemoryRouter><TechCard technician={robin} viewMode="daily" /></MemoryRouter>);
    const robinLink = screen.getByRole('button', { name: "Open Robin Lee's agent page" });
    expect(within(robinLink).queryByRole('img')).toBeNull();
    expect(robinLink).toHaveTextContent('RL');
  });
});
