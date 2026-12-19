import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor,
  useDraggable, useDroppable, useSensor, useSensors,
} from '@dnd-kit/core';
import { Activity, Circle, Clock3, CheckCircle2, Lock, PauseCircle } from 'lucide-react';
import { PersonAvatar, SlaChip, StatusPill, TypePill, PRIORITY_STRIP_COLORS, PRIORITY_LABELS } from './ticketUi';
import { baseStatusOf, isTerminalStatus, statusToneFromDefs } from './statusDefs';
import ErrorBoundary from '../ErrorBoundary';
import { useDelayedFlag } from '../../hooks/useDelayedFlag';
import { dayOrAgo, formatPacificFull } from '../../utils/ticketDates';

/**
 * Board view for the tickets queue (QA 07-27 #3): Open / Pending / Closed
 * columns, drag a card between columns to change status.
 *
 * Status buckets (Phase 8b): bucketing keys on the ticket status's BASE
 * status from the workspace registry (`statusDefs`), so custom statuses land
 * in their base's column — Open-base in Open, Pending-base in Pending, and
 * the "Closed" column holds BOTH Resolved- and Closed-base statuses (every
 * aggregate in the app already treats them as one terminal bucket, QA 07-27
 * #2). Legacy FS "Waiting …" labels keep sitting in Pending. Cards whose
 * status name differs from the column's own label carry a small status tag
 * so e.g. a "Needs Rework" card in Pending stays identifiable.
 *
 * Drag OUT of a column with several member statuses: dropping into a column
 * sets that column's BASE canonical status — the simplest honest rule (no
 * mid-drag status picker; refine a card into a custom status via the row /
 * detail pickers instead). Dropping into the card's own bucket is a no-op.
 *
 * Drag rules mirror the queue's origin-aware editing exactly:
 *  - TP-born + native ticketing on  → direct status change (with undo toast).
 *  - FS-born with an FS id          → drop opens the same FreshService
 *                                     write-back confirm the StatusPicker uses.
 *  - anything else                  → card is not draggable (lock hint).
 *
 * QA 10-22 #4: a TP-born card dropped into Closed asks first ("Close
 * TP-10477?"). FS-born drops already go through the FreshService confirm, so
 * they are not asked twice. Esc or Cancel leaves the card where it was.
 */
const BOARD_COLUMNS = [
  {
    key: 'open',
    label: 'Open',
    status: 'Open',
    Icon: Circle,
    accent: 'text-blue-600 dark:text-blue-300',
    headerBg: 'bg-blue-50/80 dark:bg-blue-500/10 border-blue-200 dark:border-blue-500/30',
    ring: 'ring-blue-300 dark:ring-blue-500/60',
  },
  {
    key: 'pending',
    label: 'Pending',
    status: 'Pending',
    Icon: Clock3,
    accent: 'text-amber-600 dark:text-amber-300',
    headerBg: 'bg-amber-50/80 dark:bg-amber-500/10 border-amber-200 dark:border-amber-500/30',
    ring: 'ring-amber-300 dark:ring-amber-500/60',
  },
  {
    // QA 12-18 #6: parked tickets get their own column. A drop here parks the
    // ticket (the park dialog asks for the date); it has no status of its own.
    key: 'parked',
    label: 'Parked',
    status: null,
    Icon: PauseCircle,
    accent: 'text-violet-600 dark:text-violet-300',
    headerBg: 'bg-violet-50/80 dark:bg-violet-500/10 border-violet-200 dark:border-violet-500/30',
    ring: 'ring-violet-300 dark:ring-violet-500/60',
  },
  {
    key: 'closed',
    label: 'Closed',
    status: 'Closed',
    Icon: CheckCircle2,
    accent: 'text-emerald-600 dark:text-emerald-300',
    headerBg: 'bg-emerald-50/80 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30',
    ring: 'ring-emerald-300 dark:ring-emerald-500/60',
  },
];

