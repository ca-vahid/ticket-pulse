import { jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Semantic search (8 Dec 2026): migrations 20261208130000_ticket_embeddings_vec
 * (pgvector column + trigger) and 20261208130100_ticket_embeddings_vec_hnsw_index
 * (the HNSW index, recorded for Prisma), and scripts/embed-all-tickets.mjs
 * (batching, resume, dry estimate, sandbox/empty/deleted skips, retry, the vec
 * backfill and the index build). Prisma and OpenAI mocked; invented data only.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '..', 'prisma', 'migrations');
const MIGRATION = fs.readFileSync(path.join(migrationsDir, '20261208130000_ticket_embeddings_vec', 'migration.sql'), 'utf8');
const INDEX_MIGRATION = fs.readFileSync(path.join(migrationsDir, '20261208130100_ticket_embeddings_vec_hnsw_index', 'migration.sql'), 'utf8');
const SCHEMA = fs.readFileSync(path.join(here, '..', 'prisma', 'schema.prisma'), 'utf8');

const script = await import('../scripts/embed-all-tickets.mjs');
const {
  parseArgs, runEmbedAll, runDry, runBackfillVec, runBuildIndex, sendBatch, createPacer, pickDue, drySql,
  estimateTokens, costOf, estimateMinutes, isRetryable, retryDelay, redact, describeTarget,
  PAGE_SQL, WORKSPACES_SQL, VEC_BATCH_SQL, CREATE_INDEX_SQL, DROP_INDEX_SQL, INDEX_NAME, SANDBOX_WORKSPACES, RETRY_DELAYS_MS, DEFAULTS,
} = script;

// CRLF-safe (a Windows checkout with autocrlf has \r before every \n).
const stripComments = (sql) => sql.split(/\r?\n/).map((l) => l.replace(/--.*$/, '')).join('\n').replace(/\s+/g, ' ');
const code = stripComments(MIGRATION);
const indexCode = stripComments(INDEX_MIGRATION);

