/**
 * One-year retention for the operational log tables (owner decision, 7 Dec 2026).
 *
 * Every night in the quiet hours (01:00–05:00 America/Vancouver) one pass
 * deletes rows older than LOG_RETENTION_DAYS (365; env LOG_RETENTION_DAYS can
 * change it, never below 90) from:
 *
 *   ai_provider_health_events, ai_provider_attempts,
 *   notification_workflow_step_runs, notification_deliveries, notification_workflow_runs,
 *   assignment_pipeline_steps, assignment_pipeline_runs
 *
 * Safety rules (see the FK map in the PR / vault note):
 *  - Only TERMINAL rows go. A workflow run that is waiting / running / queued,
 *    a pipeline run that is queued / running / awaiting review (decision
 *    pending_review) or still has a pending FreshService write-back, and a
 *    delivery that is queued (or any status not known to be final) are kept.
 *  - Rows tied to a ticket that is still Open/Pending-based are kept: workflow
 *    run and delivery dedupe keys are what stop a time trigger (aging, SLA
 *    breach) or a requester mail from firing twice, and In-Reply-To threading
 *    reads delivery Message-IDs.
 *  - A pipeline run is never deleted while a row OUTSIDE this list points at
 *    it: assignment_corrections (would CASCADE away coaching feedback),
 *    ticket_assignments and urgent_escalation_events (would SET NULL the audit
 *    link), ticket_hand_backs and ticket_priority_events (soft links). Such a
 *    run keeps its row; only its steps (the bulk of the bytes) go.
 *  - A workflow run with a proposed reply still awaiting a person, or an
 *    Auto-help ack still pending on it, is kept.
 *  - Children go before parents: steps first (by their run), then the run,
 *    whose remaining steps / attempts / deliveries are deleted explicitly in
 *    the same transaction just before it, so no ON DELETE CASCADE does work we
 *    did not choose. A run phase is skipped for the night when its steps
 *    phase hit the cap or failed.
 *  - Runs that must stay still lose their bulky log text once old and
 *    terminal ("logs kept 1 year"), after the delete phase of their table:
 *      assignment_pipeline_runs: full_transcript, priority_/ticket_type_/
 *        category_writeback_payload -> NULL (display-only). Kept: status,
 *        decision, recommendation, assigned tech, reasons, errors, rebound
 *        data and sync_payload (ticketService._aiBypassByTicket reads
 *        syncPayload.preflightAbort for the ticket-list "handled in FS" flag).
 *      notification_workflow_runs: event_context -> '{}' (NOT NULL),
 *        routing_result and resume_state -> NULL. Dedupe, closure cooldown and
 *        stop-further read columns (dedupe_key, status, started_at), never the
 *        context; only waiting runs are resumed or coalesced from it, and the
 *        run-audit view re-renders from it only alongside send steps, which are
 *        already gone. Runs with a proposed reply or Auto-help ack still pending
 *        are left alone.
 *    Idempotent (only rows not yet trimmed); updated_at is not touched.
 *  - Noise-flag guard: the newest decided pipeline run of a ticket is never
 *    deleted (syncService keeps a ticket's stored isNoise only while a decided
 *    run exists); it is only trimmed.
 *
 * Mechanics: id-keyset batches (2,000 rows per statement; 200 runs per step
 * statement; 500 runs per trim UPDATE), at most 50,000 rows per phase per night
 * (env LOG_RETENTION_NIGHTLY_CAP), a pause between batches of at least 250 ms
 * and at least as long as the last batch took, SET LOCAL statement_timeout in
 * every transaction, a per-phase low-water mark in app_settings
 * (log_retention_cursor, reset weekly) so rows that stay are not walked every
 * night, one info line per table that changed. A failing phase logs a warning
 * and the pass moves on. Kill switch LOG_RETENTION_ENABLED (false/0/off/no).
 *
 * Accepted by the owner's 1-year decision (behaviour once data is older than a
 * year; deliberately NOT guarded here):
 *  - Analytics (Automation Ops and other pipeline/workflow history) over ranges
 *    older than a year shows partial or no run/step data.
 *  - A ticket that reopens after its runs were deleted can get a time-trigger
 *    nag (aging, SLA breach) once more, because its old dedupe run is gone.
 *  - A reply to a notification older than a year cannot thread by
 *    In-Reply-To / Message-ID (its delivery row is gone) and falls through to
 *    the subject [TP-n] / plus-address rungs.
 *  - tickets.priority_assessed_by_run_id / ticket_type_assessed_by_run_id,
 *    ticket_proposed_replies.workflow_run_id (done replies) and similar soft
 *    links (no FK) can point at a deleted run; they are display-only.
 *  - Kept runs show no transcript / write-back previews / event context once
 *    trimmed.
 */
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { pacificParts } from '../utils/quietHours.js';

