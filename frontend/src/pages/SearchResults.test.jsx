/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  act, cleanup, fireEvent, render, screen, waitFor, within,
} from '@testing-library/react';
import {
  MemoryRouter, Route, Routes, useLocation, useNavigate,
} from 'react-router-dom';

// The full search results page (/search): blocks per area in a fixed order,
// one-area paging, keyboard, roles, excluded areas, empty states, phone tabs.

const apiMock = vi.hoisted(() => ({
  searchAPI: { area: vi.fn(), getSettings: vi.fn(), global: vi.fn() },
  knowledgeAPI: { search: vi.fn() },
  ticketsAPI: { meta: vi.fn(), requesterPhoto: vi.fn() },
  uiPreferencesAPI: { get: vi.fn(), set: vi.fn() },
  getWorkspaceId: vi.fn(() => 1),
}));
vi.mock('../services/api', () => apiMock);

const who = vi.hoisted(() => ({
  user: { id: 1, name: 'Dana Whitfield', email: 'dana@example.com', role: 'user' },
  wsRole: 'admin',
  grant: false,
  onCall: true,
  hr: true,
}));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: who.user }) }));
const wsMock = vi.hoisted(() => ({ switchWorkspace: vi.fn() }));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({
    currentWorkspace: { id: 1, name: 'IT' },
    availableWorkspaces: [{ id: 1, name: 'IT', role: who.wsRole }, { id: 2, name: 'Accounting', role: 'viewer' }],
    switchWorkspace: wsMock.switchWorkspace,
  }),
}));
vi.mock('../hooks/useDashboardViewAccess', () => ({ useDashboardViewAccess: () => ({ viewer: who.grant, loading: false }) }));
vi.mock('../hooks/useUrgentResponseStatus', () => ({ useUrgentResponseStatus: () => ({ visible: who.onCall, loading: false }) }));
vi.mock('../hooks/useHrLifecycleStatus', () => ({ useHrLifecycleStatus: () => ({ available: who.hr, loading: false }) }));
vi.mock('../components/AppHeader', () => ({ default: () => <div data-testid="app-header" /> }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../components/tickets/TicketPreview', () => ({
  default: ({ ticketId, onClose }) => (
    <div data-testid="ticket-preview">
      Preview {ticketId}
      <button type="button" onClick={onClose}>Close preview</button>
    </div>
  ),
}));

import SearchResults from './SearchResults';
import { clearSearchAreaCache } from '../hooks/useSearchArea';
import { resetSearchSettingsCache } from '../components/search/useSearchSettings';

const ALL_ON = {
  conversations: true, similar: true, knowledge: true, pages: true, requesters: true, agents: true, tasks: true, departments: true,
};

function section(area, rows, { total = rows.length, hasMore = false, capped = false, extra = {} } = {}) {
  return {
    success: true,
    data: {
      sections: { [area]: rows },
      totals: { [area]: total },
      totalsCapped: capped ? { [area]: true } : {},
      hasMore: { [area]: hasMore },
      disabled: [],
      ...extra,
    },
  };
}

const ticket = (id, subject, extra = {}) => ({ id, displayRef: `TP-${id}`, subject, status: 'Open', requesterName: 'Priya Nair', assigneeName: 'Sam Okafor', createdAt: '2026-12-01T10:00:00Z', ...extra });

/** Answers per area; anything not listed comes back empty. */
function answer(map) {
  apiMock.searchAPI.area.mockImplementation((params) => {
    const fn = map[params.types];
    if (typeof fn === 'function') return fn(params);
    if (fn) return Promise.resolve(fn);
    return Promise.resolve(section(params.types, []));
  });
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{`${location.pathname}${location.search}`}</div>;
}

// Stands in for the header search pushing a new query onto a mounted /search.
function HeaderPush() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate('/search?q=monitor')}>Header search monitor</button>
      <button type="button" onClick={() => navigate('/search?q=printer', { state: { commit: Date.now() } })}>Header search printer again</button>
      <button type="button" onClick={() => navigate(-1)}>Browser back</button>
    </>
  );
}

// Another page's header search handing a query to /search (a PUSH with state.commit).
function HandOff({ to }) {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(to, { state: { commit: Date.now() } })}>Hand off</button>;
}

