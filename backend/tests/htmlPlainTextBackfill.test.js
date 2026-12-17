/**
 * The HTML-to-plain-text backfill (scripts/backfill-html-plaintext.mjs →
 * src/utils/htmlPlainTextBackfill.js, on the entity backfill's parser / apply /
 * restore): the plan per value, strict flags with this script's two tables, an
 * undo file before each UPDATE, idempotence, sandboxes untouched, restore.
 * In-memory tables, invented text only.
 */
import {
  HTML_TABLES, htmlShape, parseHtmlBackfillArgs, planHtmlValue, runHtmlApply, runHtmlDry, runHtmlRestore,
} from '../src/utils/htmlPlainTextBackfill.js';
import { parseBackfillArgs } from '../src/utils/textEntityBackfill.js';

const CUT = '--before-id=tickets=100,ticket_thread_entries=100';

function memoryDb(seed) {
  const tables = structuredClone(seed);
  return {
    tables,
    async* scan({ table, column, companion, afterId, beforeId, ws }) {
      const rows = (tables[table] || [])
        .filter((r) => r.id > afterId && r.id < beforeId && ![6, 7, 8, 9].includes(r.workspace_id) && (!ws || r.workspace_id === ws))
        .filter((r) => typeof r[column] === 'string' && /<\/?[A-Za-z][A-Za-z0-9]*[\s/>]/.test(r[column]))
        .sort((a, b) => a.id - b.id);
      for (const r of rows) yield { id: r.id, ws: r.workspace_id, v: r[column], c: r[companion] ?? null };
    },
    async update(table, column, changes) {
      let n = 0;
      for (const c of changes) {
        const row = tables[table].find((r) => r.id === c.id && ![6, 7, 8, 9].includes(r.workspace_id));
        if (row && row[column] === c.old) { row[column] = c.next; n += 1; }
      }
      return n;
    },
    async restore(table, column, id, old, current) {
      const row = tables[table].find((r) => r.id === id && ![6, 7, 8, 9].includes(r.workspace_id));
      if (row && row[column] === current) { row[column] = old; return 1; }
      return 0;
    },
  };
}

function memoryUndo() {
  const lines = [];
  return { lines, async append(text) { lines.push(...text.split('\n').filter(Boolean)); } };
}

const NOTE_HTML = '<p>Hello <b>team</b></p><ul><li>one</li></ul>';
const seed = () => ({
  tickets: [
    // FreshService's description_text: the same markup as the description.
    { id: 1, workspace_id: 1, description: '<div>Printer on floor 3 is jammed</div><div>Thanks</div>', description_text: '<div>Printer on floor 3 is jammed</div><div>Thanks</div>' },
    { id: 2, workspace_id: 2, description: null, description_text: 'disk < 10% free, load > 4' },
    { id: 3, workspace_id: 7, description: null, description_text: '<p>sandbox</p>' },
    { id: 4, workspace_id: 1, description: '<p>use &lt;b&gt; for bold</p>', description_text: 'use <b> for bold' },
    { id: 150, workspace_id: 1, description: null, description_text: '<p>after the deploy</p>' },
  ],
  ticket_thread_entries: [
    // The production shape: the same HTML in all three columns.
    { id: 10, workspace_id: 1, body_html: NOTE_HTML, body_text: NOTE_HTML, content: NOTE_HTML },
    { id: 11, workspace_id: 1, body_html: null, body_text: '<p><em>[Image: screen-1.png]</em></p>', content: null },
    { id: 12, workspace_id: 2, body_html: null, body_text: 'use <hostname> here', content: 'use <hostname> here' },
    { id: 13, workspace_id: 1, body_html: null, body_text: '<p>&lt;b&gt;escaped markup&lt;/b&gt;</p>', content: null },
    { id: 14, workspace_id: 1, body_html: null, body_text: '<p><br></p>', content: null },
    // Literal brackets: typed as text, no HTML; and text next to HTML that disagrees.
    { id: 15, workspace_id: 1, body_html: null, body_text: 'Please use <b> for bold\nThanks', content: 'Please use <b> for bold\nThanks' },
    { id: 16, workspace_id: 1, body_html: '<p>&lt;p&gt; starts a paragraph</p>', body_text: '<p> starts a paragraph</p>', content: null },
  ],
});

