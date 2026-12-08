/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

// Dec 2026 header rework: "Pick up this ticket" left the header for a quiet
// "Assign to me" under the Assignee picker (one rule everywhere), the action
// row folds into More instead of wrapping, and the hand-over line names the
// person.

const BASE = {
  id: 501,
  subject: 'Laptop will not boot',
  description: '<p>Screen stays black</p>',
  descriptionText: 'Screen stays black',
  status: 'Open',
  priority: 2,
  ticketType: 'Incident',
  createdAt: '2026-12-07T16:12:00Z',
  updatedAt: '2026-12-07T16:20:00Z',
  lastActivityAt: '2026-12-07T16:20:00Z',
  requesterId: 40,
  requester: { id: 40, name: 'Rita Requester', email: 'rita@example.com' },
  assignedTechId: null,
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
  thread: [],
  origin: 'ticketpulse',
  freshserviceTicketId: 990001,
  mirrorState: 'mirrored',
  nativeNumber: 1042,
  displayRef: 'TP-1042',
  pinnedNotes: [],
};
const META = {
  nativeTicketingEnabled: true,
  technicians: [{ id: 7, name: 'Kim Lee', email: 'kim@example.com' }, { id: 8, name: 'Dana Example', email: 'dana@example.com' }],
  categoryTree: [], categoryGroupLinks: [], groups: [], tags: [], approvalCategories: [],
  statuses: [
    { name: 'Open', baseStatus: 'Open' },
    { name: 'Pending', baseStatus: 'Pending' },
    { name: 'Resolved', baseStatus: 'Resolved' },
    { name: 'Closed', baseStatus: 'Closed' },
    { name: 'Done', baseStatus: 'Closed' },
  ],
  actor: { kind: 'member', email: 'kim@example.com', workspaceRole: 'admin', technicianId: 7 },
};

let currentTicket = BASE;
let currentMeta = META;
const pending = () => new Promise(() => {});
const apiOverrides = {
  get: vi.fn(() => Promise.resolve({ data: currentTicket })),
  meta: vi.fn(() => Promise.resolve({ data: currentMeta })),
  assign: vi.fn(() => Promise.resolve({ data: {} })),
  setStatus: vi.fn(() => Promise.resolve({ data: {} })),
  macros: vi.fn(() => Promise.resolve({ data: [{ id: 31, name: 'Password reset reply' }] })),
  requesterPhoto: vi.fn(() => Promise.resolve({ data: { photo: null } })),
};

vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy({}, { get: (_t, prop) => apiOverrides[prop] || pending }),
  assignmentAPI: new Proxy({}, { get: () => pending }),
  agentAPI: new Proxy({}, { get: () => pending }),
  uiPreferencesAPI: { get: () => Promise.resolve({ data: { value: null } }), set: () => Promise.resolve({ data: {} }) },
  knowledgeAPI: { getSettings: () => Promise.resolve({ data: { canManage: true } }) },
  knowledgeGrowthAPI: { draftFromTicket: () => new Promise(() => {}) },
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ workspaceId: 1, currentWorkspace: { id: 1, name: 'IT' }, availableWorkspaces: [] }),
}));
vi.mock('../components/nav/navDestinations', () => ({ useWorkspaceRole: () => 'admin', NAV_DESTINATIONS: [] }));
vi.mock('../hooks/useSSE', () => ({ useSSE: vi.fn() }));
let currentViewers = [];
vi.mock('../hooks/useTicketPresence', () => ({ useTicketPresence: () => ({ viewers: currentViewers, onPresence: () => {} }) }));
vi.mock('../hooks/useTicketTypes', () => ({ useTicketTypes: () => ({ activeTypes: [], types: [], typeByName: () => null }) }));
vi.mock('../components/AppHeader', () => ({ default: () => null }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../components/tickets/ThreadSummaryCard', () => ({ default: () => null }));
vi.mock('../components/tickets/ProposedReplyCard', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketFamilyCard', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketAiTab', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketTasksTab', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketTagEditor', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketOpsCards', async () => {
  const { useState } = await import('react');
  // A small stand-in for the row's Macros: a button and a list that closes on a pick.
  function MacroMenu() {
    const [open, setOpen] = useState(false);
    return (
      <span>
        <button type="button" onClick={() => setOpen((v) => !v)}>Macros</button>
        {open && <span role="menu"><button type="button" role="menuitem" onClick={() => setOpen(false)}>Password reset reply</button></span>}
      </span>
    );
  }
  return { CustomFieldsCard: () => null, MacroMenu, TicketLinksCard: () => null };
});
vi.mock('../components/tickets/AssigneePicker', () => ({ default: () => <div data-testid="assignee-picker" /> }));
vi.mock('../components/tickets/DueDateEditor', () => ({ default: () => null }));
vi.mock('../components/tickets/MobileAssignSheet', () => ({ default: () => null }));
vi.mock('../components/tickets/AiAssignModal', () => ({ default: () => null }));
vi.mock('../components/tickets/ComposerSignatureStrip', () => ({ default: () => null }));
vi.mock('../components/tickets/CcChips', () => ({ default: () => <div data-testid="cc-chips" /> }));
vi.mock('../components/tickets/RichTextEditor', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    default: forwardRef(({ ariaLabel }, ref) => {
      useImperativeHandle(ref, () => ({ focus: () => {}, insertHtml: () => {}, insertText: () => {} }));
      return <textarea aria-label={ariaLabel || 'editor'} />;
    }),
    isRichContent: () => false,
    htmlToPlainText: (h) => String(h || '').replace(/<[^>]+>/g, ''),
  };
});

