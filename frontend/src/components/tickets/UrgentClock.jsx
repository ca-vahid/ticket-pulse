import { useEffect, useRef, useState } from 'react';
import { Hand } from 'lucide-react';
import { urgentResponseAPI } from '../../services/api';

/**
 * Ticket page header: where an Urgent ticket stands on the "untouched" clock
 * (plans/URGENT_RESPONSE_PLAN.md). It never takes a row of its own (Vahid,
 * 22 Dec 2026):
 *  - the person it is with (`clock.canAck`) gets one solid red button after the
 *    status badge, "I'm on it", with the minutes left in a ring that empties;
 *  - everyone else reads "moves in 12 min" inside the URGENT badge;
 *  - once pressed, the button goes and the badge reads "You're on it".
 * The whole sentence (urgentClockText) is in the tooltips and for screen readers.
 *
 * QA 12-21: with "Owner viewing counts" on (`clock.watchView`), the owner's page
 * sends a light heartbeat while it is visible AND focused (every 20 s, never in
 * a hidden tab); a minute of it pauses the clock for 30 minutes.
 */
export const URGENT_CLOCK_TICK_MS = 30 * 1000;
export const VIEW_HEARTBEAT_MS = 20 * 1000;

const minutesWord = (n) => `${n} min`;
const clockTime = (value) => {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
};

export function urgentClockText(clock, now = Date.now()) {
  if (!clock) return null;
  if (clock.state === 'waiting') return 'Urgent: nobody is at work. It moves as soon as someone is.';
  if (clock.state !== 'running') return null;
  const pausedUntil = clock.pausedUntil ? new Date(clock.pausedUntil).getTime() : NaN;
  if (!Number.isNaN(pausedUntil) && pausedUntil > now) {
    if (clock.remindOnly) return 'Urgent: the owner opened it.';
    return `Urgent: the owner opened it: no move before ${clockTime(clock.pausedUntil)} unless they act.`;
  }
  const started = new Date(clock.startedAt).getTime();
  const elapsed = Number.isNaN(started) ? null : Math.max(0, Math.floor((now - started) / 60000));
  const lead = elapsed == null ? 'Urgent: untouched.' : `Urgent: untouched for about ${minutesWord(elapsed)}.`;
  // Passed on by a person: the clock reminds, it never moves the ticket.
  const move = clock.remindOnly ? 'it stays with the agent who was chosen by hand' : clock.moveMinutes != null ? `it moves at ${minutesWord(clock.moveMinutes)}` : 'it moves if nobody touches it';
  // Past the notify time the sweep tells the team within a minute: never say "is told at" about the past.
  const notifyAt = clock.notifyAt ? new Date(clock.notifyAt).getTime() : NaN;
  if (clock.notifiedAt || (!Number.isNaN(notifyAt) && now >= notifyAt)) return `${lead} The team has been told; ${move}.`;
  // No notice planned (already told in this incident, before a move).
  if (!clock.notifyAt && clock.notifyMinutes != null && clock.incidentStartedAt && clock.incidentStartedAt !== clock.startedAt) {
    return `${lead} ${move.charAt(0).toUpperCase()}${move.slice(1)}.`;
  }
  if (!clock.remindOnly && clock.notifyMinutes != null && clock.moveMinutes != null && clock.moveMinutes < clock.notifyMinutes) {
    const at = !Number.isNaN(notifyAt) ? clockTime(clock.notifyAt) : null;
    return `${lead} ${move.charAt(0).toUpperCase()}${move.slice(1)}; the team is told ${at ? `at ${at}` : `at ${minutesWord(clock.notifyMinutes)}`} if it is still untouched.`;
  }
  if (clock.notifyMinutes != null) return `${lead} The team is told at ${minutesWord(clock.notifyMinutes)}; ${move}.`;
  return `${lead} ${move.charAt(0).toUpperCase()}${move.slice(1)}.`;
}

/**
 * The owner's view heartbeat (optional sensor). Only while the page is open,
 * visible and focused; stops once the server says the clock paused.
 */
export function useOwnerViewHeartbeat(ticketId, enabled) {
  const doneRef = useRef(false);
  useEffect(() => {
    doneRef.current = false;
    if (!enabled || !ticketId || typeof document === 'undefined') return undefined;
    const beat = () => {
      if (doneRef.current) return;
      const visible = document.visibilityState === 'visible';
      const focused = typeof document.hasFocus === 'function' ? document.hasFocus() : true;
      if (!visible || !focused) return;
      urgentResponseAPI.viewing(ticketId)
        // Final answers stop the beats: paused, already paused, switched off, or no clock to pause.
        .then((res) => { if (res?.data?.paused || ['already', 'off', 'no_clock', 'not_owner'].includes(res?.data?.reason)) doneRef.current = true; })
        .catch(() => { /* a light signal: a failure is simply skipped */ });
    };
    beat();
    const timer = setInterval(beat, VIEW_HEARTBEAT_MS);
    return () => clearInterval(timer);
  }, [ticketId, enabled]);
}

/** Whole minutes until the ticket moves (never below 0), or null when no move is planned. */
export function minutesUntilMove(clock, now = Date.now()) {
  if (clock?.state !== 'running' || !clock.moveAt) return null;
  const move = new Date(clock.moveAt).getTime();
  if (Number.isNaN(move)) return null;
  const paused = clock.pausedUntil ? new Date(clock.pausedUntil).getTime() : NaN;
  const at = Number.isNaN(paused) ? move : Math.max(move, paused);
  return Math.max(0, Math.ceil((at - now) / 60000));
}