describe('planHtmlValue', () => {
  test('a value with real tags becomes htmlToPlainText of it', () => {
    expect(planHtmlValue(NOTE_HTML)).toEqual({ action: 'rewrite', next: 'Hello team\n\none' });
  });

  test('plain text, "a < b" and unknown bracket tokens are left alone', () => {
    expect(planHtmlValue('disk < 10% free, load > 4')).toEqual({ action: 'unchanged' });
    expect(planHtmlValue('use <hostname> here')).toEqual({ action: 'unchanged' });
    expect(planHtmlValue('[Image: screen-1.png]')).toEqual({ action: 'unchanged' });
    expect(planHtmlValue(null)).toEqual({ action: 'unchanged' });
  });

  test('the [Image: …] marker survives the rewrite', () => {
    expect(planHtmlValue('<p><em>[Image: screen-1.png]</em></p>')).toEqual({ action: 'rewrite', next: '[Image: screen-1.png]' });
  });

  test('escaped markup that decodes to tags is reported, not rewritten (a second pass would strip more)', () => {
    expect(planHtmlValue('<p>&lt;b&gt;escaped markup&lt;/b&gt;</p>').action).toBe('unstable');
  });

  test('a value that would come out empty is left alone', () => {
    expect(planHtmlValue('<p><br></p>')).toEqual({ action: 'empty' });
  });

  test('idempotent: the rewritten value plans as unchanged', () => {
    const { next } = planHtmlValue(NOTE_HTML);
    expect(planHtmlValue(next)).toEqual({ action: 'unchanged' });
  });

  // Review of #815: only real markup is rewritten.
  test('with no HTML companion, a value must pass the strict trigger', () => {
    for (const literal of ['use <b> for bold', 'Please use <b> for bold\nThanks', 'List<Option>', '<Button onClick>', 'Error 5 < 10 > 3 <u>', 'My signature shows <br> tags', 'Fetch failed: <title>Error</title>']) {
      expect(planHtmlValue(literal, { c: null })).toEqual({ action: 'literal' });
    }
    expect(planHtmlValue(NOTE_HTML, { c: null }).action).toBe('rewrite');
  });

  test('with an HTML companion, the value must be that same markup (equal or the same plain text)', () => {
    expect(planHtmlValue(NOTE_HTML, { c: NOTE_HTML }).action).toBe('rewrite');
    expect(planHtmlValue('Hello <b>team</b> one', { c: NOTE_HTML }).action).toBe('rewrite');
    expect(planHtmlValue('see <b>this</b>', { c: 'see <b>this</b>' })).toEqual({ action: 'rewrite', next: 'see this' });
    expect(planHtmlValue('use <b> for bold', { c: '<p>use &lt;b&gt; for bold</p>' })).toEqual({ action: 'literal' });
    expect(planHtmlValue('<p> starts a paragraph</p>', { c: '<p>&lt;p&gt; starts a paragraph</p>' })).toEqual({ action: 'literal' });
  });
});

describe('htmlShape never shows a value', () => {
  test('tags by bare name (no attributes), letters → a, digits → 9', () => {
    expect(htmlShape('<p class="x"><a href="mailto:someone@example.com">Call 555</a></p>')).toBe('<p><a>aaaa 999</a></p>');
  });
});