import TicketDetail from './TicketDetail';

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/tickets/501']}>
      <Routes>
        <Route path="/tickets/:id" element={<TicketDetail />} />
      </Routes>
    </MemoryRouter>,
  );
}
const ready = async () => {
  await screen.findByRole('region', { name: 'Ticket description' });
  await waitFor(() => expect(apiOverrides.meta).toHaveBeenCalled());
  // Let meta (technician id, statuses) land before asserting what it hides.
  await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  currentTicket = BASE;
  currentMeta = META;
  currentViewers = [];
  for (const fn of Object.values(apiOverrides)) fn.mockClear();
});
afterEach(() => cleanup());

describe('Assign to me replaces the header "Pick up"', () => {
  test('an open, unassigned ticket: a quiet text button under the Assignee picker, none in the header', async () => {
    renderPage();
    await ready();
    const button = await screen.findByTestId('assign-to-me');
    expect(button).toHaveTextContent('Assign to me');
    expect(button.className).toContain('tp-focus-ring');
    expect(button.className).toContain('text-primary');
    expect(button.className).not.toMatch(/\bbg-(blue|primary)/);
    // Under the picker, in the Assignee card.
    const picker = screen.getByTestId('assignee-picker');
    expect(picker.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByTestId('pickup-button')).not.toBeInTheDocument();
    expect(screen.queryByText(/Pick up this ticket/)).not.toBeInTheDocument();
    const header = screen.getByTestId('ticket-back').closest('.tp-ticket-header');
    expect(within(header).queryByTestId('assign-to-me')).not.toBeInTheDocument();
  });

  test('it runs the pick-up flow: confirm, then assign to me', async () => {
    renderPage();
    await ready();
    const button = await screen.findByTestId('assign-to-me');
    fireEvent.click(button);
    expect(button).toHaveTextContent('Confirm: assign to me?');
    expect(apiOverrides.assign).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(apiOverrides.assign).toHaveBeenCalledWith(501, 7));
  });

  const hiddenFor = [
    ['a closed ticket', { status: 'Closed' }],
    ['a resolved ticket', { status: 'Resolved' }],
    ['a custom status whose base is Closed', { status: 'Done' }],
    ['a deleted ticket', { status: 'Deleted' }],
    ['a ticket handed over to another team (open)', { handedOverTo: 'Example Solutions Team', handedOverBy: 'dana@example.com' }],
    ['a closed ticket handed over to another team', { status: 'Closed', handedOverTo: 'Example Solutions Team', handedOverBy: 'dana@example.com' }],
    ['an assigned ticket', { assignedTechId: 8, assignedTech: { id: 8, name: 'Dana Example' } }],
  ];
  test.each(hiddenFor)('hidden for %s', async (_label, patch) => {
    currentTicket = { ...BASE, ...patch };
    renderPage();
    await ready();
    expect(screen.queryByTestId('assign-to-me')).not.toBeInTheDocument();
    expect(screen.queryByText(/Pick up/)).not.toBeInTheDocument();
  });

  test('hidden for someone who is not a technician', async () => {
    currentMeta = { ...META, actor: { ...META.actor, technicianId: null } };
    renderPage();
    await ready();
    expect(screen.queryByTestId('assign-to-me')).not.toBeInTheDocument();
  });
});

