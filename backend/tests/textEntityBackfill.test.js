/**
 * The text-entity backfill (scripts/backfill-text-entities.mjs → src/utils/
 * textEntityBackfill.js): strict flags, per-table id cutoffs, resume, an undo
 * file written before each UPDATE, idempotence and restore. In-memory tables,
 * invented text only.
 */
import {
  BATCH, BackfillArgError, parseBackfillArgs, planValue, runApply, runDry, runRestore,
} from '../src/utils/textEntityBackfill.js';

const CUT = '--before-id=tickets=100,ticket_thread_entries=100,mailbox_held_messages=100';

/** In-memory tables shaped like the script's Prisma adapter. */
function memoryDb(seed) {
  const tables = structuredClone(seed);
  const updates = [];
  return {
    tables,
    updates,
    async* scan({ table, column, afterId, beforeId, ws }) {
      const rows = (tables[table] || [])
        .filter((r) => r.id > afterId && r.id < beforeId && ![6, 7, 8, 9].includes(r.workspace_id) && (!ws || r.workspace_id === ws))
        .filter((r) => typeof r[column] === 'string' && /&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/.test(r[column]))
        .sort((a, b) => a.id - b.id);
      for (const r of rows) yield { id: r.id, ws: r.workspace_id, v: r[column] };
    },
    async update(table, column, changes) {
      updates.push(changes.length);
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

const seed = () => ({
  tickets: [
    { id: 1, workspace_id: 1, description_text: 'Optional claim &quot;acct&quot;' },
    { id: 2, workspace_id: 2, description_text: 'Literal &amp;quot; two levels' },
    { id: 3, workspace_id: 7, description_text: 'sandbox &quot;x&quot;' },
    { id: 4, workspace_id: 1, description_text: 'plain text' },
    { id: 150, workspace_id: 1, description_text: 'after the deploy: typed &quot; on purpose' },
  ],
  ticket_thread_entries: [
    { id: 10, workspace_id: 1, body_text: 'it&#39;s done', content: 'it&#39;s done' },
    { id: 11, workspace_id: 2, body_text: 'a &lt;b&gt; tag', content: null },
  ],
  mailbox_held_messages: [{ id: 5, workspace_id: 1, snippet: 'Hi&nbsp;there' }],
});

function memoryUndo({ failOnCall = null } = {}) {
  const lines = [];
  let calls = 0;
  return {
    lines,
    async append(text) {
      calls += 1;
      if (calls === failOnCall) throw new Error('disk full');
      lines.push(...text.split('\n').filter(Boolean));
    },
  };
}

describe('flags are strict', () => {
  const bad = (argv, re) => expect(() => parseBackfillArgs(argv)).toThrow(re);

  test('the documented forms parse, with --flag value and --flag=value', () => {
    const opts = parseBackfillArgs(['--apply', '--undo', 'u.jsonl', '--limit=50', '--ws', '1', CUT, '--after-id', 'ticket_thread_entries=10']);
    expect(opts).toMatchObject({ mode: 'apply', undo: 'u.jsonl', limit: 50, ws: 1, beforeId: { tickets: 100, ticket_thread_entries: 100, mailbox_held_messages: 100 }, afterId: { ticket_thread_entries: 10 } });
    expect(parseBackfillArgs([CUT]).mode).toBe('dry');
    expect(parseBackfillArgs(['--max-ids']).mode).toBe('max-ids');
  });

  test('unknown, repeated, valueless and malformed flags are refused', () => {
    bad(['--aply', CUT], /Unknown argument/);
    bad(['--apply', '--undo', CUT], /--undo needs a value/);
    bad(['--ws', '1', '--ws', '2', CUT], /given twice/);
    bad(['--ws', 'abc', CUT], /positive whole number/);
    bad(['--ws', '-1', CUT], /--ws needs a value|positive whole number/);
    bad(['--limit', '0', '--apply', '--undo', 'u', CUT], /positive whole number/);
    bad(['--limit', '1.5', '--apply', '--undo', 'u', CUT], /positive whole number/);
    bad(['--ws', '7', CUT], /sandbox/);
    bad(['--dry=yes', CUT], /takes no value/);
    bad(['stray'], /Unknown argument/);
  });

  test('the cutoff is required for every table; --after-id must sit below it', () => {
    bad([], /--before-id is required/);
    bad(['--before-id', 'tickets=100'], /missing: ticket_thread_entries, mailbox_held_messages/);
    bad(['--before-id', 'tickets=100,users=5'], /unknown table "users"/);
    bad(['--before-id', 'tickets=x'], /positive whole number/);
    bad([CUT, '--after-id', 'tickets=100'], /not below/);
    bad(['--restore', 'u.jsonl'], /--before-id is required/);
  });

  test('mode mix-ups are refused', () => {
    bad(['--apply', CUT], /needs --undo/);
    bad(['--apply', '--restore', 'x', '--undo', 'u', CUT], /only one of/);
    bad(['--dry', '--apply', '--undo', 'u', CUT], /cannot be combined/);
    bad(['--undo', 'u', CUT], /only goes with --apply/);
    bad(['--max-ids', CUT], /takes no other flags/);
    expect(() => parseBackfillArgs(['--nope'])).toThrow(BackfillArgError);
  });
});

describe('planValue', () => {
  test('one decode that settles is applied; two levels are left alone', () => {
    expect(planValue('a &quot;b&quot;')).toEqual({ action: 'decode', next: 'a "b"' });
    expect(planValue('&amp;quot;').action).toBe('unstable');
    expect(planValue('plain').action).toBe('unchanged');
    expect(planValue(null).action).toBe('unchanged');
  });
});

describe('dry run, apply, restore', () => {
  const opts = (extra = []) => parseBackfillArgs([...extra, CUT]);

  test('dry run counts per table and never writes; the cutoff and the sandboxes are respected', async () => {
    const db = memoryDb(seed());
    const report = await runDry(db, opts());
    const tickets = report.find((r) => r.table === 'tickets');
    expect(tickets).toMatchObject({ matched: 2, changing: 1, unstable: 1, perWs: { 1: 1 } });
    expect(tickets.shapes[0]).not.toMatch(/claim|acct/);
    expect(report.find((r) => r.column === 'body_text')).toMatchObject({ changing: 2, withBracket: 1 });
    expect(db.updates).toEqual([]);
  });

  test('apply decodes once below the cutoff, writes undo lines first, and a second run changes nothing', async () => {
    const db = memoryDb(seed());
    const undo = memoryUndo();
    const first = await runApply(db, parseBackfillArgs(['--apply', '--undo', 'u', CUT]), undo);
    expect(first.total).toBe(5);
    expect(db.tables.tickets.find((r) => r.id === 1).description_text).toBe('Optional claim "acct"');
    expect(db.tables.tickets.find((r) => r.id === 2).description_text).toBe('Literal &amp;quot; two levels');
    expect(db.tables.tickets.find((r) => r.id === 3).description_text).toBe('sandbox &quot;x&quot;');
    expect(db.tables.tickets.find((r) => r.id === 150).description_text).toBe('after the deploy: typed &quot; on purpose');
    expect(db.tables.mailbox_held_messages[0].snippet).toBe('Hi there');
    expect(undo.lines.map((l) => JSON.parse(l))).toContainEqual({ table: 'tickets', id: 1, column: 'description_text', old: 'Optional claim &quot;acct&quot;' });

    const after = structuredClone(db.tables);
    const second = await runApply(db, parseBackfillArgs(['--apply', '--undo', 'u2', CUT]), memoryUndo());
    expect(second.total).toBe(0);
    expect(db.tables).toEqual(after);
  });

  test('--after-id resumes past rows already done; --limit stops early', async () => {
    const db = memoryDb(seed());
    const limited = await runApply(db, parseBackfillArgs(['--apply', '--undo', 'u', '--limit', '1', CUT]), memoryUndo());
    expect(limited.total).toBe(1);
    const resumed = await runApply(db, parseBackfillArgs(['--apply', '--undo', 'u', CUT, '--after-id', 'tickets=1']), memoryUndo());
    expect(resumed.total).toBe(4);
  });

  test('if the undo write fails, that batch is never written', async () => {
    const db = memoryDb(seed());
    await expect(runApply(db, parseBackfillArgs(['--apply', '--undo', 'u', CUT]), memoryUndo({ failOnCall: 1 }))).rejects.toThrow('disk full');
    expect(db.updates).toEqual([]);
    expect(db.tables).toEqual(seed());
  });

  test('batches are at most 200 rows', async () => {
    const many = { tickets: Array.from({ length: 450 }, (_, i) => ({ id: i + 1, workspace_id: 1, description_text: `n&#39;${i}` })), ticket_thread_entries: [], mailbox_held_messages: [] };
    const db = memoryDb(many);
    await runApply(db, parseBackfillArgs(['--apply', '--undo', 'u', '--before-id', 'tickets=1000,ticket_thread_entries=1,mailbox_held_messages=1']), memoryUndo());
    expect(db.updates).toEqual([BATCH, BATCH, 50]);
  });

  test('restore puts the old values back, skips rows changed since and lines outside the cutoff, refuses foreign columns', async () => {
    const db = memoryDb(seed());
    const undo = memoryUndo();
    await runApply(db, parseBackfillArgs(['--apply', '--undo', 'u', CUT]), undo);
    db.tables.ticket_thread_entries.find((r) => r.id === 11).body_text = 'edited by an agent since';
    const lines = [
      ...undo.lines,
      JSON.stringify({ table: 'users', id: 1, column: 'email', old: 'x' }),
      JSON.stringify({ table: 'tickets', id: 500, column: 'description_text', old: 'x' }),
      'not json',
    ];
    const result = await runRestore(db, opts(['--restore', 'u']), lines);
    expect(result).toEqual({ restored: 4, changedSince: 1, outside: 1, refused: 2 });
    expect(db.tables.tickets.find((r) => r.id === 1).description_text).toBe('Optional claim &quot;acct&quot;');
    expect(db.tables.ticket_thread_entries.find((r) => r.id === 11).body_text).toBe('edited by an agent since');
  });
});
