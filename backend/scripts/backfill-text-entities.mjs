// Backfill: decode HTML entities ("&quot;", "&#39;", "&amp;", "&nbsp;" …) left in
// STORED plain text (Dec 2026). The write paths now decode through
// src/utils/htmlText.js; this fixes the rows written before that.
//
// Columns: tickets.description_text, ticket_thread_entries.body_text and .content,
// mailbox_held_messages.snippet. A value is rewritten only when it matches an
// entity pattern AND one decode makes it final (a value still coded after one
// decode, like "&amp;quot;", is reported and left alone), so running it twice
// changes nothing more. Workspaces 6–9 (sandboxes) are never read or written.
// Writes are raw UPDATEs guarded on the old value, so tickets.updated_at is not
// bumped and a row edited in the meantime is left alone. The logic lives in
// src/utils/textEntityBackfill.js (tested).
//
//   1. The cutoff: the highest ids BEFORE the fix was deployed (rows after it are
//      already decoded and must not be decoded again).
//        DATABASE_URL="<url>" node scripts/backfill-text-entities.mjs --max-ids
//   2. Dry run (default): counts per table / column / workspace, entity names,
//      how many decoded values contain "<", 3 shapes per column (letters → a,
//      digits → 9; never a value).
//        … --before-id tickets=N,ticket_thread_entries=N,mailbox_held_messages=N [--ws 1]
//   3. Apply: batches of 200; each batch's old values are written AND synced to
//      the undo file (JSONL: table, id, column, old) before its UPDATE runs.
//        … --apply --undo undo.jsonl --before-id … [--limit 500] [--after-id ticket_thread_entries=N]
//   4. Restore:
//        … --restore undo.jsonl --before-id …
//
// Flags are strict ("--flag value" or "--flag=value"); anything else exits 1.
// connection_limit=1 is appended to DATABASE_URL here, before Prisma loads.
/* eslint-disable no-console */
import fs from 'node:fs';
import readline from 'node:readline';
import {
  BackfillArgError, SANDBOX_WS, TABLES, USAGE, parseBackfillArgs, runApply, runDry, runRestore,
} from '../src/utils/textEntityBackfill.js';

let opts;
try {
  opts = parseBackfillArgs(process.argv.slice(2));
} catch (err) {
  if (!(err instanceof BackfillArgError)) throw err;
  console.error(`${err.message}\n\n${USAGE}`);
  process.exit(1);
}
if (opts.mode === 'apply' && fs.existsSync(opts.undo)) {
  console.error(`${opts.undo} already exists — pick a new undo file so nothing is overwritten.`);
  process.exit(1);
}
if (opts.mode === 'restore' && !fs.existsSync(opts.restore)) {
  console.error(`${opts.restore} does not exist.`);
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set — refusing to guess a database.');
  process.exit(1);
}
if (!/[?&]connection_limit=/.test(process.env.DATABASE_URL)) {
  process.env.DATABASE_URL += `${process.env.DATABASE_URL.includes('?') ? '&' : '?'}connection_limit=1`;
}

const { PrismaClient } = await import('@prisma/client');
const prisma = new PrismaClient();

// Postgres twin of htmlText.js ENTITY_RE.
const PG_ENTITY_RE = '&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});';
const SCAN_PAGE = 1000;
const NOT_SANDBOX = `workspace_id NOT IN (${SANDBOX_WS.join(',')})`;

// Table and column names come only from the fixed TARGETS list (never from input).
const db = {
  async* scan({ table, column, afterId, beforeId, ws }) {
    let after = afterId;
    for (;;) {
      const rows = await prisma.$queryRawUnsafe(
        `SELECT id, workspace_id AS ws, "${column}" AS v FROM "${table}"
          WHERE id > $1 AND id < $2 AND ${NOT_SANDBOX}${ws ? ` AND workspace_id = ${Number(ws)}` : ''}
            AND "${column}" ~ $3
          ORDER BY id LIMIT ${SCAN_PAGE}`,
        after, beforeId, PG_ENTITY_RE,
      );
      if (!rows.length) return;
      for (const r of rows) yield r;
      after = rows[rows.length - 1].id;
    }
  },
  async update(table, column, changes) {
    const results = await prisma.$transaction(changes.map((c) => prisma.$executeRawUnsafe(
      `UPDATE "${table}" SET "${column}" = $1 WHERE id = $2 AND "${column}" = $3 AND ${NOT_SANDBOX}`,
      c.next, c.id, c.old,
    )));
    return results.reduce((s, n) => s + Number(n || 0), 0);
  },
  async restore(table, column, id, old, current) {
    return prisma.$executeRawUnsafe(
      `UPDATE "${table}" SET "${column}" = $1 WHERE id = $2 AND "${column}" = $3 AND ${NOT_SANDBOX}`,
      old, id, current,
    );
  },
};

/** The undo file: created exclusively; every append is written and fsynced, or it throws. */
async function openUndo(file) {
  const handle = await fs.promises.open(file, 'wx');
  return {
    async append(lines) {
      await handle.write(lines);
      await handle.sync();
    },
    close: () => handle.close(),
  };
}

const log = (line) => console.log(line);
let exitCode = 0;
try {
  if (opts.mode === 'max-ids') {
    for (const table of TABLES) {
      const [row] = await prisma.$queryRawUnsafe(`SELECT COALESCE(MAX(id), 0) AS max FROM "${table}"`);
      console.log(`${table}: ${row.max}`);
    }
    console.log('\nUse ids from BEFORE the fix was deployed: --before-id tickets=…,ticket_thread_entries=…,mailbox_held_messages=…');
  } else if (opts.mode === 'dry') {
    await runDry(db, opts, log);
  } else if (opts.mode === 'apply') {
    const undo = await openUndo(opts.undo);
    try {
      await runApply(db, opts, undo, log);
    } finally {
      await undo.close();
    }
    console.log(`Undo file: ${opts.undo}`);
  } else {
    const lines = readline.createInterface({ input: fs.createReadStream(opts.restore), crlfDelay: Infinity });
    await runRestore(db, opts, lines, log);
  }
} catch (err) {
  console.error(`Stopped: ${err.message}`);
  exitCode = 1;
} finally {
  await prisma.$disconnect();
}
process.exit(exitCode);
