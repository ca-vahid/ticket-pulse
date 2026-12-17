/**
 * Reply clocks (QA 09-18 #5): when did the requester last write, when did an
 * agent last reply publicly — per ticket, from the conversation itself.
 *
 * Nothing on `tickets` records this (no lastRequesterReplyAt / lastAgentReplyAt
 * column), so both are derived from ticket_thread_entries the way the queue's
 * "Awaiting reply" card already does: public entries with a body, newest
 * first; `incoming = true` or author_type 'requester' = the requester wrote,
 * otherwise an agent did. One indexed query per call, never one per ticket.
 *
 * Used by
 *   - the `ticket.requester_silent_for` time trigger (candidates whose latest
 *     public message is an agent's, older than N hours), and
 *   - the workflow condition fields ticket.lastRequesterReplyMinutes /
 *     ticket.lastAgentReplyMinutes (evaluated on demand).
 */
import { Prisma } from '@prisma/client';
import prisma from './prisma.js';
import logger from '../utils/logger.js';

const PUBLIC_MESSAGE_SQL = Prisma.sql`
  (te.is_private = false OR te.is_private IS NULL)
  AND (te.body_text IS NOT NULL OR te.content IS NOT NULL)
  AND (te.event_type IS NULL OR te.event_type <> 'original_email')
  AND (te.author_type IS NULL OR te.author_type <> 'system')
  AND te.source <> 'freshservice_activity'`;

const isRequesterEntry = (row) => row.incoming === true || row.author_type === 'requester';

/**
 * Latest public message per ticket, split by who wrote it.
 * @returns Map<ticketId, { lastRequesterReplyAt: Date|null, lastAgentReplyAt: Date|null, lastAgentEntryId: number|null, latestIsAgent: boolean|null }>
 */
export async function replyClocksFor(ticketIds) {
  const ids = [...new Set((Array.isArray(ticketIds) ? ticketIds : []).map(Number).filter((n) => Number.isFinite(n) && n > 0))];
  const out = new Map();
  if (ids.length === 0) return out;
  try {
    const rows = await prisma.$queryRaw`
      SELECT te.ticket_id, te.id, te.incoming, te.author_type, te.occurred_at
      FROM ticket_thread_entries te
      WHERE te.ticket_id IN (${Prisma.join(ids)})
        AND ${PUBLIC_MESSAGE_SQL}
      ORDER BY te.ticket_id, te.occurred_at DESC, te.id DESC`;
    for (const row of rows) {
      const ticketId = Number(row.ticket_id);
      let clock = out.get(ticketId);
      if (!clock) {
        clock = { lastRequesterReplyAt: null, lastAgentReplyAt: null, lastAgentEntryId: null, latestIsAgent: null };
        out.set(ticketId, clock);
      }
      const requester = isRequesterEntry(row);
      if (clock.latestIsAgent === null) clock.latestIsAgent = !requester;
      if (requester) {
        if (!clock.lastRequesterReplyAt) clock.lastRequesterReplyAt = new Date(row.occurred_at);
      } else if (!clock.lastAgentReplyAt) {
        clock.lastAgentReplyAt = new Date(row.occurred_at);
        clock.lastAgentEntryId = Number(row.id);
      }
      // Both clocks known → nothing more to learn about this ticket.
    }
  } catch (err) {
    logger.warn(`replyClocksFor failed (non-fatal): ${err.message}`);
  }
  return out;
}

/** Minutes since a date, or null. */
export function minutesSince(date, now = Date.now()) {
  if (!date) return null;
  const t = new Date(date).getTime();
  return Number.isNaN(t) ? null : Math.round((now - t) / 60000);
}

/** The two condition fields for one ticket (null = never happened). */
export async function replyClockMinutes(ticketId, now = Date.now()) {
  const clocks = await replyClocksFor([ticketId]);
  const clock = clocks.get(Number(ticketId)) || null;
  return {
    lastRequesterReplyMinutes: minutesSince(clock?.lastRequesterReplyAt, now),
    lastAgentReplyMinutes: minutesSince(clock?.lastAgentReplyAt, now),
  };
}

/**
 * QA 12-01 #2 — where the reply clock starts: never before the ticket
 * ENTERED its current status. Our last public reply on Monday, the ticket
 * parked and reopened, set back to Pending a week later → the silence counts
 * from that later status entry, not from the old reply. Pure (exported for
 * tests): { silentSince, clockFrom } where clockFrom is 'agent_reply' (the
 * reply is the later of the two, or no status entry is recorded) or
 * 'status_entered' (the status entry is later).
 */
