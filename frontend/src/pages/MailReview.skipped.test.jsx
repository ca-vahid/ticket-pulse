/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Mail review → Skipped (28 Nov 2026): skipped e-mail can be added to a ticket.
// A reply the team mailbox sent itself in Outlook is added as the team's reply
// and never asks to reopen; any other skipped mail asks first on a closed ticket.
const api = vi.hoisted(() => ({
  mailReviewList: vi.fn(),
  mailReviewGet: vi.fn(),
  mailReviewResolve: vi.fn(),
  mailReviewBulkAccept: vi.fn(),
  mailReviewUndo: vi.fn(),
  mailReviewRejudge: vi.fn(),
  mailReviewTicketSearch: vi.fn(),
  attachHeldMessage: vi.fn(),
  setSelfSendFiling: vi.fn(),
}));
const who = vi.hoisted(() => ({ admin: true }));
vi.mock('../services/api', () => ({ ticketsAPI: api }));
vi.mock('../components/AppHeader', () => ({ default: () => null }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { email: 'pat.example@example.com', role: 'agent' } }) }));
vi.mock('../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'IT' } }) }));
vi.mock('../contexts/LayoutContext', () => ({ applyWidth: (c) => c, useLayoutWidth: () => ({ width: 'default' }) }));
vi.mock('../components/nav/navDestinations', () => ({ useWorkspaceRole: () => 'agent', isWorkspaceAdmin: () => who.admin }));

const { default: MailReview } = await import('./MailReview');

const CLOSED = { id: 7001, ref: 'TP-3102', subject: 'Laptop will not start', status: 'Closed', statusBase: 'Closed', closedAt: '2026-11-25T18:00:00Z', requesterName: 'Jo Park', via: 'threading_headers' };
const row = (heldId, over = {}) => ({
  heldId, receivedAt: '2026-11-28T17:30:00Z', mailbox: 'it@example.com', from: { email: 'it@example.com', name: 'IT Helpdesk' },
  to: ['jo.park@client.example'], cc: ['it@example.com'], subject: `RE: Laptop will not start ${heldId}`, snippet: 'Please hold the power button.',
  holdReason: 'self_send', holdReasonLabel: 'self send', suggestion: null, resolution: null,
  skip: { reason: 'self_send', why: 'no_ticket_reference', sentByTicketPulse: false, ownSend: true, canCreate: false },
  suggestedTicket: CLOSED,
  ...over,
});

let skipped;
beforeEach(() => {
  who.admin = true;
  skipped = [
    row(41),
    row(42, {
      from: { email: 'jo.park@client.example', name: 'Jo Park' }, subject: 'Automatic reply: Laptop',
      skip: { reason: 'autoreply_subject', why: null, sentByTicketPulse: false, ownSend: false, canCreate: true },
    }),
    row(43, { suggestedTicket: null, skip: { reason: 'self_send', why: 'our_own_mail', sentByTicketPulse: true, ownSend: true, canCreate: false } }),
  ];
  api.mailReviewList.mockImplementation(({ tab }) => {
    if (tab === 'skipped') return Promise.resolve({ data: [...skipped], meta: { waiting: 0, doneToday: 0, mode: 'off', selfSendFiling: true } });
    return Promise.resolve({ data: [], meta: { waiting: 0, doneToday: 0, mode: 'off', sureCount: 0 } });
  });
  api.attachHeldMessage.mockImplementation((id) => Promise.resolve({ data: { held: { id, status: 'attached' }, ticket: { id: CLOSED.id, displayRef: 'TP-3102' } } }));
  api.setSelfSendFiling.mockImplementation((enabled) => Promise.resolve({ data: { enabled } }));
  api.mailReviewTicketSearch.mockResolvedValue({ data: [] });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const mount = () => render(<MemoryRouter initialEntries={['/tickets/mail-review?tab=skipped']}><MailReview /></MemoryRouter>);
const rowFor = (heldId) => screen.getAllByTestId('mr-skipped-row').find((el) => el.getAttribute('data-held-id') === String(heldId));

describe('Mail review: Skipped', () => {
  test('a Skipped tab lists each mail with why it was skipped and the ticket it points at', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByTestId('mr-skipped-row')).toHaveLength(3));
    expect(screen.getByRole('tab', { name: 'Skipped' })).toHaveAttribute('aria-selected', 'true');
    expect(api.mailReviewList).toHaveBeenCalledWith({ tab: 'skipped' });
    const own = rowFor(41);
    expect(within(own).getByTestId('mr-skipped-why')).toHaveTextContent('Sent from this team mailbox · to it@example.com');
    expect(within(own).getByTestId('mr-skipped-why')).not.toHaveTextContent('names no ticket');
    expect(within(own).getByTestId('mr-skipped-hint')).toHaveTextContent('It answers this ticket’s e-mail: TP-3102');
    expect(within(rowFor(42)).getByTestId('mr-skipped-why')).toHaveTextContent('An automatic reply');
    // Ticket Pulse's own send: no "Add to ticket…", and the row says why.
    expect(within(rowFor(43)).getByTestId('mr-skipped-why')).toHaveTextContent('Ticket Pulse sent this itself, so it can’t be added to a ticket');
    expect(within(rowFor(43)).queryByTestId('mr-skipped-add')).not.toBeInTheDocument();
    expect(within(rowFor(41)).getByTestId('mr-skipped-add')).toBeInTheDocument();
  });

  test('"Add to ticket…" on the mailbox’s own reply: the suggestion is offered, a closed ticket does not ask to reopen, the row leaves', async () => {
    mount();
    await waitFor(() => expect(rowFor(41)).toBeTruthy());
    fireEvent.click(within(rowFor(41)).getByTestId('mr-skipped-add'));
    expect(within(rowFor(41)).getByTestId('mr-skipped-own-note')).toHaveTextContent('Nothing is sent and the ticket keeps its status');
    const pick = within(rowFor(41)).getByTestId('mr-pick');
    expect(pick).toHaveTextContent('Add to a ticket');
    expect(pick).toHaveTextContent('Suggested');
    fireEvent.click(within(pick).getByTestId('mr-pick-option'));
    expect(screen.queryByTestId('mr-reopen-ask')).not.toBeInTheDocument();
    await waitFor(() => expect(api.attachHeldMessage).toHaveBeenCalledWith(41, CLOSED.id, {}));
    await waitFor(() => expect(screen.getAllByTestId('mr-skipped-row')).toHaveLength(2));
    expect(screen.getByTestId('mr-toast')).toHaveTextContent('Added to TP-3102 as the team’s reply.');
  });

  test('another skipped mail on a closed ticket asks first, and "leave it closed" is sent as reopen: false', async () => {
    mount();
    await waitFor(() => expect(rowFor(42)).toBeTruthy());
    fireEvent.click(within(rowFor(42)).getByTestId('mr-skipped-add'));
    fireEvent.click(within(rowFor(42)).getByTestId('mr-pick-option'));
    const ask = await screen.findByTestId('mr-reopen-ask');
    fireEvent.click(within(ask).getByRole('button', { name: 'Add, leave it closed' }));
    await waitFor(() => expect(api.attachHeldMessage).toHaveBeenCalledWith(42, CLOSED.id, { reopen: false }));
  });

  test('a refusal stays on the row in plain words', async () => {
    api.attachHeldMessage.mockRejectedValueOnce({ response: { data: { message: 'This e-mail is already on a ticket' } } });
    mount();
    await waitFor(() => expect(rowFor(41)).toBeTruthy());
    fireEvent.click(within(rowFor(41)).getByTestId('mr-skipped-add'));
    fireEvent.click(within(rowFor(41)).getByTestId('mr-pick-option'));
    await waitFor(() => expect(within(rowFor(41)).getByTestId('mr-skipped-error')).toHaveTextContent('This e-mail is already on a ticket'));
    expect(screen.getAllByTestId('mr-skipped-row')).toHaveLength(3);
  });

  test('admins see the workspace switch; turning it off saves it', async () => {
    mount();
    const box = await screen.findByTestId('mr-self-send-switch');
    const toggle = within(box).getByRole('switch');
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(toggle);
    await waitFor(() => expect(api.setSelfSendFiling).toHaveBeenCalledWith(false));
    await waitFor(() => expect(within(box).getByRole('switch')).toHaveAttribute('aria-checked', 'false'));
  });

  test('people who are not admins do not see the switch', async () => {
    who.admin = false;
    mount();
    await waitFor(() => expect(screen.getAllByTestId('mr-skipped-row')).toHaveLength(3));
    expect(screen.queryByTestId('mr-self-send-switch')).not.toBeInTheDocument();
  });
});