describe('migration 20261208130000_ticket_embeddings_vec', () => {
  test('adds vec vector(256) with the extension, idempotent, fails fast on locks', () => {
    expect(code).toMatch(/^ ?SET lock_timeout = '2s';/);
    expect(code).toMatch(/CREATE EXTENSION IF NOT EXISTS vector;/);
    expect(code).toMatch(/ALTER TABLE "ticket_embeddings" ADD COLUMN IF NOT EXISTS "vec" vector\(256\);/);
    expect(code).toMatch(/RESET lock_timeout;/);
    expect(code).not.toMatch(/\bDROP\b/i);
    expect(code).not.toMatch(/\bUPDATE ticket_embeddings\b|\bDELETE FROM\b|\bTRUNCATE\b/i);
  });

  test('no index here: the HNSW index is built CONCURRENTLY after the backfill', () => {
    expect(code).not.toMatch(/CREATE INDEX/i);
    expect(MIGRATION).toMatch(/--build-index/);
  });

  test('a BEFORE INSERT / UPDATE OF embedding trigger keeps vec = embedding::vector and never fails a write', () => {
    expect(code).toMatch(/CREATE OR REPLACE TRIGGER ticket_embeddings_vec_sync BEFORE INSERT OR UPDATE OF embedding ON "ticket_embeddings" FOR EACH ROW EXECUTE FUNCTION ticket_embeddings_vec_sync\(\);/);
    const fn = code.slice(code.indexOf('CREATE OR REPLACE FUNCTION'), code.indexOf('$$;') + 3);
    expect(fn).toMatch(/LANGUAGE plpgsql SET search_path FROM CURRENT AS \$\$/);
    expect(fn).toMatch(/NEW\.vec := NEW\.embedding::vector\(256\);/);
    // Invalid input gets vec NULL instead of an error: NULL, not one-dimensional, wrong length, NULL element, NaN, ±Infinity.
    expect(fn).toMatch(/NEW\.embedding IS NULL/);
    expect(fn).toMatch(/array_ndims\(NEW\.embedding\) IS DISTINCT FROM 1/);
    expect(fn).toMatch(/cardinality\(NEW\.embedding\) <> 256/);
    expect(fn).toMatch(/array_position\(NEW\.embedding, NULL\) IS NOT NULL/);
    expect(fn).toMatch(/'NaN'::float8 = ANY \(NEW\.embedding\)/);
    expect(fn).toMatch(/'Infinity'::float8 = ANY/);
    expect(fn).toMatch(/'-Infinity'::float8 = ANY/);
    expect(fn).toMatch(/RETURN NEW;/);
    // No EXCEPTION block (a subtransaction per row would overflow in a 2,000-row batch).
    expect(fn).not.toMatch(/EXCEPTION/);
  });

  test('a server without pgvector skips the column and trigger with a NOTICE (dev databases)', () => {
    expect(code).toMatch(/IF NOT EXISTS \(SELECT 1 FROM pg_available_extensions WHERE name = 'vector'\) THEN RAISE NOTICE/);
  });

  test('header: exact prod steps, the backfill statement, and the rollback in a safe order', () => {
    expect(MIGRATION).toContain('psql "<url>" -1 -v ON_ERROR_STOP=1 -f prisma/migrations/20261208130000_ticket_embeddings_vec/migration.sql');
    expect(MIGRATION).toContain('npx prisma migrate resolve --applied 20261208130000_ticket_embeddings_vec');
    expect(MIGRATION).toContain('node scripts/embed-all-tickets.mjs --prod --backfill-vec');
    expect(MIGRATION).toContain('node scripts/embed-all-tickets.mjs --prod --build-index');
    const rollback = MIGRATION.slice(MIGRATION.indexOf('-- ROLLBACK'));
    const steps = [
      "--   SET lock_timeout = '2s';",
      '--   DROP TRIGGER IF EXISTS ticket_embeddings_vec_sync ON ticket_embeddings;',
      '--   DROP FUNCTION IF EXISTS ticket_embeddings_vec_sync();',
      '--   ALTER TABLE ticket_embeddings DROP COLUMN IF EXISTS vec;',
      '--   DELETE FROM _prisma_migrations WHERE migration_name IN',
    ];
    const at = steps.map((s) => rollback.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(rollback).toContain("('20261208130000_ticket_embeddings_vec', '20261208130100_ticket_embeddings_vec_hnsw_index')");
  });

  test('schema.prisma models vec as an optional Unsupported vector(256) and warns about the SQL-only index', () => {
    const model = SCHEMA.slice(SCHEMA.indexOf('model TicketEmbedding {'), SCHEMA.indexOf('@@map("ticket_embeddings")'));
    expect(model).toMatch(/vec\s+Unsupported\("vector\(256\)"\)\?/);
    expect(SCHEMA).toMatch(/ticket_embeddings_vec_hnsw_idx[\s\S]{0,400}NEVER accept that DROP INDEX/);
  });
});

describe('migration 20261208130100_ticket_embeddings_vec_hnsw_index', () => {
  test('the same index the script builds (name, method, opclass, parameters), IF NOT EXISTS, only where vec exists', () => {
    expect(indexCode).toMatch(/CREATE INDEX IF NOT EXISTS "ticket_embeddings_vec_hnsw_idx" ON "ticket_embeddings" USING hnsw \("vec" vector_cosine_ops\) WITH \(m = 16, ef_construction = 64\);/);
    expect(CREATE_INDEX_SQL).toBe(`CREATE INDEX CONCURRENTLY IF NOT EXISTS ${INDEX_NAME} ON ticket_embeddings USING hnsw (vec vector_cosine_ops) WITH (m = 16, ef_construction = 64)`);
    expect(INDEX_NAME).toBe('ticket_embeddings_vec_hnsw_idx');
    expect(indexCode).toMatch(/a\.attname = 'vec'/);
    expect(INDEX_MIGRATION).toContain('npx prisma migrate resolve --applied 20261208130100_ticket_embeddings_vec_hnsw_index');
    expect(INDEX_MIGRATION).toMatch(/do NOT apply this file to build the index/);
  });

  test('fails fast on locks, and never builds a blocking index on a big table (>10,000 vectors: NOTICE, use the script)', () => {
    expect(indexCode).toMatch(/^ ?SET lock_timeout = '2s';/);
    expect(indexCode).toMatch(/RESET lock_timeout;\s*$/);
    expect(indexCode).toMatch(/c\.relname = 'ticket_embeddings_vec_hnsw_idx'[^;]*\) THEN RETURN;/);
    const guard = indexCode.indexOf('LIMIT 10001) big) > 10000 THEN RAISE NOTICE');
    const build = indexCode.indexOf('CREATE INDEX IF NOT EXISTS');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(build);
    // (Raw text: the NOTICE string itself contains "--build-index", which the comment stripper would eat.)
    expect(INDEX_MIGRATION).toMatch(/embed-all-tickets\.mjs --build-index';\s+RETURN;\s+END IF;/);
  });

  test('no stale migration names anywhere (renamed to 20261208130000 / 20261208130100)', () => {
    const scriptText = fs.readFileSync(path.join(here, '..', 'scripts', 'embed-all-tickets.mjs'), 'utf8');
    const serviceText = fs.readFileSync(path.join(here, '..', 'src', 'services', 'semanticSearchService.js'), 'utf8');
    const embedText = fs.readFileSync(path.join(here, '..', 'src', 'services', 'ticketEmbeddingService.js'), 'utf8');
    for (const text of [MIGRATION, INDEX_MIGRATION, SCHEMA, scriptText, serviceText, embedText]) {
      expect(text).not.toMatch(/2026120812\d{4}_ticket_embeddings/);
    }
  });
});

describe('parseArgs', () => {
  test('defaults and flags', () => {
    expect(parseArgs([])).toMatchObject({ batch: 100, page: 500, tpm: 600_000, pauseMs: 200, dry: false, prod: false, fromId: null, max: null, workspace: null });
    expect(parseArgs(['--dry', '--workspace', '2'])).toMatchObject({ dry: true, workspace: 2 });
    expect(parseArgs(['--workspace', '1', '--from-id', '51234', '--max', '5000', '--batch', '150', '--tpm', '5000000', '--prod']))
      .toMatchObject({ workspace: 1, fromId: 51234, max: 5000, batch: 150, tpm: 5_000_000, prod: true });
    expect(parseArgs(['--backfill-vec', '--from-id', '9000'])).toMatchObject({ backfillVec: true, fromId: 9000 });
  });

  test('refuses sandboxes, a lone --from-id, two modes, huge batches and unknown flags', () => {
    expect(() => parseArgs(['--workspace', '6'])).toThrow(/sandbox/);
    expect(() => parseArgs(['--workspace', '7'])).toThrow(/sandbox/);
    expect(() => parseArgs(['--from-id', '5'])).toThrow(/needs --workspace/);
    expect(() => parseArgs(['--dry', '--build-index'])).toThrow(/Pick one/);
    expect(() => parseArgs(['--batch', '2000'])).toThrow(/above 500/);
    expect(() => parseArgs(['--batch', '0'])).toThrow(/above 0/);
    expect(() => parseArgs(['--nope'])).toThrow(/Unknown argument/);
  });
});

describe('estimates', () => {
  test('tokens ≈ characters / 4; cost at $0.02 per 1M tokens; time = slower of pace and token budget', () => {
    expect(estimateTokens(4001)).toBe(1001);
    expect(costOf(1_000_000)).toBeCloseTo(0.02);
    expect(costOf(45_600_000)).toBeCloseTo(0.912);
    // 114,000 tickets, 45.6M tokens, 100 per request, 1M tokens/min → the budget dominates (45.6 min).
    expect(estimateMinutes({ tickets: 114_000, tokens: 45_600_000, batch: 100, tpm: 1_000_000, pauseMs: 200 })).toBeCloseTo(45.6);
    // A high tier: the request pace dominates (1,140 requests × 1.7 s ≈ 32.3 min).
    expect(estimateMinutes({ tickets: 114_000, tokens: 45_600_000, batch: 100, tpm: 10_000_000, pauseMs: 200 })).toBeCloseTo(32.3, 1);
  });
});

describe('retry helpers', () => {
  test('429, 5xx and connection errors retry; 400/401 do not', () => {
    expect(isRetryable({ status: 429 })).toBe(true);
    expect(isRetryable({ status: 503 })).toBe(true);
    expect(isRetryable({ code: 'ECONNRESET' })).toBe(true);
    expect(isRetryable({ name: 'APIConnectionTimeoutError' })).toBe(true);
    // The app's 10-minute refresh upserting the same new ticket, or a dropped DB connection.
    expect(isRetryable({ code: 'P2002', name: 'PrismaClientKnownRequestError' })).toBe(true);
    expect(isRetryable({ code: 'P1017' })).toBe(true);
    expect(isRetryable({ code: 'P2025' })).toBe(false);
    expect(isRetryable({ status: 400 })).toBe(false);
    expect(isRetryable({ status: 401 })).toBe(false);
    expect(isRetryable(new Error('something else'))).toBe(false);
  });

  test('backoff follows the schedule, or Retry-After when longer (capped at 5 minutes)', () => {
    expect(retryDelay({}, 0)).toBe(RETRY_DELAYS_MS[0]);
    expect(retryDelay({}, 99)).toBe(RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1]);
    expect(retryDelay({ headers: { 'retry-after': '20' } }, 0)).toBe(20_000);
    expect(retryDelay({ headers: { get: () => '1' } }, 1)).toBe(RETRY_DELAYS_MS[1]);
    expect(retryDelay({ headers: { 'retry-after': '9999' } }, 0)).toBe(300_000);
  });

  test('redact hides keys, addresses and hosts', () => {
    const out = redact('401 Incorrect API key provided: sk-proj-abcdefghijklmnop at postgresql://u:p@db.example.azure.com:5432/x, Bearer abc.def');
    expect(out).not.toMatch(/sk-proj|abcdefghijklmnop|db\.example|u:p@|abc\.def/);
    expect(out).toContain('<key>');
  });
});

