/**
 * Related tickets per (workspace, ticket), for ticketService.relatedTickets
 * (perf Phase 2D): bounded LRU, 10 minutes. Its own small module so the write
 * paths that change what "related" means — links, parent/child, merges, a
 * requester change — can drop entries without loading ticketService.
 */
export const RELATED_CACHE_MAX = 500;
export const RELATED_PENDING_TTL_MS = 60_000;
const cache = new Map(); // `${ws}:${ticketId}` -> { value, expires }; insertion order = LRU

export function relatedCacheDefaultTtl() {
  const raw = process.env.RELATED_TICKETS_CACHE_MS;
  if (raw !== undefined && raw !== '') return Math.max(0, Number(raw) || 0);
  return process.env.NODE_ENV === 'test' ? 0 : 10 * 60_000;
}

export function readRelated(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() >= hit.expires) { cache.delete(key); return null; }
  cache.delete(key); // re-insert as most recent
  cache.set(key, hit);
  return hit;
}

export function writeRelated(key, value, ttlMs) {
  cache.delete(key);
  cache.set(key, { value, expires: Date.now() + ttlMs });
  while (cache.size > RELATED_CACHE_MAX) cache.delete(cache.keys().next().value);
}

/**
 * Drop the cached related tickets of these tickets (any workspace), or of
 * every ticket when called with nothing. Never throws.
 */
export function invalidateRelatedTicketsCache(...ticketIds) {
  const ids = ticketIds.flat().map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!ticketIds.length || (ticketIds.length === 1 && ticketIds[0] === null)) { cache.clear(); return; }
  if (!ids.length) return;
  const suffixes = ids.map((id) => `:${id}`);
  for (const key of [...cache.keys()]) if (suffixes.some((s) => key.endsWith(s))) cache.delete(key);
}

export default { readRelated, writeRelated, invalidateRelatedTicketsCache, relatedCacheDefaultTtl };
