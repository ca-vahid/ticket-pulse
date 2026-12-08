import { jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Perf Phase 3G (7 Dec 2026): migrations 20261207120000_thread_search_index
 * (table + trigger) and 20261207120100_thread_search_tsv_index (the GIN index,
 * recorded for Prisma), and scripts/backfill-thread-search.mjs (batches by id,
 * resume, dry, verify incl. orphans, adaptive pause, --refresh, --build-index).
 * Prisma mocked; invented data only.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '..', 'prisma', 'migrations');
// LF always: a Windows checkout (core.autocrlf) has CRLF, which the comment stripper below would not see.
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const MIGRATION = read(path.join(migrationsDir, '20261207120000_thread_search_index', 'migration.sql'));
const INDEX_MIGRATION = read(path.join(migrationsDir, '20261207120100_thread_search_tsv_index', 'migration.sql'));
const SCHEMA = read(path.join(here, '..', 'prisma', 'schema.prisma'));

const {
  runBackfill, runDry, runVerify, runBuildIndex, parseArgs, pauseAfter, batchInsertSql, ORPHAN_DELETE_SQL, UPPER_BOUND_SQL,
  VERIFY_CHUNK_SQL, INDEX_STATE_SQL, CREATE_INDEX_SQL, DROP_INDEX_SQL, PRIVACY_SQL, TSV_SQL, DEFAULTS, describeTarget, redactConnection,
} = await import('../scripts/backfill-thread-search.mjs');

// SQL without comments, whitespace collapsed — assertions read the statements, not the prose.
const stripComments = (sql) => sql.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n').replace(/\s+/g, ' ');
const code = stripComments(MIGRATION);

