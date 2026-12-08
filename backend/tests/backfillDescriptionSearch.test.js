import { jest } from '@jest/globals';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Perf Phase 3H (8 Dec 2026): migrations 20261208120000_description_search_index
 * (table + trigger on tickets) and 20261208120100_description_search_tsv_index
 * (the GIN index, recorded for Prisma), and `scripts/backfill-thread-search.mjs
 * --target descriptions` (the same batching, resume, dry, verify, refresh and
 * build-index logic as the entries target). Prisma mocked; invented data only.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const migrationsDir = path.join(here, '..', 'prisma', 'migrations');
// LF always: a Windows checkout (core.autocrlf) has CRLF, which the comment stripper below would not see.
const read = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const MIGRATION = read(path.join(migrationsDir, '20261208120000_description_search_index', 'migration.sql'));
const INDEX_MIGRATION = read(path.join(migrationsDir, '20261208120100_description_search_tsv_index', 'migration.sql'));
const FTS_MIGRATION = read(path.join(migrationsDir, '20260916230000_search_v3_fuzzy_fulltext', 'migration.sql'));
const SCHEMA = read(path.join(here, '..', 'prisma', 'schema.prisma'));

const {
  runBackfill, runDry, runVerify, runBuildIndex, parseArgs, TARGETS, DEFAULTS,
  descriptionBatchInsertSql, DESCRIPTION_ORPHAN_DELETE_SQL, DESCRIPTION_UPPER_BOUND_SQL, DESCRIPTION_VERIFY_CHUNK_SQL,
  DESCRIPTION_INDEX_STATE_SQL, DESCRIPTION_CREATE_INDEX_SQL, DESCRIPTION_DROP_INDEX_SQL, DESCRIPTION_TSV_SQL, DESCRIPTION_TEXT_SQL,
  DESCRIPTION_INDEX_NAME, batchInsertSql, UPPER_BOUND_SQL,
} = await import('../scripts/backfill-thread-search.mjs');

// SQL without comments, whitespace collapsed — assertions read the statements, not the prose.
const stripComments = (sql) => sql.split('\n').map((l) => l.replace(/--.*$/, '')).join('\n').replace(/\s+/g, ' ');
const code = stripComments(MIGRATION);
const fnOf = (c) => c.slice(c.indexOf('CREATE OR REPLACE FUNCTION'), c.indexOf('$$;') + 3);

// The tickets_fts_idx expression as the search v3 migration created it, unquoted.
const FTS_EXPR = (() => {
  const m = stripComments(FTS_MIGRATION).match(/CREATE INDEX IF NOT EXISTS "tickets_fts_idx" ON "tickets" USING GIN \((to_tsvector\(.*?\)\))\);/);
  return m[1].replace(/"/g, '');
})();