export const LOG_RETENTION_DAYS = 365;
export const MIN_LOG_RETENTION_DAYS = 90;
export const MAX_LOG_RETENTION_DAYS = 3650;
export const BATCH_SIZE = 2000;
export const RUNS_PER_STEP_BATCH = 200;
export const TRIM_BATCH_SIZE = 500; // run rows whose log text is cleared per UPDATE
export const MAX_ROWS_PER_TABLE = 50_000; // per phase per night; env LOG_RETENTION_NIGHTLY_CAP
export const MAX_NIGHTLY_CAP = 1_000_000;
export const PAUSE_MS = 250; // at least; a slow batch earns a pause as long as it took
export const CURSOR_KEY = 'log_retention_cursor';
export const CURSOR_RESET_DAYS = 7;
export const STATEMENT_TIMEOUT_MS = 30_000;
export const DRY_RUN_STATEMENT_TIMEOUT_MS = 120_000;
export const QUIET_START_HOUR = 1; // 01:00 Pacific, inclusive
export const QUIET_END_HOUR = 5; // 05:00 Pacific, exclusive

const DAY_MS = 24 * 60 * 60 * 1000;
const PACIFIC = 'America/Vancouver';

// Status allowlists: anything not listed is treated as live and kept.
export const PIPELINE_TERMINAL_STATUSES = ['completed', 'failed', 'failed_schema_validation', 'cancelled', 'superseded', 'skipped_stale'];
export const WORKFLOW_TERMINAL_STATUSES = ['completed', 'failed', 'skipped', 'coalesced', 'cancelled'];
export const DELIVERY_TERMINAL_STATUSES = ['sent', 'failed', 'failed_permanent', 'skipped', 'bounced', 'mocked', 'cancelled'];
export const ATTEMPT_TERMINAL_STATUSES = ['succeeded', 'failed', 'cancelled'];
// Ticket statuses that never get automation again; the registry's Resolved/Closed bases count too.
export const SETTLED_TICKET_STATUSES = ['Resolved', 'Closed', 'Deleted', 'Spam'];

export const TABLES = [
  'ai_provider_health_events',
  'ai_provider_attempts',
  'notification_workflow_step_runs',
  'notification_deliveries',
  'notification_workflow_runs',
  'assignment_pipeline_steps',
  'assignment_pipeline_runs',
];

/** Days to keep: env LOG_RETENTION_DAYS when it is a whole number, kept within 90–3650. */
export function retentionDays(env = process.env) {
  const raw = env?.LOG_RETENTION_DAYS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return LOG_RETENTION_DAYS;
  const n = Number(String(raw).trim());
  if (!Number.isInteger(n)) return LOG_RETENTION_DAYS;
  return Math.min(MAX_LOG_RETENTION_DAYS, Math.max(MIN_LOG_RETENTION_DAYS, n));
}

/** Rows per phase per night: env LOG_RETENTION_NIGHTLY_CAP (whole number ≥ 1, at most 1,000,000), else 50,000. */
export function nightlyCap(env = process.env) {
  const raw = env?.LOG_RETENTION_NIGHTLY_CAP;
  if (raw === undefined || raw === null || String(raw).trim() === '') return MAX_ROWS_PER_TABLE;
  const n = Number(String(raw).trim());
  if (!Number.isInteger(n) || n < 1) return MAX_ROWS_PER_TABLE;
  return Math.min(MAX_NIGHTLY_CAP, n);
}

/**
 * Kill switch LOG_RETENTION_ENABLED, read the way config/index.js reads
 * ENABLE_SCHEDULED_SYNC: unset or blank = on; otherwise on only for
 * 1 / true / yes / on (any case), so false / 0 / off / no turn it off.
 */
export function logRetentionEnabled(env = process.env) {
  const raw = env?.LOG_RETENTION_ENABLED?.trim().toLowerCase();
  return raw ? ['1', 'true', 'yes', 'on'].includes(raw) : true;
}

export function cutoffFor(now = Date.now(), days = retentionDays()) {
  return new Date(new Date(now).getTime() - days * DAY_MS);
}

/** 01:00–04:59 in Vancouver (the same Intl reading as utils/quietHours.js). */
export function inQuietWindow(now = Date.now()) {
  const { hour } = pacificParts(new Date(now));
  return hour >= QUIET_START_HOUR && hour < QUIET_END_HOUR;
}

/** 'YYYY-MM-DD' of `now` in Vancouver: one pass per local night. */
export function pacificDateKey(now = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: PACIFIC, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(now));
}

// ---------------------------------------------------------------- SQL pieces
// Every list below is a constant of this module (never user input).
const list = (values) => values.map((v) => `'${v}'`).join(', ');

// $1 is always the cutoff (ISO string, compared as timestamp(3) — Prisma stores UTC wall time).
const CUTOFF = '$1::timestamp';

/** The ticket can still get automation or replies (Open/Pending base, or a label we cannot place). */
const activeTicket = (ticketIdExpr) => `EXISTS (
    SELECT 1 FROM tickets t
    WHERE t.id = ${ticketIdExpr}
      AND t.status NOT IN (${list(SETTLED_TICKET_STATUSES)})
      AND NOT EXISTS (
        SELECT 1 FROM ticket_status_definitions sd
        WHERE sd.workspace_id = t.workspace_id
          AND lower(sd.name) = lower(t.status)
          AND sd.base_status IN ('Resolved', 'Closed')))`;

/** Pipeline run is finished: terminal status, no decision waiting, no FS write-back waiting. */
const pipelineRunSettled = (r) => `${r}.status IN (${list(PIPELINE_TERMINAL_STATUSES)})
    AND (${r}.decision IS NULL OR ${r}.decision <> 'pending_review')
    AND (${r}.sync_status IS NULL OR ${r}.sync_status <> 'pending')`;

