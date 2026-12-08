/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import AssigneePicker from './AssigneePicker';
import { handedOverByName, handedOverOf } from '../../utils/handOver';

vi.mock('../../services/api', () => ({ ticketsAPI: {}, assignmentAPI: {} }));

afterEach(() => cleanup());

const technicians = [{ id: 7, name: 'Ada Example', email: 'ada@example.com' }];

describe('a ticket handed over to another team (TP-15577)', () => {
  it('shows the team, locked, instead of the picker', () => {
    render(
      <AssigneePicker
        handedOver={{ to: 'Example Solutions Team', at: '2026-12-07T18:02:00Z', by: 'ada@example.com' }}
        ticketId={1}
        technicians={technicians}
      />,
    );
    const card = screen.getByTestId('handed-over-assignee');
    expect(card).toHaveTextContent('Example Solutions Team');
    expect(card).toHaveTextContent('by Ada Example');
    expect(card).toHaveTextContent('Reopen the ticket to take it back.');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('is compact in a queue row', () => {
    render(<AssigneePicker handedOver={{ to: 'Example Solutions Team' }} ticketId={1} size="sm" technicians={[]} />);
    expect(screen.getByTestId('handed-over-assignee')).toHaveAttribute('title', expect.stringContaining('Reopen the ticket to take it back'));
  });

  it('helpers: who and whether', () => {
    expect(handedOverByName('ada@example.com', technicians)).toBe('Ada Example');
    expect(handedOverByName('someone@else.com', technicians)).toBe('Someone');
    // Not one of ours: the address's local part, read as a name — never the raw address.
    expect(handedOverByName('jane.doe-smith@example.com', technicians)).toBe('Jane Doe-Smith');
    expect(handedOverByName('Ada@Example.com', technicians)).toBe('Ada Example');
    expect(handedOverOf({ handedOverTo: '  ' })).toBeNull();
    expect(handedOverOf({ handedOverTo: 'DS', handedOverAt: 'x', handedOverBy: 'y' })).toEqual({ to: 'DS', at: 'x', by: 'y' });
  });
});
