/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';

// Queue UX contract tests:
//  - FR 08-07 Phase 3 (#6/#7/#12 + the deferred non-destructive-refresh item):
//    row anchors, board density, URL-churn stability;
//  - QA 08-19 #2: the AI suggestion read/act split;
//  - Mega 08-23 Phase QC: per-user columns — header + rows ride ONE computed
//    gridTemplateColumns (--tp-q-grid) built from the user's chosen columns,
//    defaults reproduce today's exact set + order (zero change untouched),
//    the flyout toggles/reorders/resets, and the choice round-trips through
//    the per-user preference endpoints (server wins over the local mirror).
const { listSpy, metaSpy, statsSpy, decideSpy, getPrefSpy, setPrefSpy, updateSpy, roleRef } = vi.hoisted(() => ({
  listSpy: vi.fn(),
  metaSpy: vi.fn(),
  statsSpy: vi.fn(),
  decideSpy: vi.fn(),
  getPrefSpy: vi.fn(),
  setPrefSpy: vi.fn(),
  updateSpy: vi.fn(), // PATCH /tickets/:id — the inline priority picker (Phase QX)
  // Mutable workspace role: the historical default is this OBJECT (which the
  // page's `wsRole === 'admin'` string compare treats as non-reviewer); the
  // AI-visibility tests below set real role STRINGS ('viewer' / 'admin').
  roleRef: { value: { role: 'admin', canManage: true, canReview: true } },
}));

vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy(
    { list: listSpy, meta: metaSpy, stats: statsSpy, getQueuePreference: getPrefSpy, setQueuePreference: setPrefSpy, update: updateSpy },
    { get: (target, key) => target[key] || (() => new Promise(() => {})) },
  ),
  assignmentAPI: { decide: decideSpy, latestRun: vi.fn(() => new Promise(() => {})) },
  getGlobalExcludeNoise: vi.fn(() => false),
  setGlobalExcludeNoise: vi.fn(),
}));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ user: { email: 'qa@example.com', role: 'admin' }, logout: vi.fn() }),
}));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'IT', slug: 'it' }, availableWorkspaces: [] }),
}));
vi.mock('../components/nav/navDestinations', () => ({
  useWorkspaceRole: () => roleRef.value,
  NAV_DESTINATIONS: [],
}));
vi.mock('../hooks/useSSE', () => ({ useSSE: vi.fn() }));
vi.mock('../components/AppHeader', () => ({ default: () => <div>AppHeader</div> }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
// Observable peek: double-click opens the preview drawer (single click opens the page — 16 Sep 2026).
vi.mock('../components/tickets/TicketPreview', () => ({
  default: ({ ticketId }) => <div>PEEK {ticketId}</div>,
}));
vi.mock('../components/tickets/ScheduledTicketsPanel', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketFilterRail', () => ({
  default: () => null,
  ActiveFilterBar: () => null,
}));
// Marker render so the AI-visibility tests can assert whether the reviewer
// modal opened (it only mounts when the page sets aiTicket).
vi.mock('../components/tickets/AiAssignModal', () => ({ default: () => <div>AI MODAL</div> }));
vi.mock('../components/tickets/MobileAssignSheet', () => ({ default: () => null }));
vi.mock('../assets/tickets-hero.png', () => ({ default: 'hero.png' }));

import Tickets from './Tickets';
import { DEFAULT_COLUMN_KEYS } from '../components/tickets/queueColumns';

// The ONE computed template (QC3): --tp-q-grid on the list card, consumed by
// header + rows through the same xl arbitrary-property class.
const GRID_VAR_CLASS = 'qx:[grid-template-columns:var(--tp-q-grid)]';
// Defaults must reproduce the pre-QC hardcoded xl templates exactly.
const DEFAULT_COMPACT_TEMPLATE = '6px minmax(0,2.4fr) 176px minmax(150px,1fr) 210px 116px 88px 74px';

const row = (id, status) => ({
  id,
  status,
  subject: `Row ${id}`,
  displayRef: `TP-${id}`,
  priority: 2,
  origin: 'freshservice',
  freshserviceTicketId: null,
  assignedTech: null,
  assignedTechId: null,
  requester: { name: 'Rita Requester', entraOfficeLocation: 'Vancouver HQ', entraDepartment: 'Geo Ops' },
  source: 2,
  department: null,
  tags: [],
  ai: null,
  createdAt: '2026-08-01T10:00:00Z',
  updatedAt: '2026-08-01T10:00:00Z',
  lastActivityAt: '2026-08-01T10:00:00Z',
});

// The page's own list fetch (it asks for the rail's facets); board columns
// fetch per status on their own since QA 10-27 #4.
// Perf Phase 1: facets ride only on some page fetches; the abort signal is on every one.
const lastListParams = () => listSpy.mock.calls.filter(([, opts]) => opts?.signal).at(-1)[0];

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="loc">{location.pathname}{location.search}</output>;
}