const workflowRunSettled = (w) => `${w}.status IN (${list(WORKFLOW_TERMINAL_STATUSES)})`;

/** A delivery that may go on its own merits (age, final status, ticket no longer active). */
const deliveryOwnDeletable = (d) => `${d}.created_at < ${CUTOFF}
    AND ${d}.status IN (${list(DELIVERY_TERMINAL_STATUSES)})
    AND NOT ${activeTicket(`${d}.ticket_id`)}`;

const attemptOwnDeletable = (a) => `${a}.started_at < ${CUTOFF}
    AND ${a}.status IN (${list(ATTEMPT_TERMINAL_STATUSES)})`;

// A proposed reply is done once sent or dismissed (proposed / needs_check / sending are pending);
// an Auto-help ack is pending until consumed or released.
export const PROPOSED_REPLY_DONE_STATUSES = ['sent', 'dismissed'];
export const PENDING_ACK_STATUSES = ['pending', 'merging'];

const nothingPendingOnWorkflowRun = (w) => `NOT EXISTS (SELECT 1 FROM ticket_proposed_replies p WHERE p.workflow_run_id = ${w}.id AND p.status NOT IN (${list(PROPOSED_REPLY_DONE_STATUSES)}))
    AND NOT EXISTS (SELECT 1 FROM auto_help_pending_acks k WHERE k.workflow_run_id = ${w}.id AND k.status IN (${list(PENDING_ACK_STATUSES)}))`;

/**
 * Noise-flag guard: syncService keeps a ticket's stored isNoise only while the
 * ticket has a pipeline run with decided_at set. The newest decided run (by id)
 * of each ticket is therefore never deleted (it may only be trimmed); an older
 * decided run may go because a newer one keeps the guard true.
 */
const notNewestDecidedRun = (r) => `(${r}.decided_at IS NULL OR EXISTS (
      SELECT 1 FROM assignment_pipeline_runs r2
      WHERE r2.ticket_id = ${r}.ticket_id AND r2.decided_at IS NOT NULL AND r2.id > ${r}.id))`;

const SQL = {
  healthEvents: {
    pred: (h) => `${h}.created_at < ${CUTOFF}`,
  },
  attempts: {
    pred: (a) => `${attemptOwnDeletable(a)}
    AND (${a}.assignment_pipeline_run_id IS NULL OR EXISTS (
      SELECT 1 FROM assignment_pipeline_runs r WHERE r.id = ${a}.assignment_pipeline_run_id AND ${pipelineRunSettled('r')}))
    AND (${a}.notification_workflow_run_id IS NULL OR EXISTS (
      SELECT 1 FROM notification_workflow_runs w WHERE w.id = ${a}.notification_workflow_run_id AND ${workflowRunSettled('w')}))`,
    // Re-checked on the row being deleted (READ COMMITTED re-evaluates outer quals on a concurrent update).
    rowCheck: (a) => `${a}.status IN (${list(ATTEMPT_TERMINAL_STATUSES)})`,
  },
  deliveries: {
    pred: (d) => `${deliveryOwnDeletable(d)}
    AND (${d}.workflow_run_id IS NULL OR EXISTS (
      SELECT 1 FROM notification_workflow_runs w WHERE w.id = ${d}.workflow_run_id AND ${workflowRunSettled('w')}))
    AND (${d}.pipeline_run_id IS NULL OR EXISTS (
      SELECT 1 FROM assignment_pipeline_runs r WHERE r.id = ${d}.pipeline_run_id AND ${pipelineRunSettled('r')}))`,
    rowCheck: (d) => `${d}.status IN (${list(DELIVERY_TERMINAL_STATUSES)})`,
  },
  /** Workflow run whose step rows may go: old, terminal, no delivery still waiting to send. */
  workflowStepsRun: (w) => `${w}.started_at < ${CUTOFF}
    AND ${workflowRunSettled(w)}
    AND NOT EXISTS (
      SELECT 1 FROM notification_deliveries d
      WHERE d.workflow_run_id = ${w}.id AND d.status NOT IN (${list(DELIVERY_TERMINAL_STATUSES)}))`,
  /** Workflow run whose row may go. */
  workflowRunDeletable: (w) => `${w}.started_at < ${CUTOFF}
    AND ${workflowRunSettled(w)}
    AND (${w}.ticket_id IS NULL OR NOT ${activeTicket(`${w}.ticket_id`)})
    AND NOT EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.workflow_run_id = ${w}.id AND NOT (${deliveryOwnDeletable('d')}))
    AND NOT EXISTS (SELECT 1 FROM notification_workflow_step_runs s WHERE s.run_id = ${w}.id AND s.started_at >= ${CUTOFF})
    AND NOT EXISTS (SELECT 1 FROM ai_provider_attempts a WHERE a.notification_workflow_run_id = ${w}.id AND NOT (${attemptOwnDeletable('a')}))
    AND ${nothingPendingOnWorkflowRun(w)}`,
  /** Pipeline run whose step rows may go: old and settled (it may still be kept as a row). */
  pipelineStepsRun: (r) => `${r}.created_at < ${CUTOFF}
    AND ${pipelineRunSettled(r)}`,
  /** Pipeline run whose row may go. */
  pipelineRunDeletable: (r) => `${r}.created_at < ${CUTOFF}
    AND ${pipelineRunSettled(r)}
    AND NOT ${activeTicket(`${r}.ticket_id`)}
    AND NOT EXISTS (SELECT 1 FROM assignment_corrections c WHERE c.pipeline_run_id = ${r}.id)
    AND NOT EXISTS (SELECT 1 FROM ticket_assignments ta WHERE ta.pipeline_run_id = ${r}.id)
    AND NOT EXISTS (SELECT 1 FROM urgent_escalation_events ue WHERE ue.pipeline_run_id = ${r}.id)
    AND NOT EXISTS (SELECT 1 FROM ticket_hand_backs hb WHERE hb.pipeline_run_id = ${r}.id)
    AND NOT EXISTS (SELECT 1 FROM ticket_priority_events pe WHERE pe.reassessment_run_id = ${r}.id)
    AND NOT EXISTS (SELECT 1 FROM notification_deliveries d WHERE d.pipeline_run_id = ${r}.id AND NOT (${deliveryOwnDeletable('d')}))
    AND NOT EXISTS (SELECT 1 FROM assignment_pipeline_steps s WHERE s.pipeline_run_id = ${r}.id AND s.created_at >= ${CUTOFF})
    AND NOT EXISTS (SELECT 1 FROM ai_provider_attempts a WHERE a.assignment_pipeline_run_id = ${r}.id AND NOT (${attemptOwnDeletable('a')}))
    AND ${notNewestDecidedRun(r)}`,
};

