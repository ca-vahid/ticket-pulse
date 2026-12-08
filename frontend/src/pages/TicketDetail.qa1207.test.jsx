/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// QA 12-07: #1 pin an internal note (composer toggle, the note menu, the card
// under the description) and #2 a shorter header (Back in the title row, the
// created line beside the title, chips + queue arrows in the action row).

const NOTE = {
  id: 9002, eventType: 'note', authorType: 'agent', isPrivate: true,
  actorName: 'Sam Ortiz', actorEmail: 'sam@example.com',
  bodyText: 'Locker code is in the vault', content: 'Locker code is in the vault',
  occurredAt: '2026-12-07T15:00:00Z',
};
const REPLY = {
  id: 9003, eventType: 'reply', authorType: 'agent', isPrivate: false,
  actorName: 'Sam Ortiz', actorEmail: 'sam@example.com',
  bodyText: 'We are on it', content: 'We are on it', occurredAt: '2026-12-07T15:10:00Z',
};
const FORWARD = {
  id: 9004, eventType: 'forward', authorType: 'agent', isPrivate: true,
  actorName: 'Sam Ortiz', actorEmail: 'sam@example.com',
  bodyText: 'Sent to the vendor', content: 'Sent to the vendor', occurredAt: '2026-12-07T15:20:00Z',
};
const BASE = {
  id: 501,
  subject: 'Laptop will not boot',
  description: '<p>Screen stays black</p>',
  descriptionText: 'Screen stays black',
  status: 'Open',
  priority: 2,
  ticketType: 'Service Request',
  createdAt: '2026-12-07T16:12:00Z',
  updatedAt: '2026-12-07T16:20:00Z',
  lastActivityAt: '2026-12-07T16:20:00Z',
  requesterId: 40,
  requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com', entraJobTitle: 'Office Administrator', entraOfficeLocation: 'Fredericton', phone: '5064064137', mobile: '5062590319' },
  assignedTech: null,
  internalCategory: null,
  internalSubcategory: null,
  toEmails: [],
  ccEmails: [],
  replyCcEmails: [],
  fwdEmails: [],
  tags: [],
  activities: [],
  approvals: [],
  attachments: [],
  mergedInto: null,
  stateChip: null,
  thread: [NOTE, REPLY, FORWARD],
  origin: 'ticketpulse',
  freshserviceTicketId: null,
  nativeNumber: 1042,
  displayRef: 'TP-1042',
  pinnedNotes: [],
};
const META = {
  nativeTicketingEnabled: true, technicians: [], categoryTree: [], categoryGroupLinks: [], groups: [], tags: [],
  approvalCategories: [], statuses: [],
  pinnedNotesEnabled: true,
  actor: { kind: 'admin', email: 'qa@example.com', workspaceRole: 'admin', technicianId: null },
};

let currentTicket = BASE;
let currentMeta = META;
const pending = () => new Promise(() => {});
const apiOverrides = {
  get: vi.fn(() => Promise.resolve({ data: currentTicket })),
  meta: vi.fn(() => Promise.resolve({ data: currentMeta })),
  note: vi.fn(() => Promise.resolve({ data: { entry: { id: 9100 } } })),
  reply: vi.fn(() => Promise.resolve({ data: { entry: { id: 9101 }, email: { sent: true } } })),
  pinNote: vi.fn(() => Promise.resolve({ data: { pinned: true } })),
  unpinNote: vi.fn(() => Promise.resolve({ data: { unpinned: true } })),
  requesterPhoto: vi.fn(() => Promise.resolve({ data: { photo: null } })),
};

vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy({}, { get: (_t, prop) => apiOverrides[prop] || pending }),
  assignmentAPI: new Proxy({}, { get: () => pending }),
  agentAPI: new Proxy({}, { get: () => pending }),
  uiPreferencesAPI: { get: () => Promise.resolve({ data: { value: null } }), set: () => Promise.resolve({ data: {} }) },
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspaceId: 1, currentWorkspace: { id: 1, name: 'IT' }, availableWorkspaces: [] }),
}));
vi.mock('../components/nav/navDestinations', () => ({ useWorkspaceRole: () => 'admin', NAV_DESTINATIONS: [] }));
vi.mock('../hooks/useSSE', () => ({ useSSE: vi.fn() }));
vi.mock('../hooks/useTicketPresence', () => ({ useTicketPresence: () => ({ viewers: [], onPresence: vi.fn() }) }));
vi.mock('../hooks/useTicketTypes', () => ({ useTicketTypes: () => ({ activeTypes: [], types: [], typeByName: () => null }) }));
vi.mock('../components/AppHeader', () => ({ default: () => null }));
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
vi.mock('../components/tickets/ComposerSignatureStrip', () => ({ default: () => null }));
vi.mock('../components/tickets/CcChips', () => ({ default: () => <div data-testid="cc-chips" /> }));
vi.mock('../components/tickets/RichTextEditor', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    default: forwardRef(({ ariaLabel, onChange }, ref) => {
      useImperativeHandle(ref, () => ({ focus: () => {}, insertHtml: () => {}, insertText: () => {} }));
      return <textarea aria-label={ariaLabel || 'editor'} onChange={(e) => onChange?.({ html: `<p>${e.target.value}</p>`, text: e.target.value })} />;
    }),
    isRichContent: () => false,
    htmlToPlainText: (h) => String(h || '').replace(/<[^>]+>/g, ''),
  };
});

