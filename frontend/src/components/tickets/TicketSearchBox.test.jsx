/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

// Search v2 — the tickets-page search box: recents on focus, results as you
// type after the idle delay, direct refs, keyboard, row actions.

const apiMock = vi.hoisted(() => ({
  searchAPI: { global: vi.fn(), getSettings: vi.fn() },
  uiPreferencesAPI: { get: vi.fn(), set: vi.fn() },
  ticketsAPI: { requesterPhoto: vi.fn().mockResolvedValue({ data: { photo: null } }) },
}));
vi.mock('../../services/api', () => apiMock);
const wsMock = vi.hoisted(() => ({ switchWorkspace: vi.fn() }));
vi.mock('../../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'IT' }, availableWorkspaces: [{ id: 1, name: 'IT' }, { id: 2, name: 'Accounting' }], switchWorkspace: wsMock.switchWorkspace }) }));

import TicketSearchBox, {
  SEARCH_IDLE_MS, dedupeSimilar, directRef, listSearchText, viewAllSearch,
} from './TicketSearchBox';
import { resetSearchSettingsCache } from '../search/useSearchSettings';
import { RECENT_SEARCHES_KEY, RECENT_TICKETS_KEY } from '../../utils/recentSearches';

const sections = {
  tickets: [
    { id: 153877, displayRef: '#153877', subject: 'RE: New Hire: Sabina Sanchez', status: 'Open', requesterName: 'HR', assigneeName: 'Reza' },
    { id: 200168, displayRef: '#200168', subject: 'Corrective Action Over Due', status: 'Closed', requesterName: 'Sabina Greer' },
  ],
  requesters: [{ id: 9, name: 'Sabina Greer', email: 'sgreer@bgc.ca', jobTitle: 'Office Administrator', department: 'Colorado', ticketCount: 12 }],
  agents: [{ id: 3, name: 'Sabina Novak', location: 'Calgary' }],
  departments: [{ name: 'Sabina Dept' }],
  tasks: [{ id: 5, title: 'Call Sabina', ticket: { id: 77, displayRef: 'TP-77' } }],
};

// Result rows in order, without the scope link at the top of the panel (also an option for the arrow keys).
const resultOptions = (panel) => within(panel).getAllByRole('option').filter((o) => o.dataset.testid !== 'search-scope-link');

function Harness(props) {
  const [value, setValue] = useState(props.initial || '');
  return <TicketSearchBox value={value} onChange={setValue} {...props} />;
}

describe('TicketSearchBox', () => {
  beforeEach(() => {
    localStorage.clear();
    apiMock.searchAPI.global.mockReset();
    apiMock.searchAPI.getSettings.mockReset().mockRejectedValue(new Error('none')); // fails open: every area on
    resetSearchSettingsCache();
    apiMock.uiPreferencesAPI.get.mockReset().mockResolvedValue({ data: { value: null } });
    apiMock.uiPreferencesAPI.set.mockReset().mockResolvedValue({});
  });
  afterEach(() => cleanup());

  test('directRef recognises #n, bare numbers and TP-n', () => {
    expect(directRef('#242054')).toEqual({ kind: 'fs', number: 242054, label: '#242054' });
    expect(directRef('242054')).toMatchObject({ kind: 'fs' });
    expect(directRef('tp-1042')).toEqual({ kind: 'tp', number: 1042, label: 'TP-1042' });
    expect(directRef('sabina')).toBeNull();
    expect(directRef('123')).toBeNull();
  });

  test('focused and empty: recent searches (with remove + clear all) and recently viewed tickets', async () => {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(['sabina', '#242054']));
    localStorage.setItem(RECENT_TICKETS_KEY, JSON.stringify([{ id: 242769, displayRef: '#242769', subject: 'Passkey issue', at: Date.now() - 60000 }]));
    const onApply = vi.fn(); const onOpenTicket = vi.fn();
    render(<Harness onApply={onApply} onOpenTicket={onOpenTicket} />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.focus(box);
    const panel = await screen.findByRole('listbox', { name: 'Recent searches' });
    expect(within(panel).getByText('sabina')).toBeInTheDocument();
    expect(within(panel).getByText('Passkey issue')).toBeInTheDocument();
    // remove one
    fireEvent.click(within(panel).getByRole('button', { name: 'Remove #242054 from recent searches' }));
    expect(within(panel).queryByText('#242054')).not.toBeInTheDocument();
    // click a recent → applies as the list filter
    fireEvent.click(within(panel).getByText('sabina'));
    expect(onApply).toHaveBeenCalledWith('sabina');
    // recently viewed → opens the ticket (box emptied first: a query switches the panel to results)
    fireEvent.change(box, { target: { value: '' } });
    fireEvent.focus(box);
    fireEvent.click(await screen.findByText('Passkey issue'));
    expect(onOpenTicket).toHaveBeenCalledWith(242769, { newTab: false });
    // clear all
    fireEvent.focus(box);
    fireEvent.click(await screen.findByRole('button', { name: 'Clear all' }));
    expect(JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY))).toEqual([]);
  });

  test('typing waits for the idle delay, shows a spinner, then grouped results with highlights and the ticket total', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { query: 'sabina', sections, totals: { tickets: 196 } } });
    const onOpenTicket = vi.fn(); const onOpenRequester = vi.fn(); const onApply = vi.fn();
    render(<Harness onOpenTicket={onOpenTicket} onOpenRequester={onOpenRequester} onApply={onApply} />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'sabina' } });
    expect(screen.getByLabelText('Searching')).toBeInTheDocument();
    expect(apiMock.searchAPI.global).not.toHaveBeenCalled();
    // QA 11-09 #6: conversations are searched by default — perf D3: in their
    // own request beside the ticket sections, each cancellable.
    await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledWith('sabina', undefined, expect.objectContaining({ scope: undefined, history: undefined, signal: expect.any(AbortSignal) })), { timeout: SEARCH_IDLE_MS + 1500 });
    expect(apiMock.searchAPI.global).toHaveBeenCalledWith('sabina', 'conversations', expect.objectContaining({ scope: undefined }));
    const panel = await screen.findByRole('listbox', { name: 'Search results' }, { timeout: 2000 });
    expect(within(panel).getByText('Tickets')).toBeInTheDocument();
    expect(within(panel).getByText('196')).toBeInTheDocument();
    // D1: the scope is in view at the top of the panel, with the way to widen it.
    expect(within(panel).getByTestId('search-scope')).toHaveTextContent('Open tickets and the last 12 months');
    // D1: "View all N" opens the list on the same scope (created=365d), so N holds; all history is one click.
    expect(within(panel).getByText('View all 196 in the list')).toBeInTheDocument();
    expect(within(panel).getByRole('option', { name: 'Search all history' })).toBeInTheDocument();
    expect(within(panel).getAllByText('Sabina').length).toBeGreaterThan(0); // highlighted fragment
    expect(within(panel).getByText('Requesters')).toBeInTheDocument();
    expect(within(panel).getByText('12 tickets →')).toBeInTheDocument();
    expect(within(panel).getByText('Agents')).toBeInTheDocument();
    expect(within(panel).getByText('Departments')).toBeInTheDocument();
    expect(within(panel).getByText('Tasks')).toBeInTheDocument();
    expect(screen.queryByLabelText('Searching')).not.toBeInTheDocument();

    // ticket row → peek; ctrl-click → full page
    fireEvent.click(within(panel).getAllByTitle('Open in the peek panel · Ctrl-click for the full page')[0]);
    expect(onOpenTicket).toHaveBeenCalledWith(153877, { newTab: false });
    // requester row → requester handler (refocus reopens the panel with the same results)
    fireEvent.focus(box);
    fireEvent.click(await screen.findByText('12 tickets →', {}, { timeout: 2000 }));
    expect(onOpenRequester).toHaveBeenCalledWith(expect.objectContaining({ id: 9, name: 'Sabina Greer' }));
    // the query is remembered as a recent
    expect(JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY))).toEqual(['sabina']);
  });

  test('a direct ref shows an "Open" row first and Enter opens it; plain Enter applies the filter', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections: { tickets: [{ id: 21787, displayRef: '#242054', subject: 'DNS and Microsoft 365 support', status: 'Open' }] }, totals: { tickets: 1 } } });
    const onOpenTicket = vi.fn(); const onApply = vi.fn();
    render(<Harness onOpenTicket={onOpenTicket} onApply={onApply} />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: '#242054' } });
    await screen.findAllByText(/DNS and Microsoft 365 support/, {}, { timeout: 2000 });
    const panel = screen.getByRole('listbox', { name: 'Search results' });
    expect(resultOptions(panel)[0]).toHaveTextContent(/Open #242054 — DNS and Microsoft 365 support/);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onOpenTicket).toHaveBeenCalledWith(21787, { newTab: false });

    fireEvent.change(box, { target: { value: 'printer' } });
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections: {}, totals: {} } });
    await screen.findByText('No match in open tickets or the last 12 months', {}, { timeout: 2000 });
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onApply).toHaveBeenCalledWith('printer');
  });

  test('keyboard: arrows move the highlight across sections, Escape closes, "/" focuses from the page', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections, totals: { tickets: 2 } } });
    const onOpenRequester = vi.fn();
    render(<Harness onOpenRequester={onOpenRequester} />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'sabina' } });
    await screen.findByRole('listbox', { name: 'Search results' }, { timeout: 2000 });
    await screen.findByText('12 tickets →');
    // rows: ticket, ticket, view-all, requester …
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    fireEvent.keyDown(box, { key: 'ArrowDown' });
    expect(screen.getByText('12 tickets →').closest('[role="option"]')).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onOpenRequester).toHaveBeenCalled();
    fireEvent.focus(box);
    fireEvent.keyDown(box, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('listbox')).not.toBeInTheDocument());
    box.blur();
    fireEvent.keyDown(document.body, { key: '/' });
    expect(document.activeElement).toBe(box);
  });

  test('the server copy of recent searches wins on mount', async () => {
    localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(['stale']));
    apiMock.uiPreferencesAPI.get.mockResolvedValue({ data: { value: ['fresh one', 'fresh two'] } });
    render(<Harness />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Search tickets' }));
    const panel = await screen.findByRole('listbox', { name: 'Recent searches' });
    await within(panel).findByText('fresh one');
    expect(within(panel).getByText('fresh one')).toBeInTheDocument();
    expect(within(panel).queryByText('stale')).not.toBeInTheDocument();
  });

  test('Search v3: "Include conversations" (on by default) adds the section, "All my workspaces" tags rows and a cross-workspace hit switches there', async () => {
    localStorage.clear();
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections: {
      tickets: [{ id: 5, displayRef: 'TP-5', subject: 'VPN in AP', status: 'Open', workspaceId: 2, workspaceName: 'Accounting' }],
      conversations: [{ id: 77, entryId: 77, ticketId: 45321, displayRef: '#242758', subject: 'Kamloops headsets', status: 'Open', where: 'conversation', authorName: 'Corina Schnell', snippet: 'the [[Jabra]] speakers arrived', workspaceId: 1, workspaceName: 'IT' }],
    }, totals: { tickets: 1, conversations: 1 } } });
    const onOpenTicket = vi.fn();
    render(<Harness onOpenTicket={onOpenTicket} />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'jabra' } });
    await screen.findByRole('listbox', { name: 'Search results' }, { timeout: 2000 });
    expect(screen.getByLabelText('Include conversations')).toBeChecked();
    fireEvent.click(screen.getByLabelText('All my workspaces'));
    await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenLastCalledWith('jabra', 'conversations', expect.objectContaining({ scope: 'all' })), { timeout: 2000 });
    expect(apiMock.searchAPI.global).toHaveBeenCalledWith('jabra', undefined, expect.objectContaining({ scope: 'all' }));
    expect(localStorage.getItem('tp_search_scope')).toBe('1');
    const panel = await screen.findByRole('listbox', { name: 'Search results' });
    expect(within(panel).getByText('In conversations')).toBeInTheDocument();
    expect(within(panel).getByText(/Corina Schnell:/)).toBeInTheDocument();
    expect(within(panel).getByText('Jabra').tagName).toBe('MARK');
    expect(within(panel).getByText('Accounting')).toBeInTheDocument(); // workspace tag on the AP ticket
    // conversation hit in this workspace → opens here
    fireEvent.click(within(panel).getByText(/Corina Schnell:/));
    expect(onOpenTicket).toHaveBeenCalledWith(45321, { newTab: false });
    // ticket in the other workspace → switch and land on it
    fireEvent.focus(box);
    fireEvent.click(await screen.findByText('VPN in AP'));
    expect(wsMock.switchWorkspace).toHaveBeenCalledWith(2, { landOn: '/tickets/5' });
    expect(onOpenTicket).toHaveBeenCalledTimes(1);
  });

  // QA 10-20 #1: "View all 18" did nothing for a person whose list was
  // filtered to Open + their own tickets: it re-applied the same filters.
  test('"View all N in the list" asks for the list with the search alone', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { query: 'slope', sections, totals: { tickets: 18 } } });
    const onApply = vi.fn(); const onViewAll = vi.fn();
    render(<Harness onApply={onApply} onViewAll={onViewAll} />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'Slope/W License' } });
    fireEvent.click(await screen.findByText('View all 18 in the list', {}, { timeout: SEARCH_IDLE_MS + 2000 }));
    expect(onViewAll).toHaveBeenCalledWith('Slope/W License', { allTime: false });
    expect(onApply).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem(RECENT_SEARCHES_KEY))).toEqual(['Slope/W License']);
  });

  // Perf D1 (6 Dec 2026): open + last 12 months first; "Search all history" widens one search.
  test('"Search all history" re-runs with history=all; then "View all N" promises N on an All-time list', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { query: 'slope', sections, totals: { tickets: 18 } } });
    const onViewAll = vi.fn();
    render(<Harness onViewAll={onViewAll} />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'slope' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Search all history' }, { timeout: SEARCH_IDLE_MS + 2000 }));
    await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledWith('slope', undefined, expect.objectContaining({ history: 'all' })), { timeout: SEARCH_IDLE_MS + 2000 });
    const scope = screen.getByTestId('search-scope');
    expect(scope).toHaveTextContent('All history');
    fireEvent.click(await screen.findByText('View all 18 in the list', {}, { timeout: 2000 }));
    expect(onViewAll).toHaveBeenCalledWith('slope', { allTime: true });
  });

  test('"Back to recent" returns to open tickets · last 12 months', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections, totals: { tickets: 18 } } });
    render(<Harness />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'slope' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Search all history' }, { timeout: SEARCH_IDLE_MS + 2000 }));
    fireEvent.click(await screen.findByRole('option', { name: 'Back to recent' }));
    expect(screen.getByTestId('search-scope')).toHaveTextContent('Open tickets and the last 12 months');
    await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenLastCalledWith('slope', expect.anything(), expect.objectContaining({ history: undefined })), { timeout: SEARCH_IDLE_MS + 2000 });
  });

  test('D3: one or two letters say message text needs three; three letters drop the hint', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections: {}, totals: {} } });
    render(<Harness />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'p' } });
    expect(await screen.findByTestId('search-text-hint')).toHaveTextContent('Type 3 or more letters to search message text');
    fireEvent.change(box, { target: { value: 'pa' } });
    expect(screen.getByTestId('search-text-hint')).toBeInTheDocument();
    fireEvent.change(box, { target: { value: 'pas' } });
    expect(screen.queryByTestId('search-text-hint')).not.toBeInTheDocument();
  });

  test('no hint when "Include conversations" is off', async () => {
    localStorage.setItem('tp_search_conversations', '0');
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections: {}, totals: {} } });
    render(<Harness />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'pa' } });
    await screen.findByRole('listbox', { name: 'Search results' });
    expect(screen.queryByTestId('search-text-hint')).not.toBeInTheDocument();
  });

  test('a capped count reads "200+"; nothing found offers all history', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections: { tickets: sections.tickets }, totals: { tickets: 200 }, totalsCapped: { tickets: true } } });
    render(<Harness />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'password' } });
    const panel = await screen.findByRole('listbox', { name: 'Search results' }, { timeout: SEARCH_IDLE_MS + 2000 });
    expect(await within(panel).findByText('200+')).toBeInTheDocument();

    apiMock.searchAPI.global.mockResolvedValue({ data: { sections: {}, totals: {} } });
    fireEvent.change(box, { target: { value: 'zzqx' } });
    expect(await screen.findByText('No match in open tickets or the last 12 months', {}, { timeout: SEARCH_IDLE_MS + 2000 })).toBeInTheDocument();
    // The empty state offers the same way out as the scope line.
    expect(screen.getByRole('option', { name: 'Search all history' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Search all history' })).toBeInTheDocument();
  });

  test('perf: each keystroke cancels the request in flight; two letters search tickets but not conversations', async () => {
    apiMock.searchAPI.global.mockImplementation(() => new Promise(() => {}));
    render(<Harness />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'pa' } });
    await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledTimes(1), { timeout: SEARCH_IDLE_MS + 1500 });
    expect(apiMock.searchAPI.global.mock.calls[0][1]).toBeUndefined(); // tickets & people only
    const firstSignal = apiMock.searchAPI.global.mock.calls[0][2].signal;
    expect(firstSignal.aborted).toBe(false);
    fireEvent.change(box, { target: { value: 'pas' } });
    expect(firstSignal.aborted).toBe(true);
    await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledWith('pas', 'conversations', expect.anything()), { timeout: SEARCH_IDLE_MS + 1500 });
  });

  // QA 11-09 #6: on for everyone; an explicit off is remembered.
  test('"Include conversations" is on with nothing stored; an explicit off is remembered', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections: {}, totals: {} } });
    const { unmount } = render(<Harness />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'printer' } });
    await screen.findByRole('listbox', { name: 'Search results' }, { timeout: 2000 });
    const toggle = screen.getByLabelText('Include conversations');
    expect(toggle).toBeChecked();
    fireEvent.click(toggle);
    expect(localStorage.getItem('tp_search_conversations')).toBe('0');
    await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenLastCalledWith('printer', undefined, expect.objectContaining({ scope: undefined })), { timeout: 2000 });
    unmount();

    render(<Harness initial="printer" />);
    fireEvent.focus(screen.getByRole('combobox', { name: 'Search tickets' }));
    expect(await screen.findByLabelText('Include conversations')).not.toBeChecked();
  });

  // QA 11-09 #5: a ticket closed into another is found by its number and says where it went.
  test('a combined ticket shows "Combined into TP-…" and the link opens the surviving ticket', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections: { tickets: [
      { id: 119898, displayRef: 'TP-11639', subject: 'Second monitor flickers', status: 'Closed', combinedInto: { id: 119897, displayRef: 'TP-11638', kind: 'combined' } },
    ] }, totals: { tickets: 1 } } });
    const onOpenTicket = vi.fn();
    render(<Harness onOpenTicket={onOpenTicket} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'TP-11639' } });
    const panel = await screen.findByRole('listbox', { name: 'Search results' }, { timeout: 2000 });
    await within(panel).findAllByText(/Second monitor flickers/, {}, { timeout: 2000 });
    expect(resultOptions(panel)[0]).toHaveTextContent(/Open TP-11639 — Second monitor flickers/);
    const marks = within(panel).getAllByTestId('combined-into');
    expect(marks[0]).toHaveTextContent('Combined into TP-11638');
    fireEvent.click(within(marks[0]).getByRole('link', { name: 'Combined into TP-11638: open TP-11638' }));
    expect(onOpenTicket).toHaveBeenCalledWith(119897, { newTab: false });
  });

  test('viewAllSearch keeps the text, opens every status, and the dropdown\'s own date scope', () => {
    // Default scope: open work + the last 12 months (a link-only list window).
    expect(viewAllSearch('Slope/W License')).toBe('q=Slope%2FW+License&status=any&created=365d');
    expect(viewAllSearch('  ')).toBe('status=any&created=365d');
    // After "Search all history" the list opens on All time.
    expect(viewAllSearch('slope', { allTime: true })).toBe('q=slope&status=any&created=all');
  });

  test('keyboard: ↑ from the first result reaches the scope link; Enter switches to all history', async () => {
    apiMock.searchAPI.global.mockResolvedValue({ data: { sections, totals: { tickets: 2 } } });
    render(<Harness />);
    const box = screen.getByRole('combobox', { name: 'Search tickets' });
    fireEvent.change(box, { target: { value: 'sabina' } });
    await screen.findByText('12 tickets →', {}, { timeout: SEARCH_IDLE_MS + 2000 });
    fireEvent.keyDown(box, { key: 'ArrowUp' }); // from nothing highlighted: the last stop
    const link = screen.getByTestId('search-scope-link');
    expect(link).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledWith('sabina', undefined, expect.objectContaining({ history: 'all' })), { timeout: SEARCH_IDLE_MS + 2000 });
    expect(screen.getByTestId('search-scope')).toHaveTextContent('All history');
  });

  // Semantic search (8 Dec 2026): "Similar meaning" — invented tickets only.
  describe('Similar meaning', () => {
    const keyword = { data: { sections: {
      tickets: [{ id: 501, displayRef: 'TP-501', subject: 'Laptop will not power on', status: 'Open', requesterName: 'Avery Quill' }],
      requesters: [{ id: 61, name: 'Laptop Loaner Desk', email: 'loaners@example.test', ticketCount: 3 }],
    }, totals: { tickets: 1 } } };
    const similarRows = [
      { id: 501, displayRef: 'TP-501', subject: 'Laptop will not power on', status: 'Open', score: 0.71 }, // already a keyword hit
      { id: 777, displayRef: 'TP-777', subject: 'Notebook dead after the weekend', status: 'Closed', requesterName: 'Rowan Pike', score: 0.62 },
      { id: 778, displayRef: '#300778', subject: 'Computer does not start', status: 'Open', assigneeName: 'Jules Hart', score: 0.55 },
    ];
    const byType = (similar) => (q, types) => {
      if (types === 'similar') return typeof similar === 'function' ? similar(q) : Promise.resolve(similar);
      if (types === 'conversations') return Promise.resolve({ data: { sections: { conversations: [] }, totals: { conversations: 0 } } });
      return Promise.resolve(keyword);
    };

    test('dedupeSimilar drops tickets the keyword section shows (same workspace + id) and caps the rows', () => {
      const out = dedupeSimilar(
        [{ id: 1 }, { id: 2 }, { id: 2, workspaceId: 3 }, { id: 4 }, { id: 5 }, { id: 6 }, { id: 7 }],
        [{ id: 1 }, { id: 2 }],
        3,
      );
      expect(out.map((t) => `${t.workspaceId || '-'}:${t.id}`)).toEqual(['3:2', '-:4', '-:5']);
    });

    test('loads in its own request after the keyword rows, under them, without the keyword hits, with the quiet hint', async () => {
      let release;
      apiMock.searchAPI.global.mockImplementation(byType(() => new Promise((r) => { release = () => r({ data: { sections: { similar: similarRows } } }); })));
      render(<Harness withSimilar />);
      fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'laptop dead' } });
      const panel = await screen.findByRole('listbox', { name: 'Search results' }, { timeout: SEARCH_IDLE_MS + 2000 });
      await within(panel).findByText('Laptop will not power on', {}, { timeout: 2000 });
      expect(apiMock.searchAPI.global).toHaveBeenCalledWith('laptop dead', 'similar', expect.objectContaining({ scope: undefined, history: undefined, signal: expect.any(AbortSignal) }));
      // Keyword rows are on screen while the meaning request is still out.
      expect(within(panel).queryByText('Similar meaning')).not.toBeInTheDocument();
      release();
      expect(await within(panel).findByText('Similar meaning')).toBeInTheDocument();
      const rows = within(panel).getAllByTestId('similar-row');
      expect(rows).toHaveLength(2); // TP-501 is already in Tickets
      expect(rows[0]).toHaveTextContent('Notebook dead after the weekend');
      expect(rows[0]).toHaveTextContent('matched by meaning');
      expect(rows[1]).toHaveTextContent('Computer does not start');
      // Last: under every keyword section, people included, so its late
      // arrival never moves a row above it.
      const options = resultOptions(panel).map((o) => o.textContent);
      const viewAll = options.findIndex((t) => /View all/.test(t));
      const requester = options.findIndex((t) => /3 tickets →/.test(t));
      const firstSimilar = options.findIndex((t) => /Notebook dead/.test(t));
      expect(viewAll).toBeGreaterThan(-1);
      expect(requester).toBeGreaterThan(viewAll);
      expect(firstSimilar).toBeGreaterThan(requester);
      expect(firstSimilar).toBe(options.length - 2);
    });

    test("a new query never shows the previous query's meaning rows while its own request is out", async () => {
      const pending = {};
      apiMock.searchAPI.global.mockImplementation(byType((q) => (q === 'laptop dead'
        ? Promise.resolve({ data: { sections: { similar: similarRows } } })
        : new Promise((r) => { pending[q] = () => r({ data: { sections: { similar: [{ id: 901, displayRef: 'TP-901', subject: 'Payroll export empty', status: 'Open' }] } } }); }))));
      render(<Harness withSimilar />);
      const box = screen.getByRole('combobox', { name: 'Search tickets' });
      fireEvent.change(box, { target: { value: 'laptop dead' } });
      await screen.findByText('Notebook dead after the weekend', {}, { timeout: SEARCH_IDLE_MS + 2000 });
      fireEvent.change(box, { target: { value: 'payroll export' } });
      // Gone at once, and still gone once the new keyword results are in.
      expect(screen.queryByText('Notebook dead after the weekend')).not.toBeInTheDocument();
      await waitFor(() => expect(pending['payroll export']).toBeDefined(), { timeout: SEARCH_IDLE_MS + 2000 });
      expect(screen.queryByText('Similar meaning')).not.toBeInTheDocument();
      expect(screen.queryByTestId('similar-row')).not.toBeInTheDocument();
      pending['payroll export']();
      expect(await screen.findByText('Payroll export empty')).toBeInTheDocument();
      expect(screen.queryByText('Notebook dead after the weekend')).not.toBeInTheDocument();
    });

    // UI lead (8 Dec 2026): the late meaning rows never move the highlight
    // under someone's finger — a moved highlight stays on its row, an
    // untouched one stays exactly as it was.
    describe('highlight when the meaning rows land', () => {
      const selected = () => screen.getAllByRole('option').filter((o) => o.getAttribute('aria-selected') === 'true');
      async function typeAndWait(props = {}) {
        let release;
        apiMock.searchAPI.global.mockImplementation(byType(() => new Promise((r) => { release = () => r({ data: { sections: { similar: similarRows } } }); })));
        render(<Harness withSimilar {...props} />);
        const box = screen.getByRole('combobox', { name: 'Search tickets' });
        fireEvent.change(box, { target: { value: 'laptop dead' } });
        await screen.findByText('3 tickets →', {}, { timeout: SEARCH_IDLE_MS + 2000 });
        await waitFor(() => expect(release).toBeDefined());
        return { box, release: () => release() };
      }

      test('moved with the arrows onto the scope link (the row the meaning rows land above): it stays there; Enter switches scope', async () => {
        const onOpenTicket = vi.fn();
        const { box, release } = await typeAndWait({ onOpenTicket });
        fireEvent.keyDown(box, { key: 'ArrowUp' }); // from nothing: the last stop
        expect(screen.getByTestId('search-scope-link')).toHaveAttribute('aria-selected', 'true');
        release();
        await screen.findByText('Notebook dead after the weekend');
        expect(selected()).toEqual([screen.getByTestId('search-scope-link')]);
        fireEvent.keyDown(box, { key: 'Enter' });
        expect(onOpenTicket).not.toHaveBeenCalled();
        await waitFor(() => expect(screen.getByTestId('search-scope')).toHaveTextContent('All history'));
      });

      test('moved with the arrows onto a result: unchanged after the rows land; Enter opens that row', async () => {
        const onOpenRequester = vi.fn(); const onOpenTicket = vi.fn();
        const { box, release } = await typeAndWait({ onOpenRequester, onOpenTicket });
        // rows: TP-501, view-all, requester
        fireEvent.keyDown(box, { key: 'ArrowDown' });
        fireEvent.keyDown(box, { key: 'ArrowDown' });
        fireEvent.keyDown(box, { key: 'ArrowDown' });
        const requester = screen.getByText('3 tickets →').closest('[role="option"]');
        expect(requester).toHaveAttribute('aria-selected', 'true');
        release();
        await screen.findByText('Notebook dead after the weekend');
        expect(selected()).toEqual([requester]);
        fireEvent.keyDown(box, { key: 'Enter' });
        expect(onOpenRequester).toHaveBeenCalledWith(expect.objectContaining({ id: 61 }));
        expect(onOpenTicket).not.toHaveBeenCalled();
      });

      test('moved with the mouse: the hovered row keeps the highlight after the rows land', async () => {
        const { release } = await typeAndWait();
        const link = screen.getByTestId('search-scope-link');
        fireEvent.mouseEnter(link);
        expect(link).toHaveAttribute('aria-selected', 'true');
        release();
        await screen.findByText('Notebook dead after the weekend');
        expect(selected()).toEqual([link]);
      });

      test('untouched: still as it was (nothing picked) after the rows land; Enter still applies the text', async () => {
        const onApply = vi.fn(); const onOpenTicket = vi.fn();
        const { box, release } = await typeAndWait({ onApply, onOpenTicket });
        expect(selected()).toEqual([]);
        release();
        await screen.findByText('Notebook dead after the weekend');
        expect(selected()).toEqual([]);
        fireEvent.keyDown(box, { key: 'Enter' });
        expect(onOpenTicket).not.toHaveBeenCalled();
        expect(onApply).toHaveBeenCalledWith('laptop dead');
      });

      test('untouched with a direct reference on row 1: row 1 still answers Enter after the rows land', async () => {
        let release;
        apiMock.searchAPI.global.mockImplementation((q, types) => {
          if (types === 'similar') return new Promise((r) => { release = () => r({ data: { sections: { similar: similarRows } } }); });
          if (types === 'conversations') return Promise.resolve({ data: { sections: { conversations: [] } } });
          return Promise.resolve({ data: { sections: { tickets: [{ id: 900, displayRef: '#300900', subject: 'Dock flickers', status: 'Open' }] }, totals: { tickets: 1 } } });
        });
        const onOpenTicket = vi.fn();
        render(<Harness withSimilar onOpenTicket={onOpenTicket} />);
        const box = screen.getByRole('combobox', { name: 'Search tickets' });
        fireEvent.change(box, { target: { value: '#300900' } });
        await screen.findAllByText(/Dock flickers/, {}, { timeout: SEARCH_IDLE_MS + 2000 });
        await waitFor(() => expect(release).toBeDefined());
        release();
        await screen.findByText('Notebook dead after the weekend');
        const panel = screen.getByRole('listbox', { name: 'Search results' });
        expect(resultOptions(panel)[0]).toHaveTextContent(/Open #300900/);
        fireEvent.keyDown(box, { key: 'Enter' });
        expect(onOpenTicket).toHaveBeenCalledWith(900, { newTab: false });
      });

      test('a new query forgets that the highlight was moved', async () => {
        const { box, release } = await typeAndWait();
        fireEvent.keyDown(box, { key: 'ArrowDown' });
        release();
        await screen.findByText('Notebook dead after the weekend');
        fireEvent.change(box, { target: { value: 'laptop dead again' } });
        await waitFor(() => expect(selected()).toEqual([]), { timeout: SEARCH_IDLE_MS + 2000 });
      });
    });

    describe('"Looking for similar tickets…"', () => {
      test('shows (quiet, not an option, polite live region) once the keyword rows are in, then the section replaces it in place', async () => {
        let release;
        apiMock.searchAPI.global.mockImplementation(byType(() => new Promise((r) => { release = () => r({ data: { sections: { similar: similarRows } } }); })));
        render(<Harness withSimilar />);
        fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'laptop dead' } });
        const line = await screen.findByTestId('similar-loading', {}, { timeout: SEARCH_IDLE_MS + 2000 });
        expect(line).toHaveTextContent('Looking for similar tickets…');
        expect(line).toHaveAttribute('aria-live', 'polite');
        expect(line).toHaveAttribute('role', 'status');
        expect(line.closest('[role="option"]')).toBeNull();
        expect(line.querySelector('button, a, [tabindex]')).toBeNull();
        // At the bottom of the results, after the keyword rows.
        expect(screen.getByText('3 tickets →').compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        release();
        expect(await screen.findByText('Similar meaning')).toBeInTheDocument();
        expect(screen.queryByTestId('similar-loading')).not.toBeInTheDocument();
      });

      test('not while the keyword results are still loading', async () => {
        apiMock.searchAPI.global.mockImplementation((q, types) => (types === 'similar' || types === undefined ? new Promise(() => {}) : Promise.resolve({ data: { sections: {} } })));
        render(<Harness withSimilar />);
        fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'laptop dead' } });
        await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledWith('laptop dead', 'similar', expect.anything()), { timeout: SEARCH_IDLE_MS + 2000 });
        expect(screen.queryByTestId('similar-loading')).not.toBeInTheDocument();
      });

      test('removed when nothing comes back, when unavailable, or when the request fails', async () => {
        for (const outcome of [
          () => Promise.resolve({ data: { sections: { similar: [] } } }),
          () => Promise.resolve({ data: { sections: { similar: [] }, unavailable: { similar: true } } }),
          () => Promise.reject(new Error('boom')),
        ]) {
          let release;
          apiMock.searchAPI.global.mockImplementation(byType(() => new Promise((r) => { release = () => r(outcome()); })));
          render(<Harness withSimilar />);
          fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'laptop dead' } });
          await screen.findByTestId('similar-loading', {}, { timeout: SEARCH_IDLE_MS + 2000 });
          release();
          await waitFor(() => expect(screen.queryByTestId('similar-loading')).not.toBeInTheDocument());
          expect(screen.queryByText('Similar meaning')).not.toBeInTheDocument();
          cleanup();
        }
      });
    });

    test('unavailable (or a failed request) shows nothing — no heading, no error', async () => {
      apiMock.searchAPI.global.mockImplementation(byType({ data: { sections: { similar: [] }, unavailable: { similar: true } } }));
      render(<Harness withSimilar />);
      fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'laptop dead' } });
      const panel = await screen.findByRole('listbox', { name: 'Search results' }, { timeout: SEARCH_IDLE_MS + 2000 });
      await within(panel).findByText('Laptop will not power on', {}, { timeout: 2000 });
      await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledWith('laptop dead', 'similar', expect.anything()));
      expect(within(panel).queryByText('Similar meaning')).not.toBeInTheDocument();
      expect(screen.queryByText(/Search is unavailable/)).not.toBeInTheDocument();
      cleanup();

      apiMock.searchAPI.global.mockImplementation(byType(() => Promise.reject(new Error('boom'))));
      render(<Harness withSimilar />);
      fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'laptop dead' } });
      const panel2 = await screen.findByRole('listbox', { name: 'Search results' }, { timeout: SEARCH_IDLE_MS + 2000 });
      await within(panel2).findByText('Laptop will not power on', {}, { timeout: 2000 });
      expect(within(panel2).queryByText('Similar meaning')).not.toBeInTheDocument();
      expect(screen.queryByText(/Search is unavailable/)).not.toBeInTheDocument();
    });

    test('keyboard: the arrows reach the meaning rows and Enter opens one', async () => {
      apiMock.searchAPI.global.mockImplementation(byType({ data: { sections: { similar: similarRows } } }));
      const onOpenTicket = vi.fn();
      render(<Harness withSimilar onOpenTicket={onOpenTicket} />);
      const box = screen.getByRole('combobox', { name: 'Search tickets' });
      fireEvent.change(box, { target: { value: 'laptop dead' } });
      await screen.findByText('Notebook dead after the weekend', {}, { timeout: SEARCH_IDLE_MS + 2000 });
      // rows: ticket TP-501, view-all, requester, similar TP-777, similar #300778
      fireEvent.keyDown(box, { key: 'ArrowDown' });
      fireEvent.keyDown(box, { key: 'ArrowDown' });
      fireEvent.keyDown(box, { key: 'ArrowDown' });
      fireEvent.keyDown(box, { key: 'ArrowDown' });
      const row = screen.getByText('Notebook dead after the weekend').closest('[role="option"]');
      expect(row).toHaveAttribute('aria-selected', 'true');
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(onOpenTicket).toHaveBeenCalledWith(777, { newTab: false });
    });

    test('follows the scope: "Search all history" asks again with history=all; under 3 letters it is not asked', async () => {
      apiMock.searchAPI.global.mockImplementation(byType({ data: { sections: { similar: similarRows } } }));
      render(<Harness withSimilar />);
      const box = screen.getByRole('combobox', { name: 'Search tickets' });
      fireEvent.change(box, { target: { value: 'la' } });
      await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledWith('la', undefined, expect.anything()), { timeout: SEARCH_IDLE_MS + 1500 });
      expect(apiMock.searchAPI.global.mock.calls.some((c) => c[1] === 'similar')).toBe(false);
      fireEvent.change(box, { target: { value: 'laptop dead' } });
      fireEvent.click(await screen.findByRole('option', { name: 'Search all history' }, { timeout: SEARCH_IDLE_MS + 2000 }));
      await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledWith('laptop dead', 'similar', expect.objectContaining({ history: 'all' })), { timeout: SEARCH_IDLE_MS + 2000 });
    });

    test('a box without withSimilar (the Tickets page) never asks', async () => {
      apiMock.searchAPI.global.mockImplementation(byType({ data: { sections: { similar: similarRows } } }));
      render(<Harness />);
      fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'laptop dead' } });
      await screen.findByText('Laptop will not power on', {}, { timeout: SEARCH_IDLE_MS + 2000 });
      expect(apiMock.searchAPI.global.mock.calls.some((c) => c[1] === 'similar')).toBe(false);
      expect(screen.queryByText('Similar meaning')).not.toBeInTheDocument();
    });
  });

  test('listSearchText: the list searches text from 3 characters, a ticket number at any length', () => {
    expect(listSearchText('pr')).toBe('');
    expect(listSearchText(' pri ')).toBe('pri');
    expect(listSearchText('42')).toBe('42');
    expect(listSearchText('#7')).toBe('#7');
    expect(listSearchText('tp-12')).toBe('tp-12');
    expect(listSearchText('')).toBe('');
  });

  describe('Enter opens the results page (Dec 2026)', () => {
    const typeAndSettle = async (props, text = 'printer') => {
      apiMock.searchAPI.global.mockResolvedValue({ data: { sections, totals: { tickets: 2 } } });
      render(<Harness {...props} />);
      const box = screen.getByRole('combobox', { name: 'Search tickets' });
      fireEvent.change(box, { target: { value: text } });
      await screen.findAllByText(/Corrective Action Over Due/, {}, { timeout: 2000 });
      return box;
    };

    test('Enter with no highlight runs onSeeAll with the dropdown scope; no apply', async () => {
      const onSeeAll = vi.fn(); const onApply = vi.fn();
      const box = await typeAndSettle({ onSeeAll, onApply });
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(onSeeAll).toHaveBeenCalledWith('printer', { scope: 'ws', history: 'recent' });
      expect(onApply).not.toHaveBeenCalled();
    });

    test('Enter carries "All my workspaces" and "Search all history"', async () => {
      const onSeeAll = vi.fn();
      const box = await typeAndSettle({ onSeeAll });
      fireEvent.click(screen.getByLabelText(/All my workspaces/));
      fireEvent.click(screen.getByTestId('search-scope-link'));
      await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledWith('printer', undefined, expect.objectContaining({ scope: 'all', history: 'all' })), { timeout: 2500 });
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(onSeeAll).toHaveBeenCalledWith('printer', { scope: 'all', history: 'all' });
    });

    test('a direct ref still opens the ticket', async () => {
      apiMock.searchAPI.global.mockResolvedValue({ data: { sections: { tickets: [{ id: 21787, displayRef: '#242054', subject: 'DNS support', status: 'Open' }] }, totals: { tickets: 1 } } });
      const onSeeAll = vi.fn(); const onOpenTicket = vi.fn();
      render(<Harness onSeeAll={onSeeAll} onOpenTicket={onOpenTicket} />);
      const box = screen.getByRole('combobox', { name: 'Search tickets' });
      fireEvent.change(box, { target: { value: '#242054' } });
      await screen.findAllByText(/DNS support/, {}, { timeout: 2000 });
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(onOpenTicket).toHaveBeenCalledWith(21787, { newTab: false });
      expect(onSeeAll).not.toHaveBeenCalled();
    });

    test('a highlighted row still wins over the see-all hand-off', async () => {
      const onSeeAll = vi.fn(); const onOpenTicket = vi.fn();
      const box = await typeAndSettle({ onSeeAll, onOpenTicket });
      fireEvent.keyDown(box, { key: 'ArrowDown' });
      fireEvent.keyDown(box, { key: 'Enter' });
      expect(onOpenTicket).toHaveBeenCalledWith(153877, { newTab: false });
      expect(onSeeAll).not.toHaveBeenCalled();
    });

    test('"See all results" is the last result row and runs onSeeAll', async () => {
      const onSeeAll = vi.fn();
      await typeAndSettle({ onSeeAll });
      const panel = screen.getByRole('listbox', { name: 'Search results' });
      const options = resultOptions(panel);
      const last = options[options.length - 1];
      expect(last).toHaveTextContent('See all results for “printer”');
      fireEvent.click(last);
      expect(onSeeAll).toHaveBeenCalledWith('printer', { scope: 'ws', history: 'recent' });
    });

    test('no "See all results" row without onSeeAll or under two letters', async () => {
      await typeAndSettle({});
      expect(screen.queryByText(/See all results for/)).toBeNull();
      cleanup();
      render(<Harness onSeeAll={vi.fn()} />);
      fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'p' } });
      expect(screen.queryByText(/See all results for/)).toBeNull();
    });

    test('sections the workspace settings switch off are not requested and not shown', async () => {
      resetSearchSettingsCache();
      apiMock.searchAPI.getSettings.mockResolvedValue({ data: { areas: { conversations: false, similar: false, requesters: false, agents: true, tasks: true, departments: false }, defaultHistory: 'recent' } });
      apiMock.searchAPI.global.mockResolvedValue({ data: { sections: { tickets: sections.tickets, requesters: sections.requesters, agents: sections.agents, departments: sections.departments }, totals: { tickets: 2 } } });
      render(<Harness withSimilar />);
      await waitFor(() => expect(apiMock.searchAPI.getSettings).toHaveBeenCalled());
      await act(async () => { await Promise.resolve(); });
      fireEvent.change(screen.getByRole('combobox', { name: 'Search tickets' }), { target: { value: 'sabina' } });
      await waitFor(() => expect(apiMock.searchAPI.global).toHaveBeenCalledWith('sabina', 'tickets,agents,tasks', expect.anything()), { timeout: 2500 });
      await screen.findByText('agent →', {}, { timeout: 2000 });
      // Rows for an off area never paint, even if a server sent them.
      expect(screen.queryByText('12 tickets →')).toBeNull();
      expect(screen.queryByText('filter the list →')).toBeNull();
      const types = apiMock.searchAPI.global.mock.calls.map((c) => c[1]);
      expect(types).not.toContain('conversations');
      expect(types).not.toContain('similar');
    });
  });
});
