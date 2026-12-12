/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Mail thread gaps (Dec 2026): held mail of one conversation is grouped on
// Waiting, with "Attach all N to TP-n". Invented names only.
const api = vi.hoisted(() => ({
  mailReviewList: vi.fn(),
  mailReviewGet: vi.fn(),
  mailReviewResolve: vi.fn(),
  mailReviewBulkAccept: vi.fn(),
  mailReviewAttachConversation: vi.fn(),
  mailReviewUndo: vi.fn(),
  mailReviewRejudge: vi.fn(),
  mailReviewTicketSearch: vi.fn(),
}));
vi.mock('../services/api', () => ({ ticketsAPI: api }));
vi.mock('../components/AppHeader', () => ({ default: () => null }));
vi.mock('../components/nav/MobileTabBar', () => ({ default: () => null }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ user: { email: 'alex.kim@example.com', role: 'agent' } }) }));
vi.mock('../contexts/WorkspaceContext', () => ({ useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'IT' } }) }));
vi.mock('../contexts/LayoutContext', () => ({ applyWidth: (c) => c, useLayoutWidth: () => ({ width: 'default' }) }));
vi.mock('../components/nav/navDestinations', () => ({ useWorkspaceRole: () => 'agent', isWorkspaceAdmin: () => false }));

const { default: MailReview } = await import('./MailReview');

const TICKET = { id: 500, ref: 'TP-4100', subject: 'Incident follow-up', status: 'Open', statusBase: 'open' };
const conv = { key: 'c41', ids: [41, 42, 43, 44], size: 4, ticket: TICKET };
const mail = (heldId, minute, over = {}) => ({
  heldId, receivedAt: `2026-12-10T18:${String(minute).padStart(2, '0')}:00Z`, from: { email: 'dana.lee@northwind.example', name: 'Dana Lee' },
  to: ['it-intake@example.com'], cc: [], subject: 'Re: [ext] *** Re: Incident follow-up', snippet: `Snippet ${heldId}`,
  holdReason: 'unknown_reference', holdReasonLabel: 'Reply to a conversation with no ticket here', suggestion: null, resolution: null, ...over,
});