describe('pickDue', () => {
  const contentOf = (t) => [t.subject, t.descriptionText].filter(Boolean).join('\n').trim();
  const isCurrent = (stored, content) => Boolean(stored && stored.model === 'm' && stored.contentHash === `h:${content}`);
  test('keeps missing, other-model and stale rows; skips text-less and current ones', () => {
    const rows = [
      { id: 9, workspace_id: 1, subject: 'Printer jam', description_text: 'Tray 2', embedding_model: null, embedding_hash: null }, // missing
      { id: 8, workspace_id: 1, subject: 'VPN', description_text: 'drops', embedding_model: 'm', embedding_hash: 'h:VPN\ndrops' }, // current
      { id: 7, workspace_id: 1, subject: 'VPN', description_text: 'drops hourly', embedding_model: 'm', embedding_hash: 'h:VPN\ndrops' }, // stale
      { id: 6, workspace_id: 1, subject: 'Old', description_text: null, embedding_model: 'ada', embedding_hash: 'h:Old' }, // other model
      { id: 5, workspace_id: 1, subject: '  ', description_text: null, embedding_model: null, embedding_hash: null }, // no text
    ];
    const out = pickDue(rows, { contentOf, isCurrent });
    expect(out.due.map((t) => t.id)).toEqual([9, 7, 6]);
    expect(out.due[0]).toEqual({ id: 9, workspaceId: 1, subject: 'Printer jam', descriptionText: 'Tray 2', chars: 'Printer jam\nTray 2'.length });
    expect(out.empty).toBe(1);
    expect(out.current).toBe(1);
  });
});