// Bulky log columns trimmed on runs that stay (never the decision fields).
export const PIPELINE_TRIM_COLUMNS = ['full_transcript', 'priority_writeback_payload', 'ticket_type_writeback_payload', 'category_writeback_payload'];
export const WORKFLOW_TRIM_SET = "event_context = '{}'::jsonb, routing_result = NULL, resume_state = NULL";

/** Kept pipeline run with log text left to trim: old, settled, not trimmed yet. */
SQL.pipelineRunTrim = (r) => `${SQL.pipelineStepsRun(r)}
    AND (${PIPELINE_TRIM_COLUMNS.map((c) => `${r}.${c} IS NOT NULL`).join(' OR ')})`;

/** Kept workflow run with context left to trim: old, terminal, nothing pending on it, not trimmed yet. */
SQL.workflowRunTrim = (w) => `${SQL.workflowStepsRun(w)}
    AND ${nothingPendingOnWorkflowRun(w)}
    AND (${w}.event_context <> '{}'::jsonb OR ${w}.routing_result IS NOT NULL OR ${w}.resume_state IS NOT NULL)`;

export const __sql = SQL; // tests read the predicates

/** Newest id older than the cutoff, read through the age index (bounds the keyset scan). */
function boundSql(table, ageCol) {
  return `SELECT id FROM ${table} WHERE ${ageCol} < ${CUTOFF} ORDER BY ${ageCol} DESC LIMIT 1`;
}

/**
 * One own-age batch: pick up to $4 rows with id in ($2, $3], delete them (the
 * row-local check re-evaluated on the row), report rows picked, last picked id
 * and rows deleted. "Picked" drives the walk, so a row dropped by the re-check
 * never makes the walk look finished early.
 */
function ownAgeDeleteSql(table, alias, pred, rowCheck = null) {
  return `WITH picked AS (
  SELECT ${alias}.id FROM ${table} ${alias}
  WHERE ${pred(alias)}
    AND ${alias}.id > $2::int AND ${alias}.id <= $3::int
  ORDER BY ${alias}.id
  LIMIT $4::int
), gone AS (
  DELETE FROM ${table} x
  USING picked p
  WHERE x.id = p.id${rowCheck ? ` AND ${rowCheck('x')}` : ''}
  RETURNING x.id
)
SELECT (SELECT count(*) FROM picked)::int AS picked,
       (SELECT max(id) FROM picked) AS last_id,
       (SELECT count(*) FROM gone)::int AS deleted`;
}

/** Steps of up to $4 settled runs with id in ($2, $3]; reports runs picked, last run id, steps deleted. */
function stepsByRunSql({ runTable, runAlias, runPred, stepTable, stepFk, stepAgeCol }) {
  return `WITH picked AS (
  SELECT ${runAlias}.id FROM ${runTable} ${runAlias}
  WHERE ${runPred(runAlias)}
    AND ${runAlias}.id > $2::int AND ${runAlias}.id <= $3::int
    AND EXISTS (SELECT 1 FROM ${stepTable} s0 WHERE s0.${stepFk} = ${runAlias}.id AND s0.${stepAgeCol} < ${CUTOFF})
  ORDER BY ${runAlias}.id
  LIMIT $4::int
), gone AS (
  DELETE FROM ${stepTable} s USING picked p
  WHERE s.${stepFk} = p.id AND s.${stepAgeCol} < ${CUTOFF}
  RETURNING s.id
)
SELECT (SELECT count(*) FROM picked)::int AS picked,
       (SELECT max(id) FROM picked) AS last_id,
       (SELECT count(*) FROM gone)::int AS deleted`;
}

