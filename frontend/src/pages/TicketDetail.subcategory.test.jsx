/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// QA 12-01 #1: the sidebar Subcategory field shows whenever the workspace's
// category tree has subcategories — not only once a category is chosen.

const TICKET = {
  id: 601,
  origin: 'ticketpulse',
  nativeNumber: 2001,
  displayRef: 'TP-2001',
  subject: 'Light out in the lobby',
  description: '<p>The lobby light is out</p>',
  descriptionText: 'The lobby light is out',
  status: 'Open',
  priority: 2,
  ticketType: 'Incident',
  createdAt: '2026-11-30T10:00:00Z',
  updatedAt: '2026-11-30T10:05:00Z',
  lastActivityAt: '2026-11-30T10:05:00Z',
  requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  assignedTech: null,
  internalCategoryId: null,
  internalSubcategoryId: null,
  internalCategory: null,
  internalSubcategory: null,
  groupId: null,
  internalGroupId: null,
  tags: [],
  activities: [],
  approvals: [],
  attachments: [],
  mergedInto: null,
  stateChip: null,
  thread: [],
};

const TREE = [
  { id: 1, name: 'Building', subcategories: [{ id: 11, name: 'Lighting' }] },
  { id: 2, name: 'Parking', subcategories: [] },
];

let currentTicket = TICKET;
let currentTree = TREE;

const pending = () => new Promise(() => {});
const apiOverrides = {
  get: vi.fn(() => Promise.resolve({ data: currentTicket })),
  meta: vi.fn(() => Promise.resolve({
    data: {
      nativeTicketingEnabled: true,
      technicians: [],
      categoryTree: currentTree,
      categoryGroupLinks: [],
      groups: [],
      tags: [],
      approvalCategories: [],
      statuses: [],
      actor: { kind: 'admin', email: 'ada@example.com', workspaceRole: 'admin', technicianId: null },
    },
  })),
  update: vi.fn(() => Promise.resolve({ data: {} })),
};

vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy({}, { get: (_t, prop) => apiOverrides[prop] || pending }),
  assignmentAPI: new Proxy({}, { get: () => pending }),
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspaceId: 1, currentWorkspace: { id: 1, name: 'Facilities' }, availableWorkspaces: [] }),
}));
vi.mock('../components/nav/navDestinations', () => ({
  useWorkspaceRole: () => ({ role: 'admin', canManage: true, canReview: true }),
  NAV_DESTINATIONS: [],
}));
vi.mock('../hooks/useSSE', () => ({ useSSE: vi.fn() }));
vi.mock('../hooks/useTicketPresence', () => ({
  useTicketPresence: () => ({ viewers: [], onPresence: vi.fn() }),
}));
vi.mock('../hooks/useTicketTypes', () => ({
  useTicketTypes: () => ({ activeTypes: [], types: [], typeByName: () => null }),
}));
vi.mock('../components/AppHeader', () => ({ default: () => <div>AppHeader</div> }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../components/tickets/ThreadSummaryCard', () => ({ default: () => null }));
vi.mock('../components/tickets/ProposedReplyCard', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketFamilyCard', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketAiTab', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketTasksTab', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketTagEditor', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketOpsCards', () => ({
  CustomFieldsCard: () => null,
  MacroMenu: () => null,
  TicketLinksCard: () => null,
}));
vi.mock('../components/tickets/AssigneePicker', () => ({ default: () => null }));
vi.mock('../components/tickets/DueDateEditor', () => ({ default: () => null }));
vi.mock('../components/tickets/MobileAssignSheet', () => ({ default: () => null }));
vi.mock('../components/tickets/AiAssignModal', () => ({ default: () => null }));
vi.mock('../components/tickets/FsSyncConfirm', () => ({ default: () => null }));
vi.mock('../components/tickets/RequestApprovalModal', () => ({ default: () => null }));
vi.mock('../components/tickets/MergeTicketsModal', () => ({ default: () => null }));
vi.mock('../components/tickets/AttachmentPreviewModal', () => ({ default: () => null }));
vi.mock('../components/tickets/ImageMarkupModal', () => ({ default: () => null }));
vi.mock('../components/tickets/ApprovalTimeline', () => ({ default: () => null }));
vi.mock('../components/tickets/StagedFileChip', () => ({ default: () => null }));
vi.mock('../components/tickets/RichTextEditor', async () => {
  const { forwardRef } = await import('react');
  return {
    default: forwardRef((_props, _ref) => <textarea aria-label="editor" />),
    isRichContent: () => false,
  };
});

import TicketDetail from './TicketDetail';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/tickets/601']}>
      <Routes>
        <Route path="/tickets/:id" element={<TicketDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('TicketDetail — Subcategory always visible (QA 12-01 #1)', () => {
  beforeEach(() => {
    localStorage.clear();
    currentTicket = TICKET;
    currentTree = TREE;
  });
  afterEach(() => cleanup());

  test('no category yet: the field is there, disabled, "Pick a category first"', async () => {
    renderPage();
    const sub = await screen.findByRole('combobox', { name: 'Subcategory' });
    expect(sub).toBeDisabled();
    expect(sub).toHaveTextContent('Pick a category first');
  });

  test('a category without subcategories: disabled, "No subcategories"', async () => {
    currentTicket = { ...TICKET, internalCategoryId: 2, internalCategory: { id: 2, name: 'Parking' } };
    renderPage();
    const sub = await screen.findByRole('combobox', { name: 'Subcategory' });
    expect(sub).toBeDisabled();
    expect(sub).toHaveTextContent('No subcategories');
  });

  test('a category with subcategories: the list opens', async () => {
    currentTicket = { ...TICKET, internalCategoryId: 1, internalCategory: { id: 1, name: 'Building' } };
    renderPage();
    const sub = await screen.findByRole('combobox', { name: 'Subcategory' });
    expect(sub).not.toBeDisabled();
    fireEvent.click(sub);
    const list = screen.getByRole('listbox', { name: 'Subcategory' });
    expect(within(list).getByRole('option', { name: 'Lighting' })).toBeInTheDocument();
  });

  test('a workspace with no subcategories at all keeps today\'s look: no field', async () => {
    currentTree = [{ id: 2, name: 'Parking', subcategories: [] }];
    renderPage();
    await screen.findByRole('combobox', { name: 'Category' });
    expect(screen.queryByRole('combobox', { name: 'Subcategory' })).not.toBeInTheDocument();
  });
});