/**
 * Column for a status label, via its BASE status in the workspace registry
 * (canonical fallback while defs load). Pending-base absorbs the legacy FS
 * "Waiting …" states exactly as before.
 */
const makeBucketFor = (statusDefs) => (status) => {
  const base = baseStatusOf(statusDefs, status);
  if (base === 'Open') return 'open';
  if (base === 'Pending' || status === 'Waiting on Customer' || status === 'Waiting on Third Party') return 'pending';
  if (base === 'Resolved' || base === 'Closed') return 'closed';
  return null; // Deleted / Spam / unknown labels — not shown on the board
};

/**
 * Drag rules as pure, testable helpers (Phase MB6). `canDragTicket` mirrors
 * the queue's origin-aware editing; `planStatusDrop` resolves a drop onto a
 * column into the status to set — or null when nothing should happen (same
 * bucket, unknown column, unknown ticket).
 */
export const canDragTicket = (ticket, ticketingOn, fsEnabled = true) => {
  if (!ticket || ['Deleted', 'Spam'].includes(ticket.status)) return false;
  if (ticket.origin === 'ticketpulse') return Boolean(ticketingOn);
  // FS-born → confirmed write-back; never while the workspace's FreshService is off.
  return Boolean(ticket.freshserviceTicketId) && fsEnabled !== false;
};
/**
 * The column a card sits in. A parked ticket (still Pending underneath) sits
 * in Parked when that column is on the board, otherwise in its status column.
 */
export const boardBucketOf = (ticket, statusDefs = null, { parkedColumn = true } = {}) => {
  if (!ticket) return null;
  if (parkedColumn && ticket.parkedUntil) return 'parked';
  return makeBucketFor(statusDefs)(ticket.status);
};

/**
 * What a drop does (QA 12-18 #6):
 *  - onto Parked → `{ kind: 'park' }` (the park dialog asks for the date);
 *    a resolved/closed ticket cannot be parked → `{ kind: 'park_refused' }`
 *    (the page says why);
 *  - a parked card onto Pending → `{ kind: 'unpark' }` (ends the park, keeps
 *    it Pending); onto Open → `{ kind: 'unpark', reopen: true }` (the ticket
 *    page's Unpark: back to where it was);
 *  - anything else → `{ kind: 'status', status }`, the column's base status
 *    (a status change ends a park on its own);
 *  - same column → null.
 */
export const planBoardDrop = (ticket, overId, statusDefs = null, { parkedColumn = true } = {}) => {
  const column = BOARD_COLUMNS.find((c) => c.key === overId);
  if (!ticket || !column) return null;
  const from = boardBucketOf(ticket, statusDefs, { parkedColumn });
  if (from === column.key) return null; // same column (any member status) — no-op
  if (column.key === 'parked') {
    // A resolved / closed ticket cannot be parked: the page says why.
    return isTerminalStatus(statusDefs, ticket.status) ? { kind: 'park_refused' } : { kind: 'park' };
  }
  // Review round 1: out of Parked is an unpark, as the ticket page's button
  // (the family wakes too). Onto Pending it keeps its status; onto Open it
  // goes back to where it was before parking.
  if (from === 'parked' && column.key === makeBucketFor(statusDefs)(ticket.status)) return { kind: 'unpark' };
  if (from === 'parked' && column.key === 'open') return { kind: 'unpark', reopen: true };
  // Dropping into a column always sets that column's BASE canonical status
  // (column.status) — see the drag-out rule in the header comment.
  return { kind: 'status', status: column.status };
};
/** The status a drop sets, or null (park/unpark drops set none). */
export const planStatusDrop = (ticket, overId, statusDefs = null) => {
  const plan = planBoardDrop(ticket, overId, statusDefs);
  return plan?.kind === 'status' ? plan.status : null;
};

