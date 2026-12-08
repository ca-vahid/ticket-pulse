import { useEffect, useRef, useState } from 'react';
import { ArrowDownToLine, ChevronDown, Lock, Pin, PinOff } from 'lucide-react';
import { LinkedText, SafeHtml, formatDayTime } from './ticketUi';
import { looksLikeRealHtml } from '../../utils/htmlContent';
import { formatPacificFull } from '../../utils/ticketDates';

/**
 * Pinned internal notes (QA 12-07 #1), under the description.
 *
 * `notes` = ticket.pinnedNotes from the server, newest pin first:
 * [{ id, entryId, bodyHtml, bodyText, authorName, occurredAt, editedAt,
 *    pinnedByName, pinnedBy, pinnedAt }]. Rendered from the live entry, so an
 * edited note shows its edit and a deleted note's pin is simply absent.
 *
 * Reads as private: the same amber tint and lock as an internal note in the
 * thread. No pills, no box inside the box: one tinted panel, notes separated
 * by a hairline. Three show; the rest open with "N more pinned".
 */
export const PINNED_VISIBLE = 3;

function NoteBody({ html, text }) {
  const ref = useRef(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el && el.scrollHeight > el.clientHeight + 4) setLong(true);
  }, [html, text]);
  return (
    <div>
      {/* A clipped note fades out by mask, so the fade is the panel's own amber
          tint in light and dark alike (no colour to match). */}
      <div
        ref={ref}
        data-testid="pinned-note-body"
        className={`relative ${open ? '' : 'max-h-40 overflow-hidden'} ${long && !open ? '[mask-image:linear-gradient(to_bottom,black_70%,transparent)]' : ''}`}
      >
        {html && looksLikeRealHtml(html)
          ? <SafeHtml html={html} />
          : <LinkedText text={text || html || ''} className="text-sm text-foreground/85" />}
      </div>
      {long && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="tp-focus-ring mt-1 rounded text-xs font-semibold text-amber-800 hover:underline dark:text-amber-200"
        >
          {open ? 'Show less' : 'Show the whole note'}
        </button>
      )}
    </div>
  );
}

export default function PinnedNotesCard({ notes = [], canUnpin = false, onUnpin = null, onJump = null, busyEntryId = null }) {
  const [expanded, setExpanded] = useState(false);
  const list = Array.isArray(notes) ? notes.filter((n) => n && n.entryId) : [];
  if (!list.length) return null;
  const shown = expanded ? list : list.slice(0, PINNED_VISIBLE);
  const hidden = list.length - shown.length;
  return (
    <section
      aria-label={list.length === 1 ? 'Pinned note' : 'Pinned notes'}
      data-testid="pinned-notes-card"
      className="mb-3 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 shadow-subtle animate-fadeIn dark:border-amber-500/30 dark:bg-amber-500/10"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <Pin className="h-3.5 w-3.5 text-amber-600 dark:text-amber-300" aria-hidden="true" />
        <h2 className="text-xs font-bold text-amber-900 dark:text-amber-100">
          {list.length === 1 ? 'Pinned note' : `Pinned notes (${list.length})`}
        </h2>
        <span className="inline-flex items-center gap-1 text-[11px] text-amber-800/80 dark:text-amber-200/80">
          <Lock className="h-3 w-3" aria-hidden="true" /> Internal, only your team sees this
        </span>
      </div>
      <ul className="mt-2 divide-y divide-amber-200/80 dark:divide-amber-500/25">
        {shown.map((n) => (
          <li key={n.entryId} className="py-2.5 first:pt-1 last:pb-0.5" data-testid="pinned-note" data-entry-id={n.entryId}>
            <p className="mb-1 flex flex-wrap items-baseline gap-x-1.5 text-xs text-muted-foreground">
              <span className="font-semibold text-foreground">{n.authorName || 'Ticket Pulse'}</span>
              <time dateTime={n.occurredAt || undefined} title={n.occurredAt ? formatPacificFull(n.occurredAt) : undefined}>
                {formatDayTime(n.occurredAt)}
              </time>
              {n.editedAt && <span title={`Edited ${formatPacificFull(n.editedAt)}`}>· edited</span>}
            </p>
            <NoteBody html={n.bodyHtml} text={n.bodyText} />
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              <span data-testid="pinned-note-by" title={n.pinnedAt ? formatPacificFull(n.pinnedAt) : undefined}>
                Pinned by {n.pinnedByName || n.pinnedBy || 'someone'}{n.pinnedAt ? ` · ${formatDayTime(n.pinnedAt)}` : ''}
              </span>
              <span className="ml-auto inline-flex items-center gap-3">
                {onJump && (
                  <button
                    type="button"
                    onClick={() => onJump(n.entryId)}
                    className="tp-focus-ring inline-flex items-center gap-1 rounded font-semibold text-amber-800 hover:underline dark:text-amber-200"
                  >
                    <ArrowDownToLine className="h-3 w-3" aria-hidden="true" /> Jump to note
                  </button>
                )}
                {canUnpin && onUnpin && (
                  <button
                    type="button"
                    onClick={() => onUnpin(n.entryId)}
                    disabled={busyEntryId === n.entryId}
                    aria-label={`Unpin the note from ${n.authorName || 'Ticket Pulse'}`}
                    className="tp-focus-ring inline-flex items-center gap-1 rounded font-semibold text-muted-foreground hover:text-foreground disabled:opacity-60"
                  >
                    <PinOff className="h-3 w-3" aria-hidden="true" /> Unpin
                  </button>
                )}
              </span>
            </div>
          </li>
        ))}
      </ul>
      {(hidden > 0 || expanded) && list.length > PINNED_VISIBLE && (
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          data-testid="pinned-notes-more"
          className="tp-focus-ring mt-2 inline-flex items-center gap-1 rounded text-xs font-semibold text-amber-800 hover:underline dark:text-amber-200"
        >
          <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? 'rotate-180' : ''}`} aria-hidden="true" />
          {expanded ? 'Show fewer' : `${hidden} more pinned`}
        </button>
      )}
    </section>
  );
}
