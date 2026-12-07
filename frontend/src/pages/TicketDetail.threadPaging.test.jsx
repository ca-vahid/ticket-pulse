/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Perf Phase 2D (Dec 2026): the ticket page opens on the newest 50 messages
// plus the opening one. "Load earlier messages" prepends older pages and keeps
// the reader's place; a live refetch never drops them; Replies / Notes say
// they only see what is loaded; tab data (related, family, links, tasks)
// loads when its tab opens, with the badges from the ticket payload.
const { useSSESpy } = vi.hoisted(() => ({ useSSESpy: vi.fn() }));

const at = (min) => new Date(Date.parse('2026-08-05T10:00:00Z') + min * 60_000).toISOString();
const msg = (id, min, text, over = {}) => ({
  id, eventType: 'reply', source: 'ticketpulse_user', authorType: 'agent', actorName: 'Dana Fox', isPrivate: false,
  bodyText: text, bodyHtml: null, content: null, occurredAt: at(min), meta: {}, ...over,
});
const OPENING = msg(1, 0, 'Opening mail from Rita', { eventType: 'original_email', source: 'email_inbound', authorType: 'requester', actorName: 'Rita Requester', incoming: true });
const NEWEST = [msg(60, 600, 'Newest reply sixty'), msg(61, 610, 'Newest reply sixty-one'), msg(62, 620, 'Private follow-up', { eventType: 'note', isPrivate: true })];
const EARLIER = [msg(10, 100, 'Earlier reply ten'), msg(11, 110, 'Earlier reply eleven')];
const FIRST_PAGE = { pageSize: 50, hasEarlier: true, before: `${at(600)},60`, earlierCount: 2, openingId: 1, participants: { ccAddresses: [], forwardRecipients: [] } };

const TICKET = {
  id: 501, origin: 'ticketpulse', displayRef: 'TP-501', subject: 'Printer on fire',
  description: '<p>It burns</p>', descriptionText: 'It burns', status: 'Open', priority: 2, ticketType: 'Incident',
  createdAt: '2026-08-05T10:00:00Z', updatedAt: '2026-08-05T20:00:00Z', lastActivityAt: '2026-08-05T20:00:00Z',
  requesterId: 40, requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  assignedTech: null, internalCategory: null, internalSubcategory: null,
  toEmails: [], ccEmails: [], replyCcEmails: [], fwdEmails: [], tags: [], activities: [], approvals: [], attachments: [],
  mergedInto: null, stateChip: null, customFields: {}, pinnedCards: [],
  thread: [OPENING, ...NEWEST], threadPage: FIRST_PAGE,
  relationCounts: { links: 2, openTasks: 1 }, sameRequesterCount: 4,
};

const META = {
  nativeTicketingEnabled: true, technicians: [], categoryTree: [], categoryGroupLinks: [], groups: [], tags: [],
  approvalCategories: [], statuses: [], actor: { kind: 'admin', email: 'qa@example.com', workspaceRole: 'admin', technicianId: null },
};

const pending = () => new Promise(() => {});
const apiOverrides = {
  get: vi.fn(),
  meta: vi.fn(),
  threadPage: vi.fn(),
  entryFullMail: vi.fn(),
  related: vi.fn(() => Promise.resolve({ data: { sameRequester: [], sameRequesterCount: 4, nearDuplicates: [], similarByContent: [] } })),
  family: vi.fn(() => Promise.resolve({ data: { parent: null, children: [{ id: 7 }] } })),
  links: vi.fn(() => Promise.resolve({ data: [{ other: { id: 8 } }, { other: { id: 9 } }] })),
  tasks: vi.fn(() => Promise.resolve({ data: [] })),
};

vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy({}, { get: (_t, prop) => apiOverrides[prop] || pending }),
  assignmentAPI: new Proxy({}, { get: () => pending }),
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspaceId: 1, currentWorkspace: { id: 1, name: 'IT' }, availableWorkspaces: [] }),
}));
vi.mock('../components/nav/navDestinations', () => ({
  useWorkspaceRole: () => ({ role: 'admin', canManage: true, canReview: true }),
  NAV_DESTINATIONS: [],
}));
vi.mock('../hooks/useSSE', () => ({ useSSE: useSSESpy }));
vi.mock('../hooks/useTicketPresence', () => ({ useTicketPresence: () => ({ viewers: [], onPresence: vi.fn() }) }));
vi.mock('../hooks/useTicketTypes', () => ({ useTicketTypes: () => ({ activeTypes: [], types: [], typeByName: () => null }) }));
vi.mock('../components/AppHeader', () => ({ default: () => <div>AppHeader</div> }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../components/tickets/ThreadSummaryCard', () => ({ default: () => null }));
vi.mock('../components/tickets/ProposedReplyCard', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketFamilyCard', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketAiTab', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketTasksTab', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketTagEditor', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketOpsCards', () => ({ CustomFieldsCard: () => null, MacroMenu: () => null, TicketLinksCard: () => null }));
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
// Attachments tab stand-in: its "Show in conversation" for a message on an older page.
vi.mock('../components/tickets/TicketAttachmentsTab', () => ({
  default: ({ onJumpToEntry }) => <button type="button" onClick={() => onJumpToEntry(10)}>Show message ten</button>,
}));
vi.mock('../components/tickets/RichTextEditor', async () => {
  const { forwardRef } = await import('react');
  return {
    default: forwardRef(({ ariaLabel }, _ref) => <textarea aria-label={ariaLabel || 'editor'} />),
    isRichContent: () => false,
  };
});

import TicketDetail from './TicketDetail';

const clone = (v) => JSON.parse(JSON.stringify(v));
function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/tickets/501']}>
      <Routes>
        <Route path="/tickets/:id" element={<TicketDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}
const before = (a, b) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

let anchorTop = 0;
beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  apiOverrides.get.mockImplementation(() => Promise.resolve({ data: clone(TICKET) }));
  apiOverrides.meta.mockImplementation(() => Promise.resolve({ data: META }));
  apiOverrides.threadPage.mockImplementation(() => {
    anchorTop = 400; // the older messages pushed the anchor down
    return Promise.resolve({ data: { entries: clone(EARLIER), page: { pageSize: 50, hasEarlier: false, before: null, earlierCount: 0, openingId: 1 } } });
  });
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn(() => Promise.resolve()) }, configurable: true });
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.scrollBy = vi.fn();
  anchorTop = 100;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
    const top = this.id === 'entry-60' ? anchorTop : 0;
    return { top, bottom: top, left: 0, right: 0, width: 0, height: 0, x: 0, y: top, toJSON: () => ({}) };
  });
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe('Load earlier messages', () => {
  test('sits after the opening message, prepends the older page in order and keeps the reader in place', async () => {
    renderPage();
    const button = await screen.findByTestId('load-earlier');
    expect(button).toHaveTextContent('Load earlier messages');
    expect(button).toHaveTextContent('(2 more)');
    // Right where the older pages go: after the opening mail, before the newest page.
    expect(before(screen.getByText('Opening mail from Rita'), button)).toBe(true);
    expect(before(button, screen.getByText('Newest reply sixty'))).toBe(true);
    // The Conversation tab counts the messages not loaded yet too.
    expect(screen.getByRole('tab', { name: /Conversation/ })).toHaveTextContent('6');

    fireEvent.click(button);
    expect(apiOverrides.threadPage).toHaveBeenCalledWith(501, FIRST_PAGE.before);
    const ten = await screen.findByText('Earlier reply ten');
    const eleven = screen.getByText('Earlier reply eleven');
    expect(before(screen.getByText('Opening mail from Rita'), ten)).toBe(true);
    expect(before(ten, eleven)).toBe(true);
    expect(before(eleven, screen.getByText('Newest reply sixty'))).toBe(true);
    // Nothing older remains.
    expect(screen.queryByTestId('load-earlier')).not.toBeInTheDocument();
    // The message that was on screen stays put: scrolled by exactly how far it moved.
    expect(window.scrollBy).toHaveBeenCalledWith(0, 300);
    // Said to screen readers; focus lands on the newest of the loaded messages.
    expect(screen.getByTestId('earlier-loaded-note')).toHaveTextContent('Loaded 2 earlier messages');
    expect(document.activeElement).toBe(document.getElementById('entry-11'));
  });

  test('while more remain, focus stays on the button (same element, never disabled)', async () => {
    apiOverrides.threadPage.mockImplementation(() => Promise.resolve({
      data: { entries: clone(EARLIER), page: { pageSize: 50, hasEarlier: true, before: `${at(100)},10`, earlierCount: 5, openingId: 1 } },
    }));
    renderPage();
    const button = await screen.findByTestId('load-earlier');
    button.focus();
    fireEvent.click(button);
    expect(button).not.toBeDisabled();
    await screen.findByText('Earlier reply ten');
    expect(screen.getByTestId('load-earlier')).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(button).toHaveTextContent('(5 more)');
  });

  test('a refetch landing before the page does not use up the scroll restore', async () => {
    let release;
    apiOverrides.threadPage.mockImplementation(() => new Promise((resolve) => {
      release = () => { anchorTop = 400; resolve({ data: { entries: clone(EARLIER), page: { pageSize: 50, hasEarlier: false, before: null, earlierCount: 0, openingId: 1 } } }); };
    }));
    renderPage();
    fireEvent.click(await screen.findByTestId('load-earlier'));
    // An SSE refetch commits a new thread first.
    const { onTicketChange } = useSSESpy.mock.calls.at(-1)[0];
    act(() => onTicketChange({ action: 'reply', workspaceId: 1, ticketId: 501 }));
    await waitFor(() => expect(apiOverrides.get).toHaveBeenCalledWith(501, { reconcile: false }), { timeout: 2000 });
    expect(window.scrollBy).not.toHaveBeenCalled();
    await act(async () => { release(); });
    await screen.findByText('Earlier reply ten');
    expect(window.scrollBy).toHaveBeenCalledWith(0, 300);
  });

  test('a live refetch (SSE) keeps the loaded older page and adds the new message', async () => {
    renderPage();
    fireEvent.click(await screen.findByTestId('load-earlier'));
    await screen.findByText('Earlier reply ten');

    const refreshed = clone(TICKET);
    refreshed.thread = [OPENING, NEWEST[1], NEWEST[2], msg(63, 630, 'Brand new reply')];
    refreshed.threadPage = { ...FIRST_PAGE, before: `${at(610)},61`, earlierCount: 3 };
    apiOverrides.get.mockImplementation(() => Promise.resolve({ data: clone(refreshed) }));
    const { onTicketChange } = useSSESpy.mock.calls.at(-1)[0];
    act(() => onTicketChange({ action: 'reply', workspaceId: 1, ticketId: 501 }));

    await screen.findByText('Brand new reply', {}, { timeout: 2000 });
    expect(apiOverrides.get).toHaveBeenLastCalledWith(501, { reconcile: false });
    // Still there: what was loaded before, and the message just older than the new window.
    expect(screen.getByText('Earlier reply ten')).toBeInTheDocument();
    expect(screen.getByText('Newest reply sixty')).toBeInTheDocument();
    // The page had loaded everything: no button comes back.
    expect(screen.queryByTestId('load-earlier')).not.toBeInTheDocument();
  });

  test('Replies / Notes say they only see what is loaded', async () => {
    renderPage();
    await screen.findByTestId('load-earlier');
    expect(screen.queryByTestId('earlier-filter-note')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    // Counts what the filter shows (one note), not every loaded message.
    expect(await screen.findByTestId('earlier-filter-note')).toHaveTextContent('Showing the latest 1 — load earlier to see more');
    expect(screen.getByText('Private follow-up')).toBeInTheDocument();
    expect(screen.queryByText('Newest reply sixty')).not.toBeInTheDocument();
  });
});

describe('"Show in conversation" for a message on an older page', () => {
  test('loads pages until the message is there, then brings it into view', async () => {
    apiOverrides.threadPage
      .mockImplementationOnce(() => Promise.resolve({ data: { entries: [clone(EARLIER[1])], page: { pageSize: 50, hasEarlier: true, before: `${at(110)},11`, earlierCount: 1, openingId: 1 } } }))
      .mockImplementationOnce(() => Promise.resolve({ data: { entries: [clone(EARLIER[0])], page: { pageSize: 50, hasEarlier: false, before: null, earlierCount: 0, openingId: 1 } } }));
    renderPage();
    await screen.findByTestId('load-earlier');
    fireEvent.click(screen.getByRole('tab', { name: /Attachments/ }));
    fireEvent.click(await screen.findByText('Show message ten'));
    await screen.findByText('Earlier reply ten');
    expect(apiOverrides.threadPage.mock.calls.map((c) => c[1])).toEqual([FIRST_PAGE.before, `${at(110)},11`]);
    await waitFor(() => expect(window.HTMLElement.prototype.scrollIntoView).toHaveBeenCalled());
  });
});

describe('Deferred tab requests', () => {
  test('related / family / links / tasks wait for their tab; the badges and header count come with the ticket', async () => {
    renderPage();
    await screen.findByTestId('load-earlier');
    await new Promise((r) => setTimeout(r, 50));
    for (const name of ['related', 'family', 'links', 'tasks']) expect(apiOverrides[name]).not.toHaveBeenCalled();
    expect(within(screen.getByRole('tab', { name: /Related/ })).getByText('2')).toBeInTheDocument();
    expect(within(screen.getByRole('tab', { name: /Tasks/ })).getByText('1')).toBeInTheDocument();
    expect(screen.getAllByText(/4 other tickets/).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('tab', { name: /Related/ }));
    await waitFor(() => expect(apiOverrides.related).toHaveBeenCalledWith(501, { fresh: false }));
    expect(apiOverrides.family).toHaveBeenCalledWith(501);
    expect(apiOverrides.links).toHaveBeenCalledWith(501);
    // Opening Related re-counts from the lists (child 7 + links 8, 9).
    await waitFor(() => expect(within(screen.getByRole('tab', { name: /Related/ })).getByText('3')).toBeInTheDocument());
    expect(apiOverrides.tasks).not.toHaveBeenCalled();
  });

  test('a ticket without relationCounts keeps the old eager badge reads', async () => {
    const old = clone(TICKET);
    delete old.relationCounts;
    apiOverrides.get.mockImplementation(() => Promise.resolve({ data: old }));
    renderPage();
    await waitFor(() => expect(apiOverrides.family).toHaveBeenCalled());
    expect(apiOverrides.links).toHaveBeenCalled();
    await waitFor(() => expect(apiOverrides.tasks).toHaveBeenCalled());
    expect(apiOverrides.related).not.toHaveBeenCalled();
  });
});

describe('Show the full e-mail (trimmed requester reply)', () => {
  test('fetched on the click, not shipped with the thread', async () => {
    const t = clone(TICKET);
    t.thread = [OPENING, msg(70, 700, 'Thanks, that worked', {
      eventType: 'customer_reply', authorType: 'requester', incoming: true, actorName: 'Rita Requester', actorEmail: 'rita@example.com',
      bodyHtml: '<p>Thanks, that worked</p>', meta: { tpQuotedHistoryTrimmed: true },
    })];
    t.threadPage = { ...FIRST_PAGE, hasEarlier: false, before: null, earlierCount: 0 };
    apiOverrides.get.mockImplementation(() => Promise.resolve({ data: t }));
    apiOverrides.entryFullMail.mockResolvedValue({ data: { entryId: 70, html: '<p>Thanks, that worked</p><blockquote>Older quoted words</blockquote>' } });
    renderPage();
    const toggle = await screen.findByTestId('show-full-mail');
    expect(screen.queryByText('Older quoted words')).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(await screen.findByText('Older quoted words')).toBeInTheDocument();
    expect(apiOverrides.entryFullMail).toHaveBeenCalledWith(501, 70);
    expect(screen.getByTestId('show-full-mail')).toHaveTextContent('Hide the earlier messages');
  });

  test('nothing more than what is shown → says so; a 404 → a small error', async () => {
    const t = clone(TICKET);
    t.thread = [OPENING, msg(70, 700, 'Thanks', {
      eventType: 'customer_reply', authorType: 'requester', incoming: true, actorName: 'Rita Requester', actorEmail: 'rita@example.com',
      bodyHtml: '<p>Thanks</p>', meta: { tpQuotedHistoryTrimmed: true },
    })];
    t.threadPage = { ...FIRST_PAGE, hasEarlier: false, before: null, earlierCount: 0 };
    apiOverrides.get.mockImplementation(() => Promise.resolve({ data: clone(t) }));
    apiOverrides.entryFullMail.mockResolvedValueOnce({ data: { entryId: 70, html: '<p>Thanks</p>' } });
    const first = renderPage();
    fireEvent.click(await screen.findByTestId('show-full-mail'));
    expect(await screen.findByTestId('full-mail-note')).toHaveTextContent('Nothing more in the original e-mail');
    expect(screen.queryByTestId('show-full-mail')).not.toBeInTheDocument();
    first.unmount();

    apiOverrides.entryFullMail.mockRejectedValueOnce(Object.assign(new Error('Not found'), { status: 404 }));
    renderPage();
    fireEvent.click(await screen.findByTestId('show-full-mail'));
    expect(await screen.findByTestId('full-mail-error')).toHaveTextContent('The original e-mail is no longer stored');
  });
});
