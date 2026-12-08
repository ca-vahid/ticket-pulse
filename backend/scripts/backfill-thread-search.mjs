#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Fill, verify and index the header search's two slim search tables:
 *
 *   --target entries       (default; Perf Phase 3G, 7 Dec 2026)
 *       ticket_thread_search, one row per thread entry, from
 *       ticket_thread_entries (migration 20261207120000_thread_search_index).
 *   --target descriptions  (Perf Phase 3H, 8 Dec 2026)
 *       ticket_description_search, one row per ticket (subject + description,
 *       the tickets_fts_idx expression), from tickets (migration
 *       20261208120000_description_search_index).
 *
 * One script, two targets: the batching, pacing, retry, resume, --dry,
 * --verify, --refresh and --build-index logic is the same; only the SQL
 * differs (see TARGETS).
 *
 * Order in production, per target: its table migration → this script (fill)
 * → --verify → --build-index (CREATE INDEX CONCURRENTLY + ANALYZE). Search
 * reads a table only while the switch is on AND that table's GIN index is
 * valid, so for a target whose switch is already on, the index going valid
 * IS the go-live: build it only after a clean --verify.
 *
 * Run the fill AFTER the migration: from then on the triggers keep new and
 * edited rows current, so this only has to cover the rows that existed
 * before. It walks the source table by id, ascending, in batches: each batch
 * is one short transaction (INSERT ... SELECT over an id range) with its own
 * statement_timeout, then a pause of max(--sleep-ms, the batch's own duration)
 * — when the server is busy, batches slow down and so does the pace.
 *
 * What it costs the source table: no table locks and no writes to it, but not
 * "only reads" either. The foreign-key check takes a FOR KEY SHARE row lock on
 * every source row a batch inserts, held until that batch commits (it blocks
 * only a DELETE or key change of those same rows for that second or so; the
 * sync's ordinary UPDATEs of tickets are not blocked). And the inserted rows
 * write WAL — about the final table's size over the whole run, which backups
 * and any replica will notice.
 *
 * Stop it any time (Ctrl+C finishes the current batch first, or kill it: an
 * interrupted batch rolls back). Every progress line prints the id to resume
 * from; re-running from an earlier id is harmless.
 *
 * Rows that already exist are left alone by default (ON CONFLICT DO NOTHING):
 * a row that exists was written by the trigger, which is always at least as
 * new as what this batch read. --refresh overwrites them (DO UPDATE) and
 * deletes rows whose source no longer has searchable text — for repairing a
 * table whose trigger was off for a while. Run --refresh ONLY with the trigger
 * quiet (entries: no thread entries written or edited; descriptions: no
 * ticket subject/description written, i.e. sync and mail intake paused, a
 * maintenance window): a batch reads its rows at its start, so an edit
 * committed while the batch runs would be overwritten with the older text.
 *
 * Usage (from backend/; add --target descriptions for the description table):
 *   node scripts/backfill-thread-search.mjs --dry               counts only, writes nothing
 *   node scripts/backfill-thread-search.mjs                     fill from the start
 *   node scripts/backfill-thread-search.mjs --from-id 512000    resume after this id
 *   node scripts/backfill-thread-search.mjs --verify            compare per workspace (exit 2 if not clean)
 *   node scripts/backfill-thread-search.mjs --build-index       GIN index CONCURRENTLY, then ANALYZE
 *   --target entries    entries (default) | descriptions
 *   --batch 2000        source rows per batch (default 2,000)
 *   --sleep-ms 300      minimum pause between batches (default 300 ms; 0 = no pause)
 *   --timeout-ms 30000  statement_timeout per batch (default 30 s)
 *   --max-batches 50    stop after this many batches
 *   --verify-chunk 50000  source rows per --verify query (default 50,000)
 *   --refresh           overwrite existing rows, delete orphans (trigger quiet only)
 *   --prod              use PROD_DATABASE_URL from scripts/.env.prod
 * Without --prod it uses DATABASE_URL from the environment, else backend/.env.
 * It prints which database it targets in words, never its address.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULTS = Object.freeze({
  batch: 2000,
  sleepMs: 300,
  timeoutMs: 30_000,
  verifyChunk: 50_000,
  fromId: 0,
  maxBatches: null,
  target: 'entries',
});
const RETRY_DELAYS_MS = [2_000, 5_000];
const INDEX_ATTEMPTS = 3;

const indexStateSql = (indexName) => `SELECT i.indisvalid AS valid
FROM pg_index i
JOIN pg_class c ON c.oid = i.indexrelid
WHERE c.relname = '${indexName}'
  AND c.relnamespace = (SELECT n.oid FROM pg_namespace n WHERE n.nspname = current_schema())`;
const upperBoundSql = (source) => `SELECT max(id) AS hi FROM (
  SELECT id FROM ${source} WHERE id > $1 ORDER BY id LIMIT $2
) n`;

// ---------------------------------------------------------------------------
// --target entries: ticket_thread_search (Phase 3G)
// ---------------------------------------------------------------------------

export const INDEX_NAME = 'ticket_thread_search_tsv_idx';

// Must stay identical to ticket_thread_search_sync() in the migration: the
// same privacy rule, the same 100,000-character cut, the same "no searchable
// words, no row" rule. The tests compare the two.
export const PRIVACY_SQL = "coalesce(e.is_private, false) OR lower(coalesce(e.visibility, '')) = 'private'";
export const TSV_SQL = "to_tsvector('english', coalesce(left(e.body_text, 100000), ''))";

/** The batch statement. $1 = after this id (exclusive), $2 = up to this id (inclusive). */
export function batchInsertSql({ refresh = false } = {}) {
  // MATERIALIZED: the tsvector is computed once per row, not again for the
  // length() filter (a pulled-up subquery would parse every body twice).
  return `WITH b AS MATERIALIZED (
  SELECT e.id, e.ticket_id, e.workspace_id, e.occurred_at,
         ${PRIVACY_SQL} AS is_private,
         ${TSV_SQL} AS tsv
  FROM ticket_thread_entries e
  WHERE e.id > $1 AND e.id <= $2
    AND e.body_text IS NOT NULL AND e.body_text <> ''
)
INSERT INTO ticket_thread_search (entry_id, ticket_id, workspace_id, occurred_at, is_private, tsv)
SELECT b.id, b.ticket_id, b.workspace_id, b.occurred_at, b.is_private, b.tsv
FROM b
WHERE length(b.tsv) > 0
ON CONFLICT (entry_id) DO ${refresh
    ? `UPDATE SET
  ticket_id = EXCLUDED.ticket_id,
  workspace_id = EXCLUDED.workspace_id,
  occurred_at = EXCLUDED.occurred_at,
  is_private = EXCLUDED.is_private,
  tsv = EXCLUDED.tsv`
    : 'NOTHING'}`;
}

/** --refresh only: rows in the range whose entry no longer has searchable text (the trigger would have deleted them). */
export const ORPHAN_DELETE_SQL = `DELETE FROM ticket_thread_search s
USING ticket_thread_entries e
WHERE s.entry_id = e.id AND e.id > $1 AND e.id <= $2
  AND length(${TSV_SQL}) = 0`;

/** The last id of the next `size` entries after `afterId` (primary-key range scan), or null when none are left. */
export const UPPER_BOUND_SQL = upperBoundSql('ticket_thread_entries');

/**
 * Per-workspace counts for one id range: entries with text, search rows,
 * entries that should have a row and do not, rows whose entry no longer has
 * searchable text (orphans), and rows whose copied columns disagree with
 * their entry. Exact, so it parses every body in the range once: a full
 * --verify costs about the fill's CPU (paced the same way).
 */
export const VERIFY_CHUNK_SQL = `SELECT v.workspace_id,
  count(*) FILTER (WHERE v.has_text) AS with_text,
  count(*) FILTER (WHERE v.has_row) AS indexed,
  count(*) FILTER (WHERE NOT v.has_row AND v.searchable) AS missing,
  count(*) FILTER (WHERE v.has_row AND NOT v.searchable) AS orphans,
  count(*) FILTER (WHERE v.has_row AND v.searchable AND v.differs) AS mismatched
FROM (
  SELECT e.workspace_id,
         (e.body_text IS NOT NULL AND e.body_text <> '') AS has_text,
         (s.entry_id IS NOT NULL) AS has_row,
         (e.body_text IS NOT NULL AND e.body_text <> '' AND length(${TSV_SQL}) > 0) AS searchable,
         (s.workspace_id <> e.workspace_id OR s.ticket_id <> e.ticket_id
          OR s.occurred_at <> e.occurred_at OR s.is_private <> (${PRIVACY_SQL})) AS differs
  FROM ticket_thread_entries e
  LEFT JOIN ticket_thread_search s ON s.entry_id = e.id
  WHERE e.id > $1 AND e.id <= $2
) v
GROUP BY v.workspace_id`;

/** Does the GIN index exist, and is it valid? → { exists, valid }. */
export const INDEX_STATE_SQL = indexStateSql(INDEX_NAME);
export const CREATE_INDEX_SQL = `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${INDEX_NAME} ON ticket_thread_search USING gin (tsv)`;
export const DROP_INDEX_SQL = `DROP INDEX CONCURRENTLY IF EXISTS ${INDEX_NAME}`;

// ---------------------------------------------------------------------------
// --target descriptions: ticket_description_search (Phase 3H)
// ---------------------------------------------------------------------------

export const DESCRIPTION_INDEX_NAME = 'ticket_description_search_tsv_idx';

// Must stay identical to ticket_description_search_sync() in the migration,
// which is the tickets_fts_idx expression with the description cut at
// 100,000 characters. The tests compare them.
export const DESCRIPTION_TSV_SQL = "to_tsvector('english', coalesce(t.subject, '') || ' ' || coalesce(left(t.description_text, 100000), ''))";
// "Has text": a subject or a description. Not a row filter on its own (stop
// words only → no row), just the cheap pre-check before parsing.
export const DESCRIPTION_TEXT_SQL = "(coalesce(t.subject, '') <> '' OR coalesce(t.description_text, '') <> '')";

/** The batch statement for tickets. $1 = after this id (exclusive), $2 = up to this id (inclusive). */
export function descriptionBatchInsertSql({ refresh = false } = {}) {
  return `WITH b AS MATERIALIZED (
  SELECT t.id, t.workspace_id, t.created_at,
         ${DESCRIPTION_TSV_SQL} AS tsv
  FROM tickets t
  WHERE t.id > $1 AND t.id <= $2
    AND ${DESCRIPTION_TEXT_SQL}
)
INSERT INTO ticket_description_search (ticket_id, workspace_id, created_at, tsv)
SELECT b.id, b.workspace_id, b.created_at, b.tsv
FROM b
WHERE length(b.tsv) > 0
ON CONFLICT (ticket_id) DO ${refresh
    ? `UPDATE SET
  workspace_id = EXCLUDED.workspace_id,
  created_at = EXCLUDED.created_at,
  tsv = EXCLUDED.tsv`
    : 'NOTHING'}`;
}

/** --refresh only: rows in the range whose ticket no longer has searchable text. */
export const DESCRIPTION_ORPHAN_DELETE_SQL = `DELETE FROM ticket_description_search d
USING tickets t
WHERE d.ticket_id = t.id AND t.id > $1 AND t.id <= $2
  AND length(${DESCRIPTION_TSV_SQL}) = 0`;

export const DESCRIPTION_UPPER_BOUND_SQL = upperBoundSql('tickets');

/**
 * Per-workspace counts for one ticket id range, as VERIFY_CHUNK_SQL. A row
 * also counts as mismatched when its stored tsv differs from a fresh parse
 * (the description has no other derived column; a stale tsv is the drift
 * that matters). The LATERAL ... OFFSET 0 parses each ticket once for both
 * uses (without the OFFSET the planner inlines the expression twice).
 */
export const DESCRIPTION_VERIFY_CHUNK_SQL = `SELECT v.workspace_id,
  count(*) FILTER (WHERE v.has_text) AS with_text,
  count(*) FILTER (WHERE v.has_row) AS indexed,
  count(*) FILTER (WHERE NOT v.has_row AND v.searchable) AS missing,
  count(*) FILTER (WHERE v.has_row AND NOT v.searchable) AS orphans,
  count(*) FILTER (WHERE v.has_row AND v.searchable AND v.differs) AS mismatched
FROM (
  SELECT t.workspace_id,
         ${DESCRIPTION_TEXT_SQL} AS has_text,
         (d.ticket_id IS NOT NULL) AS has_row,
         (${DESCRIPTION_TEXT_SQL} AND length(p.tsv) > 0) AS searchable,
         (d.workspace_id <> t.workspace_id OR d.created_at <> t.created_at OR d.tsv <> p.tsv) AS differs
  FROM tickets t
  LEFT JOIN ticket_description_search d ON d.ticket_id = t.id
  CROSS JOIN LATERAL (SELECT ${DESCRIPTION_TSV_SQL} AS tsv OFFSET 0) p
  WHERE t.id > $1 AND t.id <= $2
) v
GROUP BY v.workspace_id`;

export const DESCRIPTION_INDEX_STATE_SQL = indexStateSql(DESCRIPTION_INDEX_NAME);
export const DESCRIPTION_CREATE_INDEX_SQL = `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${DESCRIPTION_INDEX_NAME} ON ticket_description_search USING gin (tsv)`;
export const DESCRIPTION_DROP_INDEX_SQL = `DROP INDEX CONCURRENTLY IF EXISTS ${DESCRIPTION_INDEX_NAME}`;

/** Everything that differs between the two targets. The run* functions take `target`. */
export const TARGETS = Object.freeze({
  entries: Object.freeze({
    name: 'entries',
    table: 'ticket_thread_search',
    source: 'ticket_thread_entries',
    noun: 'entries',
    one: 'entry',
    indexName: INDEX_NAME,
    batchInsertSql,
    orphanDeleteSql: ORPHAN_DELETE_SQL,
    upperBoundSql: UPPER_BOUND_SQL,
    verifyChunkSql: VERIFY_CHUNK_SQL,
    indexStateSql: INDEX_STATE_SQL,
    createIndexSql: CREATE_INDEX_SQL,
    dropIndexSql: DROP_INDEX_SQL,
  }),
  descriptions: Object.freeze({
    name: 'descriptions',
    table: 'ticket_description_search',
    source: 'tickets',
    noun: 'tickets',
    one: 'ticket',
    indexName: DESCRIPTION_INDEX_NAME,
    batchInsertSql: descriptionBatchInsertSql,
    orphanDeleteSql: DESCRIPTION_ORPHAN_DELETE_SQL,
    upperBoundSql: DESCRIPTION_UPPER_BOUND_SQL,
    verifyChunkSql: DESCRIPTION_VERIFY_CHUNK_SQL,
    indexStateSql: DESCRIPTION_INDEX_STATE_SQL,
    createIndexSql: DESCRIPTION_CREATE_INDEX_SQL,
    dropIndexSql: DESCRIPTION_DROP_INDEX_SQL,
  }),
});

function targetOf(name) {
  const t = TARGETS[name];
  if (!t) throw new Error(`Unknown --target ${JSON.stringify(name)} (entries | descriptions)`);
  return t;
}

const positiveInt = (flag, raw, { allowZero = false } = {}) => {
  const n = Number(raw);
  if (raw === undefined || raw === null || raw === '' || !Number.isInteger(n) || n < (allowZero ? 0 : 1)) {
    throw new Error(`${flag} needs a whole number${allowZero ? '' : ' above 0'} (got ${raw === undefined ? 'nothing' : JSON.stringify(raw)})`);
  }
  return n;
};

/** argv (without node + script) → options. Throws on anything it does not understand. */
export function parseArgs(argv) {
  const opts = { ...DEFAULTS, dry: false, verify: false, buildIndex: false, refresh: false, prod: false };
  const valueFlags = {
    '--batch': (v) => { opts.batch = positiveInt('--batch', v); },
    '--sleep-ms': (v) => { opts.sleepMs = positiveInt('--sleep-ms', v, { allowZero: true }); },
    '--timeout-ms': (v) => { opts.timeoutMs = positiveInt('--timeout-ms', v); },
    '--max-batches': (v) => { opts.maxBatches = positiveInt('--max-batches', v); },
    '--from-id': (v) => { opts.fromId = positiveInt('--from-id', v, { allowZero: true }); },
    '--verify-chunk': (v) => { opts.verifyChunk = positiveInt('--verify-chunk', v); },
    '--target': (v) => { opts.target = targetOf(v).name; },
  };
  const switches = { '--dry': 'dry', '--verify': 'verify', '--build-index': 'buildIndex', '--refresh': 'refresh', '--prod': 'prod' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (switches[arg]) { opts[switches[arg]] = true; continue; }
    if (valueFlags[arg]) { valueFlags[arg](argv[i + 1]); i += 1; continue; }
    throw new Error(`Unknown argument ${JSON.stringify(arg)}`);
  }
  if (opts.batch > 20_000) throw new Error('--batch above 20,000 makes one transaction too long; keep it small');
  if ([opts.dry, opts.verify, opts.buildIndex].filter(Boolean).length > 1) throw new Error('Pick one of --dry, --verify and --build-index');
  return opts;
}

const asNumber = (v) => (v === null || v === undefined ? null : Number(v));
const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const fmt = (n) => Number(n || 0).toLocaleString('en-US');
const secs = (ms) => `${(ms / 1000).toFixed(1)} s`;

/** The pause after a batch: at least `sleepMs`, and at least as long as the batch took (0 = no pause). */
export const pauseAfter = (sleepMs, batchMs) => (sleepMs > 0 ? Math.max(sleepMs, Math.round(batchMs)) : 0);

async function upperBound(prisma, t, afterId, size) {
  const rows = await prisma.$queryRawUnsafe(t.upperBoundSql, afterId, size);
  return asNumber(rows?.[0]?.hi);
}

/** One batch in its own short transaction with statement + lock timeouts. Returns rows written (and deleted, with refresh). */
async function writeBatch(prisma, t, { lo, hi, timeoutMs, refresh }) {
  const ops = [
    prisma.$executeRawUnsafe(`SET LOCAL statement_timeout = ${Math.trunc(timeoutMs)}`),
    prisma.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'"),
    prisma.$executeRawUnsafe(t.batchInsertSql({ refresh }), lo, hi),
  ];
  if (refresh) ops.push(prisma.$executeRawUnsafe(t.orphanDeleteSql, lo, hi));
  const results = await prisma.$transaction(ops);
  return { written: Number(results?.[2] || 0), deleted: Number(results?.[3] || 0) };
}

/**
 * The fill. `prisma`, `log`, `sleep`, `now` and `shouldStop` are injected
 * (tests drive it with a mocked Prisma). Returns where it stopped and why.
 */
export async function runBackfill({
  prisma, target = DEFAULTS.target, batch = DEFAULTS.batch, sleepMs = DEFAULTS.sleepMs, timeoutMs = DEFAULTS.timeoutMs,
  fromId = DEFAULTS.fromId, maxBatches = DEFAULTS.maxBatches, refresh = false,
  log = console.log, sleep = defaultSleep, now = () => Date.now(), shouldStop = () => false,
} = {}) {
  const t = targetOf(target);
  const started = now();
  const [{ max_id: maxIdRaw } = {}] = await prisma.$queryRawUnsafe(`SELECT max(id) AS max_id FROM ${t.source}`);
  const maxId = asNumber(maxIdRaw) || 0;
  log(`BACKFILL ${t.table} from ${t.source} — after id ${fmt(fromId)} up to id ${fmt(maxId)}, ${fmt(batch)} per batch, pause max(${sleepMs} ms, batch time), ${secs(timeoutMs)} per-batch timeout${refresh ? ', REFRESH (overwrites rows, deletes orphans — trigger must be quiet)' : ''}${maxBatches ? `, at most ${maxBatches} batch(es)` : ''}`);
  let cursor = fromId;
  let batches = 0;
  let written = 0;
  let deleted = 0;
  let reason = 'done';
  for (;;) {
    if (maxBatches && batches >= maxBatches) { reason = 'max-batches'; break; }
    if (shouldStop()) { reason = 'stopped'; break; }
    const hi = await upperBound(prisma, t, cursor, batch);
    if (hi === null) break;
    let result;
    const batchStarted = now();
    for (let attempt = 0; ; attempt += 1) {
      try {
        result = await writeBatch(prisma, t, { lo: cursor, hi, timeoutMs, refresh });
        break;
      } catch (err) {
        // A transient failure (a source row deleted mid-batch fails the
        // foreign key, a lock or statement timeout): wait and redo the range.
        if (attempt >= RETRY_DELAYS_MS.length) {
          const e = new Error(`batch after id ${cursor} up to ${hi} failed ${attempt + 1} times: ${redactConnection(err?.message || err)} — resume with --from-id ${cursor}`);
          e.resumeFromId = cursor;
          throw e;
        }
        log(`  batch after id ${fmt(cursor)} failed (${redactConnection(err?.message || err).slice(0, 160)}); retrying in ${secs(RETRY_DELAYS_MS[attempt])}`);
        await sleep(RETRY_DELAYS_MS[attempt]);
      }
    }
    const batchMs = now() - batchStarted;
    batches += 1;
    written += result.written;
    deleted += result.deleted;
    cursor = hi;
    const elapsed = now() - started;
    const left = Math.max(0, maxId - cursor);
    const idsDone = Math.max(1, cursor - fromId);
    const eta = maxId > fromId ? (elapsed / idsDone) * left : 0;
    const pause = pauseAfter(sleepMs, batchMs);
    log(`  batch ${batches}: up to id ${fmt(hi)}, ${fmt(result.written)} row(s) written${refresh ? `, ${fmt(result.deleted)} orphan(s) deleted` : ''} (${fmt(written)} total) in ${secs(batchMs)}, pause ${secs(pause)}, ${secs(elapsed)} elapsed, ~${secs(eta)} left — resume with --from-id ${hi}`);
    if (pause > 0) await sleep(pause);
  }
  const elapsed = now() - started;
  log(reason === 'done'
    ? `Done: ${fmt(written)} row(s) written${refresh ? `, ${fmt(deleted)} orphan(s) deleted` : ''} in ${batches} batch(es), ${secs(elapsed)}. Next: --verify.`
    : `Stopped (${reason}) after ${batches} batch(es), ${fmt(written)} row(s) written. Resume with --from-id ${cursor}.`);
  return { batches, written, deleted, lastId: cursor, maxId, reason };
}

/** --dry: counts only. Nothing is parsed or written. */
export async function runDry({
  prisma, target = DEFAULTS.target, batch = DEFAULTS.batch, sleepMs = DEFAULTS.sleepMs, fromId = DEFAULTS.fromId, log = console.log,
} = {}) {
  const t = targetOf(target);
  const [row = {}] = await prisma.$queryRawUnsafe(
    `SELECT (SELECT count(*) FROM ${t.source} WHERE id > $1) AS to_walk,
            (SELECT max(id) FROM ${t.source}) AS max_id,
            (SELECT count(*) FROM ${t.table}) AS search_rows`,
    fromId,
  );
  const toWalk = Number(row.to_walk || 0);
  const batches = Math.ceil(toWalk / batch);
  log(`DRY-RUN (${t.table}) — nothing written.`);
  log(`  ${t.noun} after id ${fmt(fromId)}: ${fmt(toWalk)} (max id ${fmt(asNumber(row.max_id) || 0)})`);
  log(`  search rows today: ${fmt(row.search_rows)}`);
  log(`  batches of ${fmt(batch)}: ${fmt(batches)}; the pauses alone add at least ${secs(batches * sleepMs)} (each pause is at least as long as its batch)`);
  return { toWalk, maxId: asNumber(row.max_id) || 0, searchRows: Number(row.search_rows || 0), batches };
}

/**
 * --verify: walks the source in id chunks and adds up, per workspace, source
 * rows with text, search rows, source rows missing a row, orphan rows and
 * rows that disagree with their source. Clean = no missing, orphan or
 * mismatched rows.
 */
export async function runVerify({
  prisma, target = DEFAULTS.target, chunk = DEFAULTS.verifyChunk, sleepMs = DEFAULTS.sleepMs, timeoutMs = 120_000,
  log = console.log, sleep = defaultSleep, now = () => Date.now(),
} = {}) {
  const t = targetOf(target);
  log(`VERIFY ${t.table} — ${fmt(chunk)} ${t.noun} per query`);
  const per = new Map();
  let cursor = 0;
  let chunks = 0;
  for (;;) {
    const hi = await upperBound(prisma, t, cursor, chunk);
    if (hi === null) break;
    const chunkStarted = now();
    const results = await prisma.$transaction([
      prisma.$executeRawUnsafe(`SET LOCAL statement_timeout = ${Math.trunc(timeoutMs)}`),
      prisma.$queryRawUnsafe(t.verifyChunkSql, cursor, hi),
    ]);
    for (const r of results?.[1] || []) {
      const ws = Number(r.workspace_id);
      const acc = per.get(ws) || { workspaceId: ws, withText: 0, indexed: 0, missing: 0, orphans: 0, mismatched: 0 };
      acc.withText += Number(r.with_text || 0);
      acc.indexed += Number(r.indexed || 0);
      acc.missing += Number(r.missing || 0);
      acc.orphans += Number(r.orphans || 0);
      acc.mismatched += Number(r.mismatched || 0);
      per.set(ws, acc);
    }
    chunks += 1;
    cursor = hi;
    const pause = pauseAfter(sleepMs, now() - chunkStarted);
    if (pause > 0) await sleep(pause);
  }
  const workspaces = [...per.values()].sort((a, b) => a.workspaceId - b.workspaceId);
  log(`  workspace | ${t.noun} with text | searchable (eligible) | search rows | missing | orphans | mismatched`);
  for (const w of workspaces) {
    const eligible = w.indexed - w.orphans + w.missing;
    log(`  ws ${w.workspaceId} | ${fmt(w.withText)} | ${fmt(eligible)} | ${fmt(w.indexed)} | ${fmt(w.missing)} | ${fmt(w.orphans)} | ${fmt(w.mismatched)}`);
  }
  const complete = workspaces.every((w) => w.missing === 0 && w.orphans === 0 && w.mismatched === 0);
  const hasMissing = workspaces.some((w) => w.missing > 0);
  const needsRefresh = workspaces.some((w) => w.orphans > 0 || w.mismatched > 0);
  log(complete
    ? `COMPLETE: every searchable ${t.one} has its row and nothing else does (${chunks} chunk(s)). Next: --build-index.`
    : `INCOMPLETE:${hasMissing ? ' missing rows → re-run the fill;' : ''}${needsRefresh ? ' orphan/mismatched rows → run the fill with --refresh (trigger quiet);' : ''} then verify again.`);
  return { complete, workspaces, chunks };
}

/** The GIN index's state: { exists, valid }. */
async function indexState(prisma, t) {
  const rows = await prisma.$queryRawUnsafe(t.indexStateSql);
  if (!rows?.length) return { exists: false, valid: false };
  return { exists: true, valid: rows[0].valid === true };
}

/**
 * --build-index: CREATE INDEX CONCURRENTLY on tsv, then ANALYZE. Runs outside
 * any transaction (CONCURRENTLY requires it) on the script's single
 * connection, with session settings: lock_timeout 60 s (CONCURRENTLY waits
 * for transactions touching the table, i.e. trigger writes, to finish) and no
 * statement_timeout (the build reads the whole table). A failed or
 * interrupted CONCURRENTLY build leaves an INVALID index behind: it is
 * dropped (also CONCURRENTLY) before every attempt, and the build is retried.
 */
export async function runBuildIndex({
  prisma, target = DEFAULTS.target, log = console.log, sleep = defaultSleep, attempts = INDEX_ATTEMPTS, maintenanceWorkMem = '256MB',
} = {}) {
  const t = targetOf(target);
  log(`BUILD INDEX ${t.indexName} (CONCURRENTLY) + ANALYZE ${t.table}`);
  const before = await indexState(prisma, t);
  if (before.exists && before.valid) {
    log('  index already exists and is valid; skipping the build');
  } else {
    await prisma.$executeRawUnsafe("SET lock_timeout = '60s'");
    await prisma.$executeRawUnsafe('SET statement_timeout = 0');
    await prisma.$executeRawUnsafe(`SET maintenance_work_mem = '${maintenanceWorkMem}'`);
    let built = false;
    for (let attempt = 1; attempt <= attempts && !built; attempt += 1) {
      const state = attempt === 1 ? before : await indexState(prisma, t);
      if (state.exists && !state.valid) {
        log('  dropping an INVALID leftover index first');
        await prisma.$executeRawUnsafe(t.dropIndexSql);
      }
      try {
        const started = Date.now();
        await prisma.$executeRawUnsafe(t.createIndexSql);
        const after = await indexState(prisma, t);
        if (!after.valid) throw new Error('index is not valid after the build');
        log(`  built in ${secs(Date.now() - started)} (attempt ${attempt})`);
        built = true;
      } catch (err) {
        log(`  attempt ${attempt} failed: ${redactConnection(err?.message || err).slice(0, 200)}`);
        if (attempt >= attempts) {
          // Leave nothing INVALID behind: search treats a missing index as "off".
          const left = await indexState(prisma, t).catch(() => ({ exists: false }));
          if (left.exists && !left.valid) await prisma.$executeRawUnsafe(t.dropIndexSql).catch(() => {});
          await prisma.$executeRawUnsafe('RESET ALL').catch(() => {});
          throw new Error(`${t.indexName} not built after ${attempts} attempts — run --build-index again later`);
        }
        await sleep(RETRY_DELAYS_MS[Math.min(attempt - 1, RETRY_DELAYS_MS.length - 1)]);
      }
    }
    await prisma.$executeRawUnsafe('RESET ALL');
  }
  await prisma.$executeRawUnsafe(`ANALYZE ${t.table}`);
  log(`  ANALYZE done. The index is valid: with the switch on, search reads ${t.table} within a minute.`);
  return { built: !(before.exists && before.valid), valid: true };
}

/**
 * Which database this run targets, in words — never the address, the host or
 * the credentials.
 */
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

/** An error message without connection strings or hosts. */
export function redactConnection(message) {
  return String(message || '')
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s'"`]+/gi, '<database address>')
    .replace(/`[^`]*:\d+`/g, '<host>')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<host>')
    .replace(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)+\.(?:com|net|org|io|azure\.com|ca)(?::\d+)?\b/gi, '<host>');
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
    // One connection, always (prod budget: max 200 shared with the app; and
    // --build-index relies on its session settings staying on one connection).
    if (process.env.DATABASE_URL && !/connection_limit=/.test(process.env.DATABASE_URL)) {
      process.env.DATABASE_URL += `${process.env.DATABASE_URL.includes('?') ? '&' : '?'}connection_limit=1`;
    }
    console.log(`TARGET: ${describeTarget({ url: process.env.DATABASE_URL, source, prodUrl })} — table ${TARGETS[opts.target].table}`);
    let stop = false;
    process.on('SIGINT', () => {
      if (stop) process.exit(130);
      stop = true;
      console.log('Stopping after this batch (Ctrl+C again to quit now; the open batch rolls back).');
    });
    const { PrismaClient } = await import('@prisma/client');
    const prisma = new PrismaClient({ errorFormat: 'minimal' });
    try {
      if (opts.dry) await runDry({ prisma, ...opts });
      else if (opts.verify) {
        const { complete } = await runVerify({ prisma, target: opts.target, chunk: opts.verifyChunk, sleepMs: opts.sleepMs });
        if (!complete) process.exitCode = 2;
      } else if (opts.buildIndex) await runBuildIndex({ prisma, target: opts.target });
      else await runBackfill({ prisma, ...opts, shouldStop: () => stop });
    } finally {
      await prisma.$disconnect();
    }
  } catch (err) {
    console.error(`Failed: ${redactConnection(err?.message || err)}`);
    process.exitCode = 1;
  }
}