describe('createPacer', () => {
  test('waits when the next request would pass the tokens-per-minute budget', async () => {
    let t = 0;
    const sleeps = [];
    const pacer = createPacer({ tpm: 1000, now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } });
    await pacer.take(600);
    t = 10_000;
    await pacer.take(300);
    expect(sleeps).toEqual([]);
    await pacer.take(300); // 1,200 > 1,000 within the minute → wait until the first (t=0) ages out
    expect(sleeps).toEqual([50_000]);
    expect(pacer.used()).toBe(600); // the t=10 s request + this one
  });

  test('one request larger than the whole budget still goes (alone)', async () => {
    const pacer = createPacer({ tpm: 100, now: () => 0, sleep: async () => { throw new Error('should not wait'); } });
    await pacer.take(5000);
    expect(pacer.used()).toBe(100);
  });
});

// ---------- the embed run ----------

const contentOf = (t) => [t.subject, t.descriptionText].filter(Boolean).join('\n').trim().slice(0, 6000);
const isCurrent = (stored, content) => Boolean(stored && stored.model === 'text-embedding-3-small' && stored.contentHash === `h:${content}`);

/** A fake database: tickets per workspace; PAGE_SQL answered like Postgres would. */
function fakePrisma({ workspaces, tickets }) {
  return {
    $queryRawUnsafe: jest.fn(async (sql, ...args) => {
      if (sql === WORKSPACES_SQL) return workspaces.filter((w) => !SANDBOX_WORKSPACES.includes(w.id));
      if (sql === PAGE_SQL) {
        const [ws, below, limit] = args;
        return tickets
          .filter((t) => t.workspace_id === ws && t.id < below && !['Deleted', 'Spam'].includes(t.status))
          .sort((a, b) => b.id - a.id)
          .slice(0, limit);
      }
      throw new Error(`unexpected SQL: ${sql.slice(0, 60)}`);
    }),
  };
}
const t = (id, ws, extra = {}) => ({ id, workspace_id: ws, subject: `Invented ticket ${id}`, description_text: 'Something broke', status: 'Open', embedding_model: null, embedding_hash: null, ...extra });
const quiet = () => {};
const noSleep = async () => {};

