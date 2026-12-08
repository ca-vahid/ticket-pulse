import crypto from 'node:crypto';
import OpenAI from 'openai';
import prisma from './prisma.js';
import config from '../config/index.js';
import logger from '../utils/logger.js';

/**
 * Ticket content embeddings for similar-ticket suggestions (gap plan 2 P5.2).
 *
 * Embeddings are 256-dim OpenAI text-embedding-3-small vectors stored as
 * float[]; similarity is cosine computed app-side over a bounded candidate
 * set (the workspace's most recently embedded tickets).
 *
 * Semantic search (8 Dec 2026): pgvector is enabled. Migration
 * 20261208130000_ticket_embeddings_vec adds `vec vector(256)`, kept equal to
 * `embedding` by a BEFORE INSERT/UPDATE trigger, so every writer here (and
 * any other) stays correct without knowing the column exists; the HNSW index
 * on it serves the header search's "Similar meaning" section
 * (semanticSearchService). The float[] stays the source of truth.
 *
 * Coverage (owner decision 8 Dec 2026: embed ALL history, every non-sandbox
 * workspace): scripts/embed-all-tickets.mjs fills history once; afterwards
 * native create/edit embed at once, refreshRecent (every 10 minutes) picks up
 * FreshService-born, mailbox and API tickets and edited text, and the nightly
 * backfillWorkspace sweeps anything still missing, whatever its age.
 *
 * Everything here is best-effort: no OpenAI key → feature quietly off.
 */

export const EMBEDDING_MODEL = 'text-embedding-3-small';
export const EMBEDDING_DIMENSIONS = 256;
const MAX_CONTENT_CHARS = 6000;
const CANDIDATE_POOL = 800; // newest embeddings scanned per similarity query
const BACKFILL_BATCH = 64;
const BACKFILL_PAUSE_MS = 500;
// Nightly sweep: anything still missing, newest first, any age.
const BACKFILL_NIGHTLY_MAX = 2000;
// refreshRecent: tickets created in the last 6 hours, missing or edited.
const RECENT_WINDOW_HOURS = 6;
const RECENT_SCAN_MAX = 400;
// ...and FreshService-born tickets edited in that window (created earlier).
const RECENT_EDITED_MAX = 200;
// Integration sandboxes (the repo-wide convention, workspaceContactService):
// never embedded, never searched by meaning.
export const EMBEDDING_SANDBOX_WORKSPACES = Object.freeze([6, 7, 8, 9]);
export const isEmbeddingSandbox = (workspaceId) => EMBEDDING_SANDBOX_WORKSPACES.includes(Number(workspaceId));
const NO_EMBED_STATUSES = ['Deleted', 'Spam'];

let client = null;

// queueEmbedding: ticket id -> workspace id, drained one at a time.
const EMBED_QUEUE_MAX = 500;
const embedQueued = new Map();
let embedDraining = false;

function getClient() {
  if (client) return client; // also the test seam (_setClient)
  if (!config.openai.apiKey) return null;
  client = new OpenAI({ apiKey: config.openai.apiKey });
  return client;
}

export function isEmbeddingConfigured() {
  return !!(client || config.openai.apiKey);
}

function contentOf(ticket) {
  const text = [ticket.subject, ticket.descriptionText].filter(Boolean).join('\n').trim();
  return text.slice(0, MAX_CONTENT_CHARS);
}

function hashOf(text) {
  return crypto.createHash('sha256').update(`${EMBEDDING_MODEL}:${EMBEDDING_DIMENSIONS}:${text}`).digest('hex');
}

/** What a ticket is embedded from (subject + description, cut at 6,000 characters). '' = nothing to embed. */
export const embeddingContentOf = contentOf;
/** The content hash stored beside an embedding (model + dims + text). */
export const embeddingHashOf = hashOf;

/** Does a stored embedding row still match this content (same model, same hash)? */
export function embeddingIsCurrent(row, content) {
  return Boolean(row && row.model === EMBEDDING_MODEL && row.contentHash === hashOf(content));
}

