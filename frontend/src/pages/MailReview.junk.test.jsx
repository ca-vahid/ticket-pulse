/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

// Mail review: "Being filed…" rows refresh themselves, and "Discard N as junk". Invented names only.
const api = vi.hoisted(() => ({
  mailReviewList: vi.fn(),
  mailReviewGet: vi.fn(),
  mailReviewResolve: vi.fn(),
  mailReviewBulkAccept: vi.fn(),
  mailReviewDiscardJunk: vi.fn(),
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

const mail = (heldId, over = {}) => ({
  heldId, receivedAt: `2026-12-10T18:${String(heldId % 60).padStart(2, '0')}:00Z`, from: { email: `sender${heldId}@northwind.example`, name: `Sender ${heldId}` },
  to: ['it-intake@example.com'], cc: [], subject: `Subject ${heldId}`, snippet: 'x',
  holdReason: 'ambiguous_sender', holdReasonLabel: 'Sender unclear', suggestion: null, resolution: null, ...over,
});

let waiting;
beforeEach(() => {
  waiting = [mail(1, { holdReason: 'junk_folder' }), mail(2, { holdReason: 'junk_folder' }), mail(3)];
  api.mailReviewList.mockImplementation(() => Promise.resolve({ data: [...waiting], meta: { waiting: waiting.length, doneToday: 0, mode: 'off', sureCount: 0 } }));
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.clearAllMocks(); });

const mount = () => render(<MemoryRouter initialEntries={['/tickets/mail-review']}><MailReview /></MemoryRouter>);

describe('Mail review: Discard as junk', () => {
  test('counts only Found in Junk holds, confirms, discards them and undoes each', async () => {
    api.mailReviewDiscardJunk.mockImplementation((ids) => {
      waiting = waiting.filter((w) => !ids.includes(w.heldId));
      return Promise.resolve({ data: { discarded: ids, skipped: [] } });
    });
    api.mailReviewUndo.mockResolvedValue({ data: {} });
    mount();
    const button = await screen.findByTestId('mr-junk');
    expect(button).toHaveTextContent('Discard 2 as junk');
    fireEvent.click(button);
    expect(api.mailReviewDiscardJunk).not.toHaveBeenCalled();
    expect(screen.getByTestId('mr-junk-summary')).toHaveTextContent('these 2 e-mails');
    fireEvent.click(screen.getByTestId('mr-junk-confirm'));
    await waitFor(() => expect(api.mailReviewDiscardJunk).toHaveBeenCalledWith([1, 2]));
    await waitFor(() => expect(screen.getByTestId('mr-toast')).toHaveTextContent('Discarded 2 e-mails as junk.'));
    expect(screen.getAllByTestId('mr-row')).toHaveLength(1);
    fireEvent.click(screen.getByTestId('mr-toast-undo'));
    await waitFor(() => expect(api.mailReviewUndo).toHaveBeenCalledTimes(2));
  });

  test('no button when nothing is from Junk; the toast names what the server left alone', async () => {
    waiting = [mail(3)];
    mount();
    await screen.findAllByTestId('mr-row');
    expect(screen.queryByTestId('mr-junk')).not.toBeInTheDocument();
    cleanup();
    waiting = [mail(1, { holdReason: 'junk_folder' })];
    api.mailReviewDiscardJunk.mockResolvedValue({ data: { discarded: [], skipped: [{ heldId: 1, reason: 'Already discarded' }] } });
    mount();
    fireEvent.click(await screen.findByTestId('mr-junk'));
    fireEvent.click(screen.getByTestId('mr-junk-confirm'));
    await waitFor(() => expect(screen.getByTestId('mr-toast')).toHaveTextContent('1 left waiting: Already discarded.'));
  });
});

describe('Mail review: Being filed refreshes itself', () => {
  test('re-fetches every 4 seconds while a row is being filed, then stops', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    waiting = [mail(9, { filing: true })];
    mount();
    await screen.findByTestId('mr-filing');
    const base = api.mailReviewList.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(4100); });
    expect(api.mailReviewList.mock.calls.length).toBe(base + 1);
    waiting = [mail(9)];
    await act(async () => { await vi.advanceTimersByTimeAsync(4100); });
    await waitFor(() => expect(screen.queryByTestId('mr-filing')).not.toBeInTheDocument());
    const after = api.mailReviewList.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
    expect(api.mailReviewList.mock.calls.length).toBe(after);
  });

  test('stops after two minutes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    waiting = [mail(9, { filing: true })];
    mount();
    await screen.findByTestId('mr-filing');
    await act(async () => { await vi.advanceTimersByTimeAsync(125000); });
    const after = api.mailReviewList.mock.calls.length;
    expect(after).toBeGreaterThanOrEqual(29);
    expect(after).toBeLessThanOrEqual(31);
    await act(async () => { await vi.advanceTimersByTimeAsync(20000); });
    expect(api.mailReviewList.mock.calls.length).toBe(after);
  });

  test('pauses while the tab is hidden', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    waiting = [mail(9, { filing: true })];
    mount();
    await screen.findByTestId('mr-filing');
    const base = api.mailReviewList.mock.calls.length;
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    try {
      await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
      expect(api.mailReviewList.mock.calls.length).toBe(base);
    } finally {
      Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    }
    await act(async () => { await vi.advanceTimersByTimeAsync(4100); });
    expect(api.mailReviewList.mock.calls.length).toBe(base + 1);
  });

  test('stops when the page is left', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    waiting = [mail(9, { filing: true })];
    const view = mount();
    await screen.findByTestId('mr-filing');
    view.unmount();
    const base = api.mailReviewList.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
    expect(api.mailReviewList.mock.calls.length).toBe(base);
  });

  test('gives up after three failures in a row and says so once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    waiting = [mail(9, { filing: true })];
    mount();
    await screen.findByTestId('mr-filing');
    api.mailReviewList.mockRejectedValue({ response: { data: { message: 'The server is busy' } } });
    await act(async () => { await vi.advanceTimersByTimeAsync(4100); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(8200); });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('The server is busy');
    const base = api.mailReviewList.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
    expect(api.mailReviewList.mock.calls.length).toBe(base);
  });
});

