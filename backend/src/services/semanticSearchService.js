import { Prisma } from '@prisma/client';
import prisma from './prisma.js';
import statusService from './statusService.js';
import { createdWindowStart } from '../utils/createdWindow.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import logger from '../utils/logger.js';
import {
  EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, embedQueryTexts, isEmbeddingConfigured, isEmbeddingSandbox,
} from './ticketEmbeddingService.js';

/**
 * "Similar meaning" — the header search's semantic section (8 Dec 2026).
 *
 * Owner decisions (8 Dec 2026): pgvector on, all history embedded, meaning
 * matches shown as their own section under the keyword results, always on.
 *
 * The query text is embedded the way tickets are (text-embedding-3-small,
 * 256 dims), then the HNSW index on ticket_embeddings.vec (migrations
 * 20261208130000 / 20261208130100) returns the nearest tickets by cosine
 * distance, filtered by the SAME scope rules as the ticket section
 * (listTickets as globalSearchService._tickets calls it):
 *   - the caller's workspace, or every workspace of the "All my workspaces"
 *     scope (the route resolves which ones the caller may see), minus the
 *     integration sandboxes;
 *   - no noise (is_noise = false, so grouped copies, which carry is_noise,
 *     are left out too — exactly as in the keyword ticket section);
 *   - never Deleted / Spam;
 *   - open work + tickets created in the last 12 months, unless "Search all
 *     history" (history=all) — open = the workspace's Open + Pending bases
 *     (no fallback names: if the status lookup fails, the date window alone).
 *
 * Never an error: no key, a slow or failing embeddings call, a missing column
 * or index (before the migration / the CONCURRENTLY build), or a failing
 * query all give an empty section; when the embeddings call could not be
 * made (failure, backoff, too many calls at once, the person's rate limit)
 * it says `unavailable: true` so the UI can stay quiet.
 */

export const SIMILAR_MIN_QUERY_LENGTH = 3;
// Cosine similarity floor for a "meaning" match. A first guess for
// text-embedding-3-small at 256 dims, where short queries against ticket text
// score lower than ticket-to-ticket pairs (the related-tickets card uses 0.5).
// NEEDS TUNING against real queries once all history is embedded.
// Tuned 8 Dec 2026 on production IT data: real paraphrase matches scored 0.50-0.90, a nonsense query's best hit 0.41.
export const SIMILAR_MIN_SCORE = 0.45;
// Nearest neighbours fetched before the floor and the UI's de-duplication.
export const SIMILAR_CANDIDATES = 25;
// HNSW search breadth (pgvector default 40). Above SIMILAR_CANDIDATES, so the
// 25 come back with good recall; iterative scans keep going when filters
// (workspace, window, noise) drop many of them.
export const SIMILAR_EF_SEARCH = 60;
export const QUERY_EMBED_TIMEOUT_MS = 2500;
export const QUERY_CACHE_MAX = 500;
export const QUERY_CACHE_TTL_MS = 10 * 60_000;
// A search box query, not a document: the text embedded is cut here.
export const QUERY_MAX_CHARS = 500;
// After this many CONSECUTIVE outage-type failures (429, 5xx, timeout,
// network) skip the API for EMBED_FAILURE_BACKOFF_MS (search runs on every
// pause in typing; an outage must not cost 2.5 s per keystroke). A 4xx such
// as a 400 is about that one query and never trips it.
export const EMBED_FAILURES_BEFORE_BACKOFF = 2;
export const EMBED_FAILURE_BACKOFF_MS = 30_000;
// Process-wide: at most this many query-embedding calls in flight; more → unavailable.
export const MAX_CONCURRENT_EMBEDS = 4;
// Per person: at most this many query-embedding calls (cache misses) a minute.
export const USER_EMBEDS_PER_MINUTE = 30;
const USER_RATE_MAX_KEYS = 2000;
export const VEC_INDEX = 'ticket_embeddings_vec_hnsw_idx';
const READY_TTL_MS = 60_000;
const RECENT_HISTORY_WINDOW = '365d';

// The column and the index, checked together (cached a minute per process).
export const VEC_READY_SQL = `SELECT
  EXISTS (
    SELECT 1 FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
    WHERE c.relname = 'ticket_embeddings' AND a.attname = 'vec' AND NOT a.attisdropped
      AND c.relnamespace = (SELECT n.oid FROM pg_namespace n WHERE n.nspname = current_schema())
  ) AS has_column,
  (SELECT i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE c.relname = '${VEC_INDEX}'
      AND c.relnamespace = (SELECT n.oid FROM pg_namespace n WHERE n.nspname = current_schema())) AS index_valid`;

