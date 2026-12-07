import { jest } from '@jest/globals';

/**
 * 1-year log retention (logRetentionService): the delete rules, the batch
 * loop and nightly cap, children-before-parents order, the skip rules, the
 * quiet-hours slot and per-table error isolation — against a scripted
 * stand-in for Prisma's raw-SQL calls. No database is touched.
 */

const logger = { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() };
jest.unstable_mockModule('../src/utils/logger.js', () => ({ default: logger }));
jest.unstable_mockModule('../src/services/prisma.js', () => ({ default: { $transaction: jest.fn() } }));

const svc = await import('../src/services/logRetentionService.js');
const {
  prune, dryRun, maybeRunNightly, retentionDays, cutoffFor, inQuietWindow, pacificDateKey,
  __resetNightlyState, __sql, __phases, TABLES, PHASE_KEYS, PIPELINE_TRIM_COLUMNS,
  PIPELINE_TERMINAL_STATUSES, WORKFLOW_TERMINAL_STATUSES, DELIVERY_TERMINAL_STATUSES, ATTEMPT_TERMINAL_STATUSES,
} = svc;

const DAY = 86400000;
const NOW = new Date('2027-05-10T10:00:00Z'); // 03:00 (UTC-7) / 02:00 (UTC-8) in Vancouver

// ------------------------------------------------------------ scripted client
//
// script[phaseKey] = { bound: id|null, batches: [...], throwOn: 'bound'|'batch' }
//   own/steps/trim batches: { deleted, last_id, picked? }
//   runs batches: { ids: [..], children: { table: n }, removed: n }

// A bound read names the table it walks; the steps, delete and trim phases of a
// family all walk the run table, in that order.
const BOUND_OWNERS = {
  notification_workflow_runs: ['notification_workflow_step_runs', 'notification_workflow_runs', 'notification_workflow_runs:trim'],
  assignment_pipeline_runs: ['assignment_pipeline_steps', 'assignment_pipeline_runs', 'assignment_pipeline_runs:trim'],
};

function makeClient(script = {}) {
  const calls = [];
  const cursors = {};
  const boundReads = {};
  let txCount = 0;
  let current = null; // the phase the last bound read belonged to

  const nextBatch = (table) => {
    cursors[table] = (cursors[table] || 0) + 1;
    return (script[table]?.batches || [])[cursors[table] - 1] || null;
  };

  let currentRuns = null;
  const tx = {
    $executeRawUnsafe: jest.fn(async (sql, ...params) => {
      calls.push({ kind: 'exec', sql, params, tx: txCount });
      if (/^SET /.test(sql)) return 0;
      const del = sql.match(/^DELETE FROM (\w+)/);
      if (!del) return 0;
      const table = del[1];
      if (currentRuns && table === currentRuns.table) return currentRuns.batch.removed ?? currentRuns.batch.ids.length;
      return currentRuns?.batch?.children?.[table] ?? 0;
    }),
    $queryRawUnsafe: jest.fn(async (sql, ...params) => {
      calls.push({ kind: 'query', sql, params, tx: txCount });
      const boundOf = sql.match(/^SELECT id FROM (\w+) WHERE/);
      if (boundOf) {
        const walked = boundOf[1];
        boundReads[walked] = (boundReads[walked] || 0) + 1;
        const table = BOUND_OWNERS[walked] ? BOUND_OWNERS[walked][boundReads[walked] - 1] : walked;
        current = table;
        if (script[table]?.throwOn === 'bound') throw new Error(`boom on ${table}`);
        const b = script[table]?.bound;
        return b === undefined || b === null ? [] : [{ id: b }];
      }
      const countOf = sql.match(/^SELECT count\(\*\)::int AS n FROM (\w+)/);
      if (countOf) return [{ n: script[countOf[1]]?.count ?? 0 }];
      const table = current;
      if (script[table]?.throwOn === 'batch') throw new Error(`batch failed on ${table}`);
      const batch = nextBatch(table);
      if (sql.startsWith('SELECT') && /FOR UPDATE OF/.test(sql)) {
        currentRuns = batch ? { table, batch } : null;
        return (batch?.ids || []).map((id) => ({ id }));
      }
      if (!batch) return [{ deleted: 0, last_id: null, picked: 0 }];
      return [batch];
    }),
  };
  const client = {
    $transaction: jest.fn(async (fn) => {
      txCount += 1;
      try { return await fn(tx); } finally { currentRuns = null; }
    }),
  };
  // script.__cursor: stored app_settings value (string), or { throws: true }; absent = no appSettings model.
  if (script.__cursor !== undefined) {
    client.appSettings = {
      findUnique: jest.fn(async () => {
        if (script.__cursor?.throws) throw new Error('settings down');
        return script.__cursor === null ? null : { value: script.__cursor };
      }),
      upsert: jest.fn(async () => ({})),
    };
  }
  return { client, tx, calls, get txCount() { return txCount; } };
}

const quiet = { sleep: jest.fn(async () => {}), logger };

beforeEach(() => {
  jest.clearAllMocks();
  __resetNightlyState();
});

// ------------------------------------------------------------ settings

