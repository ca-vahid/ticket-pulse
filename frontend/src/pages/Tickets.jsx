import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { motion } from 'motion/react';
import {
  Activity, AlertCircle, ArrowDownWideNarrow, ArrowUpNarrowWide,
  ChevronDown, ChevronLeft, ChevronRight, ChevronUp, ChevronsLeft, ChevronsRight, Inbox,
  AlignJustify, CheckCheck, Columns3, Hand, ListChecks, ListFilter, Loader2, MailQuestion, Plus, Rows4, Settings2, ShieldCheck, Sparkles, UserRound, X,
  Focus as FocusIcon,
} from 'lucide-react';
import { HolidayEmpty } from '../holiday/HolidayBanner';
import AppHeader from '../components/AppHeader';
import MobileTabBar from '../components/nav/MobileTabBar';
import TicketPreview from '../components/tickets/TicketPreview';
import ScheduledTicketsPanel from '../components/tickets/ScheduledTicketsPanel';
import GroupedTicketsPanel from '../components/tickets/GroupedTicketsPanel';
import TicketFilterRail, { ActiveFilterBar } from '../components/tickets/TicketFilterRail';
import CreatedWindowControl from '../components/tickets/CreatedWindowControl';
import { WINDOW_PREF_KEY, isWindowKey, readStoredWindow, resolveCreatedWindow, storeWindow, windowChoice } from '../components/tickets/createdWindow';
import TicketSearchBox, { directRef, viewAllSearch } from '../components/tickets/TicketSearchBox';
import { searchPageHref } from '../components/search/searchItems';
import { listSearchText } from '../components/tickets/listSearch';
import CombinedIntoMark from '../components/tickets/CombinedIntoMark';
import MentionMark from '../components/tickets/MentionMark';
import StickyScrollbar from '../components/tickets/StickyScrollbar';
import QueueSideScroll from '../components/tickets/QueueSideScroll';
import TicketBoard from '../components/tickets/TicketBoard';
import { boardColumnScopes, useBoardColumns } from '../components/tickets/boardColumns';
import MobileAssignSheet from '../components/tickets/MobileAssignSheet';
import HandOverDialog from '../components/tickets/HandOverDialog';
import { handOverHidesOtherTeams, pickerHandOverTeamsFrom, ticketMayHandOver } from '../utils/handOver';
import { mayTakeTicket } from '../utils/assignToMe';
import { OverridePromptToast, useOverridePrompt } from '../components/tickets/OverridePrompt';
import { queueSearchToKeep, readQueueScroll, recallQueueScroll, recallQueueView, rememberQueueScroll, rememberQueueView, restoredQueueSearch } from '../utils/queueMemory';
import { initialPull, stepPull, touchPull } from '../utils/pullToReveal';
import { rememberTicketList } from '../utils/lastTicketList';
import { useDepartmentMap } from '../utils/requesterDepartment';
import AiAssignModal from '../components/tickets/AiAssignModal';
import BulkActionBar from '../components/tickets/BulkActionBar';
import BulkDeleteDialog from '../components/tickets/BulkDeleteDialog';
import HandBackReasonDialog from '../components/tickets/HandBackReasonDialog';
import AwayAssignConfirm from '../components/tickets/AwayAssignConfirm';
import BulkSelectionPanel from '../components/tickets/BulkSelectionPanel';
import MergeTicketsModal from '../components/tickets/MergeTicketsModal';
import { mergeSurvivorBlockedReason } from '../components/tickets/mergeRules';
import LiveUpdatePill from '../components/tickets/LiveUpdatePill';
import PhoneSwipeRow from '../components/tickets/PhoneSwipeRow';
import PullToRefresh from '../components/common/PullToRefresh';
import StatusPicker from '../components/tickets/StatusPicker';
import FsSyncConfirm from '../components/tickets/FsSyncConfirm';
import {
  ApprovalMark, ExternalChip, FeaturedFieldChip, PersonAvatar, PriorityDot, SlaChip, SolutionMark, StateChip, StatusPill, TagChip, TypePill,
  PRIORITY_LABELS, PRIORITY_STRIP_COLORS, ticketCategoryLabels, timeAgo,
} from '../components/tickets/ticketUi';
import ParkDialog, { ParkedMark } from '../components/tickets/ParkControls';
import { familyErrorMessage } from '../components/tickets/FamilyParentConfirm';
import { baseStatusOf, isTerminalStatus, statusDefsFromMeta, statusNamesForBase, statusToneFromDefs, PARKED_STATUS, withParkedDefault } from '../components/tickets/statusDefs';
import {
  BypassBadge, CELL, ColumnResizeHandle, DEFAULT_COLUMN_KEYS, FOCUS_COLUMN_KEYS, FOCUS_TRACKS, InlinePriorityPicker, QUEUE_COLUMNS, QueueColumnsMenu,
  buildQueueGridMinWidth, buildQueueGridTemplate, isModifiedClick, normalizeColumnKeys, useColumnWidths, OccurrenceMark,
} from '../components/tickets/queueColumns';
import { QUEUE_CARD_REGISTRY, cardSearch, normalizeQueueCards } from '../components/tickets/queueCards';
import { ticketsAPI } from '../services/api';
import FilterReliefNotice from '../components/tickets/FilterReliefNotice';
import { groupMoveFor } from '../components/tickets/assigneeGroupMove';
import { useAuth } from '../contexts/AuthContext';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { applyWidth, useLayoutWidth } from '../contexts/LayoutContext';
import { useWorkspaceRole } from '../components/nav/navDestinations';
import { useSSE } from '../hooks/useSSE';
import useMediaQuery from '../hooks/useMediaQuery';
import { useDelayedFlag } from '../hooks/useDelayedFlag';
import { isNoReasonCode } from '../utils/handBack';

// Status vocabulary comes from the workspace registry in the queue meta
// (Phase 8b, statusDefs.js) — canonical 4 until meta loads.
// Rows per page (Vahid, 17 Oct 2026): a personal choice, remembered (local
// mirror + the queue.pageSize preference). The list route allows up to 200.
const PAGE_SIZE_CHOICES = [25, 50, 100, 200];
const DEFAULT_PAGE_SIZE = 25;
// The rail's facet counts (QA 09-18 #2) and how long they stay good through
// live refreshes before the next refresh asks again (perf Phase 1).
const LIST_FACETS = 'source,parked,status,priority';
const FACETS_MAX_AGE_MS = 60_000;
const KBD = 'font-mono border border-border rounded px-1 bg-card';
// Bulk delete cap (2 Oct 2026) — matches the server's /tickets/bulk-delete cap.
const BULK_DELETE_MAX = 25;

// Desktop-sized window: the Tickets page becomes a fixed working area.
const DOCKED_QUERY = '(min-width: 1024px) and (min-height: 600px)';
// QA 10-21 #3: the six quick filter cards, or one slim line of counts. A
// personal choice (local mirror + the queue.cards preference); before anyone
// chooses, phones get the line and wider screens the cards.
const PHONE_QUERY = '(max-width: 639px)';
const CARDS_CHOICES = ['cards', 'line'];

// Folds its child away (height and fade together, both ways) while `folded`;
// a no-op off the docked layout. `padded` leaves space for the cards' shadows
// and their hover gear, which sit just outside the cards.
function Fold({ on, folded, padded = false, children }) {
  if (!on) return children;
  return (
    <div className={`tp-fold${padded ? ' tp-fold--padded' : ''}`} data-folded={folded ? 'true' : 'false'} aria-hidden={folded || undefined} inert={folded ? '' : undefined}>
      <div>{children}</div>
    </div>
  );
}

const SORT_OPTIONS = [
  { value: 'updatedAt', label: 'Last activity' },
  { value: 'createdAt', label: 'Created date' },
  { value: 'priority', label: 'Priority' },
  { value: 'status', label: 'Status' },
  { value: 'dueBy', label: 'Due date' },
  { value: 'subject', label: 'Subject' },
  { value: 'requester', label: 'Requester' },
  // Optional-column sorts (Phase QC) — nulls-last on the backend, like dueBy.
  { value: 'source', label: 'Source' },
  // tickets.department is FreshService's department = the office city (QA 11-24 #1).
  { value: 'department', label: 'City' },
  // Parked view: soonest wake first.
  { value: 'parkedUntil', label: 'Wake date (parked)' },
  // Alert / rule-tuning tickets (Simorgh Phase C): noisiest first.
  { value: 'occurrences', label: 'Most occurrences' },
];
// Fields whose FIRST click sorts ascending — status asc walks the lifecycle
// Open-first (QA 08-04 #14a) and due asc puts the soonest deadline on top;
// categorical columns (source/department) read A→Z. Desc-first only makes
// sense for recency/priority fields.
const ASC_FIRST_SORTS = new Set(['status', 'dueBy', 'source', 'department', 'parkedUntil']);

// KPI stat cards (mockup: colored icon tile + large number + label). Clicking a
// card applies that segment. WHICH six cards render is an admin choice per
// workspace (Mega 08-23 Phase FC): meta.queueCards → the queueCards.js
// registry (labels/icons/tile tokens/count keys), defaulting to the classic
// six until configured.

// One row layout for the list (Compact, and Dense on the same grid). No REF
// column — the number lives small under the subject. The Type (INC/REQ) tag
// folds into the title line, so its column is gone and that width flows into
// the subject. (Roomy, the two-line layout, was removed 17 Oct 2026.)
//
// Tablet band (QA 08-04 #5/#6): below xl the fixed tracks used to claim 644px
// before the subject saw a single pixel — on an iPad (768 portrait, or 1024
// landscape where the docked filter rail eats ~300px) the subject collapsed
// and the type/External pills crashed into the category column. md→xl runs a
// narrower 6-track template: assignee 210→120, status 116→90, category min
// 150→120, and the Updated column is dropped (its time folds into the meta
// line). The cutoff is xl, not lg, because iPad landscape (1024) IS lg and
// shows the rail — the wide template only fits once the viewport clears it.
//
// Per-user columns (Mega 08-23 Phase QC): the xl+ template is COMPUTED from
// the user's chosen columns (queueColumns.jsx registry) and rides the
// `--tp-q-grid` CSS variable set once on the list card. Headers and rows read
// the SAME variable and place their cells with the same computed
// `--tp-q-col` indexes, so the old header/row alignment invariant now holds
// by construction. Below xl the hardcoded 6-track "essentials" templates
// stay exactly as they were — custom columns are an xl+ feature (the tablet
// band has no width budget, 08-04 sweep) and mobile cards are untouched.
const GRID_COMPACT = 'grid md:grid-cols-[6px_minmax(0,2.4fr)_minmax(100px,0.8fr)_118px_96px_84px] qx:[grid-template-columns:var(--tp-q-grid)] items-center';
// The list card is wide enough for the column layout below 1280px (QA 10-07 #1).
const QUEUE_WIDE_CARD_PX = 720;

function pageWindow(current, total) {
  const pages = new Set([1, total]);
  for (let p = current - 2; p <= current + 2; p++) if (p >= 1 && p <= total) pages.add(p);
  const sorted = [...pages].sort((a, b) => a - b);
  const out = [];
  let prev = 0;
  for (const p of sorted) {
    if (p - prev > 1) out.push('…');
    out.push(p);
    prev = p;
  }
  return out;
}

/**
 * Pagination built for thousands of tickets: labeled Prev/Next, first/last
 * jumps, a numbered window, and a type-a-page-number input. `compact` is the
 * top-of-list variant (no number row).
 */