export function replyClockStart(lastAgentReplyAt, statusEnteredAt = null) {
  const reply = validDate(lastAgentReplyAt);
  const entered = validDate(statusEnteredAt);
  if (entered && (!reply || entered > reply)) return { silentSince: entered, clockFrom: 'status_entered' };
  return { silentSince: reply, clockFrom: 'agent_reply' };
}

/**
 * Tickets whose LATEST public message is an agent's, in one of `statuses`,
 * in one workspace, silent since at or before `cutoff`. The clock starts at
 * the later of that agent message and the moment the ticket entered its
 * current status (QA 12-01 #2: the newest status_changed activity whose
 * details.newStatus is the ticket's status, same-status rows skipped as in
 * the status-entry clock below). The dedupe stamp stays the agent message's
 * id (silent:<h>h:<entryId>), so a ticket this workflow already fired for
 * never fires again because of the later start. Ordered oldest-silence first,
 * capped.
 */
export async function requesterSilentCandidates(workspaceId, { statuses, cutoff, limit = 200, run = null, strict = false } = {}) {
  const names = (Array.isArray(statuses) ? statuses : []).map((s) => String(s)).filter(Boolean);
  if (!names.length || !(cutoff instanceof Date)) return [];
  // QA 11-30 review: tickets this workflow already fired for (same stamp as
  // the trigger worker's, silent:<h>h:<entryId>) never hold the LIMIT window.
  const hours = Math.max(1, Number(run?.silentHours) || 72);
  const fired = alreadyRanSql(run, Prisma.sql`latest.ticket_id`, Prisma.sql`${`silent:${hours}h:`}::text || latest.entry_id::text`);
  try {
    const rows = await prisma.$queryRaw`
      SELECT latest.ticket_id, latest.entry_id, latest.occurred_at, sa.performed_at AS entered_at
      FROM (
        SELECT DISTINCT ON (te.ticket_id) te.ticket_id, te.id AS entry_id, te.incoming, te.author_type, te.occurred_at, t.status AS ticket_status
        FROM ticket_thread_entries te
        JOIN tickets t ON t.id = te.ticket_id
        WHERE t.workspace_id = ${Number(workspaceId)}
          AND t.status IN (${Prisma.join(names)})
          -- Parked tickets wait on purpose: never "silent requester" material.
          AND t.parked_until IS NULL
          AND t.is_noise = false
          AND ${PUBLIC_MESSAGE_SQL}
        ORDER BY te.ticket_id, te.occurred_at DESC, te.id DESC
      ) latest
      LEFT JOIN LATERAL (
        SELECT a.performed_at
        FROM ticket_activities a
        WHERE a.ticket_id = latest.ticket_id
          AND a."activityType" = 'status_changed'
          AND a.details->>'newStatus' = latest.ticket_status
          AND (a.details->>'oldStatus' IS NULL OR a.details->>'oldStatus' <> latest.ticket_status)
        ORDER BY a.performed_at DESC, a.id DESC
        LIMIT 1
      ) sa ON true
      WHERE NOT (latest.incoming = true OR latest.author_type = 'requester')
        AND latest.occurred_at <= ${cutoff}
        -- QA 12-01 #2: the clock never starts before the current status entry.
        AND (sa.performed_at IS NULL OR sa.performed_at <= ${cutoff})
        AND ${fired}
      ORDER BY GREATEST(latest.occurred_at, sa.performed_at) ASC
      LIMIT ${Math.max(1, Math.min(1000, Number(limit) || 200))}`;
    return rows.map((r) => {
      const lastAgentReplyAt = new Date(r.occurred_at);
      const statusEnteredAt = validDate(r.entered_at);
      return {
        ticketId: Number(r.ticket_id),
        lastAgentEntryId: Number(r.entry_id),
        lastAgentReplyAt,
        statusEnteredAt,
        ...replyClockStart(lastAgentReplyAt, statusEnteredAt),
      };
    });
  } catch (err) {
    // `strict` (the time-trigger worker, 17 Dec 2026): the error goes to the
    // caller, which logs it per workflow and records it for the workflow
    // watch — a failed scan must never look like "no silent tickets".
    if (strict) throw err;
    logger.warn(`requesterSilentCandidates failed (non-fatal): ${err.message}`);
    return [];
  }
}