describe('runEmbedAll', () => {
  test('per workspace, newest first, ~batch tickets per request; skips sandboxes, Deleted/Spam, text-less and current tickets', async () => {
    const tickets = [
      ...Array.from({ length: 7 }, (_, i) => t(100 + i, 1)),
      t(200, 1, { status: 'Deleted' }),
      t(201, 1, { status: 'Spam' }),
      t(202, 1, { subject: '', description_text: null }),
      t(203, 1, { embedding_model: 'text-embedding-3-small', embedding_hash: 'h:Invented ticket 203\nSomething broke' }),
      t(300, 2), t(301, 2),
      t(600, 6), t(700, 7),
    ];
    const prisma = fakePrisma({ workspaces: [{ id: 1, name: 'IT' }, { id: 2, name: 'AP' }, { id: 6, name: 'Sandbox' }, { id: 7, name: 'Sandbox 2' }], tickets });
    const embedBatch = jest.fn(async (batch) => ({ embedded: batch.length, tokens: batch.length * 10 }));
    const out = await runEmbedAll({ prisma, embedBatch, contentOf, isCurrent, batch: 3, page: 4, pauseMs: 0, log: quiet, sleep: noSleep });
    const sent = embedBatch.mock.calls.map((c) => c[0].map((x) => x.id));
    expect(sent).toEqual([[106, 105, 104], [103, 102, 101], [100], [301, 300]]);
    expect(out.embedded).toBe(9);
    expect(out.tokens).toBe(90);
    expect(out.reason).toBe('done');
    expect(out.workspaces.map((w) => w.workspaceId)).toEqual([1, 2]);
    expect(out.workspaces[0]).toMatchObject({ embedded: 7, empty: 1, current: 1 });
    // Workspace ids in the page query: never a sandbox.
    const wsAsked = prisma.$queryRawUnsafe.mock.calls.filter((c) => c[0] === PAGE_SQL).map((c) => c[1]);
    expect(new Set(wsAsked)).toEqual(new Set([1, 2]));
    // The page SQL itself keeps Deleted/Spam out and walks ids downwards.
    expect(PAGE_SQL).toMatch(/t\.status NOT IN \('Deleted', 'Spam'\)/);
    expect(PAGE_SQL).toMatch(/t\.id < \$2/);
    expect(PAGE_SQL).toMatch(/ORDER BY t\.id DESC/);
    expect(WORKSPACES_SQL).toMatch(/id NOT IN \(6, 7, 8, 9\)/);
  });

  test('resume: --workspace + --from-id starts below that id; progress lines print the resume point', async () => {
    const prisma = fakePrisma({ workspaces: [{ id: 1, name: 'IT' }, { id: 2, name: 'AP' }], tickets: [t(10, 1), t(11, 1), t(12, 1), t(13, 1), t(50, 2)] });
    const embedBatch = jest.fn(async (batch) => ({ embedded: batch.length, tokens: 1 }));
    const lines = [];
    await runEmbedAll({ prisma, embedBatch, contentOf, isCurrent, workspace: 1, fromId: 12, batch: 1, pauseMs: 0, log: (l) => lines.push(l), sleep: noSleep });
    expect(embedBatch.mock.calls.map((c) => c[0][0].id)).toEqual([11, 10]); // ws 2 not touched
    expect(lines.some((l) => l.includes('resume with --workspace 1 --from-id 11'))).toBe(true);
    expect(lines.some((l) => l.includes('resume with --workspace 1 --from-id 10'))).toBe(true);
  });

  test('--max stops after that many embedded tickets, with the resume point', async () => {
    const prisma = fakePrisma({ workspaces: [{ id: 1, name: 'IT' }], tickets: Array.from({ length: 10 }, (_, i) => t(i + 1, 1)) });
    const embedBatch = jest.fn(async (batch) => ({ embedded: batch.length, tokens: 1 }));
    const out = await runEmbedAll({ prisma, embedBatch, contentOf, isCurrent, max: 4, batch: 3, pauseMs: 0, log: quiet, sleep: noSleep });
    expect(embedBatch.mock.calls.map((c) => c[0].map((x) => x.id))).toEqual([[10, 9, 8], [7]]);
    expect(out).toMatchObject({ embedded: 4, reason: 'max', resume: { workspace: 1, fromId: 7 } });
  });

  test('429 / 5xx are retried with backoff (Retry-After honoured), then it carries on', async () => {
    const prisma = fakePrisma({ workspaces: [{ id: 1, name: 'IT' }], tickets: [t(1, 1), t(2, 1)] });
    const embedBatch = jest.fn()
      .mockRejectedValueOnce(Object.assign(new Error('Rate limit reached'), { status: 429, headers: { 'retry-after': '7' } }))
      .mockRejectedValueOnce(Object.assign(new Error('Bad gateway'), { status: 502 }))
      .mockResolvedValue({ embedded: 2, tokens: 20 });
    const sleeps = [];
    const out = await runEmbedAll({ prisma, embedBatch, contentOf, isCurrent, pauseMs: 0, log: quiet, sleep: async (ms) => { sleeps.push(ms); } });
    expect(embedBatch).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([7_000, RETRY_DELAYS_MS[1]]);
    expect(out.embedded).toBe(2);
  });

  test('retries run out → stops with an error naming the resume point (nothing in that workspace done yet)', async () => {
    const prisma = fakePrisma({ workspaces: [{ id: 3, name: 'H&S' }], tickets: [t(1, 3)] });
    const embedBatch = jest.fn().mockRejectedValue(Object.assign(new Error('Service unavailable'), { status: 503 }));
    await expect(runEmbedAll({ prisma, embedBatch, contentOf, isCurrent, pauseMs: 0, log: quiet, sleep: noSleep }))
      .rejects.toMatchObject({ message: expect.stringMatching(/resume with --workspace 3$/), resume: { workspace: 3, fromId: null } });
    expect(embedBatch).toHaveBeenCalledTimes(RETRY_DELAYS_MS.length + 1);
  });

  test('a non-retryable error (bad key) stops at once, after the last good batch', async () => {
    const prisma = fakePrisma({ workspaces: [{ id: 1, name: 'IT' }], tickets: [t(5, 1), t(4, 1), t(3, 1)] });
    const embedBatch = jest.fn()
      .mockResolvedValueOnce({ embedded: 1, tokens: 1 })
      .mockRejectedValue(Object.assign(new Error('Incorrect API key provided: sk-abcdefghijkl'), { status: 401 }));
    const err = await runEmbedAll({ prisma, embedBatch, contentOf, isCurrent, batch: 1, pauseMs: 0, log: quiet, sleep: noSleep }).catch((e) => e);
    expect(err.message).toMatch(/resume with --workspace 1 --from-id 5$/);
    expect(err.message).not.toMatch(/sk-abcdefghijkl/);
    expect(embedBatch).toHaveBeenCalledTimes(2);
  });

  test('a batch the API refuses (400) goes one by one; the refused ticket is skipped, the rest embedded', async () => {
    const tooLong = Object.assign(new Error('maximum context length is 8192 tokens'), { status: 400 });
    const embedBatch = jest.fn(async (batch) => {
      if (batch.some((x) => x.id === 2)) throw tooLong;
      return { embedded: batch.length, tokens: batch.length };
    });
    const pacer = createPacer({ tpm: 1e9 });
    const lines = [];
    const out = await sendBatch([{ id: 1, chars: 4 }, { id: 2, chars: 4 }, { id: 3, chars: 4 }], { embedBatch, pacer, sleep: noSleep, log: (l) => lines.push(l) });
    expect(out).toMatchObject({ embedded: 2, refused: [2] });
    expect(lines.join('\n')).toMatch(/skipped ticket\(s\) the API refused: 2/);
  });

  test('a 400 for every ticket means the request is wrong: the run stops', async () => {
    const embedBatch = jest.fn().mockRejectedValue(Object.assign(new Error('invalid model'), { status: 400 }));
    await expect(sendBatch([{ id: 1, chars: 4 }, { id: 2, chars: 4 }], { embedBatch, pacer: createPacer({ tpm: 1e9 }), sleep: noSleep, log: quiet }))
      .rejects.toThrow(/invalid model/);
  });

  test('a ticket deleted mid-run (P2003, skipped by embedTicketBatch) is counted, not fatal', async () => {
    const prisma = fakePrisma({ workspaces: [{ id: 1, name: 'IT' }], tickets: [t(2, 1), t(1, 1)] });
    const embedBatch = jest.fn(async () => ({ embedded: 1, skippedGone: 1, tokens: 2 }));
    const lines = [];
    const out = await runEmbedAll({ prisma, embedBatch, contentOf, isCurrent, pauseMs: 0, log: (l) => lines.push(l), sleep: noSleep });
    expect(out).toMatchObject({ embedded: 1, reason: 'done' });
    expect(out.workspaces[0].gone).toBe(1);
    expect(lines.join('\n')).toMatch(/1 deleted mid-run/);
  });

  test('refuses a sandbox workspace outright', async () => {
    await expect(runEmbedAll({ prisma: fakePrisma({ workspaces: [], tickets: [] }), embedBatch: jest.fn(), contentOf, isCurrent, workspace: 7, log: quiet }))
      .rejects.toThrow(/sandbox/);
  });
});