/** One trim batch on runs that stay: up to $4 rows with id in ($2, $3]; same result shape as a delete batch. */
function trimSql(table, alias, pred, setClause) {
  return `WITH picked AS (
  SELECT ${alias}.id FROM ${table} ${alias}
  WHERE ${pred(alias)}
    AND ${alias}.id > $2::int AND ${alias}.id <= $3::int
  ORDER BY ${alias}.id
  LIMIT $4::int
  FOR UPDATE OF ${alias} SKIP LOCKED
), done AS (
  UPDATE ${table} x SET ${setClause}
  FROM picked p
  WHERE x.id = p.id
  RETURNING x.id
)
SELECT count(*)::int AS deleted, max(id) AS last_id FROM done`;
}

function pickRunsSql(runTable, alias, pred) {
  return `SELECT ${alias}.id FROM ${runTable} ${alias}
WHERE ${pred(alias)}
  AND ${alias}.id > $2::int AND ${alias}.id <= $3::int
ORDER BY ${alias}.id
LIMIT $4::int
FOR UPDATE OF ${alias} SKIP LOCKED`;
}

// ---------------------------------------------------------------- phases

const PHASES = [
  {
    table: 'ai_provider_health_events',
    kind: 'own',
    bound: boundSql('ai_provider_health_events', 'created_at'),
    sql: ownAgeDeleteSql('ai_provider_health_events', 'h', SQL.healthEvents.pred),
    count: `SELECT count(*)::int AS n FROM ai_provider_health_events h WHERE ${SQL.healthEvents.pred('h')}`,
  },
  {
    table: 'ai_provider_attempts',
    kind: 'own',
    bound: boundSql('ai_provider_attempts', 'started_at'),
    sql: ownAgeDeleteSql('ai_provider_attempts', 'a', SQL.attempts.pred, SQL.attempts.rowCheck),
    count: `SELECT count(*)::int AS n FROM ai_provider_attempts a WHERE ${SQL.attempts.pred('a')}`,
  },
  {
    table: 'notification_workflow_step_runs',
    kind: 'steps',
    family: 'workflow',
    bound: boundSql('notification_workflow_runs', 'started_at'),
    sql: stepsByRunSql({
      runTable: 'notification_workflow_runs', runAlias: 'w', runPred: SQL.workflowStepsRun,
      stepTable: 'notification_workflow_step_runs', stepFk: 'run_id', stepAgeCol: 'started_at',
    }),
    count: `SELECT count(*)::int AS n FROM notification_workflow_step_runs s
JOIN notification_workflow_runs w ON w.id = s.run_id
WHERE s.started_at < ${CUTOFF} AND ${SQL.workflowStepsRun('w')}`,
  },
  {
    table: 'notification_deliveries',
    kind: 'own',
    bound: boundSql('notification_deliveries', 'created_at'),
    sql: ownAgeDeleteSql('notification_deliveries', 'd', SQL.deliveries.pred, SQL.deliveries.rowCheck),
    count: `SELECT count(*)::int AS n FROM notification_deliveries d WHERE ${SQL.deliveries.pred('d')}`,
  },
  {
    table: 'notification_workflow_runs',
    kind: 'runs',
    family: 'workflow',
    needs: 'notification_workflow_step_runs',
    bound: boundSql('notification_workflow_runs', 'started_at'),
    pick: pickRunsSql('notification_workflow_runs', 'w', SQL.workflowRunDeletable),
    // Children of the picked runs, deleted explicitly before the runs ($1 = ids).
    children: [
      { table: 'notification_workflow_step_runs', sql: `DELETE FROM notification_workflow_step_runs s WHERE s.run_id = ANY($2::int[]) AND s.started_at < ${CUTOFF}` },
      { table: 'ai_provider_attempts', sql: `DELETE FROM ai_provider_attempts a WHERE a.notification_workflow_run_id = ANY($2::int[]) AND ${attemptOwnDeletable('a')}` },
      { table: 'notification_deliveries', sql: `DELETE FROM notification_deliveries d WHERE d.workflow_run_id = ANY($2::int[]) AND ${deliveryOwnDeletable('d')}` },
    ],
    // $1 = cutoff, $2 = ids; eligibility re-checked at delete time.
    remove: `DELETE FROM notification_workflow_runs w WHERE w.id = ANY($2::int[]) AND ${SQL.workflowRunDeletable('w')}`,
    count: `SELECT count(*)::int AS n FROM notification_workflow_runs w WHERE ${SQL.workflowRunDeletable('w')}`,
  },
  {
    // Runs that stay: clear the event context / routing once a year old (after the deletes).
    name: 'notification_workflow_runs:trim',
    table: 'notification_workflow_runs',
    kind: 'trim',
    needs: 'notification_workflow_runs',
    bound: boundSql('notification_workflow_runs', 'started_at'),
    sql: trimSql('notification_workflow_runs', 'w', SQL.workflowRunTrim, WORKFLOW_TRIM_SET),
    // Dry run: only rows the delete phase would leave behind.
    count: `SELECT count(*)::int AS n FROM notification_workflow_runs w WHERE ${SQL.workflowRunTrim('w')}
  AND NOT (${SQL.workflowRunDeletable('w')})`,
  },
  {
    table: 'assignment_pipeline_steps',
    kind: 'steps',
    family: 'pipeline',
    bound: boundSql('assignment_pipeline_runs', 'created_at'),
    sql: stepsByRunSql({
      runTable: 'assignment_pipeline_runs', runAlias: 'r', runPred: SQL.pipelineStepsRun,
      stepTable: 'assignment_pipeline_steps', stepFk: 'pipeline_run_id', stepAgeCol: 'created_at',
    }),
    count: `SELECT count(*)::int AS n FROM assignment_pipeline_steps s
JOIN assignment_pipeline_runs r ON r.id = s.pipeline_run_id
WHERE s.created_at < ${CUTOFF} AND ${SQL.pipelineStepsRun('r')}`,
  },
  {
    table: 'assignment_pipeline_runs',
    kind: 'runs',
    family: 'pipeline',
    needs: 'assignment_pipeline_steps',
    bound: boundSql('assignment_pipeline_runs', 'created_at'),
    pick: pickRunsSql('assignment_pipeline_runs', 'r', SQL.pipelineRunDeletable),
    children: [
      { table: 'assignment_pipeline_steps', sql: `DELETE FROM assignment_pipeline_steps s WHERE s.pipeline_run_id = ANY($2::int[]) AND s.created_at < ${CUTOFF}` },
      { table: 'ai_provider_attempts', sql: `DELETE FROM ai_provider_attempts a WHERE a.assignment_pipeline_run_id = ANY($2::int[]) AND ${attemptOwnDeletable('a')}` },
      { table: 'notification_deliveries', sql: `DELETE FROM notification_deliveries d WHERE d.pipeline_run_id = ANY($2::int[]) AND ${deliveryOwnDeletable('d')}` },
    ],
    remove: `DELETE FROM assignment_pipeline_runs r WHERE r.id = ANY($2::int[]) AND ${SQL.pipelineRunDeletable('r')}`,
    count: `SELECT count(*)::int AS n FROM assignment_pipeline_runs r WHERE ${SQL.pipelineRunDeletable('r')}`,
  },
  {
    // Runs that stay: drop the transcript and write-back payloads once a year old (after the deletes).
    name: 'assignment_pipeline_runs:trim',
    table: 'assignment_pipeline_runs',
    kind: 'trim',
    needs: 'assignment_pipeline_runs',
    bound: boundSql('assignment_pipeline_runs', 'created_at'),
    sql: trimSql('assignment_pipeline_runs', 'r', SQL.pipelineRunTrim, PIPELINE_TRIM_COLUMNS.map((c) => `${c} = NULL`).join(', ')),
    count: `SELECT count(*)::int AS n FROM assignment_pipeline_runs r WHERE ${SQL.pipelineRunTrim('r')}
  AND NOT (${SQL.pipelineRunDeletable('r')})`,
  },
];