describe('retention window', () => {
  test('365 days by default; env override with a floor of 90', () => {
    expect(retentionDays({})).toBe(365);
    expect(retentionDays({ LOG_RETENTION_DAYS: '' })).toBe(365);
    expect(retentionDays({ LOG_RETENTION_DAYS: '400' })).toBe(400);
    expect(retentionDays({ LOG_RETENTION_DAYS: '3650' })).toBe(3650);
    expect(retentionDays({ LOG_RETENTION_DAYS: '99999' })).toBe(3650);
    expect(retentionDays({ LOG_RETENTION_DAYS: '90' })).toBe(90);
    expect(retentionDays({ LOG_RETENTION_DAYS: '30' })).toBe(90);
    expect(retentionDays({ LOG_RETENTION_DAYS: '0' })).toBe(90);
    expect(retentionDays({ LOG_RETENTION_DAYS: '-5' })).toBe(90);
    expect(retentionDays({ LOG_RETENTION_DAYS: 'a year' })).toBe(365);
    expect(retentionDays({ LOG_RETENTION_DAYS: '180.5' })).toBe(365);
  });

  test('cutoff is now minus the days, and the pass uses it', async () => {
    expect(cutoffFor(NOW, 365).toISOString()).toBe(new Date(NOW.getTime() - 365 * DAY).toISOString());
    const { client, calls } = makeClient({});
    const out = await prune(NOW, { ...quiet, client, env: { LOG_RETENTION_DAYS: '30' } });
    expect(out.days).toBe(90);
    const expected = new Date(NOW.getTime() - 90 * DAY).toISOString();
    const boundCalls = calls.filter((c) => c.sql.startsWith('SELECT id FROM'));
    expect(boundCalls).toHaveLength(PHASE_KEYS.length);
    for (const c of boundCalls) expect(c.params[0]).toBe(expected);
  });
});

describe('quiet hours (America/Vancouver)', () => {
  // Times chosen so the answer is the same with UTC-7 (permanent, 2026e data) or UTC-8.
  test('inside 01:00–05:00 only', () => {
    expect(inQuietWindow(new Date('2027-05-10T10:00:00Z'))).toBe(true); // 03:00 / 02:00
    expect(inQuietWindow(new Date('2027-05-10T07:30:00Z'))).toBe(false); // 00:30 / 23:30
    expect(inQuietWindow(new Date('2027-05-10T13:30:00Z'))).toBe(false); // 06:30 / 05:30
    expect(inQuietWindow(new Date('2027-05-10T20:00:00Z'))).toBe(false); // afternoon
  });

  test('the night key is the Vancouver date', () => {
    expect(pacificDateKey(new Date('2027-05-10T10:00:00Z'))).toBe('2027-05-10');
    expect(pacificDateKey(new Date('2027-05-10T06:00:00Z'))).toBe('2027-05-09'); // 23:00 / 22:00 the day before
  });

  test('one pass per night, only in the window, never when disabled', async () => {
    const { client } = makeClient({});
    const opts = { ...quiet, client, shouldStop: () => false };
    expect(await maybeRunNightly(new Date('2027-05-10T20:00:00Z'), opts)).toBeNull(); // afternoon
    expect(await maybeRunNightly(NOW, { ...opts, enabled: false })).toBeNull();
    const first = await maybeRunNightly(NOW, opts);
    expect(first).not.toBeNull();
    expect(first.days).toBe(365);
    expect(await maybeRunNightly(new Date(NOW.getTime() + 30 * 60000), opts)).toBeNull(); // same night
    expect(await maybeRunNightly(new Date(NOW.getTime() + DAY), opts)).not.toBeNull(); // next night
  });

  test('a failing pass is not retried the same night', async () => {
    const client = { $transaction: jest.fn(async () => { throw new Error('db down'); }) };
    const opts = { ...quiet, client, shouldStop: () => false };
    const out = await maybeRunNightly(NOW, opts);
    // every table failed, and the two run tables were not even tried (their steps failed)
    expect(Object.values(out.tables).every((t) => t.error === 'db down' || /not finished tonight/.test(t.skipped))).toBe(true);
    expect(out.tables.assignment_pipeline_runs.skipped).toBeTruthy();
    expect(await maybeRunNightly(new Date(NOW.getTime() + 5 * 60000), opts)).toBeNull();
  });
});

// ------------------------------------------------------------ delete rules