function mount(initialEntry = '/tickets') {
  return render(<Tickets />, {
    wrapper: ({ children }) => <MemoryRouter initialEntries={[initialEntry]}>{children}</MemoryRouter>,
  });
}

// The list card carries --tp-q-grid; any requester cell reaches it via closest.
function currentTemplate() {
  const card = screen.getAllByTitle('Rita Requester · Vancouver HQ')[0].closest('.tp-card');
  return card.style.getPropertyValue('--tp-q-grid');
}

async function openColumnsMenu() {
  fireEvent.click(screen.getByRole('button', { name: 'Columns' }));
  return await screen.findByRole('dialog', { name: 'Customize columns' });
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  roleRef.value = { role: 'admin', canManage: true, canReview: true };
  // onRowDoubleClick branches on viewport width — jsdom has no matchMedia.
  // Desktop (matches: true) → double-click peeks instead of navigating.
  window.matchMedia = vi.fn().mockImplementation((query) => ({
    matches: true,
    media: query,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
  listSpy.mockResolvedValue({ data: { items: [row(1, 'Open'), row(2, 'Pending')], total: 2 } });
  metaSpy.mockResolvedValue({
    data: {
      workspaceId: 1,
      nativeTicketingEnabled: false,
      technicians: [],
      groups: [],
      categoryTree: [],
      sources: [],
      tags: [],
      actor: { role: 'admin' },
    },
  });
  statsSpy.mockResolvedValue({
    data: { all: 40, open: 12, unassigned: 3, awaiting: 2, awaitingApproval: 0, dueToday: 1, overdue: 1, resolved: 20, deleted: 0, noise: 0, byTechnician: {} },
  });
  // Preference endpoints: never customized by default; PUT acks.
  getPrefSpy.mockResolvedValue({ data: { key: 'queue.columns', value: null } });
  setPrefSpy.mockResolvedValue({ data: { key: 'queue.columns', value: [] } });
});

afterEach(cleanup);

describe('Computed column templates (Phase QC — QC3)', () => {
  test('compact default: header + rows share the computed var template and it equals the pre-QC layout exactly', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));

    // Zero-change default: the computed template reproduces the old literal.
    expect(currentTemplate()).toBe(DEFAULT_COMPACT_TEMPLATE);

    // Header label exists, sortable, and only shows at xl (requester is a
    // non-essential column below xl — QA 08-07 #6 projection preserved).
    const reqHeaderBtn = screen.getByRole('button', { name: /^Requester$/ });
    const reqHeaderCell = reqHeaderBtn.closest('span');
    expect(reqHeaderCell).toHaveClass('hidden', 'qx:flex');

    // Header and row ride the SAME computed grid (the old :115 pairing rule,
    // now enforced by construction through --tp-q-grid).
    const headerGrid = reqHeaderCell.closest('div');
    expect(headerGrid.className).toContain(GRID_VAR_CLASS);
    const cells = screen.getAllByTitle('Rita Requester · Vancouver HQ');
    expect(cells.length).toBe(2); // one requester cell per row
    expect(cells[0]).toHaveClass('hidden', 'qx:flex');
    const rowGrid = cells[0].closest('div');
    expect(rowGrid.className).toContain(GRID_VAR_CLASS);
    // Track parity: header and row place the same number of grid children.
    expect(headerGrid.children.length).toBe(rowGrid.children.length);
    // Office/city subtext fits under the name.
    expect(within(cells[0]).getByText('Vancouver HQ')).toBeInTheDocument();

    // Below xl the meta line keeps the requester — the duplicate is the
    // xl-hidden copy, so exactly one shows at any breakpoint.
    const metaCopies = screen.getAllByText(/Rita Requester/).filter((el) => el.closest('.qx\\:hidden'));
    expect(metaCopies.length).toBeGreaterThan(0);

    // The header sorts by requester.
    fireEvent.click(reqHeaderBtn);
    await waitFor(() => expect(lastListParams().sort).toBe('requester'));
  });

  test('default column ORDER matches the pre-QC queue via the computed --tp-q-col indexes', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));

    // requester=3, category=4, assignee=5, status=6, due=7, lastActivity=8 —
    // exactly the old fixed track order.
    const colOf = (el) => el.closest('span[style]')?.style.getPropertyValue('--tp-q-col')
      || el.style.getPropertyValue('--tp-q-col');
    const reqCell = screen.getAllByTitle('Rita Requester · Vancouver HQ')[0];
    expect(colOf(reqCell)).toBe('3');
    const dueHeader = screen.getByRole('button', { name: /^Due$/ }).closest('span');
    expect(colOf(dueHeader)).toBe('7');
    const updatedHeader = screen.getByRole('button', { name: /^Updated$/ }).closest('span');
    expect(colOf(updatedHeader)).toBe('8');
    const statusHeader = screen.getByTitle('Sort by status (Open first)').closest('span');
    expect(colOf(statusHeader)).toBe('6');
  });

  test('Roomy is retired (17 Oct 2026): a saved roomy layout opens as compact, and there is no Roomy button', async () => {
    localStorage.setItem('tp_ticket_layout', 'roomy');
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    expect(currentTemplate()).toBe(DEFAULT_COMPACT_TEMPLATE);
    expect(screen.queryByRole('button', { name: /^Roomy$/ })).toBeNull();
    expect(screen.getByRole('button', { name: /^Compact$/ })).toHaveAttribute('aria-pressed', 'true');
  });
});

