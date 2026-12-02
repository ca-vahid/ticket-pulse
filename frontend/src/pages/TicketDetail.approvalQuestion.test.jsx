/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// QA 12-01 add-on (approval requesters miss the approvers' questions): a calm
// banner above the tabs and at the top of the Approvals tab, "Answer" opens
// the Approvals tab at the question.

const askedAt = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
const TICKET = {
  id: 701,
  origin: 'ticketpulse',
  nativeNumber: 3001,
  displayRef: 'TP-3001',
  subject: 'New design software',
  description: '<p>Please buy a licence</p>',
  descriptionText: 'Please buy a licence',
  status: 'Open',
  priority: 2,
  ticketType: 'Service Request',
  createdAt: '2026-11-30T10:00:00Z',
  updatedAt: '2026-11-30T10:05:00Z',
  lastActivityAt: '2026-11-30T10:05:00Z',
  requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  assignedTech: null,
  groupId: null,
  internalGroupId: null,
  tags: [],
  activities: [],
  approvals: [{ id: 5, requestGroupId: 'g5', status: 'info_requested', approverEmail: 'sam@example.com', approverName: 'Sam Lee', requestedBy: 'dana@example.com', createdAt: '2026-11-30T11:00:00Z' }],
  attachments: [],
  mergedInto: null,
  stateChip: null,
  thread: [],
};

let waitingOnMe = { questionId: 77, askedByName: 'Sam Lee', askedAt, excerpt: 'Which licence tier do you need?' };
const pending = () => new Promise(() => {});
const apiOverrides = {
  get: vi.fn(() => Promise.resolve({ data: TICKET })),
  meta: vi.fn(() => Promise.resolve({
    data: {
      nativeTicketingEnabled: true, technicians: [], categoryTree: [], categoryGroupLinks: [], groups: [], tags: [],
      approvalCategories: [], statuses: [],
      actor: { kind: 'agent', email: 'dana@example.com', workspaceRole: 'technician', technicianId: 3 },
    },
  })),
  approvalMessages: vi.fn(() => Promise.resolve({ success: true, data: [], waitingOnMe })),
  approvalsWaitingOnMe: vi.fn(() => Promise.resolve([])),
};

vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy({}, { get: (_t, prop) => apiOverrides[prop] || pending }),
  assignmentAPI: new Proxy({}, { get: () => pending }),
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspaceId: 1, currentWorkspace: { id: 1, name: 'IT' }, availableWorkspaces: [] }),
}));
vi.mock('../components/nav/navDestinations', () => ({
  useWorkspaceRole: () => ({ role: 'technician', canManage: false, canReview: false }),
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
const timelineProps = vi.fn();
vi.mock('../components/tickets/ApprovalTimeline', () => ({
  default: (props) => { timelineProps(props); return <div data-testid="approval-timeline-stub" />; },
}));
vi.mock('../components/tickets/StagedFileChip', () => ({ default: () => null }));
vi.mock('../components/tickets/RichTextEditor', async () => {
  const { forwardRef } = await import('react');
  return {
    default: forwardRef((_props, _ref) => <textarea aria-label="editor" />),
    isRichContent: () => false,
  };
});

import TicketDetail from './TicketDetail';

function renderPage(path = '/tickets/701') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/tickets/:id" element={<TicketDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('TicketDetail — "asked you a question" banner (QA 12-01)', () => {
  beforeEach(() => {
    localStorage.clear();
    timelineProps.mockClear();
    waitingOnMe = { questionId: 77, askedByName: 'Sam Lee', askedAt, excerpt: 'Which licence tier do you need?' };
  });
  afterEach(() => cleanup());

  test('says who asked, when, and the question, above the tabs', async () => {
    renderPage();
    const banner = await screen.findByTestId('approval-question-banner');
    expect(banner).toHaveTextContent('Sam Lee asked you a question about this approval · 2h ago');
    expect(banner).toHaveTextContent('“Which licence tier do you need?”');
    // above the tabs
    const tabs = screen.getByRole('tablist', { name: 'Ticket sections' });
    expect(banner.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('"Answer" opens the Approvals tab at that question', async () => {
    renderPage();
    const banner = await screen.findByTestId('approval-question-banner');
    fireEvent.click(within(banner).getByRole('button', { name: /Answer/ }));
    const section = await screen.findByRole('region', { name: 'Approvals' });
    // the banner now sits at the top of the Approvals tab, once
    expect(within(section).getByTestId('approval-question-banner')).toBeInTheDocument();
    expect(screen.getAllByTestId('approval-question-banner')).toHaveLength(1);
    await waitFor(() => expect(timelineProps).toHaveBeenLastCalledWith(expect.objectContaining({
      focusQuestion: expect.objectContaining({ questionId: 77 }),
    })));
  });

  test('a link from the Approvals page (?question=) focuses the question on arrival', async () => {
    renderPage('/tickets/701?tab=approvals&question=77');
    await screen.findByTestId('approval-timeline-stub');
    expect(timelineProps).toHaveBeenLastCalledWith(expect.objectContaining({
      focusQuestion: expect.objectContaining({ questionId: '77' }),
    }));
  });

  test('nothing waiting: no banner', async () => {
    waitingOnMe = null;
    renderPage();
    await screen.findByRole('tablist', { name: 'Ticket sections' });
    await waitFor(() => expect(apiOverrides.approvalMessages).toHaveBeenCalled());
    expect(screen.queryByTestId('approval-question-banner')).not.toBeInTheDocument();
  });
});
