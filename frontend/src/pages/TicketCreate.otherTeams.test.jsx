/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TicketCreate from './TicketCreate';

// QA 11-30: a workspace whose assignee list shows a "Hand over to <team>" row
// hands work to that team — the New ticket "Assign to…" list leaves out its
// assignable-only people. Invented names only.
const { metaRef } = vi.hoisted(() => ({ metaRef: { value: null } }));

vi.mock('../services/api', () => ({
  ticketsAPI: {
    meta: vi.fn(() => Promise.resolve({ data: metaRef.value })),
    createTemplates: vi.fn(() => Promise.resolve({ data: [] })),
    customFieldDefinitions: vi.fn(() => Promise.resolve({ data: [] })),
    requesterSearch: vi.fn(() => Promise.resolve({ data: { requesters: [], directory: [] } })),
    requesterPhoto: vi.fn(() => Promise.resolve({ data: {} })),
    requesterStats: vi.fn(() => Promise.resolve({ data: {} })),
    create: vi.fn(() => Promise.resolve({ data: { id: 9, displayRef: 'TP-9' } })),
    uploadAttachments: vi.fn(() => Promise.resolve({})),
  },
}));
vi.mock('../components/AppHeader', () => ({ default: () => <div>AppHeader</div> }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../components/tickets/RichTextEditor', () => ({
  default: () => <div data-testid="rte" />,
  isRichContent: () => false,
}));
vi.mock('../components/tickets/CcChips', () => ({ default: () => <div data-testid="cc" /> }));
vi.mock('../components/tickets/StagedFileChip', () => ({ default: () => null }));
vi.mock('../components/tickets/ImageMarkupModal', () => ({ default: () => null }));
vi.mock('../hooks/useTicketTypes', () => ({
  useTicketTypes: () => ({ activeTypes: [], defaultType: null }),
}));

afterEach(() => { cleanup(); vi.clearAllMocks(); });

const HAND_OVER = { id: 3, label: 'Example Solutions Team', email: 'solutions@example.com', handover: true, showInAssignee: true, notifyRequester: true };

function setMeta(extra = {}) {
  metaRef.value = {
    nativeTicketingEnabled: true,
    actor: { technicianId: 7 },
    technicians: [
      { id: 7, name: 'Cora Example' },
      { id: 50, name: 'Sam Example', assignableOnly: true },
    ],
    categoryTree: [],
    categoryGroupLinks: [],
    groups: [],
    tags: [],
    ...extra,
  };
}

async function memberOptions() {
  render(
    <MemoryRouter initialEntries={['/tickets/new']}>
      <Routes><Route path="/tickets/new" element={<TicketCreate />} /></Routes>
    </MemoryRouter>,
  );
  const select = await screen.findByLabelText('Member to assign');
  await waitFor(() => expect(within(select).getByRole('option', { name: 'Cora Example' })).toBeInTheDocument());
  return within(select).getAllByRole('option').map((o) => o.textContent);
}

describe('TicketCreate "Assign to…" and other teams', () => {
  test('with a hand-over row, assignable-only people are not offered', async () => {
    setMeta({ teamForwards: [HAND_OVER] });
    expect(await memberOptions()).toEqual(['Choose…', 'Cora Example']);
  });

  test('without one they are', async () => {
    setMeta();
    expect(await memberOptions()).toEqual(['Choose…', 'Cora Example', 'Sam Example']);
  });
});