describe('Columns flyout (Phase QC — QC4)', () => {
  test('toggling a column on changes the computed template, appends its track, and persists (debounced PUT + mirror)', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));

    await openColumnsMenu();
    fireEvent.click(screen.getByRole('checkbox', { name: 'Created column' }));

    // Template gains the createdAt track at the end of the chosen order.
    await waitFor(() => expect(currentTemplate()).toBe(`${DEFAULT_COMPACT_TEMPLATE} 124px`));
    // The new column renders: header + a dated cell per row. (createdAt is the
    // default sort, so the header carries the ↓ indicator — query by title.)
    expect(screen.getByTitle('Sort by created date')).toBeInTheDocument();
    // Optimistic localStorage mirror, then the debounced server PUT.
    expect(JSON.parse(localStorage.getItem('tp_queue_columns'))).toEqual([...DEFAULT_COLUMN_KEYS, 'createdAt']);
    await waitFor(() => expect(setPrefSpy).toHaveBeenCalledWith('queue.columns', [...DEFAULT_COLUMN_KEYS, 'createdAt']), { timeout: 2500 });
  });

  test('Created cell: day+time primary and a still-relative secondary for a week-old ticket (QA 08-24 #2)', async () => {
    // Regression: at ≥7 days timeAgo returned a DATE, so both lines read
    // "Aug 17". The primary now carries the time and the secondary keeps
    // counting ("1w ago").
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 3600 * 1000);
    eightDaysAgo.setSeconds(0, 0);
    listSpy.mockResolvedValue({ data: { items: [{ ...row(1, 'Open'), createdAt: eightDaysAgo.toISOString() }], total: 1 } });
    getPrefSpy.mockResolvedValue({ data: { key: 'queue.columns', value: [...DEFAULT_COLUMN_KEYS, 'createdAt'] } });
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    await waitFor(() => expect(currentTemplate()).toBe(`${DEFAULT_COMPACT_TEMPLATE} 124px`));

    const cell = await screen.findByTitle(eightDaysAgo.toLocaleString());
    const [primary, secondary] = Array.from(cell.querySelectorAll('span')).map((el) => el.textContent);
    expect(primary).toMatch(/\d{1,2}:\d{2}/); // "Aug 18, 9:14 AM" — a time, not a bare date
    expect(secondary).toBe('1w ago');
    expect(primary).not.toBe(secondary);
  });

  test('toggling a column off removes its track; mandatory columns are locked "Always shown"', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));

    const dialog = await openColumnsMenu();
    // Mandatory rows: checked + disabled, labeled always-shown.
    const subjectBox = screen.getByRole('checkbox', { name: 'Subject column' });
    const requesterBox = screen.getByRole('checkbox', { name: 'Requester column' });
    expect(subjectBox).toBeChecked();
    expect(subjectBox).toBeDisabled();
    expect(requesterBox).toBeChecked();
    expect(requesterBox).toBeDisabled();
    expect(within(dialog).getAllByText('Always shown').length).toBe(2);

    // Drop the Updated column → its 74px track disappears from the template.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Updated column' }));
    await waitFor(() => expect(currentTemplate()).toBe('6px minmax(0,2.4fr) 176px minmax(150px,1fr) 210px 116px 88px'));
    expect(screen.queryByRole('button', { name: /^Updated$/ })).not.toBeInTheDocument();
  });

  test('drag-to-reorder: dropping Status onto Assignee puts its track first and re-places both columns', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));

    await openColumnsMenu();
    const grip = screen.getByLabelText('Reorder Status column');
    const targetRow = screen.getByRole('checkbox', { name: 'Assignee column' }).closest('li');
    fireEvent.dragStart(grip, { dataTransfer: { effectAllowed: 'none' } });
    fireEvent.drop(targetRow);

    // Status (116px) now precedes Assignee (210px) in the computed template…
    await waitFor(() => expect(currentTemplate()).toBe('6px minmax(0,2.4fr) 176px minmax(150px,1fr) 116px 210px 88px 74px'));
    // …and the placement indexes follow (status=5, assignee=6).
    const statusHeader = screen.getByTitle('Sort by status (Open first)').closest('span');
    expect(statusHeader.style.getPropertyValue('--tp-q-col')).toBe('5');
    await waitFor(() => expect(setPrefSpy).toHaveBeenCalledWith(
      'queue.columns',
      ['subject', 'requester', 'category', 'status', 'assignee', 'due', 'lastActivity'],
    ), { timeout: 2500 });
  });

  test('Reset columns restores the stock template and persists the default set', async () => {
    localStorage.setItem('tp_queue_columns', JSON.stringify(['subject', 'requester', 'status', 'assignee']));
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    expect(currentTemplate()).not.toBe(DEFAULT_COMPACT_TEMPLATE);

    await openColumnsMenu();
    fireEvent.click(screen.getByRole('button', { name: /reset columns/i }));
    await waitFor(() => expect(currentTemplate()).toBe(DEFAULT_COMPACT_TEMPLATE));
    await waitFor(() => expect(setPrefSpy).toHaveBeenCalledWith('queue.columns', DEFAULT_COLUMN_KEYS), { timeout: 2500 });
  });

  test('board mode hides the customizer (board columns are statuses, not these)', async () => {
    localStorage.setItem('tp_ticket_layout', 'board');
    mount();
    await waitFor(() => expect(listSpy).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: 'Columns' })).not.toBeInTheDocument();
  });
});