// Anchor clicks on a card (QA 08-07 #7): plain left-click preventDefaults into
// the card's own open/peek flow; Ctrl/Cmd/Shift/middle-click and the
// right-click context menu keep NATIVE anchor behavior. Always stopPropagation
// so the root card's onClick doesn't double-fire alongside a native open.
const isModifiedClick = (e) => e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button === 1;

function BoardCard({ ticket, statusDefs, canDrag, dragging, linkState, onClick, onDoubleClick, slaCalendarAware = false, fsEnabled = true }) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: String(ticket.id),
    disabled: !canDrag,
  });
  const style = transform
    ? { transform: `translate3d(${transform.x}px, ${transform.y}px, 0)`, zIndex: 30 }
    : undefined;
  // Ref + subject are real anchors for right-click/new-tab; `draggable={false}`
  // keeps native HTML5 anchor-dragging from fighting dnd-kit's PointerSensor
  // (its 8px activation distance is what still lets plain clicks through).
  const ticketHref = `/tickets/${ticket.id}`;
  const onAnchorClick = (e) => {
    e.stopPropagation();
    if (isModifiedClick(e)) return; // native new-tab / new-window path
    e.preventDefault();
    if (!isDragging) onClick?.(ticket.id);
  };
  const onAnchorDoubleClick = (e) => {
    e.stopPropagation();
    e.preventDefault();
    onDoubleClick?.(ticket.id);
  };

  // A card whose status name isn't its column's own label carries a small
  // status tag — keeps "Resolved" visible in the Closed column (QA 07-27 #2)
  // and identifies custom statuses ("Needs Rework") inside their base column.
  const bucket = makeBucketFor(statusDefs)(ticket.status);
  const columnLabel = { open: 'Open', pending: 'Pending', closed: 'Closed' }[bucket];
  const showStatusTag = Boolean(columnLabel) && ticket.status !== columnLabel;

  return (
    <div
      ref={setNodeRef}
      style={style}
      {...listeners}
      {...attributes}
      onClick={() => { if (!isDragging) onClick?.(ticket.id); }}
      onDoubleClick={() => onDoubleClick?.(ticket.id)}
      className={`group relative rounded-lg border border-border bg-card p-2.5 shadow-subtle transition-shadow ${
        canDrag ? 'cursor-grab active:cursor-grabbing hover:shadow-soft hover:border-blue-200 dark:hover:border-blue-500/30' : 'cursor-pointer hover:border-input'
      } ${isDragging && !dragging ? 'opacity-40' : ''}`}
    >
      <span className={`absolute inset-y-1.5 left-0 w-1 rounded-r ${PRIORITY_STRIP_COLORS[ticket.priority] || 'bg-secondary'}`} aria-hidden="true" />
      <div className="pl-2">
        <div className="flex items-center gap-1.5">
          <Link
            to={ticketHref}
            state={linkState}
            draggable={false}
            onClick={onAnchorClick}
            onDoubleClick={onAnchorDoubleClick}
            className="font-mono text-[11px] font-bold text-muted-foreground hover:text-blue-600 dark:hover:text-blue-300"
          >
            {ticket.displayRef}
          </Link>
          {ticket.ticketType && <TypePill type={ticket.ticketType} />}
          {showStatusTag && (
            ticket.status === 'Resolved'
              ? <span className="rounded-full border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/15 px-1.5 py-px text-[10px] font-bold text-emerald-700 dark:text-emerald-200">Resolved</span>
              : <StatusPill status={ticket.status} size="sm" tone={statusToneFromDefs(statusDefs, ticket.status)} className="!text-[10px]" />
          )}
          {!canDrag && (
            <span
              className="ml-auto inline-flex items-center text-muted-foreground/50"
              title={ticket.origin === 'ticketpulse'
                ? 'Native ticketing is off for this workspace — status is read-only here'
                : fsEnabled === false
                  ? 'Imported from FreshService (read-only) — open it and Adopt to edit'
                  : 'FreshService-born ticket without write-back — change status in FreshService'}
            >
              <Lock className="h-3 w-3" aria-hidden="true" />
            </span>
          )}
        </div>
        <Link
          to={ticketHref}
          state={linkState}
          draggable={false}
          onClick={onAnchorClick}
          onDoubleClick={onAnchorDoubleClick}
          className="mt-1 line-clamp-2 text-[13px] font-semibold leading-snug text-foreground hover:text-blue-700 dark:hover:text-blue-200"
        >
          {ticket.subject || '(no subject)'}
        </Link>
        {/* Requester line (QA 08-07 #6) — quiet, between subject and assignee.
            QA 11-05b #2: the opened date rides on its right ("Opened Tue 20
            Oct", or "Opened 2 h ago" within a day), Pacific time. */}
        {(ticket.requester?.name || ticket.createdAt) && (
          <p className="mt-0.5 flex items-baseline gap-1.5 text-[11px] text-muted-foreground/75" data-testid="board-card-meta">
            {ticket.requester?.name && <span className="min-w-0 truncate">{ticket.requester.name}</span>}
            {ticket.createdAt && (
              <time
                dateTime={ticket.createdAt}
                title={`Opened ${formatPacificFull(ticket.createdAt)}`}
                className="ml-auto shrink-0 whitespace-nowrap tabular-nums"
                data-testid="board-card-opened"
              >
                Opened {dayOrAgo(ticket.createdAt)}
              </time>
            )}
          </p>
        )}
        <div className="mt-2 flex items-center gap-1.5">
          {ticket.assignedTech ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <PersonAvatar name={ticket.assignedTech.name} photoUrl={ticket.assignedTech.photoUrl} size="h-5 w-5" />
              <span className="truncate text-[11px] font-medium text-muted-foreground">{ticket.assignedTech.name}</span>
            </span>
          ) : (
            <span className="text-[11px] font-medium text-muted-foreground/75">Unassigned</span>
          )}
          <span className="ml-auto flex flex-none items-center gap-1.5">
            {baseStatusOf(statusDefs, ticket.status) === 'Open' && ticket.dueBy && (
              <SlaChip value={ticket.dueBy} calendarAware={slaCalendarAware} className="!px-1.5 !text-[10px]" />
            )}
            {/* QA 11-05b review: the whole word ("HIGH", "URGENT"), never a
                3-letter cut that reads as clipped; it keeps its width and the
                assignee name gives way. */}
            <span className="shrink-0 whitespace-nowrap text-[10px] font-semibold uppercase text-muted-foreground/75" title={`Priority: ${PRIORITY_LABELS[ticket.priority] || ticket.priority}`} data-testid="board-card-priority">
              {PRIORITY_LABELS[ticket.priority] || `P${ticket.priority}`}
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}

