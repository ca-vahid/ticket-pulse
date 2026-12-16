import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Building2, CheckSquare, Clock, CornerDownLeft, Globe, History, Loader2, MessageSquareText, Search, Sparkles, Ticket as TicketIcon, UserRound, Users, X,
} from 'lucide-react';
import { useWorkspace } from '../../contexts/WorkspaceContext';
import { searchAPI } from '../../services/api';
import { decodeEntities } from '../../utils/decodeEntities';
import { useSearchSettings } from '../search/useSearchSettings';
import { PersonAvatar, StatusPill, timeAgoShort } from './ticketUi';
import CombinedIntoMark from './CombinedIntoMark';
import { useRequesterPhoto } from '../../hooks/useRequesterPhoto';
import {
  clearRecentSearches, forgetSearch, getRecentSearches, getRecentTickets, rememberSearch, syncRecentSearches,
} from '../../utils/recentSearches';

/**
 * Search v2 (16 Sep 2026) — the tickets-page search box with a results panel.
 *
 *  - focused + empty  → recent searches (per person, synced) + recently viewed tickets
 *  - typing           → after SEARCH_IDLE_MS a spinner shows in the box and
 *                       /api/search runs: Tickets (+ "View all N"), Requesters,
 *                       Agents, Departments, Tasks — matched text highlighted
 *  - #242054 / 242054 / TP-1042 → one "Open …" row on top
 *  - ↑ ↓ move · Enter opens the highlighted row (or applies the query as the
 *    list filter when nothing is highlighted) · Esc closes · "/" focuses
 *
 * The box still drives the list filter through `value` / `onChange` exactly as
 * before, so typing keeps narrowing the queue underneath the panel.
 */
export const SEARCH_IDLE_MS = 400;

/**
 * QA 10-20 #1: "View all N in the list" promises N rows, so it lands on the
 * list with the search alone. Every other filter goes, and the status filter
 * opens to every status (?status=any), because the count above covers them all.
 * Plain Enter still keeps the filters you had (applies the text only).
 */
export function viewAllSearch(q, { allTime = false } = {}) {
  const params = new URLSearchParams();
  const text = String(q || '').trim();
  if (text) params.set('q', text);
  params.set('status', 'any');
  // Perf D1/D2: the list opens on the same scope the dropdown counted — open
  // work + the last 12 months (a link-only window), or All time after
  // "Search all history" — so the count it promised still holds.
  params.set('created', allTime ? 'all' : '365d');
  return params.toString();
}
const MIN_QUERY = 2;
// Perf D3 (6 Dec 2026): message text is searched from 3 characters, in its own
// request beside the ticket sections, so the slower full-text query never
// holds up the ticket rows.
export const CONVERSATION_MIN_QUERY = 3;
// Semantic search (8 Dec 2026): "Similar meaning" — tickets near the query by
// embedding, in their own request (the embeddings call must never hold up the
// keyword rows), from 3 characters, without the tickets the keyword section
// already shows. Only where the box asks for it (`withSimilar`: the header).
export const SIMILAR_MIN_QUERY = 3;
const SIMILAR_ROWS = 5;
const TICKET_ROWS = 5;
const ticketKey = (t) => `${t.workspaceId || 'w'}-${t.id}`;

/**
 * The "Similar meaning" rows to show: the server's order, minus the tickets
 * the keyword Tickets section shows (same workspace + id), at most `limit`.
 */
export function dedupeSimilar(similarRows, shownTickets, limit = SIMILAR_ROWS) {
  const shown = new Set((shownTickets || []).map(ticketKey));
  return (similarRows || []).filter((t) => !shown.has(ticketKey(t))).slice(0, limit);
}
/** A capped count from the server ("200+"). */
export function countLabel(n, capped) {
  if (!Number.isFinite(n)) return '';
  return capped ? `${n}+` : String(n);
}

