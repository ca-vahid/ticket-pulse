import { useCallback, useEffect, useRef, useState } from 'react';
import { searchAPI, knowledgeAPI, getWorkspaceId } from '../services/api';
import { getSearchArea } from '../components/search/searchAreas';

const TTL_MS = 5 * 60 * 1000;
// One entry per page: `ws|area|q|scope|history|status|offset|limit`.
const cache = new Map();

export function clearSearchAreaCache() {
  cache.clear();
}

const EMPTY = { rows: [], total: 0, totalCapped: false, hasMore: false, unavailable: false, disabled: false };

const MAX_ENTRIES = 300;

function remember(key, page) {
  const now = Date.now();
  for (const [k, v] of cache) if (now - v.at > TTL_MS) cache.delete(k);
  cache.delete(key);
  cache.set(key, { ...page, at: now });
  while (cache.size > MAX_ENTRIES) cache.delete(cache.keys().next().value);
}

function baseKeyOf({ area, q, scope, history, ticketStatus, conversationSource, limit }) {
  return [getWorkspaceId() ?? '', area, q, scope || '', history || '', ticketStatus || '', conversationSource || 'all', limit].join('|');
}
const pageKey = (base, offset) => `${base}|${offset}`;

function fresh(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > TTL_MS) { cache.delete(key); return null; }
  return hit;
}

function isAbort(err, signal) {
  return !!(signal?.aborted || err?.name === 'CanceledError' || err?.name === 'AbortError' || err?.code === 'ERR_CANCELED');
}

async function fetchPage({ source, area, apiType, q, scope, history, ticketStatus, conversationSource, offset, limit, commit }, signal) {
  if (source === 'knowledge') {
    try {
      const res = await knowledgeAPI.search(q, { limit: Math.min(limit, 20), from: 'search', ...(commit ? { commit: 1 } : {}), signal });
      const rows = Array.isArray(res?.data) ? res.data : [];
      return { rows, total: rows.length, totalCapped: false, hasMore: false, unavailable: false };
    } catch (err) {
      if (!isAbort(err, signal) && (err?.response?.status === 403 || err?.status === 403)) {
        return { ...EMPTY, unavailable: true };
      }
      throw err;
    }
  }
  const res = await searchAPI.area({ q, types: apiType || area, scope, history, offset, limit, ticketStatus, conversationSource }, { signal });
  const d = res?.data || {};
  const rows = d.sections?.[area] || [];
  return {
    rows,
    total: d.totals?.[area] ?? rows.length,
    totalCapped: !!d.totalsCapped?.[area],
    hasMore: !!d.hasMore?.[area],
    unavailable: !!d.unavailable?.[area],
    // Switched off in every searched workspace (Settings → Search).
    disabled: Array.isArray(d.disabled) && d.disabled.includes(apiType || area),
  };
}

/**
 * Rows for ONE search area, with a 5 minute module cache, abort of the
 * superseded request and a stale-response guard.
 *
 * Args: `{ area, q, scope, history, offset = 0, limit, ticketStatus, conversationSource = 'all', commit, enabled = true }`.
 * Returns: `{ rows, total, totalCapped, hasMore, loading, error, unavailable, disabled, retry, loadMore }`
 * (`disabled`: the server says the area is switched off in every searched workspace).
 *
 * - `area: 'pages'` is local: the hook never requests and returns nothing.
 * - `area: 'knowledge'` goes to knowledgeAPI.search (from=search); a 403 gives
 *   `{ rows: [], unavailable: true }`. Other areas call `/api/search?types=<area>`.
 * - A request cancelled by a newer key is not an error.
 * - `loadMore()` fetches the next page (offset + limit) and APPENDS it to `rows`;
 *   each page is cached by its own offset. Any change of workspace, area, q,
 *   scope, history, status or limit resets paging back to `offset`.
 * - `hasMore`, `total` and `totalCapped` come from the latest loaded page (an
 *   empty later page keeps the previous page's total and totalCapped).
 */
export function useSearchArea({
  area, q = '', scope, history, offset = 0, limit = 25, ticketStatus, conversationSource = 'all', commit, enabled = true,
} = {}) {
  const def = getSearchArea(area);
  const source = def?.source;
  const query = (q || '').trim();
  const active = !!enabled && !!def && source !== 'local' && query.length >= 2;

  const base = baseKeyOf({ area, q: query, scope, history, ticketStatus, conversationSource, limit });
  const [pageIndex, setPageIndex] = useState({ base, n: 0 });
  const [, setTick] = useState(0);
  const [errState, setErrState] = useState(null); // { key, error }
  const [retryTick, setRetryTick] = useState(0);

  // A new base key resets paging (derived during render, no extra paint).
  const n = pageIndex.base === base ? pageIndex.n : 0;
  if (pageIndex.base !== base) setPageIndex({ base, n: 0 });

  // Which pages (0..n) are not in the cache (or expired)? Fetch the first one.
  // `fresh()` drops expired entries, so any re-render after the TTL notices.
  let rows = [];
  let last = null;
  // The count to show: the latest page's, except an empty later page (past the
  // end: conversations read their count off the rows, so it comes back 0) —
  // then the previous page's count stands.
  let counted = null;
  let missingOffset = null;
  for (let i = 0; i <= n; i += 1) {
    const off = offset + i * limit;
    const hit = active ? fresh(pageKey(base, off)) : null;
    if (!hit) { if (missingOffset === null) missingOffset = off; continue; }
    rows = rows.concat(hit.rows);
    last = hit;
    if (!counted || (hit.rows || []).length > 0) counted = hit;
  }
  const missingKey = active && missingOffset !== null ? pageKey(base, missingOffset) : null;
  const baseRef = useRef(base);
  baseRef.current = base;
  const canLoadMoreRef = useRef(false);
  canLoadMoreRef.current = active && missingKey === null && !!last && last.hasMore;

  useEffect(() => {
    if (!missingKey) return undefined;
    const controller = new AbortController();
    const key = missingKey;
    fetchPage({
      source, area, apiType: def.apiType, q: query, scope, history, ticketStatus, conversationSource, offset: missingOffset, limit, commit,
    }, controller.signal)
      .then((page) => {
        if (controller.signal.aborted || baseRef.current !== base) return;
        remember(key, page);
        setErrState(null);
        setTick((t) => t + 1);
      })
      .catch((error) => {
        if (isAbort(error, controller.signal) || baseRef.current !== base) return;
        setErrState({ key, error });
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [missingKey, retryTick]);

  const loadMore = useCallback(() => {
    if (!canLoadMoreRef.current) return;
    canLoadMoreRef.current = false; // a second call before the re-render is a no-op
    setPageIndex((cur) => (cur.base === base ? { base, n: cur.n + 1 } : cur));
  }, [base]);

  const retry = useCallback(() => {
    setErrState(null);
    setRetryTick((t) => t + 1);
  }, []);

  if (!active) {
    return { ...EMPTY, loading: false, error: null, retry, loadMore };
  }

  const error = errState && errState.key === missingKey ? errState.error : null;
  return {
    rows,
    total: counted ? counted.total : 0,
    totalCapped: counted ? counted.totalCapped : false,
    hasMore: last && !missingKey ? last.hasMore : false,
    loading: !!missingKey && !error,
    error,
    unavailable: last ? last.unavailable : false,
    disabled: last ? !!last.disabled : false,
    retry,
    loadMore,
  };
}

export default useSearchArea;