describe('Column preference round-trip (Phase QC — QC1/QC4)', () => {
  test('the stored server value wins over the localStorage mirror on load', async () => {
    // Mirror says default; the SERVER says the user runs with Created+Source.
    localStorage.setItem('tp_queue_columns', JSON.stringify(DEFAULT_COLUMN_KEYS));
    getPrefSpy.mockResolvedValue({
      data: { key: 'queue.columns', value: [...DEFAULT_COLUMN_KEYS, 'createdAt', 'source'] },
    });
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));

    await waitFor(() => expect(currentTemplate()).toBe(`${DEFAULT_COMPACT_TEMPLATE} 124px 96px`));
    expect(screen.getByRole('button', { name: /^Source$/ })).toBeInTheDocument();
    // The mirror is refreshed to the server truth for the next first paint.
    expect(JSON.parse(localStorage.getItem('tp_queue_columns'))).toEqual([...DEFAULT_COLUMN_KEYS, 'createdAt', 'source']);
    expect(getPrefSpy).toHaveBeenCalledWith('queue.columns');
  });

  test('garbage in the stored value is normalized: unknown keys dropped, mandatory restored, junk → defaults', async () => {
    getPrefSpy.mockResolvedValue({
      data: { key: 'queue.columns', value: ['bogus', 'status', 'status', 'due'] },
    });
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    // subject pinned first + requester re-inserted + dedupe + unknowns gone:
    // subject, requester, status, due → 6px subject 150px 116px 88px.
    await waitFor(() => expect(currentTemplate()).toBe('6px minmax(0,2.4fr) 176px 116px 88px'));
  });

  test('new-column sorts wire through the headers (source header → sort=source asc-first)', async () => {
    getPrefSpy.mockResolvedValue({
      data: { key: 'queue.columns', value: [...DEFAULT_COLUMN_KEYS, 'source'] },
    });
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    const sourceHeader = await screen.findByRole('button', { name: /^Source$/ });
    fireEvent.click(sourceHeader);
    await waitFor(() => expect(lastListParams().sort).toBe('source'));
    expect(lastListParams().dir).toBe('asc'); // categorical → A→Z first
  });
});

describe('Row anchors — right-click / new-tab (QA 08-07 #7)', () => {
  test('subject, ref and chevron are <a href> anchors; plain click opens the ticket, double-click peeks, Ctrl-click stays native', async () => {
    render(<><Tickets /><LocationProbe /></>, {
      wrapper: ({ children }) => <MemoryRouter initialEntries={['/tickets']}>{children}</MemoryRouter>,
    });
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));

    // Desktop row + mobile card both render subject anchors (CSS hides one).
    const subject = screen.getAllByRole('link', { name: 'Row 1' })[0];
    const ref = screen.getByRole('link', { name: 'TP-1' });
    const chevron = screen.getAllByTitle('Open full ticket')[0];
    for (const a of [subject, ref, chevron]) {
      expect(a.tagName).toBe('A');
      expect(a).toHaveAttribute('href', '/tickets/1');
    }

    // Ctrl-click: NOT prevented (native new-tab), no peek opens.
    expect(fireEvent.click(subject, { ctrlKey: true })).toBe(true);
    expect(screen.queryByText('PEEK 1')).not.toBeInTheDocument();
    // Cmd-click (mac) too.
    expect(fireEvent.click(ref, { metaKey: true })).toBe(true);
    expect(screen.queryByText('PEEK 1')).not.toBeInTheDocument();

    // Double-click: the peek drawer (no navigation).
    fireEvent.doubleClick(subject);
    await waitFor(() => expect(screen.getByText('PEEK 1')).toBeInTheDocument());
    expect(screen.getByTestId('loc').textContent).toBe('/tickets?peek=1');

    // Plain left-click: preventDefault, then after the 220 ms window it OPENS the
    // full ticket (Vahid, 16 Sep 2026 — single click = page, double = dock).
    expect(fireEvent.click(subject)).toBe(false);
    await waitFor(() => expect(screen.getByTestId('loc').textContent).toBe('/tickets/1'));
  });

  test('mobile card subject is an anchor with the same modifier behavior', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 2').length).toBeGreaterThan(0));
    const anchors = screen.getAllByRole('link', { name: 'Row 2' });
    expect(anchors.length).toBe(2); // desktop row + mobile card
    for (const a of anchors) expect(a).toHaveAttribute('href', '/tickets/2');
    expect(fireEvent.click(anchors[1], { ctrlKey: true })).toBe(true);
    expect(fireEvent.click(anchors[1])).toBe(false);
  });
});

