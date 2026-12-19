import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Mail } from 'lucide-react';
import { PersonAvatar } from './ticketUi';
import { useRequesterPhoto } from '../../hooks/useRequesterPhoto';

/**
 * A recipient's name that opens a small person card on hover or focus
 * (QA 12-18 Q1): photo, name, job title, department, office, e-mail, and
 * "Agent" / "Mailbox" in words. Quiet text, never a pill. The card is a
 * tooltip: it opens on focus too, Escape closes it, and it never takes focus.
 */
const KIND_LABEL = { agent: 'Agent', mailbox: 'Mailbox' };
const OPEN_DELAY_MS = 250;
const CLOSE_DELAY_MS = 150;
const CARD_W = 288;

function CardBody({ person, email }) {
  // The photo is fetched only once the card is open (never per row).
  const photo = useRequesterPhoto(person.kind === 'mailbox' ? null : email);
  const details = [person.department, person.office].filter(Boolean).join(' · ');
  return (
    <div className="flex gap-3">
      {person.kind === 'mailbox' ? (
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground" aria-hidden="true">
          <Mail className="h-4 w-4" />
        </span>
      ) : (
        <span className="shrink-0" aria-hidden="true"><PersonAvatar name={person.name} photoUrl={photo} size="h-10 w-10" textSize="text-xs" /></span>
      )}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline justify-between gap-2">
          <span className="truncate text-sm font-semibold text-foreground">{person.name || email}</span>
          {KIND_LABEL[person.kind] && <span className="shrink-0 text-[11px] font-medium text-muted-foreground">{KIND_LABEL[person.kind]}</span>}
        </span>
        {person.jobTitle && <span className="block truncate text-xs text-foreground/85">{person.jobTitle}</span>}
        {details && <span className="block truncate text-xs text-muted-foreground">{details}</span>}
        <span className="mt-1 block break-all text-xs text-muted-foreground">{email}</span>
        {person.source === 'email' && <span className="mt-0.5 block text-[11px] text-muted-foreground/75">Name from their e-mail</span>}
      </span>
    </div>
  );
}

export default function PersonHoverName({ email, person, className = '' }) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState(null);
  const triggerRef = useRef(null);
  const timers = useRef({ open: null, close: null });
  const cardId = useId();
  const descId = useId();
  // Review round 1: a name taken only from the sender's own e-mail is a little quieter.
  const fromEmail = person?.source === 'email';
  // Review round 2: screen readers hear only "job title, kind"; the full card is on hover / focus.
  const description = [person?.jobTitle, KIND_LABEL[person?.kind]].filter(Boolean).join(', ');

  const clear = () => { clearTimeout(timers.current.open); clearTimeout(timers.current.close); };
  const show = useCallback((delay = 0) => {
    clear();
    timers.current.open = setTimeout(() => setOpen(true), delay);
  }, []);
  const hide = useCallback((delay = 0) => {
    clear();
    timers.current.close = setTimeout(() => setOpen(false), delay);
  }, []);
  useEffect(() => () => clear(), []);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const r = triggerRef.current.getBoundingClientRect();
    const vw = window.innerWidth || 1024;
    const vh = window.innerHeight || 768;
    const left = Math.max(8, Math.min(r.left, vw - CARD_W - 8));
    const below = r.bottom + 6;
    // Flip above when the card would run off the bottom of the window.
    setPos(below + 140 > vh && r.top > 160 ? { left, bottom: vh - r.top + 6 } : { left, top: below });
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onScroll = () => setOpen(false);
    window.addEventListener('keydown', onKey);
    window.addEventListener('scroll', onScroll, true);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener('scroll', onScroll, true); };
  }, [open]);

  return (
    <>
      <span
        ref={triggerRef}
        // Focusable so the card is reachable from the keyboard; it is not a button (nothing happens on Enter).
        tabIndex={0}
        // Review round 1: described from the first focus (the card itself mounts a moment later).
        aria-describedby={description ? descId : undefined}
        title={open ? undefined : email}
        data-testid="recipient-name"
        onMouseEnter={() => show(OPEN_DELAY_MS)}
        onMouseLeave={() => hide(CLOSE_DELAY_MS)}
        onFocus={() => show(0)}
        onBlur={() => hide(0)}
        data-source={person?.source || undefined}
        className={`tp-focus-ring cursor-default rounded-sm underline decoration-muted-foreground/40 decoration-dotted underline-offset-2 hover:text-foreground ${fromEmail ? 'text-muted-foreground' : 'text-foreground/85'} ${className}`}
      >
        {person?.name || email}
      </span>
      {description && <span id={descId} className="sr-only">{description}</span>}
      {open && pos && createPortal(
        <div
          id={cardId}
          role="tooltip"
          data-testid="recipient-card"
          onMouseEnter={() => clear()}
          onMouseLeave={() => hide(CLOSE_DELAY_MS)}
          style={{ position: 'fixed', width: CARD_W, ...pos }}
          className="z-[90] rounded-xl border border-border bg-card p-3 text-left shadow-soft animate-fadeIn"
        >
          <CardBody person={person || { name: null, kind: 'unknown' }} email={email} />
        </div>,
        document.body,
      )}
    </>
  );
}
