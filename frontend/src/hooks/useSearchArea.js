import { useCallback, useEffect, useRef, useState } from 'react';
import { searchAPI, knowledgeAPI, getWorkspaceId } from '../services/api';
import { getSearchArea } from '../components/search/searchAreas';

const TTL_MS = 5 * 60 * 1000;
// One entry per page: `ws|area|q|scope|history|status|offset|limit`.
const cache = new Map();

export function clearSearchAreaCache() {
  cache.clear();
}

const EMPTY = { rows: [], total: 0, totalCapped: false, hasMore: false, unavailable: false };

function baseKeyOf({ area, q, scope, history, ticketStatus, limit }) {
  return [getWorkspaceId() ?? '', area, q, scope || '', history || '', ticketStatus || '', limit].join('|');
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

async function fetchPage({ source, area, apiType, q, scope, history, ticketStatus, offset, limit, commit }, signal) {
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
  const res = await searchAPI.area({ q, types: apiType || area, scope, history, offset, limit, ticketStatus }, { signal });
  const d = res?.data || {};
  const rows = d.sections?.[area] || [];
  return {
    rows,
    total: d.totals?.[area] ?? rows.length,
    totalCapped: !!d.totalsCapped?.[area],
    hasMore: !!d.hasMore?.[area],
    unavailable: !!d.unavailable?.[area],
  };
}

/**
 * Rows for ONE search area, with a 5 minute module cache, abort of the
 * superseded request and a stale-response guard.
 *
 * Args: `{ area, q, scope, history, offset = 0, limit, ticketStatus, commit, enabled = true }`.
 * Returns: `{ rows, total, totalCapped, hasMore, loading, error, unavailable, retry, loadMore }`.
 *
 * - `area: 'pages'` is local: the hook never requests and returns nothing.
 * - `area: 'knowledge'` goes to knowledgeAPI.search (from=search); a 403 gives
 *   `{ rows: [], unavailable: true }`. Other areas call `/api/search?types=<area>`.
 * - A request cancelled by a newer key is not an error.
 * - `loadMore()` fetches the next page (offset + limit) and APPENDS it to `rows`;
 *   each page is cached by its own offset. Any change of workspace, area, q,
 *   scope, history, status or limit resets paging back to `offset`.
 * - `hasMore`, `total` and `totalCapped` come from the latest loaded page.
 */
export function useSearchArea({
  area, q = '', scope, history, offset = 0, limit = 25, ticketStatus, commit, enabled = true,
} = {}) {
  const def = getSearchArea(area);
  const source = def?.source;
  const query = (q || '').trim();
  const active = !!enabled && !!def && source !== 'local' && query.length >= 2;

  const base = baseKeyOf({ area, q: query, scope, history, ticketStatus, limit });
  const [pageIndex, setPageIndex] = useState({ base, n: 0 });
  const [, setTick] = useState(0);
  const [errState, setErrState] = useState(null); // { key, error }
  const [retryTick, setRetryTick] = useState(0);

  // A new base key resets paging (derived during render, no extra paint).
  const n = pageIndex.base === base ? pageIndex.n : 0;
  if (pageIndex.base !== base) setPageIndex({ base, n: 0 });

  const lastOffset = offset + n * limit;
  const lastKey = pageKey(base, lastOffset);
  const currentKeyRef = useRef(lastKey);
  currentKeyRef.current = lastKey;

  useEffect(() => {
    if (!active) return undefined;
    if (fresh(lastKey)) return undefined;
    const controller = new AbortController();
    const key = lastKey;
    fetchPage({
      source, area, apiType: def.apiType, q: query, scope, history, ticketStatus, offset: lastOffset, limit, commit,
    }, controller.signal)
      .then((page) => {
        if (controller.signal.aborted || currentKeyRef.current !== key) return;
        cache.set(key, { ...page, at: Date.now() });
        setErrState(null);
        setTick((t) => t + 1);
      })
      .catch((error) => {
        if (isAbort(error, controller.signal) || currentKeyRef.current !== key) return;
        setErrState({ key, error });
      });
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, lastKey, retryTick]);

  const loadMore = useCallback(() => {
    setPageIndex((cur) => (cur.base === base ? { base, n: cur.n + 1 } : cur));
  }, [base]);

  const retry = useCallback(() => {
    setErrState(null);
    setRetryTick((t) => t + 1);
  }, []);

  if (!active) {
    return { ...EMPTY, loading: false, error: null, retry, loadMore };
  }

  let rows = [];
  let last = null;
  let loadedAll = true;
  for (let i = 0; i <= n; i += 1) {
    const hit = fresh(pageKey(base, offset + i * limit));
    if (!hit) { loadedAll = false; continue; }
    rows = rows.concat(hit.rows);
    last = hit;
  }
  const error = errState && errState.key === lastKey ? errState.error : null;
  return {
    rows,
    total: last ? last.total : 0,
    totalCapped: last ? last.totalCapped : false,
    hasMore: last && loadedAll ? last.hasMore : false,
    loading: !loadedAll && !error,
    error,
    unavailable: last ? last.unavailable : false,
    retry,
    loadMore,
  };
}

export default useSearchArea;