describe('flags: the entity parser with this script\'s two tables', () => {
  test('both cutoffs are required; the entity script\'s third table is unknown here', () => {
    expect(parseHtmlBackfillArgs([CUT])).toMatchObject({ mode: 'dry', beforeId: { tickets: 100, ticket_thread_entries: 100 } });
    expect(() => parseHtmlBackfillArgs(['--before-id=tickets=100'])).toThrow(/missing: ticket_thread_entries/);
    expect(() => parseHtmlBackfillArgs([`${CUT},mailbox_held_messages=5`])).toThrow(/unknown table "mailbox_held_messages"/);
    expect(() => parseHtmlBackfillArgs(['--ws', '8', CUT])).toThrow(/sandbox/);
    expect(() => parseHtmlBackfillArgs(['--apply', CUT])).toThrow(/--undo/);
    expect(() => parseHtmlBackfillArgs([])).toThrow(/--before-id is required/);
    expect(HTML_TABLES).toEqual(['tickets', 'ticket_thread_entries']);
  });

  test('the entity script keeps its own three tables', () => {
    expect(() => parseBackfillArgs([CUT])).toThrow(/missing: mailbox_held_messages/);
  });
});

describe('dry, apply, restore', () => {
  test('dry run counts per table / workspace and writes nothing', async () => {
    const db = memoryDb(seed());
    const lines = [];
    const report = await runHtmlDry(db, parseHtmlBackfillArgs([CUT]), (l) => lines.push(l));
    const by = Object.fromEntries(report.map((r) => [`${r.table}.${r.column}`, r]));
    expect(by['tickets.description_text']).toMatchObject({ changing: 1, literal: 1, perWs: { 1: 1 } });
    expect(by['ticket_thread_entries.body_text']).toMatchObject({ changing: 2, literal: 2, unstable: 1, empty: 1 });
    expect(by['ticket_thread_entries.content']).toMatchObject({ changing: 1, literal: 1 });
    expect(lines.join('\n')).toContain('literal brackets');
    expect(db.tables).toEqual(seed());
    expect(lines.join('\n')).not.toContain('Printer');
  });

  test('apply writes the undo file first, skips sandboxes and rows past the cutoff, and a second run changes nothing', async () => {
    const db = memoryDb(seed());
    const undo = memoryUndo();
    const opts = parseHtmlBackfillArgs(['--apply', '--undo', 'u.jsonl', CUT]);
    const { total } = await runHtmlApply(db, opts, undo);
    expect(total).toBe(4);
    expect(undo.lines).toHaveLength(4);
    expect(db.tables.ticket_thread_entries.find((r) => r.id === 10)).toMatchObject({ body_text: 'Hello team\n\none', content: 'Hello team\n\none' });
    expect(db.tables.ticket_thread_entries.find((r) => r.id === 11).body_text).toBe('[Image: screen-1.png]');
    expect(db.tables.tickets.find((r) => r.id === 3).description_text).toBe('<p>sandbox</p>');
    expect(db.tables.tickets.find((r) => r.id === 150).description_text).toBe('<p>after the deploy</p>');
    expect(db.tables.ticket_thread_entries.find((r) => r.id === 12).body_text).toBe('use <hostname> here');
    expect(db.tables.ticket_thread_entries.find((r) => r.id === 15).body_text).toBe('Please use <b> for bold\nThanks');
    expect(db.tables.ticket_thread_entries.find((r) => r.id === 16).body_text).toBe('<p> starts a paragraph</p>');
    expect(db.tables.tickets.find((r) => r.id === 4).description_text).toBe('use <b> for bold');

    const again = await runHtmlApply(db, opts, memoryUndo());
    expect(again.total).toBe(0);
  });

  test('restore puts the old values back, only where the row still holds what the apply wrote', async () => {
    const db = memoryDb(seed());
    const undo = memoryUndo();
    await runHtmlApply(db, parseHtmlBackfillArgs(['--apply', '--undo', 'u.jsonl', CUT]), undo);
    db.tables.tickets.find((r) => r.id === 1).description_text = 'edited since';
    const result = await runHtmlRestore(db, parseHtmlBackfillArgs(['--restore', 'u.jsonl', CUT]), undo.lines);
    expect(result).toMatchObject({ restored: 3, changedSince: 1 });
    expect(db.tables.ticket_thread_entries.find((r) => r.id === 10).body_text).toBe(NOTE_HTML);
    expect(db.tables.tickets.find((r) => r.id === 1).description_text).toBe('edited since');
  });
});