/** Result key of a phase: the table for deletes, 'table:trim' for the trims. */
const phaseKey = (phase) => phase.name || phase.table;
export const PHASE_KEYS = PHASES.map(phaseKey);
export const TRIM_TABLES = PHASES.filter((p) => p.kind === 'trim').map((p) => p.table);

export const __phases = PHASES;

// ---------------------------------------------------------------- engine

const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const num = (v) => (v === null || v === undefined ? null : Number(v));

async function inTx(client, timeoutMs, fn, { readOnly = false } = {}) {
  return client.$transaction(async (tx) => {
    if (readOnly) await tx.$executeRawUnsafe('SET TRANSACTION READ ONLY');
    await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = ${Math.max(1000, Math.floor(timeoutMs))}`);
    return fn(tx);
  }, { maxWait: 10_000, timeout: timeoutMs * 6 + 10_000 });
}

function emptyTotals() {
  return Object.fromEntries(TABLES.map((t) => [t, 0]));
}

async function runPhase(ctx, phase, totals, trimmed) {
  const out = { table: phase.table, deleted: 0, batches: 0, capped: false, stopped: false, error: null, skipped: null };
  if (phase.kind === 'trim') out.trim = true; // `deleted` then counts trimmed rows
  const cutoffIso = ctx.cutoff.toISOString();

  if (phase.needs) {
    const child = ctx.results[phase.needs];
    if (child && (child.error || child.capped || child.stopped || child.skipped)) {
      out.skipped = `${phase.needs} not finished tonight`;
      return out;
    }
  }

  const boundRows = await inTx(ctx.client, ctx.statementTimeoutMs, (tx) => tx.$queryRawUnsafe(phase.bound, cutoffIso));
  const bound = num(boundRows?.[0]?.id);
  if (bound === null) return out;

  // Resume after the id this phase already walked (see loadCursor); ids at or
  // below it were deleted, trimmed or not eligible when last seen.
  const start = Math.max(0, Number(ctx.cursor.phases[phaseKey(phase)]) || 0);
  out.startedAfter = start;
  if (start >= bound) { out.reached = start; return out; }
  let after = start;
  let reached = start;
  let lastBatchMs = 0;
  for (;;) {
    if (ctx.shouldStop()) { out.stopped = true; break; }
    const remaining = ctx.maxRowsPerTable - out.deleted;
    if (remaining <= 0) { out.capped = true; break; }
    const perBatch = { steps: ctx.runsPerStepBatch, trim: ctx.trimBatchSize }[phase.kind] ?? ctx.batchSize;
    const limit = Math.max(1, Math.min(perBatch, remaining));

    let picked = 0;
    let lastId = null;
    const batchStarted = Date.now();
    if (phase.kind === 'own' || phase.kind === 'steps' || phase.kind === 'trim') {
      // eslint-disable-next-line no-await-in-loop
      const rows = await inTx(ctx.client, ctx.statementTimeoutMs, (tx) => tx.$queryRawUnsafe(phase.sql, cutoffIso, after, bound, limit));
      const row = rows?.[0] || {};
      const deleted = Number(row.deleted || 0);
      picked = row.picked === undefined || row.picked === null ? deleted : Number(row.picked);
      lastId = num(row.last_id);
      out.deleted += deleted;
      if (phase.kind === 'trim') trimmed[phase.table] = (trimmed[phase.table] || 0) + deleted;
      else totals[phase.table] += deleted;
    } else {
      // eslint-disable-next-line no-await-in-loop
      // One transaction: (1) lock the runs that pass the FULL eligibility check
      // (FOR UPDATE SKIP LOCKED — new children cannot attach to a locked run),
      // (2) delete their children, each child delete again limited to old,
      // final rows, (3) delete the runs with the check re-evaluated, so a run
      // whose child changed in between simply stays.
      const result = await inTx(ctx.client, ctx.statementTimeoutMs, async (tx) => {
        const ids = (await tx.$queryRawUnsafe(phase.pick, cutoffIso, after, bound, limit)).map((r) => Number(r.id));
        if (!ids.length) return { ids, children: {}, removed: 0 };
        const children = {};
        for (const child of phase.children) {
          // eslint-disable-next-line no-await-in-loop
          children[child.table] = Number(await tx.$executeRawUnsafe(child.sql, cutoffIso, ids)) || 0;
        }
        const removed = Number(await tx.$executeRawUnsafe(phase.remove, cutoffIso, ids)) || 0;
        return { ids, children, removed };
      });
      picked = result.ids.length;
      lastId = picked ? Math.max(...result.ids) : null;
      for (const [table, n] of Object.entries(result.children)) totals[table] += n;
      out.deleted += result.removed;
      totals[phase.table] += result.removed;
    }
    lastBatchMs = Date.now() - batchStarted;
    out.batches += 1;
    if (lastId !== null) reached = Math.max(reached, lastId);
    if (out.deleted >= ctx.maxRowsPerTable) { out.capped = true; break; }
    if (!picked || lastId === null || picked < limit) { reached = bound; break; } // walked to the bound
    after = lastId;
    // Gentle on a 2-vCPU burstable box: rest at least as long as the batch took.
    // eslint-disable-next-line no-await-in-loop
    await ctx.sleep(Math.max(ctx.pauseMs, lastBatchMs));
  }
  out.reached = reached;
  return out;
}

// ---------------------------------------------------------------- cursor
//
// Rows that stay for good (referenced runs, runs of open tickets, queued
// deliveries) would otherwise be walked again every night, so each phase keeps
// a low-water mark in app_settings[log_retention_cursor]: the highest id it has
// walked. The next night starts after it. Something below the mark can become
// eligible later (a ticket closes, a review is decided, a newer decided run
// arrives), so the marks reset to 0 once every CURSOR_RESET_DAYS and whenever
// the retention days change. Trim phases also only pick rows not trimmed yet.
// A missing or unreadable cursor just means a full walk; a failed phase keeps
// its old mark.

async function loadCursor(ctx, now) {
  const fresh = { resetAt: new Date(now).toISOString(), days: ctx.days, phases: {} };
  const model = ctx.client?.appSettings;
  if (!ctx.useCursor || typeof model?.findUnique !== 'function') return { ...fresh, enabled: false };
  try {
    const row = await model.findUnique({ where: { key: CURSOR_KEY }, select: { value: true } });
    const parsed = row?.value ? JSON.parse(row.value) : null;
    const resetAt = Date.parse(parsed?.resetAt);
    const stale = !Number.isFinite(resetAt) || new Date(now).getTime() - resetAt >= CURSOR_RESET_DAYS * DAY_MS;
    if (!parsed || stale || parsed.days !== ctx.days || typeof parsed.phases !== 'object' || !parsed.phases) {
      return { ...fresh, enabled: true };
    }
    return { resetAt: parsed.resetAt, days: ctx.days, phases: { ...parsed.phases }, enabled: true };
  } catch (err) {
    ctx.log.warn(`Log retention: cursor unreadable, walking from the start (${err.message})`);
    return { ...fresh, enabled: true };
  }
}

async function saveCursor(ctx) {
  if (!ctx.cursor.enabled) return;
  const value = JSON.stringify({ resetAt: ctx.cursor.resetAt, days: ctx.cursor.days, phases: ctx.cursor.phases });
  try {
    await ctx.client.appSettings.upsert({
      where: { key: CURSOR_KEY },
      update: { value },
      create: { key: CURSOR_KEY, value, description: 'Nightly log retention: highest id each phase has walked (resets weekly).' },
    });
  } catch (err) {
    ctx.log.warn(`Log retention: cursor not saved (${err.message})`);
  }
}

function buildCtx(now, options = {}) {
  const days = options.days ?? retentionDays(options.env ?? process.env);
  return {
    client: options.client || prisma,
    log: options.logger || logger,
    days,
    cutoff: cutoffFor(now, days),
    batchSize: options.batchSize ?? BATCH_SIZE,
    runsPerStepBatch: options.runsPerStepBatch ?? RUNS_PER_STEP_BATCH,
    trimBatchSize: options.trimBatchSize ?? TRIM_BATCH_SIZE,
    maxRowsPerTable: options.maxRowsPerTable ?? nightlyCap(options.env ?? process.env),
    pauseMs: options.pauseMs ?? PAUSE_MS,
    statementTimeoutMs: options.statementTimeoutMs ?? STATEMENT_TIMEOUT_MS,
    sleep: options.sleep || defaultSleep,
    shouldStop: options.shouldStop || (() => false),
    useCursor: options.useCursor !== false,
    cursor: { phases: {}, enabled: false },
    results: {},
  };
}

/**
 * One prune pass. Never throws: a table that fails is logged and reported, and
 * the pass moves on. Returns { days, cutoff, tables: { [phaseKey]: { deleted, ... } },
 * totals: { [table]: rows deleted }, trimmed: { [table]: kept rows whose log text was cleared } }.
 */
export async function prune(now = Date.now(), options = {}) {
  const ctx = buildCtx(now, options);
  const totals = emptyTotals();
  const trimmed = Object.fromEntries(TRIM_TABLES.map((t) => [t, 0]));
  ctx.cursor = await loadCursor(ctx, now);
  for (const phase of PHASES) {
    const key = phaseKey(phase);
    let res;
    try {
      // eslint-disable-next-line no-await-in-loop
      res = await runPhase(ctx, phase, totals, trimmed);
      if (Number.isFinite(res.reached)) ctx.cursor.phases[key] = res.reached;
    } catch (err) {
      res = { table: phase.table, deleted: 0, batches: 0, capped: false, stopped: false, error: err?.message || String(err), skipped: null };
      ctx.log.warn(`Log retention: ${key} stopped on an error (non-fatal): ${res.error}`);
    }
    ctx.results[key] = res;
  }
  await saveCursor(ctx);
  for (const table of TABLES) {
    const removed = totals[table] || 0;
    const cleared = trimmed[table] || 0;
    if (removed > 0 || cleared > 0) {
      const parts = [];
      if (removed > 0) parts.push(`${removed} ${table} row(s) older than ${ctx.days} days removed`);
      if (cleared > 0) parts.push(`${cleared} kept ${table} row(s) older than ${ctx.days} days had their log text cleared`);
      const capped = ctx.results[table]?.capped || ctx.results[`${table}:trim`]?.capped ? ' (nightly cap reached, more tomorrow)' : '';
      ctx.log.info(`Log retention: ${parts.join('; ')}${capped}`);
    }
  }
  return { days: ctx.days, cutoff: ctx.cutoff, tables: ctx.results, totals, trimmed };
}

/**
 * Read-only: per phase, how many rows would be deleted (or, for the ':trim'
 * phases, how many kept runs would have their log text cleared). No cap
 * applied. For scripts/log-retention.mjs.
 */
export async function dryRun(now = Date.now(), options = {}) {
  let ctx;
  let cutoffIso;
  try {
    ctx = buildCtx(now, { statementTimeoutMs: DRY_RUN_STATEMENT_TIMEOUT_MS, ...options });
    cutoffIso = ctx.cutoff.toISOString();
  } catch (err) {
    return { days: null, cutoff: null, tables: {}, error: err?.message || String(err) };
  }
  const tables = {};
  for (const phase of PHASES) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const rows = await inTx(ctx.client, ctx.statementTimeoutMs, (tx) => tx.$queryRawUnsafe(phase.count, cutoffIso), { readOnly: true });
      tables[phaseKey(phase)] = { deletable: Number(rows?.[0]?.n || 0), cap: ctx.maxRowsPerTable, ...(phase.kind === 'trim' ? { trim: true } : {}) };
    } catch (err) {
      tables[phaseKey(phase)] = { deletable: null, error: err?.message || String(err) };
    }
  }
  return { days: ctx.days, cutoff: ctx.cutoff, tables };
}

// ---------------------------------------------------------------- nightly slot

let lastRunDay = null;
let running = false;

/**
 * Called from apiMaintenanceService's 5-minute sweep on the scheduler instance.
 * Runs one pass per Vancouver night, inside 01:00–05:00, and stops starting new
 * batches when the window closes. Returns the summary, or null when it did not run.
 */
export async function maybeRunNightly(now = Date.now(), options = {}) {
  if (options.enabled === false || !logRetentionEnabled(options.env ?? process.env)) return null;
  if (running || !inQuietWindow(now)) return null;
  const day = pacificDateKey(now);
  if (lastRunDay === day) return null;
  lastRunDay = day; // set first: a failing pass is not retried every 5 minutes
  running = true;
  try {
    return await prune(now, { shouldStop: () => !inQuietWindow(Date.now()), ...options });
  } finally {
    running = false;
  }
}

export function __resetNightlyState() {
  lastRunDay = null;
  running = false;
}

export default {
  prune,
  dryRun,
  maybeRunNightly,
  retentionDays,
  nightlyCap,
  logRetentionEnabled,
  cutoffFor,
  inQuietWindow,
  pacificDateKey,
};