describe('runDry', () => {
  test('counts per workspace, tokens from characters, cost and time; nothing embedded', async () => {
    const prisma = {
      $queryRawUnsafe: jest.fn(async (sql) => {
        if (sql === WORKSPACES_SQL) return [{ id: 1, name: 'IT' }, { id: 2, name: 'Accounting' }];
        return [
          { workspace_id: 1, with_text: 90_000n, missing: 80_000n, missing_chars: 160_000_000n },
          { workspace_id: 2, with_text: 40_000n, missing: 30_000n, missing_chars: 40_000_000n },
        ];
      }),
    };
    const lines = [];
    const out = await runDry({ prisma, model: 'text-embedding-3-small', log: (l) => lines.push(l) });
    expect(out.missing).toBe(110_000);
    expect(out.tokens).toBe(50_000_000);
    expect(out.cost).toBeCloseTo(1.0);
    expect(out.minutes).toBeCloseTo(83.3, 1); // 50M tokens at the default 600k tokens/min
    const [drySqlText, model] = prisma.$queryRawUnsafe.mock.calls[1];
    expect(model).toBe('text-embedding-3-small');
    expect(drySqlText).toMatch(/t\.workspace_id IN \(1, 2\)/);
    expect(drySqlText).toMatch(/t\.status NOT IN \('Deleted', 'Spam'\)/);
    expect(drySqlText).toMatch(/t\.subject ~ '\\S' OR t\.description_text ~ '\\S'/);
    expect(drySqlText).toMatch(/least\(.*, 6000\)/);
    expect(lines.join('\n')).toMatch(/DRY-RUN — nothing embedded or written/);
    expect(lines.join('\n')).toMatch(/TOTAL: 110,000 ticket\(s\) to embed, ~50,000,000 tokens/);
  });

  test('drySql only ever inlines whole numbers', () => {
    expect(drySql(['1', 2])).toMatch(/IN \(1, 2\)/);
  });
});