/**
 * QA 11-30 #1 — the status-entry silence clock. A ticket set to a
 * Pending-base status where the agent only wrote private notes (or replied
 * before the requester's latest message) never had "our last public reply"
 * to count from, so requesterSilentCandidates never saw it. For those
 * tickets the clock starts when the ticket ENTERED its current status: the
 * newest `status_changed` activity whose details.newStatus is the ticket's
 * status (TP-born writes, workflow writes and the FreshService sync all
 * record { oldStatus, newStatus }). Without such a row there is no clock.
 *
 * A ticket whose latest public message is an agent's stays on the reply
 * clock above (its stamp is unchanged), so the two paths never overlap. A
 * requester public message AFTER the status entry stops this clock.
 *
 * Backlog guard (prevents, never defers): the clock applies only to status
 * entries AT OR AFTER `fallbackSince` — the later of the moment this rule
 * first ran (kept in app_settings) and the workflow's own enabledAt (the
 * caller works that out). A ticket that entered its current Pending status
 * before then keeps today's behaviour: no status-entry clock at all, so the
 * backlog never fires, now or later.
 */
export const SILENCE_STATUS_FALLBACK_KEY = 'silence_status_fallback_since';
export const SILENCE_FALLBACK_TTL_MS = 5 * 60 * 1000;
let cachedFallbackSince = null; // { value: Date, at: ms }

/** Test hook: forget the cached fallback moment. */
export function _resetSilenceFallbackCache() { cachedFallbackSince = null; }