/** The few words inside the URGENT badge for someone who has no button. */
export function urgentBadgeText(clock, now = Date.now()) {
  if (clock?.state === 'waiting') return 'nobody at work';
  const left = minutesUntilMove(clock, now);
  if (left == null) return null;
  if (left === 0) return 'moving now';
  // The clock counts working minutes, so a move can be tomorrow morning.
  return left < 100 ? `moves in ${left} min` : `moves in ${Math.round(left / 60)} h`;
}

/**
 * The clock's state for the header: `badge` goes in the URGENT badge, `button`
 * is null unless this person can press it.
 * The server forgets the clock once it is stopped, so "You're on it" is kept
 * here, for as long as the page shows the same ticket with the same owner.
 */
export function useUrgentClock({ clock = null, ticketId = null, ownerId = null, onError }) {
  const [now, setNow] = useState(() => Date.now());
  const [ack, setAck] = useState(null);
  const mine = ack && ack.ticketId === ticketId && ack.ownerId === ownerId
    // A clock that started again after the press is a new one.
    && (!clock || clock.startedAt === ack.startedAt) ? ack : null;
  // Once it no longer matches it is over for good: the ticket coming back to the
  // same person, or being reopened, must not bring an old "You're on it" back.
  const stale = Boolean(ack) && !mine;
  useEffect(() => { if (stale) setAck(null); }, [stale]);
  const shownTicketRef = useRef(ticketId);
  shownTicketRef.current = ticketId;
  const done = Boolean(mine?.done);
  const busy = Boolean(mine) && !done;
  const running = clock?.state === 'running';
  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), URGENT_CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [running, clock?.startedAt]);
  useOwnerViewHeartbeat(ticketId, Boolean(clock?.watchView) && !done);

  if (done) {
    return { badge: { text: "You're on it", tone: 'done' }, text: "You're on it. The clock has stopped and the ticket stays with you.", button: null };
  }
  const text = urgentClockText(clock, now);
  if (!text) return { badge: null, text: null, button: null };
  if (!clock.canAck || !ticketId) {
    const words = urgentBadgeText(clock, now);
    return { badge: words ? { text: words.replace(/^moves in /, ''), lead: words.startsWith('moves in ') ? 'moves in' : null, tone: 'clock' } : null, text, button: null };
  }
  const press = async () => {
    if (busy) return;
    const mark = { ticketId, ownerId, startedAt: clock.startedAt, done: false };
    // Only this press may settle it: the page may show another ticket by then.
    const complain = (message) => { if (shownTicketRef.current === ticketId) onError?.(message); };
    const settle = (next) => setAck((cur) => (cur === mark ? next : cur));
    setAck(mark);
    try {
      const data = (await urgentResponseAPI.acknowledge(ticketId))?.data || {};
      if (data.acknowledged) { settle({ ...mark, done: true }); return; }
      settle(null);
      complain(data.message || 'Nothing to stop just now.');
    } catch (err) {
      settle(null);
      complain(err?.message || 'That did not work. Try again.');
    }
  };
  return { badge: null, text, button: { minutes: minutesUntilMove(clock, now), total: clock.moveMinutes, busy, press } };
}

const RING = 100;

/** "I'm on it": last in the badge row, the only solid thing there, pulsing until pressed. */
export function UrgentAckButton({ minutes = null, total = null, busy = false, press, text = '' }) {
  const ring = minutes != null && minutes < 100;
  const share = ring && total > 0 ? Math.min(1, minutes / total) : 1;
  return (
    <button
      type="button"
      data-testid="urgent-ack-button"
      onClick={press}
      disabled={busy}
      aria-label={busy ? 'Marking…' : ring ? `I'm on it, ${minutes} min before it moves` : "I'm on it"}
      aria-describedby="urgent-clock-text"
      title={`Stops the clock, so the ticket stays with you and nobody else is told.\n${text}`}
      className={`tp-focus-ring relative z-[1] inline-flex min-h-[34px] items-center gap-1.5 self-stretch whitespace-nowrap rounded-lg bg-red-600 px-1.5 text-[13px] max-sm:gap-1 max-sm:text-xs sm:px-2.5 font-bold text-white hover:bg-red-700 disabled:opacity-70 sm:text-sm print-hide ${busy ? '' : 'tp-ack-pulse'}`}
    >
      {ring ? (
        <span className="relative -ml-0.5 inline-flex h-[26px] w-[26px] items-center justify-center max-[379px]:hidden" aria-hidden="true" data-testid="urgent-ack-ring">
          <svg viewBox="0 0 26 26" className="absolute inset-0 -rotate-90">
            <circle cx="13" cy="13" r="11" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="3" />
            {share > 0 && <circle cx="13" cy="13" r="11" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" pathLength={RING} strokeDasharray={`${Math.round(share * RING)} ${RING}`} />}
          </svg>
          <span className="text-[11px] leading-none tabular-nums">{minutes}</span>
        </span>
      ) : <Hand className="h-4 w-4" aria-hidden="true" />}
      {busy ? 'Marking…' : "I'm on it"}
    </button>
  );
}

/** The whole sentence for screen readers; only "You're on it" is announced (the live region is always there, or it would be missed). */
export function UrgentClockSpoken({ text, done = false }) {
  return (
    <>
      {text && !done && <span id="urgent-clock-text" data-testid="urgent-clock-text" className="sr-only">{text}</span>}
      <span aria-live="polite" data-testid="urgent-clock-said" className="sr-only">{done ? text : ''}</span>
    </>
  );
}