/** True when a drop needs the close confirmation (TP-born → Closed). */
export const needsCloseConfirm = (ticket, nextStatus) => (
  Boolean(ticket) && nextStatus === 'Closed' && ticket.origin === 'ticketpulse'
);

export function CloseConfirm({ ticket, onConfirm, onCancel }) {
  const confirmRef = useRef(null);
  useEffect(() => {
    confirmRef.current?.focus();
    const onKey = (e) => { if (e.key === 'Escape') onCancel(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onCancel]);
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onCancel(); }}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="board-close-title"
        aria-describedby="board-close-body"
        className="tp-card w-full max-w-sm rounded-xl p-5 shadow-soft animate-scaleIn"
        data-testid="board-close-confirm"
      >
        <h3 id="board-close-title" className="flex items-center gap-2 text-base font-semibold text-foreground">
          <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-300" aria-hidden="true" />
          Close {ticket.displayRef}?
        </h3>
        <p id="board-close-body" className="mt-2 text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{ticket.subject || '(no subject)'}</span> moves to Closed. You can undo it from the message that follows.
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="tp-focus-ring rounded-md border border-input bg-card px-3 py-1.5 text-sm font-medium text-foreground/85 hover:bg-muted"
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            className="tp-focus-ring rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90"
          >
            Close ticket
          </button>
        </div>
      </div>
    </div>
  );
}