describe('Mail review: a bulk discard that fails part-way', () => {
  test('sends batches of 50, reloads instead of restoring, and Undo covers what was discarded', async () => {
    waiting = Array.from({ length: 60 }, (_, i) => mail(i + 1, { holdReason: 'junk_folder' }));
    api.mailReviewDiscardJunk
      .mockImplementationOnce((ids) => {
        waiting = waiting.filter((w) => !ids.includes(w.heldId));
        return Promise.resolve({ data: { discarded: ids, skipped: [] } });
      })
      .mockRejectedValueOnce({ response: { data: { message: 'Gateway timeout' } } });
    mount();
    fireEvent.click(await screen.findByTestId('mr-junk'));
    fireEvent.click(screen.getByTestId('mr-junk-confirm'));
    await waitFor(() => expect(api.mailReviewDiscardJunk).toHaveBeenCalledTimes(2));
    expect(api.mailReviewDiscardJunk.mock.calls[0][0]).toHaveLength(50);
    expect(api.mailReviewDiscardJunk.mock.calls[1][0]).toHaveLength(10);
    await waitFor(() => expect(screen.getByTestId('mr-toast')).toHaveTextContent('Discarded 50 e-mails as junk.'));
    // the 50 stay gone (reloaded, not restored); the 10 that were not done are back
    await waitFor(() => expect(screen.getAllByTestId('mr-row')).toHaveLength(10));
    api.mailReviewUndo.mockResolvedValue({ data: {} });
    fireEvent.click(screen.getByTestId('mr-toast-undo'));
    await waitFor(() => expect(api.mailReviewUndo).toHaveBeenCalledTimes(50), { timeout: 10000 });
  }, 30000);
});