describe('Reopen on a resolved or closed ticket', () => {
  const actionsEl = () => screen.getByTestId('ticket-actions');

  test.each([
    ['closed', { status: 'Closed' }],
    ['resolved', { status: 'Resolved' }],
    ['custom status whose base is Closed', { status: 'Done' }],
    ['closed and handed over to another team', { status: 'Closed', handedOverTo: 'Example Solutions Team', handedOverBy: 'dana@example.com' }],
  ])('shown right after Edit when %s', async (_label, patch) => {
    currentTicket = { ...BASE, ...patch };
    renderPage();
    await ready();
    const reopen = within(actionsEl()).getByTestId('header-reopen');
    expect(reopen).toHaveTextContent('Reopen');
    expect(reopen).not.toHaveAttribute('data-fold');
    const buttons = within(actionsEl()).getAllByRole('button');
    expect(buttons[0]).toHaveTextContent('Edit');
    expect(buttons[1]).toBe(reopen);
  });

  test('a closed ticket offers Reopen instead of Close; an open one Close, right after Edit, and no Reopen', async () => {
    currentTicket = { ...BASE, status: 'Closed' };
    renderPage();
    await ready();
    expect(screen.queryByTestId('header-close')).not.toBeInTheDocument();
    cleanup();
    currentTicket = BASE;
    renderPage();
    await ready();
    expect(screen.queryByTestId('header-reopen')).not.toBeInTheDocument();
    const buttons = within(actionsEl()).getAllByRole('button');
    expect(buttons[1]).toBe(screen.getByTestId('header-close'));
  });

  test('it makes the Status picker\'s write: setStatus to the workspace\'s Open status', async () => {
    currentTicket = { ...BASE, status: 'Closed', handedOverTo: 'Example Solutions Team', handedOverBy: 'dana@example.com' };
    renderPage();
    await ready();
    fireEvent.click(screen.getByTestId('header-reopen'));
    await waitFor(() => expect(apiOverrides.setStatus).toHaveBeenCalledWith(501, 'Open'));
    // The picker's path: one status write, nothing else.
    expect(apiOverrides.setStatus).toHaveBeenCalledTimes(1);
    expect(apiOverrides.assign).not.toHaveBeenCalled();
  });

  test('reopens to the system Open status even when a custom Open-base status comes first', async () => {
    currentTicket = { ...BASE, status: 'Closed' };
    currentMeta = {
      ...META,
      statuses: [
        { name: 'Triage', baseStatus: 'Open' },
        { name: 'Open', baseStatus: 'Open', isSystem: true },
        { name: 'Pending', baseStatus: 'Pending', isSystem: true },
        { name: 'Closed', baseStatus: 'Closed', isSystem: true },
      ],
    };
    renderPage();
    await ready();
    fireEvent.click(screen.getByTestId('header-reopen'));
    await waitFor(() => expect(apiOverrides.setStatus).toHaveBeenCalledWith(501, 'Open'));
  });

  test('the sidebar Status picker writes through the same call', async () => {
    currentTicket = { ...BASE, status: 'Closed' };
    renderPage();
    await ready();
    fireEvent.click(screen.getByRole('combobox', { name: 'Ticket status' }));
    fireEvent.click(await screen.findByRole('option', { name: /^Open$/ }));
    await waitFor(() => expect(apiOverrides.setStatus).toHaveBeenCalledWith(501, 'Open'));
  });

  test('a read-only member gets no Reopen', async () => {
    currentTicket = { ...BASE, status: 'Closed' };
    currentMeta = { ...META, actor: { ...META.actor, workspaceRole: 'readonly' } };
    renderPage();
    await ready();
    expect(screen.queryByTestId('header-reopen')).not.toBeInTheDocument();
  });
});

