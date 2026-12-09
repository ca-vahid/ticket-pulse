import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Link, useLocation, useNavigate, useNavigationType, useSearchParams,
} from 'react-router-dom';
import { Activity, Search, X } from 'lucide-react';
import AppHeader from '../components/AppHeader';
import MobileTabBar from '../components/nav/MobileTabBar';
import TicketPreview from '../components/tickets/TicketPreview';
import { countLabel, dedupeSimilar, directRef } from '../components/tickets/TicketSearchBox';
import { knowledgeAPI, ticketsAPI } from '../services/api';
import { useAuth } from '../contexts/AuthContext';
import { useWorkspace } from '../contexts/WorkspaceContext';
import { applyWidth, useLayoutWidth } from '../contexts/LayoutContext';
import {
  canViewOps, isWorkspaceAdmin, useDashboardAccess, useWorkspaceRole,
} from '../components/nav/navDestinations';
import { useUrgentResponseStatus } from '../hooks/useUrgentResponseStatus';
import { useHrLifecycleStatus } from '../hooks/useHrLifecycleStatus';
import { useSearchArea } from '../hooks/useSearchArea';
import useMediaQuery from '../hooks/useMediaQuery';
import { buildSearchPages, matchSearchPages } from '../utils/searchPages';
import { getRecentSearches, getRecentTickets, rememberSearch } from '../utils/recentSearches';
import { SEARCH_AREAS_UI } from '../components/search/searchAreas';
import { useSearchSettings } from '../components/search/useSearchSettings';
import useAreaSummaries, { BLOCK_ROWS } from '../components/search/useAreaSummaries';
import {
  canOpenTechnicianPage, goToItems, itemsFor, ticketsTextHref,
} from '../components/search/searchItems';
import useResultsKeyboard from '../components/search/useResultsKeyboard';
import SearchAreaNav from '../components/search/SearchAreaNav';
import SearchBlock from '../components/search/SearchBlock';
import SearchRow from '../components/search/SearchRow';
import GoToBand from '../components/search/GoToBand';
import SearchAreaView from '../components/search/SearchAreaView';
import { NoResults, ShortQuery } from '../components/search/SearchEmptyState';

/**
 * Search results page (/search, Dec 2026): everything search finds, one block
 * per area in a fixed order, each painting as its own request lands. URL:
 * q, area (all | id), scope (ws | all), history (recent | all), status, in,
 * peek. Typing replaces the URL; Enter, areas and filters push it, so Back
 * walks the searches the person meant. Spec:
 * docs/superpowers/specs/2026-12-08-search-results-page-design.md.
 */
const TYPE_DEBOUNCE_MS = 250;
const PAGE_ROWS = 25;
const PAGED = new Set(['tickets', 'conversations', 'requesters', 'agents', 'tasks', 'departments']);
const FULL_WIDTH = new Set(['tickets', 'conversations', 'similar', 'knowledge']);
const STATUS_TABS = [{ value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }, { value: 'any', label: 'Any' }];
const SOURCE_TABS = [{ value: 'messages', label: 'Replies & notes' }, { value: 'descriptions', label: 'Descriptions' }, { value: 'all', label: 'Both' }];
const pick = (value, allowed, fallback) => (allowed.includes(value) ? value : fallback);
// Text links and buttons: a 44 px touch target below the desktop layout.
const LINK_TARGET = 'tp-focus-ring inline-flex min-h-[44px] items-center rounded text-[13px] font-semibold text-primary hover:underline lg:min-h-0';

