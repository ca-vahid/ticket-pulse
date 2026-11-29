/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

// 28 Nov 2026: a reply a person sent as the team mailbox in Outlook, filed on
// the ticket, reads as the team's reply with "Sent from <address> in Outlook".
const pending = () => new Promise(() => {});
vi.mock('../services/api', () => ({
  ticketsAPI: new Proxy({}, { get: () => pending }),
  assignmentAPI: new Proxy({}, { get: () => pending }),
}));
vi.mock('../hooks/useSSE', () => ({ useSSE: vi.fn() }));
vi.mock('../hooks/useTicketPresence', () => ({ useTicketPresence: () => ({ viewers: [], onPresence: vi.fn() }) }));
vi.mock('../hooks/useTicketTypes', () => ({ useTicketTypes: () => ({ activeTypes: [], types: [], typeByName: () => null }) }));
vi.mock('../contexts/WorkspaceContext', () => ({
  useWorkspace: () => ({ currentWorkspace: { id: 1, name: 'IT' }, availableWorkspaces: [] }),
}));
vi.mock('../components/AppHeader', () => ({ default: () => null }));

import { ThreadEntry } from './TicketDetail';

const entry = (over = {}) => ({
  id: 9101,
  eventType: 'reply',
  source: 'email_inbound',
  actorName: 'IT Helpdesk',
  actorEmail: 'it@example.com',
  authorType: 'agent',
  incoming: false,
  isPrivate: false,
  bodyText: 'Please hold the power button for ten seconds.',
  occurredAt: '2026-11-28T17:30:00.000Z',
  emailMessageId: '<SN6PR01MB2001@SN6PR01MB.prod.outlook.example>',
  rawPayload: { deliveryState: 'external', teamMailbox: { address: 'it@example.com', name: 'IT Helpdesk', sentFrom: 'outlook' } },
  ...over,
});

describe('ThreadEntry: the team mailbox’s own Outlook reply', () => {
  afterEach(() => cleanup());

  test('the team’s reply, on the agent side, with "Sent from it@example.com in Outlook"', () => {
    render(<ul><ThreadEntry entry={entry()} /></ul>);
    expect(screen.getByText('IT Helpdesk')).toBeInTheDocument();
    expect(screen.getByTestId('entry-kind-badge')).toHaveTextContent('Reply to requester');
    expect(screen.getByTestId('team-mailbox-label')).toHaveTextContent('Sent from it@example.com in Outlook');
    expect(screen.queryByText('via email')).not.toBeInTheDocument();
    expect(document.querySelector('[data-entry-kind]')).toHaveAttribute('data-entry-kind', 'reply');
  });

  test('"send on behalf of": "Sent by <person> from <mailbox> in Outlook", the mailbox still the sender', () => {
    render(<ul><ThreadEntry entry={entry({ rawPayload: { deliveryState: 'external', teamMailbox: { address: 'it@example.com', name: 'IT Helpdesk', writer: { email: 'pat.example@example.com', name: 'Pat Example' } } } })} /></ul>);
    expect(screen.getByText('IT Helpdesk')).toBeInTheDocument();
    expect(screen.getByTestId('team-mailbox-label')).toHaveTextContent('Sent by Pat Example from it@example.com in Outlook');
  });

  test('any other e-mailed entry keeps "via email"', () => {
    render(<ul><ThreadEntry entry={entry({ rawPayload: { deliveryState: 'external' } })} /></ul>);
    expect(screen.queryByTestId('team-mailbox-label')).not.toBeInTheDocument();
    expect(screen.getByText('via email')).toBeInTheDocument();
  });
});
