import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import TicketSearchBox, { viewAllSearch } from '../tickets/TicketSearchBox';
import { searchPageHref, ticketsTextHref } from '../search/searchItems';

// The all-in-one search in the app header (16 Sep 2026) — Vahid wanted it on
// every page, not only above the queue. Same box as before; here the results
// navigate instead of peeking, and "apply as filter" lands on the Tickets list
// (keeping the other filters when you are already there). "View all N in the
// list" is the exception (QA 10-20 #1): it drops every other filter, so the N
// it promised are all there.
// QA 11-18 #4: below the header's breakpoint the same box opens in an overlay;
// `inputRef` lets the header focus it there, `shortcut` stays on (the overlay
// only mounts once "/" or the icon opened it).
export default function HeaderSearch({ className = '', inputRef = null }) {
  const navigate = useNavigate();
  const location = useLocation();
  const onQueue = /^\/tickets\/?$/.test(location.pathname);
  // Only the queue's text is mirrored. The results page has its own box: a
  // header copy of its text would run every search a second time (the box
  // searches whenever its value changes), so on /search the header starts
  // empty and is there for a new search.
  const urlQ = onQueue ? (new URLSearchParams(location.search).get('q') || '') : '';
  const [value, setValue] = useState(urlQ);
  // The queue's own URL wins whenever it changes (a chip removed, a view picked).
  useEffect(() => { setValue(urlQ); }, [urlQ]);

  // Enter opens the results page (Dec 2026) — a PUSH, so Back walks the
  // searches. `state.commit` lets a mounted /search count the same text again.
  // The text moves into the page's box, so the header one empties.
  const seeAll = (q, opts) => {
    const text = String(q || '').trim();
    if (!text) return;
    navigate(searchPageHref(text, opts), { state: { commit: Date.now() } });
    setValue('');
  };
  const applyQuery = (q) => {
    const text = String(q || '').trim();
    // The × on the queue clears the queue's own text filter (as before the
    // results page), in place.
    if (!text && onQueue) {
      const next = new URLSearchParams(location.search);
      if (!next.has('q')) return;
      next.delete('q');
      next.delete('page');
      navigate(`/tickets?${next.toString()}`, { replace: true });
      return;
    }
    seeAll(text, {});
  };
  const viewAll = (q, opts) => navigate(`/tickets?${viewAllSearch(q, opts)}`);
  const openTicket = (id, { newTab } = {}) => {
    const path = `/tickets/${id}`;
    if (newTab) window.open(path, '_blank', 'noopener');
    else navigate(path);
  };

  return (
    <TicketSearchBox
      className={className}
      inputRef={inputRef}
      size="sm"
      // Semantic search (8 Dec 2026, owner decision): the header always shows
      // "Similar meaning" under the keyword sections.
      withSimilar
      value={value}
      onChange={setValue}
      onApply={applyQuery}
      onSeeAll={seeAll}
      onViewAll={viewAll}
      onOpenTicket={openTicket}
      onOpenRequester={(r) => navigate(`/requesters/${r.id}`, { state: { from: `${location.pathname}${location.search}` } })}
      onOpenAgent={(a) => navigate(`/technician/${a.id}`)}
      onOpenTask={(task) => { if (task?.ticket?.id) navigate(`/tickets/${task.ticket.id}?tab=tasks`); }}
      // Same place as the page's "Filter the Tickets list by this text", on the dropdown's scope.
      onFilterDepartment={(name, opts) => navigate(ticketsTextHref(name, { history: opts?.allTime ? 'all' : 'recent' }))}
    />
  );
}