describe('Board density — 50-card page (QA 08-07 #12)', () => {
  test('list fetches pageSize 25 with a pager; the board has no pager, its columns fetch 50 each', async () => {
    listSpy.mockResolvedValue({ data: { items: [row(1, 'Open'), row(2, 'Pending')], total: 60 } });
    mount();
    await waitFor(() => expect(listSpy).toHaveBeenCalled());
    expect(lastListParams().pageSize).toBe(25);
    // 60 tickets at 25/page → 3 pages.
    expect(screen.getAllByRole('button', { name: '3' }).length).toBeGreaterThan(0);
    cleanup();

    // QA 10-27 #4: a ?page= left from the list must not empty the board.
    localStorage.setItem('tp_ticket_layout', 'board');
    listSpy.mockClear();
    mount('/tickets?page=2');
    await waitFor(() => expect(listSpy.mock.calls.some(([, opts]) => !opts?.signal)).toBe(true));
    expect(lastListParams().page).toBe(1);
    const columnCalls = listSpy.mock.calls.filter(([, opts]) => !opts?.signal).map(([p]) => p);
    expect(columnCalls.every((p) => p.pageSize === 50 && p.page === 1 && p.parkedSplit === '1')).toBe(true);
    expect(columnCalls.map((p) => p.status)).toEqual(expect.arrayContaining([expect.stringContaining('Open'), expect.stringContaining('Pending'), expect.stringContaining('Closed')]));
    expect(screen.queryByRole('button', { name: 'Next page' })).not.toBeInTheDocument();
  });

  test('board column headers carry each column\'s own total, not an "on page" count', async () => {
    localStorage.setItem('tp_ticket_layout', 'board');
    listSpy.mockImplementation((p, opts) => Promise.resolve(opts?.signal
      ? { data: { items: [row(1, 'Open')], total: 51 } }
      : { data: { items: String(p.status).startsWith('Open') ? [row(1, 'Open')] : [], total: String(p.status).startsWith('Open') ? 51 : 0 } }));
    mount();
    const open = await screen.findByRole('region', { name: 'Open column' });
    await waitFor(() => expect(within(open).getByTestId('board-column-count')).toHaveTextContent('51'));
    expect(screen.queryByText('on page')).not.toBeInTheDocument();
  });
});

