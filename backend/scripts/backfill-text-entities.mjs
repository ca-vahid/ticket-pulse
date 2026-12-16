// Backfill: decode HTML entities ("&quot;", "&#39;", "&amp;", "&nbsp;" …) left in
// STORED plain text (Dec 2026). The write paths now decode through
// src/utils/htmlText.js; this fixes the rows written before that.
//
// Columns: tickets.description_text, ticket_thread_entries.body_text and .content,
// mailbox_held_messages.snippet. A row is touched only when it matches an entity
// pattern AND decoding (exactly once: "&amp;quot;" becomes "&quot;") changes it.
// Workspaces 6–9 (sandboxes) are never read or written. Writes are raw UPDATEs
// guarded on the old value, so tickets.updated_at is not bumped and a row edited
// in the meantime is left alone.
//
//   Dry run (default): counts per table / column / workspace, the entity names
//   seen, how many decoded values contain "<" (plain text, rendered as text — so
//   not excluded, only reported), and 3 SHAPES per column (letters → a, digits →
//   9; never a real value).
//     DATABASE_URL="<url>" node scripts/backfill-text-entities.mjs [--dry] [--ws 1]
//
//   Apply: batches of 200, an undo file (JSONL: table, id, column, old) is required.
//     DATABASE_URL="<url>" node scripts/backfill-text-entities.mjs --apply --undo undo.jsonl [--limit 500] [--ws 1]
//
//   Restore from an undo file (puts "old" back where the value is still what this
//   script wrote):
//     DATABASE_URL="<url>" node scripts/backfill-text-entities.mjs --restore undo.jsonl
//
// connection_limit=1 is appended to DATABASE_URL here, before Prisma loads.
/* eslint-disable no-console */
import fs from 'node:fs';
import readline from 'node:readline';
import { decodeEntities } from '../src/utils/htmlText.js';

const argv = process.argv.slice(2);
const arg = (k, d = null) => { const i = argv.indexOf(k); return i > -1 ? argv[i + 1] : d; };
const APPLY = argv.includes('--apply');
const RESTORE = arg('--restore');
const UNDO = arg('--undo');
const LIMIT = arg('--limit') ? Math.max(1, Number(arg('--limit'))) : Infinity;
const ONLY_WS = arg('--ws') ? Number(arg('--ws')) : null;
const SANDBOX_WS = [6, 7, 8, 9];
const BATCH = 200;
const SCAN_PAGE = 1000;
// Postgres twin of htmlText.js ENTITY_RE.
const PG_ENTITY_RE = '&(#[xX][0-9a-fA-F]{1,6}|#[0-9]{1,7}|[A-Za-z][A-Za-z0-9]{1,31});';
const NAME_RE = /&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g;

// The only tables / columns this script reads or writes (the undo file is checked against it).
const TARGETS = [
  { table: 'tickets', column: 'description_text' },
  { table: 'ticket_thread_entries', column: 'body_text' },
  { table: 'ticket_thread_entries', column: 'content' },
  { table: 'mailbox_held_messages', column: 'snippet' },
];
const allowed = (table, column) => TARGETS.some((t) => t.table === table && t.column === column);

if (APPLY && RESTORE) { console.error('Use --apply or --restore, not both.'); process.exit(1); }
if (APPLY && !UNDO) { console.error('--apply needs --undo <file> (where the old values are written first).'); process.exit(1); }
if (UNDO && fs.existsSync(UNDO)) { console.error(`${UNDO} already exists — pick a new undo file so nothing is overwritten.`); process.exit(1); }
if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set — refusing to guess a database.');
  process.exit(1);
}
if (!/[?&]connection_limit=/.test(process.env.DATABASE_URL)) {
  process.env.DATABASE_URL += `${process.env.DATABASE_URL.includes('?') ? '&' : '?'}connection_limit=1`;
}

const { PrismaClient } = await import('@prisma/client');
const prisma = new PrismaClient();

/** A value's shape: letters → a, digits → 9, whitespace runs → one space, cut to 80. */
function shape(value) {
  const s = String(value || '');
  const at = Math.max(0, s.search(NAME_RE) - 30);
  return s.slice(at, at + 80).replace(/\p{L}/gu, 'a').replace(/\p{N}/gu, '9').replace(/\s+/g, ' ');
}

function entityNames(value) {
  return [...String(value || '').matchAll(NAME_RE)].map((m) => (m[1][0] === '#' ? (m[1][1] === 'x' || m[1][1] === 'X' ? '#x…' : '#…') : m[1]));
}

const wsFilter = () => (ONLY_WS ? ` AND workspace_id = ${Number(ONLY_WS)}` : '');