import TicketDetail, { ticketCreatedByOther } from './TicketDetail';

function renderPage(entry = '/tickets/501') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <Routes>
        <Route path="/tickets/:id" element={<TicketDetail />} />
        <Route path="/tickets" element={<div data-testid="tickets-list" />} />
      </Routes>
    </MemoryRouter>,
  );
}
const ready = async () => {
  await screen.findByRole('region', { name: 'Ticket description' });
  await waitFor(() => expect(apiOverrides.meta).toHaveBeenCalled());
};
const entryLi = (text) => screen.getAllByText(text).map((el) => el.closest('li.flex')).find(Boolean);
const toReply = () => fireEvent.click(screen.getByRole('button', { name: /reply\s?to requester/i }));

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  currentTicket = BASE;
  currentMeta = META;
  for (const fn of Object.values(apiOverrides)) fn.mockClear();
});
afterEach(() => cleanup());

describe('QA 12-07 #1: the composer pin toggle', () => {
  test('shows in Internal note mode with the switch on; not in Reply; pressed state toggles', async () => {
    renderPage();
    await ready();
    const pin = await screen.findByTestId('composer-pin-toggle');
    expect(pin).toHaveAccessibleName('Pin to the top of the ticket');
    expect(pin).toHaveAttribute('title', 'Pin to the top of the ticket');
    expect(pin).toHaveAttribute('aria-pressed', 'false');
    // Right after the keyboard-shortcuts button.
    expect(screen.getByRole('button', { name: 'Keyboard shortcuts' }).nextElementSibling).toBe(pin);
    fireEvent.click(pin);
    expect(pin).toHaveAttribute('aria-pressed', 'true');
    toReply();
    expect(screen.queryByTestId('composer-pin-toggle')).not.toBeInTheDocument();
  });

  test('switch off: no toggle', async () => {
    currentMeta = { ...META, pinnedNotesEnabled: false };
    renderPage();
    await ready();
    expect(screen.queryByTestId('composer-pin-toggle')).not.toBeInTheDocument();
  });

  test('read-only: no toggle', async () => {
    currentMeta = { ...META, actor: { kind: 'member', email: 'ro@example.com', workspaceRole: 'readonly', technicianId: 7 } };
    renderPage();
    await ready();
    expect(screen.queryByTestId('composer-pin-toggle')).not.toBeInTheDocument();
  });

  test('sending with the toggle on pins the new note, then the toggle resets', async () => {
    renderPage();
    await ready();
    fireEvent.click(await screen.findByTestId('composer-pin-toggle'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Internal note body' }), { target: { value: 'Keep the charger' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(apiOverrides.note).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(apiOverrides.pinNote).toHaveBeenCalledWith(501, 9100));
    expect(await screen.findByText('Internal note added and pinned to the top')).toBeInTheDocument();
    expect(screen.getByTestId('composer-pin-toggle')).toHaveAttribute('aria-pressed', 'false');
  });

  test('a failed pin still posts the note and says so quietly', async () => {
    apiOverrides.pinNote.mockImplementationOnce(() => Promise.reject(Object.assign(new Error('x'), { response: { data: { message: 'A ticket can have up to 5 pinned notes. Unpin one first.' } } })));
    renderPage();
    await ready();
    fireEvent.click(await screen.findByTestId('composer-pin-toggle'));
    fireEvent.change(screen.getByRole('textbox', { name: 'Internal note body' }), { target: { value: 'Keep the charger' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    expect(await screen.findByText(/Internal note added\. Pinning it failed: A ticket can have up to 5 pinned notes/)).toBeInTheDocument();
    expect(apiOverrides.note).toHaveBeenCalledTimes(1);
  });

  test('sending without the toggle never pins', async () => {
    renderPage();
    await ready();
    fireEvent.change(screen.getByRole('textbox', { name: 'Internal note body' }), { target: { value: 'Just a note' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add note' }));
    await waitFor(() => expect(apiOverrides.note).toHaveBeenCalledTimes(1));
    expect(apiOverrides.pinNote).not.toHaveBeenCalled();
  });
});

describe('QA 12-07 #1: Pin to top in the note menu', () => {
  test('internal notes only: not on replies or forwards', async () => {
    renderPage();
    await ready();
    const note = entryLi('Locker code is in the vault');
    fireEvent.click(within(note).getByTestId('entry-menu-button'));
    fireEvent.click(within(note).getByRole('menuitem', { name: 'Pin to top' }));
    await waitFor(() => expect(apiOverrides.pinNote).toHaveBeenCalledWith(501, 9002));
    for (const text of ['We are on it', 'Sent to the vendor']) {
      const li = entryLi(text);
      const button = within(li).queryByTestId('entry-menu-button');
      if (button) {
        fireEvent.click(button);
        expect(within(li).queryByRole('menuitem', { name: /Pin to top|Unpin/ })).not.toBeInTheDocument();
      }
    }
  });

  test('a pinned note offers Unpin and carries the pin mark', async () => {
    currentTicket = { ...BASE, pinnedNotes: [{ id: 70, entryId: 9002, bodyText: 'Locker code is in the vault', authorName: 'Sam Ortiz', occurredAt: NOTE.occurredAt, pinnedByName: 'Kim Lee', pinnedAt: '2026-12-07T16:30:00Z' }] };
    renderPage();
    await ready();
    const note = screen.getAllByText('Locker code is in the vault').map((el) => el.closest('li.flex')).find(Boolean);
    expect(within(note).getByRole('img', { name: 'Pinned to the top' })).toHaveAttribute('data-testid', 'entry-pinned-mark');
    fireEvent.click(within(note).getByTestId('entry-menu-button'));
    fireEvent.click(within(note).getByRole('menuitem', { name: 'Unpin' }));
    await waitFor(() => expect(apiOverrides.unpinNote).toHaveBeenCalledWith(501, 9002));
  });

  test('switch off: no pin item', async () => {
    currentMeta = { ...META, pinnedNotesEnabled: false };
    renderPage();
    await ready();
    const note = entryLi('Locker code is in the vault');
    expect(within(note).queryByTestId('entry-menu-button')).not.toBeInTheDocument();
  });
});

describe('QA 12-07 #1: the pinned card under the description', () => {
  const pinned = (n) => ({ id: 70 + n, entryId: 8000 + n, bodyText: `Pinned context ${n}`, authorName: 'Sam Ortiz', occurredAt: '2026-12-07T15:00:00Z', pinnedByName: 'Kim Lee', pinnedAt: '2026-12-07T16:30:00Z' });

  test('renders under the description with 3 shown and "N more", and Unpin calls the API', async () => {
    currentTicket = { ...BASE, pinnedNotes: [1, 2, 3, 4].map(pinned) };
    renderPage();
    await ready();
    const card = await screen.findByTestId('pinned-notes-card');
    const description = screen.getByRole('region', { name: 'Ticket description' });
    expect(description.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(card).getAllByTestId('pinned-note')).toHaveLength(3);
    expect(within(card).getByTestId('pinned-notes-more')).toHaveTextContent('1 more pinned');
    expect(within(card).getAllByTestId('pinned-note-by')[0]).toHaveTextContent(/^Pinned by Kim Lee/);
    fireEvent.click(within(card).getAllByRole('button', { name: /^Unpin the note/ })[0]);
    await waitFor(() => expect(apiOverrides.unpinNote).toHaveBeenCalledWith(501, 8001));
  });

  test('switch off: no card even if the payload had notes', async () => {
    currentMeta = { ...META, pinnedNotesEnabled: false };
    currentTicket = { ...BASE, pinnedNotes: [pinned(1)] };
    renderPage();
    await ready();
    expect(screen.queryByTestId('pinned-notes-card')).not.toBeInTheDocument();
  });
});

describe('QA 12-07 #2: the header is shorter', () => {
  test('Back is an icon button leading the title row inside the header card; it says where it goes', async () => {
    renderPage();
    await ready();
    const back = screen.getByTestId('ticket-back');
    expect(back).toHaveAccessibleName('Back to the queue');
    expect(back).not.toHaveTextContent(/Back/);
    const header = back.closest('.tp-ticket-header');
    expect(header).not.toBeNull();
    // Before the title in document order.
    const title = screen.getByRole('heading', { level: 1 });
    expect(back.compareDocumentPosition(title) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(back);
    expect(await screen.findByTestId('tickets-list')).toBeInTheDocument();
  });

  test('while the ticket loads, Back is already there', async () => {
    apiOverrides.get.mockImplementationOnce(() => new Promise(() => {}));
    renderPage();
    expect(await screen.findByLabelText('Loading ticket')).toBeInTheDocument();
    expect(screen.getByTestId('ticket-back')).toHaveAccessibleName('Back to the queue');
  });

  test('opened with a return address it reads "Back"', async () => {
    renderPage({ pathname: '/tickets/501', state: { from: '/tickets?status=Open' } });
    await ready();
    expect(screen.getByTestId('ticket-back')).toHaveAccessibleName('Back');
  });

  test('the created line sits in the title row, small and muted, with the exact time in its tooltip', async () => {
    renderPage();
    await ready();
    const row = screen.getByTestId('ticket-title-row');
    const dates = within(row).getByTestId('ticket-dates');
    expect(dates.className).toContain('text-xs');
    expect(dates.className).toContain('text-muted-foreground');
    expect(within(row).getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.getByTestId('ticket-created').getAttribute('title')).toMatch(/2026/);
  });

  test('no "by" when the requester wrote it', async () => {
    renderPage();
    await ready();
    expect(screen.getByTestId('ticket-dates')).not.toHaveTextContent(/\bby\b/);
    expect(screen.queryByTestId('ticket-created-by')).not.toBeInTheDocument();
  });

  test('"by <agent>" when an agent wrote it for someone else', async () => {
    currentTicket = { ...BASE, createdByTechId: 5, createdByAgent: { id: 5, name: 'Kim Lee', email: 'kim@example.com' } };
    renderPage();
    await ready();
    expect(screen.getByTestId('ticket-created-by')).toHaveTextContent('by Kim Lee');
  });

  test('the "by" rule', () => {
    expect(ticketCreatedByOther({ requester: { email: 'rita@example.com' } })).toBeNull();
    expect(ticketCreatedByOther({ requester: { email: 'Rita@Example.com' }, createdByAgent: { name: 'Rita Requester', email: 'rita@example.com' } })).toBeNull();
    expect(ticketCreatedByOther({ requester: { email: 'rita@example.com' }, createdByAgent: { name: 'Kim Lee', email: 'kim@example.com' } })).toBe('Kim Lee');
    expect(ticketCreatedByOther(null)).toBeNull();
  });

  test('type / mirror / AI chips and the queue arrows sit in the action row, after the buttons', async () => {
    sessionStorage.setItem('tp_ticket_nav', JSON.stringify([500, 501, 502]));
    renderPage();
    await ready();
    const row = screen.getByTestId('ticket-action-row');
    const actions = within(row).getByTestId('ticket-actions');
    const chips = within(row).getByTestId('ticket-chips');
    expect(actions.compareDocumentPosition(chips) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(chips).getByText('Service Request')).toBeInTheDocument();
    // The type chip is as small as its neighbours, so the chips can share the row.
    const type = within(chips).getByTestId('type-badge');
    expect(type).toHaveAttribute('data-compact', 'true');
    expect(type.className).toContain('text-[11px]');
    expect(type.querySelector('.h-4.w-4')).not.toBeNull();
    // The buttons keep their width; the row never wraps (Dec 2026 fold).
    expect(actions.className).toContain('shrink-0');
    expect(row.className).toContain('flex-nowrap');
    // The pager ends the row, after the chips.
    const nav = within(within(row).getByTestId('ticket-pager')).getByTestId('queue-nav');
    expect(chips.compareDocumentPosition(nav) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(nav).toHaveTextContent('2 / 3');
    expect(within(nav).getByRole('button', { name: 'Previous ticket' })).toBeEnabled();
    fireEvent.click(within(nav).getByRole('button', { name: 'Next ticket' }));
    await waitFor(() => expect(apiOverrides.get).toHaveBeenCalledWith(502, expect.anything()));
  });

  test('no queue: no arrows', async () => {
    renderPage();
    await ready();
    expect(screen.queryByTestId('queue-nav')).not.toBeInTheDocument();
  });

  test('requester card: name with "N other tickets", job title · location, e-mail, both phones on one line', async () => {
    currentTicket = { ...BASE, sameRequesterCount: 12 };
    renderPage();
    await ready();
    const panel = screen.getByTestId('requester-panel');
    const nameRow = within(panel).getByTestId('requester-name').parentElement;
    expect(within(nameRow).getByTestId('requester-other-tickets')).toHaveTextContent('12 other tickets');
    const role = within(panel).getByTestId('requester-role-line');
    expect(role).toHaveTextContent(/^Office Administrator · Fredericton$/);
    // Wraps to a second line instead of cutting the place off; full text in the tooltip too.
    expect(role.className).not.toContain('truncate');
    expect(role).toHaveAttribute('title', 'Office Administrator · Fredericton');
    const phones = within(panel).getByTestId('requester-phones');
    expect(within(phones).getByRole('button', { name: 'Copy work phone' })).toBeInTheDocument();
    expect(within(phones).getByRole('button', { name: 'Copy mobile' })).toBeInTheDocument();
    expect(phones.className).toContain('flex-wrap');
    // The add-requester ("Also for") button stays in the name row.
    expect(within(panel).getByTestId('also-for-button')).toBeInTheDocument();
  });
});