describe('runBackfillVec', () => {
  test('walks id ranges, one short transaction each, via the trigger (SET embedding = embedding WHERE vec IS NULL)', async () => {
    const ranges = [[0, 2000], [2000, 3500]];
    let call = 0;
    const prisma = {
      $queryRawUnsafe: jest.fn(async (sql) => {
        if (/pg_attribute/.test(sql)) return [{ ok: 1 }];
        if (/count\(vec\)/.test(sql)) return [{ total: 3500n, with_vec: 0n, missing_vec: 3500n }];
        const r = ranges[call]; call += 1;
        return [{ hi: r ? r[1] : null }];
      }),
      $executeRawUnsafe: jest.fn((sql, ...args) => ({ sql, args })),
      $transaction: jest.fn(async (ops) => [0, 0, ops[2].args[1] - ops[2].args[0]]),
    };
    const out = await runBackfillVec({ prisma, vecBatch: 2000, pauseMs: 0, log: quiet, sleep: noSleep });
    expect(out).toMatchObject({ updated: 3500, batches: 2, lastId: 3500, reason: 'done' });
    const batches = prisma.$transaction.mock.calls.map(([ops]) => ops);
    expect(batches[0][0].sql).toMatch(/SET LOCAL statement_timeout/);
    expect(batches[0][1].sql).toMatch(/SET LOCAL lock_timeout/);
    expect(batches[0][2]).toEqual({ sql: VEC_BATCH_SQL, args: [0, 2000] });
    expect(batches[1][2].args).toEqual([2000, 3500]);
    expect(VEC_BATCH_SQL).toMatch(/SET embedding = embedding\s+WHERE id > \$1 AND id <= \$2 AND vec IS NULL AND embedding IS NOT NULL/);
  });

  test('refuses before the migration (no vec column)', async () => {
    const prisma = { $queryRawUnsafe: jest.fn(async () => []) };
    await expect(runBackfillVec({ prisma, log: quiet })).rejects.toThrow(/apply migration 20261208130000/);
  });
});