/** Every matching row of one column, in id order, a page at a time. */
async function* scan({ table, column }) {
  let after = 0;
  for (;;) {
    const rows = await prisma.$queryRawUnsafe(
      `SELECT id, workspace_id AS ws, "${column}" AS v FROM "${table}"
        WHERE id > $1 AND workspace_id NOT IN (${SANDBOX_WS.join(',')})${wsFilter()}
          AND "${column}" ~ $2
        ORDER BY id LIMIT ${SCAN_PAGE}`,
      after, PG_ENTITY_RE,
    );
    if (!rows.length) return;
    for (const r of rows) yield r;
    after = rows[rows.length - 1].id;
  }
}

async function dryRun() {
  for (const target of TARGETS) {
    const perWs = new Map();
    const names = new Map();
    const shapes = [];
    let matched = 0; let changing = 0; let withBracket = 0;
    for await (const row of scan(target)) {
      matched += 1;
      const next = decodeEntities(row.v);
      if (next === row.v) continue;
      changing += 1;
      perWs.set(row.ws, (perWs.get(row.ws) || 0) + 1);
      if (next.includes('<')) withBracket += 1;
      for (const n of entityNames(row.v)) names.set(n, (names.get(n) || 0) + 1);
      if (shapes.length < 3) shapes.push(shape(row.v));
    }
    console.log(`\n${target.table}.${target.column}: ${changing} would change (${matched} match the pattern)`);
    for (const [ws, n] of [...perWs.entries()].sort((a, b) => a[0] - b[0])) console.log(`  workspace ${ws}: ${n}`);
    if (changing) {
      console.log(`  decoded values containing "<": ${withBracket}`);
      console.log(`  entities: ${[...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([n, c]) => `${n} ${c}`).join(', ')}`);
      shapes.forEach((s, i) => console.log(`  shape ${i + 1}: ${s}`));
    }
  }
  console.log('\nDry run — nothing written. Add --apply --undo <file> to write.');
}

async function apply() {
  const undo = fs.createWriteStream(UNDO, { flags: 'wx' });
  let total = 0;
  for (const target of TARGETS) {
    let done = 0; let skipped = 0;
    let batch = [];
    const flush = async () => {
      if (!batch.length) return;
      // Old values reach the undo file BEFORE the batch is written.
      for (const c of batch) undo.write(`${JSON.stringify({ table: target.table, id: c.id, column: target.column, old: c.old })}\n`);
      await new Promise((resolve) => { undo.write('', resolve); });
      const results = await prisma.$transaction(batch.map((c) => prisma.$executeRawUnsafe(
        `UPDATE "${target.table}" SET "${target.column}" = $1 WHERE id = $2 AND "${target.column}" = $3`,
        c.next, c.id, c.old,
      )));
      const wrote = results.reduce((s, n) => s + Number(n || 0), 0);
      done += wrote; skipped += batch.length - wrote;
      batch = [];
    };
    for await (const row of scan(target)) {
      if (total + done + batch.length >= LIMIT) break;
      const next = decodeEntities(row.v);
      if (next === row.v) continue;
      batch.push({ id: row.id, old: row.v, next });
      if (batch.length >= BATCH) await flush();
    }
    await flush();
    total += done;
    console.log(`${target.table}.${target.column}: ${done} decoded${skipped ? `, ${skipped} changed meanwhile (left alone)` : ''}`);
    if (total >= LIMIT) { console.log(`--limit ${LIMIT} reached.`); break; }
  }
  await new Promise((resolve) => undo.end(resolve));
  console.log(`Done: ${total} values decoded. Undo file: ${UNDO}`);
}

async function restore() {
  const lines = readline.createInterface({ input: fs.createReadStream(RESTORE), crlfDelay: Infinity });
  let restored = 0; let skipped = 0; let refused = 0;
  for await (const line of lines) {
    if (!line.trim()) continue;
    const { table, id, column, old } = JSON.parse(line);
    if (!allowed(table, column) || !Number.isInteger(id) || typeof old !== 'string') { refused += 1; continue; }
    // Only where the value is still exactly what this script wrote.
    const n = await prisma.$executeRawUnsafe(
      `UPDATE "${table}" SET "${column}" = $1 WHERE id = $2 AND "${column}" = $3 AND workspace_id NOT IN (${SANDBOX_WS.join(',')})`,
      old, id, decodeEntities(old),
    );
    if (Number(n) > 0) restored += 1; else skipped += 1;
  }
  console.log(`Restored ${restored}; ${skipped} changed since (left alone); ${refused} lines refused (not a column this script owns).`);
}

try {
  if (RESTORE) await restore();
  else if (APPLY) await apply();
  else await dryRun();
} finally {
  await prisma.$disconnect();
}
