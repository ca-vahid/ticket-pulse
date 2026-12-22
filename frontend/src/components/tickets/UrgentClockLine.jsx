import { useEffect, useRef, useState } from 'react';
import { Hand } from 'lucide-react';
import { urgentResponseAPI } from '../../services/api';

/**
 * Ticket page, under the title: where an Urgent ticket stands on the
 * "untouched" clock (plans/URGENT_RESPONSE_PLAN.md). One plain line with a
 * small red dot, never a pill. The minutes are counted from `startedAt` in
 * the browser, so they are an approximation (the server counts business
 * minutes); the line refreshes every 30 seconds.
 *
 * QA 12-21:
 *  - the person it is with (`clock.canAck`) gets "I'm on it": the clock stops,
 *    the Log says so, and nobody else is told;
 *  - "Move after" may come before "Tell the team after" (the line says which first);
 *  - with "Owner viewing counts" on (`clock.watchView`), the owner's page sends
 *    a light heartbeat while it is visible AND focused (every 20 s, never in a
 *    hidden tab); a minute of it pauses the clock for 30 minutes.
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
    return `Urgent: the owner opened it: no move before ${clockTime(clock.pausedUntil)} unless they act.`;
  }
  const started = new Date(clock.startedAt).getTime();
  const elapsed = Number.isNaN(started) ? null : Math.max(0, Math.floor((now - started) / 60000));
  const lead = elapsed == null ? 'Urgent: untouched.' : `Urgent: untouched for about ${minutesWord(elapsed)}.`;
  const move = clock.moveMinutes != null ? `it moves at ${minutesWord(clock.moveMinutes)}` : 'it moves if nobody touches it';
  // Past the notify time the sweep tells the team within a minute: never say "is told at" about the past.
  const notifyAt = clock.notifyAt ? new Date(clock.notifyAt).getTime() : NaN;
  if (clock.notifiedAt || (!Number.isNaN(notifyAt) && now >= notifyAt)) return `${lead} The team has been told; ${move}.`;
  // No notice planned (already told in this incident, before a move).
  if (!clock.notifyAt && clock.notifyMinutes != null && clock.incidentStartedAt && clock.incidentStartedAt !== clock.startedAt) {
    return `${lead} ${move.charAt(0).toUpperCase()}${move.slice(1)}.`;
  }
  if (clock.notifyMinutes != null && clock.moveMinutes != null && clock.moveMinutes < clock.notifyMinutes) {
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

export default function UrgentClockLine({ clock, ticketId = null, onAcknowledged }) {
  const [now, setNow] = useState(() => Date.now());
  const [ack, setAck] = useState({ busy: false, done: false, error: null });
  const running = clock?.state === 'running';
  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), URGENT_CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [running, clock?.startedAt]);
  useOwnerViewHeartbeat(ticketId, Boolean(clock?.watchView) && !ack.done);

  if (ack.done) {
    return (
      <p role="status" data-testid="urgent-clock-line" className="mt-1.5 flex items-start gap-2 text-sm text-foreground/85">
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-emerald-500 dark:bg-emerald-400" aria-hidden="true" />
        <span>You&apos;re on it. The clock has stopped and nobody else was told.</span>
      </p>
    );
  }

  const text = urgentClockText(clock, now);
  if (!text) return null;
  const canAck = Boolean(clock?.canAck && ticketId && (clock.state === 'running' || clock.state === 'waiting'));
  const onAck = async () => {
    if (ack.busy) return;
    setAck({ busy: true, done: false, error: null });
    try {
      const res = await urgentResponseAPI.acknowledge(ticketId);
      const data = res?.data || {};
      if (data.acknowledged) {
        setAck({ busy: false, done: true, error: null });
        onAcknowledged?.(data);
      } else {
        setAck({ busy: false, done: false, error: data.message || 'Nothing to stop just now.' });
      }
    } catch (err) {
      setAck({ busy: false, done: false, error: err?.message || 'That did not work. Try again.' });
    }
  };
  return (
    <div className="mt-1.5 flex flex-wrap items-start gap-x-3 gap-y-1">
      <p role="status" data-testid="urgent-clock-line" className="flex min-w-0 items-start gap-2 text-sm text-foreground/85">
        <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-red-500 dark:bg-red-400" aria-hidden="true" />
        <span>{text}</span>
      </p>
      {canAck && (
        <button
          type="button"
          data-testid="urgent-ack-button"
          onClick={onAck}
          disabled={ack.busy}
          title="Stops the clock. The ticket stays with you and nobody else is told."
          className="tp-focus-ring inline-flex min-h-[32px] items-center gap-1.5 rounded-md border border-input bg-card px-2.5 text-[13px] font-semibold text-foreground hover:bg-muted disabled:opacity-60"
        >
          <Hand className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
          {ack.busy ? 'Marking…' : "I'm on it"}
        </button>
      )}
      {ack.error && <p role="alert" className="w-full text-[13px] text-destructive">{ack.error}</p>}
    </div>
  );
}