describe('AI suggestion read/act split (QA 08-19 #2)', () => {
  const aiBlock = {
    runId: 7,
    state: 'suggested',
    techId: 49,
    techName: 'Zoe Dio',
    score: 0.89,
    count: 3,
    candidates: [
      { techId: 49, techName: 'Zoe Dio', score: 0.89 },
      { techId: 50, techName: 'Benjamin Rabel', score: 0.87 },
      { techId: 51, techName: 'Dominic Bautista', score: 0.86 },
    ],
  };
  // Row 1: FS-born WITH an fs id → the editable assignee-cell path (picker slot).
  // Row 2: no fs id → the read-only assignee-cell path (read-only chip).
  const aiRows = () => [
    { ...row(1, 'Open'), freshserviceTicketId: 901, ai: { ...aiBlock } },
    { ...row(2, 'Open'), ai: { ...aiBlock } },
  ];

  test('viewer sees the read-only Suggested chip: spans not buttons, no approve, no reviewer API calls', async () => {
    roleRef.value = 'viewer';
    listSpy.mockResolvedValue({ data: { items: aiRows(), total: 2 } });
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));

    // Both cell variants render the suggestion, read-only.
    const chips = screen.getAllByTitle(/waiting on a reviewer/i);
    expect(chips.length).toBeGreaterThanOrEqual(2);
    for (const chip of chips) {
      expect(chip.tagName).not.toBe('BUTTON');
      expect(chip.closest('button')).toBeNull();
    }
    expect(screen.getAllByText('Suggested · 89%').length).toBe(2);

    // Nothing actionable: no review/approve affordances, and clicking the chip
    // neither opens the reviewer modal nor fires the decide endpoint.
    expect(screen.queryByRole('button', { name: /review ai suggestion/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /ask ai to assign/i })).not.toBeInTheDocument();
    fireEvent.click(chips[0]);
    expect(screen.queryByText('AI MODAL')).not.toBeInTheDocument();
    expect(decideSpy).not.toHaveBeenCalled();
  });

  test('workspace switch off: a viewer gets no Suggested chip at all (QA 09-15 #1)', async () => {
    roleRef.value = 'viewer';
    metaSpy.mockResolvedValue({
      data: { workspaceId: 1, nativeTicketingEnabled: false, technicians: [], groups: [], categoryTree: [], sources: [], tags: [], actor: { role: 'viewer' }, aiSuggestionsForBasic: false },
    });
    listSpy.mockResolvedValue({ data: { items: aiRows(), total: 2 } });
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    await waitFor(() => expect(metaSpy).toHaveBeenCalled());
    expect(screen.queryByText('Suggested · 89%')).not.toBeInTheDocument();
    expect(screen.queryByTitle(/waiting on a reviewer/i)).not.toBeInTheDocument();
  });

  test('reviewer keeps the actionable chip: a real button that opens the AI modal', async () => {
    roleRef.value = 'admin';
    listSpy.mockResolvedValue({ data: { items: aiRows(), total: 2 } });
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 2').length).toBeGreaterThan(0));

    // Row 2 (read-only cell path) renders the chip as a BUTTON for reviewers
    // (row 1's editable path shows the same state inside the AssigneePicker
    // trigger, whose title lives on an inner span — filter to the button).
    const chip = screen.getAllByTitle(/awaiting your approval/i).find((el) => el.tagName === 'BUTTON');
    expect(chip).toBeTruthy();
    // …and clicking it opens the live-pipeline review modal.
    fireEvent.click(chip);
    expect(screen.getByText('AI MODAL')).toBeInTheDocument();
    // No read-only viewer chips anywhere for reviewers.
    expect(screen.queryByTitle(/waiting on a reviewer/i)).not.toBeInTheDocument();
  });

  test('viewer keeps the manual assignee picker on rows without a pending suggestion', async () => {
    roleRef.value = 'viewer';
    listSpy.mockResolvedValue({
      data: { items: [{ ...row(1, 'Open'), freshserviceTicketId: 901, ai: null }], total: 1 },
    });
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    expect(screen.getByRole('button', { name: /unassigned — assign a member/i })).toBeInTheDocument();
  });
});

describe('Non-destructive refresh (deferred Phase-2 item, QA 08-07 #10)', () => {
  test('URL churn with unchanged query values (peek open) keeps rows mounted, selection intact, and does not refetch', async () => {
    mount('/tickets?status=Open,Pending');
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    // Let mount-time meta/fetch churn settle before counting calls.
    await new Promise((resolve) => setTimeout(resolve, 400));
    const callsBefore = listSpy.mock.calls.length;
    const rowNodeBefore = screen.getAllByText('Row 1')[0];

    // Select a row, then open the peek (a searchParams write → queryParams
    // used to rebuild identity and blank selection + loudly refetch).
    const checkbox = screen.getByRole('checkbox', { name: 'Select TP-1' });
    fireEvent.click(checkbox);
    expect(checkbox).toBeChecked();

    fireEvent.doubleClick(screen.getAllByRole('link', { name: 'Row 1' })[0]); // double-click = peek (16 Sep 2026)
    await waitFor(() => expect(screen.getByText('PEEK 1')).toBeInTheDocument());

    // Same query values → no refetch, no loading card, same mounted row node.
    expect(listSpy.mock.calls.length).toBe(callsBefore);
    expect(screen.queryByLabelText('Loading tickets')).not.toBeInTheDocument();
    expect(screen.getAllByText('Row 1')[0]).toBe(rowNodeBefore);
    expect(screen.getByRole('checkbox', { name: 'Select TP-1' })).toBeChecked();
  });
});