let waiting;
beforeEach(() => {
  waiting = [
    mail(50, 59, { subject: 'Printer jam', from: { email: 'lee@example.com', name: 'Lee Marsh' } }),
    mail(44, 40, { conversation: conv }),
    mail(43, 30, { conversation: conv, from: { email: 'priya.nair@example.com', name: 'Priya Nair' } }),
    mail(42, 20, { conversation: conv }),
    mail(41, 10, { conversation: conv, from: { email: 'priya.nair@example.com', name: 'Priya Nair' }, holdReason: 'ambiguous_sender' }),
  ];
  api.mailReviewList.mockImplementation(() => Promise.resolve({ data: [...waiting], meta: { waiting: waiting.length, doneToday: 0, mode: 'off', sureCount: 0 } }));
  api.mailReviewAttachConversation.mockImplementation((ids) => {
    waiting = waiting.filter((w) => !ids.includes(w.heldId));
    return Promise.resolve({ data: { ticketId: 500, attached: ids, released: [], skipped: [] } });
  });
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const mount = () => render(<MemoryRouter initialEntries={['/tickets/mail-review']}><MailReview /></MemoryRouter>);

describe('Mail review: one conversation', () => {
  test('the four held replies sit together under one line, oldest first', async () => {
    mount();
    await waitFor(() => expect(screen.getAllByTestId('mr-row')).toHaveLength(5));
    const line = screen.getByTestId('mr-conversation');
    expect(line).toHaveTextContent('One conversation · 4 e-mails');
    expect(within(line).getByRole('link', { name: 'TP-4100' })).toHaveAttribute('href', '/tickets/500');
    const order = screen.getAllByTestId('mr-row').map((r) => r.getAttribute('data-held-id'));
    expect(order).toEqual(['50', '41', '42', '43', '44']);
    expect(screen.getAllByTestId('mr-row').filter((r) => r.hasAttribute('data-in-conversation'))).toHaveLength(4);
  });

  test('"Attach all 4 to TP-4100" sends the four and says what happened', async () => {
    mount();
    const button = await screen.findByTestId('mr-attach-all');
    expect(button).toHaveTextContent('Attach all 4 to TP-4100');
    fireEvent.click(button);
    // An open ticket: no question, no reopen answer sent.
    await waitFor(() => expect(api.mailReviewAttachConversation).toHaveBeenCalledWith([41, 42, 43, 44], 500, undefined));
    await waitFor(() => expect(screen.getByTestId('mr-toast')).toHaveTextContent('Added 4 e-mails to TP-4100.'));
    await waitFor(() => expect(screen.getAllByTestId('mr-row')).toHaveLength(1));
    expect(screen.queryByTestId('mr-conversation')).not.toBeInTheDocument();
  });

  test('a closed ticket asks first: add and reopen, or keep it closed', async () => {
    const closed = { ...TICKET, status: 'Closed', statusBase: 'closed' };
    waiting = waiting.map((w) => (w.conversation ? { ...w, conversation: { ...conv, ticket: closed } } : w));
    mount();
    fireEvent.click(await screen.findByTestId('mr-attach-all'));
    expect(api.mailReviewAttachConversation).not.toHaveBeenCalled();
    expect(screen.getByTestId('mr-attach-all-ask')).toHaveTextContent('TP-4100 is closed.');
    fireEvent.click(screen.getByTestId('mr-attach-all-keep'));
    await waitFor(() => expect(api.mailReviewAttachConversation).toHaveBeenCalledWith([41, 42, 43, 44], 500, false));
  });

  test('Undo on the toast takes the decisions back one at a time, newest first', async () => {
    api.mailReviewUndo.mockResolvedValue({ data: {} });
    mount();
    fireEvent.click(await screen.findByTestId('mr-attach-all'));
    fireEvent.click(await screen.findByTestId('mr-toast-undo'));
    await waitFor(() => expect(api.mailReviewUndo).toHaveBeenCalledTimes(4));
    expect(api.mailReviewUndo.mock.calls.map((c) => c[0])).toEqual([44, 43, 42, 41]);
  });

  test('a refusal puts the rows back with the reason on the line', async () => {
    api.mailReviewAttachConversation.mockRejectedValueOnce({ response: { data: { message: 'That ticket was deleted' } } });
    mount();
    fireEvent.click(await screen.findByTestId('mr-attach-all'));
    await waitFor(() => expect(within(screen.getByTestId('mr-conversation')).getByRole('alert')).toHaveTextContent('That ticket was deleted'));
    expect(screen.getAllByTestId('mr-row')).toHaveLength(5);
  });

  test('a mail being filed right now shows "Being filed…" with Refresh, and no actions', async () => {
    waiting = [mail(60, 50, { filing: true, subject: 'Re: Laptop dock' }), ...waiting];
    mount();
    const row = (await screen.findAllByTestId('mr-row')).find((r) => r.getAttribute('data-held-id') === '60');
    expect(within(row).getByTestId('mr-filing')).toHaveTextContent('Being filed…');
    expect(within(row).queryByTestId('mr-actions')).not.toBeInTheDocument();
    const before = api.mailReviewList.mock.calls.length;
    fireEvent.click(within(row).getByTestId('mr-filing-refresh'));
    await waitFor(() => expect(api.mailReviewList.mock.calls.length).toBeGreaterThan(before));
  });

  test('no likely ticket: the line still groups them, with no button', async () => {
    waiting = waiting.map((w) => (w.conversation ? { ...w, conversation: { ...conv, ticket: null } } : w));
    mount();
    await waitFor(() => expect(screen.getByTestId('mr-conversation')).toBeInTheDocument());
    expect(screen.queryByTestId('mr-attach-all')).not.toBeInTheDocument();
  });
});