function Pagination({ page, totalPages, total, pageSize, onPage, compact = false, onPageSize = null, hints = false }) {
  const [jump, setJump] = useState('');
  const go = (p) => onPage(Math.min(totalPages, Math.max(1, p)));
  const commitJump = () => {
    const n = Number(jump);
    if (Number.isInteger(n) && n >= 1) go(n);
    setJump('');
  };
  const navBtn = 'tp-focus-ring inline-flex items-center gap-0.5 px-2 py-1.5 text-xs font-semibold rounded-lg border border-border bg-card text-muted-foreground hover:border-blue-300 dark:hover:border-blue-500/40 hover:text-blue-700 dark:hover:text-blue-200 disabled:opacity-35 disabled:hover:border-border disabled:hover:text-muted-foreground transition-colors';
  const rangeText = total === 0
    ? '0 tickets'
    : `${((page - 1) * pageSize + 1).toLocaleString()}–${Math.min(page * pageSize, total).toLocaleString()} of ${total.toLocaleString()}`;

  const jumpBox = (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground/75">
      Page
      <input
        type="number"
        min={1}
        max={totalPages}
        value={jump}
        onChange={(e) => setJump(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter') commitJump(); }}
        onBlur={() => jump && commitJump()}
        placeholder={String(page)}
        aria-label="Jump to page"
        className="tp-focus-ring w-14 text-center text-xs bg-card border border-border rounded-lg px-1 py-1.5 text-foreground/85 placeholder:text-muted-foreground/50 [appearance:textfield] [&::-webkit-outer-spin-button]:appearance-none [&::-webkit-inner-spin-button]:appearance-none"
      />
      of {totalPages.toLocaleString()}
    </span>
  );

  return (
    <div className={`flex flex-wrap items-center gap-2 ${compact ? '' : 'justify-between'}`}>
      <span className="inline-flex items-center gap-3 text-xs text-muted-foreground whitespace-nowrap">
        {rangeText}
        {onPageSize && (
          <label className="inline-flex items-center gap-1 text-muted-foreground/75">
            Show
            <select
              value={pageSize}
              onChange={(e) => onPageSize(Number(e.target.value))}
              aria-label="Tickets per page"
              data-testid="page-size"
              className="tp-focus-ring h-7 rounded-lg border border-border bg-card pl-1.5 pr-6 text-xs font-semibold text-foreground/85"
            >
              {PAGE_SIZE_CHOICES.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
            per page
          </label>
        )}
      </span>
      <div className="flex items-center gap-1">
        <button onClick={() => go(1)} disabled={page <= 1} aria-label="First page" title="First page" className={navBtn}>
          <ChevronsLeft className="w-4 h-4" aria-hidden="true" />
        </button>
        <button onClick={() => go(page - 1)} disabled={page <= 1} aria-label="Previous page" className={`${navBtn} pl-1.5`}>
          <ChevronLeft className="w-4 h-4" aria-hidden="true" />
          Prev
        </button>
        {!compact && pageWindow(page, totalPages).map((p, i) => (typeof p === 'number' ? (
          <button
            key={p}
            onClick={() => go(p)}
            aria-current={p === page ? 'page' : undefined}
            className={`tp-focus-ring min-w-[34px] px-2 py-1.5 text-xs font-semibold rounded-lg border transition-colors ${p === page ? '' : 'max-sm:hidden'} ${
              p === page ? 'bg-blue-600 text-white border-blue-600 shadow-subtle' : 'bg-card text-muted-foreground border-border hover:border-blue-300 dark:hover:border-blue-500/40 hover:text-blue-700 dark:hover:text-blue-200'
            }`}
          >
            {p.toLocaleString()}
          </button>
        ) : (
          <span key={`gap-${i}`} className="px-0.5 text-xs text-muted-foreground/75 max-sm:hidden" aria-hidden="true">…</span>
        )))}
        <button onClick={() => go(page + 1)} disabled={page >= totalPages} aria-label="Next page" className={`${navBtn} pr-1.5`}>
          Next
          <ChevronRight className="w-4 h-4" aria-hidden="true" />
        </button>
        <button onClick={() => go(totalPages)} disabled={page >= totalPages} aria-label="Last page" title="Last page" className={navBtn}>
          <ChevronsRight className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>
      <span className="inline-flex items-center gap-4">
        {/* Keyboard hint (gap plan 2 P4.2), in the pager row since 17 Oct 2026 —
            wide desktops only; keys are pointless on touch. */}
        {hints && (
          <span className="hidden 2xl:inline-flex items-center gap-3 text-[10px] text-muted-foreground/75" data-testid="kbd-hints">
            <span><kbd className={KBD}>j</kbd>/<kbd className={KBD}>k</kbd> move</span>
            <span><kbd className={KBD}>↵</kbd> open</span>
            <span><kbd className={KBD}>x</kbd> select</span>
            <span><kbd className={KBD}>Ctrl K</kbd> commands</span>
          </span>
        )}
        {jumpBox}
      </span>
    </div>
  );
}

export default function Tickets() {
  const navigate = useNavigate();
  const location = useLocation();
  // QA 11-24 #1: the Department column reads the job-class table; re-render
  // once the admin override (if any) has loaded.
  useDepartmentMap();
  // Return address so /tickets/:id's Back control comes back to this exact
  // queue view (filters, page, view — everything in the query string).
  const openTicket = useCallback((id) => navigate(`/tickets/${id}`, {
    state: { from: `${location.pathname}${location.search}` },
  }), [navigate, location.pathname, location.search]);
  // Row anchors (QA 08-07 #7) carry the same return address openTicket sends,
  // so a full-page open via anchor keeps the Back control working.
  const linkState = { from: `${location.pathname}${location.search}` };
  const { user } = useAuth();
  const { width: layoutWidth } = useLayoutWidth();
  const { currentWorkspace } = useWorkspace();
  // AI assignment/review ACTIONS are a reviewer/admin capability — decide/
  // latest-run endpoints are reviewer-gated server-side, so agents/viewers
  // must not get clickable affordances (they'd just 403).
  const wsRole = useWorkspaceRole();
  const canReview = wsRole === 'admin' || wsRole === 'reviewer';
  // Read/act split (QA 08-19 #2): every signed-in member may SEE the pending
  // AI suggestion (the backend already sends the `ai` block to everyone; it's
  // a routing hint, not a people metric) — but for non-reviewers the chip
  // renders read-only: a span, never a button, nothing that can fire a
  // reviewer-gated API.
  const [searchParams, setSearchParams] = useSearchParams();
  // FR 09-09: what the active filters are hiding, asked for only when the page
  // has something useful to offer (nothing found, or a text search running).
  const [relief, setRelief] = useState(null);

  const [meta, setMeta] = useState(null);
  // Per-view facet counts from the list response (QA 09-18 #2); null = use meta's workspace-wide counts.
  const [facets, setFacets] = useState(null);
  // QA 09-15 #1: a workspace can keep AI suggestions to reviewers/admins
  // (meta.aiSuggestionsForBasic). The API already withholds the `ai` block for
  // Standard, read-only and basic-access actors when the switch is off; this keeps the
  // row on the plain "Unassigned" path even if a stale block is around.
  const canSeeAi = Boolean(user) && (canReview || meta?.aiSuggestionsForBasic !== false);
  // Read inside the stable SSE callback (onTicketChange), which must not re-subscribe.
  const canSeeAiRef = useRef(canSeeAi);
  useEffect(() => { canSeeAiRef.current = canSeeAi; }, [canSeeAi]);
  // QA 12-08 #5: the live chip's stage label ("matching skills · step 3") is
  // a pipeline stage — shown to reviewers and admins, and below them only
  // where the workspace shares stages (level 3). Levels 1–2 see a neutral
  // "AI working…". The SSE ping is one workspace-wide broadcast (one message,
  // one replay buffer for every viewer), so the level is honoured here, on the
  // client that already knows it from meta.
  const showAiStages = canReview || Number(meta?.aiVisibility?.level ?? 0) >= 3 || meta?.aiVisibility?.full === true;
  const showAiStagesRef = useRef(showAiStages);
  useEffect(() => { showAiStagesRef.current = showAiStages; }, [showAiStages]);
  const [metaError, setMetaError] = useState(null);
  const [stats, setStats] = useState(null);
  // Unmatched replies (Phase RL, RL-4): held inbound mail waiting for a
  // human. Staff-only endpoint — a 403 (viewer) simply hides the pill.
  const [heldCount, setHeldCount] = useState(0);
  const [triageOn, setTriageOn] = useState(false);
  useEffect(() => {
    let alive = true;
    Promise.resolve()
      .then(() => ticketsAPI.listHeldMessages('held'))
      .then((res) => {
        if (!alive) return;
        setHeldCount(res?.meta?.heldCount ?? (res?.data || []).length);
        // With Mail triage in Shadow or On the page is worth opening at zero too (Done, Undo, Log).
        setTriageOn(Boolean(res?.meta?.triageMode) && res.meta.triageMode !== 'off');
      })
      .catch(() => { if (alive) { setHeldCount(0); setTriageOn(false); } });
    return () => { alive = false; };
  }, []);
  const [tickets, setTickets] = useState([]);
  const [total, setTotal] = useState(0);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  // Sorting must not blank the page (5 Nov 2026, QA): a refetch with rows
  // already showing keeps them (dimmed after a beat, aria-busy, a small
  // spinner by the column headings) and swaps the new rows in place. The full
  // spinner card is only for "nothing to show yet": the first load, or a
  // previous result that was empty or an error.
  const loadingBlank = isLoading && (tickets.length === 0 || Boolean(loadError));
  const refetching = isLoading && !loadingBlank;
  const refetchDimmed = useDelayedFlag(refetching, 150);
  const [mobileFilters, setMobileFilters] = useState(false);
  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const sortMenuRef = useRef(null);
  useEffect(() => {
    if (!sortMenuOpen) return undefined;
    const onDoc = (e) => { if (sortMenuRef.current && !sortMenuRef.current.contains(e.target)) setSortMenuOpen(false); };
    const onKey = (e) => { if (e.key === 'Escape') setSortMenuOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onKey); };
  }, [sortMenuOpen]);

  // ---- URL-persisted list state (shareable, refresh/back-proof) ----
  const page = Math.max(1, Number(searchParams.get('page')) || 1);
  // Workspace status registry (Phase 8b): meta.statuses drives the filterable
  // vocabulary, the default Open+Pending-BASE scope, and pill colors. Falls
  // back to the canonical 4 until meta loads.
  const statusDefs = useMemo(() => statusDefsFromMeta(meta), [meta]);
  const statusFilterNames = useMemo(() => statusDefs.map((d) => d.name), [statusDefs]);
  // QA 09-22 #4: nothing is pre-selected — the page opens on every status
  // (Deleted/Spam stay out server-side). `openStatuses` is the Open/Pending
  // scope the "Show it" widen still reasons about.
  const openStatuses = useMemo(() => statusNamesForBase(statusDefs, ['Open', 'Pending']), [statusDefs]);
  // QA 09-23 #4: the workspace's default status filter (Settings → Ticket Ops);
  // empty = every status. The URL always wins (?status=any shows everything).
  const defaultStatuses = useMemo(() => withParkedDefault(Array.isArray(meta?.defaultStatuses) ? meta.defaultStatuses : [], statusDefs), [meta?.defaultStatuses, statusDefs]);
  const metaStatusesLoaded = (meta?.statuses?.length || 0) > 0;
  // Keyed on the raw ?status VALUE, not the searchParams object — the object
  // changes identity on every unrelated URL write (?peek= open/close, page),
  // and a fresh `statuses` array identity cascades into queryParams → loud
  // refetch + state clears. Value-keying kills that churn (QA 08-07 #10).
  const statusesRaw = searchParams.get('status');
  const statuses = useMemo(() => {
    if (statusesRaw === 'any') return [];
    if (!statusesRaw) return defaultStatuses;
    // Drop names the workspace doesn't define — but only once meta has
    // loaded; before that, custom names in a shared URL must pass through
    // untouched instead of being silently dropped on first paint.
    return statusesRaw.split(',').filter((s) => s === PARKED_STATUS || (metaStatusesLoaded ? statusFilterNames.includes(s) : Boolean(s)));
  }, [statusesRaw, metaStatusesLoaded, statusFilterNames, defaultStatuses]);
  const assignee = searchParams.get('assignee') || '';
  const priority = searchParams.get('priority') || '';
  const origin = searchParams.get('origin') || '';
  const segment = searchParams.get('segment') || 'all';
  const sort = searchParams.get('sort') || 'createdAt';
  const dir = searchParams.get('dir') || 'desc';
  const urlSearch = searchParams.get('q') || '';
  const previewId = Number(searchParams.get('peek')) || null;
  const type = searchParams.get('type') || '';
  const category = searchParams.get('category') || '';
  const subcategory = searchParams.get('subcategory') || '';
  const group = searchParams.get('group') || '';
  const source = searchParams.get('source') || '';
  const createdFrom = searchParams.get('createdFrom') || '';
  const createdTo = searchParams.get('createdTo') || '';
  // Resolved date (5 Nov 2026): ?resolvedFrom/?resolvedTo, e.g. the daily brief's "resolved in the last 7 days" link.
  const resolvedFrom = searchParams.get('resolvedFrom') || '';
  const resolvedTo = searchParams.get('resolvedTo') || '';
  const due = searchParams.get('due') || '';
  const noise = searchParams.get('noise') || '';
  const solution = searchParams.get('solution') || '';
  // Re-opened view (QA 09-25 #1): ?reopened=1
  const reopenedFilter = searchParams.get('reopened') || '';
  // Mentions view (29 Oct 2026): ?mentioned=me; the server knows who "me" is.
  const mentionedFilter = searchParams.get('mentioned') === 'me' ? 'me' : '';
  // MEGA 11-14 Part H: the Mentions filter's period (30 default | 90 | any) and "not opened yet".
  const mentionedSince = mentionedFilter && ['90', 'any'].includes(searchParams.get('mentionedSince')) ? searchParams.get('mentionedSince') : '';
  const mentionedUnseen = mentionedFilter && searchParams.get('mentionedUnseen') === '1' ? '1' : '';
  // Parked filter (plans/PARKED_BUILD_PLAN.md): any|none|until_date|waiting_on|eta|waking7
  const parkedFilter = searchParams.get('parked') || '';
  // "Auto-help waiting" view: ?parkKind=auto_help (active auto_help parks).
  const parkKindFilter = searchParams.get('parkKind') || '';
  const tag = searchParams.get('tag') || '';
  const tagMode = searchParams.get('tagMode') || '';
  const impactFilter = searchParams.get('impact') || '';
  const urgencyFilter = searchParams.get('urgency') || '';
  const view = searchParams.get('view') || '';
  // Scheduled and Grouped are panels of their own: the queue and its banners stand aside.
  const panelView = view === 'scheduled' || view === 'grouped';
  const aiState = searchParams.get('aiState') || '';
  const approval = searchParams.get('approval') || '';
  const approvalCategory = searchParams.get('approvalCategory') || '';
  // One requester id or a comma list (QA 10-27 #5); ?requesterName= only seeds the chip's name.
  const requesterId = searchParams.get('requesterId') || '';
  // Custom-field filters (Phase 2): the dynamic cf_* param family forwards to
  // the API verbatim. Serialized so unrelated URL churn (peek, page) doesn't
  // recompute queryParams and refetch the list.
  const cfSerialized = useMemo(() => {
    const pairs = [];
    for (const [k, v] of searchParams.entries()) if (k.startsWith('cf_') && v) pairs.push([k, v]);
    return JSON.stringify(pairs);
  }, [searchParams]);

  const [search, setSearch] = useState(urlSearch);
  const [debouncedSearch, setDebouncedSearch] = useState(urlSearch);

  const setParams = useCallback((patch, { resetPage = true } = {}) => {
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === undefined || v === '' || v === 'all') next.delete(k);
        else next.set(k, String(v));
      }
      if (resetPage) next.delete('page');
      return next;
    }, { replace: true });
  }, [setSearchParams]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(search.trim());
      if ((searchParams.get('q') || '') !== search.trim()) setParams({ q: search.trim() });
    }, 300);
    return () => clearTimeout(timer);
  }, [search]); // eslint-disable-line react-hooks/exhaustive-deps

  // The rail's "Clear all" (or a canned view) drops ?q= — mirror it into the box.
  useEffect(() => {
    setSearch((current) => (current.trim() === urlSearch ? current : urlSearch));
  }, [urlSearch]);

  const workspaceId = currentWorkspace?.id;

  // Date window (QA 10-16 #7): 7d / 30d / 90d / All on the toolbar and in the
  // rail. The person's pick is their default (local mirror paints first, the
  // server preference wins on load); ?created= overrides it for one view.
  const createdToken = searchParams.get('created') || '';
  const [windowPref, setWindowPref] = useState(readStoredWindow);
  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => ticketsAPI.getQueuePreference(WINDOW_PREF_KEY))
      .then((res) => {
        const value = res?.data?.value;
        if (cancelled || !isWindowKey(value)) return;
        setWindowPref(value);
        storeWindow(value);
      })
      .catch(() => { /* offline/legacy backend — the mirror already painted */ });
    return () => { cancelled = true; };
  }, [workspaceId]);
  const createdWin = useMemo(() => resolveCreatedWindow({
    token: createdToken, pref: windowPref, createdFrom, createdTo, segment, q: debouncedSearch,
  }), [createdToken, windowPref, createdFrom, createdTo, segment, debouncedSearch]);
  // Picking a window makes it the default and drops one-off dates/tokens.
  const pickCreatedWindow = useCallback((key) => {
    if (!isWindowKey(key)) return;
    setWindowPref(key);
    storeWindow(key);
    Promise.resolve()
      .then(() => ticketsAPI.setQueuePreference(WINDOW_PREF_KEY, key))
      .catch(() => { /* local mirror still applies */ });
    setParams({ created: null, createdFrom: null, createdTo: null });
  }, [setParams]);

  // Sticky filters (14 Oct 2026): arriving on a bare /tickets (Back from a ticket
  // reached by stepping or a related link, the nav rail) restores this
  // workspace's last view; every change after that is remembered, "Clear all"
  // included. Only the first look at a workspace's queue restores.
  const restoredForWsRef = useRef(null);
  useEffect(() => {
    if (!workspaceId) return;
    if (restoredForWsRef.current !== workspaceId) {
      restoredForWsRef.current = workspaceId;
      const saved = !queueSearchToKeep(location.search) ? recallQueueView(workspaceId) : '';
      if (saved) {
        // The saved filters come back; a ?peek= in the link stays.
        navigate({ pathname: location.pathname, search: restoredQueueSearch(saved, location.search) }, { replace: true });
        return;
      }
    }
    rememberQueueView(workspaceId, location.search);
    rememberTicketList(workspaceId, `${location.pathname}${location.search}`); // this tab's list, for the ticket page's Close/Back (QA 11-05 #4)
  }, [workspaceId, location.pathname, location.search]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    let cancelled = false;
    let retryTimer = null;
    // One retry after 2 s before the page shows the error (a blip on a busy
    // pool should not leave the queue without its vocabulary).
    const fetchMeta = (retry) => ticketsAPI.meta()
      .then((res) => { if (!cancelled) { setMeta(res.data); setMetaError(null); } })
      .catch((err) => {
        if (cancelled) return;
        if (retry) retryTimer = setTimeout(() => fetchMeta(false), 2000);
        else setMetaError(err.response?.data?.message || err.message);
      });
    fetchMeta(true);
    return () => { cancelled = true; if (retryTimer) clearTimeout(retryTimer); };
  }, [workspaceId]);

  // Stat cards count in the list's date window (QA 10-16 #7). Read through a
  // ref so fetchStats keeps one identity (the SSE handlers hold it).
  const statsWindowRef = useRef(createdWin.statsKey);
  statsWindowRef.current = createdWin.statsKey;
  const fetchStats = useCallback(() => {
    ticketsAPI.stats(statsWindowRef.current).then((res) => setStats(res.data)).catch(() => {});
  }, []);
  useEffect(() => { fetchStats(); }, [fetchStats, workspaceId, createdWin.statsKey]);

  // Featured custom field (Phase 2): the one workspace definition flagged
  // isFeatured renders as a quiet chip on rows that carry a value.
  const [featuredDef, setFeaturedDef] = useState(null);
  useEffect(() => {
    let cancelled = false;
    Promise.resolve()
      .then(() => ticketsAPI.customFieldDefinitions())
      .then((res) => { if (!cancelled) setFeaturedDef((res?.data || []).find((d) => d.isFeatured) || null); })
      .catch(() => { if (!cancelled) setFeaturedDef(null); });
    return () => { cancelled = true; };
  }, [workspaceId]);

  // Row layout — the two ends of the old density spectrum plus the drag-drop
  // Board (QA 07-27 #3). Persisted; migrates the old 3-way density value.
  // KEEP DECLARED BEFORE queryParams: a hook below reading boardMode before
  // this declaration is a temporal-dead-zone crash in the production bundle
  // ("Cannot access 'Vt' before initialization" — the /tickets page rendered
  // blank until this moved up. QA 07-28 hotfix; guarded by the smoke test).
  const [layout, setLayout] = useState(() => {
    try {
      const v = localStorage.getItem('tp_ticket_layout');
      // Roomy was retired 17 Oct 2026 (Vahid: "quite useless"): it, and the
      // legacy 'comfortable' density, open as compact.
      if (v === 'compact' || v === 'board' || v === 'dense' || v === 'focus') return v;
      return 'compact';
    } catch { return 'compact'; }
  });
  useEffect(() => { try { localStorage.setItem('tp_ticket_layout', layout); } catch { /* no-op */ } }, [layout]);
  // ---- Per-user queue columns (Mega 08-23 Phase QC) ----
  // Ordered visible column keys (subject pinned first). localStorage mirror
  // paints the last known layout instantly; the server preference
  // ('queue.columns', keyed workspace+user) then WINS on load so the layout
  // follows the person across browsers. Writes are optimistic: local state +
  // mirror now, debounced PUT behind them (fire-and-forget).
  const [columnKeys, setColumnKeys] = useState(() => {
    try {
      return normalizeColumnKeys(JSON.parse(localStorage.getItem('tp_queue_columns') || 'null'));
    } catch { return [...DEFAULT_COLUMN_KEYS]; }
  });
  const columnsSaveTimerRef = useRef(null);
  const updateColumns = useCallback((nextKeys) => {
    const next = normalizeColumnKeys(nextKeys);
    setColumnKeys(next);
    try { localStorage.setItem('tp_queue_columns', JSON.stringify(next)); } catch { /* no-op */ }
    if (columnsSaveTimerRef.current) clearTimeout(columnsSaveTimerRef.current);
    columnsSaveTimerRef.current = setTimeout(() => {
      ticketsAPI.setQueuePreference('queue.columns', next).catch(() => { /* local mirror still applies */ });
    }, 600);
  }, []);
  useEffect(() => () => { if (columnsSaveTimerRef.current) clearTimeout(columnsSaveTimerRef.current); }, []);
  useEffect(() => {
    let cancelled = false;
    ticketsAPI.getQueuePreference('queue.columns')
      .then((res) => {
        if (cancelled) return;
        const value = res?.data?.value;
        if (!Array.isArray(value)) return; // never customized — keep defaults/mirror
        const next = normalizeColumnKeys(value);
        setColumnKeys(next);
        try { localStorage.setItem('tp_queue_columns', JSON.stringify(next)); } catch { /* no-op */ }
      })
      .catch(() => { /* offline/legacy backend — the mirror already painted */ });
    return () => { cancelled = true; };
  }, [workspaceId]);
  // Column map (2 Oct 2026): jump links + a mini-map over a list that scrolls
  // sideways. Opt-in per person (Columns menu) — it costs a row, so it is off
  // until someone wants it. Same mirror + server-wins choreography as above.
  const [columnMap, setColumnMap] = useState(() => {
    try { return localStorage.getItem('tp_queue_column_map') === '1'; } catch { return false; }
  });
  // Scroll arrows (QA 10-07 #1): the round arrows over a list that scrolls
  // sideways covered row content. Opt-in per person, same choreography.
  const [sideArrows, setSideArrows] = useState(() => {
    try { return localStorage.getItem('tp_queue_side_arrows') === '1'; } catch { return false; }
  });
  const updateSideArrows = useCallback((on) => {
    setSideArrows(on);
    try { localStorage.setItem('tp_queue_side_arrows', on ? '1' : '0'); } catch { /* no-op */ }
    ticketsAPI.setQueuePreference('queue.sideArrows', Boolean(on)).catch(() => { /* local mirror still applies */ });
  }, []);
  useEffect(() => {
    let cancelled = false;
    ticketsAPI.getQueuePreference('queue.sideArrows')
      .then((res) => {
        const value = res?.data?.value;
        if (cancelled || typeof value !== 'boolean') return;
        setSideArrows(value);
        try { localStorage.setItem('tp_queue_side_arrows', value ? '1' : '0'); } catch { /* no-op */ }
      })
      .catch(() => { /* offline/legacy backend — the mirror already painted */ });
    return () => { cancelled = true; };
  }, [workspaceId]);
  // Keep Subject in place (Vahid, 17 Oct 2026): the checkbox + subject stay
  // put while the other columns scroll sideways — on unless someone turns it
  // off in the Columns menu. Same choreography as the switches above.
  const [freezeSubject, setFreezeSubject] = useState(() => {
    try { return localStorage.getItem('tp_queue_freeze_subject') !== '0'; } catch { return true; }
  });
  const updateFreezeSubject = useCallback((on) => {
    setFreezeSubject(on);
    try { localStorage.setItem('tp_queue_freeze_subject', on ? '1' : '0'); } catch { /* no-op */ }
    ticketsAPI.setQueuePreference('queue.freezeSubject', Boolean(on)).catch(() => { /* local mirror still applies */ });
  }, []);
  useEffect(() => {
    let cancelled = false;
    ticketsAPI.getQueuePreference('queue.freezeSubject')
      .then((res) => {
        const value = res?.data?.value;
        if (cancelled || typeof value !== 'boolean') return;
        setFreezeSubject(value);
        try { localStorage.setItem('tp_queue_freeze_subject', value ? '1' : '0'); } catch { /* no-op */ }
      })
      .catch(() => { /* offline/legacy backend — the mirror already painted */ });
    return () => { cancelled = true; };
  }, [workspaceId]);
  const updateColumnMap = useCallback((on) => {
    setColumnMap(on);
    try { localStorage.setItem('tp_queue_column_map', on ? '1' : '0'); } catch { /* no-op */ }
    ticketsAPI.setQueuePreference('queue.columnMap', Boolean(on)).catch(() => { /* local mirror still applies */ });
  }, []);
  useEffect(() => {
    let cancelled = false;
    ticketsAPI.getQueuePreference('queue.columnMap')
      .then((res) => {
        const value = res?.data?.value;
        if (cancelled || typeof value !== 'boolean') return;
        setColumnMap(value);
        try { localStorage.setItem('tp_queue_column_map', value ? '1' : '0'); } catch { /* no-op */ }
      })
      .catch(() => { /* offline/legacy backend — the mirror already painted */ });
    return () => { cancelled = true; };
  }, [workspaceId]);
  // ---- Per-user column widths (Mega 08-23 Phase QR) ----
  // Drag-resized px per layout under 'queue.columnWidths' — same mirror +
  // server-wins + debounced-PUT choreography as columnKeys above (the hook
  // owns it). Only touched columns are stored; xl+ only by construction.
  const {
    widths: colWidths, setWidth: commitColumnWidth, resetWidth: resetColumnWidth,
    resetAllWidths, hasCustomWidths,
  } = useColumnWidths(workspaceId);
  // Board view (QA 07-27 #3): Open / Pending / Closed columns with drag-drop.
  const boardMode = layout === 'board';
  // Board density (QA 08-07 #12): cards are far shorter than list rows, so the
  // board fetches a DOUBLE page — 50 cards fill the taller columns instead of
  // stranding three shallow stacks above a pager (backend caps pageSize at
  // 100, so no server change). Every PAGE_SIZE consumer below reads this.
  const [pageSizePref, setPageSizePref] = useState(() => {
    try {
      const n = Number(localStorage.getItem('tp_queue_page_size'));
      return PAGE_SIZE_CHOICES.includes(n) ? n : DEFAULT_PAGE_SIZE;
    } catch { return DEFAULT_PAGE_SIZE; }
  });
  useEffect(() => {
    let cancelled = false;
    ticketsAPI.getQueuePreference('queue.pageSize')
      .then((res) => {
        const value = Number(res?.data?.value);
        if (cancelled || !PAGE_SIZE_CHOICES.includes(value)) return;
        setPageSizePref(value);
        try { localStorage.setItem('tp_queue_page_size', String(value)); } catch { /* no-op */ }
      })
      .catch(() => { /* offline/legacy backend — the mirror already painted */ });
    return () => { cancelled = true; };
  }, [workspaceId]);
  const effectivePageSize = boardMode ? 50 : pageSizePref;

  const [cardsPref, setCardsPref] = useState(() => {
    try {
      const v = localStorage.getItem('tp_queue_cards');
      return CARDS_CHOICES.includes(v) ? v : null;
    } catch { return null; }
  });
  useEffect(() => {
    let cancelled = false;
    ticketsAPI.getQueuePreference('queue.cards')
      .then((res) => {
        const value = res?.data?.value;
        if (cancelled || !CARDS_CHOICES.includes(value)) return;
        setCardsPref(value);
        try { localStorage.setItem('tp_queue_cards', value); } catch { /* no-op */ }
      })
      .catch(() => { /* offline/legacy backend — the mirror already painted */ });
    return () => { cancelled = true; };
  }, [workspaceId]);
  const phone = useMediaQuery(PHONE_QUERY);
  const cardsHidden = (cardsPref || (phone ? 'line' : 'cards')) === 'line';
  const toggleCards = () => {
    const next = cardsHidden ? 'cards' : 'line';
    setCardsPref(next);
    try { localStorage.setItem('tp_queue_cards', next); } catch { /* no-op */ }
    ticketsAPI.setQueuePreference('queue.cards', next).catch(() => { /* local mirror still applies */ });
  };

  // FR 09-09: which URL params make up each filter group the relief endpoint
  // can name. Kept beside queryParams so the two never drift.
  const RELIEF_URL_KEYS = {
    status: ['status'],
    segment: ['segment'],
    assignee: ['assignee'],
    priority: ['priority'],
    category: ['category', 'subcategory'],
    group: ['group'],
    source: ['source'],
    created: ['createdFrom', 'createdTo', 'created'],
    due: ['due'],
    tag: ['tag', 'tagMode'],
    type: ['type'],
    origin: ['origin'],
    impact: ['impact'],
    urgency: ['urgency'],
    aiState: ['aiState'],
    approval: ['approval', 'approvalCategory'],
    requester: ['requesterId', 'requesterName'],
    noise: ['noise'],
    parked: ['parked', 'parkKind'],
    reopened: ['reopened'],
    mentioned: ['mentioned', 'mentionedSince', 'mentionedUnseen'],
  };

  // FR 09-09: drop one filter group, keeping the typed text. For Status we ADD
  // the statuses that actually have matches rather than clearing the filter —
  // "Include Closed" is a smaller, more predictable step than "show
  // everything", and it leaves the rail agreeing with the results.
  const widenFilters = useCallback((group) => {
    const next = new URLSearchParams(searchParams);
    const statusesToAdd = relief?.statusesToAdd || [];
    if (group.key === 'status' && statusesToAdd.length) {
      const current = String(next.get('status') || '').split(',').map((x) => x.trim()).filter(Boolean);
      next.set('status', [...new Set([...current, ...statusesToAdd.map((x) => x.status)])].join(','));
    } else if (group.key === 'created') {
      // Dropping the date filter means every date — the default window would
      // otherwise come straight back (QA 10-16 #7).
      for (const k of RELIEF_URL_KEYS.created) next.delete(k);
      next.set('created', 'all');
    } else {
      for (const k of (RELIEF_URL_KEYS[group.key] || [])) next.delete(k);
    }
    next.delete('page');
    setSearchParams(next, { replace: false });
  }, [searchParams, setSearchParams, relief]);

  // The escape hatch: every filter goes, the search text stays.
  const clearFiltersKeepingSearch = useCallback(() => {
    const next = new URLSearchParams(searchParams);
    for (const keys of Object.values(RELIEF_URL_KEYS)) {
      for (const k of keys) next.delete(k);
    }
    next.delete('page');
    // "Clear every filter" means every status, even where the workspace
    // opens the list on a default status filter (QA 09-23 #4).
    if (defaultStatuses.length) next.set('status', 'any');
    setSearchParams(next, { replace: false });
  }, [searchParams, setSearchParams, defaultStatuses]);

  const queryParams = useMemo(() => {
    // `facets=source`: the rail's Source counts follow this exact view (QA 09-18 #2).
    // The board has no pager (its columns load more on their own, QA 10-27 #4),
    // so it always reads page 1 — a ?page= left over from the list must not
    // empty it.
    // Facets are added per request in fetchTickets (perf Phase 1: only on the
    // first load, a real filter change, or when they are a minute old).
    const params = { page: boardMode ? 1 : page, pageSize: effectivePageSize, sort, dir };
    // A segment supplies its own status scope; the checkboxes apply otherwise.
    // Board mode sends the SAME status scope as the list (QA 08-04 #16/#15 —
    // silently fetching every status made the board disagree with the rail
    // and show closed cards under "My open"); its Closed column explains
    // itself when the scope excludes terminal statuses.
    if (segment !== 'all') params.segment = segment;
    // QA 11-09 #5: a typed ticket number is looked up in every status — the
    // workspace's DEFAULT status filter stands aside (a status in the URL, the
    // person's own pick, still applies).
    else if (!statusesRaw && directRef(debouncedSearch)) { /* every status */ }
    // Parked is a status option of its own (+1); picked statuses then mean "not parked".
    else if (statuses.length > 0 && statuses.length < statusFilterNames.length + 1) {
      params.status = statuses.join(',');
      params.parkedSplit = '1';
    }
    if (assignee) params.assignedTechId = assignee;
    if (priority) params.priority = priority;
    if (origin) params.origin = origin;
    if (type) params.type = type;
    if (category) params.internalCategoryId = category;
    if (subcategory) params.internalSubcategoryId = subcategory;
    if (group) params.groupId = group;
    if (source) params.source = source;
    if (createdFrom) params.createdFrom = createdFrom;
    if (createdTo) params.createdTo = createdTo;
    if (resolvedFrom) params.resolvedFrom = resolvedFrom;
    if (resolvedTo) params.resolvedTo = resolvedTo;
    if (createdWin.applied) params.createdWithin = createdWin.key;
    if (due) params.due = due;
    if (noise) params.noise = noise;
    if (solution) params.solution = solution;
    if (parkedFilter) params.parked = parkedFilter;
    if (parkKindFilter) params.parkKind = parkKindFilter;
    if (reopenedFilter) params.reopened = reopenedFilter;
    if (mentionedFilter) params.mentioned = mentionedFilter;
    if (mentionedSince) params.mentionedSince = mentionedSince;
    if (mentionedUnseen) params.mentionedUnseen = mentionedUnseen;
    if (tag) {
      params.tagId = tag;
      if (tagMode === 'all') params.tagMode = 'all';
    }
    if (impactFilter) params.impact = impactFilter;
    if (urgencyFilter) params.urgency = urgencyFilter;
    if (aiState) params.aiState = aiState;
    if (approval) params.approval = approval;
    if (approvalCategory) params.approvalCategory = approvalCategory;
    if (requesterId) params.requesterId = requesterId;
    for (const [k, v] of JSON.parse(cfSerialized)) params[k] = v;
    // Perf Phase 1: text search from 3 characters (any ticket number counts).
    const listQ = listSearchText(debouncedSearch);
    if (listQ) params.q = listQ;
    return params;
  }, [page, boardMode, effectivePageSize, statuses, statusesRaw, statusFilterNames, assignee, priority, origin, segment, sort, dir, debouncedSearch,
    type, category, subcategory, group, source, createdFrom, createdTo, resolvedFrom, resolvedTo, createdWin.applied, createdWin.key, due, noise, solution, parkedFilter, parkKindFilter, reopenedFilter, mentionedFilter, mentionedSince, mentionedUnseen, tag, tagMode, impactFilter, urgencyFilter, aiState, approval, approvalCategory, requesterId, cfSerialized]);

  // Serialized VALUE of queryParams. Effects that RESET live row state (the
  // pending pill, row FX, bulk selection) key on this instead of the object,
  // so an identity rebuild with identical values (meta arriving, URL churn)
  // never blanks state the user is looking at (QA 08-07 #10).
  const queryKey = useMemo(() => JSON.stringify(queryParams), [queryParams]);

  // Post-refresh row highlights: ticketId → 'new' | 'updated'. Set when a
  // refresh is asked to diff against the previous page (update-pill apply,
  // live AI pipeline pings) so what changed glows for a few seconds instead
  // of the list just snapping to a new state.
  const [rowFx, setRowFx] = useState(() => new Map());
  const rowFxTimerRef = useRef(null);
  // AI completion hold: the run-finished ping usually arrives BEFORE the
  // assignment write-back lands on the ticket row, so a refetch at that
  // moment shows the run gone but the assignee still empty. Flashing then
  // celebrates an unchanged "Unassigned" cell, and the name pops in a beat
  // later with no fanfare. Instead, rows whose run just ended without a
  // visible outcome keep the live treatment (halo + "AI choosing…") and the
  // completion flash plays on the refetch that actually delivers the name.
  const [aiHoldIds, setAiHoldIds] = useState(() => new Set());
  // Live analysis progress per ticket (ticketId → { step, tool }) from the
  // per-turn pipeline SSE pings — renders as "matching skills · step 4" in
  // the AI-choosing chip. Updated in place; never triggers refetches.
  const [aiProgress, setAiProgress] = useState(() => new Map());
  // Manual assignment beat the AI to it (QA 07-13): the human's pick takes
  // the row over INSTANTLY — analysis visuals drop, the assign pop plays with
  // the chosen person — while the background run finishes untouched (it
  // stands down at preflight and keeps the history). Rows in this set render
  // no AI treatment and their run's eventual completion plays no fanfare.
  const manualWinRef = useRef(new Set());
  const [manualWinIds, setManualWinIds] = useState(() => new Set());
  const aiHoldRef = useRef(new Map()); // ticketId -> hold expiry (epoch ms)
  const aiHoldTimerRef = useRef(null);
  const syncAiHold = useCallback(() => {
    const now = Date.now();
    for (const [id, expiry] of aiHoldRef.current) {
      if (expiry <= now) aiHoldRef.current.delete(id);
    }
    setAiHoldIds((current) => {
      const next = new Set(aiHoldRef.current.keys());
      if (next.size === current.size && [...next].every((id) => current.has(id))) return current;
      return next;
    });
    if (aiHoldTimerRef.current) clearTimeout(aiHoldTimerRef.current);
    if (aiHoldRef.current.size) {
      // Expire on schedule even if no further refetch arrives (failed or
      // classify-only runs never deliver an assignee) — the halo must not
      // breathe forever on a row nothing will update.
      const nextExpiry = Math.min(...aiHoldRef.current.values());
      aiHoldTimerRef.current = setTimeout(syncAiHold, Math.max(300, nextExpiry - now));
    }
  }, []);

  // Board columns refetch when the list does a quiet refresh (live updates,
  // edits, drops); a filter change already refetches them on its own.
  const [boardRefresh, setBoardRefresh] = useState(0);
  // Latest request wins (5 Nov 2026): two quick sorts used to race, and a slow
  // first answer could land last and overwrite the newer order.
  const fetchSeqRef = useRef(0);
  // Perf Phase 1: the request a newer one replaced is cancelled, and the rail's
  // facet counts (seven grouped counts over the view) ride along only on the
  // first load, a real filter change, or once they are a minute old — not on
  // every live refresh.
  const fetchAbortRef = useRef(null);
  const facetsStateRef = useRef({ key: null, at: 0 });
  // When this page last changed a ticket (swallows our own SSE echo, and
  // makes the next fetch re-read the facets).
  const lastLocalMutationRef = useRef(0);
  const fetchTickets = useCallback(async ({ silent = false, diffAgainst = null } = {}) => {
    const seq = ++fetchSeqRef.current;
    if (!silent) setIsLoading(true);
    if (silent) setBoardRefresh((n) => n + 1);
    fetchAbortRef.current?.abort();
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    fetchAbortRef.current = controller;
    const { page: _fp, pageSize: _fps, sort: _fs, dir: _fd, ...facetScope } = queryParams;
    const facetKey = JSON.stringify(facetScope);
    // Something was changed from this page since the facets were read (status,
    // assignee, bulk edit…): read them again, past the server's 15 s cache.
    const mutatedSinceFacets = (lastLocalMutationRef.current || 0) > facetsStateRef.current.at;
    const wantFacets = mutatedSinceFacets || facetsStateRef.current.key !== facetKey || Date.now() - facetsStateRef.current.at > FACETS_MAX_AGE_MS;
    try {
      const res = await ticketsAPI.list(
        wantFacets ? { ...queryParams, facets: LIST_FACETS, ...(mutatedSinceFacets ? { fresh: '1' } : {}) } : queryParams,
        controller ? { signal: controller.signal } : {},
      );
      if (seq !== fetchSeqRef.current) return;
      const items = res.data.items || [];
      setTickets(items);
      setTotal(res.data.total || 0);
      if (wantFacets) {
        setFacets(res.data.facets || null);
        facetsStateRef.current = { key: facetKey, at: Date.now() };
      }
      setLoadError(null);

      // FR 09-09: ask what the filters are hiding, but only when the answer is
      // worth showing. Perf Phase 1: only when nothing was found (it used to
      // run on every typed search too — eight more counts per keystroke). A
      // live refresh that still finds nothing keeps the notice it has.
      const worthAsking = items.length === 0 && !silent;
      if (items.length > 0) {
        setRelief(null);
      } else if (!worthAsking) {
        /* keep the current notice */
      } else if (typeof ticketsAPI.filterRelief === 'function') {
        const { page: _p, pageSize: _ps, ...scope } = queryParams;
        ticketsAPI.filterRelief(scope)
          .then((r) => setRelief(r.data || null))
          // Strictly non-fatal: a help affordance must never break the list.
          .catch(() => setRelief(null));
      }
      if (diffAgainst) {
        const fx = new Map();
        for (const t of items) {
          const prev = diffAgainst.get(t.id);
          if (!prev) fx.set(t.id, 'new');
          // The AI run this row was showing just finished. Play the completion
          // moment (green flush + subject chip + slot ripple) only when the
          // outcome is already visible on the row — otherwise hold and let the
          // refetch that delivers the name trigger it (see aiHoldRef above).
          else if (prev.ai?.state === 'analyzing' && t.ai?.state !== 'analyzing') {
            if (manualWinRef.current.has(t.id)) {
              // The human already had their moment — the run's completion is
              // bookkeeping, not news. Release the override quietly.
              manualWinRef.current.delete(t.id);
              setManualWinIds(new Set(manualWinRef.current));
            } else if (t.ai?.state === 'suggested' || t.assignedTechId != null) fx.set(t.id, 'aiDone');
            else aiHoldRef.current.set(t.id, Date.now() + 90000);
          }
          else if (aiHoldRef.current.has(t.id)) {
            if (t.ai?.state === 'analyzing') aiHoldRef.current.delete(t.id); // a newer run took over
            else if (t.ai?.state === 'suggested' || t.assignedTechId != null) {
              // The held outcome just landed — flash now, WITH the name showing.
              aiHoldRef.current.delete(t.id);
              fx.set(t.id, 'aiDone');
            }
          }
          else if (
            prev.updatedAt !== t.updatedAt
            || prev.lastActivityAt !== t.lastActivityAt
            || prev.status !== t.status
            || prev.assignedTechId !== t.assignedTechId
            || prev.priority !== t.priority
            || (prev.ai?.state || null) !== (t.ai?.state || null)
          ) fx.set(t.id, 'updated');
        }
        if (fx.size) {
          // Merge (don't replace) so an in-flight flash isn't cut short by a
          // second refresh; identical entries won't restart their animation.
          setRowFx((current) => new Map([...current, ...fx]));
          if (rowFxTimerRef.current) clearTimeout(rowFxTimerRef.current);
          rowFxTimerRef.current = setTimeout(() => setRowFx(new Map()), 3200);
        }
        syncAiHold();
      }
      // Hand the ordered id list to the detail page for prev/next navigation.
      try {
        sessionStorage.setItem('tp_ticket_nav', JSON.stringify(items.map((t) => t.id)));
      } catch { /* sessionStorage unavailable */ }
    } catch (err) {
      if (seq === fetchSeqRef.current) setLoadError(err.response?.data?.message || err.message);
    } finally {
      // Only the newest request settles the loading state: a loud fetch
      // overtaken by a quiet one is finished when the quiet one is.
      if (seq === fetchSeqRef.current) {
        setIsLoading(false);
        if (fetchAbortRef.current === controller) fetchAbortRef.current = null;
      }
    }
  }, [queryParams, syncAiHold]);

  // Loud (spinner) reloads are reserved for REAL param changes. queryParams
  // can rebuild with identical values (meta landing, workspace re-render) —
  // those refetch SILENTLY so the mounted rows never blank into the loading
  // card mid-look (QA 08-07 #10 / deferred Phase-2 item: refreshes stay
  // visibly non-destructive; the refresh pill and row FX carry the signal).
  const lastFetchKeyRef = useRef(null);
  useEffect(() => {
    const silent = lastFetchKeyRef.current === queryKey;
    lastFetchKeyRef.current = queryKey;
    fetchTickets({ silent });
  }, [fetchTickets, queryKey]);

  // Drop progress labels for rows a refetch shows are no longer analyzing
  // (missed terminal pings, page changes, etc.) so stale "step N" text never
  // outlives the run it described.
  useEffect(() => {
    setAiProgress((current) => {
      if (!current.size) return current;
      let changed = false;
      const next = new Map(current);
      for (const id of current.keys()) {
        const row = tickets.find((t) => t.id === id);
        if (!row || (row.ai?.state !== 'analyzing' && !aiHoldIds.has(id))) {
          next.delete(id);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [tickets, aiHoldIds]);

  // ---- Live updates, resource-conscious ----
  // SSE changes do NOT reload the list (jarring + heavy with many users).
  // Stat cards refresh silently (7 cheap counts, debounced), an open peek
  // re-fetches its single ticket, and everything else accumulates into a
  // "N updates" pill the user applies when ready. Own edits are exempt —
  // they already refresh locally, so their SSE echo is swallowed.
  const refreshTimerRef = useRef(null);
  const [pulse, setPulse] = useState(0); // bumps so an open preview re-fetches
  const pendingIdsRef = useRef(new Set());
  // Row layout: 'compact' — type folds into the title, one tight line per
  // ticket — 'dense' below, or 'focus' (Compact's rows with only the five
  // columns a person acts on); 'board' is the drag-drop board.
  // Dense (full-width train, 16 Sep 2026): compact's grid with tighter rows and
  // smaller type — for the people who zoomed the browser to 50 % to get it.
  const dense = layout === 'dense';
  const focus = layout === 'focus';
  const cellPad = dense ? 'py-1' : 'py-2.5';
  const [pendingCount, setPendingCount] = useState(0);

  // ---- AI assignment: live modal + the Assignment Review connector chip ----
  const [aiTicket, setAiTicket] = useState(null); // ticket whose pipeline modal is open
  const [assignSheetTicket, setAssignSheetTicket] = useState(null); // mobile touch-first assign sheet
  // Phone list (12 Oct 2026): which card is slid open, whether cards show
  // their select boxes, and whether the one-time swipe hint is still up.
  const [swipedId, setSwipedId] = useState(null);
  const [phoneSelect, setPhoneSelect] = useState(false);
  const [swipeHint, setSwipeHint] = useState(() => { try { return localStorage.getItem('tp_swipe_hint_seen') !== '1'; } catch { return false; } });
  const dismissSwipeHint = () => { setSwipeHint(false); try { localStorage.setItem('tp_swipe_hint_seen', '1'); } catch { /* private mode */ } };
  // { message, undo?, tone?, action? } — instant-save feedback (QA 07-06 #3);
  // tone 'red' for loud failures (Phase MB3), `action` {label, run} for a
  // one-click follow-up like "Show it" (Phase MB4).
  const [toast, setToast] = useState(null);
  const toastTimerRef = useRef(null);
  const showToast = useCallback((message, undo = null, { tone = 'emerald', action = null } = {}) => {
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    setToast({ message, undo, tone, action });
    toastTimerRef.current = setTimeout(() => setToast(null), undo || action || tone === 'red' ? 6000 : 3000);
  }, []);
  // A message handed over by the ticket page on its way back here (e.g.
  // "Deleted in FreshService", 2 Oct 2026): shown once, then cleared from
  // history so Back/refresh never repeats it.
  const arrivalToast = location.state?.toast;
  useEffect(() => {
    if (!arrivalToast?.message) return;
    showToast(arrivalToast.message, null, { tone: arrivalToast.tone || 'emerald' });
    navigate(`${location.pathname}${location.search}`, { replace: true, state: {} });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [arrivalToast]);
  // Mirror of the rendered list for diffing/lookup inside SSE callbacks.
  const ticketsRef = useRef([]);
  useEffect(() => { ticketsRef.current = tickets; }, [tickets]);
  // Latest fetcher behind a stable ref — onTicketChange must keep a stable
  // identity (useSSE re-subscribes when it changes) while queryParams churn.
  const fetchTicketsRef = useRef(fetchTickets);
  useEffect(() => { fetchTicketsRef.current = fetchTickets; }, [fetchTickets]);

  // Update-pill lifecycle: idle → busy (refetching) → done ("Up to date"
  // flash) → idle. Ref-guarded so double-clicks don't stack refreshes.
  const [refreshState, setRefreshState] = useState('idle');
  const refreshBusyRef = useRef(false);
  const refreshStateTimerRef = useRef(null);
  const aiLiveTimerRef = useRef(null);

  const applyPendingUpdates = useCallback(async () => {
    if (refreshBusyRef.current) return;
    refreshBusyRef.current = true;
    setRefreshState('busy');
    const before = new Map(ticketsRef.current.map((t) => [t.id, t]));
    pendingIdsRef.current = new Set();
    setPendingCount(0);
    try {
      await fetchTickets({ silent: true, diffAgainst: before });
      fetchStats();
    } finally {
      refreshBusyRef.current = false;
      setRefreshState('done');
      if (refreshStateTimerRef.current) clearTimeout(refreshStateTimerRef.current);
      refreshStateTimerRef.current = setTimeout(() => setRefreshState('idle'), 1100);
    }
  }, [fetchTickets, fetchStats]);

  const onTicketChange = useCallback((data) => {
    // Per-turn progress pings (running + step): update the chip's stage label
    // in place and stop — no stats refresh, no refetch. With up to 10 runs in
    // parallel these arrive every few seconds; refetching on them would be a
    // sustained request storm. The one exception: a step ping for a row the
    // page doesn't yet SHOW as analyzing falls through and arms it below.
    const isStepPing = data?.action === 'pipeline' && data?.status === 'running' && data?.step;
    // QA 12-03 #1 (review): a viewer the workspace hides AI from never gets a
    // row `ai` block, so every step ping used to fall through to a stats load
    // and a full list refetch. Their rows don't change while a run is in
    // flight — only a finished run (completed/synced/failed…) can move one.
    if (isStepPing && !canSeeAiRef.current) return;
    const nonFinalPipelinePing = data?.action === 'pipeline' && (data?.status === 'running' || data?.status === 'queued');
    if (nonFinalPipelinePing && !canSeeAiRef.current) return;
    if (isStepPing) {
      const tid = Number(data.ticketId);
      const row = ticketsRef.current.find((t) => t.id === tid);
      if (row) {
        // Below the stages level the step and tool are never kept.
        if (showAiStagesRef.current) {
          setAiProgress((current) => {
            const next = new Map(current);
            next.set(tid, { step: Number(data.step), tool: data.tool || null });
            return next;
          });
        }
        if (row.ai?.state === 'analyzing') return;
      }
      // fall through: first sighting of this run — the row is either not yet
      // showing its halo, or (a brand-new ticket) not on the page at all.
      // Refetch-with-diff either way so arrivals show up being processed.
    }
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    refreshTimerRef.current = setTimeout(() => {
      fetchStats();
      setPulse((p) => p + 1);
    }, 400);
    // Pipeline lifecycle events live-update their row in place (the indigo
    // "AI matching" aura appears/clears, the outcome flashes) instead of
    // counting toward the manual-refresh pill — AI runs aren't "unread
    // updates", they're a process the queue should show happening.
    // Shared debounced live refetch: coalesces bursts, and background tabs
    // route to the pill instead so nothing is silently lost.
    const scheduleLiveRefetch = (tid) => {
      if (aiLiveTimerRef.current) clearTimeout(aiLiveTimerRef.current);
      aiLiveTimerRef.current = setTimeout(() => {
        if (document.visibilityState === 'hidden') {
          pendingIdsRef.current.add(tid ?? `evt-${Date.now()}`);
          setPendingCount(pendingIdsRef.current.size);
          return;
        }
        fetchTicketsRef.current({ silent: true, diffAgainst: new Map(ticketsRef.current.map((t) => [t.id, t])) });
      }, 450);
    };

    if (data?.action === 'pipeline') {
      const tid = Number(data.ticketId);
      if (data.status && data.status !== 'running') {
        // Run left the in-flight state — drop its progress label.
        setAiProgress((current) => {
          if (!current.has(tid)) return current;
          const next = new Map(current);
          next.delete(tid);
          return next;
        });
      }
      // Live-apply for VISIBLE rows and for rows not on the page yet — a
      // pipeline ping for an unknown id usually means a brand-new ticket
      // being processed; it should appear with its halo, not hide in the
      // pill (QA 07-10).
      if (tid) scheduleLiveRefetch(tid);
      return;
    }
    // Our own mutation's echo — the list is already fresh.
    if (Date.now() - lastLocalMutationRef.current < 2500) return;
    const tid = data?.ticketId ? Number(data.ticketId) : null;
    const isVisible = tid !== null && ticketsRef.current.some((t) => t.id === tid);
    // New arrivals and changes to rows the user is LOOKING AT apply live —
    // that's how the auto-assign landing (which arrives as a plain
    // ticket-change after the FS round-trip, minutes after the run finished)
    // finally triggers the held assignee pop. Everything else — changes to
    // tickets on other pages/filters — stays behind the refresh pill.
    if (data?.action === 'created' || isVisible) {
      scheduleLiveRefetch(tid);
      return;
    }
    pendingIdsRef.current.add(tid ?? `evt-${Date.now()}`);
    setPendingCount(pendingIdsRef.current.size);
  }, [fetchStats]);
  // Reconnect catch-up: every backend deploy/restart drops the SSE connection,
  // and events emitted during the gap are simply lost — without this, the page
  // sat stale forever showing states (e.g. "AI matching…") that had long since
  // resolved, until a manual F5. On any RE-connect, silently refetch and diff
  // so missed changes appear with their normal highlights.
  const sseConnectsRef = useRef(0);
  const onSseConnected = useCallback(() => {
    sseConnectsRef.current += 1;
    if (sseConnectsRef.current === 1) return; // initial connect — list is fresh
    fetchStats();
    fetchTicketsRef.current({ silent: true, diffAgainst: new Map(ticketsRef.current.map((t) => [t.id, t])) });
  }, [fetchStats]);
  // Presence dots (gap plan 2 P4.1): who has which ticket open right now.
  // Snapshot on load, then live deltas over the same SSE connection.
  const [presenceMap, setPresenceMap] = useState({}); // ticketId -> [{email, name}]
  useEffect(() => {
    if (!workspaceId) return;
    ticketsAPI.presenceSnapshot().then((res) => setPresenceMap(res.data || {})).catch(() => {});
  }, [workspaceId]);
  const onPresence = useCallback((data) => {
    if (!data?.ticketId) return;
    setPresenceMap((prev) => {
      const next = { ...prev };
      if (data.viewers?.length) next[data.ticketId] = data.viewers;
      else delete next[data.ticketId];
      return next;
    });
  }, []);
  // reconnectKey: deterministic stream re-key on workspace switch (realtime
  // plan Phase 1) — workspaceId here already derives from useWorkspace().
  useSSE({ onTicketChange, onPresence, onConnected: onSseConnected, enabled: Boolean(workspaceId), reconnectKey: workspaceId });
  useEffect(() => () => {
    if (refreshTimerRef.current) clearTimeout(refreshTimerRef.current);
    if (rowFxTimerRef.current) clearTimeout(rowFxTimerRef.current);
    if (refreshStateTimerRef.current) clearTimeout(refreshStateTimerRef.current);
    if (aiLiveTimerRef.current) clearTimeout(aiLiveTimerRef.current);
    if (aiHoldTimerRef.current) clearTimeout(aiHoldTimerRef.current);
  }, []);
  // A REAL filter/page change reloads the list anyway — drop stale pending
  // state. Keyed on queryKey (values), NOT queryParams (identity): silent
  // refreshes and same-value rebuilds must never blank row FX or the pending
  // pill out from under the user (QA 08-07 #10).
  useEffect(() => {
    pendingIdsRef.current = new Set(); setPendingCount(0); setRowFx(new Map());
    aiHoldRef.current = new Map(); setAiHoldIds(new Set());
    manualWinRef.current = new Set(); setManualWinIds(new Set());
  }, [queryKey]);

  const refreshAfterEdit = useCallback(() => {
    lastLocalMutationRef.current = Date.now(); // swallow our own SSE echo
    fetchTickets({ silent: true });
    fetchStats();
    setPulse((p) => p + 1); // keeps an open preview in sync
  }, [fetchTickets, fetchStats]);

  // DS hand-over (Nov 2026): "Hand over to <team>" in the row picker and the
  // phone sheet opens one dialog here ({ ticket, team }).
  const [handOverAsk, setHandOverAsk] = useState(null);
  const pickerHandOverTeams = useMemo(
    () => (meta?.forwardAvailable === false ? [] : pickerHandOverTeamsFrom(meta)),
    [meta],
  );
  const handOverTeamsFor = useCallback(
    (ticket) => (pickerHandOverTeams.length && ticketMayHandOver(ticket, meta, (st) => baseStatusOf(statusDefs, st)) ? pickerHandOverTeams : []),
    [pickerHandOverTeams, meta, statusDefs],
  );
  const onHandOver = useCallback((ticket, team) => setHandOverAsk({ ticket, team }), []);
  // QA 11-30: with a hand-over row in the assignee list, the "Other teams"
  // (assignable-only) people leave every picker here — the row, the phone
  // sheet and the bulk bar. A current assignee still shows on their tickets.
  const hideOtherTeams = useMemo(() => handOverHidesOtherTeams(meta), [meta]);
  const bulkTechnicians = useMemo(() => {
    const list = meta?.technicians || [];
    return hideOtherTeams ? list.filter((t) => !t.assignableOnly) : list;
  }, [meta?.technicians, hideOtherTeams]);

  // Applying an AI suggestion (modal Approve / pick-another) can't use
  // refreshAfterEdit alone: the decide endpoint returns BEFORE the
  // FreshService write-back lands, so an immediate refetch still shows the
  // old assignee and the row sat on "Assign" for minutes until the next sync
  // (QA 08-19, #238146). Show the chosen tech now; the write-back's
  // ticket-change SSE then reconciles the row to the truth — including the
  // rare preflight abort where FS rejects the assignment.
  const onAiApplied = useCallback((ticketId, info) => {
    const applied = info?.decision === 'approved' || info?.decision === 'modified';
    const techId = applied ? Number(info?.assignedTechId) || null : null;
    if (!ticketId || !techId) { refreshAfterEdit(); return; }
    const tech = (meta?.technicians || []).find((t) => t.id === techId);
    setTickets((rows) => rows.map((r) => (r.id === ticketId
      ? {
        ...r,
        assignedTechId: techId,
        assignedTech: tech ? { id: tech.id, name: tech.name, photoUrl: tech.photoUrl } : r.assignedTech,
      }
      : r)));
    fetchStats();
    setPulse((p) => p + 1);
    setRowFx((current) => new Map([...current, [ticketId, 'aiDone']]));
    if (rowFxTimerRef.current) clearTimeout(rowFxTimerRef.current);
    rowFxTimerRef.current = setTimeout(() => setRowFx(new Map()), 3200);
  }, [meta?.technicians, refreshAfterEdit, fetchStats]);

  // Manual assignment from the queue (row picker or mobile sheet). If the AI
  // was mid-analysis on this row, the human wins the UI immediately: halo,
  // capsule and progress vanish now, and once the refetch shows the chosen
  // name the assign pop plays for THAT person — not for whatever the run
  // decides minutes later.
  const onManualAssigned = useCallback(async (ticketId, techId) => {
    lastLocalMutationRef.current = Date.now();
    const row = ticketsRef.current.find((t) => t.id === ticketId);
    const aiWasLive = row?.ai?.state === 'analyzing' || row?.ai?.state === 'queued' || aiHoldRef.current.has(ticketId);
    if (aiWasLive) {
      manualWinRef.current.add(ticketId);
      setManualWinIds(new Set(manualWinRef.current));
      aiHoldRef.current.delete(ticketId);
      setAiProgress((current) => {
        if (!current.has(ticketId)) return current;
        const next = new Map(current);
        next.delete(ticketId);
        return next;
      });
    }
    await fetchTickets({ silent: true });
    fetchStats();
    setPulse((p) => p + 1);
    if (techId != null) {
      setRowFx((current) => new Map([...current, [ticketId, 'aiDone']]));
      if (rowFxTimerRef.current) clearTimeout(rowFxTimerRef.current);
      rowFxTimerRef.current = setTimeout(() => setRowFx(new Map()), 3200);
    }
  }, [fetchTickets, fetchStats]);

  // ---- FS-born reassignment from the list: confirmed FreshService write-back ----
  const [fsConfirm, setFsConfirm] = useState(null); // { ticketId, fsRef, changes, payload, resolve, reject }
  const [fsBusy, setFsBusy] = useState(false);
  const [fsError, setFsError] = useState(null);
  const fsAssign = useCallback((ticket, techId, extra = null) => {
    const tech = techId ? (meta?.technicians || []).find((t) => t.id === techId) : null;
    return new Promise((resolve, reject) => {
      setFsError(null);
      setFsConfirm({
        ticketId: ticket.id,
        fsRef: String(ticket.freshserviceTicketId),
        changes: [
          ...(groupMoveFor(tech, ticket.groupId, meta?.groups) ? [groupMoveFor(tech, ticket.groupId, meta?.groups)] : []),
          { field: 'Assignee', from: ticket.assignedTech?.name || 'Unassigned', to: tech?.name || 'Unassigned' },
        ],
        payload: { assignedTechId: techId, ...(extra?.handBack ? { handBack: extra.handBack } : {}), ...(extra?.confirmFamilyParent ? { confirmFamilyParent: true } : {}), ...(extra?.confirmOnLeave ? { confirmOnLeave: true } : {}) },
        resolve,
        reject,
      });
    });
  }, [meta?.technicians, meta?.groups]);
  // FS-born status change from the queue: same confirmed write-back flow
  // (fails first if FreshService rejects), per QA 07-06 #2.
  const fsStatusChange = useCallback((ticket, nextStatus) => new Promise((resolve, reject) => {
    setFsError(null);
    // A terminal → non-terminal move is a REOPEN (Phase MB5): say so in the
    // confirm so the user knows the resolution stamps come off.
    const reopen = isTerminalStatus(statusDefs, ticket.status) && !isTerminalStatus(statusDefs, nextStatus);
    setFsConfirm({
      ticketId: ticket.id,
      fsRef: String(ticket.freshserviceTicketId),
      changes: [{ field: reopen ? 'Reopen' : 'Status', from: ticket.status, to: nextStatus }],
      payload: { status: nextStatus },
      resolve,
      reject,
    });
  }), [statusDefs]);
  // ---- Phone quick actions (12 Oct 2026). FreshService tickets go through
  // the same confirm the desktop pickers use; Ticket Pulse ones save at once
  // with an Undo.
  const myTechId = meta?.actor?.technicianId || null;
  const phonePickUp = async (ticket, viaFs) => {
    try {
      if (viaFs) await fsAssign(ticket, myTechId);
      else await ticketsAPI.assign(ticket.id, myTechId);
      onManualAssigned(ticket.id, myTechId);
      refreshAfterEdit();
      showToast(`${ticket.displayRef} is yours`);
    } catch (err) {
      if (err?.message !== 'cancelled') showToast(familyErrorMessage(err, `Could not pick up ${ticket.displayRef}`), null, { tone: 'red' });
    }
  };
  const phoneResolve = async (ticket, viaFs) => {
    const prev = ticket.status;
    try {
      if (viaFs) await fsStatusChange(ticket, 'Resolved');
      else await ticketsAPI.setStatus(ticket.id, 'Resolved');
      refreshAfterEdit();
      showToast(`${ticket.displayRef} → Resolved`, viaFs ? null : (async () => {
        try { await ticketsAPI.setStatus(ticket.id, prev); refreshAfterEdit(); } catch { /* refresh shows truth */ }
      }));
    } catch (err) {
      refreshAfterEdit();
      if (err?.message !== 'cancelled') showToast(err?.response?.data?.message || err?.message || `Could not resolve ${ticket.displayRef}`, null, { tone: 'red' });
    }
  };
  const runFsSync = async () => {
    if (!fsConfirm) return;
    setFsBusy(true); setFsError(null);
    try {
      const res = await ticketsAPI.fsUpdate(fsConfirm.ticketId, fsConfirm.payload);
      refreshAfterEdit();
      // Resolve WITH the {success, data} envelope so the awaiting picker sees
      // data.aiOverride and can raise the "why the override?" prompt (QA 08-04 #9).
      fsConfirm.resolve?.(res);
      setFsConfirm(null);
    } catch (err) {
      setFsError(err.response?.data?.message || err.message || 'FreshService rejected the change');
      // A timeout can fire while the write actually lands (QA 231648) —
      // refresh so the list shows the TRUE state alongside the error.
      refreshAfterEdit();
    } finally {
      setFsBusy(false);
    }
  };
  const cancelFsSync = () => { fsConfirm?.reject?.(new Error('cancelled')); setFsConfirm(null); setFsError(null); };

  // ---- Row activation (Vahid, 16 Sep 2026): single-click opens the FULL
  // ticket, double-click docks the peek drawer — the reverse of before ("I
  // find myself constantly double clicking"). The first click waits 220 ms so
  // a second one can turn it into a peek instead of navigating away.
  const clickTimerRef = useRef(null);
  const openPreview = useCallback((id) => {
    setParams({ peek: id }, { resetPage: false });
  }, [setParams]);
  const closePreview = useCallback(() => {
    setParams({ peek: null }, { resetPage: false });
  }, [setParams]);
  const onRowClick = (id) => {
    // A touch screen has no double-click to wait for — open at once.
    if (window.matchMedia?.('(pointer: coarse)')?.matches) { openTicket(id); return; }
    if (clickTimerRef.current) clearTimeout(clickTimerRef.current);
    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = null;
      openTicket(id);
    }, 220);
  };
  const onRowDoubleClick = (id) => {
    if (clickTimerRef.current) { clearTimeout(clickTimerRef.current); clickTimerRef.current = null; }
    // The drawer needs desktop room; on small screens a double-click opens the page too.
    if (window.matchMedia('(min-width: 1024px)').matches) openPreview(id);
    else openTicket(id);
  };
  useEffect(() => () => { if (clickTimerRef.current) clearTimeout(clickTimerRef.current); }, []);

  // Step the open peek through the current page's rows (buttons + ↑/↓ keys).
  const previewIndex = previewId ? tickets.findIndex((t) => t.id === previewId) : -1;
  const stepPreview = useCallback((delta) => {
    const idx = tickets.findIndex((t) => t.id === Number(searchParams.get('peek')));
    const next = tickets[idx + delta];
    if (next) setParams({ peek: next.id }, { resetPage: false });
  }, [tickets, searchParams, setParams]);

  // ---- Bulk selection & actions (page-scoped, or query-scoped via "Select all N") ----
  const [selectedIds, setSelectedIds] = useState(() => new Set());
  // Parked (plans/PARKED_BUILD_PLAN.md): bulk park dialog state.
  const [bulkPark, setBulkPark] = useState(null); // null | { busy, error }
  const [boardPark, setBoardPark] = useState(null); // null | { ticket, busy, error } — board drop onto Parked

  // Keyboard queue navigation (gap plan 2 P4.2): j/k (or ↑/↓) move the peek
  // selection — j with nothing open starts at the top — Enter opens the
  // peeked ticket, x toggles its bulk-select checkbox. Never fires while the
  // focus is in an input/select/composer.
  useEffect(() => {
    if (tickets.length === 0) return undefined;
    const onKey = (e) => {
      const target = e.target;
      if (target && (['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName) || target.isContentEditable)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const down = e.key === 'ArrowDown' || e.key === 'j';
      const up = e.key === 'ArrowUp' || e.key === 'k';
      if (down || up) {
        e.preventDefault();
        if (previewId) stepPreview(down ? 1 : -1);
        else setParams({ peek: tickets[down ? 0 : tickets.length - 1].id }, { resetPage: false });
      } else if (e.key === 'Enter' && previewId) {
        e.preventDefault();
        openTicket(previewId);
      } else if (e.key.toLowerCase() === 'x' && previewId) {
        e.preventDefault();
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(previewId)) next.delete(previewId); else next.add(previewId);
          return next;
        });
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [previewId, tickets, stepPreview, openTicket, setParams]);
  const [bulkAction, setBulkAction] = useState(null); // { type: 'assign'|'status', value, label }
  const [bulkBusy, setBulkBusy] = useState(false);
  // QA 09-18 #3: the Details side panel and a merge started from the bar.
  const [bulkPanelOpen, setBulkPanelOpen] = useState(false);
  const [bulkMerge, setBulkMerge] = useState(null); // { primary, others }
  // Aggregated correction loop for bulk assign: if any of the assigned tickets
  // overrode a completed AI decision, ONE toast asks why and records the chosen
  // reason for every overridden ticket (QA 08-04 #9).
  // A row's own assignee picker asks through this one too (14 Oct 2026): the
  // prompt used to live in the row, and a ticket you hand to someone else
  // leaves "Mine" on the refresh after the save, taking the prompt with it.
  const bulkOverride = useOverridePrompt();
  const [bulkResult, setBulkResult] = useState(null); // { ok, failed: [{ref, message}], skipped }
  // Query scope (gap plan P2.2): the action applies to EVERYTHING matching the
  // current filter, not just the visible page. Set via the preview call.
  const [queryScope, setQueryScope] = useState(null); // { total, editable, skippedFsBorn }
  // Value-keyed like the pending-state reset above: bulk selection survives
  // silent refreshes and same-value queryParams rebuilds (QA 08-07 #10).
  useEffect(() => { setSelectedIds(new Set()); setBulkAction(null); setQueryScope(null); }, [queryKey]);

  const bulkQueryParams = useMemo(() => {
    const { page: _p, pageSize: _s, sort: _sort, dir: _dir, ...rest } = queryParams;
    return rest;
  }, [queryParams]);

  const selectAllMatching = async () => {
    try {
      const res = await ticketsAPI.bulkByQuery({ query: bulkQueryParams, action: { type: 'status', value: 'Open' }, preview: true });
      setQueryScope(res.data);
    } catch (e) {
      setBulkResult({ ok: 0, failed: [{ ref: 'preview', message: e.response?.data?.message || e.message }], skipped: 0, label: 'select all' });
    }
  };

  const pageIds = tickets.map((t) => t.id);
  const allSelected = pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id));
  const toggleSelect = (id) => setSelectedIds((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const toggleSelectAll = () => setSelectedIds(allSelected ? new Set() : new Set(pageIds));
  const selectedTickets = tickets.filter((t) => selectedIds.has(t.id));
  // Phone: cards show tick boxes while Select is on or anything is ticked.
  const selecting = phoneSelect || selectedIds.size > 0;
  // In that mode a tap on a phone card ticks it; the desktop rows keep opening.
  const rowTap = (id) => {
    if (selecting && window.matchMedia?.('(max-width: 767px)')?.matches) toggleSelect(id);
    else onRowClick(id);
  };
  // Only TP-born tickets are writable; FS-born rows are mirrors and get skipped.
  const editableSelected = selectedTickets.filter((t) => t.origin === 'ticketpulse');
  const bulkSkipCount = selectedTickets.length - editableSelected.length;
  // Merge from the bar (QA 09-18 #3): the oldest ticket that can survive a
  // merge (TP-born, Open/Pending base) is the primary; everything else folds
  // into it. The reason a selection cannot merge is the button's tooltip.
  const mergePrimary = useMemo(() => selectedTickets
    .filter((t) => !mergeSurvivorBlockedReason(t, statusDefs))
    .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0))[0] || null, [selectedTickets, statusDefs]);
  const mergeBlockedReason = selectedTickets.length < 2
    ? 'Select at least two tickets to merge'
    : !mergePrimary
      ? 'None of these can receive a merge: FreshService owns FS-born conversations, and only an Open or Pending Ticket Pulse ticket can survive — add one to the selection'
      : null;
  const canBulkEdit = meta?.actor?.kind !== 'agent';

  // Bulk release asks for ONE hand-back reason for all (QA 09-25 item 3).
  const [bulkHandBackOpen, setBulkHandBackOpen] = useState(false);
  // 31 Oct 2026 (Vahid): assigning to someone who is off asks first, once per pick.
  const [bulkAwayAsk, setBulkAwayAsk] = useState(null); // { tech, handBackArg }
  const bulkAwayOk = useRef(null); // the technician id already confirmed
  // Review round 2: the confirmation is for ONE run — a new target or action asks again.
  useEffect(() => { bulkAwayOk.current = null; }, [bulkAction?.type, bulkAction?.value]);
  const runBulk = async (handBackArg = null) => {
    if (!bulkAction || bulkBusy) return;
    if (!queryScope && editableSelected.length === 0) return;
    if (bulkAction.type === 'assign' && bulkAction.value != null && bulkAwayOk.current !== Number(bulkAction.value)) {
      const tech = (meta?.technicians || []).find((t) => Number(t.id) === Number(bulkAction.value));
      if (tech?.away) { setBulkAwayAsk({ tech, handBackArg }); return; }
    }
    const handBack = handBackArg && typeof handBackArg.code === 'string' ? handBackArg : null; // onConfirm passes the click event
    const releasing = bulkAction.type === 'assign' && bulkAction.value == null;
    const releasesSomeone = Boolean(queryScope) || editableSelected.some((t) => t.assignedTechId);
    // QA 10-16 item 1: moving tickets from one person to another asks the
    // same question (not when you take them yourself).
    const moving = bulkAction.type === 'assign' && bulkAction.value != null
      && Number(bulkAction.value) !== Number(meta?.actor?.technicianId || 0);
    const movesSomeone = moving && (Boolean(queryScope)
      || editableSelected.some((t) => t.assignedTechId && Number(t.assignedTechId) !== Number(bulkAction.value)));
    if (((releasing && releasesSomeone) || movesSomeone) && !handBack) { setBulkHandBackOpen(true); return; }
    setBulkHandBackOpen(false);
    setBulkBusy(true);
    lastLocalMutationRef.current = Date.now();

    if (queryScope) {
      // Query-scoped: the server re-resolves the filter and applies with a cap.
      try {
        const res = await ticketsAPI.bulkByQuery({
          query: bulkQueryParams,
          action: { type: bulkAction.type, value: bulkAction.value, ...((releasing || moving) && handBack ? { handBack } : {}) },
          expectedTotal: queryScope.total,
        });
        setBulkResult({
          ok: res.data.applied,
          failed: res.data.failed || [],
          skipped: res.data.skippedFsBorn || 0,
          familyKept: res.data.familyKept || 0,
          label: bulkAction.label,
        });
      } catch (e) {
        setBulkResult({ ok: 0, failed: [{ ref: 'bulk', message: e.response?.data?.message || e.message }], skipped: 0, label: bulkAction.label });
      }
      setBulkBusy(false);
      bulkAwayOk.current = null;
      setBulkAction(null);
      setQueryScope(null);
      setSelectedIds(new Set());
      refreshAfterEdit();
      return;
    }

    // Tags apply to both origins (a TP-side annotation); everything else is
    // TP-born only (QA 09-18 #3 opened tags/category to page selections).
    const tagAction = bulkAction.type === 'add_tags' || bulkAction.type === 'remove_tags';
    // QA 12-18 #4 (review round 1): a bulk assign leaves family parents with
    // the Comings & Goings owner (no per-ticket question here) and says how many.
    const bulkTarget = bulkAction.value == null ? null : Number(bulkAction.value);
    const familyHeld = (t) => bulkAction.type === 'assign' && t.familyParent?.ownerTechId
      && bulkTarget !== Number(t.familyParent.ownerTechId) && (t.assignedTechId ?? null) !== bulkTarget;
    const familyKept = bulkAction.type === 'assign' ? editableSelected.filter(familyHeld).length : 0;
    const targets = tagAction ? selectedTickets : editableSelected.filter((t) => !familyHeld(t));
    const results = await Promise.allSettled(targets.map((t) => {
      if (bulkAction.type === 'assign') {
        // QA 12-21 review: the bulk away question, once answered, also answers the server's on-leave one.
        const leaveOk = bulkAwayOk.current !== null && bulkAwayOk.current === Number(bulkAction.value) ? { confirmOnLeave: true } : {};
        return (releasing || moving) && handBack && t.assignedTechId && Number(t.assignedTechId) !== Number(bulkAction.value)
          ? ticketsAPI.assign(t.id, bulkAction.value, { handBack, ...leaveOk })
          : (leaveOk.confirmOnLeave ? ticketsAPI.assign(t.id, bulkAction.value, leaveOk) : ticketsAPI.assign(t.id, bulkAction.value));
      }
      if (bulkAction.type === 'status') return ticketsAPI.setStatus(t.id, bulkAction.value);
      if (tagAction) {
        const current = (t.tags || []).map((x) => x.id);
        const next = bulkAction.type === 'add_tags'
          ? [...new Set([...current, ...bulkAction.value])]
          : current.filter((id) => !bulkAction.value.includes(id));
        return ticketsAPI.setTags(t.id, next);
      }
      if (bulkAction.type === 'set_category') return ticketsAPI.update(t.id, { internalCategoryId: bulkAction.value, internalSubcategoryId: null });
      return Promise.reject(new Error('Unsupported bulk action'));
    }));
    const failed = [];
    results.forEach((r, i) => {
      if (r.status === 'rejected') {
        failed.push({
          ref: targets[i].displayRef,
          message: r.reason?.response?.data?.message || r.reason?.message || 'failed',
        });
      }
    });
    // Bulk assign over completed AI decisions → one aggregated "why?" prompt —
    // only when the reason dialog was not shown or was skipped (a given reason already reached
    // the AI's correction loop on the server).
    if (bulkAction.type === 'assign' && bulkAction.value != null && (!handBack || isNoReasonCode(handBack.code))) {
      const overriddenIds = targets
        .filter((_, i) => results[i].status === 'fulfilled' && results[i].value?.data?.aiOverride)
        .map((t) => t.id);
      if (overriddenIds.length > 0) bulkOverride.openPrompt(overriddenIds, bulkAction.value);
    }
    setBulkResult({ ok: targets.length - failed.length, failed, skipped: tagAction ? 0 : bulkSkipCount, familyKept, label: bulkAction.label });
    setBulkBusy(false);
    bulkAwayOk.current = null;
    setBulkAction(null);
    setSelectedIds(new Set());
    setBulkPanelOpen(false);
    refreshAfterEdit();
  };

  // ---- Bulk delete (2 Oct 2026) ----
  // Mixed selection: TP-born via the TP delete, FS-born in FreshService. The
  // page walks the selection ONE ticket per request (strictly sequential —
  // FreshService's API budget is account-wide), which gives exact progress
  // and keeps every request short. A failure never stops the rest.
  const canBulkDelete = meta?.actor?.kind === 'admin' || ['admin', 'reviewer'].includes(meta?.actor?.workspaceRole);
  const deleteBlockedReason = selectedTickets.length > BULK_DELETE_MAX
    ? `Delete up to ${BULK_DELETE_MAX} tickets at a time — FreshService deletes run one by one`
    : null;
  const [bulkDelete, setBulkDelete] = useState(null); // { phase, targets, current, results }
  const openBulkDelete = () => setBulkDelete({
    phase: 'confirm',
    targets: selectedTickets.map((t) => ({ id: t.id, ref: t.displayRef || `#${t.id}`, origin: t.origin, subject: t.subject || '' })),
    current: 0,
    results: [],
  });
  const runBulkDelete = async () => {
    const targets = bulkDelete?.targets || [];
    if (!targets.length) return;
    lastLocalMutationRef.current = Date.now();
    const results = [];
    for (let i = 0; i < targets.length; i += 1) {
      const t = targets[i];
      setBulkDelete((prev) => (prev ? { ...prev, phase: 'running', current: i + 1 } : prev));
      try {
        const res = await ticketsAPI.bulkDelete([t.id]);
        const r = res.data?.results?.[0];
        results.push({ ...t, ok: Boolean(r?.ok), ...(r?.ok ? {} : { error: r?.error || 'Delete failed' }) });
      } catch (err) {
        results.push({ ...t, ok: false, error: err.response?.data?.message || err.message || 'Delete failed' });
      }
    }
    lastLocalMutationRef.current = Date.now();
    const okIds = new Set(results.filter((r) => r.ok).map((r) => r.id));
    const failed = results.filter((r) => !r.ok);
    // Deleted rows leave the list now; failed ones stay selected for a retry.
    setTickets((prev) => prev.filter((row) => !okIds.has(row.id)));
    setTotal((n) => Math.max(0, n - okIds.size));
    setSelectedIds(new Set(failed.map((r) => r.id)));
    if (targets.length > 5) {
      setBulkDelete((prev) => (prev ? { ...prev, phase: 'report', results } : prev));
    } else {
      setBulkDelete(null);
      const head = `${okIds.size} deleted`;
      showToast(
        failed.length ? `${head}, ${failed.length} failed — ${failed[0].ref}: ${failed[0].error}` : head,
        null,
        { tone: failed.length ? 'red' : 'emerald' },
      );
    }
    refreshAfterEdit();
  };

  const setSort = (field, direction) => {
    setParams({ sort: field === 'createdAt' ? null : field, dir: direction === 'desc' ? null : direction }, { resetPage: false });
    setSortMenuOpen(false);
  };
  const headerSort = (field) => {
    if (sort === field) setSort(field, dir === 'desc' ? 'asc' : 'desc');
    else setSort(field, ASC_FIRST_SORTS.has(field) ? 'asc' : 'desc');
  };
  const sortIndicator = (field) => (sort === field ? (dir === 'desc' ? ' ↓' : ' ↑') : '');

  const goPage = (p) => {
    setParams({ page: p === 1 ? null : p }, { resetPage: false });
    window.scrollTo({ top: 0, behavior: 'smooth' });
    // Docked, the list pane is the scroller (the window doesn't move).
    if (scrollWrapRef.current) scrollWrapRef.current.scrollTop = 0;
  };
  // A new page size keeps the first row on screen in view: it lands on the
  // page that now holds it.
  const changePageSize = (n) => {
    if (!PAGE_SIZE_CHOICES.includes(n) || n === pageSizePref) return;
    const firstRow = (page - 1) * pageSizePref;
    setPageSizePref(n);
    try { localStorage.setItem('tp_queue_page_size', String(n)); } catch { /* no-op */ }
    ticketsAPI.setQueuePreference('queue.pageSize', n).catch(() => { /* local mirror still applies */ });
    goPage(Math.floor(firstRow / n) + 1);
  };

  const totalPages = Math.max(1, Math.ceil(total / effectivePageSize));
  const ticketingOn = meta ? meta.nativeTicketingEnabled : true;
  // FreshService switch (25 Nov 2026): Off means FreshService-born rows are
  // imported history — no inline FreshService write-back. Default true for an
  // old cached meta (connected behaviour unchanged).
  const fsOn = meta?.freshserviceEnabled !== false;
  const isAgent = user?.role === 'agent';
  // Admin-chosen quick filter cards (Phase FC): meta.queueCards resolved
  // against the registry; hardcoded classic six until meta lands (and as the
  // fallback for legacy backends that don't send the key).
  const queueCards = useMemo(() => normalizeQueueCards(meta?.queueCards), [meta?.queueCards]);

  // Board drag-drop → the same origin-aware status flow the StatusPicker uses:
  // TP-born saves directly (undo toast); FS-born goes through the confirmed
  // FreshService write-back modal (QA 07-27 #3).
  // Is a status inside what the queue currently fetches? Segments carry
  // their own scope (mirrors buildListWhere); otherwise the rail's status
  // checkboxes decide (empty = every status).
  const statusInScope = useCallback((status) => {
    const base = baseStatusOf(statusDefs, status);
    if (segment === 'all') return statuses.length === 0 || statuses.includes(status);
    if (['open', 'unassigned', 'awaiting', 'unresolved'].includes(segment)) return ['Open', 'Pending'].includes(base);
    if (['due_today', 'overdue'].includes(segment)) return base === 'Open';
    if (segment === 'resolved') return ['Resolved', 'Closed'].includes(base);
    if (segment === 'closed') return base === 'Closed';
    return true; // deleted / noise / created_* — status-agnostic
  }, [segment, statuses, statusDefs]);
  const onBoardStatusDrop = useCallback(async (ticket, nextStatus) => {
    const isTpEditable = ticket.origin === 'ticketpulse' && ticketingOn;
    const reopen = isTerminalStatus(statusDefs, ticket.status) && !isTerminalStatus(statusDefs, nextStatus);
    const label = reopen ? `Reopen ${ticket.displayRef} → ${nextStatus}` : `${ticket.displayRef} → ${nextStatus}`;
    try {
      if (isTpEditable) {
        await ticketsAPI.setStatus(ticket.id, nextStatus);
      } else if (ticket.freshserviceTicketId && fsOn) {
        await fsStatusChange(ticket, nextStatus); // resolves after the confirm modal syncs
      } else {
        return;
      }
    } catch (err) {
      // A dismissed FS confirm rejects with 'cancelled' — nothing happened,
      // nothing to say. Anything else is a real failure and must be loud
      // (Phase MB3, QA 08-27 #6): the old bare catch turned a 400 into a
      // silent snap-back that looked like "the board is broken".
      if (err?.message === 'cancelled') return;
      refreshAfterEdit();
      // api.js re-throws an enhanced Error whose .message IS the server message
      // (response.data.message) — keep the raw axios shape as a first choice.
      showToast(err?.response?.data?.message || err?.message || `Could not move ${ticket.displayRef} to ${nextStatus}`, null, { tone: 'red' });
      return;
    }
    const undo = isTpEditable
      ? async () => { try { await ticketsAPI.setStatus(ticket.id, ticket.status); refreshAfterEdit(); } catch { /* refresh shows truth */ } }
      : null;
    // No vanish-on-success (Phase MB4): a card dropped into a column the
    // current fetch scope excludes would refetch away and look like a
    // failure. Checkbox scope → widen it (a visible, reversible URL change,
    // the same shape as the board's own "Show closed"). Segment scope can't
    // be widened in place → keep the segment and offer a one-click "Show it".
    if (!statusInScope(nextStatus)) {
      if (segment === 'all') {
        setParams({ status: [...new Set([...statuses, nextStatus])].join(',') });
        showToast(`${label} · filter widened to show it`, undo);
      } else {
        refreshAfterEdit();
        showToast(`${label} — outside the current "${segment.replace(/_/g, ' ')}" view`, undo, {
          action: { label: 'Show it', run: () => setParams({ segment: null, status: [...new Set([...openStatuses, nextStatus])].join(',') }) },
        });
      }
      return;
    }
    refreshAfterEdit();
    showToast(label, undo);
  }, [ticketingOn, fsOn, refreshAfterEdit, showToast, fsStatusChange, statusDefs, statusInScope, segment, statuses, openStatuses, setParams]);
  const sortLabel = SORT_OPTIONS.find((o) => o.value === sort)?.label || 'Last activity';

  // QA 12-18 #6: a card dropped onto the Parked column opens the park dialog
  // (the same one the ticket page uses); a parked card dropped onto Pending
  // ends the park and stays Pending.
  const onBoardParkDrop = useCallback((ticket) => setBoardPark({ ticket, busy: false, error: null }), []);
  // Review round 1: a resolved or closed card dropped on Parked says why nothing happened.
  const onBoardParkRefused = useCallback((ticket) => {
    showToast(`${ticket.displayRef} is ${ticket.status}: a resolved or closed ticket can't be parked. Reopen it first.`, null, { tone: 'red' });
  }, [showToast]);
  // Out of Parked = the ticket page's Unpark (the family wakes too). Onto
  // Pending it keeps its status; onto Open it goes back to where it was.
  // Undo parks it again with the same date and reason.
  const onBoardUnparkDrop = useCallback(async (ticket, { reopen = false } = {}) => {
    const before = await Promise.resolve().then(() => ticketsAPI.getPark(ticket.id)).then((r) => r?.data?.active || null).catch(() => null);
    try {
      await ticketsAPI.unpark(ticket.id, reopen ? {} : { keepStatus: true });
      refreshAfterEdit();
      const undo = before
        ? async () => {
          try {
            await ticketsAPI.park(ticket.id, { kind: before.kind, until: before.until, reason: before.reason, ...(before.waitingOn ? { waitingOn: before.waitingOn } : {}) });
          } catch { /* the refresh shows the truth */ }
          refreshAfterEdit();
        }
        : null;
      showToast(reopen ? `${ticket.displayRef} unparked` : `${ticket.displayRef} unparked · stays ${ticket.status}`, undo);
    } catch (err) {
      refreshAfterEdit();
      showToast(err?.response?.data?.message || err?.message || `Could not unpark ${ticket.displayRef}`, null, { tone: 'red' });
    }
  }, [refreshAfterEdit, showToast]);
  const submitBoardPark = useCallback(async (data) => {
    const ticket = boardPark?.ticket;
    if (!ticket) return;
    setBoardPark((prev) => (prev ? { ...prev, busy: true, error: null } : prev));
    try {
      await ticketsAPI.park(ticket.id, data);
      setBoardPark(null);
      refreshAfterEdit();
      // Undo: unpark — a Pending ticket stays Pending, anything else goes back to its status before.
      const wasPending = baseStatusOf(statusDefs, ticket.status) === 'Pending';
      const undo = async () => {
        try { await ticketsAPI.unpark(ticket.id, wasPending ? { keepStatus: true } : {}); } catch { /* the refresh shows the truth */ }
        refreshAfterEdit();
      };
      showToast(`${ticket.displayRef} parked`, undo);
    } catch (err) {
      setBoardPark((prev) => (prev ? { ...prev, busy: false, error: err?.response?.data?.message || err?.message || 'Park failed' } : prev));
    }
  }, [boardPark, refreshAfterEdit, showToast, statusDefs]);
  // QA 10-27 #4: each board column fetches its own statuses (the page's other
  // filters, sort and search unchanged) instead of slicing one 50-row page.
  const boardScopes = useMemo(
    () => boardColumnScopes({ statusDefs, statuses, segment, allCount: statusFilterNames.length + 1 }),
    [statusDefs, statuses, segment, statusFilterNames.length],
  );
  const boardColumns = useBoardColumns({ enabled: boardMode, baseParams: queryParams, scopes: boardScopes, refreshKey: boardRefresh });
  const boardColumnData = useMemo(() => ({ scopes: boardScopes, ...boardColumns }), [boardScopes, boardColumns]);
  const groupNames = useMemo(() => {
    const map = new Map();
    for (const g of meta?.groups || []) map.set(String(g.freshserviceId), g.name);
    return map;
  }, [meta?.groups]);

  // ---- Computed column placement (Phase QC) ----
  // Cells render in the registry's canonical DOM order (so the hardcoded md
  // templates keep today's exact projection) and are PLACED at xl+ by
  // explicit grid coordinates: `--tp-q-col` carries each visible column's
  // track index in the user's order, `--tp-q-grid` (set on the list card)
  // carries the matching template. Essentials (category/assignee/status/due)
  // always render for the md band — deselecting one only hides it at xl.
  // Focus view (17 Oct 2026): a fixed five-column set with its own tracks, no
  // pinned widths and no resize handles — it always fits the card.
  const listColumnKeys = focus ? FOCUS_COLUMN_KEYS : columnKeys;
  const listWidths = useMemo(() => (focus ? {} : colWidths), [focus, colWidths]);
  const listTracks = focus ? FOCUS_TRACKS : null;
  const colMeta = useMemo(() => {
    const ordered = listColumnKeys.filter((k) => QUEUE_COLUMNS.some((c) => c.key === k));
    // Track 1 = accent, then EVERY column — subject included — in the user's
    // order (16 Sep 2026).
    const start = new Map(ordered.map((k, i) => [k, i + 2]));
    const out = {};
    for (const col of QUEUE_COLUMNS) {
      if (col.key === 'subject') {
        const placed = start.has('subject');
        out.subject = {
          render: true,
          cls: placed ? 'qx:[grid-column:var(--tp-q-col)] qx:row-start-1' : 'qx:col-start-2 qx:row-start-1',
          headerRender: true,
          headerCls: placed ? 'qx:[grid-column:var(--tp-q-col)] qx:row-start-1' : 'qx:col-start-2 qx:row-start-1',
          style: placed ? { '--tp-q-col': start.get('subject') } : undefined,
        };
        continue;
      }
      const visible = start.has(col.key);
      const pos = visible ? 'qx:[grid-column:var(--tp-q-col)] qx:row-start-1' : '';
      const headerPos = visible ? 'qx:[grid-column:var(--tp-q-col)] qx:row-start-1' : '';
      const mdVisible = Boolean(col.mdEssential);
      out[col.key] = {
        render: visible || mdVisible,
        cls: mdVisible ? (visible ? pos : 'qx:hidden') : `hidden qx:flex ${pos}`,
        headerRender: visible || mdVisible,
        headerCls: mdVisible ? (visible ? headerPos : 'qx:hidden') : `hidden qx:flex ${headerPos}`,
        style: visible ? { '--tp-q-col': start.get(col.key) } : undefined,
      };
    }
    return out;
  }, [listColumnKeys]);
  const gridTemplate = useMemo(
    () => buildQueueGridTemplate(listColumnKeys, { widths: listWidths, floor: dense, tracks: listTracks }),
    [listColumnKeys, listWidths, dense, listTracks],
  );
  // Overflow floor (QR3): once widths are pinned the header+rows wrapper gets
  // min-width = pinned px + every other column's own floor (+36px checkbox
  // rail), and scrolls horizontally instead of crushing cells — the
  // dashboard's .tp-compact-scroll recipe (index.css:62-66) at xl. 0 (and no
  // scroll container at all) until the user actually resizes something.
  const gridMinWidth = useMemo(
    () => buildQueueGridMinWidth(listColumnKeys, { widths: listWidths, force: dense, tracks: listTracks }),
    [listColumnKeys, listWidths, dense, listTracks],
  );
  // Dense (16 Sep 2026): one line per ticket, so the list keeps its column
  // floors and scrolls sideways instead of wrapping — same wrapper as pinned
  // widths, plus a scrollbar that sticks to the bottom of the viewport.
  // Too many columns for the card (QA 09-25: Priority + State + Reopened on a
  // 1440 screen crushed the Subject track to 0 and its header ran into
  // Requester): the same scroll wrapper, with every column at its own floor.
  const floorMinWidth = useMemo(
    () => buildQueueGridMinWidth(listColumnKeys, { widths: listWidths, force: true, tracks: listTracks }),
    [listColumnKeys, listWidths, listTracks],
  );
  const [listCardWidth, setListCardWidth] = useState(0);
  const listOverflows = listCardWidth > 0 && floorMinWidth + 36 > listCardWidth;
  const widthsPinned = Object.keys(listWidths).length > 0 || dense || listOverflows;
  const listMinWidth = Math.max(gridMinWidth, listOverflows ? floorMinWidth : 0);
  // QA 10-07 #1: on a laptop (under 1280px, filter rail open) a dense list
  // took the wide list's minimum width while still drawing the tablet layout:
  // four columns, the subject stretched across the extra width, and nothing
  // to scroll to. The column layout (`qx:` classes) now follows the CARD:
  // wide enough (720px) and it is on at any window size; narrower than that
  // below 1280px, the list keeps the tablet layout and does not scroll.
  const wideByCard = listCardWidth >= QUEUE_WIDE_CARD_PX;
  const narrowCard = listCardWidth > 0 && !wideByCard
    && typeof window !== 'undefined' && window.innerWidth < 1280;
  const scrolls = widthsPinned && !narrowCard;
  const scrollWrapRef = useRef(null);
  // F (2 Oct 2026): the checkbox + subject stay put while the columns slide —
  // when the subject is the leftmost column (a reordered subject is not at
  // the edge) and the person has not switched it off.
  const pinSubject = freezeSubject && listColumnKeys.find((k) => QUEUE_COLUMNS.some((c) => c.key === k)) === 'subject';
  // Fixed working area (16 Oct 2026, Vahid): on a desktop-sized window the
  // page itself no longer scrolls. The filter rail and the list are two panes
  // that fill the height under the cards; the list keeps its toolbar, column
  // headings and pager on screen and only the rows scroll. Phones, tablets in
  // portrait and short windows keep the normal page scroll.
  const docked = useMediaQuery(DOCKED_QUERY);
  // Once the rows are scrolled the title row folds away and the six cards fold
  // into one slim line (New ticket moves to the top bar); back at the top they
  // unfold. Hysteresis (fold past 48 px, unfold at the top) and the 320 px
  // floor stop a short list from flickering between the two.
  const [cardsFolded, setCardsFolded] = useState(false);
  useEffect(() => { if (!docked) setCardsFolded(false); }, [docked]);
  // QA 10-21 #3: the slim line shows when the person chose it, or while scrolled.
  const cardsLineShown = cardsHidden || (docked && cardsFolded);
  // The view key the scroll memo is kept under (the side preview isn't part of it).
  const listViewKey = queueSearchToKeep(location.search);
  // QA 10-16 #9: where the list was scrolled to is kept for this view, so
  // coming back from a ticket (nav rail, Back) lands on the same rows.
  const scrollMemoRef = useRef({ ws: null, key: '', timer: null });
  scrollMemoRef.current.ws = workspaceId;
  scrollMemoRef.current.key = listViewKey;
  const saveListScroll = useCallback((top) => {
    const memo = scrollMemoRef.current;
    if (memo.timer) clearTimeout(memo.timer);
    memo.timer = setTimeout(() => { memo.timer = null; rememberQueueScroll(memo.ws, memo.key, top); }, 150);
  }, []);
  useEffect(() => () => { if (scrollMemoRef.current.timer) clearTimeout(scrollMemoRef.current.timer); }, []);
  const onListScroll = useCallback((e) => {
    const el = e.currentTarget;
    if (el.scrollTop <= 2) setCardsFolded(false);
    else if (el.scrollTop > 48 && el.scrollHeight - el.clientHeight > 320) setCardsFolded(true);
    saveListScroll(el.scrollTop);
  }, [saveListScroll]);
  // The filters tuck with the cards but do NOT come back just because the list
  // reached its top (Vahid, 17 Oct 2026): browsing up is not asking for them.
  // Scrolling up again once already at the top (utils/pullToReveal) does, as
  // does a drag down on a touch screen; hovering the strip still peeks.
  const [railTucked, setRailTucked] = useState(false);
  const [railPull, setRailPull] = useState(0);
  const pullRef = useRef({ wheel: initialPull(), touchY: null, idle: null });
  useEffect(() => { if (cardsFolded) setRailTucked(true); }, [cardsFolded]);
  useEffect(() => { if (!docked) setRailTucked(false); }, [docked]);
  useEffect(() => () => clearTimeout(pullRef.current.idle), []);
  const revealRail = useCallback(() => { setRailPull(0); setRailTucked(false); }, []);
  const onListWheel = useCallback((e) => {
    if (!railTucked) return;
    const pull = pullRef.current;
    const r = stepPull(pull.wheel, { deltaY: e.deltaY, deltaMode: e.deltaMode, atTop: e.currentTarget.scrollTop <= 2, now: e.timeStamp });
    pull.wheel = r.state;
    clearTimeout(pull.idle);
    if (r.reveal) { revealRail(); return; }
    setRailPull(r.progress);
    if (r.progress > 0) pull.idle = setTimeout(() => setRailPull(0), 900);
  }, [railTucked, revealRail]);
  const onListTouchStart = useCallback((e) => {
    pullRef.current.touchY = railTucked && e.currentTarget.scrollTop <= 2 ? e.touches[0]?.clientY ?? null : null;
  }, [railTucked]);
  const onListTouchMove = useCallback((e) => {
    const start = pullRef.current.touchY;
    if (start === null) return;
    const r = touchPull((e.touches[0]?.clientY ?? start) - start);
    if (r.reveal) { pullRef.current.touchY = null; revealRail(); } else setRailPull(r.progress);
  }, [revealRail]);
  const onListTouchEnd = useCallback(() => { pullRef.current.touchY = null; setRailPull(0); }, []);
  useEffect(() => {
    if (docked) return undefined;
    const onWin = () => saveListScroll(window.scrollY);
    window.addEventListener('scroll', onWin, { passive: true });
    return () => window.removeEventListener('scroll', onWin);
  }, [docked, saveListScroll]);
  // 5 Nov 2026 (QA): a sort or filter change no longer jumps the list back to
  // its top — the rows swap in place and you keep your place. Only a page
  // change (goPage) scrolls up on purpose.
  useEffect(() => {
    if (docked && scrollWrapRef.current) scrollWrapRef.current.scrollTop = 0;
  }, [docked]);
  // Restore once, on the first load that has rows for the remembered view. The
  // entry is read at mount, before this visit's own scroll events overwrite it.
  const scrollRestoredRef = useRef(false);
  const scrollEntryRef = useRef(undefined);
  if (scrollEntryRef.current === undefined && workspaceId) scrollEntryRef.current = readQueueScroll(workspaceId);
  useEffect(() => {
    if (scrollRestoredRef.current || isLoading || !tickets.length || !workspaceId) return;
    scrollRestoredRef.current = true;
    const top = recallQueueScroll(workspaceId, listViewKey, scrollEntryRef.current);
    if (!top) return;
    requestAnimationFrame(() => {
      if (docked && scrollWrapRef.current) scrollWrapRef.current.scrollTop = top;
      else if (!docked && typeof window.scrollTo === 'function') window.scrollTo({ top });
    });
  }, [isLoading, tickets.length, workspaceId, listViewKey, docked]);
  // Live drag preview (QR2): write the recomputed template straight onto the
  // list card's CSS vars — zero React renders per pointermove; the commit on
  // pointerup re-renders once with the identical values.
  const listCardRef = useRef(null);
  // Width of the list card (it mounts/unmounts with the board view and the
  // loading states), for the column-overflow check above.
  const observedCardRef = useRef(null);
  const cardObserverRef = useRef(null);
  useEffect(() => {
    const el = listCardRef.current;
    if (el === observedCardRef.current) return;
    cardObserverRef.current?.disconnect();
    observedCardRef.current = el;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const w = Math.round(entries[0]?.contentRect?.width || 0);
      setListCardWidth((prev) => (Math.abs(prev - w) > 1 ? w : prev));
    });
    ro.observe(el);
    cardObserverRef.current = ro;
  });
  useEffect(() => () => cardObserverRef.current?.disconnect(), []);
  const previewColumnWidth = useCallback((key, px) => {
    const el = listCardRef.current;
    if (!el) return;
    const widths = { ...listWidths, [key]: px };
    el.style.setProperty('--tp-q-grid', buildQueueGridTemplate(listColumnKeys, { widths }));
    el.style.setProperty('--tp-q-minw', `${buildQueueGridMinWidth(listColumnKeys, { widths }) + 36}px`);
  }, [listColumnKeys, listWidths]);
  const rowColumns = useMemo(() => QUEUE_COLUMNS.filter((c) => c.render && colMeta[c.key]?.render), [colMeta]);
  // Phase QX: with the Priority column on, the subject line drops its dot at
  // xl (the column carries dot + word); below xl the column never renders
  // (not an md essential), so the dot stays there. Mobile cards keep theirs.
  const priorityColumnOn = listColumnKeys.includes('priority');
  const headerColumns = useMemo(() => QUEUE_COLUMNS.filter((c) => c.key !== 'subject' && colMeta[c.key]?.headerRender), [colMeta]);
  const headerPad = cellPad;
  const headerCell = (col) => (
    <span key={col.key} data-qcol={col.key} data-qlabel={col.label} className={`${CELL} relative ${colMeta[col.key].headerCls} ${headerPad} ${col.headerClass || ''}`} style={colMeta[col.key].style}>
      {col.sortField ? (
        <button
          onClick={() => headerSort(col.sortField)}
          title={col.headerTitle}
          className={`tp-focus-ring uppercase tracking-wide hover:text-blue-600 dark:hover:text-blue-300 rounded ${col.headerClass === 'justify-end' ? 'text-right' : ''}`}
        >
          {col.label}{sortIndicator(col.sortField)}
        </button>
      ) : col.headerTitle ? (
        /* Unsortable but explained (State, Phase QX): the derivation lives on
           the header tooltip so the "why no sort?" question answers itself. */
        <span title={col.headerTitle} className="cursor-help">{col.label}</span>
      ) : col.label}
      {!focus && <ColumnResizeHandle
        colKey={col.key}
        label={col.label}
        minPx={col.minPx}
        value={colWidths[col.key]}
        onPreview={previewColumnWidth}
        onCommit={commitColumnWidth}
        onReset={resetColumnWidth}
      />}
    </span>
  );

  const activeFilterCount = [
    segment !== 'all', searchParams.has('status'), assignee, priority, type, origin,
    category, subcategory, group, source, createdFrom || createdTo, resolvedFrom || resolvedTo, due, noise, view, urlSearch,
  ].filter(Boolean).length;

  // The quick-segment cards and their folded one-line form share these.
  const cardsStatusScoped = Boolean(statusesRaw) && statusesRaw !== 'any';
  const cardIsActive = (key) => (key === 'all' ? (segment === 'all' && !cardsStatusScoped) : segment === key);
  // QA 10-16 #8: a card REPLACES the other filters with its own, so the list
  // is exactly the card's number. The search text, the sort and the date
  // window stay (CARD_KEEP_KEYS).
  const pickCard = (key) => setSearchParams((prev) => cardSearch(prev, key), { replace: true });
  const listShown = view !== 'scheduled' && view !== 'grouped' && !loadingBlank && !loadError && tickets.length > 0 && !boardMode;
  // Cards whose count follows the date window say which one (QA 10-16 #7);
  // read from the counts themselves, so the note never claims a window the
  // numbers were not counted in.
  // One-off "every date" for this view (setParams treats 'all' as unset).
  const showAllTime = () => setSearchParams((prev) => { const next = new URLSearchParams(prev); next.set('created', 'all'); next.delete('page'); return next; }, { replace: true });
  const cardWindowNote = (seg) => (seg.windowed && windowChoice(stats?.createdWithin) ? ` · ${windowChoice(stats.createdWithin).short}` : '');

  return (
    <div className={`tp-tickets-backdrop md:pl-[var(--tp-rail-w,58px)] ${docked ? 'flex h-[100dvh] flex-col overflow-hidden' : 'min-h-screen'}`}>
      <AppHeader
        activePage="tickets"
        titleAddon={docked && ticketingOn ? (
          /* Scrolled (16 Oct 2026, Vahid): the title row folds away, so New
             ticket rides in the top bar as a plus beside the page name. */
          <button
            type="button"
            onClick={() => navigate('/tickets/new')}
            title="New ticket"
            aria-label="New ticket"
            aria-hidden={!cardsFolded || undefined}
            tabIndex={cardsFolded ? 0 : -1}
            data-testid="header-new-ticket"
            className={`tp-focus-ring tp-head-new inline-flex h-8 w-8 items-center justify-center rounded-lg bg-primary text-primary-foreground shadow-subtle hover:bg-blue-700${cardsFolded ? '' : ' is-away'}`}
          >
            <Plus className="h-5 w-5" strokeWidth={2.5} aria-hidden="true" />
          </button>
        ) : null}
      />

      {/* pb clears the mobile bottom tab bar (QA 07-06 #11) */}
      <PullToRefresh onRefresh={() => Promise.allSettled([fetchTickets({ silent: true }), fetchStats()])} />
      <main className={applyWidth(`max-w-[2200px] mx-auto px-4 sm:px-6 animate-fadeIn ${docked ? 'flex min-h-0 w-full flex-1 flex-col pt-5 pb-4' : 'py-6 pb-20 md:pb-6'}`, layoutWidth)}>
        {/* Page header (v3.8.31): one slim row. The artwork band spent ~94 px and
            a subtitle to repeat the page you are already on; the title, the
            workspace and both actions fit on a single 33 px line. */}
        <Fold on={docked} folded={cardsFolded}><div className="flex items-center justify-between gap-2 mb-3 sm:mb-4 sm:flex-wrap sm:gap-3">
          <div className="flex items-baseline gap-x-2.5 gap-y-1 min-w-0 sm:flex-wrap">
            <h1 className="text-lg font-bold text-foreground">Tickets</h1>
            <span className="min-w-0 truncate rounded-full bg-muted px-2.5 py-0.5 text-[11.5px] font-semibold text-muted-foreground">
              {currentWorkspace?.name ? `${currentWorkspace.name} workspace` : 'Workspace'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            {ticketingOn && (
              <button
                onClick={() => navigate('/tickets/new')}
                className="tp-focus-ring inline-flex flex-shrink-0 items-center gap-1.5 sm:gap-2 px-3 sm:px-4 py-2 bg-primary text-primary-foreground text-sm font-semibold rounded-lg shadow-subtle hover:bg-blue-700 transition-colors"
              >
                <Plus className="w-4 h-4" aria-hidden="true" />
                New<span className="max-sm:sr-only"> ticket</span>
              </button>
            )}
          </div>
        </div></Fold>

        {metaError && (
          <div className="tp-card rounded-xl p-8 text-center">
            <ShieldCheck className="w-10 h-10 text-muted-foreground/50 mx-auto mb-3" aria-hidden="true" />
            <p className="text-foreground/85 font-medium">{metaError}</p>
            {isAgent && (
              <p className="text-sm text-muted-foreground mt-2">
                You can still manage your skills on <Link to="/my-competencies" className="text-blue-600 dark:text-blue-300 hover:underline">My Competencies</Link>.
              </p>
            )}
          </div>
        )}

        {!metaError && meta && !ticketingOn && (
          <div className="tp-card rounded-xl p-8 text-center mb-5">
            <Inbox className="w-10 h-10 text-muted-foreground/50 mx-auto mb-3" aria-hidden="true" />
            <p className="text-foreground font-semibold">Native ticketing is off for this workspace</p>
            <p className="text-sm text-muted-foreground mt-1 max-w-md mx-auto">
              Tickets still sync in from FreshService below. An admin can enable ticket creation in
              Settings → Workspace Management.
            </p>
          </div>
        )}

        {!metaError && (
          <>
            {/* KPI stat cards — colored icon tile + large number + label.
                The set comes from meta.queueCards (admin-configurable, Phase
                FC); the hover gear deep-links admins to the configurator. */}
            {/* Phone (12 Oct 2026): one line you swipe sideways, not a wall of six
                cards that pushed the list off the first screen. QA 10-21 #3:
                the same slim line is also a choice ("Hide the cards"), on any
                screen, and it folds in and out with the same motion. */}
            <Fold on folded={!cardsLineShown}><div className="tp-swipe-row -mx-4 mb-3 flex flex-nowrap items-baseline gap-x-5 gap-y-1 overflow-x-auto px-5 sm:mx-0 sm:flex-wrap sm:overflow-visible sm:px-1" role="group" aria-label="Quick segments" data-testid="cards-folded">
              {queueCards.map((key) => {
                const seg = QUEUE_CARD_REGISTRY[key];
                const active = cardIsActive(key);
                const count = stats?.[seg.countKey];
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => pickCard(key)}
                    aria-pressed={active}
                    className={`tp-focus-ring inline-flex items-baseline gap-1.5 rounded-md py-0.5 text-sm transition-colors ${active ? 'text-foreground' : 'text-muted-foreground hover:text-foreground'}`}
                  >
                    <span className={`font-bold tabular-nums ${seg.num}`}>{count == null ? '–' : count.toLocaleString()}</span>
                    <span className={`whitespace-nowrap ${active ? 'font-semibold underline decoration-blue-500 decoration-2 underline-offset-4' : ''}`}>{seg.label}{cardWindowNote(seg)}</span>
                  </button>
                );
              })}
              {cardsHidden && (
                <button
                  type="button"
                  onClick={toggleCards}
                  aria-expanded="false"
                  data-testid="cards-show"
                  className="tp-focus-ring inline-flex flex-shrink-0 items-center gap-1 self-center rounded-md py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                >
                  <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                    Show the cards
                </button>
              )}
            </div></Fold>
            <Fold on folded={cardsLineShown} padded><div className="relative group/cards tp-swipe-row -mx-4 flex gap-2 overflow-x-auto px-4 pb-1 mb-3 sm:mx-0 sm:grid sm:grid-cols-3 sm:gap-3 sm:overflow-visible sm:px-0 sm:pb-0 sm:mb-4 lg:grid-cols-6" role="group" aria-label="Quick segments">
              {queueCards.map((key, cardIndex) => {
                const seg = QUEUE_CARD_REGISTRY[key];
                // Phone: "Mine" sits second — the rail's My open view, one tap
                // away. Second, not first, so the row does not jump sideways
                // when it arrives with the queue meta.
                const mineTile = cardIndex === 0 && myTechId ? (
                  <button
                    type="button"
                    onClick={() => setParams({ assignee: assignee === String(myTechId) ? null : String(myTechId) })}
                    aria-pressed={assignee === String(myTechId)}
                    data-testid="phone-mine"
                    className={`tp-focus-ring flex flex-shrink-0 snap-start items-center gap-2 rounded-xl border bg-card px-2.5 py-2 text-left transition-all sm:hidden ${
                      assignee === String(myTechId) ? 'border-blue-300 dark:border-blue-500/40 ring-2 ring-inset ring-blue-400/40 shadow-soft' : 'border-border/60 shadow-subtle'
                    }`}
                  >
                    <span className="inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg bg-blue-50 text-blue-600 dark:bg-blue-500/15 dark:text-blue-300">
                      <UserRound className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <span className="whitespace-nowrap text-sm font-semibold text-foreground">Mine</span>
                  </button>
                ) : null;
                // "All tickets" only lights up when the view really is all
                // statuses: a deep link like ?status=Open (the daily brief's
                // workload links) filters the list, and a lit "All" card made
                // that look like the filter hadn't applied (Vahid, 23 Sep).
                const statusScoped = Boolean(statusesRaw) && statusesRaw !== 'any';
                const active = key === 'all' ? (segment === 'all' && !statusScoped) : segment === key;
                const count = stats?.[seg.countKey];
                const Icon = seg.Icon;
                return (
                  <Fragment key={key}>
                    <button
                    // "All tickets" widens the status scope to match its count
                    // (every non-Deleted/Spam status, like the rail's view) —
                    // clearing to the Open+Pending default made the card lie
                    // (QA 08-04 #1). Other cards carry their own segment scope.
                      onClick={() => pickCard(key)}
                      aria-pressed={active}
                      className={`tp-focus-ring flex flex-shrink-0 snap-start items-center gap-2 sm:gap-3 text-left px-2.5 py-2 sm:px-3.5 sm:py-3 rounded-xl bg-card border transition-all sm:flex-shrink ${
                        active ? 'border-blue-300 dark:border-blue-500/40 ring-2 ring-inset sm:ring-offset-0 ring-blue-400/40 shadow-soft' : 'border-border/60 shadow-subtle hover:border-border hover:shadow-soft'
                      }`}
                    >
                      <span className={`h-7 w-7 sm:h-10 sm:w-10 rounded-lg inline-flex items-center justify-center flex-shrink-0 ${seg.tile}`}>
                        <Icon className="w-4 h-4 sm:w-5 sm:h-5" aria-hidden="true" />
                      </span>
                      <span className="min-w-0">
                        <span className={`block text-lg sm:text-2xl font-bold leading-none tabular-nums ${seg.num}`}>
                          {count == null ? '–' : count.toLocaleString()}
                        </span>
                        <span className="block whitespace-nowrap text-[11px] font-medium text-muted-foreground sm:truncate mt-0.5 sm:mt-1" title={cardWindowNote(seg) ? `${seg.label}: finished tickets from the last ${windowChoice(stats?.createdWithin)?.label}, plus all open work` : seg.hint}>{seg.label}{cardWindowNote(seg)}</span>
                      </span>
                    </button>
                    {mineTile}
                  </Fragment>
                );
              })}
              {wsRole === 'admin' && (
                <Link
                  to="/settings#ticket-ops"
                  aria-label="Customize quick filter cards"
                  title="Customize which six cards show here (Settings → Ticket Ops)"
                  className="tp-focus-ring absolute -top-2 right-6 z-10 hidden p-1.5 rounded-full bg-card border border-border shadow-subtle text-muted-foreground/75 hover:text-blue-600 dark:hover:text-blue-300 hover:border-blue-200 dark:hover:border-blue-500/30 opacity-0 group-hover/cards:opacity-100 focus:opacity-100 transition-opacity sm:block"
                >
                  <Settings2 className="w-3.5 h-3.5" aria-hidden="true" />
                </Link>
              )}
              {/* QA 10-21 #3: fold the cards into the slim line, remembered per person. */}
              <button
                type="button"
                onClick={toggleCards}
                aria-expanded="true"
                aria-label="Hide the cards"
                title="Hide the cards (show one line of counts)"
                data-testid="cards-hide"
                className="tp-focus-ring flex flex-shrink-0 snap-start items-center justify-center rounded-xl border border-border/60 bg-card px-2.5 text-muted-foreground shadow-subtle hover:text-foreground sm:absolute sm:-top-2 sm:-right-2 sm:z-10 sm:rounded-full sm:p-1.5 sm:opacity-60 sm:hover:opacity-100 sm:focus:opacity-100"
              >
                <ChevronUp className="h-4 w-4 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
              </button>
            </div></Fold>

            {/* Docked filter rail | main column (rail width animates; the grid
                auto track follows, so collapsing reclaims the space smoothly) */}
            <div className={docked ? 'grid min-h-0 flex-1 grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] gap-4' : 'lg:grid lg:grid-cols-[auto_minmax(0,1fr)] lg:gap-4 lg:items-start'}>
              <TicketFilterRail meta={meta} stats={stats} facets={facets} canSeeAi={canSeeAi} docked={docked} tucked={docked && railTucked} pull={docked && railTucked && !cardsFolded ? railPull : null} createdWindow={createdWin} onCreatedWindow={pickCreatedWindow} />

              <div className={docked ? 'flex min-h-0 min-w-0 flex-col' : 'min-w-0'}>
                {/* The requester filter is a rail section + a chip in this bar
                    (QA 10-27 #5); the old "Showing tickets from …" banner went. */}
                <ActiveFilterBar meta={meta} />
                {/* One toolbar row (16 Sep 2026): layout controls on the left, the
                    AI-approval worklist and pagination on the right. On desktop the
                    search box lives in the app header; phones keep it here. */}
                <div className="flex flex-wrap items-center gap-2 mb-3">
                  <button
                    onClick={() => setMobileFilters(true)}
                    className="tp-focus-ring lg:hidden relative inline-flex items-center gap-1.5 px-3 min-h-[44px] py-2 text-sm font-medium text-muted-foreground bg-card border border-border rounded-lg order-1"
                  >
                    <ListFilter className="w-4 h-4" aria-hidden="true" />
                    Filters
                    {activeFilterCount > 0 && (
                      <span className="inline-flex items-center justify-center min-w-[16px] h-4 px-1 rounded-full bg-blue-600 text-white text-[10px] font-bold">
                        {activeFilterCount}
                      </span>
                    )}
                  </button>
                  <TicketSearchBox
                    className="md:hidden order-first basis-full min-w-0"
                    shortcut={false}
                    value={search}
                    onChange={setSearch}
                    onApply={(q) => { setSearch(q); setParams({ q: q || null }); }}
                    onSeeAll={(q, opts) => navigate(searchPageHref(q, opts), { state: { commit: Date.now() } })}
                    onViewAll={(q, opts) => { setSearch(q); setSearchParams(new URLSearchParams(viewAllSearch(q, opts))); }}
                    onOpenTicket={(id, { newTab } = {}) => { if (newTab) openTicket(id); else openPreview(id); }}
                    onOpenRequester={(r) => navigate(`/requesters/${r.id}`, { state: { from: `${location.pathname}${location.search}` } })}
                    onOpenAgent={(a) => navigate(`/technician/${a.id}`)}
                    onOpenTask={(task) => { if (task?.ticket?.id) openTicket(`${task.ticket.id}?tab=tasks`); }}
                    // A department row lists every ticket mentioning it on the
                    // dropdown's scope (all statuses, its created window) — the
                    // same place the page and the header send it.
                    onFilterDepartment={(name, opts) => { setSearch(name); setSearchParams(new URLSearchParams(viewAllSearch(name, opts))); }}
                  />
                  {/* View — two list densities plus the drag-drop board
                      (Open / Pending / Closed columns, QA 07-27 #3). Roomy was
                      retired 17 Oct 2026. Every control in this row is 36px
                      tall (h-9) since then; the force-refresh button went too
                      (the list is live and phones keep pull-to-refresh). */}
                  <div className="hidden md:inline-flex order-2 h-9 items-stretch rounded-lg border border-input bg-card overflow-hidden" role="group" aria-label="View layout">
                    {[
                      { key: 'dense', Icon: AlignJustify, label: 'Dense', hint: 'The tightest rows and smaller type — the most tickets on one screen.' },
                      { key: 'compact', Icon: Rows4, label: 'Compact', hint: 'Type folds into the title — one tight line per ticket. Best for scanning.' },
                      { key: 'focus', Icon: FocusIcon, label: 'Focus', hint: 'Only what you act on — subject, status, owner, due, updated — with room for the subject. Requester and category sit under the title.' },
                      { key: 'board', Icon: Columns3, label: 'Board', hint: 'Open / Pending / Closed columns — drag a card to change its status (Ticket Pulse tickets save directly; FreshService tickets confirm first).' },
                    ].map(({ key, Icon, label, hint }) => (
                      <button
                        key={key}
                        onClick={() => setLayout(key)}
                        aria-pressed={layout === key}
                        title={hint}
                        className={`tp-focus-ring inline-flex items-center gap-1.5 px-2.5 text-xs font-semibold transition-colors ${layout === key ? 'bg-blue-50 dark:bg-blue-500/15 text-blue-600 dark:text-blue-300' : 'text-muted-foreground/75 hover:text-muted-foreground hover:bg-muted/50'}`}
                      >
                        <Icon className="w-4 h-4" aria-hidden="true" />
                        {label}
                      </button>
                    ))}
                  </div>
                  {/* Phone: pick several tickets, then act on them from the bar
                      that rises above the tab bar (desktop uses the row boxes). */}
                  {!boardMode && !panelView && (
                    <button
                      type="button"
                      onClick={() => { if (phoneSelect || selectedIds.size > 0) { setPhoneSelect(false); setSelectedIds(new Set()); setQueryScope(null); } else { setPhoneSelect(true); setSwipedId(null); } }}
                      aria-pressed={phoneSelect || selectedIds.size > 0}
                      aria-label={phoneSelect || selectedIds.size > 0 ? 'Stop selecting tickets' : 'Select tickets'}
                      data-testid="phone-select-toggle"
                      className={`tp-focus-ring order-2 inline-flex min-h-[44px] items-center justify-center rounded-lg border px-2.5 py-2 md:hidden ${phoneSelect || selectedIds.size > 0 ? 'border-blue-300 bg-blue-50 text-blue-700 dark:border-blue-500/40 dark:bg-blue-500/15 dark:text-blue-200' : 'border-input bg-card text-muted-foreground'}`}
                    >
                      <ListChecks className="h-4 w-4" aria-hidden="true" />
                    </button>
                  )}
                  <div ref={sortMenuRef} className="relative order-2">
                    <button
                      onClick={() => setSortMenuOpen((v) => !v)}
                      aria-expanded={sortMenuOpen}
                      className="tp-focus-ring inline-flex h-9 items-center gap-1.5 text-sm bg-card border border-input rounded-lg px-2.5 text-foreground/85 hover:border-blue-300 dark:hover:border-blue-500/40"
                    >
                      {dir === 'desc'
                        ? <ArrowDownWideNarrow className="w-4 h-4 text-muted-foreground/75" aria-hidden="true" />
                        : <ArrowUpNarrowWide className="w-4 h-4 text-muted-foreground/75" aria-hidden="true" />}
                      {sortLabel}
                    </button>
                    {sortMenuOpen && (
                      <div className="absolute right-0 top-full mt-1 z-20 w-48 tp-card rounded-lg shadow-soft p-1 animate-popIn" role="menu">
                        {SORT_OPTIONS.map((o) => (
                          <button
                            key={o.value}
                            onClick={() => setSort(o.value, sort === o.value ? dir : (ASC_FIRST_SORTS.has(o.value) ? 'asc' : 'desc'))}
                            className={`tp-focus-ring w-full text-left px-2.5 py-1.5 text-sm rounded-md hover:bg-blue-50 dark:hover:bg-blue-500/15 ${sort === o.value ? 'font-semibold text-blue-700 dark:text-blue-200' : 'text-muted-foreground'}`}
                            role="menuitem"
                          >
                            {o.label}{sort === o.value ? (dir === 'desc' ? ' ↓' : ' ↑') : ''}
                          </button>
                        ))}
                        <div className="border-t border-border/60 my-1" />
                        <button
                          onClick={() => setSort(sort, dir === 'desc' ? 'asc' : 'desc')}
                          className="tp-focus-ring w-full text-left px-2.5 py-1.5 text-sm rounded-md hover:bg-blue-50 dark:hover:bg-blue-500/15 text-muted-foreground"
                          role="menuitem"
                        >
                          Switch to {dir === 'desc' ? 'ascending' : 'descending'}
                        </button>
                      </div>
                    )}
                  </div>
                  {/* Date window (QA 10-16 #7): small, beside sort; the rail's
                      Created section shows the same choice. */}
                  <CreatedWindowControl
                    className="hidden sm:inline-flex order-2 h-9"
                    value={createdWin.key}
                    custom={createdWin.custom}
                    onPick={pickCreatedWindow}
                  />
                  {/* Columns customizer (Phase QC) — list layouts only; the
                      board's columns are statuses, not these. Desktop-only:
                      custom columns apply at xl+ and mobile keeps its cards.
                      Last in the row (17 Oct 2026) so switching to the board,
                      which hides it, moves nothing else. */}
                  {/* QA 10-28 #3: Focus keeps the menu for its switches; the column list is fixed there. */}
                  {!boardMode && (
                    <div className="hidden md:block order-2">
                      <QueueColumnsMenu fixedKeys={focus ? FOCUS_COLUMN_KEYS : null} value={columnKeys} onChange={updateColumns} hasCustomWidths={hasCustomWidths} onResetWidths={resetAllWidths} columnMap={columnMap} onColumnMapChange={updateColumnMap} sideArrows={sideArrows} onSideArrowsChange={updateSideArrows} freezeSubject={freezeSubject} onFreezeSubjectChange={updateFreezeSubject} />
                    </div>
                  )}
                  {/* Right end: AI-approval worklist connector + pagination */}
                  {!panelView && !loadingBlank && !loadError && (tickets.length > 0 || (canSeeAi && (stats?.awaitingApproval || 0) > 0) || heldCount > 0 || triageOn) && (
                    <div className="order-2 ml-auto flex flex-wrap items-center gap-2">
                      {/* Held e-mail (17 Oct 2026): in this row instead of a row of
                          its own. Since 11 Nov 2026 it opens the Mail review page
                          (/tickets/mail-review), not a popup. Hidden when empty. */}
                      {(heldCount > 0 || triageOn) && (
                        <button
                          type="button"
                          onClick={() => navigate('/tickets/mail-review')}
                          title="E-mails Ticket Pulse held for a person to file: replies it could not match, bursts from one sender, and mail it could not file"
                          className="tp-focus-ring inline-flex h-9 items-center gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-3 text-xs font-semibold text-amber-800 hover:bg-amber-100 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/20"
                          data-testid="held-replies-pill"
                        >
                          <MailQuestion className="h-4 w-4" aria-hidden="true" />
                          Mail review
                          {heldCount > 0 && (
                            <>
                              <span className="tabular-nums">· {heldCount}</span>
                              <span className="sr-only"> held {heldCount === 1 ? 'e-mail' : 'e-mails'}</span>
                            </>
                          )}
                        </button>
                      )}
                      {/* QA 12-03 #1: never for a viewer the workspace hides AI from. */}
                      {canSeeAi && (stats?.awaitingApproval || 0) > 0 && (
                        <button
                          onClick={() => setParams({ aiState: aiState === 'suggested' ? null : 'suggested', segment: null })}
                          aria-pressed={aiState === 'suggested'}
                          className={`tp-focus-ring inline-flex h-9 items-center gap-1.5 pl-2.5 pr-3 rounded-lg border text-xs font-semibold transition-colors ${
                            aiState === 'suggested'
                              ? 'border-indigo-400 bg-indigo-100 dark:bg-indigo-500/20 text-indigo-800 dark:text-indigo-200'
                              : 'border-indigo-200 dark:border-indigo-500/30 bg-indigo-50/80 dark:bg-indigo-500/10 text-indigo-700 dark:text-indigo-200 hover:bg-indigo-100 dark:hover:bg-indigo-500/20'
                          }`}
                          title={aiState === 'suggested'
                            ? 'Showing tickets awaiting your AI-suggestion approval — click to clear'
                            : 'Filter to tickets whose AI recommendation is waiting for your decision'}
                        >
                          <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                          {stats.awaitingApproval} awaiting AI approval
                          {aiState === 'suggested'
                            ? <X className="w-3 h-3" aria-hidden="true" />
                            : <ChevronRight className="w-3 h-3" aria-hidden="true" />}
                        </button>
                      )}
                      {tickets.length > 0 && (
                        <>
                          {/* Phone: the count only; the full pager sits under the list. */}
                          {/* The board has no pages (each column loads more, QA 10-27 #4): the count only. */}
                          <span className={`text-xs tabular-nums text-muted-foreground ${boardMode ? '' : 'sm:hidden'}`} data-testid="queue-count-phone">{total.toLocaleString()} ticket{total === 1 ? '' : 's'}</span>
                          {/* Docked: the pager under the list is always on screen, and this
                              copy wrapped to a row of its own on a laptop. */}
                          {!boardMode && (
                            <div className={docked && listShown ? 'hidden' : 'hidden sm:block'}>
                              <Pagination page={page} totalPages={totalPages} total={total} pageSize={effectivePageSize} onPage={goPage} compact />
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>

                {/* Results — the peek is a fixed overlay drawer, so nothing here reflows */}
                {/* Docked: the list manages its own scroll (headings and pager stay put);
                    every other result (board, scheduled, grouped, empty) scrolls here. */}
                <div className={docked ? `relative flex min-h-0 flex-1 flex-col ${listShown ? '' : 'overflow-y-auto settings-scrollbar'}` : 'relative'}>
                  {swipeHint && !panelView && !boardMode && !loadingBlank && tickets.length > 0 && (
                    <p className="mb-2 flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground md:hidden" data-testid="swipe-hint">
                      <span className="min-w-0 flex-1">Slide a ticket to the left for Mine, Resolve and Select. Tap its status to change it.</span>
                      <button type="button" onClick={dismissSwipeHint} className="tp-focus-ring flex-shrink-0 rounded-md px-2 py-1 font-semibold text-primary">Got it</button>
                    </p>
                  )}
                  {(pendingCount > 0 || refreshState !== 'idle') && !panelView && (
                    <LiveUpdatePill count={pendingCount} state={refreshState} onApply={applyPendingUpdates} />
                  )}

                  {/* FR 09-09: results ARE showing, but a filter is hiding
                      more of them. Only while a text search is running — on the
                      plain default view this would permanently report the
                      16,000 closed tickets we deliberately do not show. */}
                  {!loadingBlank && urlSearch && tickets.length > 0 && !panelView && (
                    <FilterReliefNotice relief={relief} variant="inline" onWiden={widenFilters} />
                  )}

                  {/* Says "Updating results" while rows are kept on screen for a refetch. */}
                  <span aria-live="polite" aria-atomic="true" className="sr-only" data-testid="queue-refetch-status">
                    {refetchDimmed && view !== 'scheduled' && view !== 'grouped' ? 'Updating results' : ''}
                  </span>

                  {view === 'scheduled' ? (
                    <ScheduledTicketsPanel ticketingOn={ticketingOn} />
                  ) : view === 'grouped' ? (
                    <GroupedTicketsPanel />
                  ) : loadingBlank ? (
                    <div className="tp-card rounded-xl p-16 flex items-center justify-center">
                      <Activity className="w-8 h-8 animate-spin motion-off:animate-none text-blue-600 dark:text-blue-300" aria-label="Loading tickets" />
                    </div>
                  ) : loadError ? (
                    <div className="tp-card rounded-xl p-8 text-center">
                      <AlertCircle className="w-8 h-8 text-red-400 mx-auto mb-2" aria-hidden="true" />
                      <p className="text-foreground/85">{loadError}</p>
                      <button onClick={() => fetchTickets()} className="tp-focus-ring mt-3 px-3 py-1.5 text-sm font-medium text-blue-700 dark:text-blue-200 bg-blue-50 dark:bg-blue-500/15 border border-blue-200 dark:border-blue-500/30 rounded-lg hover:bg-blue-100 dark:hover:bg-blue-500/20">
                        Try again
                      </button>
                    </div>
                  ) : tickets.length === 0 ? (
                    <div className="tp-card rounded-xl p-12 text-center">
                      <HolidayEmpty fallback={<Inbox className="w-10 h-10 text-muted-foreground/50 mx-auto mb-3" aria-hidden="true" />} />
                      <p className="text-foreground/85 font-medium">No tickets match these filters</p>
                      <p className="text-sm text-muted-foreground mt-1">
                        {relief?.groups?.length
                          ? 'Something matches — a filter is in the way.'
                          : 'Try a different segment or clear the filters in the rail.'}
                      </p>
                      <FilterReliefNotice
                        relief={relief}
                        variant="empty"
                        onWiden={widenFilters}
                        onClearFilters={clearFiltersKeepingSearch}
                      />
                      {createdWin.applied && (
                        <p className="mt-3 text-xs text-muted-foreground" data-testid="window-empty-note">
                          Finished tickets created before the last {windowChoice(createdWin.key)?.label} are hidden.{' '}
                          <button type="button" onClick={showAllTime} className="tp-focus-ring rounded font-semibold text-primary hover:underline">
                            Show all time
                          </button>
                        </p>
                      )}
                    </div>
                  ) : boardMode ? (
                    <>
                      <TicketBoard
                        tickets={tickets}
                        ticketingOn={ticketingOn}
                        fsEnabled={fsOn}
                        statusDefs={statusDefs}
                        slaCalendarAware={meta?.slaCalendarAware === true}
                        onCardClick={onRowClick}
                        onCardDoubleClick={onRowDoubleClick}
                        onStatusDrop={onBoardStatusDrop}
                        onParkDrop={onBoardParkDrop}
                        onUnparkDrop={onBoardUnparkDrop}
                        onParkRefused={onBoardParkRefused}
                        columnData={boardColumnData}
                      />
                      {/* No pager: each column loads more on its own (QA 10-27 #4). */}
                    </>
                  ) : (
                    /* --tp-q-grid: the ONE computed xl template header + rows
                       share (Phase QC) — set once here, read via the GRID_*
                       classes, so the two can never drift. */
                    <div
                      ref={listCardRef}
                      aria-busy={refetching || undefined}
                      data-refetching={refetchDimmed ? 'true' : undefined}
                      className={`tp-card rounded-xl overflow-hidden ${wideByCard ? 'tp-q-wide' : ''} ${docked ? 'flex min-h-0 flex-1 flex-col' : ''}`}
                      style={{ '--tp-q-grid': gridTemplate, '--tp-q-minw': `${listMinWidth + 36}px` }}
                    >
                      {/* Overflow wrapper (QR3): only once widths are pinned —
                          header + rows share ONE horizontal scroll container
                          (the dashboard .tp-compact-scroll recipe,
                          index.css:62-66) with the computed min-width floor,
                          so cells never collapse below minPx when the pinned
                          total outgrows the card (filter-rail expansion).
                          Untouched users keep today's exact non-scrolling DOM
                          behavior (and the last row's inline dropdowns keep
                          their room over the pagination footer). */}
                      {/* The wrapper scrolls but shows NO bar of its own — the sticky
                          proxy under the rows is the one scrollbar (a second one
                          appeared at the foot, 16 Sep 2026). */}
                      {/* md, not xl (QA 09-21 #12): an iPad is 1024–1180 px wide and had no
                          way to reach the columns past the edge. */}
                      <QueueSideScroll targetRef={scrollWrapRef} pinned={pinSubject && scrolls} showMap={columnMap && scrolls} arrows={sideArrows} frameClassName={docked ? 'flex min-h-0 flex-1 flex-col' : ''} deps={[tickets.length, gridTemplate, scrolls, layout, wideByCard, docked]}>
                        {/* Docked: this one box scrolls both ways with its own bars, and the
                            column headings stick to its top (.tp-q-docked in index.css). */}
                        <div
                          ref={scrollWrapRef}
                          onScroll={docked ? onListScroll : undefined}
                          onWheel={docked && railTucked ? onListWheel : undefined}
                          onTouchStart={docked && railTucked ? onListTouchStart : undefined}
                          onTouchMove={docked && railTucked ? onListTouchMove : undefined}
                          onTouchEnd={docked && railTucked ? onListTouchEnd : undefined}
                          data-testid="queue-scroll"
                          className={docked
                            ? `tp-q-docked min-h-0 flex-1 overflow-y-auto settings-scrollbar ${scrolls ? `overflow-x-auto overscroll-x-contain ${pinSubject ? 'tp-q-pin' : ''}` : 'overflow-x-hidden'}`
                            : (scrolls ? `md:overflow-x-auto overscroll-x-contain tp-scrollbar-none ${pinSubject ? 'tp-q-pin' : ''}` : '')}
                        >
                          <div className={scrolls ? 'md:min-w-[var(--tp-q-minw)]' : ''}>
                            {/* Header */}
                            <div className="tp-q-head hidden md:flex items-stretch border-b border-border bg-muted/40">
                              <span className="tp-pin tp-pin-0 flex items-center justify-center w-9 flex-shrink-0">
                                <input
                                  type="checkbox"
                                  checked={allSelected}
                                  onChange={toggleSelectAll}
                                  aria-label="Select all tickets on this page"
                                  title="Select page"
                                  className="tp-focus-ring rounded border-input text-blue-600 dark:text-blue-300"
                                />
                              </span>
                              <div className={`flex-1 ${GRID_COMPACT} text-[11px] font-semibold uppercase tracking-wide text-muted-foreground/75`}>
                                <span aria-hidden="true" className="tp-pin tp-pin-accent self-stretch" />
                                <span data-qcol="subject" data-qlabel="Subject" data-pin-end="" className={`${CELL} tp-pin tp-pin-subject relative ${cellPad} ${colMeta.subject.headerCls}`} style={colMeta.subject.style}>
                                  <button onClick={() => headerSort('subject')} className="tp-focus-ring uppercase tracking-wide hover:text-blue-600 dark:hover:text-blue-300 rounded">
                                  Subject{sortIndicator('subject')}
                                  </button>
                                  {refetchDimmed && (
                                    <Activity
                                      className="ml-1.5 h-3.5 w-3.5 flex-shrink-0 animate-spin motion-off:animate-none text-primary"
                                      aria-hidden="true"
                                      data-testid="queue-refetch-spinner"
                                    />
                                  )}
                                  {!focus && <ColumnResizeHandle
                                    colKey="subject"
                                    label="Subject"
                                    minPx={QUEUE_COLUMNS[0].minPx}
                                    value={colWidths.subject}
                                    onPreview={previewColumnWidth}
                                    onCommit={commitColumnWidth}
                                    onReset={resetColumnWidth}
                                  />}
                                </span>
                                {headerColumns.map(headerCell)}
                              </div>
                            </div>

                            {/* Row dividers ride the --border token (Phase QX, QA 08-27 #4):
                              slate-100 on white measured ≈1.08:1 — invisible on most
                              panels; the token (214 32% 88%) lands ≈1.25:1. Decorative
                              lines, so this is "measurably more visible", not a WCAG
                              claim. Mobile cards share these <li>s — one change, both. */}
                            {/* Dimmed (never below 60 %) while a refetch runs; rows stay clickable. */}
                            <ul className={`divide-y divide-border transition-opacity duration-200 ease-out motion-off:transition-none ${refetchDimmed ? 'opacity-60' : ''}`} data-density={layout}>
                              {tickets.map((ticket, rowIndex) => {
                                const previewing = previewId === ticket.id;
                                // The AI assignment pipeline is deciding this ticket RIGHT NOW —
                                // the row gets a live indigo aura so watchers see it happening.
                                // Held rows (run done, assignee write-back still in flight) stay
                                // live so the treatment runs straight through to the name + flash.
                                const aiLive = (ticket.ai?.state === 'analyzing' || aiHoldIds.has(ticket.id)) && !manualWinIds.has(ticket.id);
                                // Post-refresh flash: this row just arrived / changed.
                                const fx = rowFx.get(ticket.id) || null;
                                // Left accent bar: blue when this row is the open preview (focus without
                                // washing the whole row), flowing indigo while AI is assigning, blue for
                                // fresh arrivals, otherwise the priority strip for High/Urgent.
                                const accent = previewing
                                  ? 'bg-blue-500'
                                  : aiLive ? 'tp-ai-accent'
                                    : fx === 'new' ? 'bg-blue-400'
                                      : ticket.priority >= 3 ? (PRIORITY_STRIP_COLORS[ticket.priority] || 'bg-transparent') : 'bg-transparent';
                                const isEditable = ticket.origin === 'ticketpulse' && ticketingOn;
                                // FS-born rows can be reassigned too, via a confirmed FreshService write-back.
                                // Not while the workspace's FreshService is off (imported history).
                                const fsRowEditable = ticket.origin !== 'ticketpulse' && Boolean(ticket.freshserviceTicketId) && fsOn;
                                const resolvedLike = isTerminalStatus(statusDefs, ticket.status);
                                // Deleted/Spam are removed — no SLA/due date applies.
                                const removedLike = ['Deleted', 'Spam'].includes(ticket.status);
                                const mobileAssignable = isEditable || fsRowEditable;
                                // Assignee not in the active team list = deactivated / FS-only (read-only here).
                                const assigneeReadOnly = ticket.assignedTech
                                && !(meta?.technicians || []).some((t) => t.id === ticket.assignedTechId);

                                // ---- Row cell pieces: one tight line, type folded into the
                                //      title. ----
                                const typePill = <TypePill type={ticket.ticketType} />;
                                const priorityDot = isEditable
                                  ? <InlinePriorityPicker ticket={ticket} onChanged={refreshAfterEdit} />
                                  : <PriorityDot priority={ticket.priority} title={`Priority: ${PRIORITY_LABELS[ticket.priority] || ticket.priority} — ${fsOn ? 'synced from FreshService, read-only here' : 'imported from FreshService, read-only'}`} />;
                                const priorityEl = priorityColumnOn
                                  ? <span className="qx:hidden inline-flex" data-testid="subject-priority-dot">{priorityDot}</span>
                                  : priorityDot;
                                // Real anchor (QA 08-07 #7): right-click → "Open in
                                // new tab" and modified clicks work natively; a plain
                                // left-click preventDefaults into the peek flow.
                                const ticketHref = `/tickets/${ticket.id}`;
                                const subjectBtn = (
                                  <Link
                                    to={ticketHref}
                                    state={linkState}
                                    onClick={(e) => { e.stopPropagation(); if (isModifiedClick(e)) return; e.preventDefault(); onRowClick(ticket.id); }}
                                    onDoubleClick={(e) => { e.stopPropagation(); e.preventDefault(); onRowDoubleClick(ticket.id); }}
                                    className={`tp-focus-ring rounded text-left font-medium text-foreground truncate min-w-0 ${dense ? 'text-[12.5px]' : 'text-sm'}`}
                                  >
                                    {ticket.subject || '(no subject)'}
                                  </Link>
                                );
                                const subjectChips = (
                                  <>
                                    {fx === 'new' && (
                                      <span className="tp-new-chip shrink-0 inline-flex items-center px-1.5 py-0.5 rounded-full bg-blue-600 text-white text-[9px] font-extrabold tracking-widest uppercase" aria-hidden="true">
                                      New
                                      </span>
                                    )}
                                    {ticket.isExternal && <ExternalChip />}
                                    {/* MEGA 11-14 Part H: rows that mention me; hover says who and when. */}
                                    <MentionMark mentions={ticket.mentionsOfMe} />
                                    {ticket.solutionVerifiedAt && <SolutionMark />}
                                    <ApprovalMark approval={ticket.approvalState} />
                                    {ticket.parkedUntil && <ParkedMark until={ticket.parkedUntil} kind={ticket.parkKind} />}
                                    <OccurrenceMark ticket={ticket} />
                                    <StateChip state={ticket.stateChip} />
                                    {/* QA 11-09 #5: closed into another ticket — where the conversation went. */}
                                    <CombinedIntoMark into={ticket.combinedInto} onOpen={(id) => onRowClick(id)} />
                                    {ticket.hasProposedReply && (
                                      <span
                                        className="shrink-0 inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-indigo-50 dark:bg-indigo-500/15 border border-indigo-200 dark:border-indigo-500/30 text-[9px] font-bold text-indigo-600 dark:text-indigo-300 uppercase tracking-wide"
                                        title="A workflow-drafted reply is waiting for approval on this ticket"
                                      >
                                        <Sparkles className="w-2.5 h-2.5" aria-hidden="true" /> Draft
                                      </span>
                                    )}
                                    {presenceMap[ticket.id]?.length > 0 && (
                                      <span
                                        className="shrink-0 w-2 h-2 rounded-full bg-violet-500 ring-2 ring-violet-200 dark:ring-violet-500/30"
                                        title={`Viewing now: ${presenceMap[ticket.id].map((v) => v.name).join(', ')}`}
                                        role="img"
                                        aria-label={`Being viewed by ${presenceMap[ticket.id].map((v) => v.name).join(', ')}`}
                                      />
                                    )}
                                    {(ticket.tags || []).slice(0, 3).map((tag) => (
                                      <TagChip key={tag.id} tag={tag} size="xs" className="shrink-0" />
                                    ))}
                                    {(ticket.tags || []).length > 3 && (
                                      <span className="shrink-0 text-[10px] text-muted-foreground/75" title={ticket.tags.slice(3).map((t) => t.name).join(', ')}>
                                      +{ticket.tags.length - 3}
                                      </span>
                                    )}
                                    {/* Featured custom field (Phase 2): quiet slate chip on rows with a value */}
                                    {featuredDef && <FeaturedFieldChip def={featuredDef} value={ticket.customFields?.[featuredDef.key]} />}
                                  </>
                                );
                                const subjectMeta = (
                                  <span className="block w-full text-[11px] text-muted-foreground/75 truncate pl-4">
                                    {/* Ref is an anchor too (QA 08-07 #7) — same
                                      modifier-aware behavior as the subject. */}
                                    <Link
                                      to={ticketHref}
                                      state={linkState}
                                      onClick={(e) => { e.stopPropagation(); if (isModifiedClick(e)) return; e.preventDefault(); onRowClick(ticket.id); }}
                                      className="tp-focus-ring rounded font-mono hover:text-blue-600 dark:hover:text-blue-300"
                                    >
                                      {ticket.displayRef}
                                    </Link>
                                    {/* At xl the requester has a real column (QA 08-07
                                      #6); below xl the meta line keeps name+office
                                      so the tablet band loses nothing. */}
                                    <span className={focus ? '' : 'qx:hidden'}>
                                      {' · '}
                                      {ticket.requester?.name || 'Unknown requester'}
                                      {ticket.requester?.entraCity || ticket.requester?.entraOfficeLocation
                                        ? ` · ${ticket.requester.entraOfficeLocation || ticket.requester.entraCity}` : ''}
                                    </span>
                                    {/* Focus: the category has no column, so it reads here (leaf first). */}
                                    {focus && (() => { const c = ticketCategoryLabels(ticket); const leaf = c.subcategory || c.category; return leaf ? <span className="hidden qx:inline" data-testid="focus-category">{` · ${leaf}`}</span> : null; })()}
                                    {ticket.groupId && groupNames.get(String(ticket.groupId)) && (
                                      <span className="ml-1.5 text-indigo-500 font-medium">· {groupNames.get(String(ticket.groupId))}</span>
                                    )}
                                    {ticket.origin === 'ticketpulse' && <span className="ml-1.5 text-sky-600 dark:text-sky-300 font-medium">· TP-born</span>}
                                    {/* Below xl the Updated column is dropped (tablet band) —
                                      its relative time folds into this meta line instead. */}
                                    <span className="qx:hidden">{` · updated ${timeAgo(ticket.lastActivityAt || ticket.updatedAt)}`}</span>
                                  </span>
                                );
                                // Everything the registry cell renderers need
                                // (queueColumns.jsx) — built per row, per the ctx
                                // contract documented there.
                                const rowCtx = {
                                  cell: (key) => `${CELL} ${colMeta[key]?.cls || ''}`,
                                  cellStyle: (key) => colMeta[key]?.style,
                                  cellPad,
                                  focus,
                                  technicians: meta?.technicians || [],
                                  statusDefs,
                                  groupNames,
                                  slaCalendarAware: meta?.slaCalendarAware === true,
                                  canReview,
                                  canSeeAi,
                                  showAiStages,
                                  isAdmin: wsRole === 'admin',
                                  aiVisibility: meta?.aiVisibility || null,
                                  fx,
                                  aiLive,
                                  aiProgress: showAiStages ? aiProgress.get(ticket.id) : undefined,
                                  isEditable,
                                  fsRowEditable,
                                  removedLike,
                                  resolvedLike,
                                  priorityColumnOn,
                                  ticketHref,
                                  linkState,
                                  refreshAfterEdit,
                                  showToast,
                                  setAiTicket,
                                  fsAssign,
                                  fsStatusChange,
                                  onManualAssigned,
                                  onOverride: bulkOverride.maybePrompt,
                                  onOpenFull: openTicket,
                                  handOverTeamsFor,
                                  onHandOver,
                                  hideOtherTeams,
                                };
                                // Phone quick actions behind the card (PhoneSwipeRow).
                                // Each has a visible twin: the Assign button, the status
                                // control, and Select in the toolbar.
                                const phoneActions = [
                                  // Dec 2026: may still take it from someone else, but never a closed,
                                  // resolved, removed or handed-over ticket (utils/assignToMe).
                                  ...(mayTakeTicket({ ticket, canWrite: mobileAssignable, technicianId: myTechId, statusDefs })
                                    ? [{ key: 'mine', label: 'Mine', Icon: Hand, tone: 'blue', onClick: () => phonePickUp(ticket, fsRowEditable) }] : []),
                                  ...(mobileAssignable && !resolvedLike && !removedLike && !ticket.parkedUntil
                                    ? [{ key: 'resolve', label: 'Resolve', Icon: CheckCheck, tone: 'emerald', onClick: () => phoneResolve(ticket, fsRowEditable) }] : []),
                                  { key: 'select', label: 'Select', Icon: ListChecks, tone: 'slate', onClick: () => { setPhoneSelect(true); toggleSelect(ticket.id); } },
                                ];
                                const columnCells = rowColumns.map((c) => (
                                  <Fragment key={c.key}>{c.render(ticket, rowCtx)}</Fragment>
                                ));
                                return (
                                  <motion.li
                                    key={ticket.id}
                                    initial={fx === 'new' ? { opacity: 0, y: -14 } : false}
                                    animate={{ opacity: 1, y: 0 }}
                                    transition={{ type: 'spring', stiffness: 420, damping: 34 }}
                                    className={`group flex items-stretch transition-colors cursor-pointer ${
                                      fx === 'new' ? 'tp-fx1' : fx === 'updated' ? 'tp-fx1 tp-fx1-updated' : ''
                                    } ${
                                      aiLive ? 'tp-ai-live'
                                        : previewing ? 'bg-blue-50/50 dark:bg-blue-500/10'
                                          : selectedIds.has(ticket.id) ? 'bg-blue-50/40 dark:bg-blue-500/10' : 'hover:bg-muted/70'
                                    }`}
                                    /* Stagger the sweep so 83 refreshed rows read as a wave.
                                     Capped at 12 rows (660ms) so the last row's 1.1s sweep
                                     still finishes before rowFx clears at 3.2s. */
                                    style={fx === 'new' || fx === 'updated'
                                      ? { '--tp-fx-delay': `${Math.min(rowIndex, 12) * 55}ms` }
                                      : undefined}
                                    onClick={() => rowTap(ticket.id)}
                                    onDoubleClick={() => onRowDoubleClick(ticket.id)}
                                    title="Click to open · double-click to preview"
                                    data-row={aiLive ? 'ai' : previewing ? 'preview' : selectedIds.has(ticket.id) ? 'selected' : 'idle'}
                                  >
                                    <span
                                      className="tp-pin tp-pin-0 hidden md:flex items-center justify-center w-9 flex-shrink-0"
                                      onClick={(e) => e.stopPropagation()}
                                      onDoubleClick={(e) => e.stopPropagation()}
                                    >
                                      <input
                                        type="checkbox"
                                        checked={selectedIds.has(ticket.id)}
                                        onChange={() => toggleSelect(ticket.id)}
                                        aria-label={`Select ${ticket.displayRef}`}
                                        className="tp-focus-ring rounded border-input text-blue-600 dark:text-blue-300"
                                      />
                                    </span>
                                    <div className="flex-1 min-w-0">
                                      <div className="hidden md:flex">
                                        <div className={`flex-1 ${GRID_COMPACT}`}>
                                          <span aria-hidden="true" className={`self-stretch tp-pin-accent ${accent} ${accent === 'bg-transparent' || accent === 'tp-ai-accent' ? 'tp-pin' : ''}`} />
                                          {/* Compact: type folds into the title line so the subject gets the width */}
                                          <span className={`${CELL} tp-pin tp-pin-subject ${cellPad} ${colMeta.subject.cls} flex-col !items-start justify-center gap-0.5`} style={colMeta.subject.style}>
                                            {/* Wrap below xl: pills
                                              wrap under the subject rather than colliding into the
                                              category column on iPad widths (QA 08-04 #6). The
                                              dot+type+subject group never wraps internally, so the
                                              SR/INC pill stays glued to its subject line.
                                              Dense (16 Sep 2026): ONE line — the ref follows the
                                              subject the FreshService way, nothing wraps, the list
                                              scrolls sideways instead. */}
                                            <span className={`flex items-center gap-x-1.5 gap-y-0.5 min-w-0 w-full ${dense ? 'flex-nowrap overflow-hidden' : 'flex-wrap qx:flex-nowrap'}`}>
                                              <span className="flex items-center gap-1.5 min-w-0">
                                                {priorityEl}
                                                <span className="shrink-0">{typePill}</span>
                                                {subjectBtn}
                                                {dense && (
                                                  <Link
                                                    to={ticketHref}
                                                    state={linkState}
                                                    onClick={(e) => { e.stopPropagation(); if (isModifiedClick(e)) return; e.preventDefault(); onRowClick(ticket.id); }}
                                                    className="tp-focus-ring shrink-0 rounded font-mono text-[11px] text-muted-foreground/75 hover:text-blue-600 dark:hover:text-blue-300"
                                                    data-testid="dense-ref"
                                                  >
                                                    {ticket.displayRef}
                                                  </Link>
                                                )}
                                              </span>
                                              {subjectChips}
                                            </span>
                                            {!dense && subjectMeta}
                                          </span>
                                          {columnCells}
                                        </div>
                                      </div>

                                      {/* Mobile card. 12 Oct 2026: slides left for quick
                                          actions, the status is a tap-to-change control, the
                                          due date and the marks the desktop row shows are here
                                          too, and Select turns the card into a tick box. */}
                                      <PhoneSwipeRow
                                        actions={selecting ? [] : phoneActions}
                                        open={swipedId === ticket.id}
                                        onOpenChange={(v) => { setSwipedId(v ? ticket.id : null); if (v && swipeHint) dismissSwipeHint(); }}
                                        className={`md:hidden px-4 py-3 ${selectedIds.has(ticket.id) ? '!bg-blue-50 dark:!bg-blue-950' : ''}`}
                                      >
                                        <div className="flex items-center gap-2 mb-1">
                                          {selecting && (
                                            <input
                                              type="checkbox"
                                              checked={selectedIds.has(ticket.id)}
                                              onChange={() => toggleSelect(ticket.id)}
                                              onClick={(e) => e.stopPropagation()}
                                              aria-label={`Select ticket ${ticket.displayRef}`}
                                              data-testid="phone-select-box"
                                              className="tp-focus-ring h-5 w-5 flex-shrink-0 rounded border-input text-blue-600 dark:text-blue-300"
                                            />
                                          )}
                                          <PriorityDot priority={ticket.priority} />
                                          <span className="font-mono text-[11px] font-semibold text-muted-foreground">{ticket.displayRef}</span>
                                          <StateChip state={ticket.stateChip} />
                                          {fx === 'new' && (
                                            <span className="tp-new-chip shrink-0 inline-flex items-center px-1.5 py-0.5 rounded-full bg-blue-600 text-white text-[9px] font-extrabold tracking-widest uppercase" aria-hidden="true">
                                            New
                                            </span>
                                          )}
                                          {aiLive && (canReview ? (
                                            <button
                                              onClick={(e) => { e.stopPropagation(); setAiTicket(ticket); }}
                                              title="AI is picking the best technician right now"
                                              className="tp-focus-ring tp-ai-chip shrink-0 inline-flex items-center gap-1 pl-1.5 pr-2 py-0.5 rounded-full text-[10px] font-bold text-white"
                                            >
                                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                            AI
                                            </button>
                                          ) : (
                                          /* Read-only for non-reviewers — no modal behind it (QA 08-19 #2). */
                                            <span
                                              onClick={(e) => e.stopPropagation()}
                                              title="AI is picking the best technician right now"
                                              className="tp-ai-chip shrink-0 inline-flex items-center gap-1 pl-1.5 pr-2 py-0.5 rounded-full text-[10px] font-bold text-white"
                                            >
                                              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                                            AI
                                            </span>
                                          ))}
                                          <span className="ml-auto flex-shrink-0" data-testid="phone-status">
                                            {mobileAssignable && !removedLike && !ticket.parkedUntil && !selecting ? (
                                              <StatusPicker
                                                ticketId={ticket.id}
                                                value={ticket.status}
                                                statusDefs={statusDefs}
                                                fsChange={fsRowEditable ? ((next) => fsStatusChange(ticket, next)) : null}
                                                onChanged={(next, prev) => {
                                                  refreshAfterEdit();
                                                  showToast(`${ticket.displayRef} → ${next}`, isEditable ? (async () => {
                                                    try { await ticketsAPI.setStatus(ticket.id, prev); refreshAfterEdit(); } catch { /* refresh shows truth */ }
                                                  }) : null);
                                                }}
                                                onError={(err, next) => {
                                                  refreshAfterEdit();
                                                  showToast(err?.response?.data?.message || err?.message || `Could not move ${ticket.displayRef} to ${next}`, null, { tone: 'red' });
                                                }}
                                              />
                                            ) : (
                                              <StatusPill status={ticket.parkedUntil ? 'Parked' : ticket.status} tone={ticket.parkedUntil ? 'slate' : statusToneFromDefs(statusDefs, ticket.status)} />
                                            )}
                                          </span>
                                        </div>
                                        {/* Anchor for long-press / new-tab on touch +
                                          right-click on small windows (QA 08-07 #7);
                                          plain tap keeps the card's open behavior. */}
                                        <Link
                                          to={ticketHref}
                                          state={linkState}
                                          onClick={(e) => { e.stopPropagation(); if (isModifiedClick(e)) return; e.preventDefault(); rowTap(ticket.id); }}
                                          className="text-sm font-medium text-foreground line-clamp-2"
                                        >
                                          {ticket.subject || '(no subject)'}
                                        </Link>
                                        {ticket.combinedInto && <CombinedIntoMark into={ticket.combinedInto} onOpen={(id) => rowTap(id)} className="mt-0.5" />}
                                        {(() => {
                                          const { category: catLabel, subcategory: subLabel } = ticketCategoryLabels(ticket);
                                          const label = subLabel || catLabel;
                                          return (
                                            <div className="mt-1 flex items-center gap-1.5 text-[11px] text-muted-foreground/75 min-w-0">
                                              <span className="truncate">{ticket.requester?.name || 'Unknown requester'}</span>
                                              {label && (<><span aria-hidden="true">·</span><span className="truncate text-muted-foreground">{label}</span></>)}
                                            </div>
                                          );
                                        })()}
                                        {(ticket.tags || []).length > 0 && (
                                          <div className="mt-1 flex flex-wrap items-center gap-1">
                                            {ticket.tags.slice(0, 3).map((tag) => <TagChip key={tag.id} tag={tag} size="xs" />)}
                                            {ticket.tags.length > 3 && (
                                              <span className="text-[10px] text-muted-foreground/75" title={ticket.tags.slice(3).map((t) => t.name).join(', ')}>+{ticket.tags.length - 3}</span>
                                            )}
                                          </div>
                                        )}
                                        <div className={`relative mt-2 flex items-center gap-2 ${fx === 'aiDone' ? 'tp-assign-pop' : ''}`}>
                                          {mobileAssignable ? (
                                            <button
                                              onClick={(e) => { e.stopPropagation(); setAssignSheetTicket(ticket); }}
                                              aria-label={ticket.assignedTech ? `Assignee ${ticket.assignedTech.name} — tap to change` : 'Assign this ticket'}
                                              className="tp-focus-ring flex items-center gap-1.5 min-w-0 max-w-[55%] min-h-[36px] pl-1 pr-2 rounded-lg border border-border bg-card active:bg-muted transition-colors"
                                            >
                                              {ticket.assignedTech ? (
                                                <>
                                                  <PersonAvatar name={ticket.assignedTech.name} photoUrl={ticket.assignedTech.photoUrl} size="h-6 w-6" textSize="text-[9px]" />
                                                  <span className="text-xs font-medium text-foreground/85 truncate">{ticket.assignedTech.name}</span>
                                                  {assigneeReadOnly && (
                                                    <span className="flex-shrink-0 text-[8px] font-semibold uppercase tracking-wide px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-500/20 text-amber-700 dark:text-amber-200">read-only</span>
                                                  )}
                                                </>
                                              ) : canSeeAi && ticket.ai?.state === 'suggested' ? (
                                              /* Visible to every member; the sheet it opens keeps
                                                 approve reviewer-only (read/act split, QA 08-19 #2). */
                                                <>
                                                  <span className="h-6 w-6 rounded-full border-[1.5px] border-dashed border-indigo-300 dark:border-indigo-500/40 bg-indigo-50 dark:bg-indigo-500/15 text-indigo-500 inline-flex items-center justify-center flex-shrink-0">
                                                    <Sparkles className="w-3 h-3" aria-hidden="true" />
                                                  </span>
                                                  <span className="text-xs font-semibold text-indigo-700 dark:text-indigo-200 truncate">AI: {ticket.ai.techName || 'suggestion'}</span>
                                                </>
                                              ) : (
                                                <>
                                                  <span className="h-6 w-6 rounded-full border-[1.5px] border-dashed border-input text-muted-foreground/75 inline-flex items-center justify-center flex-shrink-0">
                                                    <UserRound className="w-3 h-3" aria-hidden="true" />
                                                  </span>
                                                  <span className="text-xs font-medium text-muted-foreground">Assign</span>
                                                </>
                                              )}
                                              <ChevronDown className="w-3.5 h-3.5 text-muted-foreground/50 flex-shrink-0" aria-hidden="true" />
                                            </button>
                                          ) : (
                                            <span className="flex items-center gap-1.5 min-w-0 max-w-[70%] text-xs text-muted-foreground">
                                              {ticket.assignedTech ? (
                                                <>
                                                  <PersonAvatar name={ticket.assignedTech.name} photoUrl={ticket.assignedTech.photoUrl} size="h-6 w-6" textSize="text-[9px]" />
                                                  <span className="truncate">{ticket.assignedTech.name}</span>
                                                </>
                                              ) : <span className="text-muted-foreground/75">Unassigned</span>}
                                            </span>
                                          )}
                                          {ticket.aiBypass && <BypassBadge bypass={ticket.aiBypass} ticketId={ticket.id} isAdmin={wsRole === 'admin'} visibility={meta?.aiVisibility || null} />}
                                          <span className="ml-auto flex min-w-0 items-center gap-1.5">
                                            {ticket.isExternal && <ExternalChip />}
                                            <MentionMark mentions={ticket.mentionsOfMe} />
                                            {ticket.solutionVerifiedAt && <SolutionMark />}
                                            <ApprovalMark approval={ticket.approvalState} />
                                            <OccurrenceMark ticket={ticket} />
                                            {ticket.hasProposedReply && (
                                              <span className="shrink-0 inline-flex items-center gap-0.5 text-[10px] font-bold uppercase tracking-wide text-indigo-600 dark:text-indigo-300" title="A drafted reply is waiting for approval on this ticket">
                                                <Sparkles className="h-2.5 w-2.5" aria-hidden="true" /> Draft
                                              </span>
                                            )}
                                            {!removedLike && (ticket.parkedUntil
                                              ? <ParkedMark until={ticket.parkedUntil} kind={ticket.parkKind} />
                                              : !resolvedLike && ticket.dueBy
                                                ? <span data-testid="phone-due"><SlaChip value={ticket.dueBy} paused={baseStatusOf(statusDefs, ticket.status) === 'Pending'} calendarAware={meta?.slaCalendarAware === true} compact /></span>
                                                : null)}
                                            <span className="whitespace-nowrap text-[11px] text-muted-foreground/75">{timeAgo(ticket.lastActivityAt || ticket.updatedAt)}</span>
                                          </span>
                                        </div>
                                      </PhoneSwipeRow>
                                    </div>
                                  </motion.li>
                                );
                              })}
                            </ul>
                          </div>
                        </div>
                      </QueueSideScroll>
                      {!docked && <StickyScrollbar targetRef={scrollWrapRef} deps={[tickets.length, gridTemplate, scrolls, wideByCard]} />}

                      {/* Full pagination */}
                      <div className={`px-4 border-t border-border/60 bg-muted/25 ${docked ? 'shrink-0 py-2' : 'py-3'}`}>
                        <Pagination page={page} totalPages={totalPages} total={total} pageSize={effectivePageSize} onPage={goPage} onPageSize={boardMode ? null : changePageSize} hints />
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </>
        )}
      </main>

      {/* Peek drawer: fixed overlay, zero layout impact on the list */}
      {previewId && meta && (
        <TicketPreview
          ticketId={previewId}
          meta={meta}
          pulse={pulse}
          onClose={closePreview}
          onChanged={refreshAfterEdit}
          onStep={stepPreview}
          stepInfo={previewIndex >= 0 ? { index: previewIndex, total: tickets.length } : null}
        />
      )}

      {/* Mobile filter bottom sheet (vaul) — always mounted so it animates in/out */}
      <TicketFilterRail meta={meta} stats={stats} facets={facets} canSeeAi={canSeeAi} sheet mobileOpen={mobileFilters} onMobileClose={() => setMobileFilters(false)} createdWindow={createdWin} onCreatedWindow={pickCreatedWindow} />

      {/* Instant-save toast with Undo (QA 07-06 #3) */}
      {toast && (
        <div
          role={toast.tone === 'red' ? 'alert' : 'status'}
          data-tone={toast.tone || 'emerald'}
          className={`fixed bottom-20 md:bottom-5 right-5 z-[70] flex items-center gap-3 px-4 py-2.5 rounded-lg shadow-soft text-sm font-medium text-white animate-slideInLeft ${
            toast.tone === 'red' ? 'bg-red-600' : toast.tone === 'sky' ? 'bg-sky-600' : toast.tone === 'amber' ? 'bg-amber-700' : 'bg-emerald-600'
          }`}
        >
          {toast.message}
          {toast.action && (
            <button
              onClick={() => { const fn = toast.action.run; setToast(null); fn(); }}
              className="tp-focus-ring px-2 py-0.5 rounded-md bg-white/20 hover:bg-white/30 text-xs font-bold uppercase tracking-wide"
            >
              {toast.action.label}
            </button>
          )}
          {toast.undo && (
            <button
              onClick={() => { const fn = toast.undo; setToast(null); fn(); }}
              className="tp-focus-ring px-2 py-0.5 rounded-md bg-white/20 hover:bg-white/30 text-xs font-bold uppercase tracking-wide"
            >
              Undo
            </button>
          )}
        </div>
      )}

      <AwayAssignConfirm
        open={Boolean(bulkAwayAsk)}
        people={bulkAwayAsk ? [{ name: bulkAwayAsk.tech.name, away: bulkAwayAsk.tech.away }] : []}
        ticketCount={queryScope?.editable || editableSelected.length || 1}
        onConfirm={() => { const ctx = bulkAwayAsk; bulkAwayOk.current = Number(ctx?.tech?.id); setBulkAwayAsk(null); runBulk(ctx?.handBackArg || null); }}
        onCancel={() => setBulkAwayAsk(null)}
      />
      {/* Aggregated "why the override?" toast after a bulk assign (QA 08-04 #9) */}
      <OverridePromptToast
        prompt={bulkOverride.prompt}
        state={bulkOverride.state}
        onReason={bulkOverride.sendReason}
        onDismiss={bulkOverride.dismiss}
      />

      {/* Mobile touch-first assignment (bottom sheet) */}
      <MobileAssignSheet
        ticket={assignSheetTicket}
        open={Boolean(assignSheetTicket)}
        onClose={() => setAssignSheetTicket(null)}
        technicians={meta?.technicians || []}
        assignFn={assignSheetTicket && assignSheetTicket.origin !== 'ticketpulse' && assignSheetTicket.freshserviceTicketId
          ? ((techId, extra) => fsAssign(assignSheetTicket, techId, extra))
          : null}
        onAssigned={(techId) => assignSheetTicket && onManualAssigned(assignSheetTicket.id, techId)}
        canReview={canReview}
        canSeeAi={canSeeAi}
        onAiAssign={canReview && assignSheetTicket ? () => setAiTicket(assignSheetTicket) : null}
        handOverTeams={assignSheetTicket ? handOverTeamsFor(assignSheetTicket) : []}
        onHandOver={(team) => { const t = assignSheetTicket; setAssignSheetTicket(null); if (t) onHandOver(t, team); }}
        hideOtherTeams={hideOtherTeams}
      />

      {/* DS hand-over: one dialog for the row picker and the phone sheet. */}
      {handOverAsk && (
        <HandOverDialog
          ticketId={handOverAsk.ticket.id}
          ticket={handOverAsk.ticket}
          team={handOverAsk.team}
          onClose={() => setHandOverAsk(null)}
          onDone={(result) => {
            const label = handOverAsk.team.label;
            setHandOverAsk(null);
            refreshAfterEdit();
            showToast(result?.partial ? (result.message || `Forwarded to ${label}; check the ticket`) : `Handed over to ${label} and closed`, null, { tone: result?.partial ? 'amber' : 'emerald' });
          }}
        />
      )}

      {/* Live AI assignment — full pipeline stream + inline approve */}
      {aiTicket && (
        <AiAssignModal
          ticket={aiTicket}
          onClose={() => setAiTicket(null)}
          onDone={(info) => onAiApplied(aiTicket?.id, info)}
        />
      )}

      {fsConfirm && (
        <FsSyncConfirm
          fsRef={fsConfirm.fsRef}
          changes={fsConfirm.changes}
          busy={fsBusy}
          error={fsError}
          onConfirm={runFsSync}
          onCancel={cancelFsSync}
        />
      )}

      {/* Bulk action bar (QA 09-18 #3): pickers, Merge, Details — see BulkActionBar. */}
      {(selectedIds.size > 0 || bulkResult || queryScope) && (
        <BulkActionBar
          selectedCount={selectedIds.size}
          editableCount={editableSelected.length}
          skipCount={bulkSkipCount}
          queryScope={queryScope}
          total={total}
          pageFullySelected={allSelected}
          onSelectAllMatching={selectAllMatching}
          onBackToPage={() => setQueryScope(null)}
          technicians={bulkTechnicians}
          statuses={statusFilterNames}
          tags={meta?.tags || []}
          categories={meta?.categoryTree || []}
          canEdit={canBulkEdit}
          onAction={setBulkAction}
          mergeBlockedReason={mergeBlockedReason}
          onMerge={() => mergePrimary && setBulkMerge({ primary: mergePrimary, others: selectedTickets.filter((t) => t.id !== mergePrimary.id) })}
          onPark={selectedIds.size > 0 ? () => setBulkPark({ busy: false, error: null }) : null}
          onUnpark={selectedTickets.some((t) => t.parkedUntil) ? async () => {
            const ids = selectedTickets.filter((t) => t.parkedUntil).map((t) => t.id);
            try {
              const res = await ticketsAPI.bulkUnpark(ids);
              setBulkResult({ ok: res.data?.done ?? ids.length, failed: (res.data?.failed || []).map((f) => ({ ref: `#${f.id}`, message: f.error })), skipped: 0, label: 'unpark' });
              setSelectedIds(new Set());
              fetchTicketsRef.current?.({ silent: true });
            } catch (err) {
              setBulkResult({ ok: 0, failed: [{ ref: 'unpark', message: err.response?.data?.message || err.message }], skipped: 0, label: 'unpark' });
            }
          } : null}
          onDelete={canBulkDelete && selectedIds.size > 0 ? openBulkDelete : null}
          deleteBlockedReason={deleteBlockedReason}
          onOpenDetails={() => setBulkPanelOpen((v) => !v)}
          detailsOpen={bulkPanelOpen}
          onClear={() => { setSelectedIds(new Set()); setQueryScope(null); setBulkPanelOpen(false); setPhoneSelect(false); }}
          bulkAction={bulkAction}
          bulkBusy={bulkBusy}
          onConfirm={runBulk}
          onCancel={() => setBulkAction(null)}
          bulkResult={bulkResult}
          onDismissResult={() => setBulkResult(null)}
          macroTicketIds={ticketingOn ? [...selectedIds] : null}
          onMacrosApplied={(result) => { setBulkResult(result); setSelectedIds(new Set(result.failedIds || [])); setBulkPanelOpen(false); refreshAfterEdit(); }}
        />
      )}
      <HandBackReasonDialog
        open={bulkHandBackOpen}
        mode={bulkAction?.type === 'assign' && bulkAction.value != null ? 'reassign' : 'unassign'}
        toName={bulkAction?.value != null ? ((meta?.technicians || []).find((t) => t.id === bulkAction.value)?.name || null) : null}
        count={queryScope
          ? queryScope.editable
          : editableSelected.filter((t) => t.assignedTechId && (bulkAction?.value == null || Number(t.assignedTechId) !== Number(bulkAction.value))).length}
        requireReason={!queryScope && Boolean(meta?.actor?.technicianId)
          && editableSelected.some((t) => t.assignedTechId === meta.actor.technicianId)}
        busy={bulkBusy}
        onSubmit={(reason) => runBulk(reason)}
        onCancel={() => setBulkHandBackOpen(false)}
      />
      {bulkDelete && (
        <BulkDeleteDialog
          phase={bulkDelete.phase}
          tpCount={bulkDelete.targets.filter((t) => t.origin === 'ticketpulse').length}
          fsCount={bulkDelete.targets.filter((t) => t.origin !== 'ticketpulse').length}
          current={bulkDelete.current}
          results={bulkDelete.results}
          onConfirm={runBulkDelete}
          onClose={() => { if (bulkDelete.phase !== 'running') setBulkDelete(null); }}
        />
      )}
      {bulkPark && (
        <ParkDialog
          bulkCount={selectedIds.size}
          busy={bulkPark.busy}
          error={bulkPark.error}
          onClose={() => setBulkPark(null)}
          onSubmit={async (data) => {
            setBulkPark({ busy: true, error: null });
            try {
              const res = await ticketsAPI.bulkPark([...selectedIds], data);
              const failed = res.data?.failed || [];
              setBulkPark(null);
              setBulkResult({ ok: res.data?.done ?? 0, failed: failed.map((f) => ({ ref: `#${f.id}`, message: f.error })), skipped: 0, label: `park until ${data.until}` });
              setSelectedIds(new Set());
              fetchTicketsRef.current?.({ silent: true });
            } catch (err) {
              setBulkPark({ busy: false, error: err.response?.data?.message || err.message || 'Park failed' });
            }
          }}
        />
      )}

      {boardPark && (
        <ParkDialog
          ticketRef={boardPark.ticket.displayRef}
          busy={boardPark.busy}
          error={boardPark.error}
          onClose={() => setBoardPark(null)}
          onSubmit={submitBoardPark}
        />
      )}

      {bulkPanelOpen && selectedIds.size > 0 && (
        <BulkSelectionPanel
          tickets={selectedTickets}
          onRemove={(id) => setSelectedIds((prev) => { const next = new Set(prev); next.delete(id); return next; })}
          onClose={() => setBulkPanelOpen(false)}
          mergeBlockedReason={canBulkEdit ? mergeBlockedReason : 'Merging tickets requires coordinator or admin access'}
          onMerge={() => mergePrimary && setBulkMerge({ primary: mergePrimary, others: selectedTickets.filter((t) => t.id !== mergePrimary.id) })}
        />
      )}
      {bulkMerge && (
        <MergeTicketsModal
          ticket={bulkMerge.primary}
          initialTickets={bulkMerge.others}
          statusDefs={statusDefs}
          fsEnabled={fsOn}
          onClose={() => setBulkMerge(null)}
          onMerged={(data) => {
            setBulkMerge(null);
            setBulkPanelOpen(false);
            setSelectedIds(new Set());
            lastLocalMutationRef.current = Date.now();
            setBulkResult({ ok: (data?.merged || []).length, failed: (data?.failed || []).map((f) => ({ ref: f.ref, message: f.error })), skipped: 0, label: `merged into ${bulkMerge.primary.displayRef}` });
            refreshAfterEdit();
          }}
        />
      )}
      <MobileTabBar />
    </div>
  );
}