// Mega 08-30 Phase QX (QA 08-27 #2/#3): the opt-in Priority + State columns.
// Both are defaultOn:false, so the stock template above is byte-identical —
// the registry add is inert for untouched users.
describe('Priority + State columns (Mega 08-30 Phase QX)', () => {
  const withColumns = (...extra) => {
    getPrefSpy.mockResolvedValue({ data: { key: 'queue.columns', value: [...DEFAULT_COLUMN_KEYS, ...extra] } });
  };

  test('hidden by default; the Columns flyout lists both, unchecked', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    expect(currentTemplate()).toBe(DEFAULT_COMPACT_TEMPLATE);
    expect(screen.queryByTitle('Sort by priority (Urgent first)')).not.toBeInTheDocument();
    expect(screen.queryByText(/^State$/)).not.toBeInTheDocument();

    await openColumnsMenu();
    const priorityBox = screen.getByRole('checkbox', { name: 'Priority column' });
    const stateBox = screen.getByRole('checkbox', { name: 'State column' });
    expect(priorityBox).not.toBeChecked();
    expect(priorityBox).not.toBeDisabled();
    expect(stateBox).not.toBeChecked();

    // Toggling Priority on appends its 96px track and shows the header.
    fireEvent.click(priorityBox);
    await waitFor(() => expect(currentTemplate()).toBe(`${DEFAULT_COMPACT_TEMPLATE} 96px`));
    expect(screen.getByTitle('Sort by priority (Urgent first)')).toBeInTheDocument();
  });

  test('Priority cell renders dot + label; FS-born rows are read-only, the header sorts Urgent-first', async () => {
    withColumns('priority');
    listSpy.mockResolvedValue({
      data: { items: [{ ...row(1, 'Open'), priority: 4, freshserviceTicketId: 901 }], total: 1 },
    });
    mount();
    await waitFor(() => expect(currentTemplate()).toBe(`${DEFAULT_COMPACT_TEMPLATE} 96px`));

    // Read-only dot+label in the column with the FreshService note; no picker.
    // (The subject-line dot carries the same note — the COLUMN copy is the
    // labelled one.)
    const dots = screen.getAllByTitle('Priority: Urgent — synced from FreshService, read-only here');
    expect(dots.length).toBe(2);
    const cell = dots.find((el) => within(el).queryByText('Urgent'));
    expect(cell).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Priority Urgent — change/ })).not.toBeInTheDocument();
    // The column cell sits in the xl grid (placement index after Updated = 9).
    const colCell = cell.closest('span[style]');
    expect(colCell.style.getPropertyValue('--tp-q-col')).toBe('9');

    // The subject-line dot is suppressed at xl only (column carries it there;
    // the tablet band keeps the dot because the column is not an md essential).
    const subjectDot = screen.getByTestId('subject-priority-dot');
    expect(subjectDot).toHaveClass('qx:hidden');

    // Header sort: desc-first (Urgent first) — priority is NOT in ASC_FIRST_SORTS.
    fireEvent.click(screen.getByTitle('Sort by priority (Urgent first)'));
    await waitFor(() => expect(lastListParams().sort).toBe('priority'));
    expect(lastListParams().dir).toBe('desc');
  });

  test('TP-born row (native ticketing on): the column picker PATCHes the priority and refreshes', async () => {
    withColumns('priority');
    metaSpy.mockResolvedValue({
      data: {
        workspaceId: 1, nativeTicketingEnabled: true, technicians: [], groups: [], categoryTree: [], sources: [], tags: [],
        actor: { role: 'admin' },
      },
    });
    listSpy.mockResolvedValue({
      data: { items: [{ ...row(1, 'Open'), priority: 2, origin: 'ticketpulse' }], total: 1 },
    });
    updateSpy.mockResolvedValue({ data: { id: 1, priority: 4 } });
    mount();
    await waitFor(() => expect(currentTemplate()).toBe(`${DEFAULT_COMPACT_TEMPLATE} 96px`));

    // Two pickers exist (subject line, xl-hidden wrapper; and the column) —
    // the column one carries the label.
    const pickers = screen.getAllByRole('button', { name: 'Priority Medium — change' });
    expect(pickers.length).toBe(2);
    const columnPicker = pickers.find((b) => within(b).queryByText('Medium'));
    expect(columnPicker).toBeTruthy();

    fireEvent.click(columnPicker);
    const listbox = await screen.findByRole('listbox', { name: 'Change priority' });
    // Portal: the menu lives on document.body, not inside the overflow-hidden card.
    expect(listbox.closest('.tp-card.overflow-hidden')).toBeNull();
    const callsBefore = listSpy.mock.calls.length;
    fireEvent.click(within(listbox).getByRole('option', { name: /Urgent/ }));

    await waitFor(() => expect(updateSpy).toHaveBeenCalledWith(1, { priority: 4 }));
    // onChanged → refreshAfterEdit refetches the queue.
    await waitFor(() => expect(listSpy.mock.calls.length).toBeGreaterThan(callsBefore));
    expect(screen.queryByRole('listbox', { name: 'Change priority' })).not.toBeInTheDocument();
  });

  test('State column: labelled pill per server state, "—" for null, unsortable header explains itself', async () => {
    withColumns('state');
    listSpy.mockResolvedValue({
      data: {
        items: [
          { ...row(1, 'Open'), state: 'requester_responded' },
          { ...row(2, 'Open'), state: 'response_due' },
          { ...row(3, 'Open'), state: 'new' },
          { ...row(4, 'Closed'), state: null },
        ],
        total: 4,
      },
    });
    mount();
    await waitFor(() => expect(currentTemplate()).toBe(`${DEFAULT_COMPACT_TEMPLATE} 148px`));

    expect(screen.getByText('Requester replied')).toBeInTheDocument();
    expect(screen.getByText('Response due')).toBeInTheDocument();
    expect(screen.getByText('New')).toBeInTheDocument();
    expect(screen.getByLabelText('No state')).toHaveTextContent('—');
    // Every pill carries the incomplete-history caveat.
    expect(screen.getByText('Requester replied').closest('span[title]').title).toMatch(/First-response history is incomplete/);

    // No sort button — a plain header whose tooltip carries the derivation.
    expect(screen.queryByRole('button', { name: /^State/ })).not.toBeInTheDocument();
    const header = screen.getByText('State', { selector: 'span.cursor-help' });
    expect(header.title).toMatch(/Requester replied › Re-opened › Response due › New/);
    expect(header.title).toMatch(/First-response history is incomplete/);
  });
});