export function cosineSimilarity(a, b) {
  if (!a?.length || !b?.length || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom === 0 ? 0 : dot / denom;
}

/**
 * One embeddings request. `requestOptions` (OpenAI SDK per-request options,
 * e.g. { timeout, maxRetries, signal }) is passed only when given.
 * → { vectors, tokens } (tokens = the API's usage count, null if absent), or null without a key.
 */
async function embedTextsWithUsage(texts, requestOptions = null) {
  const api = getClient();
  if (!api) return null;
  const body = {
    model: EMBEDDING_MODEL,
    input: texts,
    dimensions: EMBEDDING_DIMENSIONS,
  };
  const res = requestOptions ? await api.embeddings.create(body, requestOptions) : await api.embeddings.create(body);
  const vectors = res.data
    .sort((x, y) => x.index - y.index)
    .map((d) => d.embedding);
  const tokens = Number(res?.usage?.total_tokens ?? res?.usage?.prompt_tokens);
  return { vectors, tokens: Number.isFinite(tokens) ? tokens : null };
}

async function embedTexts(texts, requestOptions = null) {
  const out = await embedTextsWithUsage(texts, requestOptions);
  return out ? out.vectors : null;
}

/**
 * Embed free text the same way ticket content is embedded (model + dims), for
 * query-side similarity (ticketSimilaritySearchService, semanticSearchService).
 * null when no key. `requestOptions` as in embedTextsWithUsage (the header
 * search passes a short timeout and no retries).
 */
export async function embedQueryTexts(texts, requestOptions = null) {
  return embedTexts(texts, requestOptions);
}

/**
 * Embed many tickets in ONE API request and store them (the all-history
 * script and the sweeps). `tickets`: [{ id, workspaceId, subject,
 * descriptionText }]. Tickets with no text are skipped. Unlike
 * upsertForTicket this THROWS on an API or database error, so the caller can
 * retry or stop with a resume point — except for a ticket deleted while the
 * batch ran (P2003, its foreign key is gone), which is skipped and counted.
 * The `vec` column follows through the migration's trigger.
 * → { embedded, skippedEmpty, skippedGone, tokens }
 */
export async function embedTicketBatch(tickets) {
  const work = (tickets || [])
    .map((t) => ({ id: Number(t.id), workspaceId: Number(t.workspaceId), content: contentOf(t) }))
    .filter((t) => t.id && t.workspaceId && t.content);
  const skippedEmpty = (tickets || []).length - work.length;
  if (!work.length) return { embedded: 0, skippedEmpty, skippedGone: 0, tokens: 0 };
  const out = await embedTextsWithUsage(work.map((t) => t.content));
  if (!out) throw new Error('OpenAI is not configured (OPENAI_API_KEY is not set)');
  if (out.vectors.length !== work.length) throw new Error(`embeddings API returned ${out.vectors.length} vectors for ${work.length} inputs`);
  let embedded = 0;
  let skippedGone = 0;
  for (let i = 0; i < work.length; i += 1) {
    const t = work[i];
    const contentHash = hashOf(t.content);
    try {
      await prisma.ticketEmbedding.upsert({
        where: { ticketId: t.id },
        create: { ticketId: t.id, workspaceId: t.workspaceId, embedding: out.vectors[i], model: EMBEDDING_MODEL, contentHash },
        update: { workspaceId: t.workspaceId, embedding: out.vectors[i], model: EMBEDDING_MODEL, contentHash },
      });
      embedded += 1;
    } catch (err) {
      if (err?.code !== 'P2003') throw err;
      skippedGone += 1; // the ticket was deleted after it was read
    }
  }
  return { embedded, skippedEmpty, skippedGone, tokens: out.tokens };
}

/** The embeddings API refused the request (400: e.g. one input over the model's limit). */
export const isRefusedRequest = (err) => Number(err?.status ?? err?.response?.status) === 400;

/**
 * embedTicketBatch for the background sweeps: a batch the API refuses as a
 * whole (400) is retried one ticket at a time and the refused ticket skipped
 * (logged by id), so one bad ticket never stalls a workspace. If EVERY ticket
 * is refused the request itself is wrong (model, key scope…) and it throws.
 * Other errors throw as before. → embedTicketBatch's result + { refused }.
 */
export async function embedTicketBatchSkippingRefused(tickets, { embed = embedTicketBatch } = {}) {
  try {
    return { ...(await embed(tickets)), refused: [] };
  } catch (err) {
    if (!isRefusedRequest(err)) throw err;
    const sum = { embedded: 0, skippedEmpty: 0, skippedGone: 0, tokens: 0, refused: [] };
    let lastError = err;
    for (const t of tickets) {
      try {
        const one = await embed([t]);
        sum.embedded += one.embedded || 0;
        sum.skippedEmpty += one.skippedEmpty || 0;
        sum.skippedGone += one.skippedGone || 0;
        sum.tokens += one.tokens || 0;
      } catch (oneErr) {
        if (!isRefusedRequest(oneErr)) throw oneErr;
        lastError = oneErr;
        sum.refused.push(Number(t.id));
      }
    }
    if (sum.refused.length && sum.refused.length === tickets.length) throw lastError;
    if (sum.refused.length) logger.warn(`Embedding: the API refused ticket(s) ${sum.refused.join(', ')} (skipped): ${String(lastError?.message || lastError).slice(0, 160)}`);
    return sum;
  }
}

// ---------- verified-solution vectors (Auto-help P1) ----------

const SOLUTION_SCAN_PAGE = 500;
const SOLUTION_SCAN_MAX = 3000;

/**
 * What a verified solution is embedded from: the ticket subject and the
 * agent-verified solution note. Never the description (the question, not the
 * answer) and never internal notes. Empty string when there is no note.
 */
export function solutionContentOf(ticket) {
  const note = String(ticket?.solutionNote || '').trim();
  if (!note) return '';
  return [String(ticket?.subject || '').trim(), note].filter(Boolean).join('\n').slice(0, MAX_CONTENT_CHARS);
}

export function solutionHashOf(text) {
  return hashOf(`solution:${text}`);
}

/**
 * Verified solutions nearest to a query vector, by cosine over the stored
 * solution vectors (ticket_solution_embeddings, filled nightly by
 * solutionEmbeddingService). Bounded: pages of 500 up to 3000 rows, within
 * the category when one is given. Never throws — a missing table or any
 * error returns empty results and retrieval stays keyword + content-vector.
 *
 * @returns {Promise<{ cosById: Map<number, number>, topIds: number[] }>}
 *   cosById: every scanned solution's cosine; topIds: the best `limit`.
 */
export async function nearestVerifiedSolutions(workspaceId, queryVec, {
  categoryId = null, excludeTicketId = null, limit = 20, scanMax = SOLUTION_SCAN_MAX,
} = {}) {
  const empty = { cosById: new Map(), topIds: [] };
  if (!Array.isArray(queryVec) || !queryVec.length) return empty;
  const cosById = new Map();
  try {
    let cursor = 0;
    let scanned = 0;
    while (scanned < scanMax) {
      const page = await prisma.ticketSolutionEmbedding.findMany({
        where: {
          workspaceId: Number(workspaceId),
          model: EMBEDDING_MODEL,
          id: { gt: cursor },
          ...(categoryId ? { categoryId: Number(categoryId) } : {}),
        },
        orderBy: { id: 'asc' },
        take: SOLUTION_SCAN_PAGE,
        select: { id: true, ticketId: true, embedding: true },
      });
      if (!page?.length) break;
      for (const row of page) {
        if (excludeTicketId && row.ticketId === Number(excludeTicketId)) continue;
        if (Array.isArray(row.embedding) && row.embedding.length) cosById.set(row.ticketId, cosineSimilarity(queryVec, row.embedding));
      }
      scanned += page.length;
      cursor = page[page.length - 1].id;
      if (page.length < SOLUTION_SCAN_PAGE) break;
    }
  } catch (err) {
    logger.warn(`Verified-solution vectors unavailable (ws ${workspaceId}) — keyword + ticket vectors only: ${err.message}`);
    return empty;
  }
  const topIds = [...cosById.entries()].sort((a, b) => b[1] - a[1]).slice(0, Math.max(1, limit)).map(([id]) => id);
  return { cosById, topIds };
}

class TicketEmbeddingService {
  /**
   * (Re)generate the embedding for one ticket. Skips silently when the
   * content hash is unchanged, the ticket has no text, or no key is set.
   * Never throws — call fire-and-forget from write paths.
   */
  async upsertForTicket(ticketId, workspaceId) {
    try {
      if (!isEmbeddingConfigured() || isEmbeddingSandbox(workspaceId)) return null;
      const ticket = await prisma.ticket.findFirst({
        where: { id: ticketId, workspaceId },
        select: { id: true, subject: true, descriptionText: true },
      });
      if (!ticket) return null;
      const content = contentOf(ticket);
      if (!content) return null;
      const contentHash = hashOf(content);

      const existing = await prisma.ticketEmbedding.findUnique({
        where: { ticketId },
        select: { contentHash: true, model: true },
      });
      if (existing && existing.contentHash === contentHash && existing.model === EMBEDDING_MODEL) return null;

      const [embedding] = await embedTexts([content]) || [];
      if (!embedding) return null;

      await prisma.ticketEmbedding.upsert({
        where: { ticketId },
        create: { ticketId, workspaceId, embedding, model: EMBEDDING_MODEL, contentHash },
        update: { embedding, model: EMBEDDING_MODEL, contentHash },
      });
      return { ticketId, dims: embedding.length };
    } catch (err) {
      logger.warn(`Ticket embedding upsert failed for ${ticketId} (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * Embed a ticket later, off the request (perf Phase 2D): the ticket page's
   * related-tickets read never waits on the embedding API. One at a time, each
   * ticket once while it waits; best-effort like upsertForTicket.
   */
  queueEmbedding(ticketId, workspaceId) {
    const id = Number(ticketId);
    if (!id || !isEmbeddingConfigured() || isEmbeddingSandbox(workspaceId) || embedQueued.has(id)) return false;
    if (embedQueued.size >= EMBED_QUEUE_MAX) return false;
    embedQueued.set(id, workspaceId);
    if (!embedDraining) {
      embedDraining = true;
      setImmediate(() => this._drainEmbedQueue());
    }
    return true;
  }

  async _drainEmbedQueue() {
    try {
      while (embedQueued.size) {
        const [id, workspaceId] = embedQueued.entries().next().value;
        await this.upsertForTicket(id, workspaceId);
        embedQueued.delete(id);
      }
    } finally {
      embedDraining = false;
    }
  }

  /**
   * Top-N tickets similar by content. Returns [{ticketId, score}] sorted by
   * score desc; empty when unconfigured or the ticket has no embedding yet.
   * `embedMissing` (default 'now', background callers): a ticket with no
   * embedding is embedded first, waiting on the API. 'later' (the ticket
   * page): queue it and answer without similarity; `pending` on the result
   * array says so.
   */
  async similarByContent(ticketId, workspaceId, { limit = 5, minScore = 0.5, embedMissing = 'now' } = {}) {
    try {
      if (!isEmbeddingConfigured()) return [];
      let own = await prisma.ticketEmbedding.findUnique({
        where: { ticketId },
        select: { embedding: true, workspaceId: true },
      });
      if (!own && embedMissing === 'later') {
        this.queueEmbedding(ticketId, workspaceId);
        return Object.assign([], { pending: true });
      }
      if (!own) {
        await this.upsertForTicket(ticketId, workspaceId);
        own = await prisma.ticketEmbedding.findUnique({
          where: { ticketId },
          select: { embedding: true, workspaceId: true },
        });
      }
      if (!own || own.workspaceId !== workspaceId) return [];

      const candidates = await prisma.ticketEmbedding.findMany({
        where: { workspaceId, ticketId: { not: ticketId }, model: EMBEDDING_MODEL },
        orderBy: { updatedAt: 'desc' },
        take: CANDIDATE_POOL,
        select: { ticketId: true, embedding: true },
      });

      return candidates
        .map((c) => ({ ticketId: c.ticketId, score: cosineSimilarity(own.embedding, c.embedding) }))
        .filter((c) => c.score >= minScore)
        .sort((a, b) => b.score - a.score)
        .slice(0, limit);
    } catch (err) {
      logger.warn(`Similar-ticket query failed for ${ticketId} (non-fatal): ${err.message}`);
      return [];
    }
  }

  /**
   * Backfill sweep: embed tickets that have no embedding row yet, newest
   * first. Rate-limited (batched + paused); safe to run nightly.
   *
   * Semantic search (8 Dec 2026, embed ALL history): any age by default
   * (`sinceDays` null), up to BACKFILL_NIGHTLY_MAX a night — after the
   * one-off scripts/embed-all-tickets.mjs run this only meets the few the
   * 10-minute refreshRecent missed. Deleted/Spam and text-less tickets are
   * left out (they would otherwise come back first every night), and
   * sandboxes are never embedded.
   */
  async backfillWorkspace(workspaceId, { max = BACKFILL_NIGHTLY_MAX, sinceDays = null } = {}) {
    if (!isEmbeddingConfigured()) return { embedded: 0, skipped: 'unconfigured' };
    if (isEmbeddingSandbox(workspaceId)) return { embedded: 0, skipped: 'sandbox' };
    const since = Number(sinceDays) > 0 ? new Date(Date.now() - Number(sinceDays) * 24 * 3600 * 1000) : null;
    const missing = await prisma.ticket.findMany({
      where: {
        workspaceId,
        embedding: null,
        status: { notIn: NO_EMBED_STATUSES },
        ...(since ? { createdAt: { gte: since } } : {}),
        // Something to embed: a subject or a description.
        NOT: { AND: [{ OR: [{ subject: null }, { subject: '' }] }, { OR: [{ descriptionText: null }, { descriptionText: '' }] }] },
      },
      orderBy: { createdAt: 'desc' },
      take: max,
      select: { id: true, subject: true, descriptionText: true },
    });

    let embedded = 0;
    let refused = 0;
    for (let i = 0; i < missing.length; i += BACKFILL_BATCH) {
      const batch = missing.slice(i, i + BACKFILL_BATCH)
        .map((t) => ({ ...t, workspaceId }))
        .filter((t) => contentOf(t));
      if (!batch.length) continue;
      try {
        // A refused ticket (400) is skipped; the rest of the batch still goes.
        const result = await embedTicketBatchSkippingRefused(batch);
        embedded += result.embedded;
        refused += result.refused.length;
      } catch (err) {
        logger.warn(`Embedding backfill batch failed for workspace ${workspaceId}: ${err.message}`);
        break; // rate-limit or outage — the next sweep resumes
      }
      if (i + BACKFILL_BATCH < missing.length) {
        await new Promise((r) => setTimeout(r, BACKFILL_PAUSE_MS));
      }
    }
    if (embedded > 0) logger.info(`Embedding backfill: ${embedded} tickets embedded in workspace ${workspaceId}`);
    return { embedded, scanned: missing.length, ...(refused ? { refused } : {}) };
  }

  /**
   * Every 10 minutes (scheduledSyncService): tickets created in the last
   * RECENT_WINDOW_HOURS with no embedding yet, or whose subject/description
   * changed since it was made (stale content hash, another model). This is
   * what keeps every intake path covered without hooking each one: the
   * FreshService sync and fast lane, the webhook, mailbox intake, the public
   * API, and a FreshService-born ticket whose description arrives after its
   * first sync. Native create/edit still embed at once (_refreshEmbedding).
   *
   * Edited OLDER tickets too: a FreshService-born ticket changed in
   * FreshService in the same window (freshservice_updated_at, indexed — the
   * app's own updated_at has no index and moves on every status change) is
   * re-read, up to RECENT_EDITED_MAX, and re-embedded only when its content
   * hash changed. TicketPulse-born edits are re-embedded where they are saved.
   *
   * One API request per BACKFILL_BATCH tickets; a ticket the API refuses is
   * skipped (the rest still go); stops on any other failure (the next run
   * picks the rest up). Never throws.
   */
  async refreshRecent(workspaceId, {
    hours = RECENT_WINDOW_HOURS, max = RECENT_SCAN_MAX, editedMax = RECENT_EDITED_MAX, now = new Date(),
  } = {}) {
    if (!isEmbeddingConfigured()) return { embedded: 0, skipped: 'unconfigured' };
    if (isEmbeddingSandbox(workspaceId)) return { embedded: 0, skipped: 'sandbox' };
    let embedded = 0;
    try {
      const since = new Date(now.getTime() - hours * 3600 * 1000);
      const select = {
        id: true, subject: true, descriptionText: true,
        embedding: { select: { model: true, contentHash: true } },
      };
      const [created, edited] = await Promise.all([
        prisma.ticket.findMany({
          where: { workspaceId, createdAt: { gte: since }, status: { notIn: NO_EMBED_STATUSES } },
          orderBy: { createdAt: 'desc' },
          take: max,
          select,
        }),
        prisma.ticket.findMany({
          where: { workspaceId, freshserviceUpdatedAt: { gte: since }, createdAt: { lt: since }, status: { notIn: NO_EMBED_STATUSES } },
          orderBy: { freshserviceUpdatedAt: 'desc' },
          take: editedMax,
          select,
        }),
      ]);
      const seen = new Set();
      const recent = [...created, ...(edited || [])].filter((t) => (seen.has(t.id) ? false : seen.add(t.id)));
      const due = recent
        .map((t) => ({ ...t, workspaceId, content: contentOf(t) }))
        .filter((t) => t.content && !embeddingIsCurrent(t.embedding, t.content));
      for (let i = 0; i < due.length; i += BACKFILL_BATCH) {
        const result = await embedTicketBatchSkippingRefused(due.slice(i, i + BACKFILL_BATCH));
        embedded += result.embedded;
      }
      if (embedded > 0) logger.info(`Embedding refresh: ${embedded} new or edited ticket(s) embedded in workspace ${workspaceId}`);
      return { embedded, scanned: recent.length };
    } catch (err) {
      logger.warn(`Embedding refresh failed for workspace ${workspaceId} (next run retries): ${err.message}`);
      return { embedded, error: err.message };
    }
  }

  /** Test hook. */
  _setClient(fake) {
    client = fake;
  }
}

const ticketEmbeddingService = new TicketEmbeddingService();
export default ticketEmbeddingService;
