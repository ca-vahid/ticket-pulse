#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Semantic search (8 Dec 2026): embed ALL ticket history (owner decision),
 * fill ticket_embeddings.vec for rows written before the trigger, and build
 * the HNSW index.
 *
 * Order in production:
 *   1. migration 20261208130000_ticket_embeddings_vec (column + trigger)
 *   2. --backfill-vec      vec for the rows that existed before the trigger
 *   3. --dry, then the embed run (this script with no mode flag)
 *   4. --build-index       HNSW CONCURRENTLY + ANALYZE
 *   5. record 20261208130100_ticket_embeddings_vec_hnsw_index
 *
 * The embed run, per workspace (sandboxes 6-9 never), newest ticket first
 * (descending id): reads tickets in pages, keeps the ones with no embedding,
 * an embedding from another model, or a stale content hash (subject or
 * description changed), skips Deleted/Spam and tickets with no text, and
 * embeds them ~100 per OpenAI request through ticketEmbeddingService's
 * embedTicketBatch (same content rule, hash and model as the app; `vec`
 * follows through the trigger). Paced by a tokens-per-minute budget, retried
 * with backoff on 429 / 5xx / network errors (Retry-After honoured). A batch
 * the API refuses as a whole (400, e.g. one over-long input) is retried one
 * ticket at a time and the refused ticket skipped (logged by id).
 *
 * Resumable: every progress line prints the resume point (--workspace W
 * --from-id N). Re-running from the start is also safe: tickets already
 * embedded with the current text are only read, never re-embedded.
 *
 * It never prints the OpenAI key or the database address.
 *
 * Usage (from backend/):
 *   node scripts/embed-all-tickets.mjs --dry                 counts, tokens, cost, time; writes nothing
 *   node scripts/embed-all-tickets.mjs                       embed every non-sandbox workspace
 *   node scripts/embed-all-tickets.mjs --workspace 2 --from-id 51234   resume (ids below 51234)
 *   node scripts/embed-all-tickets.mjs --max 5000            stop after 5,000 embedded tickets
 *   node scripts/embed-all-tickets.mjs --backfill-vec        fill vec for existing rows (id ranges)
 *   node scripts/embed-all-tickets.mjs --build-index         HNSW index CONCURRENTLY, then ANALYZE
 *   --batch 100        tickets per OpenAI request (default 100, at most 500)
 *   --page 500         tickets read per database page (default 500)
 *   --tpm 600000       token budget per minute (default 600,000: headroom under a 1M-TPM tier
 *                      for the app's own embedding calls; raise it for a higher tier)
 *   --pause-ms 200     pause between requests (default 200 ms)
 *   --prod             use PROD_DATABASE_URL from scripts/.env.prod
 * Without --prod it uses DATABASE_URL from the environment, else backend/.env.
 * OPENAI_API_KEY comes from the environment or backend/.env (never printed).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// Integration sandboxes: never embedded (ticketEmbeddingService.EMBEDDING_SANDBOX_WORKSPACES).
export const SANDBOX_WORKSPACES = Object.freeze([6, 7, 8, 9]);
export const PRICE_PER_MILLION_TOKENS = 0.02; // text-embedding-3-small, USD
export const CHARS_PER_TOKEN = 4; // rough English average, for estimates only
export const MAX_CONTENT_CHARS = 6000; // ticketEmbeddingService
export const DEFAULTS = Object.freeze({
  batch: 100,
  page: 500,
  tpm: 600_000,
  pauseMs: 200,
  fromId: null,
  max: null,
  workspace: null,
  vecBatch: 2000,
});
export const RETRY_DELAYS_MS = Object.freeze([2_000, 5_000, 15_000, 30_000, 60_000, 120_000]);
export const INDEX_NAME = 'ticket_embeddings_vec_hnsw_idx';
const INDEX_ATTEMPTS = 3;
const MAX_TICKET_ID = 2_147_483_647;

/** Non-sandbox active workspaces, by id. */
export const WORKSPACES_SQL = `SELECT id, name FROM workspaces
WHERE is_active = true AND id NOT IN (${SANDBOX_WORKSPACES.join(', ')})
ORDER BY id`;

/**
 * One page of a workspace's tickets, newest id first, below the cursor, with
 * the stored embedding's model + hash. $1 = workspace, $2 = below this id,
 * $3 = page size. The description is cut at 20,000 characters (the embedded
 * text keeps the first 6,000 of subject + description; the margin keeps the
 * app's trim-then-cut identical).
 */
export const PAGE_SQL = `SELECT t.id, t.workspace_id, t.subject, left(t.description_text, 20000) AS description_text,
       e.model AS embedding_model, e.content_hash AS embedding_hash
FROM tickets t
LEFT JOIN ticket_embeddings e ON e.ticket_id = t.id
WHERE t.workspace_id = $1 AND t.id < $2
  AND t.status NOT IN ('Deleted', 'Spam')
ORDER BY t.id DESC
LIMIT $3`;

/**
 * --dry: per workspace, tickets with text (not Deleted/Spam), how many have no
 * embedding for the current model, and the characters that would be sent
 * (subject + newline + description, each ticket capped at 6,000). $1 = model.
 * Stale hashes are only found by the real run (the hash is computed in JS).
 */
export function drySql(workspaceIds) {
  return `SELECT t.workspace_id,
       count(*) AS with_text,
       count(*) FILTER (WHERE e.ticket_id IS NULL OR e.model <> $1) AS missing,
       coalesce(sum(least(length(coalesce(t.subject, '')) + 1 + length(coalesce(t.description_text, '')), ${MAX_CONTENT_CHARS}))
         FILTER (WHERE e.ticket_id IS NULL OR e.model <> $1), 0) AS missing_chars
FROM tickets t
LEFT JOIN ticket_embeddings e ON e.ticket_id = t.id
WHERE t.workspace_id IN (${workspaceIds.map((n) => Number(n)).join(', ')})
  AND t.status NOT IN ('Deleted', 'Spam')
  AND (t.subject ~ '\\S' OR t.description_text ~ '\\S')
GROUP BY t.workspace_id
ORDER BY t.workspace_id`;
}

/** --backfill-vec: the trigger converts (SET embedding = embedding fires it). $1 = after id, $2 = up to id. */
export const VEC_BATCH_SQL = `UPDATE ticket_embeddings SET embedding = embedding
WHERE id > $1 AND id <= $2 AND vec IS NULL AND embedding IS NOT NULL`;
export const VEC_UPPER_BOUND_SQL = `SELECT max(id) AS hi FROM (
  SELECT id FROM ticket_embeddings WHERE id > $1 ORDER BY id LIMIT $2
) n`;
export const VEC_COUNTS_SQL = `SELECT count(*) AS total, count(vec) AS with_vec,
  count(*) FILTER (WHERE vec IS NULL AND embedding IS NOT NULL) AS missing_vec
FROM ticket_embeddings`;
export const VEC_COLUMN_SQL = `SELECT 1 AS ok FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
WHERE c.relname = 'ticket_embeddings' AND a.attname = 'vec' AND NOT a.attisdropped
  AND c.relnamespace = (SELECT n.oid FROM pg_namespace n WHERE n.nspname = current_schema())`;

export const INDEX_STATE_SQL = `SELECT i.indisvalid AS valid
FROM pg_index i
JOIN pg_class c ON c.oid = i.indexrelid
WHERE c.relname = '${INDEX_NAME}'
  AND c.relnamespace = (SELECT n.oid FROM pg_namespace n WHERE n.nspname = current_schema())`;
// Same name and definition as migration 20261208130100 (the tests compare them).
export const CREATE_INDEX_SQL = `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${INDEX_NAME} ON ticket_embeddings USING hnsw (vec vector_cosine_ops) WITH (m = 16, ef_construction = 64)`;
export const DROP_INDEX_SQL = `DROP INDEX CONCURRENTLY IF EXISTS ${INDEX_NAME}`;

const positiveInt = (flag, raw, { allowZero = false } = {}) => {
  const n = Number(raw);
  if (raw === undefined || raw === null || raw === '' || !Number.isInteger(n) || n < (allowZero ? 0 : 1)) {
    throw new Error(`${flag} needs a whole number${allowZero ? '' : ' above 0'} (got ${raw === undefined ? 'nothing' : JSON.stringify(raw)})`);
  }
  return n;
};

/** argv (without node + script) → options. Throws on anything it does not understand. */
export function parseArgs(argv) {
  const opts = { ...DEFAULTS, dry: false, backfillVec: false, buildIndex: false, prod: false };
  const valueFlags = {
    '--batch': (v) => { opts.batch = positiveInt('--batch', v); },
    '--page': (v) => { opts.page = positiveInt('--page', v); },
    '--tpm': (v) => { opts.tpm = positiveInt('--tpm', v); },
    '--pause-ms': (v) => { opts.pauseMs = positiveInt('--pause-ms', v, { allowZero: true }); },
    '--from-id': (v) => { opts.fromId = positiveInt('--from-id', v); },
    '--max': (v) => { opts.max = positiveInt('--max', v); },
    '--workspace': (v) => { opts.workspace = positiveInt('--workspace', v); },
    '--vec-batch': (v) => { opts.vecBatch = positiveInt('--vec-batch', v); },
  };
  const switches = { '--dry': 'dry', '--backfill-vec': 'backfillVec', '--build-index': 'buildIndex', '--prod': 'prod' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (switches[arg]) { opts[switches[arg]] = true; continue; }
    if (valueFlags[arg]) { valueFlags[arg](argv[i + 1]); i += 1; continue; }
    throw new Error(`Unknown argument ${JSON.stringify(arg)}`);
  }
  if (opts.batch > 500) throw new Error('--batch above 500: one request would carry too many tokens; keep it at 100-200');
  if (opts.vecBatch > 20_000) throw new Error('--vec-batch above 20,000 makes one transaction too long');
  if ([opts.dry, opts.backfillVec, opts.buildIndex].filter(Boolean).length > 1) throw new Error('Pick one of --dry, --backfill-vec and --build-index');
  if (opts.fromId !== null && opts.workspace === null && !opts.backfillVec) throw new Error('--from-id needs --workspace (the resume line prints both)');
  if (opts.workspace !== null && SANDBOX_WORKSPACES.includes(opts.workspace)) throw new Error(`Workspace ${opts.workspace} is an integration sandbox: never embedded`);
  return opts;
}

const asNumber = (v) => (v === null || v === undefined ? null : Number(v));
const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;
const usd = (n) => `$${Number(n || 0).toFixed(n < 1 ? 4 : 2)}`;

/** Estimated tokens for some text length (characters / 4, rounded up). */
export const estimateTokens = (chars) => Math.ceil(Number(chars || 0) / CHARS_PER_TOKEN);
/** USD for a token count at text-embedding-3-small's price. */
export const costOf = (tokens) => (Number(tokens || 0) / 1_000_000) * PRICE_PER_MILLION_TOKENS;

/**
 * Rough wall time for an embed run: the slower of the token budget
 * (tokens / tpm minutes) and the request pace (one request per `batch`
 * tickets at ~1.5 s each including the database writes, plus the pause).
 */
export function estimateMinutes({ tickets, tokens, batch = DEFAULTS.batch, tpm = DEFAULTS.tpm, pauseMs = DEFAULTS.pauseMs, secondsPerRequest = 1.5 }) {
  const requests = Math.ceil(Number(tickets || 0) / batch);
  const byPace = (requests * (secondsPerRequest + pauseMs / 1000)) / 60;
  const byBudget = Number(tokens || 0) / tpm;
  return Math.max(byPace, byBudget);
}

// Prisma errors worth a retry: P2002 = the app's 10-minute refresh upserted
// the same ticket a moment earlier (both start from the newest tickets),
// P2034 = write conflict, P1001/P1002/P1017/P2024 = connection lost / pool timeout.
const RETRYABLE_PRISMA_CODES = new Set(['P2002', 'P2034', 'P1001', 'P1002', 'P1017', 'P2024']);

/** Should this OpenAI / network / database failure be retried? (429, 5xx, timeouts, connection drops, an upsert race) */
export function isRetryable(err) {
  if (RETRYABLE_PRISMA_CODES.has(String(err?.code || ''))) return true;
  const status = Number(err?.status ?? err?.response?.status);
  if (status === 429 || (status >= 500 && status < 600)) return true;
  if (Number.isFinite(status) && status > 0) return false;
  const code = String(err?.code || '');
  const name = String(err?.name || '');
  return /ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|ENOTFOUND|EPIPE|UND_ERR/i.test(code)
    || /APIConnectionError|APIConnectionTimeoutError|TimeoutError|FetchError/i.test(name);
}

/** A request the API refused as a whole (400): retry ticket by ticket, skip the one it refuses. */
export const isRefused = (err) => Number(err?.status ?? err?.response?.status) === 400;

/** The wait before retry `attempt` (0-based): the schedule, or Retry-After when the API asks for longer. */
export function retryDelay(err, attempt) {
  const base = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
  const headers = err?.headers || err?.response?.headers || {};
  const raw = typeof headers.get === 'function' ? headers.get('retry-after') : headers['retry-after'];
  const asked = Number(raw) * 1000;
  return Number.isFinite(asked) && asked > base ? Math.min(asked, 300_000) : base;
}

/** An error message without keys, connection strings or hosts. */
export function redact(message) {
  return String(message || '')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '<key>')
    .replace(/\b(Bearer)\s+[A-Za-z0-9._-]+/gi, '$1 <key>')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`]+/gi, '<address>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<host>')
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\.(?:com|net|org|io|azure\.com|ca)(?::\d+)?\b/gi, '<host>');
}

/**
 * Tokens-per-minute pacing over a rolling 60 s window. `take(tokens)` waits
 * until sending that many keeps the last minute within budget.
 */
export function createPacer({ tpm, now = () => Date.now(), sleep = defaultSleep }) {
  const spent = []; // { at, tokens }
  const used = (t) => {
    while (spent.length && t - spent[0].at >= 60_000) spent.shift();
    return spent.reduce((sum, s) => sum + s.tokens, 0);
  };
  return {
    async take(tokens) {
      const want = Math.min(tokens, tpm); // one request bigger than the budget still goes, alone
      for (;;) {
        const t = now();
        if (used(t) + want <= tpm || !spent.length) break;
        await sleep(Math.max(50, 60_000 - (t - spent[0].at)));
      }
      spent.push({ at: now(), tokens: want });
    },
    used: () => used(now()),
  };
}

/**
 * Which tickets of a page need embedding. `contentOf` / `isCurrent` are the
 * service's own rules (embeddingContentOf / embeddingIsCurrent).
 * → { due: [{ id, workspaceId, subject, descriptionText, chars }], empty, current }
 */
export function pickDue(rows, { contentOf, isCurrent }) {
  const due = [];
  let empty = 0;
  let current = 0;
  for (const r of rows) {
    const ticket = { id: Number(r.id), workspaceId: Number(r.workspace_id), subject: r.subject, descriptionText: r.description_text };
    const content = contentOf(ticket);
    if (!content) { empty += 1; continue; }
    const stored = r.embedding_model ? { model: r.embedding_model, contentHash: r.embedding_hash } : null;
    if (isCurrent(stored, content)) { current += 1; continue; }
    due.push({ ...ticket, chars: content.length });
  }
  return { due, empty, current };
}

/**
 * Send one batch with retries. `embedBatch(tickets)` → { embedded, tokens }.
 * On a whole-batch refusal (400) it goes one ticket at a time and skips the
 * refused ones — unless every one of them is refused, which means the
 * request itself is wrong (model, key scope…), and that stops the run.
 * Throws (with the cause) when retries run out.
 */
export async function sendBatch(batch, { embedBatch, pacer, sleep, log }) {
  const estimated = batch.reduce((sum, t) => sum + estimateTokens(t.chars), 0);
  for (let attempt = 0; ; attempt += 1) {
    await pacer.take(estimated);
    try {
      const result = await embedBatch(batch);
      // skippedGone: tickets deleted mid-run (P2003), skipped by embedTicketBatch.
      return { embedded: Number(result?.embedded || 0), gone: Number(result?.skippedGone || 0), tokens: Number(result?.tokens ?? estimated) || estimated, refused: [] };
    } catch (err) {
      if (isRefused(err)) {
        if (batch.length === 1) return { embedded: 0, gone: 0, tokens: 0, refused: [batch[0].id], error: err };
        log(`  the API refused a batch of ${batch.length} (${redact(err?.message).slice(0, 140)}); sending them one at a time`);
        let embedded = 0;
        let gone = 0;
        let tokens = 0;
        const refused = [];
        let lastError = err;
        for (const t of batch) {
          const one = await sendBatch([t], { embedBatch, pacer, sleep, log });
          embedded += one.embedded;
          gone += one.gone || 0;
          tokens += one.tokens;
          if (one.refused.length) { refused.push(...one.refused); lastError = one.error || lastError; }
        }
        if (refused.length === batch.length) throw lastError;
        if (refused.length) log(`  skipped ticket(s) the API refused: ${refused.join(', ')}`);
        return { embedded, gone, tokens, refused };
      }
      if (!isRetryable(err) || attempt >= RETRY_DELAYS_MS.length) throw err;
      const wait = retryDelay(err, attempt);
      log(`  request failed (${err?.status ? `${err.status} ` : ''}${redact(err?.message).slice(0, 140)}); retry ${attempt + 1}/${RETRY_DELAYS_MS.length} in ${secs(wait)}`);
      await sleep(wait);
    }
  }
}

/** "--workspace W --from-id N" (or just the workspace when nothing in it is done yet). */
const resumeHint = (r) => (r ? `--workspace ${r.workspace}${r.fromId ? ` --from-id ${r.fromId}` : ''}` : '');

/**
 * The embed run. Everything is injected (tests drive it with a mocked Prisma
 * and a fake embedBatch): `prisma` ($queryRawUnsafe), `embedBatch`,
 * `contentOf`, `isCurrent`, `log`, `sleep`, `now`, `shouldStop`.
 * → { embedded, tokens, workspaces: [...], reason, resume }
 */
export async function runEmbedAll({
  prisma, embedBatch, contentOf, isCurrent,
  workspace = DEFAULTS.workspace, fromId = DEFAULTS.fromId, max = DEFAULTS.max,
  batch = DEFAULTS.batch, page = DEFAULTS.page, tpm = DEFAULTS.tpm, pauseMs = DEFAULTS.pauseMs,
  log = console.log, sleep = defaultSleep, now = () => Date.now(), shouldStop = () => false,
} = {}) {
  if (workspace !== null && SANDBOX_WORKSPACES.includes(Number(workspace))) throw new Error(`Workspace ${workspace} is an integration sandbox: never embedded`);
  const started = now();
  const pacer = createPacer({ tpm, now, sleep });
  const all = await prisma.$queryRawUnsafe(WORKSPACES_SQL);
  const targets = (all || [])
    .map((w) => ({ id: Number(w.id), name: w.name }))
    .filter((w) => !SANDBOX_WORKSPACES.includes(w.id))
    .filter((w) => workspace === null || w.id === Number(workspace));
  if (workspace !== null && !targets.length) throw new Error(`Workspace ${workspace} is not an active, non-sandbox workspace`);
  log(`EMBED tickets — ${targets.map((w) => `ws ${w.id}`).join(', ')}; newest first; ${batch} per request, ${fmt(tpm)} tokens/min budget, ${pauseMs} ms pause${max ? `, at most ${fmt(max)} tickets` : ''}${fromId ? `, ws ${workspace} below id ${fmt(fromId)}` : ''}`);

  let embedded = 0;
  let tokens = 0;
  let reason = 'done';
  let resume = null;
  const summary = [];
  outer:
  for (const ws of targets) {
    const startId = fromId && workspace !== null ? fromId : null;
    let cursor = startId || MAX_TICKET_ID;
    // Everything at or above resume.fromId in this workspace is done.
    resume = { workspace: ws.id, fromId: startId };
    const tally = { workspaceId: ws.id, scanned: 0, embedded: 0, empty: 0, current: 0, refused: 0, gone: 0, tokens: 0 };
    summary.push(tally);
    let pending = [];
    // Flush `pending` in batches; `final` sends the remainder.
    const flush = async (final) => {
      while (pending.length >= batch || (final && pending.length)) {
        if (max && embedded >= max) return false;
        const room = max ? Math.min(batch, max - embedded) : batch;
        const chunk = pending.slice(0, room);
        const startedAt = now();
        const result = await sendBatch(chunk, { embedBatch, pacer, sleep, log });
        pending = pending.slice(chunk.length);
        embedded += result.embedded; tally.embedded += result.embedded;
        tokens += result.tokens; tally.tokens += result.tokens;
        tally.refused += result.refused.length;
        tally.gone += result.gone || 0;
        // Every ticket at or above the lowest id sent is done (the page is in descending id order).
        const lowest = Math.min(...chunk.map((t) => t.id));
        resume = { workspace: ws.id, fromId: lowest };
        const elapsed = now() - started;
        log(`  ws ${ws.id}: ${fmt(tally.embedded)} embedded (${fmt(embedded)} total, ~${fmt(tokens)} tokens, ${usd(costOf(tokens))}) in ${secs(now() - startedAt)}, ${secs(elapsed)} elapsed — resume with --workspace ${ws.id} --from-id ${lowest}`);
        if (pauseMs > 0) await sleep(pauseMs);
        if (shouldStop()) return false;
      }
      return true;
    };
    try {
      for (;;) {
        if (shouldStop()) { reason = 'stopped'; break outer; }
        if (max && embedded >= max) { reason = 'max'; break outer; }
        const rows = await prisma.$queryRawUnsafe(PAGE_SQL, ws.id, cursor, page);
        if (!rows?.length) break;
        tally.scanned += rows.length;
        const { due, empty, current } = pickDue(rows, { contentOf, isCurrent });
        tally.empty += empty; tally.current += current;
        pending.push(...due);
        cursor = Number(rows[rows.length - 1].id);
        if (!(await flush(false))) { reason = shouldStop() ? 'stopped' : 'max'; break outer; }
        if (rows.length < page) break;
      }
      if (!(await flush(true))) { reason = shouldStop() ? 'stopped' : 'max'; break; }
    } catch (err) {
      const e = new Error(`ws ${ws.id} stopped after ${fmt(embedded)} embedded: ${redact(err?.message || err)} — resume with ${resumeHint(resume)}`);
      e.resume = { ...resume };
      throw e;
    }
    log(`  ws ${ws.id} (${ws.name || 'unnamed'}) done: ${fmt(tally.scanned)} read, ${fmt(tally.embedded)} embedded, ${fmt(tally.current)} already current, ${fmt(tally.empty)} without text${tally.refused ? `, ${fmt(tally.refused)} refused` : ''}${tally.gone ? `, ${fmt(tally.gone)} deleted mid-run` : ''}`);
    resume = null;
  }
  const elapsed = now() - started;
  log(reason === 'done'
    ? `Done: ${fmt(embedded)} ticket(s) embedded, ~${fmt(tokens)} tokens (${usd(costOf(tokens))}), ${secs(elapsed)}. Next: --build-index (once), then record migration 20261208130100.`
    : `Stopped (${reason}) after ${fmt(embedded)} ticket(s), ~${fmt(tokens)} tokens (${usd(costOf(tokens))}).${resume ? ` Resume with ${resumeHint(resume)}, then run once more without --workspace for the workspaces after it.` : ''}`);
  return { embedded, tokens, workspaces: summary, reason, resume };
}

/** --dry: counts, tokens, cost and time per workspace. Nothing is embedded or written. */
export async function runDry({
  prisma, model, workspace = DEFAULTS.workspace, batch = DEFAULTS.batch, tpm = DEFAULTS.tpm, pauseMs = DEFAULTS.pauseMs, log = console.log,
} = {}) {
  const all = await prisma.$queryRawUnsafe(WORKSPACES_SQL);
  const targets = (all || []).map((w) => ({ id: Number(w.id), name: w.name }))
    .filter((w) => !SANDBOX_WORKSPACES.includes(w.id))
    .filter((w) => workspace === null || w.id === Number(workspace));
  log('DRY-RUN — nothing embedded or written.');
  if (!targets.length) { log('  no workspaces to embed'); return { workspaces: [], missing: 0, tokens: 0, cost: 0, minutes: 0 }; }
  const rows = await prisma.$queryRawUnsafe(drySql(targets.map((w) => w.id)), model);
  const byWs = new Map((rows || []).map((r) => [Number(r.workspace_id), r]));
  const out = targets.map((w) => {
    const r = byWs.get(w.id) || {};
    const missing = Number(r.missing || 0);
    const t = estimateTokens(Number(r.missing_chars || 0));
    return { workspaceId: w.id, name: w.name, withText: Number(r.with_text || 0), missing, tokens: t, cost: costOf(t) };
  });
  log('  workspace | tickets with text | without an embedding | est. tokens | est. cost');
  for (const w of out) log(`  ws ${w.workspaceId} (${w.name || 'unnamed'}) | ${fmt(w.withText)} | ${fmt(w.missing)} | ${fmt(w.tokens)} | ${usd(w.cost)}`);
  const missing = out.reduce((s, w) => s + w.missing, 0);
  const tokens = out.reduce((s, w) => s + w.tokens, 0);
  const cost = costOf(tokens);
  const minutes = estimateMinutes({ tickets: missing, tokens, batch, tpm, pauseMs });
  log(`  TOTAL: ${fmt(missing)} ticket(s) to embed, ~${fmt(tokens)} tokens (characters / ${CHARS_PER_TOKEN}), ~${usd(cost)} at $${PRICE_PER_MILLION_TOKENS} per 1M tokens, ~${Math.ceil(minutes)} min at ${fmt(tpm)} tokens/min and ${batch} per request.`);
  log('  (Edited tickets with a stale embedding are found by the real run and are not counted here.)');
  return { workspaces: out, missing, tokens, cost, minutes };
}

/**
 * --backfill-vec: walk ticket_embeddings by id in ranges of `vecBatch`; each
 * range is one short transaction (statement + lock timeouts) that touches
 * only rows still missing vec. Paced like the thread-search backfill.
 */
export async function runBackfillVec({
  prisma, vecBatch = DEFAULTS.vecBatch, pauseMs = DEFAULTS.pauseMs, fromId = 0,
  log = console.log, sleep = defaultSleep, now = () => Date.now(), shouldStop = () => false,
} = {}) {
  const column = await prisma.$queryRawUnsafe(VEC_COLUMN_SQL);
  if (!column?.length) throw new Error('ticket_embeddings.vec does not exist: apply migration 20261208130000_ticket_embeddings_vec first');
  const [before = {}] = await prisma.$queryRawUnsafe(VEC_COUNTS_SQL);
  log(`BACKFILL vec — ${fmt(before.total)} embedding row(s), ${fmt(before.with_vec)} with vec, ${fmt(before.missing_vec)} to fill; ${fmt(vecBatch)} ids per transaction`);
  let cursor = fromId || 0;
  let updated = 0;
  let batches = 0;
  for (;;) {
    if (shouldStop()) { log(`Stopped. Resume with --backfill-vec --from-id ${cursor}`); return { updated, batches, lastId: cursor, reason: 'stopped' }; }
    const [{ hi: hiRaw } = {}] = await prisma.$queryRawUnsafe(VEC_UPPER_BOUND_SQL, cursor, vecBatch);
    const hi = asNumber(hiRaw);
    if (hi === null) break;
    const t0 = now();
    let result;
    for (let attempt = 0; ; attempt += 1) {
      try {
        result = await prisma.$transaction([
          prisma.$executeRawUnsafe('SET LOCAL statement_timeout = 60000'),
          prisma.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'"),
          prisma.$executeRawUnsafe(VEC_BATCH_SQL, cursor, hi),
        ]);
        break;
      } catch (err) {
        if (attempt >= 2) throw new Error(`vec batch after id ${cursor} failed: ${redact(err?.message || err)} — resume with --backfill-vec --from-id ${cursor}`);
        await sleep(RETRY_DELAYS_MS[attempt]);
      }
    }
    const n = Number(result?.[2] || 0);
    updated += n;
    batches += 1;
    cursor = hi;
    log(`  up to id ${fmt(hi)}: ${fmt(n)} row(s) (${fmt(updated)} total) in ${secs(now() - t0)} — resume with --backfill-vec --from-id ${hi}`);
    const pause = pauseMs > 0 ? Math.max(pauseMs, Math.round(now() - t0)) : 0;
    if (pause > 0) await sleep(pause);
  }
  const [after = {}] = await prisma.$queryRawUnsafe(VEC_COUNTS_SQL);
  log(`Done: ${fmt(updated)} row(s) filled. Now ${fmt(after.with_vec)} of ${fmt(after.total)} rows have vec (${fmt(after.missing_vec)} still without: invalid vectors stay NULL).`);
  return { updated, batches, lastId: cursor, reason: 'done', after };
}

async function indexState(prisma) {
  const rows = await prisma.$queryRawUnsafe(INDEX_STATE_SQL);
  if (!rows?.length) return { exists: false, valid: false };
  return { exists: true, valid: rows[0].valid === true };
}

/**
 * --build-index: HNSW CONCURRENTLY, then ANALYZE. Outside any transaction on
 * the script's single connection: lock_timeout 60 s (CONCURRENTLY waits for
 * transactions writing the table), no statement_timeout, maintenance_work_mem
 * raised so the graph builds in memory (~150k × 256 dims ≈ 200 MB). An
 * INVALID leftover from a failed build is dropped (CONCURRENTLY) first.
 */
export async function runBuildIndex({
  prisma, log = console.log, sleep = defaultSleep, attempts = INDEX_ATTEMPTS, maintenanceWorkMem = '512MB',
} = {}) {
  const column = await prisma.$queryRawUnsafe(VEC_COLUMN_SQL);
  if (!column?.length) throw new Error('ticket_embeddings.vec does not exist: apply migration 20261208130000_ticket_embeddings_vec first');
  log(`BUILD INDEX ${INDEX_NAME} (HNSW, CONCURRENTLY) + ANALYZE ticket_embeddings`);
  const before = await indexState(prisma);
  if (before.exists && before.valid) {
    log('  index already exists and is valid; skipping the build');
  } else {
    await prisma.$executeRawUnsafe("SET lock_timeout = '60s'");
    await prisma.$executeRawUnsafe('SET statement_timeout = 0');
    await prisma.$executeRawUnsafe(`SET maintenance_work_mem = '${maintenanceWorkMem}'`);
    let built = false;
    for (let attempt = 1; attempt <= attempts && !built; attempt += 1) {
      const state = attempt === 1 ? before : await indexState(prisma);
      if (state.exists && !state.valid) {
        log('  dropping an INVALID leftover index first');
        await prisma.$executeRawUnsafe(DROP_INDEX_SQL);
      }
      try {
        const started = Date.now();
        await prisma.$executeRawUnsafe(CREATE_INDEX_SQL);
        const after = await indexState(prisma);
        if (!after.valid) throw new Error('index is not valid after the build');
        log(`  built in ${secs(Date.now() - started)} (attempt ${attempt})`);
        built = true;
      } catch (err) {
        log(`  attempt ${attempt} failed: ${redact(err?.message || err).slice(0, 200)}`);
        if (attempt >= attempts) {
          const left = await indexState(prisma).catch(() => ({ exists: false }));
          if (left.exists && !left.valid) await prisma.$executeRawUnsafe(DROP_INDEX_SQL).catch(() => {});
          await prisma.$executeRawUnsafe('RESET ALL').catch(() => {});
          throw new Error(`${INDEX_NAME} not built after ${attempts} attempts — run --build-index again later`);
        }
        await sleep(RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)]);
      }
    }
    await prisma.$executeRawUnsafe('RESET ALL');
  }
  await prisma.$executeRawUnsafe('ANALYZE ticket_embeddings');
  log('  ANALYZE done. "Similar meaning" turns on within a minute (each app process re-checks the index).');
  log('  Record it: npx prisma migrate resolve --applied 20261208130100_ticket_embeddings_vec_hnsw_index');
  return { built: !(before.exists && before.valid), valid: true };
}

/** Which database this run targets, in words — never the address. */
export function describeTarget({ url, source, prodUrl = null }) {
  if (!url) return `no database configured (${source})`;
  let host = '';
  try { host = new URL(url).hostname.toLowerCase(); } catch { host = ''; }
  const strip = (u) => String(u || '').replace(/[?&]connection_limit=\d+/, '');
  const where = prodUrl && strip(url) === strip(prodUrl)
    ? 'PRODUCTION database'
    : (/^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/.test(host) ? 'a local database' : 'a remote database');
  return `${where} (${source})`;
}

function readEnvValue(file, key) {
  if (!fs.existsSync(file)) return null;
  const m = fs.readFileSync(file, 'utf8').match(new RegExp(`^${key}=(.+)$`, 'm'));
  return m ? m[1].trim().replace(/^"|"$/g, '') : null;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const prodUrl = readEnvValue(path.join(here, '.env.prod'), 'PROD_DATABASE_URL');
    let source;
    if (opts.prod) {
      if (!prodUrl) throw new Error('PROD_DATABASE_URL missing from scripts/.env.prod');
      process.env.DATABASE_URL = prodUrl;
      source = 'scripts/.env.prod';
    } else if (process.env.DATABASE_URL) {
      source = 'DATABASE_URL from the environment';
    } else {
      const local = readEnvValue(path.join(here, '..', '.env'), 'DATABASE_URL');
      if (local) process.env.DATABASE_URL = local;
      source = 'backend/.env';
    }
    // One connection (prod budget: max 200 shared with the app; --build-index
    // relies on its session settings staying on one connection).
    if (process.env.DATABASE_URL && !/connection_limit=/.test(process.env.DATABASE_URL)) {
      process.env.DATABASE_URL += `${process.env.DATABASE_URL.includes('?') ? '&' : '?'}connection_limit=1`;
    }
    console.log(`TARGET: ${describeTarget({ url: process.env.DATABASE_URL, source, prodUrl })}`);
    let stop = false;
    process.on('SIGINT', () => {
      if (stop) process.exit(130);
      stop = true;
      console.log('Stopping after this request (Ctrl+C again to quit now).');
    });
    // The app's own client and embedding code (config loads backend/.env for
    // OPENAI_API_KEY; an already-set DATABASE_URL is kept).
    const { default: prisma } = await import('../src/services/prisma.js');
    const svc = await import('../src/services/ticketEmbeddingService.js');
    try {
      if (opts.dry) await runDry({ prisma, model: svc.EMBEDDING_MODEL, ...opts });
      else if (opts.backfillVec) await runBackfillVec({ prisma, vecBatch: opts.vecBatch, pauseMs: opts.pauseMs, fromId: opts.fromId || 0, shouldStop: () => stop });
      else if (opts.buildIndex) await runBuildIndex({ prisma });
      else {
        if (!svc.isEmbeddingConfigured()) throw new Error('OPENAI_API_KEY is not set (environment or backend/.env)');
        await runEmbedAll({
          prisma, ...opts,
          embedBatch: svc.embedTicketBatch,
          contentOf: svc.embeddingContentOf,
          isCurrent: svc.embeddingIsCurrent,
          shouldStop: () => stop,
        });
      }
    } finally {
      await prisma.$disconnect();
    }
  } catch (err) {
    console.error(`Failed: ${redact(err?.message || err)}`);
    process.exitCode = 1;
  }
}
