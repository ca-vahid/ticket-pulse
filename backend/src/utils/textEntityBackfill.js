/**
 * The logic of scripts/backfill-text-entities.mjs (Dec 2026), kept here so it is
 * tested: strict flags, per-table id cutoffs, the decode plan, apply with an
 * undo file written and synced BEFORE each batch's UPDATE, and restore.
 *
 * The database is reached through a small adapter (the script's Prisma one, or
 * an in-memory one in tests):
 *   scan({ table, column, afterId, beforeId, ws })  async iterable of { id, ws, v }
 *                                                   (rows matching the entity pattern, id order,
 *                                                   workspaces 6–9 never included)
 *   update(table, column, changes)                  → rows written; each change { id, old, next },
 *                                                   guarded on the old value
 *   restore(table, column, id, old, current)        → 1 when put back, 0 when the value changed since
 *   maxIds()                                        → { [table]: highest id }
 *
 * Idempotent by construction: a value is only rewritten when ONE decode makes it
 * stable (decoding it again changes nothing). "&amp;quot;" (two levels) is
 * reported, never rewritten, so a second run over the same rows changes nothing.
 */
import { decodeEntities } from './htmlText.js';

export const TARGETS = Object.freeze([
  { table: 'tickets', column: 'description_text' },
  { table: 'ticket_thread_entries', column: 'body_text' },
  { table: 'ticket_thread_entries', column: 'content' },
  { table: 'mailbox_held_messages', column: 'snippet' },
]);
export const TABLES = Object.freeze([...new Set(TARGETS.map((t) => t.table))]);
export const SANDBOX_WS = Object.freeze([6, 7, 8, 9]);
export const BATCH = 200;
const NAME_RE = /&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g;

export class BackfillArgError extends Error {}

export const USAGE = [
  'Usage (values as "--flag value" or "--flag=value"):',
  '  --max-ids                                      print the highest id per table (pick the cutoff from this)',
  '  --before-id tickets=N,ticket_thread_entries=N,mailbox_held_messages=N   REQUIRED for --dry / --apply / --restore:',
  '                                                 only rows with a smaller id are read or written',
  '  [--after-id table=N,…]                         resume: only rows with a larger id (per table)',
  '  [--dry]                                        counts and shapes only (the default)',
  '  --apply --undo <new file> [--limit N]          write, the old values first to the undo file',
  '  --restore <undo file>                          put the old values back',
  '  [--ws N]                                       one workspace (never 6–9)',
].join('\n');

const FLAGS = {
  '--dry': 'bool', '--apply': 'bool', '--max-ids': 'bool',
  '--restore': 'value', '--undo': 'value', '--limit': 'value', '--ws': 'value', '--before-id': 'value', '--after-id': 'value',
};

function positiveInt(flag, raw) {
  if (!/^[1-9]\d*$/.test(String(raw))) throw new BackfillArgError(`${flag} needs a positive whole number, not "${raw}".`);
  const n = Number(raw);
  if (!Number.isSafeInteger(n)) throw new BackfillArgError(`${flag} is too large: "${raw}".`);
  return n;
}

function perTable(flag, raw, tables) {
  const out = {};
  for (const pair of String(raw).split(',')) {
    const m = /^([a-z_]+)=(.+)$/.exec(pair.trim());
    if (!m) throw new BackfillArgError(`${flag} takes table=id pairs separated by commas, not "${pair}".`);
    if (!tables.includes(m[1])) throw new BackfillArgError(`${flag}: unknown table "${m[1]}" (one of ${tables.join(', ')}).`);
    if (out[m[1]] !== undefined) throw new BackfillArgError(`${flag}: ${m[1]} is given twice.`);
    out[m[1]] = positiveInt(`${flag} ${m[1]}`, m[2]);
  }
  return out;
}

/**
 * Strict: unknown, repeated, valueless or malformed flags are refused.
 * `tables` (default: this script's) names the tables a sibling backfill owns —
 * scripts/backfill-html-plaintext.mjs reuses the parser with its own two.
 */
