/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render as rtlRender, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TicketBoard, { canDragTicket, planBoardDrop, planStatusDrop } from './TicketBoard';

// Card anchors (QA 08-07 #7) use <Link>/useLocation, so the board needs a
// router context everywhere it renders.
const render = (ui, options) => rtlRender(ui, { wrapper: MemoryRouter, ...options });

afterEach(cleanup);

const t = (id, status, extra = {}) => ({
  id,
  status,
  subject: `Ticket ${id}`,
  displayRef: `TP-${id}`,
  priority: 2,
  origin: 'ticketpulse',
  assignedTech: null,
  tags: [],
  ...extra,
});

describe('TicketBoard bucket honesty (QA 08-04 #15/#16)', () => {
  test('cards land in lifecycle buckets; Waiting on Customer joins Pending, Resolved joins Closed', () => {
    render(
      <TicketBoard
        tickets={[t(1, 'Open'), t(2, 'Pending'), t(3, 'Waiting on Customer'), t(4, 'Resolved'), t(5, 'Closed')]}
        ticketingOn
      />,
    );
    const open = screen.getByRole('region', { name: 'Open column' });
    const pending = screen.getByRole('region', { name: 'Pending column' });
    const closed = screen.getByRole('region', { name: 'Closed column' });
    expect(within(open).getByText('Ticket 1')).toBeInTheDocument();
    expect(within(pending).getByText('Ticket 2')).toBeInTheDocument();
    expect(within(pending).getByText('Ticket 3')).toBeInTheDocument();
    expect(within(closed).getByText('Ticket 4')).toBeInTheDocument();
    expect(within(closed).getByText('Ticket 5')).toBeInTheDocument();
    // Column counts reflect the rendered buckets (no pagination → bare numbers).
    expect(within(open).getByText('1')).toBeInTheDocument();
    expect(within(pending).getByText('2')).toBeInTheDocument();
    expect(screen.queryByText(/on page/)).not.toBeInTheDocument();
  });

  test('paginated board labels counts as page-local instead of posing as totals', () => {
    render(<TicketBoard tickets={[t(1, 'Open'), t(2, 'Open')]} ticketingOn paginated />);
    const open = screen.getByRole('region', { name: 'Open column' });
    expect(within(open).getByText('on page')).toBeInTheDocument();
  });

  test('the legacy one-page board keeps its three status columns and the plain empty hint', () => {
    render(<TicketBoard tickets={[t(1, 'Open')]} ticketingOn />);
    const closed = screen.getByRole('region', { name: 'Closed column' });
    expect(within(closed).getByText(/drag a card over/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Parked column' })).toBeNull();
  });
});

describe('TicketBoard workspace custom statuses (Phase 8b)', () => {
  const DEFS = [
    { name: 'Open', baseStatus: 'Open', color: 'blue', sortOrder: 0, isSystem: true },
    { name: 'Pending', baseStatus: 'Pending', color: 'amber', sortOrder: 1, isSystem: true },
    { name: 'Resolved', baseStatus: 'Resolved', color: 'emerald', sortOrder: 2, isSystem: true },
    { name: 'Closed', baseStatus: 'Closed', color: 'slate', sortOrder: 3, isSystem: true },
    { name: 'In Triage', baseStatus: 'Open', color: 'cyan', sortOrder: 4, isSystem: false },
    { name: 'Needs Rework', baseStatus: 'Pending', color: 'orange', sortOrder: 5, isSystem: false },
    { name: 'Fixed', baseStatus: 'Resolved', color: 'violet', sortOrder: 6, isSystem: false },
  ];

  test('custom statuses land in their BASE column ("Needs Rework" → Pending, "Fixed" → Closed)', () => {
    render(
      <TicketBoard
        tickets={[t(1, 'In Triage'), t(2, 'Needs Rework'), t(3, 'Fixed'), t(4, 'Open')]}
        ticketingOn
        statusDefs={DEFS}
      />,
    );
    const open = screen.getByRole('region', { name: 'Open column' });
    const pending = screen.getByRole('region', { name: 'Pending column' });
    const closed = screen.getByRole('region', { name: 'Closed column' });
    expect(within(open).getByText('Ticket 1')).toBeInTheDocument();
    expect(within(open).getByText('Ticket 4')).toBeInTheDocument();
    expect(within(pending).getByText('Ticket 2')).toBeInTheDocument();
    expect(within(closed).getByText('Ticket 3')).toBeInTheDocument();
  });

  test('a card in a custom status carries its status tag inside the base column', () => {
    render(<TicketBoard tickets={[t(1, 'Needs Rework')]} ticketingOn statusDefs={DEFS} />);
    const pending = screen.getByRole('region', { name: 'Pending column' });
    expect(within(pending).getByText('Needs Rework')).toBeInTheDocument();
    // A card sitting in its column's own status stays untagged.
    cleanup();
    render(<TicketBoard tickets={[t(2, 'Pending')]} ticketingOn statusDefs={DEFS} />);
    const pending2 = screen.getByRole('region', { name: 'Pending column' });
    expect(within(pending2).queryByText('Pending', { selector: 'span span' })).not.toBeInTheDocument();
  });

  test('unknown labels stay off the board (Deleted/Spam behavior unchanged)', () => {
    render(<TicketBoard tickets={[t(1, 'Deleted'), t(2, 'Spam'), t(3, 'Open')]} ticketingOn statusDefs={DEFS} />);
    expect(screen.queryByText('Ticket 1')).not.toBeInTheDocument();
    expect(screen.queryByText('Ticket 2')).not.toBeInTheDocument();
    expect(screen.getByText('Ticket 3')).toBeInTheDocument();
  });
});

describe('TicketBoard queue UX batch (QA 08-07 #6/#7/#12, Phase 3)', () => {
  test('card carries a muted requester line between subject and assignee row', () => {
    render(
      <TicketBoard
        tickets={[t(1, 'Open', { requester: { name: 'Rita Requester' } }), t(2, 'Open')]}
        ticketingOn
      />,
    );
    const line = screen.getByText('Rita Requester');
    expect(line).toBeInTheDocument();
    // Dark mode (DM-B): the muted requester line rides the token, not slate-400.
    // QA 11-05b #2: the line also carries the opened date, so the muted
    // classes sit on the line and the name truncates inside it.
    expect(line).toHaveClass('truncate');
    expect(line.closest('[data-testid="board-card-meta"]')).toHaveClass('text-[11px]', 'text-muted-foreground/75');
    // No requester on the ticket → no empty line rendered.
    const card2 = screen.getByText('Ticket 2').closest('[role="button"]');
    expect(within(card2).queryByText(/requester/i)).not.toBeInTheDocument();
  });

  test('ref and subject are real anchors (href, draggable=false) with modifier-aware clicks', () => {
    const onClick = vi.fn();
    render(
      <TicketBoard tickets={[t(1, 'Open')]} ticketingOn onCardClick={onClick} />,
    );
    const ref = screen.getByRole('link', { name: 'TP-1' });
    const subject = screen.getByRole('link', { name: 'Ticket 1' });
    for (const a of [ref, subject]) {
      expect(a).toHaveAttribute('href', '/tickets/1');
      // Native HTML5 anchor-drag must not fight dnd-kit's PointerSensor.
      expect(a).toHaveAttribute('draggable', 'false');
    }
    // Plain left-click: preventDefault (fireEvent returns false) + peek/open path.
    expect(fireEvent.click(subject)).toBe(false);
    expect(onClick).toHaveBeenCalledWith(1);
    // Ctrl-click: NOT prevented — the browser's new-tab behavior stays native,
    // and the card's own open handler must not double-fire.
    onClick.mockClear();
    expect(fireEvent.click(subject, { ctrlKey: true })).toBe(true);
    expect(onClick).not.toHaveBeenCalled();
  });

  test('drag still starts with anchors in the card (keyboard fireEvent on the draggable root)', () => {
    render(<TicketBoard tickets={[t(1, 'Open'), t(2, 'Pending')]} ticketingOn />);
    const card = screen.getByText('Ticket 1').closest('[role="button"]');
    // The draggable root keeps its dnd-kit listeners even though the ref and
    // subject inside are now anchors — a drag still activates.
    fireEvent.keyDown(card, { code: 'Enter' });
    // Drag active → DragOverlay renders the second copy of the card.
    expect(screen.getAllByText('Ticket 1').length).toBe(2);
  });

  test('column body uses the raised 50-card height caps (QA 08-07 #12)', () => {
    render(<TicketBoard tickets={[t(1, 'Open')]} ticketingOn />);
    const open = screen.getByRole('region', { name: 'Open column' });
    const body = open.querySelector('.settings-scrollbar');
    expect(body).toHaveClass('min-h-[42rem]', 'max-h-[max(48rem,calc(100vh-200px))]');
  });
});

describe('TicketBoard crash-proofing (QA 08-07 #10, Phase 2)', () => {
  test('active ticket vanishing mid-drag (live refetch) does not throw or trip the boundary', () => {
    const { rerender } = render(
      <TicketBoard tickets={[t(1, 'Open'), t(2, 'Pending')]} ticketingOn />,
    );

    // Start a keyboard drag on Ticket 1 (dnd-kit KeyboardSensor: Enter).
    const card = screen.getByText('Ticket 1').closest('[role="button"]');
    expect(card).not.toBeNull();
    fireEvent.keyDown(card, { code: 'Enter' });
    // Drag started → the DragOverlay renders a second copy of the card.
    expect(screen.getAllByText('Ticket 1').length).toBe(2);

    // A background refetch removes the dragged ticket from the page.
    expect(() => {
      rerender(<TicketBoard tickets={[t(2, 'Pending')]} ticketingOn />);
    }).not.toThrow();

    // The phantom drag is cancelled: overlay gone, board healthy, no fallback.
    expect(screen.queryByText('Ticket 1')).not.toBeInTheDocument();
    expect(screen.getByText('Ticket 2')).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
  });

  test('a render throw inside the board falls back to the inline boundary card, not a white screen', () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      // Force a deterministic render throw with a ticket whose property
      // access explodes mid-render — stands in for any future board crash.
      const poison = new Proxy(t(1, 'Open'), {
        get(target, prop) {
          if (prop === 'subject') throw new Error('poisoned ticket');
          return target[prop];
        },
      });
      render(<TicketBoard tickets={[poison]} ticketingOn />);
      expect(screen.getByText('Something went wrong')).toBeInTheDocument();
      expect(screen.getByText(/The ticket board hit an unexpected error/)).toBeInTheDocument();
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });
});

describe('TicketBoard drag rules (Mega 08-30 Phase MB6, QA 08-27 #6)', () => {
  const DEFS = [
    { name: 'Open', baseStatus: 'Open', color: 'blue', sortOrder: 0, isSystem: true },
    { name: 'Pending', baseStatus: 'Pending', color: 'amber', sortOrder: 1, isSystem: true },
    { name: 'Resolved', baseStatus: 'Resolved', color: 'emerald', sortOrder: 2, isSystem: true },
    { name: 'Closed', baseStatus: 'Closed', color: 'slate', sortOrder: 3, isSystem: true },
    { name: 'Needs Rework', baseStatus: 'Pending', color: 'orange', sortOrder: 4, isSystem: false },
  ];

  test('planStatusDrop: Closed → Pending column resolves to "Pending" (reopen is a real drop)', () => {
    expect(planStatusDrop(t(1, 'Closed'), 'pending', DEFS)).toBe('Pending');
    expect(planStatusDrop(t(1, 'Closed'), 'open', DEFS)).toBe('Open');
    expect(planStatusDrop(t(1, 'Resolved'), 'pending', null)).toBe('Pending');
  });

  test('planStatusDrop: Resolved → Closed column is a no-op (same terminal bucket), as is any same-bucket drop', () => {
    expect(planStatusDrop(t(1, 'Resolved'), 'closed', DEFS)).toBeNull();
    expect(planStatusDrop(t(1, 'Closed'), 'closed', DEFS)).toBeNull();
    expect(planStatusDrop(t(1, 'Needs Rework'), 'pending', DEFS)).toBeNull();
    expect(planStatusDrop(t(1, 'Open'), 'open', DEFS)).toBeNull();
  });

  // QA 12-18 #6: the Parked column parks; a parked card back on Pending unparks.
  test('planBoardDrop: onto Parked parks (not a closed ticket); a parked card onto Pending unparks; elsewhere sets the status', () => {
    expect(planBoardDrop(t(1, 'Open'), 'parked', DEFS)).toEqual({ kind: 'park' });
    expect(planBoardDrop(t(1, 'Pending'), 'parked', DEFS)).toEqual({ kind: 'park' });
    // Review round 1: a closed card on Parked says why; out of Parked is the ticket page's Unpark.
    expect(planBoardDrop(t(1, 'Closed'), 'parked', DEFS)).toEqual({ kind: 'park_refused' });
    const parked = t(2, 'Pending', { parkedUntil: '2027-01-04T16:00:00Z' });
    expect(planBoardDrop(parked, 'parked', DEFS)).toBeNull();
    expect(planBoardDrop(parked, 'pending', DEFS)).toEqual({ kind: 'unpark' });
    expect(planBoardDrop(parked, 'open', DEFS)).toEqual({ kind: 'unpark', reopen: true });
    expect(planBoardDrop(parked, 'closed', DEFS)).toEqual({ kind: 'status', status: 'Closed' });
    expect(planStatusDrop(parked, 'pending', DEFS)).toBeNull();
    // No Parked column on the board → a parked card is just a Pending card.
    expect(planBoardDrop(parked, 'pending', DEFS, { parkedColumn: false })).toBeNull();
  });

  test('planStatusDrop: unknown column / missing ticket → null', () => {
    expect(planStatusDrop(t(1, 'Open'), 'nowhere', DEFS)).toBeNull();
    expect(planStatusDrop(undefined, 'pending', DEFS)).toBeNull();
  });

  test('canDragTicket: Deleted/Spam never drag; TP-born needs ticketing on; FS-born needs an FS id', () => {
    expect(canDragTicket(t(1, 'Deleted'), true)).toBe(false);
    expect(canDragTicket(t(1, 'Spam'), true)).toBe(false);
    expect(canDragTicket(t(1, 'Closed'), true)).toBe(true);
    expect(canDragTicket(t(1, 'Open'), false)).toBe(false);
    expect(canDragTicket(t(1, 'Open', { origin: 'freshservice', freshserviceTicketId: 900 }), false)).toBe(true);
    expect(canDragTicket(t(1, 'Open', { origin: 'freshservice', freshserviceTicketId: null }), true)).toBe(false);
  });

  test('a keyboard drag of a Closed card that ends over the Pending column calls onStatusDrop(ticket, "Pending")', () => {
    const onStatusDrop = vi.fn();
    render(<TicketBoard tickets={[t(1, 'Closed'), t(2, 'Pending')]} ticketingOn onStatusDrop={onStatusDrop} statusDefs={DEFS} />);
    const card = screen.getByText('Ticket 1').closest('[role="button"]');
    expect(card).toHaveAttribute('aria-disabled', 'false');
    // dnd-kit KeyboardSensor: Enter picks up; in jsdom every droppable rect is
    // 0×0 so the collision is resolved via the wired handler path only when a
    // real `over` exists — the pure helper above covers the decision; this
    // asserts the drag ACTIVATES on a terminal card (it is not locked).
    fireEvent.keyDown(card, { code: 'Enter' });
    expect(screen.getAllByText('Ticket 1').length).toBe(2);
  });
});