const queryCache = new Map(); // normalized text -> { vec, at } (Map order = LRU order)
const inFlight = new Map(); // normalized text -> Promise<vec|null>
const userCalls = new Map(); // user key -> timestamps of embedding calls in the last minute
let embedDownUntil = 0;
let consecutiveOutages = 0;
let vecReady = null; // { on, at }
let lastWarnAt = 0;

/** A failure that says the API is down or throttling (not "this query is bad"). */
export function isOutageError(err) {
  const status = Number(err?.status ?? err?.response?.status);
  if (status === 429 || (status >= 500 && status < 600)) return true;
  if (Number.isFinite(status) && status > 0) return false;
  // No HTTP status: a timeout (ours or the SDK's) or a network error.
  return true;
}

/** May this person make another embeddings call now? Records it when yes. */
function userMayCall(userKey, now) {
  if (!userKey) return true;
  const key = String(userKey).toLowerCase();
  const recent = (userCalls.get(key) || []).filter((at) => now - at < 60_000);
  if (recent.length >= USER_EMBEDS_PER_MINUTE) { userCalls.set(key, recent); return false; }
  recent.push(now);
  userCalls.delete(key); // re-insert: oldest keys go first when the map is full
  if (userCalls.size >= USER_RATE_MAX_KEYS) userCalls.delete(userCalls.keys().next().value);
  userCalls.set(key, recent);
  return true;
}

const warnOncePerMinute = (message) => {
  if (Date.now() - lastWarnAt < 60_000) return;
  lastWarnAt = Date.now();
  logger.warn(message);
};

/** The cache key and the text embedded: whitespace collapsed, cut at 500 characters, case kept for the API, folded for the key. */
export function normalizeQuery(q) {
  return String(q || '').replace(/\s+/g, ' ').trim().slice(0, QUERY_MAX_CHARS).trim();
}

function cacheGet(key, now) {
  const hit = queryCache.get(key);
  if (!hit) return null;
  if (now - hit.at > QUERY_CACHE_TTL_MS) { queryCache.delete(key); return null; }
  queryCache.delete(key); // re-insert: most recently used last
  queryCache.set(key, hit);
  return hit.vec;
}

function cacheSet(key, vec, now) {
  queryCache.delete(key);
  while (queryCache.size >= QUERY_CACHE_MAX) queryCache.delete(queryCache.keys().next().value);
  queryCache.set(key, { vec, at: now });
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`embeddings call took over ${ms} ms`)), ms); }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * The query's vector: LRU cache (500 queries, 10 minutes), one in-flight call
 * per text, at most MAX_CONCURRENT_EMBEDS calls at once and
 * USER_EMBEDS_PER_MINUTE per person (cache hits are free), 2.5 s timeout, no
 * retries. null = unavailable (no key, failure, timeout, the backoff after
 * repeated outage failures, the process or the person at their limit).
 * Never throws.
 */
export async function embedSearchQuery(q, { now = Date.now(), userKey = null } = {}) {
  const text = normalizeQuery(q);
  if (!text) return null;
  const key = text.toLowerCase();
  const cached = cacheGet(key, now);
  if (cached) return cached;
  if (!isEmbeddingConfigured() || now < embedDownUntil) return null;
  if (inFlight.has(key)) return inFlight.get(key);
  if (inFlight.size >= MAX_CONCURRENT_EMBEDS) return null;
  if (!userMayCall(userKey, now)) return null;
  const call = (async () => {
    try {
      const vectors = await withTimeout(
        embedQueryTexts([text], { timeout: QUERY_EMBED_TIMEOUT_MS, maxRetries: 0 }),
        QUERY_EMBED_TIMEOUT_MS,
      );
      consecutiveOutages = 0;
      const vec = vectors?.[0];
      if (!Array.isArray(vec) || vec.length !== EMBEDDING_DIMENSIONS || !vec.every(Number.isFinite)) return null;
      cacheSet(key, vec, now);
      return vec;
    } catch (err) {
      const reason = String(err?.message || err).slice(0, 160);
      if (isOutageError(err)) {
        consecutiveOutages += 1;
        if (consecutiveOutages >= EMBED_FAILURES_BEFORE_BACKOFF) {
          embedDownUntil = Date.now() + EMBED_FAILURE_BACKOFF_MS;
          consecutiveOutages = 0;
          warnOncePerMinute(`Similar-meaning search: query embedding failed ${EMBED_FAILURES_BEFORE_BACKOFF} times in a row, section unavailable for ${EMBED_FAILURE_BACKOFF_MS / 1000} s (${reason})`);
        }
      } else {
        warnOncePerMinute(`Similar-meaning search: the embeddings API refused a query (${reason})`);
      }
      return null;
    } finally {
      inFlight.delete(key);
    }
  })();
  inFlight.set(key, call);
  return call;
}

