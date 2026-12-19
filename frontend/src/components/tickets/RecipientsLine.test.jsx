/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

const api = vi.hoisted(() => ({ resolve: vi.fn(), photo: vi.fn() }));
vi.mock('../../services/api', () => ({
  peopleAPI: { resolve: (...a) => api.resolve(...a) },
  ticketsAPI: { requesterPhoto: (...a) => api.photo(...a) },
}));

const { default: RecipientsLine, normalizeRecipients, seedReplyCc, ccSourceForReply } = await import('./RecipientsLine');
const { _resetPeopleCache } = await import('../../hooks/usePeopleResolve');
const { default: CcChips } = await import('./CcChips');

// QA 08-05 #3 — Cc visibility: the quiet To/Cc line shared by the ticket
// description card, thread-entry headers and the peek preview.

beforeEach(() => {
  api.resolve.mockImplementation(async (emails) => ({ data: { people: emails.map((email) => ({ email, name: null, kind: 'unknown' })) } }));
  api.photo.mockResolvedValue({ data: { photo: null } });
});
afterEach(() => { cleanup(); _resetPeopleCache(); vi.clearAllMocks(); });

describe('normalizeRecipients', () => {
  test('drops non-addresses and dedupes case-insensitively, keeping first spelling', () => {
    expect(normalizeRecipients(['Boss@Example.com', 'boss@example.com', 'nope', '', null, 'peer@example.com']))
      .toEqual(['Boss@Example.com', 'peer@example.com']);
  });

  test('tolerates non-array input', () => {
    expect(normalizeRecipients(null)).toEqual([]);
    expect(normalizeRecipients('boss@example.com')).toEqual([]);
  });

  test('reduces RFC "Name <email>" forms to the bare address', () => {
    expect(normalizeRecipients(['IT Helpdesk <it@bgcengineering.ca>', 'it@bgcengineering.ca']))
      .toEqual(['it@bgcengineering.ca']);
  });
});

describe('seedReplyCc', () => {
  test('prefers replyCcEmails over ccEmails', () => {
    expect(seedReplyCc({ replyCcEmails: ['A@x.com'], ccEmails: ['b@y.com'] })).toEqual(['a@x.com']);
  });

  test('falls back to ccEmails, lowercased and deduped', () => {
    expect(seedReplyCc({ replyCcEmails: [], ccEmails: ['Boss@Example.com', 'boss@example.com'] }))
      .toEqual(['boss@example.com']);
  });

  test('caps at the server limit of 10', () => {
    const many = Array.from({ length: 14 }, (_, i) => `cc${i}@example.com`);
    expect(seedReplyCc({ ccEmails: many })).toHaveLength(10);
  });

  test('empty ticket seeds nothing', () => {
    expect(seedReplyCc(null)).toEqual([]);
    expect(seedReplyCc({})).toEqual([]);
  });
});

