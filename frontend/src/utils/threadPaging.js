/**
 * The ticket page's conversation in pages (perf Phase 2D, Dec 2026).
 *
 * GET /tickets/:id returns the newest 50 messages (plus the opening message)
 * and `threadPage` = { pageSize, hasEarlier, before, earlierCount, openingId,
 * participants }. "Load earlier messages" asks GET /tickets/:id/thread?before=
 * for the 50 just older than `before` and prepends them. A live refetch (SSE,
 * after an action) must not drop what was loaded: it is merged by id.
 *
 * `before` is the keyset "<ISO occurredAt>,<id>" of the oldest paged message.
 */

/** { t, id } from a cursor string; null when absent or malformed. */
export function parseThreadCursor(value) {
  const raw = String(value || '');
  const cut = raw.lastIndexOf(',');
  if (cut <= 0) return null;
  const t = new Date(raw.slice(0, cut)).getTime();
  const id = Number(raw.slice(cut + 1));
  return Number.isFinite(t) && Number.isInteger(id) ? { t, id } : null;
}

function keyOf(entry) {
  return { t: new Date(entry?.occurredAt).getTime(), id: Number(entry?.id) };
}

/** Keyset order (occurredAt, then id): negative when a is older than b. */
export function compareKeys(a, b) {
  if (a.t !== b.t) return a.t < b.t ? -1 : 1;
  return a.id === b.id ? 0 : (a.id < b.id ? -1 : 1);
}

/**
 * A refetched ticket, keeping the older messages this page had already
 * loaded. The refetch is the truth for everything it covers (newest window +
 * opening message); entries older than its window that the page held stay,
 * and the page keeps the older cursor. An entry missing from inside the
 * refetched window was deleted and goes.
 */
export function mergeThreadRefetch(prev, next) {
  if (!prev || !next || prev.id !== next.id) return next;
  const nextPage = next.threadPage;
  if (!nextPage || !Array.isArray(next.thread) || !Array.isArray(prev.thread)) return next;
  const boundary = parseThreadCursor(nextPage.before);
  if (!nextPage.hasEarlier || !boundary) return next; // the refetch holds every message
  const prevPage = prev.threadPage || null;
  if (!prevPage) return next;
  const prevBoundary = parseThreadCursor(prevPage.before);
  const prevWentFurther = !prevPage.hasEarlier || (prevBoundary && compareKeys(prevBoundary, boundary) < 0);
  if (!prevWentFurther) return next;
  const have = new Set(next.thread.map((e) => e?.id));
  const kept = prev.thread.filter((e) => e && !have.has(e.id) && compareKeys(keyOf(e), boundary) < 0);
  return {
    ...next,
    thread: [...kept, ...next.thread],
    threadPage: {
      ...nextPage,
      hasEarlier: Boolean(prevPage.hasEarlier),
      before: prevPage.hasEarlier ? prevPage.before : null,
      earlierCount: prevPage.hasEarlier ? (prevPage.earlierCount || 0) : 0,
    },
  };
}

/**
 * The ticket with an earlier page prepended. `requestedBefore` is the cursor
 * the page was asked with: if the ticket has moved on since (another page
 * landed first), the entries still merge but the cursor stays where it is.
 */
export function prependEarlierPage(ticket, data, requestedBefore = undefined) {
  if (!ticket || !data) return ticket;
  const thread = Array.isArray(ticket.thread) ? ticket.thread : [];
  const have = new Set(thread.map((e) => e?.id));
  const added = (Array.isArray(data.entries) ? data.entries : []).filter((e) => e && !have.has(e.id));
  const current = ticket.threadPage || {};
  const stale = requestedBefore !== undefined && current.before !== requestedBefore;
  const page = data.page || {};
  return {
    ...ticket,
    thread: [...added, ...thread],
    threadPage: stale ? current : {
      ...current,
      hasEarlier: Boolean(page.hasEarlier),
      before: page.hasEarlier ? (page.before ?? null) : null,
      earlierCount: page.hasEarlier ? (Number(page.earlierCount) || 0) : 0,
    },
  };
}

/** The note shown over a filtered conversation while older messages are not loaded. */
export function earlierHint(loadedCount) {
  return `Showing the latest ${loadedCount} — load earlier to see more`;
}

/** The element that scrolls `el` (the page itself when no ancestor scrolls). */
export function scrollParentOf(el) {
  let node = el?.parentElement || null;
  while (node && node !== document.body && node !== document.documentElement) {
    const style = window.getComputedStyle(node);
    if (/(auto|scroll|overlay)/.test(`${style.overflowY}`) && node.scrollHeight > node.clientHeight) return node;
    node = node.parentElement;
  }
  return document.scrollingElement || document.documentElement;
}
