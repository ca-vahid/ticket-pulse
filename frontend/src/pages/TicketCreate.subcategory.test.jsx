/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TicketCreate from './TicketCreate';

// QA 12-01 #1: the Subcategory field shows whenever the workspace has
// subcategories — before a category is chosen it reads "Pick a category first".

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

const FIELDS = ['requester', 'subject', 'description', 'type', 'priority', 'category', 'subcategory', 'source', 'group', 'tags', 'cc', 'attachments'];

function setMeta(categoryTree) {
  metaRef.value = {
    nativeTicketingEnabled: true,
    actor: { technicianId: 7 },
    technicians: [],
    categoryTree,
    categoryGroupLinks: [],
    groups: [],
    tags: [],
    form: {
      fields: FIELDS.map((key, i) => ({ key, visible: true, required: false, defaultValue: null, sortOrder: i, locked: key === 'requester' || key === 'subject' })),
      defaultSource: 103,
      defaultGroup: null,
      defaults: { notifyRequester: true, aiClassify: false, assignMode: 'none' },
    },
  };
}

async function renderPage() {
  render(
    <MemoryRouter initialEntries={['/tickets/new']}>
      <Routes>
        <Route path="/tickets/new" element={<TicketCreate />} />
      </Routes>
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByLabelText('Category')).toBeInTheDocument());
}

const TREE = [
  { id: 1, name: 'Building', subcategories: [{ id: 11, name: 'Lighting' }, { id: 12, name: 'Heating' }] },
  { id: 2, name: 'Parking', subcategories: [] },
];

describe('TicketCreate — Subcategory always visible (QA 12-01 #1)', () => {
  test('before a category is chosen it is there, disabled, and says to pick a category first', async () => {
    setMeta(TREE);
    await renderPage();
    // The workspace default (aiClassify off) lands right after meta loads.
    await waitFor(() => expect(screen.getByLabelText('Subcategory')).toHaveDisplayValue('Pick a category first'));
    expect(screen.getByLabelText('Subcategory')).toBeDisabled();
  });

  test('a category with subcategories enables the list; one without says "No subcategories"', async () => {
    setMeta(TREE);
    await renderPage();
    fireEvent.change(screen.getByLabelText('Category'), { target: { value: '1' } });
    const sub = screen.getByLabelText('Subcategory');
    expect(sub).not.toBeDisabled();
    expect(sub).toHaveDisplayValue('Choose a subcategory');
    expect(screen.getByRole('option', { name: 'Lighting' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Category'), { target: { value: '2' } });
    expect(screen.getByLabelText('Subcategory')).toBeDisabled();
    expect(screen.getByLabelText('Subcategory')).toHaveDisplayValue('No subcategories');
  });

  test('a workspace with no subcategories at all shows no Subcategory field', async () => {
    setMeta([{ id: 2, name: 'Parking', subcategories: [] }]);
    await renderPage();
    expect(screen.queryByLabelText('Subcategory')).not.toBeInTheDocument();
  });
});