describe('Toolbar + pager tidy-up (17 Oct 2026)', () => {
  test('one height, no refresh button, Columns last in the row', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    expect(screen.queryByRole('button', { name: /refresh tickets now/i })).toBeNull();
    const columns = screen.getByRole('button', { name: /^Columns/ });
    const dateWindow = screen.getByTestId('created-window');
    expect(columns.className).toContain('h-9');
    expect(dateWindow.className).toContain('h-9');
    expect(screen.getByRole('group', { name: 'View layout' }).className).toContain('h-9');
    // DOCUMENT_POSITION_FOLLOWING: the Columns button comes after the date window
    expect(dateWindow.compareDocumentPosition(columns) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('tickets per page: 25 by default; 50 refetches, is remembered and saved for the person', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    expect(lastListParams().pageSize).toBe(25);
    const picker = screen.getByTestId('page-size');
    expect(picker).toHaveValue('25');
    fireEvent.change(picker, { target: { value: '50' } });
    await waitFor(() => expect(lastListParams().pageSize).toBe(50));
    expect(localStorage.getItem('tp_queue_page_size')).toBe('50');
    expect(setPrefSpy).toHaveBeenCalledWith('queue.pageSize', 50);
    expect(screen.getByTestId('kbd-hints')).toBeInTheDocument();
  });

  test('a saved page size from the server wins', async () => {
    getPrefSpy.mockImplementation((key) => Promise.resolve({ data: { key, value: key === 'queue.pageSize' ? 100 : null } }));
    mount();
    await waitFor(() => expect(lastListParams().pageSize).toBe(100));
  });
});

describe('Focus view (17 Oct 2026)', () => {
  test('five fixed columns with room for the subject; Columns names the fixed set (QA 10-28 #3), no resize handles', async () => {
    localStorage.setItem('tp_ticket_layout', 'focus');
    localStorage.setItem('tp_queue_columns', JSON.stringify(['subject', 'requester', 'category', 'priority', 'state', 'reopened']));
    listSpy.mockResolvedValue({ data: { items: [{ ...row(1, 'Open'), state: 'requester_responded', internalCategory: { name: 'Network' }, internalSubcategory: { name: 'VPN' } }], total: 1 } });
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    expect(screen.getByRole('button', { name: /^Focus$/ })).toHaveAttribute('aria-pressed', 'true');
    const card = document.querySelector('[style*="--tp-q-grid"]');
    expect(card.style.getPropertyValue('--tp-q-grid')).toBe('6px minmax(0,3fr) minmax(200px,0.9fr) 200px 96px 96px');
    // QA 10-28 #3: the button stays for its switches; the column list is fixed.
    fireEvent.click(screen.getByRole('button', { name: /^Columns/ }));
    expect(screen.getByTestId('columns-menu-fixed')).toHaveTextContent('Focus keeps five columns');
    expect(screen.queryByLabelText('Requester column')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^Columns/ }));
    expect(screen.queryByRole('separator', { name: /Resize/ })).toBeNull();
    // State rides beside Status; the category reads under the subject.
    expect(screen.getAllByTestId('focus-state')[0]).toHaveTextContent('Requester replied');
    expect(screen.getAllByTestId('focus-category')[0]).toHaveTextContent('VPN');
    // An empty owner reads amber "Unassigned" in Focus (17 Oct 2026).
    const gap = document.querySelector('[data-unassigned="attention"]');
    expect(gap).not.toBeNull();
    expect(gap).toHaveTextContent('Unassigned');
  });

  test('switching back to Compact restores your own columns', async () => {
    localStorage.setItem('tp_ticket_layout', 'focus');
    mount();
    await waitFor(() => expect(screen.getAllByText('Row 1').length).toBeGreaterThan(0));
    fireEvent.click(screen.getByRole('button', { name: /^Compact$/ }));
    await waitFor(() => expect(currentTemplate()).toBe(DEFAULT_COMPACT_TEMPLATE));
    expect(screen.getByRole('button', { name: /^Columns/ })).toBeInTheDocument();
    expect(screen.queryByTestId('focus-state')).toBeNull();
    expect(document.querySelector('[data-unassigned="attention"]')).toBeNull();
  });
});