export function parseBackfillArgs(argv, { tables = TABLES } = {}) {
  const seen = new Map();
  for (let i = 0; i < argv.length; i += 1) {
    const arg = String(argv[i]);
    const eq = arg.indexOf('=');
    const name = arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
    if (!Object.prototype.hasOwnProperty.call(FLAGS, name)) throw new BackfillArgError(`Unknown argument "${arg}".`);
    if (seen.has(name)) throw new BackfillArgError(`${name} is given twice.`);
    if (FLAGS[name] === 'bool') {
      if (eq > 0) throw new BackfillArgError(`${name} takes no value.`);
      seen.set(name, true);
    } else {
      let value;
      if (eq > 0) value = arg.slice(eq + 1);
      else { value = argv[i + 1]; i += 1; }
      if (value === undefined || value === '' || String(value).startsWith('--')) throw new BackfillArgError(`${name} needs a value.`);
      seen.set(name, String(value));
    }
  }
  const modes = ['--apply', '--restore', '--max-ids'].filter((f) => seen.has(f));
  if (modes.length > 1) throw new BackfillArgError(`Use only one of ${modes.join(', ')}.`);
  if (seen.has('--dry') && modes.length) throw new BackfillArgError(`--dry cannot be combined with ${modes[0]}.`);
  const mode = seen.has('--apply') ? 'apply' : seen.has('--restore') ? 'restore' : seen.has('--max-ids') ? 'max-ids' : 'dry';

  const opts = {
    mode,
    undo: seen.get('--undo') || null,
    restore: seen.get('--restore') || null,
    limit: seen.has('--limit') ? positiveInt('--limit', seen.get('--limit')) : Infinity,
    ws: seen.has('--ws') ? positiveInt('--ws', seen.get('--ws')) : null,
    beforeId: seen.has('--before-id') ? perTable('--before-id', seen.get('--before-id'), tables) : null,
    afterId: seen.has('--after-id') ? perTable('--after-id', seen.get('--after-id'), tables) : {},
  };
  if (opts.ws !== null && SANDBOX_WS.includes(opts.ws)) throw new BackfillArgError(`Workspace ${opts.ws} is a sandbox (6–9) and is never touched.`);
  if (mode === 'apply' && !opts.undo) throw new BackfillArgError('--apply needs --undo <file> (the old values are written there first).');
  if (mode !== 'apply' && opts.undo) throw new BackfillArgError('--undo only goes with --apply.');
  if (mode !== 'apply' && seen.has('--limit')) throw new BackfillArgError('--limit only goes with --apply.');
  if (mode === 'max-ids') {
    if (opts.beforeId || seen.has('--after-id') || opts.ws !== null) throw new BackfillArgError('--max-ids takes no other flags.');
    return opts;
  }
  if (!opts.beforeId) throw new BackfillArgError('--before-id is required (run --max-ids first, and use the ids from before the fix was deployed).');
  const missing = tables.filter((t) => opts.beforeId[t] === undefined);
  if (missing.length) throw new BackfillArgError(`--before-id needs a cutoff for every table; missing: ${missing.join(', ')}.`);
  for (const [table, after] of Object.entries(opts.afterId)) {
    if (after >= opts.beforeId[table]) throw new BackfillArgError(`--after-id ${table}=${after} is not below --before-id ${table}=${opts.beforeId[table]}.`);
  }
  return opts;
}

/** What one stored value would become: 'decode' (with next), 'unstable' (two levels deep: left alone) or 'unchanged'. */
export function planValue(value) {
  if (typeof value !== 'string') return { action: 'unchanged' };
  const next = decodeEntities(value);
  if (next === value) return { action: 'unchanged' };
  if (decodeEntities(next) !== next) return { action: 'unstable', next };
  return { action: 'decode', next };
}

/** A value's shape: letters → a, digits → 9, whitespace runs → one space, cut to 80. Never the value. */
export function shape(value) {
  const s = String(value || '');
  const at = Math.max(0, s.search(NAME_RE) - 30);
  return s.slice(at, at + 80).replace(/\p{L}/gu, 'a').replace(/\p{N}/gu, '9').replace(/\s+/g, ' ');
}

function entityNames(value) {
  return [...String(value || '').matchAll(NAME_RE)].map((m) => (m[1][0] === '#' ? (m[1][1] === 'x' || m[1][1] === 'X' ? '#x…' : '#…') : m[1]));
}

// `companion` (a sibling backfill's: the HTML column read beside the value) is
// passed on to the adapter; this script's targets have none.
const scanArgs = (opts, target) => ({
  table: target.table, column: target.column, companion: target.companion || null, ws: opts.ws,
  afterId: opts.afterId[target.table] || 0, beforeId: opts.beforeId[target.table],
});