describe('RecipientsLine', () => {
  test('renders nothing when both lists are empty', () => {
    const { container } = render(<RecipientsLine to={[]} cc={null} />);
    expect(container).toBeEmptyDOMElement();
  });

  test('shows To and Cc labels with the addresses', () => {
    render(<RecipientsLine to={['it@bgc.ca']} cc={['a@x.com', 'b@y.com']} />);
    expect(screen.getByText('To:')).toBeInTheDocument();
    expect(screen.getByText('Cc:')).toBeInTheDocument();
    expect(screen.getByText(/it@bgc\.ca/)).toBeInTheDocument();
    expect(screen.getByText(/a@x\.com, b@y\.com/)).toBeInTheDocument();
  });

  test('truncates long lists to 2 visible and expands/collapses on click', () => {
    render(<RecipientsLine cc={['a@x.com', 'b@y.com', 'c@z.com', 'd@w.com']} />);

    // Only the first two visible, the rest behind "+2 more".
    expect(screen.getByText(/a@x\.com, b@y\.com/)).toBeInTheDocument();
    expect(screen.queryByText(/c@z\.com/)).not.toBeInTheDocument();
    const toggle = screen.getByRole('button', { name: '+2 more' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');

    fireEvent.click(toggle);
    expect(screen.getByText(/a@x\.com, b@y\.com, c@z\.com, d@w\.com/)).toBeInTheDocument();
    const less = screen.getByRole('button', { name: 'show less' });
    expect(less).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(less);
    expect(screen.queryByText(/c@z\.com/)).not.toBeInTheDocument();
  });

  test('counts hidden addresses across BOTH lists in one +N control', () => {
    render(
      <RecipientsLine
        to={['t1@x.com', 't2@x.com', 't3@x.com']}
        cc={['c1@x.com', 'c2@x.com', 'c3@x.com', 'c4@x.com']}
      />,
    );
    expect(screen.getByRole('button', { name: '+3 more' })).toBeInTheDocument();
  });

  test('no expand control when everything already fits', () => {
    render(<RecipientsLine cc={['a@x.com', 'b@y.com']} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

// QA 12-18 Q1: names for the To / Cc people (invented people throughout).
describe('RecipientsLine: names and the person card', () => {
  const PEOPLE = {
    'it@example.com': { email: 'it@example.com', name: 'IT Helpdesk', kind: 'mailbox', source: 'mailbox' },
    'ana@example.com': { email: 'ana@example.com', name: 'Ana Agent', jobTitle: 'IT Analyst', department: 'IT', office: 'Calgary', kind: 'agent', source: 'technician' },
    'jean@example.com': { email: 'jean@example.com', name: 'Jean Example', jobTitle: 'Senior Engineer', department: 'Geotech', office: 'Vancouver', kind: 'requester', source: 'requester' },
    "o'brien@example.com": { email: "o'brien@example.com", name: "Liam O'Brien", kind: 'requester', source: 'requester' },
  };
  beforeEach(() => {
    api.resolve.mockImplementation(async (emails) => ({
      data: { people: emails.map((email) => PEOPLE[email] || { email, name: null, kind: 'unknown', source: null }) },
    }));
  });

  test('known requester, agent and mailbox read as names; an unknown address stays an address', async () => {
    render(<RecipientsLine to={['IT@example.com']} cc={['jean@example.com', 'ana@example.com', 'stranger@elsewhere.example']} visibleCount={5} ticketId={42} />);
    expect(await screen.findByText('IT Helpdesk')).toHaveAttribute('title', 'IT@example.com');
    expect(screen.getByText('Jean Example')).toHaveAttribute('title', 'jean@example.com');
    expect(screen.getByText('Ana Agent')).toBeInTheDocument();
    expect(screen.getByText(/stranger@elsewhere\.example/)).toBeInTheDocument();
    expect(screen.getAllByTestId('recipient-name')).toHaveLength(3);
    // One call for the whole line, with the ticket for the e-mail-name fallback.
    expect(api.resolve).toHaveBeenCalledTimes(1);
    expect(api.resolve).toHaveBeenCalledWith(['it@example.com', 'jean@example.com', 'ana@example.com', 'stranger@elsewhere.example'], 42);
  });

  test('focus opens the card: name, job title, department · office, e-mail and Agent / Mailbox; Escape closes it', async () => {
    render(<RecipientsLine to={['it@example.com']} cc={['ana@example.com']} />);
    const ana = await screen.findByText('Ana Agent');
    act(() => { ana.focus(); });
    const card = await screen.findByRole('tooltip');
    // Described from the first focus, without waiting for the card.
    expect(ana).toHaveAccessibleDescription('IT Analyst, Agent');
    expect(card).toHaveTextContent('Ana Agent');
    expect(card).toHaveTextContent('Agent');
    expect(card).toHaveTextContent('IT Analyst');
    expect(card).toHaveTextContent('IT · Calgary');
    expect(card).toHaveTextContent('ana@example.com');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
    act(() => { screen.getByText('IT Helpdesk').focus(); });
    expect(within(await screen.findByRole('tooltip')).getByText('Mailbox')).toBeInTheDocument();
  });

  test('two lines on one page share one request; 60 addresses go out as 50 + 10', async () => {
    const many = Array.from({ length: 60 }, (_, i) => `p${i}@elsewhere.example`);
    render(<><RecipientsLine cc={many} /><RecipientsLine to={['jean@example.com']} /></>);
    await waitFor(() => expect(api.resolve).toHaveBeenCalledTimes(2));
    expect(api.resolve.mock.calls.map(([emails]) => emails.length).sort((a, b) => a - b)).toEqual([11, 50]);
    expect(await screen.findByText('Jean Example')).toBeInTheDocument();
  });

  test("addresses with ' or / render as text, safely", async () => {
    render(<RecipientsLine cc={["o'brien@example.com", 'a/b<i>x</i>@example.com', 'team/ops@example.com']} visibleCount={5} />);
    expect(await screen.findByText("Liam O'Brien")).toHaveAttribute('title', "o'brien@example.com");
    expect(screen.getByText(/team\/ops@example\.com/)).toBeInTheDocument();
    expect(document.querySelector('i')).toBeNull();
  });

  test('review 1: an address already on its way for the same ticket is not asked for again', async () => {
    const { rerender } = render(<RecipientsLine cc={['jean@example.com']} ticketId={42} />);
    rerender(<><RecipientsLine cc={['jean@example.com']} ticketId={42} /><RecipientsLine to={['jean@example.com']} ticketId={42} compact /></>);
    expect(await screen.findAllByText('Jean Example')).toHaveLength(2);
    expect(api.resolve).toHaveBeenCalledTimes(1);
    // A ticket-free answer that names the person serves a ticket too, without a new call.
    render(<RecipientsLine cc={['ana@example.com']} />);
    expect(await screen.findByText('Ana Agent')).toBeInTheDocument();
    const calls = api.resolve.mock.calls.length;
    render(<RecipientsLine cc={['ana@example.com']} ticketId={42} />);
    expect(await screen.findAllByText('Ana Agent')).toHaveLength(2);
    expect(api.resolve).toHaveBeenCalledTimes(calls);
  });

  test('review 2: Cc chips without a ticket never hide the ticket\'s e-mail name, and ticket A\'s e-mail name never shows on ticket B', async () => {
    // The e-mail-name fallback only exists for ticket 42.
    api.resolve.mockImplementation(async (emails, ticketId) => ({
      data: {
        people: emails.map((email) => (email === 'pat@vendor.example' && ticketId === 42
          ? { email, name: 'Pat Partner', kind: 'unknown', source: 'email' }
          : PEOPLE[email] || { email, name: null, kind: 'unknown', source: null })),
      },
    }));
    render(<CcChips value={['pat@vendor.example']} onChange={() => {}} />);
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith(['pat@vendor.example'], null));
    expect(screen.getByTitle('pat@vendor.example')).toHaveTextContent('pat@vendor.example');
    render(<RecipientsLine cc={['pat@vendor.example']} ticketId={42} />);
    expect(await screen.findByText('Pat Partner')).toBeInTheDocument();
    expect(api.resolve).toHaveBeenCalledWith(['pat@vendor.example'], 42);
    cleanup();
    render(<RecipientsLine cc={['pat@vendor.example']} ticketId={43} />);
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith(['pat@vendor.example'], 43));
    expect(screen.queryByText('Pat Partner')).toBeNull();
    expect(screen.getByText(/pat@vendor\.example/)).toBeInTheDocument();
  });

  test('review 1: a failure is not remembered; the next view asks again', async () => {
    api.resolve.mockRejectedValueOnce(new Error('offline'));
    const first = render(<RecipientsLine cc={['jean@example.com']} />);
    await waitFor(() => expect(api.resolve).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('recipient-name')).toBeNull();
    first.unmount();
    render(<RecipientsLine cc={['jean@example.com']} />);
    expect(await screen.findByText('Jean Example')).toBeInTheDocument();
    expect(api.resolve).toHaveBeenCalledTimes(2);
  });

  test('review 1: a name taken only from their own e-mail is quieter, and the card says so', async () => {
    PEOPLE['pat@vendor.example'] = { email: 'pat@vendor.example', name: 'Pat Partner', kind: 'unknown', source: 'email' };
    try {
      render(<RecipientsLine cc={['pat@vendor.example', 'jean@example.com']} ticketId={42} />);
      const pat = await screen.findByText('Pat Partner');
      expect(pat).toHaveClass('text-muted-foreground');
      expect(screen.getByText('Jean Example')).not.toHaveClass('text-muted-foreground');
      // Screen readers hear only job title and kind; this person has neither, so nothing extra.
      expect(pat).not.toHaveAttribute('aria-describedby');
      act(() => { pat.focus(); });
      expect(await screen.findByRole('tooltip')).toHaveTextContent('Name from their e-mail');
    } finally {
      delete PEOPLE['pat@vendor.example'];
    }
  });

  test('a failed lookup leaves the addresses as they are', async () => {
    api.resolve.mockRejectedValue(new Error('offline'));
    render(<RecipientsLine cc={['jean@example.com', 'b@y.com']} />);
    await waitFor(() => expect(api.resolve).toHaveBeenCalled());
    expect(screen.getByText(/jean@example\.com, b@y\.com/)).toBeInTheDocument();
    expect(screen.queryByTestId('recipient-name')).toBeNull();
  });
});

// QA 09-09 #6: the server unions ticket.ccEmails back onto every reply, while
// the composer may have seeded from replyCcEmails. Both are removable, so both
// must be reported — otherwise an address the agent never saw on the row could
// be silently re-added to the send.
describe('ccSourceForReply', () => {
  test('covers ccEmails and replyCcEmails, lowercased and deduped', () => {
    expect(ccSourceForReply({
      ccEmails: ['A@x.com', 'b@y.com'],
      replyCcEmails: ['a@x.com', 'C@z.com'],
    })).toEqual(['a@x.com', 'b@y.com', 'c@z.com']);
  });

  test('unlike seedReplyCc, replyCcEmails does not shadow ccEmails', () => {
    const ticket = { ccEmails: ['b@y.com'], replyCcEmails: ['a@x.com'] };
    expect(seedReplyCc(ticket)).toEqual(['a@x.com']);
    expect(ccSourceForReply(ticket)).toEqual(['b@y.com', 'a@x.com']);
  });

  test('an empty ticket yields nothing to remove', () => {
    expect(ccSourceForReply({})).toEqual([]);
    expect(ccSourceForReply(null)).toEqual([]);
  });
});