describe('runBuildIndex', () => {
  test('drops an INVALID leftover, builds CONCURRENTLY with session settings, ANALYZE, RESET', async () => {
    const states = [[{ valid: false }], [{ valid: true }]];
    const prisma = {
      $queryRawUnsafe: jest.fn(async (sql) => (/pg_attribute/.test(sql) ? [{ ok: 1 }] : states.shift() || [{ valid: true }])),
      $executeRawUnsafe: jest.fn(async () => 0),
    };
    const out = await runBuildIndex({ prisma, log: quiet, sleep: noSleep });
    expect(out).toEqual({ built: true, valid: true });
    const sqls = prisma.$executeRawUnsafe.mock.calls.map((c) => c[0]);
    expect(sqls).toEqual([
      "SET lock_timeout = '60s'",
      'SET statement_timeout = 0',
      "SET maintenance_work_mem = '512MB'",
      DROP_INDEX_SQL,
      CREATE_INDEX_SQL,
      'RESET ALL',
      'ANALYZE ticket_embeddings',
    ]);
  });

  test('a valid index is left alone (ANALYZE only)', async () => {
    const prisma = {
      $queryRawUnsafe: jest.fn(async (sql) => (/pg_attribute/.test(sql) ? [{ ok: 1 }] : [{ valid: true }])),
      $executeRawUnsafe: jest.fn(async () => 0),
    };
    expect(await runBuildIndex({ prisma, log: quiet })).toEqual({ built: false, valid: true });
    expect(prisma.$executeRawUnsafe.mock.calls.map((c) => c[0])).toEqual(['ANALYZE ticket_embeddings']);
  });
});

test('describeTarget names the database in words, never its address', () => {
  const prod = 'postgresql://admin:secret@prod-db.postgres.database.azure.com:5432/tp';
  expect(describeTarget({ url: `${prod}?connection_limit=1`, source: 'scripts/.env.prod', prodUrl: prod })).toBe('PRODUCTION database (scripts/.env.prod)');
  expect(describeTarget({ url: 'postgresql://u:p@localhost:5432/tp', source: 'backend/.env' })).toBe('a local database (backend/.env)');
  expect(DEFAULTS.batch).toBe(100);
});
