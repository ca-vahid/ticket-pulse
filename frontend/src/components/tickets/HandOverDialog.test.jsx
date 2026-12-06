/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import HandOverDialog from './HandOverDialog';
import { handOverCardParts } from './HandOverEventCard';

// DS hand-over (Nov 2026): one confirmation, one call. Invented names only.
const handOver = vi.fn();
const get = vi.fn();
vi.mock('../../services/api', () => ({
  ticketsAPI: { handOver: (...a) => handOver(...a), get: (...a) => get(...a) },
}));

afterEach(() => { cleanup(); handOver.mockReset(); get.mockReset(); });

const TEAM = { id: 3, label: 'Example Solutions Team', email: 'solutions@example.com', handover: true, showInAssignee: true, notifyRequester: true };
const TICKET = {
  id: 501,
  displayRef: 'TP-1042',
  requester: { name: 'Rita Requester', email: 'rita@example.com' },
  thread: [
    { id: 60, eventType: 'original_email', isPrivate: false, visibility: 'public' },
    { id: 61, eventType: 'note', isPrivate: true, visibility: 'private' },
  ],
  attachments: [
    { id: 12, fileName: 'screenshot.png', contentType: 'image/png', sizeBytes: 2000, threadEntryId: null },
    { id: 13, fileName: 'export.xlsx', sizeBytes: 4000, threadEntryId: 60 },
    { id: 14, fileName: 'internal.txt', sizeBytes: 10, threadEntryId: 61 },
    { id: 15, fileName: 'logo.png', contentType: 'image/png', sizeBytes: 900, threadEntryId: 60, recurring: true },
    { id: 16, fileName: 'video.mp4', sizeBytes: 5 * 1024 * 1024, threadEntryId: null },
  ],
};