export async function runDry(db, opts, log = () => {}) {
  const report = [];
  for (const target of TARGETS) {
    const perWs = new Map();
    const names = new Map();
    const shapes = [];
    let matched = 0; let changing = 0; let unstable = 0; let withBracket = 0; let lastId = null;
    for await (const row of db.scan(scanArgs(opts, target))) {
      matched += 1; lastId = row.id;
      const plan = planValue(row.v);
      if (plan.action === 'unstable') { unstable += 1; continue; }
      if (plan.action !== 'decode') continue;
      changing += 1;
      perWs.set(row.ws, (perWs.get(row.ws) || 0) + 1);
      if (plan.next.includes('<')) withBracket += 1;
      for (const n of entityNames(row.v)) names.set(n, (names.get(n) || 0) + 1);
      if (shapes.length < 3) shapes.push(shape(row.v));
    }
    report.push({ ...target, matched, changing, unstable, withBracket, lastId, perWs: Object.fromEntries(perWs), names: Object.fromEntries(names), shapes });
    log(`\n${target.table}.${target.column}: ${changing} would change (${matched} match the pattern; ${unstable} left alone: still coded after one decode)`);
    for (const [ws, n] of [...perWs.entries()].sort((a, b) => a[0] - b[0])) log(`  workspace ${ws}: ${n}`);
    if (changing) {
      log(`  decoded values containing "<": ${withBracket}`);
      log(`  entities: ${[...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([n, c]) => `${n} ${c}`).join(', ')}`);
      shapes.forEach((s, i) => log(`  shape ${i + 1}: ${s}`));
    }
  }
  log('\nDry run: nothing written. Add --apply --undo <new file> to write.');
  return report;
}

/**
 * What a backfill rewrites (the default: this script's entity decode). A sibling
 * backfill passes its own: `targets` ({ table, column, companion? } list), `plan(value, row)` →
 * { action: 'rewrite' | 'decode' | other, next }, `applied(old)` → exactly the
 * value the apply wrote for `old` (restore only puts a value back while the row
 * still holds that), and `verb` for the log ("decoded").
 */
export const ENTITY_SPEC = Object.freeze({
  targets: TARGETS,
  plan: planValue,
  applied: (old) => decodeEntities(old),
  verb: 'decoded',
});
const REWRITE_ACTIONS = new Set(['decode', 'rewrite']);

/**
 * `undo.append(lines)` must resolve only once the lines are durably written
 * (the script syncs the file); if it rejects, the batch's UPDATE never runs.
 */
export async function runApply(db, opts, undo, log = () => {}, spec = ENTITY_SPEC) {
  let total = 0;
  const summary = [];
  for (const target of spec.targets) {
    let done = 0; let skipped = 0; let lastId = null;
    let batch = [];
    const flush = async () => {
      if (!batch.length) return;
      const lines = batch.map((c) => `${JSON.stringify({ table: target.table, id: c.id, column: target.column, old: c.old })}\n`).join('');
      await undo.append(lines); // throws → nothing below runs for this batch
      const wrote = Number(await db.update(target.table, target.column, batch)) || 0;
      done += wrote; skipped += batch.length - wrote;
      lastId = batch[batch.length - 1].id;
      batch = [];
    };
    for await (const row of db.scan(scanArgs(opts, target))) {
      if (total + done + batch.length >= opts.limit) break;
      const plan = spec.plan(row.v, row);
      if (!REWRITE_ACTIONS.has(plan.action)) continue;
      batch.push({ id: row.id, old: row.v, next: plan.next });
      if (batch.length >= BATCH) await flush();
    }
    await flush();
    total += done;
    summary.push({ ...target, done, skipped, lastId });
    log(`${target.table}.${target.column}: ${done} ${spec.verb}${skipped ? `, ${skipped} changed meanwhile (left alone)` : ''}${lastId ? ` (last id ${lastId})` : ''}`);
    if (total >= opts.limit) { log(`--limit ${opts.limit} reached. Resume with --after-id ${target.table}=${lastId}.`); break; }
  }
  log(`Done: ${total} values ${spec.verb}.`);
  return { total, summary };
}

/** `lines` is an iterable / async iterable of undo-file lines. */
export async function runRestore(db, opts, lines, log = () => {}, spec = ENTITY_SPEC) {
  let restored = 0; let changedSince = 0; let refused = 0; let outside = 0;
  for await (const line of lines) {
    if (!String(line).trim()) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { refused += 1; continue; }
    const { table, id, column, old } = rec || {};
    if (!spec.targets.some((t) => t.table === table && t.column === column) || !Number.isInteger(id) || id <= 0 || typeof old !== 'string') { refused += 1; continue; }
    if (id >= opts.beforeId[table] || id <= (opts.afterId[table] || 0)) { outside += 1; continue; }
    // Only where the value is still exactly what the apply wrote.
    const n = Number(await db.restore(table, column, id, old, spec.applied(old))) || 0;
    if (n > 0) restored += 1; else changedSince += 1;
  }
  log(`Restored ${restored}; ${changedSince} changed since (left alone); ${outside} outside the id cutoffs; ${refused} lines refused (not a column this script owns).`);
  return { restored, changedSince, outside, refused };
}