/** Is `vec` there with a VALID HNSW index? Cached a minute. Never throws; unknown = no. */
export async function vecSearchReady(now = Date.now()) {
  if (vecReady && now - vecReady.at < READY_TTL_MS) return vecReady.on;
  let on = false;
  try {
    if (typeof prisma.$queryRawUnsafe === 'function') {
      const rows = await prisma.$queryRawUnsafe(VEC_READY_SQL);
      on = rows?.[0]?.has_column === true && rows?.[0]?.index_valid === true;
    }
  } catch {
    on = false;
  }
  vecReady = { on, at: now };
  return on;
}

/** pgvector's text form of a vector: '[0.1,0.2,…]' (bound as a parameter, cast in SQL). */
export function vectorLiteral(vec) {
  return `[${vec.map((x) => Number(x)).join(',')}]`;
}

/**
 * The nearest-neighbour SQL, every value bound. `windows` = null searches all
 * history; otherwise [{ workspaceId, start, openNames }] — one per workspace,
 * because the open-status names are per workspace.
 *
 * Shape: the HNSW index scan (ORDER BY vec <=> q) joined to tickets by
 * primary key, filtered, LIMIT. With hnsw.iterative_scan = relaxed_order the
 * scan continues past filtered-out rows, and rows can come back slightly out
 * of order — hence the MATERIALIZED inner query and the outer ORDER BY (the
 * pgvector-documented pattern). The outer sort is `distance + 0`, an
 * expression rather than the bare column, so no planner (PG 17 included) can
 * treat the CTE's ordering as already satisfying it and skip the re-sort.
 * For a small workspace the planner may skip the index and sort that
 * workspace's rows exactly; same answer.
 */
export function buildSimilarSql({ workspaceIds, queryVector, windows = null, limit = SIMILAR_CANDIDATES }) {
  const q = Prisma.sql`${queryVector}::vector`;
  const scope = !windows
    ? Prisma.empty
    : Prisma.sql`AND (${Prisma.join(windows.map((w) => (w.openNames?.length
      ? Prisma.sql`(t.workspace_id = ${w.workspaceId} AND (t.created_at >= ${w.start} OR t.status IN (${Prisma.join(w.openNames)})))`
      : Prisma.sql`(t.workspace_id = ${w.workspaceId} AND t.created_at >= ${w.start})`)), ' OR ')})`;
  return Prisma.sql`
    WITH nearest AS MATERIALIZED (
      SELECT e.ticket_id, e.workspace_id, e.vec <=> ${q} AS distance
      FROM ticket_embeddings e
      JOIN tickets t ON t.id = e.ticket_id
      WHERE e.workspace_id IN (${Prisma.join(workspaceIds)})
        AND t.workspace_id = e.workspace_id
        AND e.model = ${EMBEDDING_MODEL}
        AND e.vec IS NOT NULL
        AND t.is_noise = false
        AND t.status NOT IN ('Deleted', 'Spam')
        ${scope}
      ORDER BY distance
      LIMIT ${limit}
    )
    SELECT ticket_id, workspace_id, 1 - distance AS score
    FROM nearest
    ORDER BY distance + 0`;
}

/**
 * The workspace's Open + Pending names, exactly what listTickets' window
 * reads. No invented fallback: if the lookup fails or finds none, the window
 * is the date alone (buildSimilarSql's no-names branch).
 */
async function openNamesOf(workspaceId) {
  try {
    const names = await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']);
    if (Array.isArray(names)) return names;
  } catch { /* the date window alone */ }
  return [];
}

/** Test hook: forget the query cache, the backoff, the rate limits and the readiness check. */
export function _resetSemanticSearch() {
  queryCache.clear();
  inFlight.clear();
  userCalls.clear();
  embedDownUntil = 0;
  consecutiveOutages = 0;
  vecReady = null;
  lastWarnAt = 0;
}

/**
 * The section. `workspaceIds` (several) = the "All my workspaces" scope;
 * otherwise the one workspace. → { rows, unavailable? } where rows are shaped
 * like the ticket section's rows plus `score` (0–1, higher = closer), and
 * carry workspaceId/workspaceName when the search spans workspaces.
 * `userKey` (the signed-in person's e-mail) feeds the per-person rate limit.
 */
