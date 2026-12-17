/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { TicketTime, TicketTimeProvider, makeTicketTime, ticketZones } from './TicketTime';
import TicketHistoryTimeline from './TicketHistoryTimeline';
import { formatDayTime } from './ticketUi';

// Review round 1: one time-zone rule for every absolute time on a ticket page.
// Dates before 1 Nov 2026 (BC's permanent-time switch depends on the tz data).

afterEach(cleanup);

const AT = '2026-10-21T16:36:00Z'; // 9:36 AM in Vancouver, 10:36 AM in Edmonton
const EDMONTON = { viewerZone: 'America/Edmonton', workspaceZone: 'America/Vancouver' };

describe('<TicketTime> and useTicketTime', () => {
  test('inside a ticket page: the viewer zone with its label, the workspace time and city as tooltip', () => {
    render(<TicketTimeProvider zones={EDMONTON}><TicketTime at={AT} data-testid="t" /></TicketTimeProvider>);
    const t = screen.getByTestId('t');
    expect(t.textContent).toMatch(/^Oct 21(?:, 2026)?, 10:36 AM MT$/);
    expect(t).toHaveAttribute('title', 'Wed 21 Oct 2026, 9:36 AM in Vancouver');
    expect(t).toHaveAttribute('datetime', '2026-10-21T16:36:00.000Z');
  });

  test('same zone as the workspace: no label', () => {
    render(<TicketTimeProvider zones={{ viewerZone: 'America/Vancouver', workspaceZone: 'America/Vancouver' }}><TicketTime at={AT} style="time" data-testid="t" /></TicketTimeProvider>);
    expect(screen.getByTestId('t').textContent).toBe('9:36 AM');
  });

  test('outside a ticket page: the page keeps its old browser-local reading', () => {
    render(<TicketTime at={AT} data-testid="t" />);
    expect(screen.getByTestId('t').textContent).toBe(formatDayTime(AT));
    const tt = makeTicketTime(null);
    expect(tt.zoned).toBe(false);
    expect(tt.dayTime(AT)).toBe(formatDayTime(AT));
  });

  test('ticketZones: the workspace zone until the viewer is known; the Vancouver default yields to the browser', () => {
    expect(ticketZones({ profileZone: 'America/Halifax', workspaceZone: 'America/Vancouver', ready: false }))
      .toEqual({ viewerZone: 'America/Vancouver', workspaceZone: 'America/Vancouver' });
    expect(ticketZones({ profileZone: 'America/Halifax', workspaceZone: null }).viewerZone).toBe('America/Halifax');
  });

  test('a zoned formatter: every shape, and ago() reads a date in the same zone after a week', () => {
    const tt = makeTicketTime(EDMONTON);
    expect(tt.day(AT)).toMatch(/^Oct 21/);
    expect(tt.time(AT)).toBe('10:36 AM MT');
    expect(tt.when(AT)).toMatch(/^Wed 21 Oct(?: 2026)?, 10:36 AM MT$/);
    expect(tt.title(AT)).toBe('Wed 21 Oct 2026, 9:36 AM in Vancouver');
    expect(tt.ago(new Date(Date.now() - 5 * 60 * 1000).toISOString())).toBe('5m ago');
  });
});

describe('the History tab follows the page zone', () => {
  const item = {
    key: 'k1', at: Date.parse(AT), event: 'status', from: 'Open', to: 'Pending', actor: 'Sam Tech', actorType: 'agent', kind: 'agent', machine: false,
  };
  test('rows read in the viewer zone; the heading says "Times in MT" once; the tooltip gives Vancouver', () => {
    render(
      <TicketTimeProvider zones={EDMONTON}>
        <TicketHistoryTimeline items={[item]} hideMachine={false} onToggleMachine={() => {}} hiddenMachineCount={0} />
      </TicketTimeProvider>,
    );
    expect(screen.getByTestId('history-zone')).toHaveTextContent(/^Times in (MT|Edmonton time)$/);
    const row = screen.getByTestId('history-row');
    expect(row.textContent).toContain('10:36 AM');
    expect(row.querySelector('[title="Wed 21 Oct 2026, 9:36 AM in Vancouver"]')).not.toBeNull();
  });

  // Review round 2: the heading's label is decided per moment, as zonedTime does.
  test('an Edmonton viewer on a July ticket: the clocks differ then, so the heading says so', () => {
    const july = { ...item, key: 'k2', at: Date.parse('2026-07-15T16:36:00Z') }; // 9:36 AM PDT, 10:36 AM MDT
    render(
      <TicketTimeProvider zones={EDMONTON}>
        <TicketHistoryTimeline items={[july]} hideMachine={false} onToggleMachine={() => {}} hiddenMachineCount={0} />
      </TicketTimeProvider>,
    );
    expect(screen.getByTestId('history-zone')).toHaveTextContent(/^Times in (MT|Edmonton time)$/);
    expect(screen.getByTestId('history-row').textContent).toContain('10:36 AM');
    expect(screen.getByTestId('history-row').querySelector('[title="Wed 15 Jul 2026, 9:36 AM in Vancouver"]')).not.toBeNull();
  });

  test('rows always read in the viewer zone: the same text where its clock matches (Los Angeles vs Vancouver)', () => {
    render(
      <TicketTimeProvider zones={{ viewerZone: 'America/Los_Angeles', workspaceZone: 'America/Vancouver' }}>
        <TicketHistoryTimeline items={[item]} hideMachine={false} onToggleMachine={() => {}} hiddenMachineCount={0} />
      </TicketTimeProvider>,
    );
    expect(screen.queryByTestId('history-zone')).not.toBeInTheDocument();
    expect(screen.getByTestId('history-row').textContent).toContain('9:36 AM');
  });

  test('same zone: no zone note', () => {
    render(
      <TicketTimeProvider zones={{ viewerZone: 'America/Vancouver', workspaceZone: 'America/Vancouver' }}>
        <TicketHistoryTimeline items={[item]} hideMachine={false} onToggleMachine={() => {}} hiddenMachineCount={0} />
      </TicketTimeProvider>,
    );
    expect(screen.queryByTestId('history-zone')).not.toBeInTheDocument();
    expect(screen.getByTestId('history-row').textContent).toContain('9:36 AM');
  });
});
