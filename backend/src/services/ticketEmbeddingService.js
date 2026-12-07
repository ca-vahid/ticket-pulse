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
 * set (the workspace's most recently embedded tickets). pgvector is available
 * on the prod server (0.8.2) but not allow-listed in azure.extensions yet —
 * this design upgrades to an indexed pgvector column without an API change.
 *
 * Everything here is best-effort: no OpenAI key → feature quietly off.
 */

export const EMBEDDING_MODEL = 'text-embedding-3-small';
export const EMBEDDING_DIMENSIONS = 256;
const MAX_CONTENT_CHARS = 6000;
const CANDIDATE_POOL = 800; // newest embeddings scanned per similarity query
const BACKFILL_BATCH = 64;
const BACKFILL_PAUSE_MS = 500;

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

async function embedTexts(texts) {
  const api = getClient();
  if (!api) return null;
  const res = await api.embeddings.create({
    model: EMBEDDING_MODEL,
    input: texts,
    dimensions: EMBEDDING_DIMENSIONS,
  });
  return res.data
    .sort((x, y) => x.index - y.index)
    .map((d) => d.embedding);
}

/**
 * Embed free text the same way ticket content is embedded (model + dims), for
 * query-side similarity (ticketSimilaritySearchService). null when no key.
 */
export async function embedQueryTexts(texts) {
  return embedTexts(texts);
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
      if (!isEmbeddingConfigured()) return null;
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
    if (!id || !isEmbeddingConfigured() || embedQueued.has(id)) return false;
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
   * Backfill sweep: embed recent tickets that have no embedding row yet.
   * Rate-limited (batched + paused); safe to run nightly.
   */
  async backfillWorkspace(workspaceId, { max = 500, sinceDays = 90 } = {}) {
    if (!isEmbeddingConfigured()) return { embedded: 0, skipped: 'unconfigured' };
    const since = new Date(Date.now() - sinceDays * 24 * 3600 * 1000);
    // Recent tickets AND every ticket still in play, whatever its age — the
    // similarity search (ContinuIT, 23 Sep 2026) looks at open work first,
    // and 2/3 of open FreshService-born IT tickets were older than 90 days.
    const missing = await prisma.ticket.findMany({
      where: {
        workspaceId,
        embedding: null,
        OR: [{ createdAt: { gte: since } }, { status: { notIn: ['Resolved', 'Closed', 'Deleted', 'Spam'] } }],
      },
      orderBy: { createdAt: 'desc' },
      take: max,
      select: { id: true, subject: true, descriptionText: true },
    });

    let embedded = 0;
    for (let i = 0; i < missing.length; i += BACKFILL_BATCH) {
      const batch = missing.slice(i, i + BACKFILL_BATCH)
        .map((t) => ({ id: t.id, content: contentOf(t) }))
        .filter((t) => t.content);
      if (!batch.length) continue;
      try {
        const vectors = await embedTexts(batch.map((t) => t.content));
        if (!vectors) break;
        for (let j = 0; j < batch.length; j++) {
          await prisma.ticketEmbedding.upsert({
            where: { ticketId: batch[j].id },
            create: {
              ticketId: batch[j].id,
              workspaceId,
              embedding: vectors[j],
              model: EMBEDDING_MODEL,
              contentHash: hashOf(batch[j].content),
            },
            update: {
              embedding: vectors[j],
              model: EMBEDDING_MODEL,
              contentHash: hashOf(batch[j].content),
            },
          });
          embedded++;
        }
      } catch (err) {
        logger.warn(`Embedding backfill batch failed for workspace ${workspaceId}: ${err.message}`);
        break; // rate-limit or outage — the next sweep resumes
      }
      if (i + BACKFILL_BATCH < missing.length) {
        await new Promise((r) => setTimeout(r, BACKFILL_PAUSE_MS));
      }
    }
    if (embedded > 0) logger.info(`Embedding backfill: ${embedded} tickets embedded in workspace ${workspaceId}`);
    return { embedded, scanned: missing.length };
  }

  /** Test hook. */
  _setClient(fake) {
    client = fake;
  }
}

const ticketEmbeddingService = new TicketEmbeddingService();
export default ticketEmbeddingService;
