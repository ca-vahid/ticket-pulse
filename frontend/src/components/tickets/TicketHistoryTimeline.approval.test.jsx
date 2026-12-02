/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import TicketHistoryTimeline from './TicketHistoryTimeline';
import { buildHistoryItems } from '../../utils/ticketHistory';

// QA 12-01 #3: approval steps show on the Activity tab with machine activity
// hidden, each with its own words; reminders hide with machine activity.

afterEach(cleanup);

const AT = '2026-12-01T18:00:00Z';
const row = (id, activityType, performedBy, details, actorKind = 'human') => ({ id, activityType, performedBy, performedAt: AT, actorKind, details });

describe('approval rows on the Activity tab', () => {
  test('the request and the decision show with "Hide machine activity" on; the reminder does not', () => {
    const items = buildHistoryItems({
      activities: [
        row(1, 'approval_requested', 'Dana Fox', { category: 'Laptop purchase', approverPeople: [{ name: 'Sam Lee', email: 'sam@example.com' }], note: 'Needs a 16 GB machine' }),
        row(2, 'approval_question_reminder', 'Ticket Pulse', { recipient: { name: 'Dana Fox' }, reminder: 1 }, 'system'),
        row(3, 'approval_approved', 'Sam Lee', { category: 'Laptop purchase', via: 'email' }),
      ],
    });
    render(<TicketHistoryTimeline items={items} hideMachine onToggleMachine={() => {}} hiddenMachineCount={1} />);
    const rows = screen.getAllByTestId('history-row');
    expect(rows).toHaveLength(2);
    const text = rows.map((r) => r.textContent).join(' | ');
    expect(text).toContain('asked Sam Lee to approve Laptop purchase');
    expect(text).toContain('Needs a 16 GB machine');
    expect(text).toContain('approved Laptop purchase via e-mail');
    expect(text).not.toContain('reminded');
    expect(within(rows.find((r) => /approved Laptop/.test(r.textContent))).getByText('Approved')).toBeInTheDocument();
  });

  test('the details hold the full note', () => {
    const long = 'Needs a 16 GB machine because the modelling software will not run on 8 GB, and the old one is out of warranty since March.';
    const items = buildHistoryItems({ activities: [row(4, 'approval_requested', 'Dana Fox', { category: 'Laptop purchase', approvers: ['sam@example.com'], note: long })] });
    render(<TicketHistoryTimeline items={items} hideMachine onToggleMachine={() => {}} hiddenMachineCount={0} />);
    fireEvent.click(within(screen.getByTestId('history-row')).getByRole('button'));
    expect(screen.getByTestId('history-details')).toHaveTextContent(long);
  });
});
