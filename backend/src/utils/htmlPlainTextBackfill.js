/**
 * The logic of scripts/backfill-html-plaintext.mjs (4.4.81), kept here so it is
 * tested. A few STORED plain-text values hold real HTML tags (FreshService's own
 * description_text carries markup; notes written before 4.4.81 could keep HTML
 * sent in the text field). This rewrites them as htmlToPlainText of the value.
 *
 * The strict flag parser, the apply (undo file written and synced BEFORE each
 * batch's UPDATE) and the restore are the entity backfill's
 * (utils/textEntityBackfill.js), run with this module's targets and plan. The
 * database adapter is the same shape: scan / update / restore.
 *
 * Only real markup is rewritten (review of #815): the value is read with its
 * row's HTML column (body_html / description). No HTML → the value must pass
 * the strict trigger (starts with a formatting tag, a closing block tag, or two
 * or more known tags); HTML present → the value must be that same markup
 * (equal, or the same plain text). Anything else is text with literal brackets
 * ("use <b> for bold") and is reported, never rewritten.
 *
 * Idempotent by construction: a value is rewritten only when the plain text no
 * longer looks like HTML, so a second run over the same rows changes nothing.
 * A value whose plain text still has a known tag (escaped markup that decodes to
 * tags) or comes out empty is reported and left alone.
 */
import { looksLikeRealHtml } from './htmlContent.js';
import { htmlToPlainText, storedTextIsMarkup } from './htmlText.js';
import {
  SANDBOX_WS, parseBackfillArgs, runApply, runRestore,
} from './textEntityBackfill.js';

export { SANDBOX_WS };

// `companion`: the HTML column read beside each value (row.c in the adapter).
export const HTML_TARGETS = Object.freeze([
  { table: 'tickets', column: 'description_text', companion: 'description' },
  { table: 'ticket_thread_entries', column: 'body_text', companion: 'body_html' },
  { table: 'ticket_thread_entries', column: 'content', companion: 'body_html' },
]);
export const HTML_TABLES = Object.freeze([...new Set(HTML_TARGETS.map((t) => t.table))]);

export const HTML_USAGE = [
  'Usage (values as "--flag value" or "--flag=value"):',
  '  --max-ids                                      print the highest id per table (pick the cutoff from this)',
  '  --before-id tickets=N,ticket_thread_entries=N  REQUIRED for --dry / --apply / --restore:',
  '                                                 only rows with a smaller id are read or written',
  '  [--after-id table=N,…]                         resume: only rows with a larger id (per table)',
  '  [--dry]                                        counts and shapes only (the default)',
  '  --apply --undo <new file> [--limit N]          write, the old values first to the undo file',
  '  --restore <undo file>                          put the old values back',
  '  [--ws N]                                       one workspace (never 6–9)',
].join('\n');

/** The entity backfill's strict parser, with this script's two tables. */
export function parseHtmlBackfillArgs(argv) {
  return parseBackfillArgs(argv, { tables: HTML_TABLES });
}

/**
 * What one stored value would become, given its row's HTML companion
 * (`row.c`: body_html / description). Rewritten only when the value really is
 * markup (storedTextIsMarkup): with no companion it must pass the strict
 * trigger; with one it must be the same markup (equal, or the same plain text).
 * Actions: 'rewrite' (with next), 'literal' (has a tag but reads as text with
 * literal brackets: left alone), 'unstable' (its plain text still looks like
 * HTML: left alone), 'empty' (no text would be left: left alone) or
 * 'unchanged' (no known tag).
 */
export function planHtmlValue(value, row = null) {
  if (typeof value !== 'string' || !looksLikeRealHtml(value)) return { action: 'unchanged' };
  if (!storedTextIsMarkup(value, row?.c ?? null)) return { action: 'literal' };
  const next = htmlToPlainText(value);
  if (next === value) return { action: 'unchanged' };
  if (!next.trim()) return { action: 'empty' };
  if (looksLikeRealHtml(next)) return { action: 'unstable', next };
  return { action: 'rewrite', next };
}