function escapeRegExp(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Wrap every occurrence of `q` (case-insensitive) in <mark>. */
export function Highlight({ text, q }) {
  const value = String(text ?? '');
  const needle = String(q || '').trim();
  if (!needle || needle.length < 1) return value;
  const parts = value.split(new RegExp(`(${escapeRegExp(needle)})`, 'ig'));
  return parts.map((part, i) => (part.toLowerCase() === needle.toLowerCase()
    ? <mark key={i} className="rounded-[3px] bg-amber-200/70 px-px text-inherit dark:bg-amber-400/30">{part}</mark>
    : <span key={i}>{part}</span>));
}

/** A bare ticket reference typed into the box: #242054, 242054, TP-1042. */
export function directRef(q) {
  const s = String(q || '').trim();
  const tp = s.match(/^tp-?(\d{1,7})$/i);
  if (tp) return { kind: 'tp', number: Number(tp[1]), label: `TP-${tp[1]}` };
  const fs = s.match(/^#?(\d{4,9})$/);
  if (fs) return { kind: 'fs', number: Number(fs[1]), label: `#${fs[1]}` };
  return null;
}

// Perf Phase 1: the list's 3-character rule lives in ./listSearch (re-exported here).
export { LIST_SEARCH_MIN, listSearchText } from './listSearch';

const CONVERSATIONS_KEY = 'tp_search_conversations';
const SCOPE_KEY = 'tp_search_scope';
const readFlag = (key, fallback) => { try { const v = localStorage.getItem(key); return v === null ? fallback : v === '1'; } catch { return fallback; } };
const writeFlag = (key, on) => { try { localStorage.setItem(key, on ? '1' : '0'); } catch { /* no-op */ } };

/** ts_headline markers → <mark>. */
function Snippet({ text }) {
  // Older stored text can carry codes like "&quot;": decoded once, shown as text (Dec 2026).
  const parts = decodeEntities(String(text || '')).split(/(\[\[.*?\]\])/g);
  return parts.map((p, i) => (p.startsWith('[[') && p.endsWith(']]')
    ? <mark key={i} className="rounded-[3px] bg-amber-200/70 px-px text-inherit dark:bg-amber-400/30">{p.slice(2, -2)}</mark>
    : <span key={i}>{p}</span>));
}

const SECTION_META = {
  tickets: { label: 'Tickets', Icon: TicketIcon },
  conversations: { label: 'In conversations', Icon: MessageSquareText },
  similar: { label: 'Similar meaning', Icon: Sparkles },
  requesters: { label: 'Requesters', Icon: UserRound },
  agents: { label: 'Agents', Icon: Users },
  departments: { label: 'Departments', Icon: Building2 },
  tasks: { label: 'Tasks', Icon: CheckSquare },
};

/** Requester avatar with the directory photo (cached per address). */
function RequesterAvatar({ name, email, photoUrl = null, size = 'h-6 w-6', textSize = 'text-[9px]' }) {
  const photo = useRequesterPhoto(photoUrl ? null : email);
  return <PersonAvatar name={name || email} photoUrl={photoUrl || photo || null} size={size} textSize={textSize} />;
}

function SectionHeading({ icon: Icon, children, right }) {
  return (
    <div className="flex items-center justify-between px-3 pb-1 pt-2.5">
      <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
        <Icon className="h-3.5 w-3.5" aria-hidden="true" />
        {children}
      </span>
      {right}
    </div>
  );
}

export default function TicketSearchBox({
  value,
  onChange,
  onApply,          // (q) => apply as the list filter
  onViewAll = null, // (q) => the list with this search and no other filter
  onSeeAll = null,  // (q, { scope: 'ws'|'all', history: 'recent'|'all' }) => the results page; Enter with nothing highlighted goes here
  onOpenTicket,     // (ticketId, { newTab }) => open (peek by default)
  onOpenRequester,  // (requester) => navigate
  onOpenAgent,      // (agent) => navigate
  onOpenTask,       // (task) => navigate
  onFilterDepartment, // (name, { allTime }) => the list filtered by the name, on the dropdown's scope
  placeholder = 'Search subject, requester, TP-1042 or #12345…',
  inputRef: externalRef = null,
  className = '',
  size = 'md',        // 'md' (44px toolbar) | 'sm' (36px, the app header)
  shortcut = true,    // "/" focuses this box — off for a second, phone-only copy
  withSimilar = false, // the "Similar meaning" section (the app header asks for it)
}) {
  const localRef = useRef(null);
  const inputRef = externalRef || localRef;
  const rootRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState(() => getRecentSearches());
  const [recentTickets, setRecentTickets] = useState(() => getRecentTickets());
  const [results, setResults] = useState(null); // { sections, totals, totalsCapped, query }
  // Conversations arrive in their own request (D3): { query, rows, total, capped } | null.
  const [conversations, setConversations] = useState(null);
  // "Similar meaning" arrives in its own request too: { query, rows } | null.
  // Unavailable (no embeddings right now) or failed = no rows, no message.
  const [similar, setSimilar] = useState(null);
  const [searching, setSearching] = useState(false);
  // Perf D1: tickets default to open work + the last 12 months; this widens
  // one search to every date. Back to the default when the box is cleared.
  const [allHistory, setAllHistory] = useState(false);
  const abortRef = useRef(null);
  const [active, setActive] = useState(-1);
  // Has the person moved the highlight (arrows, hover) since the last keyword results?
  const userMovedRef = useRef(false);
  // Search v3: full-text over conversation bodies, and a workspace scope.
  // QA 11-09 #6: conversations are ON unless this person turned them off
  // (an explicit off is remembered; nothing stored means on).
  const [withConversations, setWithConversations] = useState(() => readFlag(CONVERSATIONS_KEY, true));
  const [allWorkspaces, setAllWorkspaces] = useState(() => readFlag(SCOPE_KEY, false));
  const { currentWorkspace, availableWorkspaces, switchWorkspace } = useWorkspace();
  const canSwitchScope = (availableWorkspaces || []).length > 1;
  const timerRef = useRef(null);
  const seqRef = useRef(0);
  const q = String(value || '').trim();
  // Settings → Search: sections a workspace switched off are neither asked for
  // nor drawn. Across workspaces each one's own switches apply on the server,
  // so the dropdown asks for everything there. Not loaded / failed = all on.
  const settings = useSearchSettings(currentWorkspace?.id);
  const widened = allWorkspaces && canSwitchScope;
  const areaOn = useCallback((area) => widened || settings?.areas?.[area] !== false, [widened, settings]);
  const typesParam = useMemo(() => {
    const keep = ['tickets', 'requesters', 'agents', 'departments', 'tasks'].filter((t) => t === 'tickets' || areaOn(t));
    return keep.length === 5 ? undefined : keep.join(',');
  }, [areaOn]);
  const conversationsOn = areaOn('conversations');
  const similarOn = areaOn('similar');
  const seeAllOpts = { scope: widened ? 'all' : 'ws', history: allHistory ? 'all' : 'recent' };

  // Server copy of the recents wins once per mount.
  useEffect(() => {
    let alive = true;
    syncRecentSearches().then((list) => { if (alive) setRecent(list); });
    return () => { alive = false; };
  }, []);

  // Close on outside click / Escape.
  useEffect(() => {
    if (!open) return undefined;
    const onDoc = (e) => { if (!rootRef.current?.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  // "/" focuses the box (FreshService's key) — only outside editable targets.
  useEffect(() => {
    if (!shortcut) return undefined;
    const onKey = (e) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target;
      if (t && typeof t.closest === 'function' && t.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]')) return;
      e.preventDefault();
      inputRef.current?.focus();
      setOpen(true);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [inputRef, shortcut]);

  // Clearing the box returns to the default scope (D1).
  useEffect(() => { if (!q) setAllHistory(false); }, [q]);

  // Auto-search after the person stops typing. Every keystroke cancels the
  // request still in flight for the previous text (perf Phase 1).
  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    const seq = ++seqRef.current;
    // Meaning rows belong to one query: a new search drops them at once (the
    // render also checks similar.query === q), so the previous query's rows
    // never sit under the new one while its request is out.
    setSimilar(null);
    if (q.length < MIN_QUERY) { setResults(null); setConversations(null); setSearching(false); return undefined; }
    setSearching(true);
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    abortRef.current = controller;
    timerRef.current = setTimeout(() => {
      const opts = {
        scope: allWorkspaces && canSwitchScope ? 'all' : undefined,
        history: allHistory ? 'all' : undefined,
        ...(controller ? { signal: controller.signal } : {}),
      };
      searchAPI.global(q, typesParam, opts)
        .then((res) => {
          if (seqRef.current !== seq) return;
          const data = res?.data || res || {};
          setResults({ query: q, sections: data.sections || {}, totals: data.totals || {}, totalsCapped: data.totalsCapped || {} });
          setSearching(false);
        })
        .catch(() => { if (seqRef.current === seq) { setResults({ query: q, sections: {}, totals: {}, totalsCapped: {}, error: true }); setSearching(false); } });
      if (withConversations && conversationsOn && q.length >= CONVERSATION_MIN_QUERY) {
        searchAPI.global(q, 'conversations', opts)
          .then((res) => {
            if (seqRef.current !== seq) return;
            const data = res?.data || res || {};
            setConversations({
              query: q,
              rows: data.sections?.conversations || [],
              total: data.totals?.conversations,
              capped: Boolean(data.totalsCapped?.conversations),
            });
          })
          // The ticket sections stand on their own; a failed text search just shows nothing.
          .catch(() => { if (seqRef.current === seq) setConversations({ query: q, rows: [], total: 0, capped: false }); });
      } else {
        setConversations(null);
      }
      // Same scope (workspaces, history) as the keyword sections; fills in
      // whenever it lands, after or before them.
      if (withSimilar && similarOn && q.length >= SIMILAR_MIN_QUERY) {
        // In flight: the panel shows a quiet "Looking for similar tickets…" line.
        setSimilar({ query: q, rows: [], pending: true });
        searchAPI.global(q, 'similar', opts)
          .then((res) => {
            if (seqRef.current !== seq) return;
            const data = res?.data || res || {};
            setSimilar({ query: q, rows: data.unavailable?.similar ? [] : (data.sections?.similar || []) });
          })
          .catch(() => { if (seqRef.current === seq) setSimilar({ query: q, rows: [] }); });
      }
    }, SEARCH_IDLE_MS);
    return () => {
      clearTimeout(timerRef.current);
      controller?.abort();
    };
  }, [q, withConversations, withSimilar, allWorkspaces, canSwitchScope, allHistory, typesParam, conversationsOn, similarOn]);

  // A hit in another workspace: switch there, then open. switchWorkspace()
  // reloads the app, so the destination rides along as the path to land on.
  const openInWorkspace = useCallback((row, open) => {
    if (row.workspaceId && currentWorkspace?.id && Number(row.workspaceId) !== Number(currentWorkspace.id)) {
      switchWorkspace(Number(row.workspaceId), { landOn: `/tickets/${row.ticketId || row.id}` });
      return;
    }
    open();
  }, [currentWorkspace?.id, switchWorkspace]);

  // New keyword results (or a new query) start the highlight over, and forget
  // that the person had moved it. Late-arriving meaning rows do NOT reset it:
  // see the effect after `rows`.
  useEffect(() => { setActive(-1); userMovedRef.current = false; }, [q, results, open]);

  // Arrow keys and hovering mark the highlight as the person's own.
  const hoverRow = useCallback((i) => { userMovedRef.current = true; setActive(i); }, []);

  // "Combined into TP-…" (QA 11-09 #5): open the ticket the conversation went to.
  const openSurvivor = useCallback((id, e) => {
    if (q) setRecent(rememberSearch(q));
    onOpenTicket?.(id, { newTab: Boolean(e?.metaKey || e?.ctrlKey) });
    setOpen(false);
  }, [q, onOpenTicket]);

  const apply = useCallback((query) => {
    const text = String(query || '').trim();
    if (text) setRecent(rememberSearch(text));
    onChange?.(text);
    onApply?.(text);
    setOpen(false);
  }, [onChange, onApply]);

  // The flat list of actionable rows, in the order they render.
  const rows = useMemo(() => {
    const out = [];
    if (q.length < MIN_QUERY) {
      for (const r of recent) out.push({ key: `recent-${r}`, kind: 'recent', label: r, run: () => apply(r) });
      for (const t of recentTickets) out.push({ key: `viewed-${t.id}`, kind: 'viewed', ticket: t, run: (e) => { onOpenTicket?.(t.id, { newTab: Boolean(e?.metaKey || e?.ctrlKey) }); setOpen(false); } });
      return out;
    }
    const ref = directRef(q);
    const s = results?.sections || {};
    if (ref) {
      const hit = (s.tickets || []).find((t) => String(t.displayRef || '').toLowerCase() === ref.label.toLowerCase());
      out.push({ key: 'direct', kind: 'direct', ref, ticket: hit || null, run: (e) => {
        if (hit) { onOpenTicket?.(hit.id, { newTab: Boolean(e?.metaKey || e?.ctrlKey) }); setOpen(false); }
        else apply(q);
      } });
    }
    for (const t of (s.tickets || []).slice(0, TICKET_ROWS)) {
      out.push({ key: `t-${t.workspaceId || 'w'}-${t.id}`, kind: 'ticket', ticket: t, run: (e) => { setRecent(rememberSearch(q)); openInWorkspace(t, () => onOpenTicket?.(t.id, { newTab: Boolean(e?.metaKey || e?.ctrlKey) })); setOpen(false); } });
    }
    for (const c of (areaOn('conversations') ? (conversations?.rows || []) : [])) {
      out.push({ key: `c-${c.workspaceId || 'w'}-${c.id}`, kind: 'conversation', conversation: c, run: (e) => { setRecent(rememberSearch(q)); openInWorkspace(c, () => onOpenTicket?.(c.ticketId, { newTab: Boolean(e?.metaKey || e?.ctrlKey) })); setOpen(false); } });
    }
    // "View all N" opens the list on the dropdown's own scope (viewAllSearch:
    // created=365d, or All time after "Search all history"), so N holds.
    const total = results?.totals?.tickets;
    const totalCapped = Boolean(results?.totalsCapped?.tickets);
    if ((s.tickets || []).length > 0) {
      out.push({ key: 'view-all', kind: 'view-all', total, totalCapped, run: () => {
        if (!onViewAll) { apply(q); return; }
        setRecent(rememberSearch(q));
        onViewAll(q, { allTime: allHistory });
        setOpen(false);
      } });
    }
    if (areaOn('requesters')) for (const r of (s.requesters || [])) out.push({ key: `r-${r.id}`, kind: 'requester', requester: r, run: () => { setRecent(rememberSearch(q)); onOpenRequester?.(r); setOpen(false); } });
    if (areaOn('agents')) for (const a of (s.agents || [])) out.push({ key: `a-${a.id}`, kind: 'agent', agent: a, run: () => { onOpenAgent?.(a); setOpen(false); } });
    if (areaOn('departments')) for (const d of (s.departments || [])) out.push({ key: `d-${d.name}`, kind: 'department', department: d, run: () => { onFilterDepartment?.(d.name, { allTime: allHistory }); setOpen(false); } });
    if (areaOn('tasks')) for (const task of (s.tasks || [])) out.push({ key: `k-${task.id}`, kind: 'task', task, run: () => { onOpenTask?.(task); setOpen(false); } });
    // Last, under every keyword section: meaning matches the keywords missed.
    // Appended after the other rows so their arrival (it is the slowest
    // request) never moves a row the person may be on; only rows for THIS
    // query, never a previous one's.
    if (similar && similar.query === q && areaOn('similar')) {
      for (const t of dedupeSimilar(similar.rows, (s.tickets || []).slice(0, TICKET_ROWS))) {
        out.push({ key: `m-${ticketKey(t)}`, kind: 'similar', ticket: t, run: (e) => { setRecent(rememberSearch(q)); openInWorkspace(t, () => onOpenTicket?.(t.id, { newTab: Boolean(e?.metaKey || e?.ctrlKey) })); setOpen(false); } });
      }
    }
    // The way to the results page: the last result row, under every section.
    if (onSeeAll) {
      out.push({ key: 'all-results', kind: 'all-results', run: () => {
        setRecent(rememberSearch(q));
        onSeeAll(q, seeAllOpts);
        setOpen(false);
      } });
    }
    // The scope link (drawn at the top of the panel) is the last stop of the
    // arrow keys, so ↑ from the first result reaches it; Enter switches scope.
    out.push({ key: 'scope', kind: 'scope', run: () => setAllHistory((v) => !v) });
    return out;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q, recent, recentTickets, results, conversations, similar, allHistory, apply, onViewAll, onSeeAll, widened, areaOn, onOpenTicket, onOpenRequester, onOpenAgent, onFilterDepartment, onOpenTask, openInWorkspace]);

  // When the row list changes under a highlight the person placed (the
  // meaning rows landing — they arrive last), the highlight follows its ROW,
  // never its old position: it stays under their finger. An untouched
  // highlight is left exactly as it is. New keyword results reset everything
  // in the effect above (declared first, so it runs first and clears the flag).
  const prevRowsRef = useRef(rows);
  useEffect(() => {
    const prev = prevRowsRef.current;
    prevRowsRef.current = rows;
    if (prev === rows || !userMovedRef.current) return;
    setActive((cur) => {
      const key = cur >= 0 ? prev[cur]?.key : null;
      if (!key) return cur;
      const at = rows.findIndex((r) => r.key === key);
      return at >= 0 ? at : cur;
    });
  }, [rows]);

  // The meaning request is out and the keyword rows are already showing: one
  // quiet line where the section will appear (replaced by it, or gone).
  const similarLoading = Boolean(similar?.pending && similar.query === q && results && results.query === q && !results.error);

  const onKeyDown = (e) => {
    if (e.key === 'Escape') { setOpen(false); inputRef.current?.blur(); return; }
    if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { setOpen(true); return; }
    if (e.key === 'ArrowDown') { e.preventDefault(); userMovedRef.current = true; setActive((i) => (rows.length ? (i + 1) % rows.length : -1)); return; }
    if (e.key === 'ArrowUp') { e.preventDefault(); userMovedRef.current = true; setActive((i) => (rows.length ? (i <= 0 ? rows.length - 1 : i - 1) : -1)); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      if (active >= 0 && rows[active]) rows[active].run(e);
      else if (rows.length && rows[0].kind === 'direct') rows[0].run(e);
      else if (onSeeAll && q.length >= MIN_QUERY) {
        // Nothing highlighted: the results page, on the dropdown's own scope.
        setRecent(rememberSearch(q));
        onSeeAll(q, seeAllOpts);
        setOpen(false);
      } else apply(q);
    }
  };

  const showPanel = open;
  const empty = q.length < MIN_QUERY;
  // D3: 1–2 characters never search message text — say so instead of going quiet.
  const shortForText = withConversations && q.length > 0 && q.length < CONVERSATION_MIN_QUERY;
  const scopeIndex = rows.findIndex((r) => r.kind === 'scope');
  let idx = -1;
  const rowClass = (i) => `tp-focus-ring flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-left text-sm ${i === active ? 'bg-blue-50 dark:bg-blue-500/15' : 'hover:bg-muted/60'}`;
  const noResults = !empty && results && !searching && !results.error && Object.values(results.sections || {}).every((list) => !list || list.length === 0)
    && !(conversations?.rows || []).length && !rows.some((r) => r.kind === 'similar') && !directRef(q);

  return (
    <div ref={rootRef} className={`relative ${className}`} data-testid="ticket-search">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground/75" aria-hidden="true" />
      <input
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => { onChange?.(e.target.value); setOpen(true); }}
        onFocus={() => { setRecent(getRecentSearches()); setRecentTickets(getRecentTickets()); setOpen(true); }}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label="Search tickets"
        role="combobox"
        aria-expanded={showPanel}
        aria-controls="ticket-search-panel"
        aria-autocomplete="list"
        autoComplete="off"
        className={`tp-focus-ring w-full rounded-lg border border-input bg-card pl-9 pr-16 text-sm placeholder:text-muted-foreground/75 ${size === 'sm' ? 'h-9 py-1 bg-muted/40 focus:bg-card' : 'min-h-[44px] py-2'}`}
      />
      <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
        {searching && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Searching" />}
        {value ? (
          <button type="button" onClick={() => { onChange?.(''); onApply?.(''); inputRef.current?.focus(); }} aria-label="Clear search" className="tp-focus-ring rounded p-0.5 text-muted-foreground/75 hover:text-muted-foreground">
            <X className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        ) : (
          <kbd className="hidden rounded border border-border px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-flex" title="Press / to search">/</kbd>
        )}
      </div>

      {showPanel && (empty ? (recent.length > 0 || recentTickets.length > 0 || shortForText) : true) && (
        <div
          id="ticket-search-panel"
          role="listbox"
          aria-label={empty ? 'Recent searches' : 'Search results'}
          className="tp-card absolute left-0 right-0 top-[calc(100%+6px)] z-40 max-h-[70vh] overflow-y-auto rounded-xl border border-border p-1.5 shadow-soft settings-scrollbar animate-fadeIn"
        >
          {empty ? (
            <>
              {recent.length > 0 && (
                <>
                  <SectionHeading icon={History} right={<button type="button" onClick={() => setRecent(clearRecentSearches())} className="tp-focus-ring rounded text-[11px] font-semibold text-primary hover:underline">Clear all</button>}>Recent searches</SectionHeading>
                  {recent.map((r) => { idx += 1; const i = idx; return (
                    <div key={`recent-${r}`} className="group flex items-center">
                      <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={() => apply(r)} className={rowClass(i)}>
                        <Clock className="h-3.5 w-3.5 shrink-0 text-muted-foreground/60" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate text-foreground">{r}</span>
                      </button>
                      <button type="button" onClick={() => setRecent(forgetSearch(r))} aria-label={`Remove ${r} from recent searches`} className="tp-focus-ring mr-1 rounded p-1 text-muted-foreground/50 opacity-0 hover:text-muted-foreground group-hover:opacity-100 focus:opacity-100">
                        <X className="h-3 w-3" aria-hidden="true" />
                      </button>
                    </div>
                  ); })}
                </>
              )}
              {recentTickets.length > 0 && (
                <>
                  <SectionHeading icon={TicketIcon}>Recently viewed</SectionHeading>
                  {recentTickets.map((t) => { idx += 1; const i = idx; return (
                    <button key={`viewed-${t.id}`} type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={(e) => rows[i]?.run(e)} className={rowClass(i)}>
                      <span className="shrink-0 font-mono text-[11px] font-bold text-muted-foreground">{t.displayRef || `#${t.id}`}</span>
                      <span className="min-w-0 flex-1 truncate text-foreground">{t.subject || '(no subject)'}</span>
                      {t.at && <span className="shrink-0 text-[11px] text-muted-foreground/75">{timeAgoShort(new Date(t.at).toISOString())}</span>}
                    </button>
                  ); })}
                </>
              )}
            </>
          ) : (
            <>
              {/* Perf D1: the ticket scope is always in view, with the way to widen or narrow it. */}
              <div className="mb-1 flex items-center justify-between gap-3 border-b border-border/60 px-3 pb-1.5 pt-1 text-[11px] text-muted-foreground" data-testid="search-scope">
                <span className="inline-flex min-w-0 items-center gap-1.5">
                  <History className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{allHistory ? 'All history' : 'Open tickets and the last 12 months'}</span>
                </span>
                <button
                  type="button"
                  role="option"
                  aria-selected={scopeIndex === active}
                  onMouseEnter={() => hoverRow(scopeIndex)}
                  onClick={() => setAllHistory(!allHistory)}
                  className={`tp-focus-ring shrink-0 rounded px-1.5 py-0.5 font-semibold text-primary hover:underline ${scopeIndex === active ? 'bg-blue-50 underline dark:bg-blue-500/15' : ''}`}
                  data-testid="search-scope-link"
                >
                  {allHistory ? 'Back to recent' : 'Search all history'}
                </button>
              </div>
              {rows.map((row, i) => {
                if (row.kind === 'scope') return null; // drawn in the scope line above
                if (row.kind === 'direct') {
                  return (
                    <div key={row.key} className="flex items-center border-b border-border/60 mb-1 pb-1">
                      <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={(e) => row.run(e)} className={`${rowClass(i)} min-w-0 flex-1 pb-1`}>
                        <CornerDownLeft className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">
                          <span className="font-semibold text-foreground">Open {row.ref.label}</span>
                          {row.ticket ? <span className="text-muted-foreground"> — {row.ticket.subject || '(no subject)'}</span> : <span className="text-muted-foreground"> — press Enter to look it up</span>}
                        </span>
                      </button>
                      <CombinedIntoMark into={row.ticket?.combinedInto} onOpen={openSurvivor} className="pr-3" />
                    </div>
                  );
                }
                if (row.kind === 'all-results') {
                  return (
                    <div key={row.key} className="mt-1 border-t border-border/60 pt-1">
                      <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={() => row.run()} className={`${rowClass(i)} text-[13px] font-semibold text-primary`}>
                        <CornerDownLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate">See all results for “{q}”</span>
                        <span className="shrink-0 text-[11px] font-normal text-muted-foreground">Enter</span>
                      </button>
                    </div>
                  );
                }
                const first = rows.findIndex((r) => r.kind === row.kind) === i;
                const meta = SECTION_META[row.kind === 'view-all' ? 'tickets' : row.kind === 'requester' ? 'requesters' : row.kind === 'agent' ? 'agents' : row.kind === 'department' ? 'departments' : row.kind === 'task' ? 'tasks' : row.kind === 'conversation' ? 'conversations' : row.kind === 'similar' ? 'similar' : 'tickets'];
                return (
                  <div key={row.key}>
                    {first && row.kind !== 'view-all' && (
                      <SectionHeading
                        icon={meta.Icon}
                        right={row.kind === 'ticket' && Number.isFinite(results?.totals?.tickets) ? (
                          <span className="text-[11px] tabular-nums text-muted-foreground">
                            {countLabel(results.totals.tickets, results?.totalsCapped?.tickets)}
                          </span>
                        ) : row.kind === 'conversation' && Number.isFinite(conversations?.total) ? (
                          <span className="text-[11px] tabular-nums text-muted-foreground">{countLabel(conversations.total, conversations.capped)}</span>
                        ) : null}
                      >
                        {meta.label}
                      </SectionHeading>
                    )}
                    {row.kind === 'ticket' && (
                      <div className="flex items-center">
                        <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={(e) => row.run(e)} className={`${rowClass(i)} min-w-0 flex-1`} title="Open in the peek panel · Ctrl-click for the full page">
                          <span className="shrink-0 font-mono text-[11px] font-bold text-muted-foreground">{row.ticket.displayRef}</span>
                          {row.ticket.workspaceName && <span className="shrink-0 rounded border border-border bg-muted/60 px-1 py-px text-[10px] font-semibold text-muted-foreground">{row.ticket.workspaceName}</span>}
                          <span className="min-w-0 flex-1 truncate text-foreground"><Highlight text={row.ticket.subject || '(no subject)'} q={q} /></span>
                          <span className="hidden shrink-0 items-center gap-2 text-[11px] text-muted-foreground sm:inline-flex">
                            {row.ticket.requesterName && <span className="max-w-[140px] truncate"><Highlight text={row.ticket.requesterName} q={q} /></span>}
                            {row.ticket.assigneeName && <span className="max-w-[120px] truncate">→ {row.ticket.assigneeName}</span>}
                            {row.ticket.status && <StatusPill status={row.ticket.status} size="sm" />}
                          </span>
                        </button>
                        {/* QA 11-09 #5: a ticket closed into another says where it went. */}
                        {!row.ticket.workspaceName && <CombinedIntoMark into={row.ticket.combinedInto} onOpen={openSurvivor} className="pr-3" />}
                      </div>
                    )}
                    {row.kind === 'similar' && (
                      <div className="flex items-center" data-testid="similar-row">
                        <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={(e) => row.run(e)} className={`${rowClass(i)} min-w-0 flex-1`} title="Matched by meaning, not by the words typed · Ctrl-click for a new tab">
                          <span className="shrink-0 font-mono text-[11px] font-bold text-muted-foreground">{row.ticket.displayRef}</span>
                          {row.ticket.workspaceName && <span className="shrink-0 rounded border border-border bg-muted/60 px-1 py-px text-[10px] font-semibold text-muted-foreground">{row.ticket.workspaceName}</span>}
                          <span className="min-w-0 flex-1 truncate text-foreground">{row.ticket.subject || '(no subject)'}</span>
                          <span className="hidden shrink-0 items-center gap-2 text-[11px] text-muted-foreground sm:inline-flex">
                            {row.ticket.requesterName && <span className="max-w-[140px] truncate">{row.ticket.requesterName}</span>}
                            {row.ticket.assigneeName && <span className="max-w-[120px] truncate">→ {row.ticket.assigneeName}</span>}
                            {row.ticket.status && <StatusPill status={row.ticket.status} size="sm" />}
                          </span>
                          <span className="hidden shrink-0 text-[11px] italic text-muted-foreground/75 sm:inline">matched by meaning</span>
                        </button>
                        {!row.ticket.workspaceName && <CombinedIntoMark into={row.ticket.combinedInto} onOpen={openSurvivor} className="pr-3" />}
                      </div>
                    )}
                    {row.kind === 'view-all' && (
                      <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={() => row.run()} className={`${rowClass(i)} text-[13px] font-semibold text-primary`}>
                        <CornerDownLeft className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        View all{Number.isFinite(row.total) ? ` ${countLabel(row.total, row.totalCapped)}` : ''} in the list
                      </button>
                    )}
                    {row.kind === 'requester' && (
                      <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={() => row.run()} className={rowClass(i)}>
                        <RequesterAvatar name={row.requester.name} email={row.requester.email} photoUrl={row.requester.photoUrl || null} />
                        <span className="min-w-0 flex-1 truncate">
                          <span className="font-medium text-foreground"><Highlight text={row.requester.name || row.requester.email} q={q} /></span>
                          <span className="text-muted-foreground"> · <Highlight text={row.requester.email} q={q} />{row.requester.jobTitle ? ` · ${row.requester.jobTitle}` : ''}{row.requester.department ? ` · ${row.requester.department}` : ''}</span>
                        </span>
                        <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">{row.requester.ticketCount ? `${row.requester.ticketCount} ticket${row.requester.ticketCount === 1 ? '' : 's'} →` : '→'}</span>
                      </button>
                    )}
                    {row.kind === 'agent' && (
                      <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={() => row.run()} className={rowClass(i)}>
                        <PersonAvatar name={row.agent.name} photoUrl={row.agent.photoUrl || null} size="h-6 w-6" textSize="text-[9px]" />
                        <span className="min-w-0 flex-1 truncate"><span className="font-medium text-foreground"><Highlight text={row.agent.name} q={q} /></span>{row.agent.location ? <span className="text-muted-foreground"> · {row.agent.location}</span> : null}</span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">agent →</span>
                      </button>
                    )}
                    {row.kind === 'department' && (
                      <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={() => row.run()} className={rowClass(i)}>
                        <Building2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate text-foreground"><Highlight text={row.department.name} q={q} /></span>
                        <span className="shrink-0 text-[11px] text-muted-foreground">filter the list →</span>
                      </button>
                    )}
                    {row.kind === 'conversation' && (
                      <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={(e) => row.run(e)} className={`${rowClass(i)} !items-start`} title="Open the ticket">
                        <MessageSquareText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground/70" aria-hidden="true" />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2 text-[12px]">
                            <span className="font-mono font-bold text-muted-foreground">{row.conversation.displayRef}</span>
                            {row.conversation.workspaceName && <span className="rounded border border-border bg-muted/60 px-1 py-px text-[10px] font-semibold text-muted-foreground">{row.conversation.workspaceName}</span>}
                            <span className="truncate text-foreground">{row.conversation.subject || '(no subject)'}</span>
                          </span>
                          <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">
                            {row.conversation.where === 'description' ? 'Description' : (row.conversation.authorName || 'Someone')}: <Snippet text={row.conversation.snippet} />
                          </span>
                        </span>
                      </button>
                    )}
                    {row.kind === 'task' && (
                      <button type="button" role="option" aria-selected={i === active} onMouseEnter={() => hoverRow(i)} onClick={() => row.run()} className={rowClass(i)}>
                        <CheckSquare className="h-3.5 w-3.5 shrink-0 text-muted-foreground/70" aria-hidden="true" />
                        <span className="min-w-0 flex-1 truncate text-foreground"><Highlight text={row.task.title} q={q} /><span className="text-muted-foreground"> · {row.task.ticket?.displayRef}</span></span>
                      </button>
                    )}
                  </div>
                );
              })}
              {/* Where "Similar meaning" will land: quiet, not an option, announced politely. */}
              {similarLoading && (
                <p className="flex items-center gap-1.5 px-3 pb-1 pt-2.5 text-[12px] text-muted-foreground" role="status" aria-live="polite" data-testid="similar-loading">
                  <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  Looking for similar tickets…
                </p>
              )}
              {noResults && (
                <div className="px-3 py-3 text-sm text-muted-foreground">
                  {allHistory ? (
                    <p>Nothing matches “{q}”. Press Enter to filter the list anyway.</p>
                  ) : (
                    <>
                      <p className="font-medium text-foreground/85">No match in open tickets or the last 12 months</p>
                      <p className="mt-0.5 text-[13px]">Older closed tickets aren’t included.</p>
                      <button type="button" onClick={() => setAllHistory(true)} className="tp-focus-ring mt-1.5 inline-flex items-center gap-1.5 rounded text-[13px] font-semibold text-primary hover:underline">
                        <History className="h-3.5 w-3.5" aria-hidden="true" /> Search all history
                      </button>
                    </>
                  )}
                </div>
              )}
              {results?.error && <p className="px-3 py-3 text-sm text-red-700 dark:text-red-200">Search is unavailable right now — Enter still filters the list.</p>}
              {!results && searching && <p className="px-3 py-3 text-sm text-muted-foreground">Searching…</p>}
            </>
          )}
          {/* Perf D3: 1–2 characters never reach message text — say so, where the conversations would be. */}
          {shortForText && (
            <p className="flex items-center gap-1.5 px-3 py-2 text-[12px] text-muted-foreground" data-testid="search-text-hint">
              <MessageSquareText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              Type 3 or more letters to search message text
            </p>
          )}
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 px-3 pt-2 pb-1 text-[11px] text-muted-foreground">
            <label className="inline-flex cursor-pointer items-center gap-1.5">
              <input type="checkbox" className="h-3.5 w-3.5 accent-primary" checked={withConversations} onChange={(e) => { setWithConversations(e.target.checked); writeFlag(CONVERSATIONS_KEY, e.target.checked); }} />
              <MessageSquareText className="h-3.5 w-3.5" aria-hidden="true" /> Include conversations
            </label>
            {canSwitchScope && (
              <label className="inline-flex cursor-pointer items-center gap-1.5" title="Search every workspace you can see">
                <input type="checkbox" className="h-3.5 w-3.5 accent-primary" checked={allWorkspaces} onChange={(e) => { setAllWorkspaces(e.target.checked); writeFlag(SCOPE_KEY, e.target.checked); }} />
                <Globe className="h-3.5 w-3.5" aria-hidden="true" /> All my workspaces
              </label>
            )}
            <span className="ml-auto">Try <span className="font-mono">#12345</span>, <span className="font-mono">TP-1042</span>, a name · ↑↓ · Enter · Esc</span>
          </div>
        </div>
      )}
    </div>
  );
}