describe('migration 20261207120000_thread_search_index', () => {
  test('the table mirrors ticket_thread_entries column types, keyed by entry with a cascading FK', () => {
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS "ticket_thread_search" \(/);
    expect(code).toMatch(/"entry_id" INTEGER NOT NULL/);
    expect(code).toMatch(/"ticket_id" INTEGER NOT NULL/);
    expect(code).toMatch(/"workspace_id" INTEGER NOT NULL/);
    expect(code).toMatch(/"occurred_at" TIMESTAMP\(3\) NOT NULL/); // same as ticket_thread_entries.occurred_at
    expect(code).toMatch(/"is_private" BOOLEAN NOT NULL/);
    expect(code).toMatch(/"tsv" tsvector NOT NULL/);
    expect(code).toMatch(/PRIMARY KEY \("entry_id"\)/);
    expect(code).toMatch(/FOREIGN KEY \("entry_id"\) REFERENCES "ticket_thread_entries"\("id"\) ON DELETE CASCADE/);
  });

  test('no indexes at all: the GIN index is built CONCURRENTLY after the backfill; no btrees the query does not use', () => {
    expect(code).not.toMatch(/CREATE INDEX/i);
    expect(MIGRATION).toMatch(/--build-index/);
  });

  test('additive, idempotent, one transaction, fails fast on locks (2 s)', () => {
    expect(code).not.toMatch(/ALTER TABLE/i);
    expect(code).not.toMatch(/\bDROP\b/i);
    expect(code).not.toMatch(/\bTRUNCATE\b|\bDELETE FROM ticket_thread_entries\b|\bUPDATE ticket_thread_entries\b/i);
    expect(code).toMatch(/^ ?SET lock_timeout = '2s';/);
    expect(code).not.toMatch(/5s/);
    expect(code).toMatch(/CREATE OR REPLACE FUNCTION ticket_thread_search_sync\(\)/);
    expect(code.match(/CREATE OR REPLACE TRIGGER/g)).toHaveLength(2);
    expect(MIGRATION).toContain('psql "<url>" -1 -v ON_ERROR_STOP=1 -f prisma/migrations/20261207120000_thread_search_index/migration.sql');
    expect(MIGRATION).toContain('npx prisma migrate resolve --applied 20261207120000_thread_search_index');
  });

  test('the rollback (comments only): lock_timeout first, triggers BEFORE function BEFORE table, then the _prisma_migrations rows', () => {
    const rollback = MIGRATION.slice(MIGRATION.indexOf('-- ROLLBACK'));
    expect(rollback).toMatch(/THE ORDER IS MANDATORY/);
    expect(rollback).toMatch(/Dropping only the table[\s\S]*EVERY thread-entry INSERT fails/);
    expect(rollback).toMatch(/re-run/);
    const steps = [
      "--   SET lock_timeout = '2s';",
      '--   DROP TRIGGER IF EXISTS ticket_thread_search_ins ON ticket_thread_entries;',
      '--   DROP TRIGGER IF EXISTS ticket_thread_search_upd ON ticket_thread_entries;',
      '--   DROP FUNCTION IF EXISTS ticket_thread_search_sync();',
      '--   DROP TABLE IF EXISTS ticket_thread_search;',
      '--   DELETE FROM _prisma_migrations WHERE migration_name IN',
    ];
    const at = steps.map((s) => rollback.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(rollback).toContain("('20261207120000_thread_search_index', '20261207120100_thread_search_tsv_index')");
  });

  test('the trigger function: privacy rule, 100,000-character cut, no row for unsearchable bodies, upsert', () => {
    const fn = code.slice(code.indexOf('CREATE OR REPLACE FUNCTION'), code.indexOf('$$;') + 3);
    expect(fn).toMatch(/LANGUAGE plpgsql/);
    expect(fn).toMatch(/v_tsv := to_tsvector\('english', coalesce\(left\(NEW\.body_text, 100000\), ''\)\);/);
    expect(fn).toMatch(/IF length\(v_tsv\) = 0 THEN IF TG_OP = 'UPDATE' THEN DELETE FROM ticket_thread_search WHERE entry_id = NEW\.id; END IF; RETURN NULL; END IF;/);
    expect(fn).toMatch(/coalesce\(NEW\.is_private, false\) OR lower\(coalesce\(NEW\.visibility, ''\)\) = 'private'/);
    expect(fn).toMatch(/INSERT INTO ticket_thread_search \(entry_id, ticket_id, workspace_id, occurred_at, is_private, tsv\)/);
    expect(fn).toMatch(/VALUES \( NEW\.id, NEW\.ticket_id, NEW\.workspace_id, NEW\.occurred_at,/);
    expect(fn).toMatch(/ON CONFLICT \(entry_id\) DO UPDATE SET ticket_id = EXCLUDED\.ticket_id, workspace_id = EXCLUDED\.workspace_id, occurred_at = EXCLUDED\.occurred_at, is_private = EXCLUDED\.is_private, tsv = EXCLUDED\.tsv;/);
    expect(fn).toMatch(/RETURN NULL; END; \$\$;$/);
  });

  test('triggers: AFTER INSERT, and AFTER UPDATE OF the six copied columns only when one really changed', () => {
    expect(code).toMatch(/CREATE OR REPLACE TRIGGER ticket_thread_search_ins AFTER INSERT ON ticket_thread_entries FOR EACH ROW EXECUTE FUNCTION ticket_thread_search_sync\(\);/);
    const upd = code.slice(code.indexOf('CREATE OR REPLACE TRIGGER ticket_thread_search_upd'));
    expect(upd).toMatch(/^CREATE OR REPLACE TRIGGER ticket_thread_search_upd AFTER UPDATE OF body_text, is_private, visibility, occurred_at, ticket_id, workspace_id ON ticket_thread_entries FOR EACH ROW WHEN \(/);
    for (const col of ['body_text', 'is_private', 'visibility', 'occurred_at', 'ticket_id', 'workspace_id']) {
      expect(upd).toContain(`OLD.${col} IS DISTINCT FROM NEW.${col}`);
    }
    expect(upd).toMatch(/\) EXECUTE FUNCTION ticket_thread_search_sync\(\);/);
    // Deletes ride the FK cascade: no DELETE trigger.
    expect(code).not.toMatch(/AFTER DELETE|BEFORE DELETE/);
  });

  test('the backfill computes rows exactly like the trigger', () => {
    const fn = code.slice(code.indexOf('CREATE OR REPLACE FUNCTION'), code.indexOf('$$;'));
    expect(fn).toContain(PRIVACY_SQL.replace(/\be\./g, 'NEW.'));
    expect(fn).toContain(TSV_SQL.replace(/\be\./g, 'NEW.'));
  });
});

describe('migration 20261207120100_thread_search_tsv_index + schema.prisma', () => {
  test('records the GIN index with the same name and definition --build-index creates (a no-op after it)', () => {
    const idx = stripComments(INDEX_MIGRATION).trim();
    expect(idx).toBe('CREATE INDEX IF NOT EXISTS "ticket_thread_search_tsv_idx" ON "ticket_thread_search" USING GIN ("tsv");');
    expect(CREATE_INDEX_SQL).toBe('CREATE INDEX CONCURRENTLY IF NOT EXISTS ticket_thread_search_tsv_idx ON ticket_thread_search USING gin (tsv)');
    expect(INDEX_MIGRATION).toContain('npx prisma migrate resolve --applied 20261207120100_thread_search_tsv_index');
  });

  test('schema.prisma models the table and only the GIN index (so migrate diff proposes neither a drop nor a create)', () => {
    const model = SCHEMA.slice(SCHEMA.indexOf('model TicketThreadSearch {'), SCHEMA.indexOf('@@map("ticket_thread_search")'));
    expect(model).toMatch(/entryId\s+Int\s+@id @map\("entry_id"\)/);
    expect(model).toMatch(/onDelete: Cascade/);
    expect(model).toMatch(/tsv\s+Unsupported\("tsvector"\)/);
    expect(model).toMatch(/@@index\(\[tsv\], map: "ticket_thread_search_tsv_idx", type: Gin\)/);
    expect(model.match(/@@index/g)).toHaveLength(1);
  });
});

/**
 * A mocked Prisma over an in-memory list of entry ids. `bodyless` ids have no
 * searchable words; `existing` ids already have a row (an existing row on a
 * bodyless id is an orphan).
 */
function fakePrisma({ ids, bodyless = new Set(), existing = new Set(), failures = [], batchMs = 0, clock = null } = {}) {
  const sorted = [...ids].sort((a, b) => a - b);
  const written = new Set(existing);
  const failQueue = [...failures];
  const prisma = {
    batches: [],
    $queryRawUnsafe: jest.fn(async (sql, a, b) => {
      if (sql === UPPER_BOUND_SQL) {
        const next = sorted.filter((id) => id > a).slice(0, b);
        return [{ hi: next.length ? next[next.length - 1] : null }];
      }
      if (/SELECT max\(id\) AS max_id/.test(sql)) return [{ max_id: sorted.length ? sorted[sorted.length - 1] : null }];
      if (/AS to_walk/.test(sql)) return [{ to_walk: BigInt(sorted.filter((id) => id > a).length), max_id: sorted[sorted.length - 1], search_rows: BigInt(written.size) }];
      if (sql === VERIFY_CHUNK_SQL) {
        const byWs = new Map();
        for (const id of sorted.filter((x) => x > a && x <= b)) {
          const ws = id % 2 ? 1 : 2;
          const acc = byWs.get(ws) || { workspace_id: ws, with_text: 0n, indexed: 0n, missing: 0n, orphans: 0n, mismatched: 0n };
          const searchable = !bodyless.has(id);
          if (searchable) acc.with_text += 1n;
          if (written.has(id)) acc.indexed += 1n;
          if (searchable && !written.has(id)) acc.missing += 1n;
          if (!searchable && written.has(id)) acc.orphans += 1n;
          byWs.set(ws, acc);
        }
        return [...byWs.values()];
      }
      throw new Error(`unexpected query ${sql.slice(0, 40)}`);
    }),
    $executeRawUnsafe: jest.fn(async (sql, lo, hi) => {
      if (/^SET LOCAL/.test(sql)) return 0;
      if (failQueue.length) throw failQueue.shift();
      if (sql === ORPHAN_DELETE_SQL) {
        let n = 0;
        for (const id of [...written]) if (id > lo && id <= hi && bodyless.has(id)) { written.delete(id); n += 1; }
        return n;
      }
      prisma.batches.push([lo, hi]);
      if (clock) clock.t += batchMs;
      const refresh = /DO UPDATE/.test(sql);
      let n = 0;
      for (const id of sorted) {
        if (id > lo && id <= hi && !bodyless.has(id) && (refresh || !written.has(id))) { written.add(id); n += 1; }
      }
      return n;
    }),
    $transaction: jest.fn(async (ops) => Promise.all(ops)),
  };
  prisma.written = written;
  return prisma;
}

const quiet = { log: () => {}, sleep: async () => {} };
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

describe('backfill', () => {
  test('walks ids ascending in batches of N, one transaction each with statement + lock timeouts', async () => {
    const prisma = fakePrisma({ ids: range(1, 25), bodyless: new Set([4, 9]) });
    const sleeps = [];
    const out = await runBackfill({ prisma, batch: 10, sleepMs: 300, timeoutMs: 30_000, log: () => {}, sleep: async (ms) => { sleeps.push(ms); }, now: () => 0 });
    expect(prisma.batches).toEqual([[0, 10], [10, 20], [20, 25]]);
    expect(out).toMatchObject({ batches: 3, written: 23, lastId: 25, maxId: 25, reason: 'done' });
    expect(sleeps).toEqual([300, 300, 300]);
    expect(prisma.$transaction).toHaveBeenCalledTimes(3);
    const ops = prisma.$executeRawUnsafe.mock.calls.slice(0, 3).map((c) => c[0]);
    expect(ops[0]).toBe('SET LOCAL statement_timeout = 30000');
    expect(ops[1]).toBe("SET LOCAL lock_timeout = '5s'");
    expect(ops[2]).toBe(batchInsertSql());
    // No orphan delete outside --refresh.
    expect(prisma.$executeRawUnsafe.mock.calls.some((c) => c[0] === ORPHAN_DELETE_SQL)).toBe(false);
  });

  test('adaptive pause: max(--sleep-ms, the batch duration); --sleep-ms 0 means no pause', async () => {
    expect(pauseAfter(300, 40)).toBe(300);
    expect(pauseAfter(300, 1250)).toBe(1250);
    expect(pauseAfter(0, 1250)).toBe(0);
    const clock = { t: 0 };
    const prisma = fakePrisma({ ids: range(1, 20), batchMs: 900, clock });
    const sleeps = [];
    await runBackfill({ prisma, batch: 10, sleepMs: 300, log: () => {}, sleep: async (ms) => { sleeps.push(ms); clock.t += ms; }, now: () => clock.t });
    expect(sleeps).toEqual([900, 900]);
  });

  test('ids with gaps: each batch still covers exactly N existing entries', async () => {
    const prisma = fakePrisma({ ids: [3, 50, 51, 400, 9000, 9001, 9002] });
    await runBackfill({ prisma, batch: 3, ...quiet });
    expect(prisma.batches).toEqual([[0, 51], [51, 9001], [9001, 9002]]);
  });

  test('resume: --from-id skips everything up to and including that id; re-running writes nothing new', async () => {
    const prisma = fakePrisma({ ids: range(1, 30) });
    const out = await runBackfill({ prisma, batch: 10, fromId: 12, ...quiet });
    expect(prisma.batches[0]).toEqual([12, 22]);
    expect(out.written).toBe(18);
    expect([...prisma.written].some((id) => id <= 12)).toBe(false);
    const again = await runBackfill({ prisma, batch: 10, fromId: 12, ...quiet });
    expect(again.written).toBe(0); // DO NOTHING: rows the trigger or an earlier run wrote are left alone
  });

  test('--max-batches stops early and says where to resume', async () => {
    const prisma = fakePrisma({ ids: range(1, 100) });
    const lines = [];
    const out = await runBackfill({ prisma, batch: 10, maxBatches: 2, log: (l) => lines.push(l), sleep: async () => {} });
    expect(out).toMatchObject({ batches: 2, lastId: 20, reason: 'max-batches' });
    expect(lines.join('\n')).toContain('Resume with --from-id 20');
    expect(lines.join('\n')).toContain('resume with --from-id 10');
  });

  test('Ctrl+C (shouldStop) ends between batches, never inside one', async () => {
    const prisma = fakePrisma({ ids: range(1, 100) });
    let calls = 0;
    const out = await runBackfill({ prisma, batch: 10, shouldStop: () => { calls += 1; return calls > 3; }, ...quiet });
    expect(out).toMatchObject({ batches: 3, lastId: 30, reason: 'stopped' });
  });

  test('a failed batch is retried on the same range; three failures stop with the resume id', async () => {
    const prisma = fakePrisma({ ids: range(1, 20), failures: [new Error('insert or update on table "ticket_thread_search" violates foreign key constraint')] });
    const sleeps = [];
    const out = await runBackfill({ prisma, batch: 10, sleepMs: 0, log: () => {}, sleep: async (ms) => { sleeps.push(ms); } });
    expect(out.written).toBe(20);
    expect(prisma.batches).toEqual([[0, 10], [10, 20]]);
    expect(sleeps).toEqual([2000]);

    const failing = fakePrisma({ ids: range(1, 20), failures: [1, 2, 3].map(() => new Error('canceling statement due to statement timeout')) });
    await expect(runBackfill({ prisma: failing, batch: 10, ...quiet })).rejects.toMatchObject({
      message: expect.stringContaining('resume with --from-id 0'),
      resumeFromId: 0,
    });
  });

  test('--refresh overwrites (DO UPDATE) and deletes orphans in the same transaction; the default leaves rows alone', async () => {
    expect(batchInsertSql()).toMatch(/ON CONFLICT \(entry_id\) DO NOTHING$/);
    expect(batchInsertSql({ refresh: true })).toMatch(/ON CONFLICT \(entry_id\) DO UPDATE SET\s+ticket_id = EXCLUDED\.ticket_id,\s+workspace_id = EXCLUDED\.workspace_id,\s+occurred_at = EXCLUDED\.occurred_at,\s+is_private = EXCLUDED\.is_private,\s+tsv = EXCLUDED\.tsv$/);
    // ids 4 and 5 lost their searchable text while the trigger was off: orphans.
    const prisma = fakePrisma({ ids: range(1, 10), existing: new Set([1, 2, 3, 4, 5]), bodyless: new Set([4, 5]) });
    const plain = await runBackfill({ prisma, batch: 10, ...quiet });
    expect(plain).toMatchObject({ written: 5, deleted: 0 });
    expect(prisma.written.has(4)).toBe(true);
    const refreshed = await runBackfill({ prisma, batch: 10, refresh: true, ...quiet });
    expect(refreshed).toMatchObject({ written: 8, deleted: 2 });
    expect(prisma.written.has(4) || prisma.written.has(5)).toBe(false);
    const tx = prisma.$transaction.mock.calls[prisma.$transaction.mock.calls.length - 1][0];
    expect(tx).toHaveLength(4);
    expect(ORPHAN_DELETE_SQL).toMatch(/DELETE FROM ticket_thread_search s\s+USING ticket_thread_entries e\s+WHERE s\.entry_id = e\.id AND e\.id > \$1 AND e\.id <= \$2\s+AND length\(to_tsvector\('english', coalesce\(left\(e\.body_text, 100000\), ''\)\)\) = 0/);
  });

  test('the batch SQL reads an id range, parses each body once, and skips bodies with no searchable words', () => {
    const sql = batchInsertSql();
    expect(sql).toMatch(/^WITH b AS MATERIALIZED \(/);
    expect(sql).toMatch(/WHERE e\.id > \$1 AND e\.id <= \$2/);
    expect(sql).toMatch(/e\.body_text IS NOT NULL AND e\.body_text <> ''/);
    expect(sql).toMatch(/WHERE length\(b\.tsv\) > 0/);
    expect(sql.match(/to_tsvector/g)).toHaveLength(1);
    expect(sql).toContain(`${PRIVACY_SQL} AS is_private`);
    expect(UPPER_BOUND_SQL).toMatch(/WHERE id > \$1 ORDER BY id LIMIT \$2/);
  });
});

describe('dry run', () => {
  test('counts only: nothing written, batches planned', async () => {
    const prisma = fakePrisma({ ids: range(1, 4500), existing: new Set([1, 2]) });
    const lines = [];
    const out = await runDry({ prisma, batch: 2000, sleepMs: 300, fromId: 500, log: (l) => lines.push(l) });
    expect(out).toEqual({ toWalk: 4000, maxId: 4500, searchRows: 2, batches: 2 });
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('DRY-RUN');
  });
});

describe('verify', () => {
  test('adds up per workspace across chunks; complete only when nothing is missing', async () => {
    const prisma = fakePrisma({ ids: range(1, 30), bodyless: new Set([2, 7]) });
    await runBackfill({ prisma, batch: 10, maxBatches: 2, ...quiet }); // ids 21..30 not yet done
    const lines = [];
    const partial = await runVerify({ prisma, chunk: 12, sleepMs: 0, log: (l) => lines.push(l), sleep: async () => {} });
    expect(partial.chunks).toBe(3);
    expect(partial.complete).toBe(false);
    expect(partial.workspaces).toEqual([
      { workspaceId: 1, withText: 14, indexed: 9, missing: 5, orphans: 0, mismatched: 0 },
      { workspaceId: 2, withText: 14, indexed: 9, missing: 5, orphans: 0, mismatched: 0 },
    ]);
    expect(lines.join('\n')).toContain('INCOMPLETE: missing rows → re-run the fill;');
    await runBackfill({ prisma, batch: 10, fromId: 20, ...quiet });
    const full = await runVerify({ prisma, chunk: 12, sleepMs: 0, ...quiet });
    expect(full.complete).toBe(true);
    // Each chunk ran in its own transaction with a statement timeout.
    expect(prisma.$executeRawUnsafe.mock.calls.filter((c) => c[0] === 'SET LOCAL statement_timeout = 120000').length).toBeGreaterThanOrEqual(3);
  });

  test('orphan rows (a row whose entry has no searchable text any more) make it incomplete and point at --refresh', async () => {
    const prisma = fakePrisma({ ids: range(1, 10), existing: new Set([3]), bodyless: new Set([3]) });
    await runBackfill({ prisma, batch: 10, ...quiet });
    const lines = [];
    const out = await runVerify({ prisma, chunk: 50, sleepMs: 0, log: (l) => lines.push(l), sleep: async () => {} });
    expect(out.complete).toBe(false);
    expect(out.workspaces.find((w) => w.workspaceId === 1)).toMatchObject({ orphans: 1, missing: 0 });
    expect(lines.join('\n')).toContain('orphan/mismatched rows → run the fill with --refresh (trigger quiet)');
    await runBackfill({ prisma, batch: 10, refresh: true, ...quiet });
    expect((await runVerify({ prisma, chunk: 50, sleepMs: 0, ...quiet })).complete).toBe(true);
  });

  test('the verify query: missing, orphans and mismatched, with the trigger\'s own rules', () => {
    expect(VERIFY_CHUNK_SQL).toMatch(/LEFT JOIN ticket_thread_search s ON s\.entry_id = e\.id/);
    expect(VERIFY_CHUNK_SQL).toContain(`(e.body_text IS NOT NULL AND e.body_text <> '' AND length(${TSV_SQL}) > 0) AS searchable`);
    expect(VERIFY_CHUNK_SQL).toMatch(/count\(\*\) FILTER \(WHERE NOT v\.has_row AND v\.searchable\) AS missing/);
    expect(VERIFY_CHUNK_SQL).toMatch(/count\(\*\) FILTER \(WHERE v\.has_row AND NOT v\.searchable\) AS orphans/);
    expect(VERIFY_CHUNK_SQL).toContain(`s.is_private <> (${PRIVACY_SQL})`);
    expect(VERIFY_CHUNK_SQL).toMatch(/GROUP BY v\.workspace_id/);
  });
});

describe('--build-index', () => {
  /** A fake catalog: the index state sequence the script will read, and every statement it runs. */
  function indexPrisma({ states, createFailures = 0 }) {
    const queue = [...states];
    let failures = createFailures;
    const prisma = {
      statements: [],
      $queryRawUnsafe: jest.fn(async (sql) => {
        if (sql !== INDEX_STATE_SQL) throw new Error('unexpected query');
        const s = queue.length > 1 ? queue.shift() : queue[0];
        return s === 'missing' ? [] : [{ valid: s === 'valid' }];
      }),
      $executeRawUnsafe: jest.fn(async (sql) => {
        prisma.statements.push(sql);
        if (sql === CREATE_INDEX_SQL && failures > 0) { failures -= 1; throw new Error('canceling statement due to lock timeout'); }
        return 0;
      }),
    };
    return prisma;
  }

  test('missing index: session lock_timeout 60 s, no statement timeout, CONCURRENTLY build, RESET, then ANALYZE', async () => {
    const prisma = indexPrisma({ states: ['missing', 'valid'] });
    const out = await runBuildIndex({ prisma, ...quiet });
    expect(out).toEqual({ built: true, valid: true });
    expect(prisma.statements).toEqual([
      "SET lock_timeout = '60s'",
      'SET statement_timeout = 0',
      "SET maintenance_work_mem = '256MB'",
      CREATE_INDEX_SQL,
      'RESET ALL',
      'ANALYZE ticket_thread_search',
    ]);
    expect(INDEX_STATE_SQL).toMatch(/i\.indisvalid AS valid/);
    expect(INDEX_STATE_SQL).toMatch(/c\.relname = 'ticket_thread_search_tsv_idx'/);
  });

  test('an INVALID leftover is dropped CONCURRENTLY before building', async () => {
    const prisma = indexPrisma({ states: ['invalid', 'valid'] });
    await runBuildIndex({ prisma, ...quiet });
    expect(prisma.statements.indexOf(DROP_INDEX_SQL)).toBeGreaterThan(-1);
    expect(prisma.statements.indexOf(DROP_INDEX_SQL)).toBeLessThan(prisma.statements.indexOf(CREATE_INDEX_SQL));
    expect(DROP_INDEX_SQL).toBe('DROP INDEX CONCURRENTLY IF EXISTS ticket_thread_search_tsv_idx');
  });

  test('a lock timeout is retried (dropping the INVALID index the failure left), then succeeds', async () => {
    // missing → (build fails) invalid → (drop + build) valid
    const prisma = indexPrisma({ states: ['missing', 'invalid', 'valid'], createFailures: 1 });
    const sleeps = [];
    await runBuildIndex({ prisma, log: () => {}, sleep: async (ms) => { sleeps.push(ms); } });
    expect(prisma.statements.filter((s) => s === CREATE_INDEX_SQL)).toHaveLength(2);
    expect(prisma.statements).toContain(DROP_INDEX_SQL);
    expect(prisma.statements[prisma.statements.length - 1]).toBe('ANALYZE ticket_thread_search');
    expect(sleeps).toEqual([2000]);
  });

  test('giving up leaves no INVALID index behind and says so', async () => {
    const prisma = indexPrisma({ states: ['missing', 'invalid'], createFailures: 3 });
    await expect(runBuildIndex({ prisma, ...quiet })).rejects.toThrow('not built after 3 attempts');
    expect(prisma.statements[prisma.statements.length - 2]).toBe(DROP_INDEX_SQL);
    expect(prisma.statements[prisma.statements.length - 1]).toBe('RESET ALL');
    expect(prisma.statements).not.toContain('ANALYZE ticket_thread_search');
  });

  test('already valid: no build, just ANALYZE', async () => {
    const prisma = indexPrisma({ states: ['valid'] });
    const out = await runBuildIndex({ prisma, ...quiet });
    expect(out.built).toBe(false);
    expect(prisma.statements).toEqual(['ANALYZE ticket_thread_search']);
  });
});

describe('arguments and output', () => {
  test('defaults: 2,000 per batch, 300 ms pause, 30 s timeout, from the start', () => {
    expect(parseArgs([])).toMatchObject({ batch: 2000, sleepMs: 300, timeoutMs: 30000, fromId: 0, maxBatches: null, dry: false, verify: false, buildIndex: false, refresh: false, prod: false });
    expect(DEFAULTS.batch).toBe(2000);
  });

  test('flags parse; nonsense is refused', () => {
    expect(parseArgs(['--from-id', '512000', '--max-batches', '5', '--batch', '500', '--sleep-ms', '0', '--dry'])).toMatchObject({ fromId: 512000, maxBatches: 5, batch: 500, sleepMs: 0, dry: true });
    expect(parseArgs(['--verify', '--verify-chunk', '10000', '--prod'])).toMatchObject({ verify: true, verifyChunk: 10000, prod: true });
    expect(parseArgs(['--build-index', '--prod'])).toMatchObject({ buildIndex: true, prod: true });
    expect(() => parseArgs(['--from-id'])).toThrow('--from-id needs a whole number');
    expect(() => parseArgs(['--batch', '0'])).toThrow('--batch needs a whole number above 0');
    expect(() => parseArgs(['--batch', '50000'])).toThrow('keep it small');
    expect(() => parseArgs(['--max-batches', 'two'])).toThrow('--max-batches');
    expect(() => parseArgs(['--dry', '--verify'])).toThrow('Pick one');
    expect(() => parseArgs(['--verify', '--build-index'])).toThrow('Pick one');
    expect(() => parseArgs(['--apply'])).toThrow('Unknown argument "--apply"');
  });

  test('the target is said in words; addresses never printed', () => {
    const prod = 'postgresql://u:secret@db-prod.example.com:5432/tp?sslmode=require';
    expect(describeTarget({ url: `${prod}&connection_limit=1`, source: 'scripts/.env.prod', prodUrl: prod })).toBe('PRODUCTION database (scripts/.env.prod)');
    expect(describeTarget({ url: 'postgresql://u:p@localhost:5432/tp', source: 'backend/.env' })).toBe('a local database (backend/.env)');
    expect(redactConnection('failed at postgresql://u:secret@db-prod.example.com:5432/tp')).not.toMatch(/secret|example\.com/);
  });
});