describe('HandOverDialog', () => {
  test('says what happens, ticks the ticket\'s files (not internal ones), and sends the ticked ids', async () => {
    handOver.mockResolvedValue({ data: { partial: false, closed: true } });
    const onDone = vi.fn();
    render(<HandOverDialog ticketId={501} ticket={TICKET} team={TEAM} onClose={vi.fn()} onDone={onDone} />);
    const dialog = screen.getByTestId('hand-over-dialog');
    expect(within(dialog).getByRole('heading', { name: 'Hand over to Example Solutions Team' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent("This forwards the request to solutions@example.com with its attachments, tells Rita Requester it's now with Example Solutions Team, and closes the ticket here.");
    expect(within(dialog).getByLabelText(/Note to Example Solutions Team/)).toBeInTheDocument();

    expect(screen.getByLabelText(/screenshot\.png/)).toBeChecked();
    expect(screen.getByLabelText(/export\.xlsx/)).toBeChecked();
    expect(screen.getByLabelText(/internal\.txt/)).not.toBeChecked();
    expect(screen.getByLabelText(/video\.mp4/)).toBeDisabled();
    // A signature logo is not one of the request's files.
    expect(screen.queryByLabelText(/logo\.png/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText(/export\.xlsx/));
    fireEvent.change(screen.getByLabelText(/Note to/), { target: { value: '  Please take this one  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Hand over and close' }));
    await waitFor(() => expect(handOver).toHaveBeenCalledWith(501, {
      teamForwardId: 3, note: 'Please take this one', includeAttachmentIds: [12], includePrivateAttachments: false,
    }));
    await waitFor(() => expect(onDone).toHaveBeenCalledWith({ partial: false, closed: true }));
  });

  test('ticking an internal-note file tells the server it was on purpose', async () => {
    handOver.mockResolvedValue({ data: {} });
    render(<HandOverDialog ticketId={501} ticket={TICKET} team={TEAM} onClose={vi.fn()} onDone={vi.fn()} />);
    fireEvent.click(screen.getByLabelText(/internal\.txt/));
    fireEvent.click(screen.getByRole('button', { name: 'Hand over and close' }));
    await waitFor(() => expect(handOver).toHaveBeenCalled());
    expect(handOver.mock.calls[0][1]).toMatchObject({ includeAttachmentIds: [12, 13, 14], includePrivateAttachments: true });
  });

  test('with "tell the requester" off the text drops that part', () => {
    render(<HandOverDialog ticketId={501} ticket={TICKET} team={{ ...TEAM, notifyRequester: false }} onClose={vi.fn()} onDone={vi.fn()} />);
    const dialog = screen.getByTestId('hand-over-dialog');
    expect(dialog).toHaveTextContent('This forwards the request to solutions@example.com with its attachments and closes the ticket here. No notice will be sent to the requester.');
    expect(dialog).not.toHaveTextContent(/tells Rita/);
  });

  test('the row says to tell the requester but no notice workflow is on: says no notice will be sent', () => {
    render(<HandOverDialog ticketId={501} ticket={TICKET} team={{ ...TEAM, notifyRequester: true, notifiesRequester: false }} onClose={vi.fn()} onDone={vi.fn()} />);
    const dialog = screen.getByTestId('hand-over-dialog');
    expect(dialog).toHaveTextContent('No notice will be sent to the requester.');
    expect(dialog).not.toHaveTextContent(/tells Rita/);
  });

  test('a queue row without files reads the ticket once to list them', async () => {
    get.mockResolvedValue({ data: TICKET });
    render(<HandOverDialog ticketId={501} ticket={{ id: 501, displayRef: 'TP-1042' }} team={TEAM} onClose={vi.fn()} onDone={vi.fn()} />);
    expect(await screen.findByLabelText(/screenshot\.png/)).toBeChecked();
    expect(get).toHaveBeenCalledWith(501);
  });

  test('busy, then an error: nothing happened, the dialog stays open to try again', async () => {
    let fail;
    handOver.mockImplementation(() => new Promise((_r, reject) => { fail = reject; }));
    const onDone = vi.fn();
    render(<HandOverDialog ticketId={501} ticket={TICKET} team={TEAM} onClose={vi.fn()} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hand over and close' }));
    expect(await screen.findByRole('button', { name: /Handing over/ })).toBeDisabled();
    fail({ response: { data: { message: 'The forward could not be sent' } } });
    expect(await screen.findByRole('alert')).toHaveTextContent('The forward could not be sent');
    expect(screen.getByRole('button', { name: 'Hand over and close' })).not.toBeDisabled();
    expect(onDone).not.toHaveBeenCalled();
  });

  test('partial success: the message stays until Done', async () => {
    handOver.mockResolvedValue({ data: { partial: true, message: 'Forwarded to Example Solutions Team, but closing the ticket did not work.' } });
    const onDone = vi.fn();
    render(<HandOverDialog ticketId={501} ticket={TICKET} team={TEAM} onClose={vi.fn()} onDone={onDone} />);
    fireEvent.click(screen.getByRole('button', { name: 'Hand over and close' }));
    expect(await screen.findByTestId('hand-over-partial')).toHaveTextContent('closing the ticket did not work');
    expect(onDone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ partial: true }));
  });
});

// DS hand-over relay (Dec 2026): a calm line when the team is already on the conversation.
describe('HandOverDialog: the team is already on the conversation', () => {
  const MEMBER_TEAM = { ...TEAM, memberEmails: ['rafael.example@personal.example'] };

  test('a member who wrote on the thread is named; the forward still goes to the team inbox', () => {
    const ticket = {
      ...TICKET,
      ccEmails: ['rafael.example@personal.example', 'carol@example.com'],
      thread: [
        ...TICKET.thread,
        { id: 62, eventType: 'reply', isPrivate: false, actorName: 'Rafael Example', actorEmail: 'Rafael.Example@personal.example', rawPayload: { cc_emails: ['bob@example.com'] } },
      ],
    };
    render(<HandOverDialog ticketId={501} ticket={ticket} team={MEMBER_TEAM} onClose={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getByTestId('hand-over-already-on')).toHaveTextContent(
      'Rafael Example (Example Solutions Team) is already on this conversation — the forward still goes to the team inbox.',
    );
    // No new "don't forward" choice: the one action is still "Hand over and close".
    expect(screen.getByRole('button', { name: 'Hand over and close' })).toBeInTheDocument();
  });

  test('only an address is known (a Cc, or the team inbox itself): the address is used', () => {
    render(<HandOverDialog ticketId={501} ticket={{ ...TICKET, ccEmails: ['solutions@example.com'] }} team={TEAM} onClose={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getByTestId('hand-over-already-on')).toHaveTextContent(
      'solutions@example.com (Example Solutions Team) is already on this conversation — the forward still goes to the team inbox.',
    );
  });

  test('two of them: both named, "are"', () => {
    const ticket = { ...TICKET, ccEmails: ['rafael.example@personal.example', 'solutions@example.com'] };
    render(<HandOverDialog ticketId={501} ticket={ticket} team={MEMBER_TEAM} onClose={vi.fn()} onDone={vi.fn()} />);
    expect(screen.getByTestId('hand-over-already-on')).toHaveTextContent(
      'rafael.example@personal.example and solutions@example.com (Example Solutions Team) are already on this conversation',
    );
  });

  test('nobody from the team on it: no line', () => {
    render(<HandOverDialog ticketId={501} ticket={TICKET} team={MEMBER_TEAM} onClose={vi.fn()} onDone={vi.fn()} />);
    expect(screen.queryByTestId('hand-over-already-on')).not.toBeInTheDocument();
  });
});

describe('HandOverEventCard words', () => {
  const words = (raw) => handOverCardParts({ actorName: 'Ada Agent', rawPayload: { teamLabel: 'Example Solutions Team', files: 1, closed: true, ...raw } }).facts;
  test('says truthfully whether the requester was told', () => {
    expect(words({ requesterNotified: true, requesterNotice: 'sent' })).toEqual(['forwarded with 1 file', 'requester notified', 'closed']);
    expect(words({ requesterNotified: false, requesterNotice: 'no_workflow' })).toContain('requester not notified (no hand-over notice workflow on)');
    expect(words({ requesterNotified: false, requesterNotice: 'off_for_team' })).toContain('requester not notified');
  });
});