describe('hand-over line', () => {
  test('names the person who handed it over, never the raw address', async () => {
    currentTicket = { ...BASE, status: 'Closed', handedOverTo: 'Example Solutions Team', handedOverAt: '2026-12-07T18:02:00Z', handedOverBy: 'dana@example.com' };
    renderPage();
    await ready();
    const marker = screen.getByTestId('handed-over-marker');
    expect(marker).toHaveTextContent('Handed over to Example Solutions Team');
    expect(within(marker).getByTestId('handed-over-by')).toHaveTextContent('Dana Example');
    expect(marker).not.toHaveTextContent('dana@example.com');
  });

  test('someone not in the list: the address read as a name', async () => {
    currentTicket = { ...BASE, status: 'Closed', handedOverTo: 'Example Solutions Team', handedOverAt: '2026-12-07T18:02:00Z', handedOverBy: 'jo.rivers@example.com' };
    renderPage();
    await ready();
    expect(screen.getByTestId('handed-over-by')).toHaveTextContent('Jo Rivers');
    expect(screen.getByTestId('handed-over-marker')).not.toHaveTextContent('@');
  });
});

// ---- Folding, with a measured row ------------------------------------------
// Widths: Edit / Close / More 60 each (+ 6 px gaps) → 192 fixed; Delete 80,
// Mark as noise 120, Macros 90, Mark as solution 130; the chips 300.
// Needed: 948 everything · 636 chips moved · 550 −Delete · 424 −noise · 328 −Macros · 192 −solution.
describe('the action row folds into More instead of wrapping', () => {
  let rowWidth = 1200;
  let observers = [];
  // jsdom has no hover: the test says which element the mouse is over.
  let hoveredEl = null;
  const originalMatches = Element.prototype.matches;
  const FOLD = { delete: 80, noise: 120, macros: 90, article: 140, solution: 130, close: 60 };
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth');

  beforeEach(() => {
    observers = [];
    rowWidth = 1200;
    hoveredEl = null;
    Element.prototype.matches = function matches(sel) {
      if (sel === ':hover') return Boolean(hoveredEl && (this === hoveredEl || this.contains(hoveredEl)));
      return originalMatches.call(this, sel);
    };
    // Like the real thing: an observer only hears about the nodes it watches.
    window.ResizeObserver = class {
      constructor(cb) { this.cb = cb; this.els = new Set(); observers.push(this); }
      observe(el) { this.els.add(el); }
      unobserve(el) { this.els.delete(el); }
      disconnect() { this.els.clear(); }
    };
    HTMLElement.prototype.getBoundingClientRect = function rect() {
      const fold = this.getAttribute('data-fold');
      const id = this.getAttribute('data-testid');
      const text = this.textContent.trim();
      let width = 0;
      // An empty wrapper (a button that renders nothing) takes no room.
      if (fold === 'delete') width = /Confirm/.test(text) ? 200 : 80;
      else if (fold) width = text ? (FOLD[fold] || 0) : 0;
      else if (this.hasAttribute('inert')) width = 300; // the chips' measuring copy
      else if (id === 'ticket-viewers') width = this.querySelector('.sr-only [data-testid="ticket-viewers-line"]') ? 28 : 160;
      // A visually hidden child (the viewers' live region) takes no room either.
      else if (this.classList.contains('sr-only')) width = 0;
      else if (this.parentElement?.getAttribute('data-testid') === 'ticket-actions' && text) width = 60;
      return { width, height: 32, top: 0, left: 0, right: width, bottom: 32, x: 0, y: 0, toJSON() {} };
    };
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() { return this.getAttribute('data-testid') === 'ticket-action-row' ? rowWidth : 0; },
    });
  });
  afterEach(() => {
    delete window.ResizeObserver;
    Element.prototype.matches = originalMatches;
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth);
  });
  const resize = async (w) => {
    rowWidth = w;
    await act(async () => {
      // Only observers still watching the row that is on the page fire.
      observers
        .filter((o) => [...o.els].some((el) => el.isConnected && el.getAttribute('data-testid') === 'ticket-action-row'))
        .forEach((o) => o.cb([]));
      await new Promise((r) => setTimeout(r, 40));
    });
  };
  const actions = () => screen.getByTestId('ticket-actions');
  const openMore = () => { fireEvent.click(screen.getByTestId('more-actions')); return screen.getByTestId('more-actions-menu'); };

  test('wide: every button and the chips on the row, nothing folded', async () => {
    rowWidth = 1200;
    renderPage();
    await ready();
    await resize(1200);
    expect(within(actions()).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(within(screen.getByTestId('ticket-action-row')).getByTestId('ticket-chips')).toBeInTheDocument();
    expect(screen.queryByTestId('ticket-chips-text')).not.toBeInTheDocument();
    const menu = openMore();
    expect(within(menu).queryByTestId('more-actions-folded')).not.toBeInTheDocument();
  });

  test('a little narrower: the chips move to the created line as quiet text; the mirror link still works', async () => {
    renderPage();
    await ready();
    await resize(700);
    await waitFor(() => expect(screen.queryByTestId('ticket-chips')).not.toBeInTheDocument());
    const text = within(screen.getByTestId('ticket-dates')).getByTestId('ticket-chips-text');
    expect(text).toHaveTextContent('· Incident · Ticket Pulse · Mirrored #990001');
    const link = within(text).getByRole('link', { name: /#990001/ });
    expect(link).toHaveAttribute('href', expect.stringContaining('/a/tickets/990001'));
    expect(link).toHaveAttribute('target', '_blank');
    // Every button still on the row.
    for (const name of ['Delete', 'Mark as noise', 'Macros', 'Mark as solution']) {
      expect(within(actions()).getByRole('button', { name })).toBeInTheDocument();
    }
  });

  test('narrower still: Delete folds first, then Mark as noise — at the top of More under the label', async () => {
    renderPage();
    await ready();
    await resize(500);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Mark as noise' })).not.toBeInTheDocument());
    expect(within(actions()).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    expect(within(actions()).getByRole('button', { name: 'Macros' })).toBeInTheDocument();
    expect(within(actions()).getByRole('button', { name: 'Mark as solution' })).toBeInTheDocument();
    const menu = openMore();
    const folded = within(menu).getByTestId('more-actions-folded');
    expect(folded).toHaveTextContent(/^Moved here at this width/);
    expect(menu.firstElementChild).toBe(folded);
    const items = within(folded).getAllByRole('menuitem').map((el) => el.textContent.trim());
    expect(items).toEqual(['Delete', 'Mark as noise']);
  });

  test('tightest: Delete, Mark as noise, Macros, Mark as solution — in that order; Edit, Close and More stay', async () => {
    renderPage();
    await ready();
    await resize(200);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Mark as solution' })).not.toBeInTheDocument());
    expect(within(actions()).getByRole('button', { name: /Edit/ })).toBeInTheDocument();
    expect(within(actions()).getByTestId('header-close')).toBeInTheDocument();
    // More stays last in keyboard order among the buttons.
    const buttons = within(actions()).getAllByRole('button');
    expect(buttons[buttons.length - 1]).toBe(screen.getByTestId('more-actions'));
    const menu = openMore();
    const folded = within(menu).getByTestId('more-actions-folded');
    const items = Array.from(folded.querySelectorAll(':scope > [role="menuitem"]')).map((el) => el.textContent.trim());
    expect(items).toEqual(['Delete', 'Mark as noise', 'Macros', 'Mark as solution']);
  });

  test('a folded item keeps its handler: Macros › opens the list, a pick opens the same confirm', async () => {
    renderPage();
    await ready();
    await resize(200);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Macros' })).not.toBeInTheDocument());
    const menu = openMore();
    fireEvent.click(within(menu).getByTestId('more-fold-macros'));
    fireEvent.click(await within(menu).findByRole('menuitem', { name: /Password reset reply/ }));
    expect(screen.queryByTestId('more-actions-menu')).not.toBeInTheDocument();
    expect(await screen.findByTestId('macro-preview')).toBeInTheDocument();
    expect(apiOverrides.macros).toHaveBeenCalled();
  });

  test('a closed ticket folds Mark as noise and Mark as solution first; Reopen never folds', async () => {
    currentTicket = { ...BASE, status: 'Closed' };
    renderPage();
    await ready();
    // Edit / Reopen / More: 192. Needed: 510 −noise · 374 −solution → 500 folds both.
    await resize(500);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Mark as solution' })).not.toBeInTheDocument());
    expect(within(actions()).queryByRole('button', { name: 'Mark as noise' })).not.toBeInTheDocument();
    expect(within(actions()).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    expect(within(actions()).getByRole('button', { name: 'Macros' })).toBeInTheDocument();
    let folded = within(openMore()).getByTestId('more-actions-folded');
    expect(Array.from(folded.querySelectorAll(':scope > [role="menuitem"]')).map((el) => el.textContent.trim())).toEqual(['Mark as noise', 'Mark as solution']);
    fireEvent.click(screen.getByTestId('more-actions'));
    await resize(200);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Macros' })).not.toBeInTheDocument());
    expect(within(actions()).getByTestId('header-reopen')).toBeInTheDocument();
    folded = within(openMore()).getByTestId('more-actions-folded');
    expect(Array.from(folded.querySelectorAll(':scope > [role="menuitem"]')).map((el) => el.textContent.trim())).toEqual(['Mark as noise', 'Mark as solution', 'Delete', 'Macros']);
  });

  test('a 1 px wobble at the edge never flips an item', async () => {
    renderPage();
    await ready();
    await resize(549); // 550 needed with Mark as noise on the row → it folds
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Mark as noise' })).not.toBeInTheDocument());
    await resize(551); // over the edge by 1 px: still folded
    expect(within(actions()).queryByRole('button', { name: 'Mark as noise' })).not.toBeInTheDocument();
    await resize(560); // 8 px to spare: back on the row (Delete stays folded)
    await waitFor(() => expect(within(actions()).getByRole('button', { name: 'Mark as noise' })).toBeInTheDocument());
    expect(within(actions()).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  test('another ticket opened in place (a loading state between): the new row still folds', async () => {
    sessionStorage.setItem('tp_ticket_nav', JSON.stringify([501, 502]));
    let releaseNext;
    apiOverrides.get = vi.fn((id) => (Number(id) === 502
      ? new Promise((r) => { releaseNext = () => r({ data: { ...BASE, id: 502, displayRef: 'TP-1043', subject: 'Second ticket' } }); })
      : Promise.resolve({ data: currentTicket })));
    renderPage();
    await ready();
    await resize(1200);
    expect(within(actions()).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next ticket' }));
    await waitFor(() => expect(apiOverrides.get).toHaveBeenCalledWith(502, expect.anything()));
    await act(async () => { releaseNext(); await new Promise((r) => setTimeout(r, 40)); });
    await screen.findByRole('heading', { level: 1, name: /Second ticket/ });
    await resize(500);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Mark as noise' })).not.toBeInTheDocument());
    expect(within(actions()).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
    apiOverrides.get = vi.fn(() => Promise.resolve({ data: currentTicket }));
  });

  test('an armed Delete holds the row still: its wider "Confirm delete" never slides Mark as noise under the cursor', async () => {
    renderPage();
    await ready();
    await resize(700); // 636 needed: every button on the row, chips moved
    const del = within(actions()).getByRole('button', { name: 'Delete' });
    fireEvent.click(del);
    expect(del).toHaveTextContent('Confirm delete');
    await resize(700); // 120 px wider now: only its idle width counts
    expect(within(actions()).getByRole('button', { name: 'Confirm delete' })).toBe(del);
    expect(within(actions()).getByRole('button', { name: 'Mark as noise' })).toBeInTheDocument();
    await resize(500); // even a real squeeze waits while it is armed
    expect(within(actions()).getByRole('button', { name: 'Confirm delete' })).toBe(del);
    expect(within(actions()).getByRole('button', { name: 'Mark as noise' })).toBeInTheDocument();
    // Disarmed: the row catches up.
    fireEvent.blur(del);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Mark as noise' })).not.toBeInTheDocument());
    expect(within(actions()).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
  });

  test('pointing at a foldable button holds the row; leaving lets it fold', async () => {
    renderPage();
    await ready();
    await resize(700);
    hoveredEl = within(actions()).getByRole('button', { name: 'Mark as noise' });
    fireEvent.mouseOver(hoveredEl);
    await resize(500);
    expect(within(actions()).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    hoveredEl = null;
    fireEvent.mouseLeave(actions());
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument());
  });

  test('a focused button holds the row; once it turns disabled (no focusout fires) a resize folds again', async () => {
    renderPage();
    await ready();
    await resize(700);
    const noise = within(actions()).getByRole('button', { name: 'Mark as noise' });
    noise.focus();
    expect(noise).toHaveFocus();
    await resize(500);
    expect(within(actions()).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    noise.disabled = true; // e.g. saving: still document.activeElement, no focusout
    await resize(500);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument());
  });

  test('a focused macro item that unmounts lets the row fold', async () => {
    renderPage();
    await ready();
    await resize(700);
    fireEvent.click(within(actions()).getByRole('button', { name: 'Macros' }));
    const item = within(actions()).getByRole('menuitem', { name: 'Password reset reply' });
    item.focus();
    await resize(500);
    expect(within(actions()).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    fireEvent.click(item); // the list closes: the focused item is gone
    expect(item.isConnected).toBe(false);
    await resize(500);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument());
  });

  test('a touch tap never holds the row (no mouseleave ever follows it)', async () => {
    renderPage();
    await ready();
    await resize(700);
    const noise = within(actions()).getByRole('button', { name: 'Mark as noise' });
    const tap = new Event('pointerdown', { bubbles: true });
    Object.defineProperty(tap, 'pointerType', { value: 'touch' });
    noise.dispatchEvent(tap);
    hoveredEl = noise; // a touch leaves :hover stuck on the tapped element
    await resize(500);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument());
  });

  test('under React StrictMode (effects run twice) the row is still observed and folds', async () => {
    render(
      <StrictMode>
        <MemoryRouter initialEntries={['/tickets/501']}>
          <Routes>
            <Route path="/tickets/:id" element={<TicketDetail />} />
          </Routes>
        </MemoryRouter>
      </StrictMode>,
    );
    await ready();
    await resize(1200);
    expect(within(actions()).getByRole('button', { name: 'Delete' })).toBeInTheDocument();
    await resize(500);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Mark as noise' })).not.toBeInTheDocument());
  });

  test('a macro confirm closes when another ticket opens in place', async () => {
    sessionStorage.setItem('tp_ticket_nav', JSON.stringify([501, 502]));
    apiOverrides.get = vi.fn((id) => Promise.resolve({ data: { ...currentTicket, id: Number(id) } }));
    renderPage();
    await ready();
    await resize(200);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Macros' })).not.toBeInTheDocument());
    const menu = openMore();
    fireEvent.click(within(menu).getByTestId('more-fold-macros'));
    fireEvent.click(await within(menu).findByRole('menuitem', { name: /Password reset reply/ }));
    expect(await screen.findByTestId('macro-preview')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Next ticket' }));
    await waitFor(() => expect(apiOverrides.get).toHaveBeenCalledWith(502, expect.anything()));
    await waitFor(() => expect(screen.queryByTestId('macro-preview')).not.toBeInTheDocument());
    apiOverrides.get = vi.fn(() => Promise.resolve({ data: currentTicket }));
  });

  test('wrapping ends only with 8 px to spare', async () => {
    renderPage();
    await ready();
    // Open ticket: Edit / Close / More = 192 at the tightest level.
    await resize(190);
    await waitFor(() => expect(screen.getByTestId('ticket-action-row')).toHaveAttribute('data-overflowing', 'true'));
    await resize(195); // fits by 3 px: still wrapping
    expect(screen.getByTestId('ticket-action-row')).toHaveAttribute('data-overflowing', 'true');
    await resize(200);
    await waitFor(() => expect(screen.getByTestId('ticket-action-row')).not.toHaveAttribute('data-overflowing'));
  });

  test('a Delete armed inside More disarms when More closes', async () => {
    renderPage();
    await ready();
    await resize(200);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument());
    let menu = openMore();
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Delete' }));
    expect(within(menu).getByRole('menuitem', { name: 'Click again to delete' })).toBeInTheDocument();
    fireEvent.mouseDown(document.body); // an outside click closes More
    expect(screen.queryByTestId('more-actions-menu')).not.toBeInTheDocument();
    menu = openMore();
    expect(within(menu).getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();
  });

  test('a resolved ticket: Close folds first, Reopen always stays', async () => {
    currentTicket = { ...BASE, status: 'Resolved' };
    renderPage();
    await ready();
    // Edit / Reopen / More 192 fixed. Needed: 702 everything · 636 −Close · 510 −noise.
    await resize(650);
    await waitFor(() => expect(screen.queryByTestId('header-close')).not.toBeInTheDocument());
    expect(within(actions()).getByTestId('header-reopen')).toBeInTheDocument();
    expect(within(actions()).getByRole('button', { name: 'Mark as noise' })).toBeInTheDocument();
    const folded = within(openMore()).getByTestId('more-actions-folded');
    expect(within(folded).getAllByRole('menuitem').map((el) => el.textContent.trim())).toEqual(['Close ticket']);
    fireEvent.click(screen.getByTestId('more-actions'));
    await resize(150);
    await waitFor(() => expect(within(actions()).queryByRole('button', { name: 'Macros' })).not.toBeInTheDocument());
    expect(within(actions()).getByTestId('header-reopen')).toBeInTheDocument();
  });

  test('360 px with Turn into an article and a viewer: it folds, the viewer shrinks to its eye, More stays reachable', async () => {
    currentTicket = { ...BASE, status: 'Resolved', solutionVerifiedAt: '2026-12-07T17:00:00Z', solutionNote: 'Reseated the dock' };
    currentViewers = [{ email: 'sam@example.com', name: 'Samantha Montgomery-Riveraweather' }];
    renderPage();
    await ready();
    await waitFor(() => expect(screen.getByTestId('turn-into-article')).toBeInTheDocument());
    await resize(360);
    await waitFor(() => expect(screen.queryByTestId('turn-into-article')).not.toBeInTheDocument());
    // The viewer: eye and count only; the name stays for screen readers.
    expect(screen.getByTestId('ticket-viewers-line').parentElement.className).toContain('sr-only');
    expect(screen.getByTestId('ticket-viewers-button')).toHaveAccessibleName(/Samantha Montgomery-Riveraweather is here/);
    // Everything foldable is in More, Turn into an article before Mark as solution.
    const folded = within(openMore()).getByTestId('more-actions-folded');
    await within(folded).findByRole('menuitem', { name: /Turn into an article/ });
    const names = within(folded).getAllByRole('menuitem').map((el) => el.textContent.trim());
    expect(names.indexOf('Turn into an article')).toBeLessThan(names.indexOf('Remove solution mark'));
    fireEvent.click(screen.getByTestId('more-actions'));
  });

  test('when even the tightest level does not fit, the row may wrap so More stays reachable', async () => {
    currentViewers = [{ email: 'sam@example.com', name: 'Sam Ortiz' }];
    renderPage();
    await ready();
    await resize(200); // Edit / Close / More + the viewer's eye: 192 + 34 > 200
    await waitFor(() => expect(screen.getByTestId('ticket-action-row')).toHaveAttribute('data-overflowing', 'true'));
    expect(screen.getByTestId('ticket-action-row').className).toContain('flex-wrap');
    expect(actions().className).toContain('flex-wrap');
    expect(screen.getByTestId('more-actions')).toBeInTheDocument();
    await resize(1200);
    await waitFor(() => expect(screen.getByTestId('ticket-action-row')).not.toHaveAttribute('data-overflowing'));
  });

  test('the measuring copy of the chips carries no test ids or ids', async () => {
    renderPage();
    await ready();
    await resize(1200);
    const copy = document.querySelector('[inert]');
    expect(copy).not.toBeNull();
    expect(copy.querySelector('[data-testid], [id]')).toBeNull();
    expect(screen.getAllByTestId('type-badge')).toHaveLength(1);
  });
});