function BoardColumn({ column, tickets, activeBucket, paginated, emptyState, total = null, note = null, loading = false, error = null, hasMore = false, loadingMore = false, onLoadMore = null, children }) {
  const { setNodeRef, isOver } = useDroppable({ id: column.key });
  const highlight = isOver && activeBucket && activeBucket !== column.key;
  // Per-column fetch (QA 10-27 #4): the header carries the column's true total.
  const count = total ?? tickets.length;
  // Refetching with cards already showing: keep them, dim after a beat.
  const dimmed = useDelayedFlag(loading && tickets.length > 0);
  return (
    <section
      ref={setNodeRef}
      aria-label={`${column.label} column`}
      aria-busy={loading || undefined}
      className={`flex min-w-[270px] flex-1 flex-col rounded-xl border bg-muted/30 transition-shadow ${
        highlight ? `ring-2 ${column.ring} border-transparent` : 'border-border'
      }`}
    >
      <header className={`flex items-center gap-2 rounded-t-xl border-b px-3 py-2 ${column.headerBg}`}>
        <column.Icon className={`h-4 w-4 ${column.accent}`} aria-hidden="true" />
        <h3 className="text-sm font-bold text-foreground">{column.label}</h3>
        {note && <span className="text-[11px] font-medium text-muted-foreground">{note}</span>}
        {/* Honest count: a board that renders ONE page of the queue says so
            instead of posing as a workspace total (QA 08-04 #16). */}
        <span
          className="ml-auto rounded-full bg-card px-2 py-0.5 text-xs font-bold tabular-nums text-muted-foreground shadow-subtle"
          title={paginated ? `${tickets.length} ${column.label} ticket${tickets.length === 1 ? '' : 's'} on this page — more may match on other pages (use the pager below)` : undefined}
          data-testid="board-column-count"
        >
          {loading ? '…' : count.toLocaleString()}
          {paginated && <span className="font-medium text-muted-foreground/75"> on page</span>}
        </span>
      </header>
      {/* Column body: guarantee a healthy stack of cards before scrolling
          (QA 07-30 — a viewport-only cap collapsed columns to ~2 cards on
          short screens), and still grow to fill tall viewports. Raised for
          the 50-card board page (QA 08-07 #12): on 1080p the columns now run
          to roughly the filter rail's Tags facet instead of stopping at a
          third of the screen. */}
      <div
        className={`settings-scrollbar flex min-h-[42rem] max-h-[max(48rem,calc(100vh-200px))] flex-col gap-2 overflow-y-auto p-2 transition-opacity duration-200 ease-out motion-off:transition-none ${dimmed ? 'opacity-60' : ''}`}
        data-refetching={dimmed ? 'true' : undefined}
      >
        {children}
        {loading && tickets.length === 0 && (
          <p className="flex items-center justify-center gap-1.5 py-6 text-xs text-muted-foreground">
            <Activity className="h-3.5 w-3.5 animate-spin motion-off:animate-none" aria-hidden="true" /> Loading…
          </p>
        )}
        {!loading && error && tickets.length === 0 && (
          <p className="py-6 text-center text-xs text-red-700 dark:text-red-300" role="alert">{error}</p>
        )}
        {!loading && !error && tickets.length === 0 && (
          emptyState || <p className="py-6 text-center text-xs text-muted-foreground/75">Nothing here — drag a card over.</p>
        )}
        {hasMore && onLoadMore && (
          <button
            type="button"
            onClick={onLoadMore}
            disabled={loadingMore}
            className="tp-focus-ring mt-1 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-semibold text-muted-foreground shadow-subtle hover:bg-muted hover:text-foreground disabled:opacity-60"
          >
            {loadingMore ? 'Loading…' : `Load more · ${(count - tickets.length).toLocaleString()} left`}
          </button>
        )}
      </div>
    </section>
  );
}