function renderPage(url = '/search?q=printer', { before = [] } = {}) {
  return render(
    <MemoryRouter initialEntries={[...before, url]} initialIndex={before.length}>
      <Routes>
        <Route path="/search" element={<><SearchResults /><LocationProbe /><HeaderPush /></>} />
        <Route path="*" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** /search opened the way the header opens it: from another page, a PUSH carrying state.commit. */
function renderFromHeader(url = '/search?q=printer') {
  const out = render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <Routes>
        <Route path="/search" element={<><SearchResults /><LocationProbe /><HeaderPush /></>} />
        <Route path="*" element={<><LocationProbe /><HandOff to={url} /></>} />
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Hand off' }));
  return out;
}

// Highlighting splits a subject into marks, so rows are found by their whole text.
const findRow = (re) => waitFor(() => {
  const row = screen.queryAllByTestId('search-row').find((r) => re.test(r.textContent));
  if (!row) throw new Error(`no row matching ${re}`);
  return row;
});
const locationText = () => screen.getByTestId('location').textContent;
const params = () => new URLSearchParams(locationText().split('?')[1] || '');

function setMatchMedia(desktop) {
  window.matchMedia = vi.fn((query) => ({
    matches: /min-width:\s*1024px/.test(query) ? desktop : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    addListener: vi.fn(),
    removeListener: vi.fn(),
  }));
}

beforeEach(() => {
  vi.clearAllMocks();
  clearSearchAreaCache();
  resetSearchSettingsCache();
  try { localStorage.clear(); } catch { /* no-op */ }
  who.user = { id: 1, name: 'Dana Whitfield', email: 'dana@example.com', role: 'user' };
  who.wsRole = 'admin';
  who.grant = false;
  who.onCall = true;
  who.hr = true;
  setMatchMedia(true);
  apiMock.searchAPI.getSettings.mockResolvedValue({ success: true, data: { areas: { ...ALL_ON }, defaultHistory: 'recent' } });
  apiMock.knowledgeAPI.search.mockResolvedValue({ success: true, data: [] });
  apiMock.ticketsAPI.meta.mockResolvedValue({ success: true, data: { statuses: [] } });
  apiMock.ticketsAPI.requesterPhoto.mockResolvedValue({ data: { photo: null } });
  apiMock.uiPreferencesAPI.get.mockResolvedValue({ data: null });
  apiMock.uiPreferencesAPI.set.mockResolvedValue({});
  answer({});
});

afterEach(() => { cleanup(); });

describe('SearchResults page', () => {
  test('renders blocks in fixed order as areas resolve', async () => {
    let resolveTickets;
    let resolveSimilar;
    answer({
      tickets: () => new Promise((r) => { resolveTickets = r; }),
      similar: () => new Promise((r) => { resolveSimilar = r; }),
    });
    renderPage('/search?q=printer');
    await waitFor(() => expect(resolveTickets).toBeDefined());
    await waitFor(() => expect(resolveSimilar).toBeDefined());

    await act(async () => { resolveSimilar(section('similar', [{ ...ticket(90, 'Toner smudges on prints'), score: 0.74 }])); });
    const similarBlock = await screen.findByTestId('search-block-similar');
    expect(within(similarBlock).getByText('Toner smudges on prints')).toBeInTheDocument();
    // Tickets is still loading: its block holds its place (skeleton) above Similar.
    const ticketsBlock = screen.getByTestId('search-block-tickets');
    expect(ticketsBlock).toHaveAttribute('aria-busy', 'true');
    expect(ticketsBlock.compareDocumentPosition(similarBlock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await act(async () => { resolveTickets(section('tickets', [ticket(101, 'Printer jam on floor 3')])); });
    await waitFor(() => expect(screen.getByTestId('search-block-tickets')).toHaveAttribute('aria-busy', 'false'));
    const tickets = screen.getByTestId('search-block-tickets');
    expect(within(tickets).getByText(/jam on floor 3/)).toBeInTheDocument();
    expect(tickets.compareDocumentPosition(screen.getByTestId('search-block-similar')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('See all switches area and pages with Show 25 more', async () => {
    const many = Array.from({ length: 60 }, (_, i) => ticket(1000 + i, `Printer issue ${i}`));
    answer({
      tickets: ({ offset = 0, limit }) => Promise.resolve(section('tickets', many.slice(offset, offset + limit), { total: 60, hasMore: offset + limit < 60 })),
    });
    renderPage('/search?q=printer');
    const seeAll = await screen.findByRole('link', { name: /See all 60/ });
    fireEvent.click(seeAll);
    await waitFor(() => expect(params().get('area')).toBe('tickets'));

    await waitFor(() => expect(screen.getAllByTestId('search-row')).toHaveLength(25));
    expect(apiMock.searchAPI.area).toHaveBeenCalledWith(expect.objectContaining({ types: 'tickets', limit: 25 }), expect.anything());
    fireEvent.click(screen.getByRole('button', { name: /Show 25 more/ }));
    await waitFor(() => expect(screen.getAllByTestId('search-row')).toHaveLength(50));
    expect(apiMock.searchAPI.area).toHaveBeenCalledWith(expect.objectContaining({ types: 'tickets', limit: 25, offset: 25 }), expect.anything());
    expect(screen.getByText(/Showing 50 of 60/)).toBeInTheDocument();
  });

  test('QA 12-21: Space on a highlighted ticket previews it (peek); Enter opens the full ticket', async () => {
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam on floor 3'), ticket(102, 'Printer offline')]) });
    renderPage('/search?q=printer');
    await screen.findByText(/jam on floor 3/);
    const box = screen.getByRole('searchbox', { name: 'Search' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    const rows = screen.getAllByTestId('search-row');
    await waitFor(() => expect(rows[0]).toHaveFocus());
    expect(rows[0]).toHaveAttribute('data-active', 'true');
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
    await waitFor(() => expect(rows[1]).toHaveFocus());
    fireEvent.keyDown(rows[1], { key: ' ' });
    await waitFor(() => expect(params().get('peek')).toBe('102'));
    expect(await screen.findByTestId('ticket-preview')).toHaveTextContent('Preview 102');
    expect(apiMock.ticketsAPI.meta).toHaveBeenCalledTimes(1);
  });

  test('QA 12-21: Enter opens the full ticket; Shift+Enter previews', async () => {
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam on floor 3'), ticket(102, 'Printer offline')]) });
    renderPage('/search?q=printer');
    await screen.findByText(/jam on floor 3/);
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search' }), { key: 'ArrowDown' });
    const rows = screen.getAllByTestId('search-row');
    await waitFor(() => expect(rows[0]).toHaveFocus());
    fireEvent.keyDown(rows[0], { key: 'Enter', shiftKey: true });
    await waitFor(() => expect(params().get('peek')).toBe('101'));
    cleanup();

    renderPage('/search?q=printer');
    await screen.findByText(/jam on floor 3/);
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search' }), { key: 'ArrowDown' });
    const again = screen.getAllByTestId('search-row');
    await waitFor(() => expect(again[0]).toHaveFocus());
    fireEvent.keyDown(again[0], { key: 'Enter' });
    await waitFor(() => expect(locationText()).toBe('/tickets/101'));
  });

  test('QA 12-21: a single click opens the full ticket at once (no double-click wait); the eye button previews', async () => {
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam on floor 3'), ticket(102, 'Printer offline')]) });
    renderPage('/search?q=printer');
    const row = await findRow(/jam on floor 3/);
    expect(row).toHaveAttribute('href', '/tickets/101');
    fireEvent.click(row);
    // Checked straight after the click, without waiting: nothing holds it back for a possible second click.
    expect(locationText()).toBe('/tickets/101');
    expect(screen.queryByTestId('ticket-preview')).toBeNull();
    cleanup();

    answer({ tickets: section('tickets', [ticket(101, 'Printer jam on floor 3')]) });
    renderPage('/search?q=printer');
    const eye = await screen.findByRole('button', { name: 'Preview TP-101' });
    fireEvent.click(eye);
    await waitFor(() => expect(params().get('peek')).toBe('101'));
    expect(await screen.findByTestId('ticket-preview')).toHaveTextContent('Preview 101');
  });

  test('agent sees agent rows as plain rows', async () => {
    who.user = { id: 9, name: 'Alex Kim', email: 'alex@example.com', role: 'agent' };
    who.wsRole = 'agent';
    answer({ agents: section('agents', [{ id: 4, name: 'Sam Okafor', location: 'Calgary' }]) });
    renderPage('/search?q=sam');
    const block = await screen.findByTestId('search-block-agents');
    const row = await within(block).findByRole('link', { name: /Tickets assigned to Sam Okafor/ });
    expect(row).toHaveAttribute('href', '/tickets?assignee=4');
    expect(document.querySelector('a[href^="/technician/"]')).toBeNull();
  });

  test('admin gets the technician page for agent rows', async () => {
    answer({ agents: section('agents', [{ id: 4, name: 'Sam Okafor', location: 'Calgary' }]) });
    renderPage('/search?q=sam');
    const block = await screen.findByTestId('search-block-agents');
    await waitFor(() => expect(within(block).getByRole('link', { name: /Sam Okafor/ })).toHaveAttribute('href', '/technician/4'));
  });

  test('Standard role has no Knowledge area', async () => {
    who.wsRole = 'viewer';
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam')]) });
    renderPage('/search?q=printer');
    await findRow(/Printer jam/);
    const nav = screen.getByTestId('search-area-list');
    expect(within(nav).queryByText('Knowledge')).toBeNull();
    expect(screen.queryByTestId('search-block-knowledge')).toBeNull();
    expect(apiMock.knowledgeAPI.search).not.toHaveBeenCalled();
  });

  test('disabled area is absent from list and blocks', async () => {
    apiMock.searchAPI.getSettings.mockResolvedValue({ success: true, data: { areas: { ...ALL_ON, requesters: false }, defaultHistory: 'recent' } });
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam')]) });
    renderPage('/search?q=printer');
    await findRow(/Printer jam/);
    const nav = screen.getByTestId('search-area-list');
    expect(within(nav).getByText('Tickets')).toBeInTheDocument();
    expect(within(nav).queryByText('Requesters')).toBeNull();
    expect(screen.queryByTestId('search-block-requesters')).toBeNull();
    expect(apiMock.searchAPI.area.mock.calls.some(([p]) => p.types === 'requesters')).toBe(false);
  });

  test('no results offers Search all history', async () => {
    renderPage('/search?q=zzqx');
    const widen = await screen.findByRole('button', { name: 'Search all history' });
    expect(screen.getByText(/No results for/)).toBeInTheDocument();
    fireEvent.click(widen);
    await waitFor(() => expect(params().get('history')).toBe('all'));
  });

  test('phone width shows tab strip', async () => {
    setMatchMedia(false);
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam')]) });
    renderPage('/search?q=printer');
    const tabs = await screen.findByTestId('search-area-tabs');
    expect(screen.queryByTestId('search-area-list')).toBeNull();
    const all = within(tabs).getByRole('link', { name: /All/ });
    expect(all).toHaveAttribute('aria-current', 'page');
    fireEvent.click(within(tabs).getByRole('link', { name: /Tickets/ }));
    await waitFor(() => expect(params().get('area')).toBe('tickets'));
  });

  test('phone tab strip fades at the right while more tabs are off-screen and scrolls the active tab into view', async () => {
    setMatchMedia(false);
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam')]) });
    renderPage('/search?q=printer');
    const nav = await screen.findByTestId('search-area-tabs');
    // jsdom has no layout: a 390 px strip holding 900 px of tabs.
    Object.defineProperty(nav, 'clientWidth', { configurable: true, value: 390 });
    Object.defineProperty(nav, 'scrollWidth', { configurable: true, value: 900 });
    Object.defineProperty(nav, 'scrollLeft', { configurable: true, writable: true, value: 0 });
    fireEvent.scroll(nav);
    expect(await screen.findByTestId('search-area-tabs-fade')).toHaveClass('from-background');

    const tasks = within(nav).getByRole('link', { name: /Tasks/ });
    Object.defineProperty(tasks, 'offsetLeft', { configurable: true, value: 600 });
    Object.defineProperty(tasks, 'offsetWidth', { configurable: true, value: 80 });
    fireEvent.click(tasks);
    await waitFor(() => expect(params().get('area')).toBe('tasks'));
    await waitFor(() => expect(nav.scrollLeft).toBe(600 + 80 - 390 + 16));

    // Scrolled to the end: nothing more to the right, no fade.
    nav.scrollLeft = 510;
    fireEvent.scroll(nav);
    await waitFor(() => expect(screen.queryByTestId('search-area-tabs-fade')).toBeNull());
  });

  test('phone: the scope and history choices each take a full row below sm, full labels kept', async () => {
    setMatchMedia(false);
    renderPage('/search?q=printer');
    for (const name of ['Workspaces', 'History']) {
      const select = await screen.findByRole('combobox', { name });
      expect(select.className).toMatch(/(^| )basis-full( |$)/);
      expect(select.className).toContain('sm:basis-auto');
    }
    expect(screen.getByRole('option', { name: 'Open + last 12 months' })).toBeInTheDocument();
  });

  test('a Knowledge flag sits outside the truncated snippet', async () => {
    answer({});
    apiMock.knowledgeAPI.search.mockResolvedValue({
      success: true,
      data: [{ id: 7, title: 'Printer setup', score: 0.4, needsReview: true, snippet: 'A very long snippet that a phone row cuts off well before its end…', section: { heading: 'Drivers' } }],
    });
    renderPage('/search?q=printer');
    const flag = await within(await screen.findByTestId('search-block-knowledge')).findByTestId('knowledge-flag');
    expect(flag).toHaveTextContent('Needs review');
    expect(flag.closest('.truncate')).toBeNull();
    expect(flag.className).toContain('shrink-0');
  });

  test('starts on the workspace default history when the URL has none', async () => {
    apiMock.searchAPI.getSettings.mockResolvedValue({ success: true, data: { areas: { ...ALL_ON }, defaultHistory: 'all' } });
    renderPage('/search?q=printer');
    await waitFor(() => expect(apiMock.searchAPI.area).toHaveBeenCalled());
    expect(apiMock.searchAPI.area.mock.calls.every(([p]) => p.history === 'all')).toBe(true);
  });

  test('Knowledge gap signal only for the committed query', async () => {
    const commits = (q) => apiMock.knowledgeAPI.search.mock.calls.filter(([text, o]) => text === q && o?.commit);
    renderFromHeader('/search?q=printer');
    // Opened with a query (from the header): committed once.
    await waitFor(() => expect(commits('printer')).toHaveLength(1));
    expect(commits('printer')[0][1]).toEqual(expect.objectContaining({ from: 'search', commit: true }));
    const box = screen.getByRole('searchbox', { name: 'Search' });
    fireEvent.change(box, { target: { value: 'printer toner' } });
    await waitFor(() => expect(apiMock.knowledgeAPI.search).toHaveBeenCalledWith('printer toner', expect.anything()));
    await waitFor(() => expect(params().get('q')).toBe('printer toner')); // typing replaces the URL
    expect(commits('printer toner')).toHaveLength(0);

    // Enter on the query already fetched while typing still sends the signal.
    fireEvent.submit(box.closest('form'));
    await waitFor(() => expect(commits('printer toner')).toHaveLength(1));

    // A new query pushed here from the header is committed too.
    fireEvent.click(screen.getByRole('button', { name: 'Header search monitor' }));
    await waitFor(() => expect(commits('monitor')).toHaveLength(1));
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('monitor');
  });

  test('Enter in the header with the identical query counts as a new commit', async () => {
    const commits = (q) => apiMock.knowledgeAPI.search.mock.calls.filter(([text, o]) => text === q && o?.commit);
    renderFromHeader('/search?q=printer');
    await waitFor(() => expect(commits('printer')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Header search printer again' }));
    await waitFor(() => expect(commits('printer')).toHaveLength(2));
  });

  test('a shared link, a reload or Back (POP) is not a committed search', async () => {
    const commits = (q) => apiMock.knowledgeAPI.search.mock.calls.filter(([text, o]) => text === q && o?.commit);
    // Opened straight from an address (initial POP): the rows load, no gap signal.
    renderPage('/search?q=printer');
    await waitFor(() => expect(apiMock.knowledgeAPI.search).toHaveBeenCalledWith('printer', expect.anything()));
    await waitFor(() => expect(apiMock.searchAPI.area).toHaveBeenCalled());
    await new Promise((r) => { setTimeout(r, 50); });
    expect(commits('printer')).toHaveLength(0);
    // Enter on the page is a commit.
    fireEvent.submit(screen.getByRole('searchbox', { name: 'Search' }).closest('form'));
    await waitFor(() => expect(commits('printer')).toHaveLength(1));
    // A new query from the header, then Back to this one: Back does not count again.
    fireEvent.click(screen.getByRole('button', { name: 'Header search monitor' }));
    await waitFor(() => expect(commits('monitor')).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    await waitFor(() => expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('printer'));
    await new Promise((r) => { setTimeout(r, 50); });
    expect(commits('printer')).toHaveLength(1);
  });

  test('blocks hold their place until the search settles; the Go to slot is reserved for Knowledge', async () => {
    let resolveKnowledge;
    let resolveTasks;
    apiMock.knowledgeAPI.search.mockImplementation((q, o) => (o?.commit
      ? Promise.resolve({ success: true, data: [] })
      : new Promise((r) => { resolveKnowledge = r; })));
    answer({
      tickets: section('tickets', [ticket(101, 'Printer jam')]),
      tasks: () => new Promise((r) => { resolveTasks = r; }),
    });
    renderPage('/search?q=printer');
    await findRow(/Printer jam/);
    // Agents came back empty but stays mounted (one line) while others are still out.
    const agents = await screen.findByTestId('search-block-agents');
    expect(within(agents).getByTestId('search-block-empty')).toHaveTextContent('Nothing in Agents for “printer”.');
    // Every loading block holds a full block of skeleton rows.
    const tasks = screen.getByTestId('search-block-tasks');
    expect(tasks).toHaveAttribute('aria-busy', 'true');
    expect(tasks.querySelectorAll('.tp-search-skeleton.w-16')).toHaveLength(5);
    // The Go to band's slot exists before Knowledge answers.
    const band = screen.getByTestId('search-goto');
    expect(band).toHaveAttribute('aria-busy', 'true');
    expect(within(band).getByTestId('search-goto-pending')).toBeInTheDocument();
    const tickets = screen.getByTestId('search-block-tickets');
    expect(band.compareDocumentPosition(tickets) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    await act(async () => { resolveKnowledge({ success: true, data: [{ id: 7, title: 'Printer jams — fix steps', score: 0.82, section: { heading: 'Clear the tray' } }] }); });
    await waitFor(() => expect(within(screen.getByTestId('search-goto')).getByRole('link', { name: /fix steps/ })).toHaveAttribute('href', '/knowledge/articles/7'));
    expect(screen.getByTestId('search-block-agents')).toBe(agents); // never unmounted

    await act(async () => { resolveTasks(section('tasks', [])); });
    // Settled: empty areas fold into one line, the band keeps only what it found.
    await waitFor(() => expect(screen.queryByTestId('search-block-agents')).toBeNull());
    expect(screen.getByTestId('search-empty-line')).toHaveTextContent(/Nothing in .*Agents/);
    expect(within(screen.getByTestId('search-goto')).queryByTestId('search-goto-pending')).toBeNull();
  });

  test('arrow keys walk the area list; Space opens the focused area', async () => {
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam')]) });
    renderPage('/search?q=printer');
    await findRow(/Printer jam/);
    const nav = screen.getByTestId('search-area-list');
    const links = within(nav).getAllByRole('link');
    links[1].focus(); // Tickets
    fireEvent.keyDown(links[1], { key: 'ArrowDown' });
    expect(links[2]).toHaveFocus(); // In conversations
    fireEvent.keyDown(links[2], { key: 'ArrowUp' });
    expect(links[1]).toHaveFocus();
    fireEvent.keyDown(links[1], { key: 'ArrowUp' });
    expect(links[0]).toHaveFocus(); // All results
    fireEvent.keyDown(links[0], { key: 'ArrowDown' });
    fireEvent.keyDown(links[1], { key: 'ArrowDown' });
    fireEvent.keyDown(links[2], { key: ' ' });
    await waitFor(() => expect(params().get('area')).toBe('conversations'));
  });

  test('department rows open the Tickets list across every status, on the search\'s created window', async () => {
    answer({ departments: section('departments', [{ name: 'Finance' }]) });
    renderPage('/search?q=finance');
    const row = await findRow(/Finance/);
    expect(row).toHaveAttribute('href', '/tickets?q=Finance&status=any&created=365d');
    cleanup();

    renderPage('/search?q=finance&history=all');
    expect(await findRow(/Finance/)).toHaveAttribute('href', '/tickets?q=Finance&status=any&created=all');
  });

  test('"Filter the Tickets list by this text" carries the created window, so the stored list window never hides rows', async () => {
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam')]) });
    renderPage('/search?q=printer&area=tickets');
    expect(await screen.findByRole('link', { name: /Filter the Tickets list by this text/ })).toHaveAttribute('href', '/tickets?q=printer&status=any&created=365d');
    cleanup();

    renderPage('/search?q=printer&area=tickets&history=all');
    expect(await screen.findByRole('link', { name: /Filter the Tickets list by this text/ })).toHaveAttribute('href', '/tickets?q=printer&status=any&created=all');
  });

  test('scope All: an area switched off here that searches only this workspace is never asked for', async () => {
    apiMock.searchAPI.getSettings.mockResolvedValue({ success: true, data: { areas: { ...ALL_ON, requesters: false, agents: false, conversations: false }, defaultHistory: 'recent' } });
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam')]) });
    renderPage('/search?q=printer&scope=all');
    await findRow(/Printer jam/);
    const asked = apiMock.searchAPI.area.mock.calls.map(([p]) => p.types);
    expect(asked).not.toContain('requesters');
    expect(asked).not.toContain('agents');
    // Conversations run across workspaces: another workspace may allow them.
    expect(asked).toContain('conversations');
    const nav = screen.getByTestId('search-area-list');
    expect(within(nav).queryByText('Requesters')).toBeNull();
  });

  test('a 2-character query lists message text and meaning as "from 3 characters", not as empty', async () => {
    answer({ tickets: section('tickets', [ticket(101, 'PR approval stuck')]) });
    renderPage('/search?q=pr');
    await findRow(/approval stuck/);
    const nav = screen.getByTestId('search-area-list');
    const conv = within(nav).getByRole('link', { name: /In conversations/ });
    expect(conv).toHaveTextContent('from 3 characters');
    expect(within(nav).getByRole('link', { name: /Similar/ })).toHaveTextContent('from 3 characters');
    expect(screen.queryByTestId('search-block-conversations')).toBeNull();
    expect(screen.queryByTestId('search-block-similar')).toBeNull();
    expect(screen.getByTestId('search-waiting-line')).toHaveTextContent(/In conversations and Similar meaning are searched from 3 characters/);
    await waitFor(() => expect(screen.getByTestId('search-empty-line')).toBeInTheDocument());
    expect(screen.getByTestId('search-empty-line')).not.toHaveTextContent(/conversations|Similar/);
    expect(apiMock.searchAPI.area.mock.calls.some(([p]) => p.types === 'conversations' || p.types === 'similar')).toBe(false);

    // The one-area view says the same, and asks nothing.
    fireEvent.click(conv);
    const view = await screen.findByTestId('search-area-conversations');
    expect(view).toHaveTextContent('In conversations is searched from 3 characters.');
    expect(apiMock.searchAPI.area.mock.calls.some(([p]) => p.types === 'conversations')).toBe(false);
  });

  test('an agent with an admin workspace role still gets plain agent rows unless granted', async () => {
    who.user = { id: 9, name: 'Alex Kim', email: 'alex@example.com', role: 'agent' };
    who.wsRole = 'admin';
    answer({ agents: section('agents', [{ id: 4, name: 'Sam Okafor' }]) });
    renderPage('/search?q=sam');
    expect(await findRow(/Sam Okafor/)).toHaveAttribute('href', '/tickets?assignee=4');
    cleanup();

    who.wsRole = 'agent';
    who.grant = true; // Settings → Members → "Can see the Dashboard"
    renderPage('/search?q=sam');
    expect(await findRow(/Sam Okafor/)).toHaveAttribute('href', '/technician/4');
  });

  test('links and buttons are 44 px touch targets on phone', async () => {
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam')], { total: 9 }) });
    renderPage('/search?q=printer');
    const seeAll = await screen.findByRole('link', { name: /See all 9/ });
    expect(seeAll.className).toMatch(/min-h-\[44px\].*lg:min-h-0/);
    const line = await screen.findByTestId('search-empty-line');
    for (const el of [...within(line).getAllByRole('button'), within(line).getByRole('link')]) expect(el.className).toContain('min-h-[44px]');
    cleanup();

    answer({ tasks: () => Promise.reject(new Error('boom')) });
    renderPage('/search?q=printer&area=tasks');
    const retry = await within(await screen.findByTestId('search-area-tasks')).findByRole('button', { name: 'Retry' });
    expect(retry.className).toContain('min-h-[44px]');
  });

  test('closing the peek steps Back and returns focus to the row', async () => {
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam on floor 3'), ticket(102, 'Printer offline')]) });
    renderPage('/search?q=printer', { before: ['/dashboard'] });
    await screen.findByText(/jam on floor 3/);
    fireEvent.keyDown(screen.getByRole('searchbox', { name: 'Search' }), { key: 'ArrowDown' });
    const rows = screen.getAllByTestId('search-row');
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
    await waitFor(() => expect(rows[1]).toHaveFocus());
    fireEvent.keyDown(rows[1], { key: ' ' });
    await screen.findByTestId('ticket-preview');
    const close = screen.getByRole('button', { name: 'Close preview' });
    close.focus();
    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByTestId('ticket-preview')).toBeNull());
    expect(locationText()).toBe('/search?q=printer');
    await waitFor(() => expect(rows[1]).toHaveFocus());
    // The peek's entry was stepped over, not copied: the next Back leaves the page.
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }));
    await waitFor(() => expect(locationText()).toBe('/dashboard'));
  });

  test('a row click navigates without a reload', async () => {
    answer({ tickets: section('tickets', [ticket(101, 'Printer jam')]) });
    renderPage('/search?q=printer');
    const icon = await findRow(/Printer jam/);
    fireEvent.click(icon);
    await waitFor(() => expect(locationText()).toBe('/tickets/101'));
  });

  test('Pages & settings hide On-call when the rotation is off', async () => {
    renderPage('/search?q=on-call');
    const block = await screen.findByTestId('search-block-pages');
    expect(within(block).getByRole('link', { name: /^On-call/ })).toHaveAttribute('href', '/on-call');
    cleanup();

    who.onCall = false;
    renderPage('/search?q=on-call');
    await waitFor(() => expect(screen.getByTestId('search-live')).toHaveTextContent(/result/));
    expect(screen.queryByRole('link', { name: /^On-call/ })).toBeNull();
  });

  test('under 2 characters asks for more', async () => {
    renderPage('/search?q=p');
    expect(await screen.findByText('Type at least 2 characters')).toBeInTheDocument();
    expect(apiMock.searchAPI.area).not.toHaveBeenCalled();
  });

  test('conversation snippets show markup as text and mark the matches', async () => {
    answer({
      conversations: section('conversations', [{
        id: 5, ticketId: 101, displayRef: 'TP-101', subject: 'Printer jam', where: 'conversation', authorName: 'Alex Kim', snippet: '<img src=x onerror=alert(1)> the [[printer]] is jammed',
      }]),
    });
    renderPage('/search?q=printer');
    const block = await screen.findByTestId('search-block-conversations');
    await waitFor(() => expect(within(block).getByText(/onerror=alert/)).toBeInTheDocument());
    expect(block.querySelector('img')).toBeNull();
    const marks = [...block.querySelectorAll('mark.tp-search-mark')].map((m) => m.textContent);
    expect(marks).toContain('printer');
  });

  test('an area failing offers Retry while the rest stand', async () => {
    let fail = true;
    answer({
      tickets: section('tickets', [ticket(101, 'Printer jam')]),
      tasks: () => (fail ? Promise.reject(new Error('boom')) : Promise.resolve(section('tasks', [{ id: 3, title: 'Replace printer toner', status: 'open', ticket: { id: 101, displayRef: 'TP-101' } }]))),
    });
    renderPage('/search?q=printer');
    const block = await screen.findByTestId('search-block-tasks');
    await within(block).findByText(/Couldn.t search Tasks right now/);
    expect(await findRow(/Printer jam/)).toBeInTheDocument();
    fail = false;
    fireEvent.click(within(block).getByRole('button', { name: 'Retry' }));
    const row = await findRow(/Replace printer toner/);
    expect(screen.getByTestId('search-block-tasks')).toContainElement(row);
    expect(row).toHaveAttribute('href', '/tickets/101?tab=tasks');
  });
});