export default function SearchResults() {
  const { user } = useAuth();
  const { currentWorkspace, availableWorkspaces, switchWorkspace } = useWorkspace();
  const wsRole = useWorkspaceRole();
  const dashboard = useDashboardAccess();
  const adminHere = isWorkspaceAdmin(user, wsRole);
  const urgent = useUrgentResponseStatus({ enabled: Boolean(user) });
  const hr = useHrLifecycleStatus({ enabled: adminHere && user?.role !== 'agent' });
  const settings = useSearchSettings(currentWorkspace?.id);
  const desktop = useMediaQuery('(min-width: 1024px)', { fallback: true });
  const { width: layoutWidth } = useLayoutWidth();
  const navigate = useNavigate();
  const navigationType = useNavigationType();
  const location = useLocation();
  const [sp, setSp] = useSearchParams();
  const spRef = useRef(sp);
  spRef.current = sp;

  // ---- URL state ------------------------------------------------------------
  const urlQ = sp.get('q') || '';
  const q = urlQ.trim();
  const canWidenScope = (availableWorkspaces || []).length > 1;
  const scope = sp.get('scope') === 'all' && canWidenScope ? 'all' : 'ws';
  const historyParam = pick(sp.get('history'), ['recent', 'all'], null);
  const history = historyParam || settings?.defaultHistory || 'recent';
  const status = pick(sp.get('status'), ['open', 'closed', 'any'], 'any');
  const source = pick(sp.get('in'), ['messages', 'descriptions'], 'all');
  const peek = Number(sp.get('peek')) || null;

  const setParams = useCallback((patch, { push = true } = {}) => {
    const next = new URLSearchParams(spRef.current);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === undefined || v === '') next.delete(k); else next.set(k, String(v));
    }
    setSp(next, { replace: !push });
  }, [setSp]);

  const hrefFor = useCallback((areaId) => {
    const next = new URLSearchParams(sp);
    ['peek', 'status', 'in'].forEach((k) => next.delete(k));
    if (areaId === 'all') next.delete('area'); else next.set('area', areaId);
    return { pathname: '/search', search: `?${next.toString()}` };
  }, [sp]);

  // ---- the box: live while typing (replace), committed on Enter (push) ------
  const [text, setText] = useState(urlQ);
  const lastWrittenRef = useRef(urlQ);
  // A committed search (Knowledge gap signal): the query the page opened with,
  // Enter on the page, or a new query pushed here from the header. `seq` makes
  // every commit count once, even for the same text.
  const [committed, setCommitted] = useState(() => ({ q, seq: 1 }));
  useEffect(() => {
    if (urlQ === lastWrittenRef.current) return;
    lastWrittenRef.current = urlQ;
    setText(urlQ);
    if (navigationType === 'PUSH') setCommitted((c) => ({ q: urlQ.trim(), seq: c.seq + 1 }));
  }, [urlQ]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (text === lastWrittenRef.current) return undefined;
    const timer = setTimeout(() => { lastWrittenRef.current = text; setParams({ q: text, peek: null }, { push: false }); }, TYPE_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, setParams]);
  const commit = useCallback((value) => {
    const v = String(value ?? '').trim();
    lastWrittenRef.current = v;
    setText(v);
    setCommitted((c) => ({ q: v, seq: c.seq + 1 }));
    if (v.length >= 2) rememberSearch(v);
    setParams({ q: v, peek: null }, { push: true });
  }, [setParams]);
  useEffect(() => { if (q.length >= 2) rememberSearch(q); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- who may see what -----------------------------------------------------
  const ready = settings !== null && q.length >= 2;
  const isAgent = user?.role === 'agent';
  const on = useMemo(() => {
    const areas = settings?.areas || {};
    const map = {};
    for (const a of SEARCH_AREAS_UI) {
      if (a.id === 'tickets') map[a.id] = true;
      else if (a.id === 'knowledge') map[a.id] = canViewOps(user, wsRole) && !isAgent && areas.knowledge !== false;
      else if (a.id === 'pages') map[a.id] = areas.pages !== false;
      // Across workspaces each workspace's own switches apply on the server.
      else map[a.id] = scope === 'all' ? true : areas[a.id] !== false;
    }
    return map;
  }, [settings, user, wsRole, isAgent, scope]);
  const queryOn = useMemo(() => Object.fromEntries(Object.entries(on).map(([k, v]) => [k, v && ready])), [on, ready]);

  // DashboardRoute's exact rule (technician pages and the Dashboard).
  const canOpenTechnician = canOpenTechnicianPage({ user, opsTier: canViewOps(user, wsRole), dashboardViewOnly: dashboard.viewOnly });
  const pageList = useMemo(() => buildSearchPages({ user, wsRole, canSeeDashboard: canOpenTechnician })
    .filter((p) => !(p.id === 'oncall' && !urgent.visible) && !(p.id === 'onboarding' && !hr.available)),
  [user, wsRole, canOpenTechnician, urgent.visible, hr.available]);
  const pageMatches = useMemo(() => (ready && on.pages ? matchSearchPages(pageList, q, 200) : []), [ready, on.pages, pageList, q]);

  // ---- data -----------------------------------------------------------------
  const s = useAreaSummaries({ q, scope, history, on: queryOn });
  // Knowledge gap signal: one commit=1 request per committed query, sent once
  // the page's own Knowledge rows are in (so its query embedding is cached on
  // the server) — rows fetched while typing are cached without it.
  const commitSentRef = useRef(0);
  useEffect(() => {
    if (!queryOn.knowledge || committed.q !== q || commitSentRef.current === committed.seq || s.knowledge.loading) return;
    commitSentRef.current = committed.seq;
    knowledgeAPI.search(q, { from: 'search', commit: true, limit: 1 }).catch(() => {});
  }, [committed, q, queryOn.knowledge, s.knowledge.loading]);
  const results = { ...s, pages: { rows: pageMatches, total: pageMatches.length, loading: false, error: null } };
  const visible = SEARCH_AREAS_UI.filter((a) => on[a.id] && !results[a.id]?.disabled);
  const area = visible.some((a) => a.id === sp.get('area')) ? sp.get('area') : 'all';
  const areaDef = visible.find((a) => a.id === area) || null;
  const paged = PAGED.has(area);
  const detail = useSearchArea({
    area: paged ? area : 'tickets', q, scope, history, limit: PAGE_ROWS, ticketStatus: area === 'tickets' ? status : undefined, conversationSource: area === 'conversations' ? source : 'all', enabled: ready && paged,
  });
  const openCount = useSearchArea({ area: 'tickets', q, scope, history, limit: 1, ticketStatus: 'open', enabled: ready && area === 'tickets' });
  const closedCount = useSearchArea({ area: 'tickets', q, scope, history, limit: 1, ticketStatus: 'closed', enabled: ready && area === 'tickets' });
  const [pagesShown, setPagesShown] = useState(PAGE_ROWS);
  useEffect(() => { setPagesShown(PAGE_ROWS); }, [q, area]);

  const totalOf = (id) => (id === 'similar' ? (results.similar.rows || []).length : Number(results[id]?.total) || 0);
  const countOf = (id) => countLabel(totalOf(id), Boolean(results[id]?.totalCapped));
  const settled = ready && visible.every((a) => !results[a.id]?.loading);
  const totalAll = visible.reduce((sum, a) => sum + totalOf(a.id), 0);
  const allCapped = visible.some((a) => results[a.id]?.totalCapped);

  // Seconds from a new search to the last area landing.
  const searchKey = `${q}|${scope}|${history}`;
  const startRef = useRef({ key: '', at: 0 });
  if (startRef.current.key !== searchKey) startRef.current = { key: searchKey, at: performance.now() };
  const [elapsed, setElapsed] = useState(null);
  useEffect(() => { if (settled) setElapsed((performance.now() - startRef.current.at) / 1000); else setElapsed(null); }, [settled, searchKey]);

  // ---- rows (one flat list, in render order, for the keyboard) --------------
  const peekReturnRef = useRef(null);
  const peekPushedRef = useRef(false);
  const ctx = useMemo(() => ({
    canOpenTechnician,
    currentWorkspaceId: currentWorkspace?.id,
    peek: (id) => {
      // Remember where the person was, so closing the peek gives focus back.
      const el = document.activeElement;
      peekReturnRef.current = { id, el: el?.getAttribute?.('data-testid') === 'search-row' ? el : null };
      peekPushedRef.current = true;
      setParams({ peek: id }, { push: true });
    },
    navigate,
    switchWorkspace,
    from: `${location.pathname}${location.search}`,
  }), [canOpenTechnician, currentWorkspace?.id, setParams, navigate, switchWorkspace, location.pathname, location.search]);

  // Cheap to rebuild; the keyboard keeps its highlight by row key, not identity.
  const blockRows = {};
  for (const a of visible) {
    const rows = a.id === 'similar'
      ? dedupeSimilar(results.similar.rows, (results.tickets.rows || []).slice(0, BLOCK_ROWS), BLOCK_ROWS)
      : (results[a.id].rows || []).slice(0, BLOCK_ROWS);
    blockRows[a.id] = itemsFor(a.id, rows, ctx);
  }
  const ref = directRef(q);
  const gotos = area === 'all'
    ? goToItems({ ref, tickets: results.tickets.rows, knowledge: results.knowledge.rows, pages: pageMatches }, ctx)
    : [];
  // Until the search settles, a Go-to slot that may still fill (Knowledge, a
  // typed ref's ticket) holds its place, so the band never lands above rows.
  const pendingGoto = area === 'all' && ready && !settled
    ? { ticket: Boolean(ref), knowledge: Boolean(on.knowledge) }
    : {};
  const bandEntries = ['ticket', 'knowledge', 'page'].flatMap((kind) => {
    const hit = gotos.find((g) => g.goto === kind);
    if (hit) return [hit];
    return pendingGoto[kind] ? [{ pending: true, key: `pending-${kind}` }] : [];
  });
  let areaRows = [];
  if (area !== 'all') {
    if (paged) areaRows = itemsFor(area, detail.rows, ctx);
    else if (area === 'pages') areaRows = itemsFor('pages', pageMatches.slice(0, pagesShown), ctx);
    else areaRows = itemsFor(area, results[area]?.rows || [], ctx);
  }

  // Every block stays mounted until the whole search has settled (an empty one
  // says so in one line); only then do empty areas fold into the line below.
  const shownBlocks = settled
    ? visible.filter((a) => (results[a.id].error || (a.id === 'similar' && results.similar.unavailable) || blockRows[a.id].length > 0))
    : visible;
  const emptyAreas = visible.filter((a) => !shownBlocks.includes(a));
  const items = area === 'all' ? [...gotos, ...shownBlocks.flatMap((a) => blockRows[a.id])] : areaRows;

  const inputRef = useRef(null);
  const resultsRef = useRef(null);
  const onArea = useCallback((delta) => {
    const order = ['all', ...visible.map((a) => a.id)];
    const next = order[(order.indexOf(area) + delta + order.length) % order.length];
    navigate(hrefFor(next));
  }, [visible, area, navigate, hrefFor]);
  const kb = useResultsKeyboard({ items, inputRef, containerRef: resultsRef, onArea, enabled: !peek });

  // ---- peek: the ticket opens over the page; meta fetched once -------------
  const [meta, setMeta] = useState(null);
  const metaAskedRef = useRef(false);
  useEffect(() => {
    if (!peek || metaAskedRef.current) return;
    metaAskedRef.current = true;
    ticketsAPI.meta().then((res) => setMeta(res?.data || {})).catch(() => setMeta({}));
  }, [peek]);
  // Closing: step Back over the entry the page pushed (so the next Back is a
  // real one); a peek that came in with the address is replaced instead.
  const closePeek = useCallback(() => {
    if (peekPushedRef.current) navigate(-1);
    else setParams({ peek: null }, { push: false });
  }, [navigate, setParams]);
  // However the peek closed (its button, Back, Esc), focus goes back to the row.
  useEffect(() => {
    if (peek) return;
    peekPushedRef.current = false;
    const back = peekReturnRef.current;
    if (!back) return;
    peekReturnRef.current = null;
    const row = back.el?.isConnected ? back.el : resultsRef.current?.querySelector(`[data-testid="search-row"][href="/tickets/${back.id}"]`);
    row?.focus();
  }, [peek]);

  const navAreas = [
    { id: 'all', title: 'All results', short: 'All', countText: `${totalAll}${allCapped ? '+' : ''}`, loading: ready && !settled, empty: settled && totalAll === 0 },
    ...visible.map((a) => ({ id: a.id, title: a.title, short: a.short, countText: countOf(a.id), loading: Boolean(results[a.id].loading), empty: !results[a.id].loading && totalOf(a.id) === 0 })),
  ];
  const noResults = settled && totalAll === 0 && !gotos.length && !visible.some((a) => results[a.id].error);
  const historyNote = history === 'all' ? 'in all history' : 'in open + last 12 months';
  let index = gotos.length;
  const block = (a) => {
    const r = results[a.id];
    const rows = blockRows[a.id];
    const start = index;
    index += rows.length;
    return (
      <SearchBlock
        key={a.id}
        area={a}
        countText={countOf(a.id)}
        hint={a.hint}
        loading={r.loading}
        error={r.error}
        onRetry={r.retry}
        skeleton={BLOCK_ROWS}
        notice={a.id === 'similar' && r.unavailable ? 'Similar meaning is unavailable right now.' : null}
        emptyText={rows.length === 0 ? `Nothing in ${a.title} for “${q}”.` : null}
        seeAll={totalOf(a.id) > 0 ? <Link to={hrefFor(a.id)} className={LINK_TARGET}>See all {countOf(a.id)} →</Link> : null}
      >
        {rows.map((item, i) => (
          <SearchRow key={item.key} item={item} index={start + i} q={q} active={start + i === kb.activeIndex} onFocusRow={kb.onFocusRow} showWorkspace={scope === 'all'} />
        ))}
      </SearchBlock>
    );
  };

  return (
    <div className="tp-tickets-backdrop min-h-screen md:pl-[58px]">
      <AppHeader activePage="search" />
      <main className={applyWidth('max-w-7xl mx-auto px-4 pt-5 pb-24 sm:px-6 lg:pb-10', layoutWidth)}>
        <form role="search" onSubmit={(e) => { e.preventDefault(); commit(text); }} className="flex flex-wrap items-center gap-3">
          <label htmlFor="search-page-q" className="sr-only">Search</label>
          <div className="relative min-w-0 flex-[1_1_28rem]">
            <Search className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            <input
              id="search-page-q"
              ref={inputRef}
              type="search"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={kb.onInputKeyDown}
              onFocus={kb.clearActive}
              placeholder="Search tickets, conversations, Knowledge, people, pages…"
              autoComplete="off"
              enterKeyHint="search"
              className="tp-focus-ring h-12 w-full rounded-2xl border-2 border-primary/70 bg-card pl-12 pr-12 text-base font-medium text-foreground shadow-soft placeholder:font-normal placeholder:text-muted-foreground/75 sm:h-[52px] sm:text-lg [&::-webkit-search-cancel-button]:hidden"
            />
            {text && (
              <button type="button" aria-label="Clear search" onClick={() => { setText(''); inputRef.current?.focus(); }} className="tp-focus-ring absolute right-2 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-xl text-muted-foreground hover:text-foreground">
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            )}
          </div>
          {canWidenScope && (
            <select aria-label="Workspaces" value={scope} onChange={(e) => setParams({ scope: e.target.value === 'all' ? 'all' : null, peek: null })} className="tp-focus-ring h-11 min-w-0 flex-1 rounded-xl border border-input bg-card px-3 text-sm font-medium text-foreground/85 sm:flex-none">
              <option value="ws">This workspace</option>
              <option value="all">All my workspaces</option>
            </select>
          )}
          <select aria-label="History" value={history} onChange={(e) => setParams({ history: e.target.value, peek: null })} className="tp-focus-ring h-11 min-w-0 flex-1 rounded-xl border border-input bg-card px-3 text-sm font-medium text-foreground/85 sm:flex-none">
            <option value="recent">Open + last 12 months</option>
            <option value="all">All history</option>
          </select>
        </form>
        <p className="mt-3 flex flex-wrap items-center gap-x-1.5 px-1 text-[13px] text-muted-foreground">
          {ready && !settled && <Activity className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {ready && <span>About <b className="font-semibold text-foreground">{totalAll}{allCapped ? '+' : ''} results</b> across {visible.length} areas{elapsed !== null ? ` · ${elapsed.toFixed(1)} s` : ''}</span>}
          {desktop && <span className="text-muted-foreground/75">· ↑↓ move · Enter open · Ctrl+Enter new tab · [ ] switch area · / search</span>}
        </p>
        <p data-testid="search-live" className="sr-only" role="status" aria-live="polite">{settled ? `${totalAll}${allCapped ? '+' : ''} result${totalAll === 1 ? '' : 's'}` : ''}</p>

        {q.length < 2 ? (
          <div className="mt-6 max-w-3xl">
            <ShortQuery recent={getRecentSearches()} recentTickets={getRecentTickets()} onSearch={commit} onOpenTicket={ctx.peek} />
          </div>
        ) : !settings ? (
          <div className="mt-10 flex justify-center text-muted-foreground"><Activity className="h-6 w-6 animate-spin" aria-label="Loading search" /></div>
        ) : (
          <div className={`mt-5 ${desktop ? 'flex items-start gap-6' : ''}`}>
            {desktop ? (
              <div className="w-[232px] shrink-0">
                <SearchAreaNav areas={navAreas} active={area} hrefFor={hrefFor} footnote={`Areas with no results stay listed, dimmed.${adminHere ? ' Choose areas in Settings → Search.' : ''}`} />
              </div>
            ) : (
              <SearchAreaNav areas={navAreas} active={area} hrefFor={hrefFor} desktop={false} />
            )}
            <div ref={resultsRef} onKeyDown={kb.onResultsKeyDown} className={`flex min-w-0 flex-1 flex-col gap-5 ${desktop ? '' : 'mt-4'}`}>
              {area !== 'all' && areaDef ? (
                <SearchAreaView
                  area={areaDef}
                  items={areaRows}
                  q={q}
                  countText={countLabel(paged ? detail.total : totalOf(area), paged ? detail.totalCapped : Boolean(results[area]?.totalCapped))}
                  scopeNote={area === 'tickets' || area === 'conversations' || area === 'similar' ? historyNote : ''}
                  loading={paged ? detail.loading : Boolean(results[area]?.loading)}
                  error={paged ? detail.error : results[area]?.error}
                  onRetry={paged ? detail.retry : results[area]?.retry}
                  notice={area === 'similar' && results.similar.unavailable ? 'Similar meaning is unavailable right now.' : (area === 'similar' ? 'Matched by meaning, not by the words typed.' : null)}
                  hasMore={paged ? detail.hasMore : area === 'pages' && pageMatches.length > pagesShown}
                  onMore={paged ? detail.loadMore : () => setPagesShown((n) => n + PAGE_ROWS)}
                  filters={area === 'tickets' ? {
                    label: 'Status',
                    value: status,
                    onPick: (v) => setParams({ status: v === 'any' ? null : v, peek: null }),
                    options: STATUS_TABS.map((t) => ({ ...t, count: t.value === 'open' ? countLabel(openCount.total, openCount.totalCapped) : t.value === 'closed' ? countLabel(closedCount.total, closedCount.totalCapped) : countOf('tickets') })),
                  } : area === 'conversations' ? {
                    label: 'Where', value: source, onPick: (v) => setParams({ in: v === 'all' ? null : v, peek: null }), options: SOURCE_TABS,
                  } : null}
                  action={area === 'tickets' ? { to: ticketsTextHref(q), label: 'Filter the Tickets list by this text' }
                    : area === 'knowledge' ? { to: '/knowledge', label: 'Open Knowledge library' } : null}
                  activeIndex={kb.activeIndex}
                  onFocusRow={kb.onFocusRow}
                  showWorkspace={scope === 'all'}
                />
              ) : noResults ? (
                <NoResults
                  q={q}
                  recentOnly={history !== 'all'}
                  canWidenScope={canWidenScope && scope !== 'all'}
                  onAllHistory={() => setParams({ history: 'all' })}
                  onAllWorkspaces={() => setParams({ scope: 'all' })}
                  similarOff={adminHere && settings.areas.similar === false}
                />
              ) : (
                <>
                  <GoToBand entries={bandEntries} q={q} activeIndex={kb.activeIndex} onFocusRow={kb.onFocusRow} />
                  {shownBlocks.filter((a) => FULL_WIDTH.has(a.id)).map(block)}
                  {shownBlocks.some((a) => !FULL_WIDTH.has(a.id)) && (
                    <div className="grid gap-5 xl:grid-cols-2">{shownBlocks.filter((a) => !FULL_WIDTH.has(a.id)).map(block)}</div>
                  )}
                  {settled && emptyAreas.length > 0 && (
                    <div data-testid="search-empty-line" className="flex flex-wrap items-center gap-x-3 px-1 text-[13px] text-muted-foreground">
                      <span>Nothing in {emptyAreas.map((a) => a.title).join(', ').replace(/, ([^,]*)$/, ' or $1')} for “{q}”.</span>
                      {history !== 'all' && <button type="button" onClick={() => setParams({ history: 'all' })} className={LINK_TARGET}>Search all history</button>}
                      {canWidenScope && scope !== 'all' && <button type="button" onClick={() => setParams({ scope: 'all' })} className={LINK_TARGET}>Search all my workspaces</button>}
                      <Link to={ticketsTextHref(q)} className={LINK_TARGET}>Filter the Tickets list by this text</Link>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </main>
      {peek && (
        <TicketPreview ticketId={peek} meta={meta} metaPending={!meta} onClose={closePeek} onChanged={() => {}} />
      )}
      <MobileTabBar />
    </div>
  );
}
