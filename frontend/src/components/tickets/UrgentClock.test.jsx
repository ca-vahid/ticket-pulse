/** @vitest-environment jsdom */
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { urgentResponseAPI } from '../../services/api';

vi.mock('../../services/api', () => ({ urgentResponseAPI: { acknowledge: vi.fn(), viewing: vi.fn() } }));
import {
  URGENT_CLOCK_TICK_MS, UrgentAckButton, UrgentClockSpoken, VIEW_HEARTBEAT_MS, minutesUntilMove, urgentBadgeText, urgentClockText, useUrgentClock,
} from './UrgentClock';
import { PriorityBadge } from './ticketUi';

// Ticket page header: the Urgent "untouched" clock lives in the badge row, never
// on a row of its own (22 Dec 2026).

function Header({ clock, ticketId = null, ownerId = 7, onError }) {
  const u = useUrgentClock({ clock, ticketId, ownerId, onError });
  return (
    <div>
      <PriorityBadge priority={4} segment={u.badge} note={u.text || undefined} still={Boolean(u.button)} />
      <UrgentClockSpoken text={u.text} done={u.badge?.tone === 'done'} />
      {u.button && <UrgentAckButton {...u.button} text={u.text} />}
    </div>
  );
}
const NOW = Date.parse('2026-10-12T16:12:20Z');
const minutesAgo = (n) => new Date(NOW - n * 60000).toISOString();
const running = (extra = {}) => ({
  state: 'running', startedAt: minutesAgo(12), notifyAt: null, moveAt: null, notifiedAt: null, notifyMinutes: 15, moveMinutes: 30, ...extra,
});

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('Urgent clock in the badge row', () => {
  const inMin = (n) => minutesAgo(-n);

  test('someone else reads the countdown in the badge, the sentence in its tooltip, and has no button', () => {
    render(<Header clock={running({ moveAt: inMin(18) })} ticketId={42} />);
    expect(screen.getByTestId('priority-badge-segment')).toHaveTextContent('moves in 18 min');
    expect(screen.getByTestId('priority-badge')).toHaveAttribute('title', 'Priority: Urgent. Urgent: untouched for about 12 min. The team is told at 15 min; it moves at 30 min.');
    expect(screen.queryByTestId('urgent-ack-button')).toBeNull();
  });

  test('the owner gets the button with the minutes left in a ring; the badge stays plain and still', () => {
    render(<Header clock={running({ canAck: true, moveAt: inMin(18) })} ticketId={42} />);
    const button = screen.getByRole('button', { name: /^I'm on it/ });
    expect(button).toHaveAccessibleName("I'm on it, 18 min before it moves");
    expect(button).toHaveClass('tp-ack-pulse');
    expect(button).toHaveAccessibleDescription(/untouched for about 12 min/);
    expect(screen.getByTestId('urgent-ack-ring')).toHaveTextContent('18');
    expect(screen.getByTestId('urgent-ack-ring').querySelectorAll('circle')[1]).toHaveAttribute('stroke-dasharray', '60 100');
    expect(screen.queryByTestId('priority-badge-segment')).toBeNull();
    expect(screen.getByTestId('priority-badge')).not.toHaveClass('tp-badge-pulse');
  });

  test('the countdown moves on, down to zero', () => {
    render(<Header clock={running({ canAck: true, moveAt: inMin(1) })} ticketId={42} />);
    expect(screen.getByTestId('urgent-ack-ring')).toHaveTextContent('1');
    act(() => { vi.advanceTimersByTime(URGENT_CLOCK_TICK_MS * 3); });
    expect(screen.getByTestId('urgent-ack-ring')).toHaveTextContent('0');
  });

  test('no ring when no move is timed, or it is hours away', () => {
    const { rerender } = render(<Header clock={{ state: 'waiting', canAck: true, startedAt: minutesAgo(5) }} ticketId={42} />);
    expect(screen.getByRole('button', { name: /^I'm on it/ })).toBeInTheDocument();
    expect(screen.queryByTestId('urgent-ack-ring')).toBeNull();
    rerender(<Header clock={running({ canAck: true, moveAt: inMin(840) })} ticketId={42} />);
    expect(screen.queryByTestId('urgent-ack-ring')).toBeNull();
  });

  test('passed on by a person: it never says the ticket will move', () => {
    expect(urgentClockText(running({ remindOnly: true }), NOW)).toBe('Urgent: untouched for about 12 min. The team is told at 15 min; it stays with the agent who was chosen by hand.');
    expect(urgentClockText(running({ remindOnly: true, moveMinutes: 10 }), NOW)).not.toMatch(/moves/);
    expect(urgentBadgeText(running({ remindOnly: true }), NOW)).toBeNull();
    expect(urgentClockText(running({ remindOnly: true, pausedUntil: inMin(20) }), NOW)).toBe('Urgent: the owner opened it.');
  });

  test('the badge words', () => {
    expect(urgentBadgeText({ state: 'waiting' }, NOW)).toBe('nobody at work');
    expect(urgentBadgeText(running({ moveAt: inMin(840) }), NOW)).toBe('moves in 14 h');
    expect(urgentBadgeText(running({ moveAt: minutesAgo(1) }), NOW)).toBe('moving now');
    expect(urgentBadgeText(running(), NOW)).toBeNull();
    expect(minutesUntilMove(running({ moveAt: inMin(5), pausedUntil: inMin(20) }), NOW)).toBe(20);
  });

  test('nothing without a clock or for a stopped one, and the timer is cleared', () => {
    const { rerender, unmount } = render(<Header clock={null} ticketId={42} />);
    expect(screen.queryByTestId('urgent-clock-text')).toBeNull();
    expect(screen.queryByTestId('priority-badge-segment')).toBeNull();
    rerender(<Header clock={{ state: 'stopped', startedAt: minutesAgo(5) }} ticketId={42} />);
    expect(screen.queryByTestId('urgent-clock-text')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    rerender(<Header clock={running()} ticketId={42} />);
    expect(vi.getTimerCount()).toBe(1);
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
  test('urgentClockText copes with missing numbers and clocks set ahead', () => {
    expect(urgentClockText({ state: 'running', startedAt: minutesAgo(-2), notifyMinutes: 15, moveMinutes: 30 }, NOW))
      .toBe('Urgent: untouched for about 0 min. The team is told at 15 min; it moves at 30 min.');
    expect(urgentClockText({ state: 'running', startedAt: minutesAgo(4) }, NOW))
      .toBe('Urgent: untouched for about 4 min. It moves if nobody touches it.');
  });
});

describe('QA 12-21', () => {
  test('"move after" before "tell after": the line says the move first', () => {
    const text = urgentClockText(running({ notifyMinutes: 30, moveMinutes: 15, notifyAt: minutesAgo(-18) }), NOW);
    expect(text).toMatch(/^Urgent: untouched for about 12 min\. It moves at 15 min; the team is told at \d\d:\d\d if it is still untouched\.$/);
  });

  test('a paused clock says the owner opened it', () => {
    expect(urgentClockText(running({ pausedUntil: minutesAgo(-20) }), NOW)).toMatch(/^Urgent: the owner opened it: no move before \d\d:\d\d unless they act\.$/);
  });

  test('pressing it: the button joins the badge, and stays so after the server drops the clock', async () => {
    vi.useRealTimers();
    urgentResponseAPI.acknowledge.mockResolvedValue({ success: true, data: { acknowledged: true } });
    const clock = running({ canAck: true });
    const { rerender } = render(<Header clock={clock} ticketId={42} />);
    fireEvent.click(screen.getByRole('button', { name: /^I'm on it/ }));
    await waitFor(() => expect(screen.getByTestId('priority-badge-segment')).toHaveTextContent("You're on it"));
    expect(urgentResponseAPI.acknowledge).toHaveBeenCalledWith(42);
    expect(screen.getByTestId('urgent-clock-said')).toHaveTextContent('The clock has stopped and the ticket stays with you.');
    expect(screen.queryByTestId('urgent-ack-button')).toBeNull();
    rerender(<Header clock={null} ticketId={42} />);
    expect(screen.getByTestId('priority-badge-segment')).toHaveTextContent("You're on it");
    // Another ticket, another owner, or a clock that started again: not any more.
    rerender(<Header clock={null} ticketId={43} />);
    expect(screen.queryByTestId('priority-badge-segment')).toBeNull();
    rerender(<Header clock={null} ticketId={42} ownerId={8} />);
    expect(screen.queryByTestId('priority-badge-segment')).toBeNull();
    // Back with the same person: the old press does not come back.
    rerender(<Header clock={null} ticketId={42} />);
    expect(screen.queryByTestId('priority-badge-segment')).toBeNull();
    rerender(<Header clock={{ ...clock, startedAt: new Date().toISOString() }} ticketId={42} />);
    expect(screen.getByTestId('urgent-ack-button')).toBeInTheDocument();
  });

  test('a refusal that arrives after moving to another ticket is not shown there', async () => {
    vi.useRealTimers();
    const onError = vi.fn();
    let refuse;
    urgentResponseAPI.acknowledge.mockImplementation(() => new Promise((_ok, no) => { refuse = no; }));
    const { rerender } = render(<Header clock={running({ canAck: true })} ticketId={42} onError={onError} />);
    fireEvent.click(screen.getByRole('button', { name: /^I'm on it/ }));
    rerender(<Header clock={null} ticketId={43} onError={onError} />);
    await act(async () => { refuse(new Error('no')); });
    expect(onError).not.toHaveBeenCalled();
  });

  test('a refusal is said in words, the button stays', async () => {
    vi.useRealTimers();
    const onError = vi.fn();
    urgentResponseAPI.acknowledge.mockRejectedValue(new Error("Only the person it's assigned to can mark this"));
    render(<Header clock={running({ canAck: true })} ticketId={42} onError={onError} />);
    fireEvent.click(screen.getByRole('button', { name: /^I'm on it/ }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("Only the person it's assigned to can mark this"));
    expect(screen.getByRole('button', { name: /^I'm on it/ })).toBeEnabled();
  });
  test('the owner-view heartbeat runs only when switched on, visible and focused, and stops once paused', async () => {
    urgentResponseAPI.viewing.mockResolvedValue({ success: true, data: { paused: false, reason: 'counting' } });
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    const { unmount } = render(<Header clock={running({ canAck: true })} ticketId={42} />);
    await act(async () => { vi.advanceTimersByTime(VIEW_HEARTBEAT_MS * 3); });
    expect(urgentResponseAPI.viewing).not.toHaveBeenCalled();
    unmount();

    render(<Header clock={running({ canAck: true, watchView: true })} ticketId={42} />);
    expect(urgentResponseAPI.viewing).toHaveBeenCalledTimes(1);
    hasFocus.mockReturnValue(false);
    await act(async () => { vi.advanceTimersByTime(VIEW_HEARTBEAT_MS); });
    expect(urgentResponseAPI.viewing).toHaveBeenCalledTimes(1);
    hasFocus.mockReturnValue(true);
    urgentResponseAPI.viewing.mockResolvedValue({ success: true, data: { paused: true } });
    await act(async () => { vi.advanceTimersByTime(VIEW_HEARTBEAT_MS); });
    expect(urgentResponseAPI.viewing).toHaveBeenCalledTimes(2);
    await act(async () => { vi.advanceTimersByTime(VIEW_HEARTBEAT_MS * 3); });
    expect(urgentResponseAPI.viewing).toHaveBeenCalledTimes(2);
    hasFocus.mockRestore();
  });
});
describe('QA 12-21 review round 1: the heartbeat stops on a final answer', () => {
  test('no clock to pause: no more beats', async () => {
    urgentResponseAPI.viewing.mockClear();
    urgentResponseAPI.viewing.mockResolvedValue({ success: true, data: { paused: false, reason: 'no_clock' } });
    const hasFocus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
    render(<Header clock={running({ canAck: true, watchView: true })} ticketId={42} />);
    await act(async () => { await Promise.resolve(); });
    expect(urgentResponseAPI.viewing).toHaveBeenCalledTimes(1);
    await act(async () => { vi.advanceTimersByTime(VIEW_HEARTBEAT_MS * 3); });
    expect(urgentResponseAPI.viewing).toHaveBeenCalledTimes(1);
    hasFocus.mockRestore();
  });
});