function TicketBoardInner({
  tickets, ticketingOn, onCardClick, onCardDoubleClick, onStatusDrop,
  // QA 12-18 #6: a drop onto Parked parks (the page opens the park dialog);
  // a parked card dropped onto Pending is unparked and stays Pending.
  onParkDrop = null, onUnparkDrop = null, onParkRefused = null,
  // FreshService switch: false when the workspace's FreshService is off.
  fsEnabled = true,
  paginated = false,
  statusDefs = null, // workspace status registry (queue meta) — base-aware buckets
  slaCalendarAware = false, // Phase SLA: business-hours tooltip on due chips
  // QA 10-27 #4: per-column data from useBoardColumns — { scopes, columns,
  // loadMore }. Absent → the legacy mode that buckets `tickets` (one page).
  columnData = null,
}) {
  const [activeId, setActiveId] = useState(null);
  const [pendingClose, setPendingClose] = useState(null);
  const cancelClose = useCallback(() => setPendingClose(null), []);
  // Return address for the card anchors (QA 08-07 #7) — the same state the
  // queue's openTicket sends, so Back from a new-tab-less full open works.
  const location = useLocation();
  const linkState = { from: `${location.pathname}${location.search}` };
  const sensors = useSensors(
    // 8px activation distance so plain clicks still peek/open the ticket.
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor),
  );

  const bucketFor = useMemo(() => makeBucketFor(statusDefs), [statusDefs]);

  const buckets = useMemo(() => {
    const map = { open: [], pending: [], parked: [], closed: [] };
    if (columnData) {
      // Each column's own fetch; a card is shown once, in the column of its status.
      const seen = new Set();
      for (const key of Object.keys(map)) {
        for (const t of columnData.columns?.[key]?.items || []) {
          if (seen.has(t.id)) continue;
          seen.add(t.id);
          map[key].push(t);
        }
      }
      return map;
    }
    for (const t of tickets) {
      const bucket = bucketFor(t.status);
      if (bucket) map[bucket].push(t);
    }
    return map;
  }, [tickets, bucketFor, columnData]);

  const scopeByKey = useMemo(() => new Map((columnData?.scopes || []).map((s) => [s.key, s])), [columnData]);
  // Columns follow the status filter (QA 10-27 #4, QA 12-18 #6): only the
  // columns whose statuses are in the filter, in registry order, empty ones
  // included. Nothing stands in for a status the filter leaves out. The
  // legacy one-page mode keeps its three status columns.
  const shownColumns = useMemo(() => (columnData
    ? BOARD_COLUMNS
      .filter((c) => scopeByKey.get(c.key)?.inScope)
      .map((c) => ({ ...c, label: scopeByKey.get(c.key)?.label || c.label }))
    : BOARD_COLUMNS.filter((c) => c.key !== 'parked')), [columnData, scopeByKey]);
  const parkedShown = shownColumns.some((c) => c.key === 'parked');

  const byId = useMemo(
    () => new Map([...buckets.open, ...buckets.pending, ...buckets.parked, ...buckets.closed, ...(columnData ? [] : tickets)].map((t) => [String(t.id), t])),
    [buckets, tickets, columnData],
  );
  // Crash guard (QA 08-07 #10): a live-refetch can remove the dragged ticket
  // mid-drag, leaving activeId pointing at nothing. `?? null` keeps the drag
  // overlay's ternary safe, and the effect below cancels the phantom drag so
  // dnd-kit isn't left mid-gesture on an unmounted draggable.
  const activeTicket = activeId ? (byId.get(activeId) ?? null) : null;
  const activeBucket = activeTicket ? boardBucketOf(activeTicket, statusDefs, { parkedColumn: parkedShown }) : null;

  useEffect(() => {
    if (activeId && !byId.has(activeId)) setActiveId(null);
  }, [activeId, byId]);

  const handleDragEnd = ({ active, over }) => {
    setActiveId(null);
    if (!over) return;
    const ticket = byId.get(String(active.id));
    const plan = planBoardDrop(ticket, over.id, statusDefs, { parkedColumn: parkedShown });
    if (!plan) return;
    if (plan.kind === 'park') { onParkDrop?.(ticket); return; }
    if (plan.kind === 'park_refused') { onParkRefused?.(ticket); return; }
    if (plan.kind === 'unpark') { onUnparkDrop?.(ticket, { reopen: plan.reopen === true }); return; }
    // A Closed column scoped to Resolved only resolves instead (QA 10-27 #4).
    const nextStatus = scopeByKey.get(String(over.id))?.dropStatus || plan.status;
    if (needsCloseConfirm(ticket, nextStatus)) { setPendingClose(ticket); return; }
    onStatusDrop?.(ticket, nextStatus);
  };

  return (
    <DndContext
      sensors={sensors}
      onDragStart={({ active }) => setActiveId(String(active.id))}
      onDragCancel={() => setActiveId(null)}
      onDragEnd={handleDragEnd}
    >
      <div className="flex gap-3 overflow-x-auto pb-2" role="list" aria-label="Ticket board">
        {shownColumns.length === 0 && (
          <p className="w-full rounded-xl border border-border bg-card px-4 py-10 text-center text-sm text-muted-foreground">
            The board shows Open, Pending, Parked and Closed work, and this view has none of those. Switch to the list to see it.
          </p>
        )}
        {shownColumns.map((column) => {
          const data = columnData?.columns?.[column.key];
          const scope = scopeByKey.get(column.key);
          return (
            <BoardColumn
              key={column.key}
              column={column}
              tickets={buckets[column.key]}
              activeBucket={activeBucket}
              paginated={columnData ? false : paginated}
              total={columnData ? (scope?.inScope ? (data?.total ?? 0) : 0) : null}
              note={scope?.note || null}
              loading={Boolean(data?.loading)}
              error={data?.error || null}
              hasMore={Boolean(data && !data.loading && data.items.length < data.total)}
              loadingMore={Boolean(data?.loadingMore)}
              onLoadMore={columnData ? () => columnData.loadMore(column.key) : null}
              emptyState={column.key === 'parked' ? (
                <p className="py-6 text-center text-xs text-muted-foreground/75">Nothing parked. Drag a card here to park it.</p>
              ) : null}
            >
              {buckets[column.key].map((ticket) => (
                <BoardCard
                  key={ticket.id}
                  ticket={ticket}
                  statusDefs={statusDefs}
                  canDrag={canDragTicket(ticket, ticketingOn, fsEnabled)}
                  fsEnabled={fsEnabled}
                  linkState={linkState}
                  onClick={onCardClick}
                  onDoubleClick={onCardDoubleClick}
                  slaCalendarAware={slaCalendarAware}
                />
              ))}
            </BoardColumn>
          );
        })}
      </div>
      <DragOverlay dropAnimation={null}>
        {activeTicket ? (
          <div className="w-[260px] rotate-2 opacity-95">
            <BoardCard ticket={activeTicket} statusDefs={statusDefs} canDrag dragging linkState={linkState} slaCalendarAware={slaCalendarAware} />
          </div>
        ) : null}
      </DragOverlay>
      {pendingClose && (
        <CloseConfirm
          ticket={pendingClose}
          onCancel={cancelClose}
          onConfirm={() => { const ticket = pendingClose; setPendingClose(null); onStatusDrop?.(ticket, 'Closed'); }}
        />
      )}
    </DndContext>
  );
}

// Public export wraps the board in its own error boundary (second boundary
// per the Phase 2 plan): if the dnd tree still finds a way to throw, only the
// board area falls back — the queue chrome, filters, and header stay alive.
export default function TicketBoard(props) {
  return (
    <ErrorBoundary variant="inline" label="ticket board">
      <TicketBoardInner {...props} />
    </ErrorBoundary>
  );
}