export const HTML_SPEC = Object.freeze({
  targets: HTML_TARGETS,
  plan: planHtmlValue,
  applied: (old) => htmlToPlainText(old),
  verb: 'rewritten as plain text',
});

const TAG_RE = /<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>/g;

/**
 * A value's shape: tags reduced to their bare name (no attributes, so no
 * addresses or links), text letters → a, digits → 9, whitespace runs → one
 * space, cut to 120. Never the value.
 */
export function htmlShape(value) {
  const s = String(value || '').slice(0, 400);
  return s
    .replace(/<\/?([a-zA-Z][a-zA-Z0-9]*)\b[^>]*>|([^<]+)/g, (whole, tag, text) => {
      if (tag) return whole.startsWith('</') ? `</${tag.toLowerCase()}>` : `<${tag.toLowerCase()}>`;
      return String(text || '').replace(/\p{L}/gu, 'a').replace(/\p{N}/gu, '9');
    })
    .replace(/\s+/g, ' ')
    .slice(0, 120);
}

function tagNames(value) {
  return [...String(value || '').matchAll(TAG_RE)].map((m) => m[1].toLowerCase());
}

const scanArgs = (opts, target) => ({
  table: target.table, column: target.column, companion: target.companion, ws: opts.ws,
  afterId: opts.afterId[target.table] || 0, beforeId: opts.beforeId[target.table],
});

/** Counts per table / column / workspace, tag names and 3 shapes per column. Writes nothing. */
export async function runHtmlDry(db, opts, log = () => {}) {
  const report = [];
  for (const target of HTML_TARGETS) {
    const perWs = new Map();
    const tags = new Map();
    const shapes = [];
    let scanned = 0; let changing = 0; let literal = 0; let unstable = 0; let empty = 0; let lastId = null;
    for await (const row of db.scan(scanArgs(opts, target))) {
      scanned += 1; lastId = row.id;
      const plan = planHtmlValue(row.v, row);
      if (plan.action === 'literal') { literal += 1; continue; }
      if (plan.action === 'unstable') { unstable += 1; continue; }
      if (plan.action === 'empty') { empty += 1; continue; }
      if (plan.action !== 'rewrite') continue;
      changing += 1;
      perWs.set(row.ws, (perWs.get(row.ws) || 0) + 1);
      for (const t of new Set(tagNames(row.v))) tags.set(t, (tags.get(t) || 0) + 1);
      if (shapes.length < 3) shapes.push(htmlShape(row.v));
    }
    report.push({ ...target, scanned, changing, literal, unstable, empty, lastId, perWs: Object.fromEntries(perWs), tags: Object.fromEntries(tags), shapes });
    log(`\n${target.table}.${target.column}: ${changing} would change (${scanned} scanned; left alone: ${literal} literal brackets, ${unstable} still HTML after one pass, ${empty} would be empty)`);
    for (const [ws, n] of [...perWs.entries()].sort((a, b) => a[0] - b[0])) log(`  workspace ${ws}: ${n}`);
    if (changing) {
      log(`  tags (values containing each): ${[...tags.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15).map(([n, c]) => `${n} ${c}`).join(', ')}`);
      shapes.forEach((s, i) => log(`  shape ${i + 1}: ${s}`));
    }
  }
  log('\nDry run: nothing written. Add --apply --undo <new file> to write.');
  return report;
}

/** The entity backfill's apply, with this script's targets and plan. */
export function runHtmlApply(db, opts, undo, log = () => {}) {
  return runApply(db, opts, undo, log, HTML_SPEC);
}

/** The entity backfill's restore, with this script's targets. */
export function runHtmlRestore(db, opts, lines, log = () => {}) {
  return runRestore(db, opts, lines, log, HTML_SPEC);
}