const validDate = (value) => {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

/**
 * The global "count only status entries from" moment for the status-entry
 * clock. Written lazily (now) the first time it is read and missing; a
 * malformed stored value is logged and replaced with now. Cached for
 * SILENCE_FALLBACK_TTL_MS. Any read or write failure answers `now` (not
 * cached), so nothing back-dated can ever fire.
 */
export async function silenceStatusFallbackSince(now = new Date()) {
  if (cachedFallbackSince && Date.now() - cachedFallbackSince.at < SILENCE_FALLBACK_TTL_MS) return cachedFallbackSince.value;
  const remember = (value) => { cachedFallbackSince = { value, at: Date.now() }; return value; };
  try {
    const row = await Promise.resolve().then(() => prisma.appSettings.findUnique({ where: { key: SILENCE_STATUS_FALLBACK_KEY } }));
    const stored = validDate(row?.value);
    if (stored) return remember(stored);
    const at = new Date(now);
    if (row) {
      logger.warn(`app_settings ${SILENCE_STATUS_FALLBACK_KEY} holds "${String(row.value).slice(0, 60)}", not a date — reset to ${at.toISOString()}`);
      await prisma.appSettings.update({ where: { key: SILENCE_STATUS_FALLBACK_KEY }, data: { value: at.toISOString() } });
      return remember(at);
    }
    try {
      await prisma.appSettings.create({
        data: {
          key: SILENCE_STATUS_FALLBACK_KEY,
          value: at.toISOString(),
          description: 'Requester-silent trigger: the status-entry clock only counts status entries from this moment on (backlog guard, QA 11-30).',
        },
      });
      return remember(at);
    } catch {
      // Another instance may have written it first — read theirs.
      const again = await Promise.resolve().then(() => prisma.appSettings.findUnique({ where: { key: SILENCE_STATUS_FALLBACK_KEY } }));
      const theirs = validDate(again?.value);
      return theirs ? remember(theirs) : new Date(now);
    }
  } catch (err) {
    logger.warn(`Silence fallback moment unreadable, counting from now (non-fatal): ${err.message}`);
    return new Date(now);
  }
}

/**
 * Pure rule for one status-entry row (exported for tests). Returns the
 * candidate or null.
 *   row: { ticket_id, activity_id, entered_at, last_incoming, last_author_type, last_occurred_at }
 */
export function statusSilenceCandidate(row, { cutoff, fallbackSince } = {}) {
  if (!row || row.activity_id === null || row.activity_id === undefined || !row.entered_at) return null;
  const enteredAt = new Date(row.entered_at);
  if (Number.isNaN(enteredAt.getTime())) return null;
  // Backlog guard: an entry from before the floor never gets this clock.
  const floor = validDate(fallbackSince);
  if (floor && enteredAt < floor) return null;
  if (row.last_occurred_at) {
    const lastIsRequester = row.last_incoming === true || row.last_author_type === 'requester';
    // Latest public message is ours → the reply clock owns this ticket.
    if (!lastIsRequester) return null;
    // The requester wrote after the ticket entered the status → clock stopped.
    if (new Date(row.last_occurred_at) > enteredAt) return null;
  }
  if (cutoff instanceof Date && enteredAt > cutoff) return null;
  return {
    ticketId: Number(row.ticket_id),
    statusActivityId: Number(row.activity_id),
    statusEnteredAt: enteredAt,
    silentSince: enteredAt,
  };
}

/**
 * The run this workflow (at this published version) already made for a
 * stamp, as SQL: rows that already fired are left out of the scan so they
 * never hold the LIMIT window (review, 30 Nov). The engine builds the run's
 * dedupe key as "notification-workflow:<id>:<version>:<event>:<ticket>:…<stamp>".
 * Review I1 (10 Dec 2026): `run.anyVersion` matches a run of ANY published
 * version — the requester-silent stamp is already unique per agent reply /
 * status entry, so a republish (e.g. to flip "Check who owes the next step")
 * must never re-remind every silent ticket. Without it, only this version.
 * Exported (pure) so it can be EXPLAINed.
 */
export function alreadyRanSql(run, ticketIdSql, stampSql) {
  if (!run || !Number.isInteger(Number(run.workflowId)) || Number(run.workflowId) <= 0) return Prisma.sql`true`;
  const prefix = run.anyVersion
    ? `notification-workflow:${Number(run.workflowId)}:%`
    : `notification-workflow:${Number(run.workflowId)}:${Number(run.workflowVersion) || 0}:%`;
  return Prisma.sql`NOT EXISTS (
    SELECT 1 FROM notification_workflow_runs r
    WHERE r.workflow_id = ${Number(run.workflowId)}
      AND r.ticket_id = ${ticketIdSql}
      AND r.dedupe_key LIKE ${prefix}::text
      AND r.dedupe_key LIKE ('%:' || ${stampSql}))`;
}

/**
 * Tickets in one of `statuses` (callers pass Pending-base names only) whose
 * status entry (at or after `fallbackSince`) is at or before `cutoff`.
 * `run` = { workflowId, workflowVersion, silentHours } leaves out tickets
 * this workflow already fired for (same stamp as the trigger worker's).
 */
export async function requesterSilentStatusCandidates(workspaceId, { statuses, cutoff, fallbackSince, limit = 200, run = null, strict = false } = {}) {
  const names = (Array.isArray(statuses) ? statuses : []).map((s) => String(s)).filter(Boolean);
  if (!names.length || !(cutoff instanceof Date)) return [];
  const floor = validDate(fallbackSince) || new Date();
  // floor <= enteredAt <= cutoff: nothing qualifies when the floor is later.
  if (floor > cutoff) return [];
  const hours = Math.max(1, Number(run?.silentHours) || 72);
  const stampSql = Prisma.sql`${`silent:${hours}h:status:`}::text || sa.id::text`;
  try {
    const rows = await prisma.$queryRaw`
      SELECT t.id AS ticket_id, sa.id AS activity_id, sa.performed_at AS entered_at,
             lm.incoming AS last_incoming, lm.author_type AS last_author_type, lm.occurred_at AS last_occurred_at
      FROM tickets t
      JOIN LATERAL (
        SELECT a.id, a.performed_at
        FROM ticket_activities a
        WHERE a.ticket_id = t.id
          AND a."activityType" = 'status_changed'
          AND a.details->>'newStatus' = t.status
          AND (a.details->>'oldStatus' IS NULL OR a.details->>'oldStatus' <> t.status)
        ORDER BY a.performed_at DESC, a.id DESC
        LIMIT 1
      ) sa ON true
      LEFT JOIN LATERAL (
        SELECT te.incoming, te.author_type, te.occurred_at
        FROM ticket_thread_entries te
        WHERE te.ticket_id = t.id
          AND ${PUBLIC_MESSAGE_SQL}
        ORDER BY te.occurred_at DESC, te.id DESC
        LIMIT 1
      ) lm ON true
      WHERE t.workspace_id = ${Number(workspaceId)}
        AND t.status IN (${Prisma.join(names)})
        AND t.parked_until IS NULL
        AND t.is_noise = false
        AND (lm.occurred_at IS NULL OR lm.incoming = true OR lm.author_type = 'requester')
        AND (lm.occurred_at IS NULL OR lm.occurred_at <= sa.performed_at)
        AND sa.performed_at >= ${floor}
        AND sa.performed_at <= ${cutoff}
        AND ${alreadyRanSql(run, Prisma.sql`t.id`, stampSql)}
      ORDER BY sa.performed_at ASC
      LIMIT ${Math.max(1, Math.min(1000, Number(limit) || 200))}`;
    return rows
      .map((r) => statusSilenceCandidate(r, { cutoff, fallbackSince: floor }))
      .filter(Boolean);
  } catch (err) {
    if (strict) throw err;
    logger.warn(`requesterSilentStatusCandidates failed (non-fatal): ${err.message}`);
    return [];
  }
}

export default {
  replyClocksFor,
  replyClockMinutes,
  requesterSilentCandidates,
  requesterSilentStatusCandidates,
  silenceStatusFallbackSince,
  statusSilenceCandidate,
  minutesSince,
};