describe('terminal-only and skip rules (SQL predicates)', () => {
  test('status allowlists never contain a live status', () => {
    for (const live of ['running', 'queued']) expect(PIPELINE_TERMINAL_STATUSES).not.toContain(live);
    for (const live of ['running', 'queued', 'waiting', 'awaiting_approval']) expect(WORKFLOW_TERMINAL_STATUSES).not.toContain(live);
    for (const live of ['queued', 'pending', 'retrying', 'sending', 'held']) expect(DELIVERY_TERMINAL_STATUSES).not.toContain(live);
    expect(ATTEMPT_TERMINAL_STATUSES).not.toContain('running');
  });

  test('pipeline run: terminal, no pending review or write-back, ticket settled, nothing outside the list points at it', () => {
    const sql = __sql.pipelineRunDeletable('r');
    expect(sql).toContain('r.created_at < $1::timestamp');
    expect(sql).toMatch(/r\.status IN \('completed', 'failed', 'failed_schema_validation', 'cancelled', 'superseded', 'skipped_stale'\)/);
    expect(sql).toContain("r.decision <> 'pending_review'");
    expect(sql).toContain("r.sync_status <> 'pending'");
    expect(sql).toMatch(/NOT EXISTS \(\s*SELECT 1 FROM tickets t\s*WHERE t\.id = r\.ticket_id/);
    for (const keeper of [
      'assignment_corrections c WHERE c.pipeline_run_id = r.id',
      'ticket_assignments ta WHERE ta.pipeline_run_id = r.id',
      'urgent_escalation_events ue WHERE ue.pipeline_run_id = r.id',
      'ticket_hand_backs hb WHERE hb.pipeline_run_id = r.id',
      'ticket_priority_events pe WHERE pe.reassessment_run_id = r.id',
    ]) expect(sql).toContain(`NOT EXISTS (SELECT 1 FROM ${keeper})`);
    // children it would cascade must all be deletable themselves
    expect(sql).toMatch(/notification_deliveries d WHERE d\.pipeline_run_id = r\.id AND NOT \(/);
    expect(sql).toContain('assignment_pipeline_steps s WHERE s.pipeline_run_id = r.id AND s.created_at >= $1::timestamp');
    expect(sql).toMatch(/ai_provider_attempts a WHERE a\.assignment_pipeline_run_id = r\.id AND NOT \(/);
  });

  test('pipeline steps go only for old, settled runs (kept runs lose only their steps)', () => {
    const sql = __sql.pipelineStepsRun('r');
    expect(sql).toContain('r.created_at < $1::timestamp');
    expect(sql).toContain("r.decision <> 'pending_review'");
    expect(sql).not.toContain('assignment_corrections');
    const phase = __phases.find((p) => p.table === 'assignment_pipeline_steps');
    expect(phase.sql).toContain('s.created_at < $1::timestamp');
  });

  test('workflow run: terminal, ticket settled, no queued delivery, proposed reply or pending ack', () => {
    const sql = __sql.workflowRunDeletable('w');
    expect(sql).toContain('w.started_at < $1::timestamp');
    expect(sql).toMatch(/w\.status IN \('completed', 'failed', 'skipped', 'coalesced', 'cancelled'\)/);
    expect(sql).toContain('w.ticket_id IS NULL OR NOT EXISTS');
    // proposed / needs_check / sending all count as pending: only sent or dismissed replies let the run go
    expect(sql).toContain("ticket_proposed_replies p WHERE p.workflow_run_id = w.id AND p.status NOT IN ('sent', 'dismissed')");
    expect(sql).toContain("auto_help_pending_acks k WHERE k.workflow_run_id = w.id AND k.status IN ('pending', 'merging')");
    expect(sql).toMatch(/notification_deliveries d WHERE d\.workflow_run_id = w\.id AND NOT \(/);
    // the steps-only rule still guards a delivery that is waiting to send
    expect(__sql.workflowStepsRun('w')).toMatch(/d\.workflow_run_id = w\.id AND d\.status NOT IN \('sent'/);
  });

  test('deliveries: final status, own age, ticket settled, parent run finished; status re-checked on the row', () => {
    const phase = __phases.find((p) => p.table === 'notification_deliveries');
    expect(phase.sql).toContain('d.created_at < $1::timestamp');
    expect(phase.sql).toMatch(/d\.status IN \('sent', 'failed', 'failed_permanent', 'skipped', 'bounced', 'mocked', 'cancelled'\)/);
    expect(phase.sql).toMatch(/NOT EXISTS \(\s*SELECT 1 FROM tickets t\s*WHERE t\.id = d\.ticket_id/);
    expect(phase.sql).toContain('d.workflow_run_id IS NULL OR EXISTS');
    expect(phase.sql).toContain('d.pipeline_run_id IS NULL OR EXISTS');
    expect(phase.sql).toMatch(/WHERE x\.id = p\.id AND x\.status IN \('sent'/);
    expect(phase.sql).toContain('(SELECT count(*) FROM picked)::int AS picked'); // the walk follows picks, not deletes
  });

  test('attempts and health events age by their own timestamp; running attempts stay', () => {
    const attempts = __phases.find((p) => p.table === 'ai_provider_attempts');
    expect(attempts.sql).toContain('a.started_at < $1::timestamp');
    expect(attempts.sql).toMatch(/a\.status IN \('succeeded', 'failed', 'cancelled'\)/);
    expect(attempts.sql).toContain('a.assignment_pipeline_run_id IS NULL OR EXISTS');
    expect(attempts.sql).toContain('a.notification_workflow_run_id IS NULL OR EXISTS');
    expect(attempts.bound).toContain('ORDER BY started_at DESC LIMIT 1');
    const health = __phases.find((p) => p.table === 'ai_provider_health_events');
    expect(health.sql).toContain('h.created_at < $1::timestamp');
    expect(health.bound).toContain('ORDER BY created_at DESC LIMIT 1');
  });

  test('a settled ticket is Resolved/Closed (registry base or label), Deleted or Spam', () => {
    const sql = __sql.pipelineRunDeletable('r');
    expect(sql).toContain("t.status NOT IN ('Resolved', 'Closed', 'Deleted', 'Spam')");
    expect(sql).toContain("sd.base_status IN ('Resolved', 'Closed')");
  });

  test('run deletes re-check eligibility and never delete a delivery that is not final', () => {
    for (const table of ['notification_workflow_runs', 'assignment_pipeline_runs']) {
      const phase = __phases.find((p) => p.table === table);
      expect(phase.pick).toMatch(/FOR UPDATE OF \w SKIP LOCKED/);
      expect(phase.remove).toMatch(/= ANY\(\$2::int\[\]\) AND /);
      const deliveries = phase.children.find((c) => c.table === 'notification_deliveries');
      expect(deliveries.sql).toContain("d.status IN ('sent'");
      expect(deliveries.sql).toContain('d.created_at < $1::timestamp');
      for (const child of phase.children) expect(child.sql).toMatch(/= ANY\(\$2::int\[\]\) AND /);
      const attempts = phase.children.find((c) => c.table === 'ai_provider_attempts');
      expect(attempts.sql).toMatch(/a\.started_at < \$1::timestamp\s*AND a\.status IN \('succeeded'/);
    }
  });
});

// ------------------------------------------------------------ mechanics

describe('batches and cap', () => {
  test('keyset batches, shrinking last batch, nightly cap, pause between batches', async () => {
    const { client, calls } = makeClient({
      ai_provider_health_events: {
        bound: 99999,
        batches: [
          { deleted: 2000, last_id: 2100 },
          { deleted: 2000, last_id: 4300 },
          { deleted: 1000, last_id: 5400 },
          { deleted: 2000, last_id: 9000 }, // never reached: cap
        ],
      },
    });
    const sleep = jest.fn(async () => {});
    const out = await prune(NOW, { client, logger, sleep, maxRowsPerTable: 5000, batchSize: 2000 });
    const h = out.tables.ai_provider_health_events;
    expect(h).toMatchObject({ deleted: 5000, batches: 3, capped: true, error: null });
    const batchCalls = calls.filter((c) => c.sql.startsWith('WITH picked AS') && c.sql.includes('ai_provider_health_events'));
    expect(batchCalls.map((c) => c.params.slice(1))).toEqual([
      [0, 99999, 2000],
      [2100, 99999, 2000],
      [4300, 99999, 1000],
    ]);
    expect(sleep).toHaveBeenCalledTimes(2);
    expect(logger.info).toHaveBeenCalledWith(expect.stringContaining('5000 ai_provider_health_events row(s) older than 365 days removed (nightly cap reached'));
  });

  test('a short batch ends the table; nothing older than the cutoff means no batch at all', async () => {
    const { client, calls } = makeClient({
      ai_provider_attempts: { bound: 500, batches: [{ deleted: 7, last_id: 480 }] },
      ai_provider_health_events: { bound: null },
    });
    const out = await prune(NOW, { ...quiet, client });
    expect(out.tables.ai_provider_attempts).toMatchObject({ deleted: 7, batches: 1, capped: false });
    expect(out.tables.ai_provider_health_events).toMatchObject({ deleted: 0, batches: 0 });
    expect(calls.some((c) => c.sql.startsWith('WITH picked AS') && c.sql.includes('ai_provider_health_events'))).toBe(false);
  });

  test('steps batches count runs for the loop and steps for the cap', async () => {
    const { client, calls } = makeClient({
      assignment_pipeline_steps: {
        bound: 800,
        batches: [
          { picked: 2, last_id: 12, deleted: 14 },
          { picked: 1, last_id: 40, deleted: 6 },
        ],
      },
    });
    const out = await prune(NOW, { ...quiet, client, runsPerStepBatch: 2 });
    expect(out.tables.assignment_pipeline_steps).toMatchObject({ deleted: 20, batches: 2, capped: false });
    const stepCalls = calls.filter((c) => c.sql.startsWith('WITH picked AS') && /DELETE FROM assignment_pipeline_steps/.test(c.sql));
    expect(stepCalls.map((c) => c.params.slice(1))).toEqual([[0, 800, 2], [12, 800, 2]]);
  });

  test('every transaction sets a statement timeout first', async () => {
    const made = makeClient({
      ai_provider_health_events: { bound: 10, batches: [{ deleted: 3, last_id: 9 }] },
      notification_workflow_runs: { bound: 10, batches: [{ ids: [4], removed: 1 }] },
    });
    await prune(NOW, { ...quiet, client: made.client, statementTimeoutMs: 15000 });
    const sets = made.calls.filter((c) => c.sql === 'SET LOCAL statement_timeout = 15000');
    expect(sets).toHaveLength(made.txCount);
    const byTx = new Map();
    for (const c of made.calls) if (!byTx.has(c.tx)) byTx.set(c.tx, c.sql);
    for (const first of byTx.values()) expect(first).toBe('SET LOCAL statement_timeout = 15000');
  });

  test('stops starting batches when told to (the window closed)', async () => {
    const { client } = makeClient({
      ai_provider_health_events: { bound: 10, batches: [{ deleted: 2000, last_id: 9 }] },
      assignment_pipeline_steps: { bound: 10 },
    });
    const out = await prune(NOW, { ...quiet, client, shouldStop: () => true });
    expect(out.tables.ai_provider_health_events).toMatchObject({ deleted: 0, stopped: true });
    expect(out.tables.assignment_pipeline_steps.stopped).toBe(true);
    expect(out.tables.assignment_pipeline_runs.skipped).toMatch(/assignment_pipeline_steps/);
  });
});

describe('order and isolation', () => {
  test('children before parents, and inside a run batch the run row goes last', async () => {
    const { client, calls } = makeClient({
      ai_provider_health_events: { bound: 9, batches: [{ deleted: 1, last_id: 1 }] },
      ai_provider_attempts: { bound: 9, batches: [{ deleted: 1, last_id: 1 }] },
      notification_workflow_step_runs: { bound: 9, batches: [{ picked: 1, last_id: 1, deleted: 3 }] },
      notification_deliveries: { bound: 9, batches: [{ deleted: 1, last_id: 1 }] },
      notification_workflow_runs: { bound: 9, batches: [{ ids: [1, 2], children: { notification_deliveries: 1 }, removed: 2 }] },
      assignment_pipeline_steps: { bound: 9, batches: [{ picked: 1, last_id: 1, deleted: 7 }] },
      assignment_pipeline_runs: { bound: 9, batches: [{ ids: [3], children: { ai_provider_attempts: 2 }, removed: 1 }] },
    });
    const out = await prune(NOW, { ...quiet, client });

    const deleted = [];
    for (const c of calls) {
      const target = (c.sql.match(/DELETE FROM (\w+)/) || [])[1];
      if (target && deleted[deleted.length - 1] !== target) deleted.push(target);
    }
    expect(deleted).toEqual([
      'ai_provider_health_events',
      'ai_provider_attempts',
      'notification_workflow_step_runs',
      'notification_deliveries',
      // run batch: steps, attempts, deliveries, then the runs
      'notification_workflow_step_runs', 'ai_provider_attempts', 'notification_deliveries', 'notification_workflow_runs',
      // steps phase, then the run batch (steps leftovers — merged with the line above — attempts, deliveries, runs)
      'assignment_pipeline_steps', 'ai_provider_attempts', 'notification_deliveries', 'assignment_pipeline_runs',
    ]);
    const pipelineDeletes = calls.filter((c) => /DELETE FROM assignment_pipeline_steps/.test(c.sql));
    expect(pipelineDeletes).toHaveLength(2); // the steps phase and the leftovers of the run batch
    // the run ids go to every child delete, and the re-checked run delete gets cutoff + ids
    const wfRemove = calls.find((c) => c.sql.startsWith('DELETE FROM notification_workflow_runs'));
    expect(wfRemove.params[1]).toEqual([1, 2]);
    const wfChild = calls.find((c) => c.sql.startsWith('DELETE FROM notification_workflow_step_runs s WHERE s.run_id = ANY'));
    expect(wfChild.params[1]).toEqual([1, 2]);
    expect(wfChild.sql).toContain('s.started_at < $1::timestamp'); // only old steps, even for a locked run

    expect(out.totals).toMatchObject({
      notification_workflow_runs: 2,
      notification_deliveries: 2, // 1 own-age + 1 with its run
      ai_provider_attempts: 3, // 1 own-age + 2 with a pipeline run
      assignment_pipeline_runs: 1,
      assignment_pipeline_steps: 7,
      notification_workflow_step_runs: 3,
    });
    expect(logger.info).toHaveBeenCalledTimes(TABLES.length);
  });

  test('run phase is skipped for the night when its steps phase hit the cap', async () => {
    const { client, calls } = makeClient({
      assignment_pipeline_steps: { bound: 9, batches: [{ picked: 1, last_id: 1, deleted: 50 }] },
      assignment_pipeline_runs: { bound: 9, batches: [{ ids: [3], removed: 1 }] },
    });
    const out = await prune(NOW, { ...quiet, client, maxRowsPerTable: 50 });
    expect(out.tables.assignment_pipeline_steps.capped).toBe(true);
    expect(out.tables.assignment_pipeline_runs).toMatchObject({ deleted: 0, skipped: 'assignment_pipeline_steps not finished tonight' });
    expect(calls.some((c) => /FROM assignment_pipeline_runs r\nWHERE[\s\S]*FOR UPDATE/.test(c.sql))).toBe(false);
  });

  test('run phase is skipped when its steps phase failed; other tables carry on', async () => {
    const { client } = makeClient({
      notification_workflow_step_runs: { bound: 9, throwOn: 'batch' },
      notification_deliveries: { bound: 9, batches: [{ deleted: 4, last_id: 8 }] },
      notification_workflow_runs: { bound: 9, batches: [{ ids: [3], removed: 1 }] },
    });
    const out = await prune(NOW, { ...quiet, client });
    expect(out.tables.notification_workflow_step_runs.error).toMatch(/batch failed/);
    expect(out.tables.notification_workflow_runs.skipped).toMatch(/notification_workflow_step_runs/);
    expect(out.tables.notification_deliveries.deleted).toBe(4);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('notification_workflow_step_runs stopped on an error'));
  });

  test('an error on one table is logged and the pass moves on; prune never throws', async () => {
    const { client } = makeClient({
      ai_provider_health_events: { throwOn: 'bound' },
      ai_provider_attempts: { bound: 9, batches: [{ deleted: 2, last_id: 3 }] },
    });
    const out = await prune(NOW, { ...quiet, client });
    expect(out.tables.ai_provider_health_events.error).toBe('boom on ai_provider_health_events');
    expect(out.tables.ai_provider_attempts.deleted).toBe(2);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledTimes(1);
    expect(logger.info).toHaveBeenCalledWith('Log retention: 2 ai_provider_attempts row(s) older than 365 days removed');
  });

  test('nothing to remove means no info line', async () => {
    const { client } = makeClient({});
    await prune(NOW, { ...quiet, client });
    expect(logger.info).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('kept runs lose their log text after a year', () => {
  const pipeTrim = () => __phases.find((p) => p.name === 'assignment_pipeline_runs:trim');
  const wfTrim = () => __phases.find((p) => p.name === 'notification_workflow_runs:trim');

  test('pipeline: only the bulky log columns, never the decision fields', () => {
    expect(PIPELINE_TRIM_COLUMNS).toEqual(['full_transcript', 'priority_writeback_payload', 'ticket_type_writeback_payload', 'category_writeback_payload']);
    const { sql } = pipeTrim();
    const setClause = sql.match(/UPDATE assignment_pipeline_runs x SET ([^\n]+)/)[1];
    expect(setClause).toBe('full_transcript = NULL, priority_writeback_payload = NULL, ticket_type_writeback_payload = NULL, category_writeback_payload = NULL');
    for (const keep of ['recommendation', 'decision', 'status', 'assigned_tech_id', 'sync_payload', 'override_reason', 'decision_note', 'non_actionable', 'rebound_from', 'updated_at']) {
      expect(setClause).not.toMatch(new RegExp(`\\b${keep}\\b`));
    }
  });

  test('pipeline: old, terminal, not awaiting review, and only rows not trimmed yet', () => {
    const pred = __sql.pipelineRunTrim('r');
    expect(pred).toContain('r.created_at < $1::timestamp');
    expect(pred).toContain("r.decision <> 'pending_review'");
    expect(pred).toContain("r.sync_status <> 'pending'");
    expect(pred).toContain('r.full_transcript IS NOT NULL OR r.priority_writeback_payload IS NOT NULL');
    expect(pipeTrim().sql).toMatch(/FOR UPDATE OF r SKIP LOCKED/);
    expect(pipeTrim().needs).toBe('assignment_pipeline_runs');
  });

  test('workflow: context cleared (NOT NULL column gets {}), idempotent, nothing pending on the run', () => {
    const { sql } = wfTrim();
    expect(sql).toContain("UPDATE notification_workflow_runs x SET event_context = '{}'::jsonb, routing_result = NULL, resume_state = NULL");
    const pred = __sql.workflowRunTrim('w');
    expect(pred).toContain('w.started_at < $1::timestamp');
    expect(pred).toMatch(/w\.status IN \('completed', 'failed', 'skipped', 'coalesced', 'cancelled'\)/);
    expect(pred).toContain("w.event_context <> '{}'::jsonb OR w.routing_result IS NOT NULL OR w.resume_state IS NOT NULL");
    expect(pred).toContain("ticket_proposed_replies p WHERE p.workflow_run_id = w.id AND p.status NOT IN ('sent', 'dismissed')");
    expect(pred).toContain("auto_help_pending_acks k WHERE k.workflow_run_id = w.id AND k.status IN ('pending', 'merging')");
    expect(pred).toMatch(/d\.status NOT IN \('sent'/); // no delivery waiting to send
    expect(wfTrim().needs).toBe('notification_workflow_runs');
  });

  test('dry-run trim counts leave out runs the delete phase would remove', () => {
    expect(pipeTrim().count).toMatch(/AND NOT \(r\.created_at < \$1::timestamp[\s\S]*assignment_corrections/);
    expect(wfTrim().count).toMatch(/AND NOT \(w\.started_at < \$1::timestamp[\s\S]*ticket_proposed_replies/);
  });

  test('trims run after the deletes, in batches, and are counted and logged', async () => {
    const { client, calls } = makeClient({
      assignment_pipeline_steps: { bound: 9, batches: [{ picked: 1, last_id: 1, deleted: 4 }] },
      assignment_pipeline_runs: { bound: 9, batches: [{ ids: [3], removed: 1 }] },
      'assignment_pipeline_runs:trim': { bound: 900, batches: [{ deleted: 2, last_id: 40 }, { deleted: 1, last_id: 70 }] },
      'notification_workflow_runs:trim': { bound: 50, batches: [{ deleted: 5, last_id: 44 }] },
    });
    const out = await prune(NOW, { ...quiet, client, trimBatchSize: 2 });
    expect(out.trimmed).toEqual({ notification_workflow_runs: 5, assignment_pipeline_runs: 3 });
    expect(out.totals.assignment_pipeline_runs).toBe(1); // trims are not deletes
    expect(out.tables['assignment_pipeline_runs:trim']).toMatchObject({ deleted: 3, batches: 2, trim: true });
    const trimCalls = calls.filter((c) => /UPDATE assignment_pipeline_runs x SET/.test(c.sql));
    expect(trimCalls.map((c) => c.params.slice(1))).toEqual([[0, 900, 2], [40, 900, 2]]);
    // the run delete (FOR UPDATE pick + DELETE) happens before the first trim UPDATE
    const runDelete = calls.findIndex((c) => c.sql.startsWith('DELETE FROM assignment_pipeline_runs'));
    expect(runDelete).toBeGreaterThan(-1);
    expect(runDelete).toBeLessThan(calls.indexOf(trimCalls[0]));
    expect(logger.info).toHaveBeenCalledWith('Log retention: 1 assignment_pipeline_runs row(s) older than 365 days removed; 3 kept assignment_pipeline_runs row(s) older than 365 days had their log text cleared');
    expect(logger.info).toHaveBeenCalledWith('Log retention: 5 kept notification_workflow_runs row(s) older than 365 days had their log text cleared');
  });

  test('trim waits a night when the run deletes did not finish', async () => {
    const { client, calls } = makeClient({
      assignment_pipeline_steps: { bound: 9, batches: [{ picked: 1, last_id: 1, deleted: 50 }] },
      'assignment_pipeline_runs:trim': { bound: 9, batches: [{ deleted: 5, last_id: 9 }] },
    });
    const out = await prune(NOW, { ...quiet, client, maxRowsPerTable: 50 });
    expect(out.tables['assignment_pipeline_runs:trim'].skipped).toBe('assignment_pipeline_runs not finished tonight');
    expect(calls.some((c) => /UPDATE assignment_pipeline_runs/.test(c.sql))).toBe(false);
  });
});

describe('dry run', () => {
  test('read-only counts per table, no deletes', async () => {
    const made = makeClient({
      notification_workflow_step_runs: { count: 450000 },
      assignment_pipeline_runs: { count: 12 },
    });
    const out = await dryRun(NOW, { ...quiet, client: made.client });
    expect(out.tables.notification_workflow_step_runs).toEqual({ deletable: 450000, cap: 50000 });
    expect(out.tables.assignment_pipeline_runs.deletable).toBe(12);
    expect(made.calls.some((c) => /DELETE/.test(c.sql))).toBe(false);
    expect(made.calls.filter((c) => c.sql === 'SET TRANSACTION READ ONLY')).toHaveLength(PHASE_KEYS.length);
    expect(out.tables['assignment_pipeline_runs:trim']).toMatchObject({ trim: true });
    expect(out.tables['notification_workflow_runs:trim']).toMatchObject({ trim: true });
    for (const c of made.calls.filter((x) => x.kind === 'query')) expect(c.sql).toMatch(/^SELECT count\(\*\)::int AS n FROM/);
  });
});

describe('noise-flag guard: the newest decided run of a ticket stays', () => {
  test('a decided run is deletable only when a newer decided run exists on the same ticket', () => {
    const sql = __sql.pipelineRunDeletable('r');
    expect(sql).toMatch(/\(r\.decided_at IS NULL OR EXISTS \(\s*SELECT 1 FROM assignment_pipeline_runs r2\s*WHERE r2\.ticket_id = r\.ticket_id AND r2\.decided_at IS NOT NULL AND r2\.id > r\.id\)\)/);
    // the same run is still trimmed: the trim rule has no such condition
    expect(__sql.pipelineRunTrim('r')).not.toContain('r2.decided_at');
    // and the dry-run trim count includes it (NOT deletable)
    const trim = __phases.find((p) => p.name === 'assignment_pipeline_runs:trim');
    expect(trim.count).toContain('r2.id > r.id');
  });
});

describe('settings from the environment', () => {
  test('nightly cap: 50,000 by default, env override, sane bounds', () => {
    expect(svc.nightlyCap({})).toBe(50000);
    expect(svc.nightlyCap({ LOG_RETENTION_NIGHTLY_CAP: '20000' })).toBe(20000);
    expect(svc.nightlyCap({ LOG_RETENTION_NIGHTLY_CAP: '0' })).toBe(50000);
    expect(svc.nightlyCap({ LOG_RETENTION_NIGHTLY_CAP: 'lots' })).toBe(50000);
    expect(svc.nightlyCap({ LOG_RETENTION_NIGHTLY_CAP: '5000000' })).toBe(1000000);
  });

  test('the cap from the environment is what the pass uses', async () => {
    const { client } = makeClient({ ai_provider_health_events: { bound: 99, batches: [{ deleted: 3, last_id: 3 }, { deleted: 2, last_id: 9 }] } });
    const out = await prune(NOW, { ...quiet, client, batchSize: 3, env: { LOG_RETENTION_NIGHTLY_CAP: '3' } });
    expect(out.tables.ai_provider_health_events).toMatchObject({ deleted: 3, capped: true, batches: 1 });
  });

  test('kill switch reads like ENABLE_SCHEDULED_SYNC (false/0/off/no, any case)', () => {
    expect(svc.logRetentionEnabled({})).toBe(true);
    expect(svc.logRetentionEnabled({ LOG_RETENTION_ENABLED: '  ' })).toBe(true);
    for (const on of ['true', 'TRUE', '1', 'yes', 'On']) expect(svc.logRetentionEnabled({ LOG_RETENTION_ENABLED: on })).toBe(true);
    for (const off of ['false', 'False', '0', 'off', 'OFF', 'no', 'No ']) expect(svc.logRetentionEnabled({ LOG_RETENTION_ENABLED: off })).toBe(false);
  });

  test('the nightly slot obeys the kill switch', async () => {
    const { client } = makeClient({});
    const opts = { ...quiet, client, shouldStop: () => false };
    expect(await maybeRunNightly(NOW, { ...opts, env: { LOG_RETENTION_ENABLED: 'Off' } })).toBeNull();
    expect(client.$transaction).not.toHaveBeenCalled();
    expect(await maybeRunNightly(NOW, { ...opts, env: {} })).not.toBeNull();
  });

  test('pause is at least 250 ms and at least as long as the batch took', async () => {
    const { client, tx } = makeClient({
      ai_provider_health_events: { bound: 99, batches: [{ deleted: 2, last_id: 2 }, { deleted: 2, last_id: 4 }, { deleted: 0, last_id: null }] },
    });
    const sleep = jest.fn(async () => {});
    // first batch quick, second slow (~60 ms)
    let n = 0;
    const real = tx.$queryRawUnsafe.getMockImplementation();
    tx.$queryRawUnsafe.mockImplementation(async (sql, ...p) => {
      if (sql.startsWith('WITH picked AS') && /ai_provider_health_events/.test(sql)) {
        n += 1;
        if (n === 2) await new Promise((r) => { setTimeout(r, 60); });
      }
      return real(sql, ...p);
    });
    await prune(NOW, { client, logger, sleep, batchSize: 2 });
    expect(sleep.mock.calls[0][0]).toBe(250);
    expect(sleep.mock.calls[1][0]).toBeGreaterThanOrEqual(250);
    const { client: slowClient, tx: slowTx } = makeClient({
      ai_provider_health_events: { bound: 99, batches: [{ deleted: 2, last_id: 2 }, { deleted: 0, last_id: null }] },
    });
    const slowReal = slowTx.$queryRawUnsafe.getMockImplementation();
    slowTx.$queryRawUnsafe.mockImplementation(async (sql, ...p) => {
      if (sql.startsWith('WITH picked AS') && /ai_provider_health_events/.test(sql)) await new Promise((r) => { setTimeout(r, 40); });
      return slowReal(sql, ...p);
    });
    const slowSleep = jest.fn(async () => {});
    await prune(NOW, { client: slowClient, logger, sleep: slowSleep, batchSize: 2, pauseMs: 1 });
    expect(slowSleep.mock.calls[0][0]).toBeGreaterThanOrEqual(30); // the batch's own duration, not the 1 ms floor
  });

  test('dryRun never throws, even when the cutoff cannot be computed', async () => {
    const { client } = makeClient({});
    const out = await dryRun(NOW, { ...quiet, client, days: 'not a number' });
    expect(out.error).toBeTruthy();
    expect(client.$transaction).not.toHaveBeenCalled();
  });
});

describe('stored cursor (rows that stay are not walked every night)', () => {
  const cursorOf = (client) => JSON.parse(client.appSettings.upsert.mock.calls.at(-1)[0].update.value);
  const recent = new Date(NOW.getTime() - 2 * DAY).toISOString();

  test('a full walk stores the bound; the next night starts after it', async () => {
    const first = makeClient({ __cursor: null, ai_provider_health_events: { bound: 500, batches: [{ deleted: 3, last_id: 120 }] } });
    await prune(NOW, { ...quiet, client: first.client });
    const saved = cursorOf(first.client);
    expect(saved.phases.ai_provider_health_events).toBe(500); // walked to the bound
    expect(saved.days).toBe(365);
    expect(first.client.appSettings.upsert.mock.calls[0][0].where).toEqual({ key: 'log_retention_cursor' });

    const second = makeClient({
      __cursor: JSON.stringify({ ...saved, resetAt: recent }),
      ai_provider_health_events: { bound: 640, batches: [{ deleted: 1, last_id: 600 }] },
      ai_provider_attempts: { bound: 50 },
    });
    await prune(NOW, { ...quiet, client: second.client });
    const batch = second.calls.find((c) => c.sql.startsWith('WITH picked AS') && /ai_provider_health_events/.test(c.sql));
    expect(batch.params.slice(1, 3)).toEqual([500, 640]); // after the stored mark
    expect(cursorOf(second.client).phases.ai_provider_health_events).toBe(640);
  });

  test('a mark at or past the bound skips the walk entirely', async () => {
    const made = makeClient({
      __cursor: JSON.stringify({ resetAt: recent, days: 365, phases: { assignment_pipeline_runs: 900, 'assignment_pipeline_runs:trim': 900 } }),
      assignment_pipeline_runs: { bound: 900, batches: [{ ids: [5], removed: 1 }] },
      'assignment_pipeline_runs:trim': { bound: 900, batches: [{ deleted: 5, last_id: 9 }] },
    });
    const out = await prune(NOW, { ...quiet, client: made.client });
    expect(out.tables.assignment_pipeline_runs.batches).toBe(0);
    expect(out.tables['assignment_pipeline_runs:trim'].batches).toBe(0);
    expect(made.calls.some((c) => /FROM assignment_pipeline_runs r\nWHERE[\s\S]*FOR UPDATE/.test(c.sql))).toBe(false);
  });

  test('capped: the mark is the last id reached, so tomorrow resumes there', async () => {
    const made = makeClient({
      __cursor: null,
      ai_provider_health_events: { bound: 999, batches: [{ deleted: 2, last_id: 40 }, { deleted: 2, last_id: 80 }] },
    });
    await prune(NOW, { ...quiet, client: made.client, batchSize: 2, maxRowsPerTable: 4 });
    expect(cursorOf(made.client).phases.ai_provider_health_events).toBe(80);
  });

  test('a failed phase keeps its old mark', async () => {
    const made = makeClient({
      __cursor: JSON.stringify({ resetAt: recent, days: 365, phases: { ai_provider_health_events: 77 } }),
      ai_provider_health_events: { bound: 999, throwOn: 'batch' },
    });
    await prune(NOW, { ...quiet, client: made.client });
    expect(cursorOf(made.client).phases.ai_provider_health_events).toBe(77);
  });

  test('marks reset weekly, when the retention days change, and when unreadable', async () => {
    const old = new Date(NOW.getTime() - 8 * DAY).toISOString();
    for (const stored of [
      JSON.stringify({ resetAt: old, days: 365, phases: { ai_provider_health_events: 400 } }),
      JSON.stringify({ resetAt: recent, days: 400, phases: { ai_provider_health_events: 400 } }),
      'not json',
      { throws: true },
    ]) {
      const made = makeClient({ __cursor: stored, ai_provider_health_events: { bound: 500, batches: [{ deleted: 1, last_id: 10 }] } });
      // eslint-disable-next-line no-await-in-loop
      await prune(NOW, { ...quiet, client: made.client });
      const batch = made.calls.find((c) => c.sql.startsWith('WITH picked AS') && /ai_provider_health_events/.test(c.sql));
      expect(batch.params[1]).toBe(0);
      const saved = cursorOf(made.client);
      expect(saved.resetAt).toBe(NOW.toISOString());
    }
  });

  test('dry run ignores the cursor (full counts) and never writes it', async () => {
    const made = makeClient({ __cursor: JSON.stringify({ resetAt: recent, days: 365, phases: { ai_provider_health_events: 400 } }) });
    await dryRun(NOW, { ...quiet, client: made.client });
    expect(made.client.appSettings.findUnique).not.toHaveBeenCalled();
    expect(made.client.appSettings.upsert).not.toHaveBeenCalled();
  });
});

describe('scheduling hook', () => {
  test('apiMaintenanceService runs the nightly pass only when started with logRetention', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../src/services/apiMaintenanceService.js', import.meta.url), 'utf8');
    expect(src).toMatch(/if \(logRetentionEnabled\) \{/);
    expect(src).toContain('logRetentionService.maybeRunNightly(now)');
    const app = (await import('node:fs')).readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
    expect(app).toContain('apiMaintenanceService.start({ logRetention: config.sync.enableScheduledSync });');
  });
});