describe('migration 20261208120000_description_search_index', () => {
  test('the table mirrors tickets column types, keyed by ticket with a cascading FK', () => {
    expect(code).toMatch(/CREATE TABLE IF NOT EXISTS "ticket_description_search" \(/);
    expect(code).toMatch(/"ticket_id" INTEGER NOT NULL/);
    expect(code).toMatch(/"workspace_id" INTEGER NOT NULL/);
    expect(code).toMatch(/"created_at" TIMESTAMP\(3\) NOT NULL/);
    expect(code).toMatch(/"tsv" tsvector NOT NULL/);
    expect(code).toMatch(/PRIMARY KEY \("ticket_id"\)/);
    expect(code).toMatch(/FOREIGN KEY \("ticket_id"\) REFERENCES "tickets"\("id"\) ON DELETE CASCADE ON UPDATE CASCADE/);
    // Nothing else is copied: status and noise stay on tickets.
    expect(code).not.toMatch(/"status"|"is_noise"|"noise_rule_matched"/);
    // tickets' own types: id / workspace_id Int (integer), created_at a plain DateTime (timestamp(3)).
    const ticket = SCHEMA.slice(SCHEMA.indexOf('model Ticket {'), SCHEMA.indexOf('@@map("tickets")'));
    expect(ticket).toMatch(/\n\s+id\s+Int\s+@id @default\(autoincrement\(\)\)/);
    expect(ticket).toMatch(/\n\s+workspaceId Int\s+@map\("workspace_id"\)/);
    expect(ticket).toMatch(/\n\s+createdAt\s+DateTime\s+@map\("created_at"\)\n/);
  });

  test('no indexes at all: the GIN index is built CONCURRENTLY after the backfill', () => {
    expect(code).not.toMatch(/CREATE INDEX/i);
    expect(MIGRATION).toContain('--target\n-- descriptions --build-index');
  });

  test('additive, idempotent, one transaction, fails fast on locks (2 s)', () => {
    expect(code).not.toMatch(/ALTER TABLE/i);
    expect(code).not.toMatch(/\bDROP\b/i);
    expect(code).not.toMatch(/\bTRUNCATE\b|\bDELETE FROM tickets\b|\bUPDATE tickets\b/i);
    expect(code).toMatch(/^ ?SET lock_timeout = '2s';/);
    expect(code).toMatch(/RESET lock_timeout; $/);
    expect(code).not.toMatch(/5s/);
    expect(code).toMatch(/CREATE OR REPLACE FUNCTION ticket_description_search_sync\(\)/);
    expect(code.match(/CREATE OR REPLACE TRIGGER/g)).toHaveLength(2);
    expect(MIGRATION).toContain('psql "<url>" -1 -v ON_ERROR_STOP=1 -f prisma/migrations/20261208120000_description_search_index/migration.sql');
    expect(MIGRATION).toContain('npx prisma migrate resolve --applied 20261208120000_description_search_index');
  });

  test('the rollback (comments only): lock_timeout first, triggers BEFORE function BEFORE table, then the _prisma_migrations rows', () => {
    const rollback = MIGRATION.slice(MIGRATION.indexOf('-- ROLLBACK'));
    expect(rollback).toMatch(/THE ORDER IS MANDATORY/);
    expect(rollback).toMatch(/Dropping only the table[\s\S]*EVERY ticket INSERT fails/);
    expect(rollback).toMatch(/re-run/);
    const steps = [
      "--   SET lock_timeout = '2s';",
      '--   DROP TRIGGER IF EXISTS ticket_description_search_ins ON tickets;',
      '--   DROP TRIGGER IF EXISTS ticket_description_search_upd ON tickets;',
      '--   DROP FUNCTION IF EXISTS ticket_description_search_sync();',
      '--   DROP TABLE IF EXISTS ticket_description_search;',
      '--   DELETE FROM _prisma_migrations WHERE migration_name IN',
    ];
    const at = steps.map((s) => rollback.indexOf(s));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(rollback).toContain("('20261208120000_description_search_index', '20261208120100_description_search_tsv_index')");
  });

  test('the trigger parses exactly the tickets_fts_idx expression, description cut at 100,000 characters', () => {
    expect(FTS_EXPR).toBe("to_tsvector('english', coalesce(subject, '') || ' ' || coalesce(description_text, ''))");
    const capped = FTS_EXPR
      .replace("coalesce(description_text, '')", "coalesce(left(description_text, 100000), '')")
      .replace('(subject', '(NEW.subject')
      .replace('(description_text', '(NEW.description_text');
    expect(fnOf(code)).toContain(`v_tsv := ${capped};`);
  });

  test('the trigger function: no row for unsearchable text (an edit that empties it deletes), upsert of the copied columns', () => {
    const fn = fnOf(code);
    expect(fn).toMatch(/LANGUAGE plpgsql/);
    expect(fn).toMatch(/IF length\(v_tsv\) = 0 THEN IF TG_OP = 'UPDATE' THEN DELETE FROM ticket_description_search WHERE ticket_id = NEW\.id; END IF; RETURN NULL; END IF;/);
    expect(fn).toMatch(/INSERT INTO ticket_description_search \(ticket_id, workspace_id, created_at, tsv\) VALUES \(NEW\.id, NEW\.workspace_id, NEW\.created_at, v_tsv\)/);
    expect(fn).toMatch(/ON CONFLICT \(ticket_id\) DO UPDATE SET workspace_id = EXCLUDED\.workspace_id, created_at = EXCLUDED\.created_at, tsv = EXCLUDED\.tsv;/);
    expect(fn).toMatch(/RETURN NULL; END; \$\$;$/);
  });

  test('triggers: AFTER INSERT, and AFTER UPDATE OF the four columns only when one really changed', () => {
    expect(code).toMatch(/CREATE OR REPLACE TRIGGER ticket_description_search_ins AFTER INSERT ON tickets FOR EACH ROW EXECUTE FUNCTION ticket_description_search_sync\(\);/);
    const upd = code.slice(code.indexOf('CREATE OR REPLACE TRIGGER ticket_description_search_upd'));
    expect(upd).toMatch(/^CREATE OR REPLACE TRIGGER ticket_description_search_upd AFTER UPDATE OF subject, description_text, workspace_id, created_at ON tickets FOR EACH ROW WHEN \(/);
    for (const col of ['subject', 'description_text', 'workspace_id', 'created_at']) {
      expect(upd).toContain(`OLD.${col} IS DISTINCT FROM NEW.${col}`);
    }
    expect(upd).toMatch(/\) EXECUTE FUNCTION ticket_description_search_sync\(\);/);
    // Status / noise / assignee updates never fire it; deletes ride the FK cascade.
    expect(upd).not.toMatch(/status|is_noise|assigned_tech_id|updated_at/);
    expect(code).not.toMatch(/AFTER DELETE|BEFORE DELETE/);
  });

  test('the backfill computes rows exactly like the trigger', () => {
    expect(fnOf(code)).toContain(DESCRIPTION_TSV_SQL.replace(/\bt\./g, 'NEW.'));
  });
});

describe('migration 20261208120100_description_search_tsv_index + schema.prisma', () => {
  test('records the GIN index with the same name and definition --build-index creates (a no-op after it)', () => {
    expect(stripComments(INDEX_MIGRATION).trim()).toBe('CREATE INDEX IF NOT EXISTS "ticket_description_search_tsv_idx" ON "ticket_description_search" USING GIN ("tsv");');
    expect(DESCRIPTION_CREATE_INDEX_SQL).toBe('CREATE INDEX CONCURRENTLY IF NOT EXISTS ticket_description_search_tsv_idx ON ticket_description_search USING gin (tsv)');
    expect(DESCRIPTION_DROP_INDEX_SQL).toBe('DROP INDEX CONCURRENTLY IF EXISTS ticket_description_search_tsv_idx');
    expect(INDEX_MIGRATION).toContain('node scripts/backfill-thread-search.mjs --prod --target descriptions --build-index');
    expect(INDEX_MIGRATION).toContain('npx prisma migrate resolve --applied 20261208120100_description_search_tsv_index');
  });

  test('migration order: the table migration sorts before its index migration, both after 3G', () => {
    const dirs = fs.readdirSync(migrationsDir).sort();
    const i = (name) => dirs.indexOf(name);
    expect(i('20261207120100_thread_search_tsv_index')).toBeLessThan(i('20261208120000_description_search_index'));
    expect(i('20261208120000_description_search_index')).toBeLessThan(i('20261208120100_description_search_tsv_index'));
  });

  test('schema.prisma models the table and only the GIN index; Ticket has the back-relation', () => {
    const model = SCHEMA.slice(SCHEMA.indexOf('model TicketDescriptionSearch {'), SCHEMA.indexOf('@@map("ticket_description_search")'));
    expect(model).toMatch(/ticketId\s+Int\s+@id @map\("ticket_id"\)/);
    expect(model).toMatch(/ticket\s+Ticket\s+@relation\(fields: \[ticketId\], references: \[id\], onDelete: Cascade\)/);
    expect(model).toMatch(/workspaceId\s+Int\s+@map\("workspace_id"\)/);
    expect(model).toMatch(/createdAt\s+DateTime\s+@map\("created_at"\)/);
    expect(model).toMatch(/tsv\s+Unsupported\("tsvector"\)/);
    expect(model).toMatch(/@@index\(\[tsv\], map: "ticket_description_search_tsv_idx", type: Gin\)/);
    expect(model.match(/@@index/g)).toHaveLength(1);
    const ticket = SCHEMA.slice(SCHEMA.indexOf('model Ticket {'), SCHEMA.indexOf('@@map("tickets")'));
    expect(ticket).toMatch(/descriptionSearch\s+TicketDescriptionSearch\?/);
  });
});

/**
 * A mocked Prisma over an in-memory list of ticket ids, answering the
 * descriptions target's SQL. `bodyless` tickets have no searchable words;
 * `existing` ids already have a row (an existing row on a bodyless id is an
 * orphan); `stale` rows exist with an out-of-date tsv (mismatched).
 */
function fakePrisma({ ids, bodyless = new Set(), existing = new Set(), stale = new Set(), failures = [] } = {}) {
  const t = TARGETS.descriptions;
  const sorted = [...ids].sort((a, b) => a - b);
  const written = new Set(existing);
  const staleRows = new Set(stale);
  const failQueue = [...failures];
  const prisma = {
    batches: [],
    sql: [],
    $queryRawUnsafe: jest.fn(async (sql, a, b) => {
      prisma.sql.push(sql);
      if (sql === t.upperBoundSql) {
        const next = sorted.filter((id) => id > a).slice(0, b);
        return [{ hi: next.length ? next[next.length - 1] : null }];
      }
      if (sql === 'SELECT max(id) AS max_id FROM tickets') return [{ max_id: sorted.length ? sorted[sorted.length - 1] : null }];
      if (/AS to_walk/.test(sql)) {
        if (!/FROM tickets WHERE id > \$1/.test(sql) || !/FROM ticket_description_search\)/.test(sql)) throw new Error('dry run read the wrong tables');
        return [{ to_walk: BigInt(sorted.filter((id) => id > a).length), max_id: sorted[sorted.length - 1], search_rows: BigInt(written.size) }];
      }
      if (sql === t.verifyChunkSql) {
        const byWs = new Map();
        for (const id of sorted.filter((x) => x > a && x <= b)) {
          const ws = id % 2 ? 1 : 2;
          const acc = byWs.get(ws) || { workspace_id: ws, with_text: 0n, indexed: 0n, missing: 0n, orphans: 0n, mismatched: 0n };
          const searchable = !bodyless.has(id);
          if (searchable) acc.with_text += 1n;
          if (written.has(id)) acc.indexed += 1n;
          if (searchable && !written.has(id)) acc.missing += 1n;
          if (!searchable && written.has(id)) acc.orphans += 1n;
          if (searchable && written.has(id) && staleRows.has(id)) acc.mismatched += 1n;
          byWs.set(ws, acc);
        }
        return [...byWs.values()];
      }
      throw new Error(`unexpected query ${sql.slice(0, 40)}`);
    }),
    $executeRawUnsafe: jest.fn(async (sql, lo, hi) => {
      prisma.sql.push(sql);
      if (/^SET LOCAL/.test(sql)) return 0;
      if (failQueue.length) throw failQueue.shift();
      if (sql === t.orphanDeleteSql) {
        let n = 0;
        for (const id of [...written]) if (id > lo && id <= hi && bodyless.has(id)) { written.delete(id); n += 1; }
        return n;
      }
      const refresh = sql === descriptionBatchInsertSql({ refresh: true });
      if (!refresh && sql !== descriptionBatchInsertSql()) throw new Error(`unexpected statement ${sql.slice(0, 60)}`);
      prisma.batches.push([lo, hi]);
      let n = 0;
      for (const id of sorted) {
        if (id > lo && id <= hi && !bodyless.has(id) && (refresh || !written.has(id))) {
          written.add(id);
          staleRows.delete(id);
          n += 1;
        }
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
const D = { target: 'descriptions' };

describe('--target descriptions: the fill', () => {
  test('walks ticket ids ascending in batches of N, one transaction each with statement + lock timeouts', async () => {
    const prisma = fakePrisma({ ids: range(1, 25), bodyless: new Set([4, 9]) });
    const lines = [];
    const out = await runBackfill({ prisma, ...D, batch: 10, sleepMs: 300, log: (l) => lines.push(l), sleep: async () => {}, now: () => 0 });
    expect(prisma.batches).toEqual([[0, 10], [10, 20], [20, 25]]);
    expect(out).toMatchObject({ batches: 3, written: 23, lastId: 25, maxId: 25, reason: 'done' });
    const ops = prisma.$executeRawUnsafe.mock.calls.slice(0, 3).map((c) => c[0]);
    expect(ops).toEqual(['SET LOCAL statement_timeout = 30000', "SET LOCAL lock_timeout = '5s'", descriptionBatchInsertSql()]);
    expect(lines[0]).toMatch(/^BACKFILL ticket_description_search from tickets/);
    // Never the entries SQL.
    expect(prisma.sql.some((s) => /ticket_thread/.test(s))).toBe(false);
  });

  test('resume + DO NOTHING: rows the trigger or an earlier run wrote are left alone', async () => {
    const prisma = fakePrisma({ ids: range(1, 30) });
    const out = await runBackfill({ prisma, ...D, batch: 10, fromId: 12, ...quiet });
    expect(prisma.batches[0]).toEqual([12, 22]);
    expect(out.written).toBe(18);
    expect((await runBackfill({ prisma, ...D, batch: 10, fromId: 12, ...quiet })).written).toBe(0);
  });

  test('a failed batch (a ticket deleted mid-batch) is retried on the same range; three failures stop with the resume id', async () => {
    const prisma = fakePrisma({ ids: range(1, 20), failures: [new Error('insert or update on table "ticket_description_search" violates foreign key constraint')] });
    const out = await runBackfill({ prisma, ...D, batch: 10, sleepMs: 0, ...quiet });
    expect(out.written).toBe(20);
    const failing = fakePrisma({ ids: range(1, 20), failures: [1, 2, 3].map(() => new Error('canceling statement due to statement timeout')) });
    await expect(runBackfill({ prisma: failing, ...D, batch: 10, ...quiet })).rejects.toMatchObject({ resumeFromId: 0 });
  });

  test('--refresh overwrites (DO UPDATE) and deletes orphans in the same transaction', async () => {
    expect(descriptionBatchInsertSql()).toMatch(/ON CONFLICT \(ticket_id\) DO NOTHING$/);
    expect(descriptionBatchInsertSql({ refresh: true })).toMatch(/ON CONFLICT \(ticket_id\) DO UPDATE SET\s+workspace_id = EXCLUDED\.workspace_id,\s+created_at = EXCLUDED\.created_at,\s+tsv = EXCLUDED\.tsv$/);
    const prisma = fakePrisma({ ids: range(1, 10), existing: new Set([1, 2, 3, 4, 5]), bodyless: new Set([4, 5]) });
    expect(await runBackfill({ prisma, ...D, batch: 10, ...quiet })).toMatchObject({ written: 5, deleted: 0 });
    expect(await runBackfill({ prisma, ...D, batch: 10, refresh: true, ...quiet })).toMatchObject({ written: 8, deleted: 2 });
    const tx = prisma.$transaction.mock.calls[prisma.$transaction.mock.calls.length - 1][0];
    expect(tx).toHaveLength(4);
    expect(DESCRIPTION_ORPHAN_DELETE_SQL).toMatch(/^DELETE FROM ticket_description_search d\s+USING tickets t\s+WHERE d\.ticket_id = t\.id AND t\.id > \$1 AND t\.id <= \$2\s+AND length\(to_tsvector\('english', coalesce\(t\.subject, ''\) \|\| ' ' \|\| coalesce\(left\(t\.description_text, 100000\), ''\)\)\) = 0$/);
  });

  test('the batch SQL reads a ticket id range, parses each ticket once, skips tickets with no searchable words', () => {
    const sql = descriptionBatchInsertSql();
    expect(sql).toMatch(/^WITH b AS MATERIALIZED \(/);
    expect(sql).toMatch(/FROM tickets t\s+WHERE t\.id > \$1 AND t\.id <= \$2/);
    expect(sql).toContain(`AND ${DESCRIPTION_TEXT_SQL}`);
    expect(sql).toMatch(/WHERE length\(b\.tsv\) > 0/);
    expect(sql.match(/to_tsvector/g)).toHaveLength(1);
    expect(sql).toMatch(/INSERT INTO ticket_description_search \(ticket_id, workspace_id, created_at, tsv\)\s+SELECT b\.id, b\.workspace_id, b\.created_at, b\.tsv/);
    expect(DESCRIPTION_UPPER_BOUND_SQL).toMatch(/SELECT id FROM tickets WHERE id > \$1 ORDER BY id LIMIT \$2/);
  });
});

describe('--target descriptions: dry run and verify', () => {
  test('dry: counts tickets and search rows; nothing written', async () => {
    const prisma = fakePrisma({ ids: range(1, 4500), existing: new Set([1, 2]) });
    const lines = [];
    const out = await runDry({ prisma, ...D, batch: 2000, sleepMs: 300, fromId: 500, log: (l) => lines.push(l) });
    expect(out).toEqual({ toWalk: 4000, maxId: 4500, searchRows: 2, batches: 2 });
    expect(prisma.$executeRawUnsafe).not.toHaveBeenCalled();
    expect(lines.join('\n')).toContain('DRY-RUN (ticket_description_search)');
    expect(lines.join('\n')).toContain('tickets after id 500: 4,000');
  });

  test('verify adds up per workspace across chunks; missing → incomplete until the fill completes', async () => {
    const prisma = fakePrisma({ ids: range(1, 30), bodyless: new Set([2, 7]) });
    await runBackfill({ prisma, ...D, batch: 10, maxBatches: 2, ...quiet });
    const lines = [];
    const partial = await runVerify({ prisma, ...D, chunk: 12, sleepMs: 0, log: (l) => lines.push(l), sleep: async () => {} });
    expect(partial.chunks).toBe(3);
    expect(partial.complete).toBe(false);
    expect(partial.workspaces).toEqual([
      { workspaceId: 1, withText: 14, indexed: 9, missing: 5, orphans: 0, mismatched: 0 },
      { workspaceId: 2, withText: 14, indexed: 9, missing: 5, orphans: 0, mismatched: 0 },
    ]);
    expect(lines[0]).toBe('VERIFY ticket_description_search — 12 tickets per query');
    expect(lines.join('\n')).toContain('INCOMPLETE: missing rows → re-run the fill;');
    await runBackfill({ prisma, ...D, batch: 10, fromId: 20, ...quiet });
    const done = [];
    expect((await runVerify({ prisma, ...D, chunk: 12, sleepMs: 0, log: (l) => done.push(l), sleep: async () => {} })).complete).toBe(true);
    expect(done.join('\n')).toContain('COMPLETE: every searchable ticket has its row');
  });

  test('a stale tsv (trigger off for a while) counts as mismatched and points at --refresh', async () => {
    const prisma = fakePrisma({ ids: range(1, 10), existing: new Set(range(1, 10)), stale: new Set([6]) });
    const lines = [];
    const out = await runVerify({ prisma, ...D, chunk: 50, sleepMs: 0, log: (l) => lines.push(l), sleep: async () => {} });
    expect(out.complete).toBe(false);
    expect(out.workspaces.find((w) => w.workspaceId === 2)).toMatchObject({ mismatched: 1, missing: 0, orphans: 0 });
    expect(lines.join('\n')).toContain('orphan/mismatched rows → run the fill with --refresh (trigger quiet)');
    await runBackfill({ prisma, ...D, batch: 10, refresh: true, ...quiet });
    expect((await runVerify({ prisma, ...D, chunk: 50, sleepMs: 0, ...quiet })).complete).toBe(true);
  });

  test('the verify query: one parse per ticket (LATERAL ... OFFSET 0), missing / orphans / mismatched incl. the tsv itself', () => {
    const sql = DESCRIPTION_VERIFY_CHUNK_SQL;
    expect(sql).toMatch(/FROM tickets t\s+LEFT JOIN ticket_description_search d ON d\.ticket_id = t\.id/);
    expect(sql).toContain(`CROSS JOIN LATERAL (SELECT ${DESCRIPTION_TSV_SQL} AS tsv OFFSET 0) p`);
    expect(sql.match(/to_tsvector/g)).toHaveLength(1);
    expect(sql).toContain(`(${DESCRIPTION_TEXT_SQL} AND length(p.tsv) > 0) AS searchable`);
    expect(sql).toContain('(d.workspace_id <> t.workspace_id OR d.created_at <> t.created_at OR d.tsv <> p.tsv) AS differs');
    expect(sql).toMatch(/count\(\*\) FILTER \(WHERE NOT v\.has_row AND v\.searchable\) AS missing/);
    expect(sql).toMatch(/count\(\*\) FILTER \(WHERE v\.has_row AND NOT v\.searchable\) AS orphans/);
    expect(sql).toMatch(/count\(\*\) FILTER \(WHERE v\.has_row AND v\.searchable AND v\.differs\) AS mismatched/);
    expect(sql).toMatch(/WHERE t\.id > \$1 AND t\.id <= \$2\s+\) v\s+GROUP BY v\.workspace_id$/);
  });
});

describe('--target descriptions: --build-index', () => {
  function indexPrisma({ states, createFailures = 0 }) {
    const queue = [...states];
    let failures = createFailures;
    const prisma = {
      statements: [],
      $queryRawUnsafe: jest.fn(async (sql) => {
        if (sql !== DESCRIPTION_INDEX_STATE_SQL) throw new Error('unexpected query');
        const s = queue.length > 1 ? queue.shift() : queue[0];
        return s === 'missing' ? [] : [{ valid: s === 'valid' }];
      }),
      $executeRawUnsafe: jest.fn(async (sql) => {
        prisma.statements.push(sql);
        if (sql === DESCRIPTION_CREATE_INDEX_SQL && failures > 0) { failures -= 1; throw new Error('canceling statement due to lock timeout'); }
        return 0;
      }),
    };
    return prisma;
  }

  test('missing index: CONCURRENTLY build of the description index, RESET, then ANALYZE of the description table', async () => {
    const prisma = indexPrisma({ states: ['missing', 'valid'] });
    expect(await runBuildIndex({ prisma, ...D, ...quiet })).toEqual({ built: true, valid: true });
    expect(prisma.statements).toEqual([
      "SET lock_timeout = '60s'",
      'SET statement_timeout = 0',
      "SET maintenance_work_mem = '256MB'",
      DESCRIPTION_CREATE_INDEX_SQL,
      'RESET ALL',
      'ANALYZE ticket_description_search',
    ]);
    expect(DESCRIPTION_INDEX_STATE_SQL).toMatch(/c\.relname = 'ticket_description_search_tsv_idx'/);
    expect(DESCRIPTION_INDEX_NAME).toBe('ticket_description_search_tsv_idx');
  });

  test('an INVALID leftover is dropped CONCURRENTLY first; a lock timeout is retried', async () => {
    const prisma = indexPrisma({ states: ['invalid', 'invalid', 'valid'], createFailures: 1 });
    await runBuildIndex({ prisma, ...D, ...quiet });
    expect(prisma.statements.indexOf(DESCRIPTION_DROP_INDEX_SQL)).toBeLessThan(prisma.statements.indexOf(DESCRIPTION_CREATE_INDEX_SQL));
    expect(prisma.statements.filter((s) => s === DESCRIPTION_CREATE_INDEX_SQL)).toHaveLength(2);
    expect(prisma.statements[prisma.statements.length - 1]).toBe('ANALYZE ticket_description_search');
  });
});

describe('--target: arguments and defaults', () => {
  test('entries stays the default target; descriptions is opt-in; anything else is refused', () => {
    expect(DEFAULTS.target).toBe('entries');
    expect(parseArgs([]).target).toBe('entries');
    expect(parseArgs(['--target', 'descriptions', '--verify', '--prod'])).toMatchObject({ target: 'descriptions', verify: true, prod: true });
    expect(parseArgs(['--target', 'entries', '--build-index']).target).toBe('entries');
    expect(() => parseArgs(['--target', 'tickets'])).toThrow('Unknown --target "tickets" (entries | descriptions)');
    expect(() => parseArgs(['--target'])).toThrow('Unknown --target');
  });

  test('the entries target keeps the 3G SQL exactly; the two targets share no table', () => {
    expect(TARGETS.entries.batchInsertSql).toBe(batchInsertSql);
    expect(TARGETS.entries.upperBoundSql).toBe(UPPER_BOUND_SQL);
    expect(TARGETS.entries).toMatchObject({ table: 'ticket_thread_search', source: 'ticket_thread_entries', indexName: 'ticket_thread_search_tsv_idx' });
    expect(TARGETS.descriptions).toMatchObject({ table: 'ticket_description_search', source: 'tickets', indexName: 'ticket_description_search_tsv_idx' });
    for (const key of ['orphanDeleteSql', 'upperBoundSql', 'verifyChunkSql', 'indexStateSql', 'createIndexSql', 'dropIndexSql']) {
      expect(TARGETS.descriptions[key]).not.toMatch(/ticket_thread/);
      expect(TARGETS.entries[key]).not.toMatch(/description/);
    }
  });
});