export async function similarTickets(workspaceId, q, {
  workspaceIds = null, allHistory = false, now = new Date(), userKey = null,
} = {}) {
  const empty = { rows: [] };
  const text = normalizeQuery(q);
  if (text.length < SIMILAR_MIN_QUERY_LENGTH) return empty;
  const across = Array.isArray(workspaceIds) && workspaceIds.length > 0;
  const scopes = [...new Set((across ? workspaceIds : [workspaceId]).map(Number).filter((n) => Number.isInteger(n) && n > 0))]
    .filter((ws) => !isEmbeddingSandbox(ws));
  if (!scopes.length) return empty;
  // No column/index yet (before the migration or the CONCURRENTLY build): quietly empty, no API call.
  if (!(await vecSearchReady())) return empty;
  const vec = await embedSearchQuery(text, { userKey });
  if (!vec) return { rows: [], unavailable: true };

  let hits;
  try {
    const start = createdWindowStart(RECENT_HISTORY_WINDOW, now);
    const windows = allHistory ? null : await Promise.all(scopes.map(async (ws) => ({ workspaceId: ws, start, openNames: await openNamesOf(ws) })));
    const sql = buildSimilarSql({ workspaceIds: scopes, queryVector: vectorLiteral(vec), windows });
    const results = await prisma.$transaction([
      prisma.$executeRawUnsafe(`SET LOCAL hnsw.ef_search = ${SIMILAR_EF_SEARCH}`),
      prisma.$executeRawUnsafe("SET LOCAL hnsw.iterative_scan = 'relaxed_order'"),
      prisma.$executeRawUnsafe("SET LOCAL statement_timeout = '3s'"),
      prisma.$queryRaw(sql),
    ]);
    hits = results?.[3] || [];
  } catch (err) {
    warnOncePerMinute(`Similar-meaning search query failed, section empty (${String(err?.message || err).slice(0, 160)})`);
    return empty;
  }

  const scored = hits
    .map((h) => ({ ticketId: Number(h.ticket_id), workspaceId: Number(h.workspace_id), score: Number(h.score) }))
    .filter((h) => Number.isFinite(h.score) && h.score >= SIMILAR_MIN_SCORE);
  if (!scored.length) return empty;

  try {
    const ids = scored.map((h) => h.ticketId);
    const [tickets, workspaces, combined] = await Promise.all([
      prisma.ticket.findMany({
        where: { id: { in: ids }, workspaceId: { in: scopes } },
        select: {
          id: true, workspaceId: true, subject: true, status: true, priority: true, createdAt: true,
          origin: true, nativeNumber: true, freshserviceTicketId: true,
          requester: { select: { name: true } },
          assignedTech: { select: { name: true } },
        },
      }),
      across
        ? prisma.workspace.findMany({ where: { id: { in: scopes } }, select: { id: true, name: true } }).catch(() => [])
        : Promise.resolve([]),
      combinedIntoByTicket(ids),
    ]);
    const byId = new Map(tickets.map((t) => [t.id, t]));
    const names = new Map(workspaces.map((w) => [w.id, w.name]));
    const rows = [];
    for (const h of scored) {
      const t = byId.get(h.ticketId);
      if (!t || t.workspaceId !== h.workspaceId) continue;
      const into = combined.get(t.id);
      rows.push({
        id: t.id,
        displayRef: ticketDisplayRef(t),
        subject: t.subject,
        status: t.status,
        requesterName: t.requester?.name || null,
        priority: t.priority ?? null,
        assigneeName: t.assignedTech?.name || null,
        createdAt: t.createdAt || null,
        origin: t.origin || null,
        combinedInto: into && (into.workspaceId === undefined || into.workspaceId === t.workspaceId) ? into.value : null,
        score: Math.round(h.score * 1000) / 1000,
        ...(across ? { workspaceId: t.workspaceId, workspaceName: names.get(t.workspaceId) || null } : {}),
      });
    }
    return { rows };
  } catch (err) {
    warnOncePerMinute(`Similar-meaning search: loading the matched tickets failed, section empty (${String(err?.message || err).slice(0, 160)})`);
    return empty;
  }
}

/**
 * The ticket each one was merged or combined into (the ticket rows' "Combined
 * into TP-…" hint), as listTickets reads it from ticket_links. Never throws.
 * → Map<ticketId, { value: { id, displayRef, kind }, workspaceId }>
 */
async function combinedIntoByTicket(ticketIds) {
  const out = new Map();
  if (!ticketIds.length || typeof prisma.ticketLink?.findMany !== 'function') return out;
  try {
    const links = await prisma.ticketLink.findMany({
      where: { ticketId: { in: ticketIds }, kind: { in: ['duplicate_of', 'merged_into'] } },
      select: {
        ticketId: true, kind: true,
        relatedTicket: { select: { id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true } },
      },
      orderBy: { id: 'desc' },
    });
    for (const l of links || []) {
      const to = l?.relatedTicket;
      if (!to || out.has(l.ticketId) || to.id === l.ticketId) continue;
      out.set(l.ticketId, {
        value: { id: to.id, displayRef: ticketDisplayRef(to), kind: l.kind === 'merged_into' ? 'merged' : 'combined' },
        workspaceId: to.workspaceId ?? undefined,
      });
    }
  } catch { /* the hint is optional */ }
  return out;
}

export default { similarTickets };
