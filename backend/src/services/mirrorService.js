import prisma from './prisma.js';
import { fsOnlyAssigneeEmail } from '../utils/fsOnlyAssignee.js';
import { isFreshServiceUnlinked } from '../utils/workspaceFsBinding.js';
import { markCreating, settleCreating, clearCreating } from '../utils/mirrorInFlight.js';
import { fsNoteHeader } from '../utils/fsNoteHeader.js';
import { inlineAnswersHtml } from '../utils/inlineAnswers.js';
import { resolvePublicBaseUrl } from '../utils/publicBaseUrl.js';
import { reasonLabel } from './resolutionReasonService.js';
import { runJobsInPool } from '../utils/parallelPool.js';
import logger from '../utils/logger.js';
import settingsRepository from './settingsRepository.js';
import ticketActivityRepository from './ticketActivityRepository.js';
import attachmentService from './attachmentService.js';
// One FreshService conversation request carries at most this much in files (QA 11-16).
const FS_THREAD_ATTACHMENT_CAP_BYTES = 15 * 1024 * 1024;
import { createFreshServiceClient } from '../integrations/freshservice.js';
import { TICKET_ORIGIN, ticketDisplayRef } from '../utils/ticketOrigin.js';
import { FS_SOURCE, fsSourceFor } from '../utils/fsSourceMap.js';
import { cleanDisplayName } from '../utils/textEncoding.js';
import { decodeEntities } from '../utils/htmlText.js';
import { fsConversationEntryId, fsConversationEntryIdCandidates } from '../utils/fsEntryId.js';
import { fsSystemConversationKind } from '../utils/fsSystemConversation.js';
import ticketTypeService from './ticketTypeService.js';
import statusService from './statusService.js';
import { boundFsStatusForName } from '../utils/fsStatusBindings.js';
import { latestFsFieldChanges } from '../utils/fsActivityChanges.js';
import { getStatusString } from '../integrations/freshserviceTransformer.js';
import { sseManager } from '../routes/sse.routes.js';
import { reconcileShouldYield, reconcileSlot } from '../utils/fsBackgroundPace.js';
import { fsGate, getModeRecord, onModeChange } from './fsModeService.js';

// FreshService exit (A1/A3, 25 Nov 2026).
//  - A workspace switched OFF: nothing is queued, nothing is sent, and the jobs
//    already queued stay pending (not done) so a rollback to Connected resumes
//    them; they are parked an hour at a time instead of retried in a hot loop.
//  - An ADOPTED ticket (mirrorState 'adopted') keeps its old FreshService id as
//    a tombstone only: no job ever writes to, deletes or reconciles with it.
export const ADOPTED = 'adopted';
const OFF_PARK_MS = 60 * 60 * 1000;
export const OFF_WAIT_NOTE = 'Waiting: FreshService is off for this workspace (resumes if it is switched back on)';
// Prisma's `not` drops NULL rows, so "not adopted" is spelled out.
const NOT_ADOPTED = { OR: [{ mirrorState: null }, { mirrorState: { not: ADOPTED } }] };

/** Thrown inside a job for an adopted ticket: the job ends done, nothing sent. */
class AdoptedSkip extends Error {
  constructor(ticketId) {
    super(`Skipped: ticket ${ticketId} was adopted from FreshService (its old FreshService ticket is never written to)`);
    this.adoptedSkip = true;
  }
}

// TP status labels → FreshService status codes (canonical labels only —
// custom labels resolve through their BASE via _fsStatusCode below).
export const FS_STATUS_CODES = { Open: 2, Pending: 3, Resolved: 4, Closed: 5 };

const MAX_ATTEMPTS = 8;
const BASE_BACKOFF_MS = 5 * 60 * 1000; // 5m, doubling, capped at 6h
const MAX_BACKOFF_MS = 6 * 60 * 60 * 1000;
const DRAIN_INTERVAL_MS = Number(process.env.NATIVE_TICKET_MIRROR_INTERVAL_MS || 60 * 1000);
// A 'processing' row idle this long means its owning process died mid-job —
// eligible to be reclaimed by the next drain.
const STALE_PROCESSING_MS = 10 * 60 * 1000;
const MIRROR_MARKER = '[Ticket Pulse mirror]';
// Link to the ticket in Ticket Pulse for private notes (never on portal-visible ones). Empty when no public address is set.
const ticketUrl = (ticket) => {
  const base = resolvePublicBaseUrl();
  return base && ticket?.id ? `${String(base).replace(/\/+$/, '')}/tickets/${ticket.id}` : null;
};

// How many DIFFERENT tickets a drain pushes to FreshService at once (FR 09-11).
// Jobs for one ticket still run in order, one after another — only separate
// tickets overlap. Before this the whole drain was one sequential loop behind a
// single `_draining` lock, so one slow FreshService call stalled every other
// ticket: measured over 7 days, field updates had a 5-minute median and a
// 45-minute p95, and an assignment sat 10 minutes without a single attempt
// while an unrelated ticket's job waited on the API.
const DRAIN_CONCURRENCY = Number(process.env.NATIVE_TICKET_MIRROR_CONCURRENCY || 4);
// Bound how long a mirror job may sit in the shared FreshService queue. The
// interactive lane has had one (15s) since the 4-minute hangs; the background
// mirror had none at all and would wait behind an entire sync sweep for ever.
// Failing fast turns that into a retry on the next drain instead of a stall.
const MIRROR_QUEUE_TIMEOUT_MS = Number(process.env.NATIVE_TICKET_MIRROR_QUEUE_TIMEOUT_MS || 90 * 1000);
// Backpressure for the 3-minute inbound reconcile sweep (15 Sep 2026): at
// :00/:30 the scheduled syncs put ~90 low-priority requests in the shared
// FreshService queue; a sweep enqueued on top of that waited past
// MIRROR_QUEUE_TIMEOUT_MS and failed every ticket (12 timeouts + 6 failed
// reconciliations an hour, all retried 3 min later anyway). When the queue is
// already this deep the sweep is deferred to the next tick instead.
const RECONCILE_BUSY_QUEUE_DEPTH = Number(process.env.NATIVE_TICKET_RECONCILE_BUSY_QUEUE_DEPTH || 40);
// …but never for ever: on a busy afternoon (15 Sep 2026, 3–4 PM PT) the
// queue sat at 40–135 for the whole hour and 65 of 66 passes deferred, so
// TP-born tickets went unreconciled for an hour. After this long since a
// workspace's last completed pass the sweep runs regardless; the 90 s queue
// timeout still bounds the damage if the queue really is jammed.
const RECONCILE_MAX_DEFER_MS = Number(process.env.NATIVE_TICKET_RECONCILE_MAX_DEFER_MS || 15 * 60 * 1000);
// Latest change wins (23 Sep 2026): recently closed TP tickets are reconciled
// too, so a reopen on the FreshService copy is seen.
const RECENTLY_CLOSED_WINDOW_MS = 3 * 24 * 60 * 60 * 1000;
const RECENTLY_CLOSED_LIMIT = 10;
// Resolved and waiting for FreshService's supervisor rule to close the copy
// (17 Oct 2026): checked on EVERY pass, not in the rotation. Behind ~170
// closed tickets a lap took about an hour, so TP-10180 stayed Resolved in the
// queue two hours after FreshService had closed it.
const AWAITING_CLOSE_LIMIT = 15;
// Open copies beyond the 30 most recently active were never checked at all (12 Oct 2026): fine
// with 60 open Ticket Pulse-born tickets, not with the few hundred IT will have once its mail
// arrives here. A slice of the rest is checked each pass and rotates, so every copy is reached.
const ACTIVE_ROTATE_LIMIT = Number(process.env.NATIVE_TICKET_RECONCILE_ROTATE || 20);
// Clock skew allowance between FreshService activity times and ours.
const LATEST_WINS_SKEW_MS = 5000;
const LATEST_WINS_REPUSH_INTERVAL_MS = 60 * 60 * 1000;

/** Actor for a change adopted from FreshService (shown in Activity). */
function fsActor(change) {
  const isPerson = !change?.actorType || String(change.actorType).toLowerCase() === 'agent';
  return {
    name: `${change?.actor || 'FreshService'} (in FreshService)`,
    email: null,
    role: isPerson ? undefined : 'automation',
    source: 'freshservice',
  };
}
// Repeat interval for the identical "Mirror conflict" warn line per ticket (log hygiene, 16 Sep 2026).
const CONFLICT_WARN_INTERVAL_MS = Number(process.env.MIRROR_CONFLICT_WARN_INTERVAL_MS || 60 * 60 * 1000);

function backoffMs(attempts) {
  return Math.min(BASE_BACKOFF_MS * (2 ** Math.max(0, attempts - 1)), MAX_BACKOFF_MS);
}

/** Back-pressure, not a failure: the call never reached FreshService. */
export function isQueueTimeout(error) {
  return error?.code === 'FS_QUEUE_TIMEOUT' || /FS_QUEUE_TIMEOUT/.test(String(error?.message || ''));
}

/** FreshService answered 405 "PUT method is not allowed" (a Spam copy takes no writes). */
export function isPutRefused(error) {
  return Number(error?.freshserviceStatus ?? error?.response?.status) === 405
    || /PUT method is not allowed/i.test(String(error?.message || ''));
}

/** An error no retry can fix: the job is marked dead on the first attempt. */
export function terminalMirrorError(message) {
  const err = new Error(message);
  err.terminal = true;
  return err;
}

/** The start of the note a create job leaves when FreshService refuses the requester address. */
export const REQUESTER_REFUSED_PREFIX = 'No FreshService copy: FreshService refused the requester address';

/**
 * The ticket's "Also for" list as the FS `cc_emails` payload value (Phase
 * MR5): lowercased, deduped, the requester excluded (FS rejects a requester
 * that is also cc'd). `undefined` when empty so compactObject/updateTicket
 * drop the key instead of sending `[]`.
 */
export function mirrorCcEmails(ticket) {
  const requester = String(ticket?.requester?.email || '').trim().toLowerCase();
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(ticket?.ccEmails) ? ticket.ccEmails : []) {
    const address = String(raw || '').trim().toLowerCase();
    if (!address || address === requester || seen.has(address)) continue;
    seen.add(address);
    out.push(address);
  }
  return out.length ? out : undefined;
}

/** FS rejected the request because of the cc_emails attribute specifically. */
/** FS: "due_by: It cannot be set, when the status of the ticket doesn't have sla timer on". */
function isDueByRejection(err) {
  const detail = err?.freshserviceDetail;
  const fieldErrors = Array.isArray(detail?.errors) ? detail.errors : [];
  if (fieldErrors.some((fe) => String(fe.field || '').toLowerCase() === 'due_by')) return true;
  return /due_by/i.test(String(err?.message || ''));
}

// FreshService made Department required: an update to a copy that has none
// is refused with "department_id: The value provided is of type Null" (7 Oct
// 2026, job 3434 on #243704 failing every few minutes).
function isDepartmentRejection(err) {
  const detail = err?.freshserviceDetail;
  const fieldErrors = Array.isArray(detail?.errors) ? detail.errors : [];
  if (fieldErrors.some((fe) => String(fe.field || '').toLowerCase() === 'department_id')) return true;
  return /department_id/i.test(String(err?.message || ''));
}

/** FS refused the ticket's requester address itself (field "email", not cc_emails / email_config_id). */
export function isRequesterEmailRejection(err) {
  const detail = err?.freshserviceDetail;
  const fieldErrors = Array.isArray(detail?.errors) ? detail.errors : [];
  return fieldErrors.some((fe) => String(fe.field || '').toLowerCase() === 'email');
}

function isCcEmailsRejection(err) {
  const detail = err?.freshserviceDetail;
  const fieldErrors = Array.isArray(detail?.errors) ? detail.errors : [];
  if (fieldErrors.some((fe) => String(fe.field || '').toLowerCase() === 'cc_emails')) return true;
  return /cc_emails/i.test(String(err?.message || ''));
}

// A source FreshService will not take on this ticket (QA 11-24 item 10): the
// copy is still made (as Portal) or synced (without the source).
// The message test only reads a complaint ABOUT the source field ("source: It
// should be one of these values", "field 'source'", "Invalid source", "source
// is invalid"), never any text that merely contains the word (review 11-24).
const SOURCE_FIELD_COMPLAINT = [
  /(^|[\s,;{([])["']?source["']?\s*[:=]/i,
  /\bfield["']?\s*[:=]?\s*["']?source\b(?![-\w])/i,
  /\b(invalid|unknown|unsupported)\s+(value\s+for\s+)?["']?source\b(?![-\w])/i,
  /(^|[^-\w])["']?source["']?\s+(is|was)\s+(invalid|not valid|not allowed|unknown|not supported)\b/i,
];
export function isSourceRejection(err) {
  const detail = err?.freshserviceDetail;
  const fieldErrors = Array.isArray(detail?.errors) ? detail.errors : [];
  if (fieldErrors.some((fe) => String(fe.field || '').toLowerCase() === 'source')) return true;
  const message = String(err?.message || '');
  return SOURCE_FIELD_COMPLAINT.some((re) => re.test(message));
}

// A support address id FreshService does not know or will not take (a typo in
// fs_email_config_by_group_ws<N>, a retired mailbox): the copy is still made or
// synced, with FreshService's default address (6 Nov 2026).
function isEmailConfigRejection(err) {
  const detail = err?.freshserviceDetail;
  const fieldErrors = Array.isArray(detail?.errors) ? detail.errors : [];
  if (fieldErrors.some((fe) => String(fe.field || '').toLowerCase() === 'email_config_id')) return true;
  return /email_config_id/i.test(String(err?.message || ''));
}

// "Assigned agent isn't a member of the group." FreshService checks the
// assignee against the group on ITS copy (set there by an FS rule), even when
// the Ticket Pulse ticket has no group. The whole field sync failed, so status
// and priority never reached the copy either, and the job retried 8 times
// (TP-1674/1678/1679/1680, Sentinel alerts owned by Anton, 25 Sep 2026).
export function isGroupMembershipRejection(err) {
  const detail = err?.freshserviceDetail;
  const fieldErrors = Array.isArray(detail?.errors) ? detail.errors : [];
  if (fieldErrors.some((fe) => String(fe.field || '').toLowerCase() === 'agent_group_id'
    || /member of the group/i.test(String(fe.message || '')))) return true;
  return /member of the group/i.test(String(err?.message || ''));
}

// Refused assignees are re-asked at most every 6 h per ticket+assignee (and
// once after a restart), so adding the person to the FS group heals the copy
// by itself without a refused round trip on every sync in between.
const GROUP_REFUSAL_RETRY_MS = 6 * 60 * 60 * 1000;
// "Other teams" people (assignable-only: Coreshack) own TP-born tickets too.
// The copy is moved to their own FreshService group so the assignee can be
// copied; remembered per ticket+assignee so later syncs do not move it back
// and get refused again (9 Oct 2026, TP-1739).
const homeGroupFor = new Map(); // `${ticketId}:${techId}` -> FS group id
const groupRefusalAsked = new Map();

/** The note _mirrorFields leaves on a ticket when FS refuses its assignee for the copy's group. */
export function groupRefusalNote(name) {
  return `${name || 'The assignee'} isn't in the FreshService group on the FreshService copy, so the assignee wasn't copied there. Add them to that group in FreshService or change the copy's group.`;
}

function textToHtml(text) {
  if (!text) return '';
  return `<p>${String(text)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\n/g, '<br/>')}</p>`;
}

/**
 * FreshService fallback mirror for TP-born tickets.
 *
 * Ticket Pulse stays the source of truth; this service pushes best-effort
 * copies (ticket, field changes, conversation entries) into FreshService via a
 * DB outbox so the org can retreat to FS during a Ticket Pulse outage. Echo
 * suppression is inherent: every FS→TP ingest path drops origin='ticketpulse'
 * rows, so our own writes can never boomerang back.
 */
class MirrorService {
  constructor() {
    this._timer = null;
    this._draining = false;
    this._activeCache = new Map(); // workspaceId -> { at, active }
    this._clients = new Map(); // workspaceId → client (per-process; shared rate limiter underneath)
    this._interactiveClients = new Map(); // workspaceId → high-priority client for user-facing calls
    // Tickets whose mirror jobs are executing right now. Two concurrent drains
    // (double-clicked "Mirror now", or manual + the 60s worker) used to both
    // pass _mirrorCreate's freshserviceTicketId===null check before either
    // wrote it back — producing two FS tickets for one TP ticket (QA 07-08,
    // TP-1006 → FS #231932 + #231933).
    this._inFlightTickets = new Set();
    // FS departments per workspace, cached: FS made department_id REQUIRED on
    // ticket create (QA 07-28, TP-1058 dead-lettered on "department_id …
    // missing_field"), so every mirror create resolves one.
    this._departmentsCache = new Map(); // workspaceId → { list, fetchedAt }
  }

  isEnabled() {
    return process.env.NATIVE_TICKET_MIRROR_ENABLED !== 'false';
  }

  start() {
    if (this._timer || !this.isEnabled()) return;
    this._timer = setInterval(() => {
      this.drain().catch((err) => logger.warn(`Mirror drain failed (non-fatal): ${err.message}`));
    }, DRAIN_INTERVAL_MS);
    this._timer.unref?.();
    logger.info(`FreshService mirror worker started (every ${Math.round(DRAIN_INTERVAL_MS / 1000)}s)`);
  }

  stop() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }

  // ---------------------------------------------------------------- enqueue

  async enqueueTicketCreate(ticket) {
    return this._enqueue(ticket.workspaceId, ticket.id, 'create_ticket');
  }

  /** Idempotent snapshot push — one pending update job per ticket is enough. */
  /**
   * `syncSource` (QA 11-24 item 10): the ticket's source changed, so this sync
   * also sends the FreshService source. A pending job absorbs the flag.
   */
  async enqueueFieldSync(workspaceId, ticketId, { syncSource = false } = {}) {
    const existing = await prisma.mirrorJob.findFirst({
      where: { ticketId, kind: 'update_fields', status: 'pending' },
      select: { id: true, payload: true },
    });
    if (existing) {
      if (syncSource && existing.payload?.syncSource !== true) {
        const payload = existing.payload && typeof existing.payload === 'object' ? existing.payload : {};
        await prisma.mirrorJob.update({ where: { id: existing.id }, data: { payload: { ...payload, syncSource: true } } })
          .catch((err) => logger.warn(`Mirror: source flag not added to pending sync for ticket ${ticketId}: ${err.message}`));
      }
      return existing;
    }
    return this._enqueue(workspaceId, ticketId, 'update_fields', null, syncSource ? { syncSource: true } : null);
  }

  async enqueueThreadEntry(workspaceId, ticketId, threadEntryId) {
    return this._enqueue(workspaceId, ticketId, 'thread_entry', threadEntryId);
  }

  /**
   * Push an edited note's new body onto its already-mirrored FS conversation
   * (FR 08-07 #8). The entry still exists locally — its `mirror-<id>` external
   * id tells the job which FS conversation to update.
   */
  async enqueueThreadEntryUpdate(workspaceId, ticketId, threadEntryId) {
    return this._enqueue(workspaceId, ticketId, 'thread_entry_update', threadEntryId);
  }

  /**
   * Delete a mirrored note/reply from the FS fallback copy. The local thread
   * entry is already gone, so the FS conversation id rides in `payload`.
   */
  async enqueueThreadEntryDelete(workspaceId, ticketId, fsConversationId) {
    return this._enqueue(workspaceId, ticketId, 'delete_thread_entry', null, { fsConversationId });
  }

  async enqueueDelete(workspaceId, ticketId) {
    const existing = await prisma.mirrorJob.findFirst({
      where: { ticketId, kind: 'delete_ticket', status: 'pending' },
      select: { id: true },
    });
    if (existing) return existing;
    return this._enqueue(workspaceId, ticketId, 'delete_ticket');
  }

  /**
   * Mirror a ticket-LEVEL attachment (uploaded via the rail, not on a reply)
   * to the FS fallback copy as a private note carrying the file (WS-A.5).
   * Thread-entry attachments already ride their entry's mirror job.
   */
  async enqueueAttachment(workspaceId, ticketId, attachmentId) {
    return this._enqueue(workspaceId, ticketId, 'attachment', null, { attachmentId });
  }

  /**
   * The files that arrived with the e-mail that opened a ticket (QA 10-13 #1): ONE note on the
   * FreshService copy carrying all of them, where one job per file would write a note each.
   */
  async enqueueAttachments(workspaceId, ticketId, attachmentIds) {
    const ids = [...new Set((Array.isArray(attachmentIds) ? attachmentIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    if (ids.length === 0) return null;
    return this._enqueue(workspaceId, ticketId, 'attachment', null, { attachmentIds: ids });
  }

  async _enqueue(workspaceId, ticketId, kind, threadEntryId = null, payload = null) {
    if (!(await this._workspaceActive(workspaceId))) {
      logger.debug(`Mirror skipped for ticket ${ticketId} (${kind}): workspace ${workspaceId} is inactive (sandbox) or FreshService is off`);
      return null;
    }
    if (await this._isAdopted(ticketId)) {
      logger.debug(`Mirror skipped for ticket ${ticketId} (${kind}): adopted from FreshService`);
      return null;
    }
    try {
      return await prisma.mirrorJob.create({
        data: { workspaceId, ticketId, kind, threadEntryId, payload },
      });
    } catch (err) {
      logger.warn(`Mirror enqueue failed for ticket ${ticketId} (${kind}): ${err.message}`);
      return null;
    }
  }

  // ------------------------------------------------------------------ drain

  /**
   * Process this one ticket's pending/failed mirror jobs right now (a manual
   * "Mirror now" from the UI), ignoring the per-job backoff so a user retry is
   * immediate. Returns how many jobs were processed and how many remain open.
   */
  async drainForTicket(ticketId, workspaceId) {
    if (!this.isEnabled()) return { skipped: true, reason: 'disabled' };
    if ((await this._workspaceState(workspaceId)).off) return { skipped: true, reason: 'freshservice_off' };
    if (this._inFlightTickets.has(ticketId)) {
      // A drain (previous click, or the background worker) already owns this
      // ticket — report progress instead of racing it.
      const remaining = await prisma.mirrorJob.count({
        where: { ticketId, workspaceId, status: { in: ['pending', 'failed', 'processing'] } },
      });
      return { processed: 0, remaining, inProgress: true };
    }
    const jobs = await prisma.mirrorJob.findMany({
      where: {
        ticketId,
        workspaceId,
        OR: [
          { status: { in: ['pending', 'failed'] } },
          // Crash recovery: a process that died mid-job leaves 'processing'.
          { status: 'processing', updatedAt: { lt: new Date(Date.now() - STALE_PROCESSING_MS) } },
        ],
      },
      orderBy: { id: 'asc' },
    });
    if (jobs.length === 0) return { processed: 0, remaining: 0 };
    let processed = 0;
    for (const job of jobs) {
      const ok = await this._processJob(job);
      if (!ok) break; // preserve per-ticket ordering; stop on the first failure
      processed += 1;
    }
    const remaining = await prisma.mirrorJob.count({
      where: { ticketId, workspaceId, status: { in: ['pending', 'failed', 'processing'] } },
    });
    return { processed, remaining };
  }

  async drain({ limit = 50 } = {}) {
    if (this._draining || !this.isEnabled()) return { skipped: true };
    this._draining = true;
    try {
      const due = await prisma.mirrorJob.findMany({
        where: {
          OR: [
            { status: { in: ['pending', 'failed'] }, nextAttemptAt: { lte: new Date() } },
            { status: 'processing', updatedAt: { lt: new Date(Date.now() - STALE_PROCESSING_MS) } },
          ],
        },
        orderBy: [{ ticketId: 'asc' }, { id: 'asc' }],
        take: limit,
      });
      if (due.length === 0) return { processed: 0, tickets: 0 };

      // Group by ticket, then run the GROUPS concurrently (FR 09-11).
      // Ordering guarantee is unchanged: within one ticket the jobs still run
      // strictly in id order and still stop at the first failure, so a create
      // can never be overtaken by the update that follows it. What changes is
      // that a slow ticket no longer blocks the other 49.
      const byTicket = new Map();
      for (const job of due) {
        if (!byTicket.has(job.ticketId)) byTicket.set(job.ticketId, []);
        byTicket.get(job.ticketId).push(job);
      }

      let processed = 0;
      await runJobsInPool([...byTicket.values()], async (jobs) => {
        for (const job of jobs) {
          const ok = await this._processJob(job);
          processed += 1;
          if (!ok) break; // preserve per-ticket ordering
        }
      }, { poolSize: DRAIN_CONCURRENCY });

      return { processed, tickets: byTicket.size };
    } finally {
      this._draining = false;
    }
  }

  /** Public accessor — FS-born reply/note writes reuse the mirror's client. */
  async getClient(workspaceId) {
    // FreshService switched off for this workspace: no client (callers treat
    // null as "FreshService is not available here").
    if ((await this._workspaceState(workspaceId)).off) return null;
    return this._getClient(workspaceId);
  }

  /**
   * High-priority client for calls a user is actively waiting on (field
   * write-backs, replies, on-open thread refresh). The background mirror
   * client runs at priority 'low' on the shared limiter, which put
   * interactive writes behind entire sync sweeps — multi-minute hangs the
   * hosting front-end killed at ~230s (QA: "network error" after 4 min).
   * 'high' jumps the queue; queueTimeoutMs turns a still-congested queue
   * into a fast, honest FS_QUEUE_TIMEOUT (nothing sent) instead of a hang.
   */
  async getInteractiveClient(workspaceId) {
    if ((await this._workspaceState(workspaceId)).off) return null;
    if (this._interactiveClients.has(workspaceId)) return this._interactiveClients.get(workspaceId);
    const fsConfig = await settingsRepository.getFreshServiceConfigForWorkspace(workspaceId);
    if (!fsConfig?.domain || !fsConfig?.apiKey) return null;
    const client = createFreshServiceClient(fsConfig.domain, fsConfig.apiKey, {
      priority: 'high',
      source: 'interactive-ui',
      queueTimeoutMs: 15000,
    });
    this._interactiveClients.set(workspaceId, client);
    return client;
  }

  /**
   * Inactive workspaces are the integration sandboxes (ws6 Assetron, ws7
   * Simorgh). They have no FreshService of their own, but the per-workspace
   * config FALLS BACK to the global credentials with workspace_id 0 — so
   * 202 Simorgh acceptance tickets were mirrored into the real FreshService
   * on 14 Sep and three of them came back into IT/Accounting as FS-born
   * duplicates. The mirror now refuses inactive workspaces at enqueue, at
   * execution and at reconciliation. Cached for a minute.
   */
  async _workspaceActive(workspaceId) {
    const state = await this._workspaceState(workspaceId);
    return state.active && !state.off;
  }

  /**
   * { active, off, mode } for a workspace, cached for a minute (cleared on a
   * mode change). `active` false = sandbox / no FreshService link (jobs end
   * done, as before). `off` = a linked, active workspace whose FreshService
   * mode is 'off' (jobs wait). The mode read is fsModeService's cached record,
   * which falls back to 'connected' on a read error.
   */
  async _workspaceState(workspaceId) {
    const hit = this._activeCache.get(workspaceId);
    if (hit && Date.now() - hit.at < 60_000) return hit;
    let active = true;
    try {
      const ws = await prisma.workspace?.findUnique?.({ where: { id: workspaceId }, select: { isActive: true, freshserviceWorkspaceId: true } });
      if (ws && ws.isActive === false) active = false;
      // QA 11-24 #4: an ACTIVE workspace created in Ticket Pulse has no
      // FreshService link (id 0) and no fallback copy — same refusal.
      if (ws && isFreshServiceUnlinked(ws)) active = false;
    } catch { /* treat lookup failure as active — never block a live workspace */ }
    let mode = 'connected';
    if (active) {
      try { mode = (await getModeRecord(workspaceId))?.mode || 'connected'; } catch { /* connected */ }
    }
    const state = { at: Date.now(), active, off: active && mode === 'off', mode };
    this._activeCache.set(workspaceId, state);
    return state;
  }

  /** May the mirror call FreshService for this workspace now? Shadow: yes, and counted. */
  async _fsAllowed(workspaceId, purpose) {
    const state = await this._workspaceState(workspaceId);
    if (state.off) return false;
    if (state.mode === 'shadow') return fsGate(workspaceId, purpose);
    return true;
  }

  /** True when the ticket was adopted from FreshService. A lookup failure is "no". */
  async _isAdopted(ticketId) {
    try {
      const n = await prisma.ticket?.count?.({ where: { id: Number(ticketId), mirrorState: ADOPTED } });
      return Number(n) > 0;
    } catch {
      return false;
    }
  }

  /**
   * A workspace's FreshService mode changed: forget its clients and cached
   * state; back on (Connected/Shadow), the jobs parked while it was off are
   * due again at once.
   */
  async _onModeChange(workspaceId, mode) {
    const ws = Number(workspaceId);
    this._clients.delete(ws);
    this._interactiveClients.delete(ws);
    this._activeCache.delete(ws);
    if (mode === 'connected' || mode === 'shadow') {
      await Promise.resolve()
        .then(() => prisma.mirrorJob.updateMany({
          where: { workspaceId: ws, status: { in: ['pending', 'failed'] }, lastError: OFF_WAIT_NOTE, nextAttemptAt: { gt: new Date() } },
          data: { nextAttemptAt: new Date() },
        }))
        .then((r) => { if (r?.count) logger.info(`Mirror: ${r.count} copy job(s) for workspace ${ws} resumed (FreshService ${mode})`); })
        .catch((err) => logger.warn(`Mirror: could not resume parked jobs for workspace ${ws}: ${err.message}`));
    }
  }

  async _getClient(workspaceId) {
    if (this._clients.has(workspaceId)) return this._clients.get(workspaceId);
    const fsConfig = await settingsRepository.getFreshServiceConfigForWorkspace(workspaceId);
    if (!fsConfig?.domain || !fsConfig?.apiKey) return null;
    const client = createFreshServiceClient(fsConfig.domain, fsConfig.apiKey, {
      priority: 'low',
      source: 'native-ticket-mirror',
      // Still LOW priority — interactive work must keep jumping ahead — but no
      // longer an unbounded wait (FR 09-11). A congested queue now fails the
      // job fast and it retries on the next drain, instead of holding a slot.
      queueTimeoutMs: MIRROR_QUEUE_TIMEOUT_MS,
    });
    this._clients.set(workspaceId, client);
    return client;
  }

  async _processJob(job) {
    // Per-ticket in-flight lock (this process) + atomic DB claim (any process):
    // exactly one drain may execute a given job. The claim flips the row to
    // 'processing'; a competing drain's updateMany matches 0 rows and skips.
    if (this._inFlightTickets.has(job.ticketId)) return false;
    const claimed = await prisma.mirrorJob.updateMany({
      where: { id: job.id, status: { in: ['pending', 'failed', 'processing'] }, updatedAt: job.updatedAt },
      data: { status: 'processing' },
    });
    if (claimed.count === 0) return false; // someone else claimed it since we read it
    this._inFlightTickets.add(job.ticketId);
    try {
      return await this._executeJob(job);
    } finally {
      this._inFlightTickets.delete(job.ticketId);
    }
  }

  async _executeJob(job) {
    try {
      const wsState = await this._workspaceState(job.workspaceId);
      if (wsState.off) {
        // FreshService switched off: the job WAITS (never done, no attempt
        // used, no ticket error) so a rollback resumes it; parked an hour so
        // the drain does not pick it up every minute.
        await prisma.mirrorJob.update({
          where: { id: job.id },
          data: {
            status: job.status === 'processing' ? 'pending' : job.status,
            lastError: OFF_WAIT_NOTE,
            nextAttemptAt: new Date(Date.now() + OFF_PARK_MS),
          },
        });
        return false;
      }
      if (!wsState.active) {
        await prisma.mirrorJob.update({
          where: { id: job.id },
          data: { status: 'done', lastError: 'Skipped — workspace inactive (sandbox): the mirror never writes to FreshService for it', attempts: job.attempts + 1 },
        });
        return false;
      }
      if (wsState.mode === 'shadow') await fsGate(job.workspaceId, 'mirror');
      const client = await this._getClient(job.workspaceId);
      if (!client) {
        await this._markFailed(job, 'FreshService is not configured for this workspace');
        return false;
      }

      if (job.kind === 'create_ticket') await this._mirrorCreate(job, client);
      else if (job.kind === 'update_fields') await this._mirrorFields(job, client);
      else if (job.kind === 'thread_entry') await this._mirrorThreadEntry(job, client);
      else if (job.kind === 'thread_entry_update') await this._mirrorThreadEntryUpdate(job, client);
      else if (job.kind === 'delete_thread_entry') await this._mirrorThreadEntryDelete(job, client);
      else if (job.kind === 'delete_ticket') await this._mirrorDelete(job, client);
      else if (job.kind === 'attachment') await this._mirrorAttachment(job, client);
      else throw new Error(`Unknown mirror job kind: ${job.kind}`);

      await prisma.mirrorJob.update({
        where: { id: job.id },
        data: { status: 'done', lastError: null, attempts: job.attempts + 1 },
      });
      return true;
    } catch (err) {
      if (err?.adoptedSkip) {
        // Adopted from FreshService: done, nothing sent, no ticket error.
        logger.info(`Mirror job ${job.id} (${job.kind}, ticket ${job.ticketId}) skipped: the ticket was adopted from FreshService`);
        await prisma.mirrorJob.update({
          where: { id: job.id },
          data: { status: 'done', lastError: 'Skipped: adopted', attempts: job.attempts + 1 },
        }).catch(() => {});
        return true;
      }
      await this._markFailed(job, err.message || String(err), { softRetry: isQueueTimeout(err), terminal: err?.terminal === true });
      return false;
    }
  }

  async _markFailed(job, message, { softRetry = false, terminal = false } = {}) {
    // A queue timeout is back-pressure, not a failure: the request never
    // reached FreshService, so it must not burn one of the 8 attempts or earn
    // an hours-long backoff. Re-queue it for the next drain (FR 09-11).
    if (softRetry) {
      logger.info(`Mirror job ${job.id} (${job.kind}, ticket ${job.ticketId}) deferred — FreshService queue busy; retrying next drain`);
      await prisma.mirrorJob.update({
        where: { id: job.id },
        data: { status: 'pending', lastError: message, nextAttemptAt: new Date(Date.now() + 5000) },
      });
      return;
    }
    const attempts = job.attempts + 1;
    // A terminal refusal (a Spam copy's 405) can never succeed: dead at once.
    const dead = terminal || attempts >= MAX_ATTEMPTS;
    logger.warn(`Mirror job ${job.id} (${job.kind}, ticket ${job.ticketId}) failed${dead ? ' permanently' : ''}: ${message}`);
    await prisma.mirrorJob.update({
      where: { id: job.id },
      data: {
        status: dead ? 'dead' : 'failed',
        attempts,
        lastError: String(message).slice(0, 2000),
        nextAttemptAt: new Date(Date.now() + backoffMs(attempts)),
      },
    }).catch(() => {});
    await prisma.ticket.update({
      where: { id: job.ticketId },
      data: dead
        ? { mirrorState: 'error', mirrorError: String(message).slice(0, 2000) }
        : { mirrorError: String(message).slice(0, 2000) },
    }).catch(() => {});
  }

  async _loadTicket(ticketId) {
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      include: {
        workspace: true,
        requester: true,
        assignedTech: { select: { id: true, name: true, freshserviceId: true, assignableOnly: true } },
        internalCategory: { select: { name: true } },
        internalSubcategory: { select: { name: true } },
      },
    });
    if (!ticket) throw new Error(`Ticket ${ticketId} not found`);
    // Before the origin check: an adopted ticket is TP-born now, but its
    // FreshService id is the OLD FreshService ticket, never a copy to write to.
    if (ticket.mirrorState === ADOPTED) throw new AdoptedSkip(ticketId);
    if (ticket.origin !== TICKET_ORIGIN.TICKETPULSE) throw new Error('Only TP-born tickets are mirrored');
    return ticket;
  }

  /**
   * Build the Ticket Pulse skill custom fields for FreshService, resolving the
   * category/subcategory NAMES to the lookup-field record ids FS expects
   * (sending the name makes FS store "none"). Returns null when there's no
   * category or the names can't be resolved (so we don't overwrite with junk).
   */
  async _skillCustomFields(client, ticket) {
    const skill = ticket.internalCategory?.name || ticket.tpSkill || null;
    const subskill = ticket.internalSubcategory?.name || ticket.tpSubskill || null;
    const categoryField = ticket.workspace?.tpSkillCustomField;
    const subcategoryField = ticket.workspace?.tpSubskillCustomField;
    if (!skill || !categoryField) return null;
    try {
      const { resolveTpSkillLookupIds } = await import('./freshServiceActionService.js');
      const { categoryDisplayId, subcategoryDisplayId } = await resolveTpSkillLookupIds(client, {
        skill,
        subskill,
        workspaceId: ticket.workspace?.freshserviceWorkspaceId ? String(ticket.workspace.freshserviceWorkspaceId) : null,
      });
      if (!categoryDisplayId) {
        // Hourly review 16 Sep 2026: a category with no FS lookup value (the
        // PA reorg names) warned on every mirror pass of every ticket in it
        // (36 lines/day for three names). Once an hour per category is enough
        // to keep it visible — the fix is a lookup value in FreshService.
        if (!this._lookupWarnedAt) this._lookupWarnedAt = new Map();
        const prev = this._lookupWarnedAt.get(skill) || 0;
        if (Date.now() - prev >= CONFLICT_WARN_INTERVAL_MS) {
          this._lookupWarnedAt.set(skill, Date.now());
          logger.warn(`Mirror: could not resolve FS lookup id for category "${skill}" — skipping category custom fields (repeats are muted for an hour)`);
        }
        return null;
      }
      const fields = { [categoryField]: categoryDisplayId };
      if (subcategoryField && subcategoryDisplayId) fields[subcategoryField] = subcategoryDisplayId;
      return fields;
    } catch (err) {
      logger.warn(`Mirror: skill lookup resolution failed (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * Resolve the FS department id for a ticket. FreshService made
   * department_id a REQUIRED create field (QA 07-28: TP-1058's create job
   * dead-lettered 8 times on "department_id … missing_field"), so we match the
   * ticket's department name — else the requester's Entra office/department —
   * against the FS department list, falling back to "Non-BGC Email" and then
   * the first department. Cached 10 min per workspace.
   *
   * Public since QA 08-05 #6 (Cambio #236253): ticketService's status-change
   * retry reuses this as step 3 of its department ladder when neither the FS
   * ticket nor its FS requester carries a department. Never throws — returns
   * undefined when resolution is impossible.
   */
  async resolveDepartmentId(client, ticket) {
    try {
      const wsId = ticket.workspaceId;
      let entry = this._departmentsCache.get(wsId);
      if (!entry || Date.now() - entry.fetchedAt > 10 * 60 * 1000) {
        entry = { list: await client.listDepartments(), fetchedAt: Date.now() };
        this._departmentsCache.set(wsId, entry);
      }
      const departments = entry.list || [];
      if (!departments.length) return undefined;
      const byName = (name) => {
        const target = String(name || '').trim().toLowerCase();
        if (!target) return null;
        return departments.find((d) => String(d.name || '').toLowerCase() === target) || null;
      };
      const candidates = [
        ticket.department,
        ticket.requester?.entraOfficeLocation,
        ticket.requester?.entraDepartment,
        'Non-BGC Email',
      ];
      for (const candidate of candidates) {
        const match = byName(candidate);
        if (match?.id) return Number(match.id);
      }
      return departments[0]?.id ? Number(departments[0].id) : undefined;
    } catch (err) {
      logger.warn(`Mirror: department resolution failed (non-fatal): ${err.message}`);
      return undefined;
    }
  }

  /** Old private name — kept delegating for compatibility with existing callers. */
  _resolveDepartmentId(client, ticket) {
    return this.resolveDepartmentId(client, ticket);
  }

  /**
   * FS status code for a TP ticket (Phase 8c): canonical labels map directly;
   * custom labels ("Needs Rework") map through their BASE status in the
   * workspace registry (Pending-base → 3). Unknown/unmappable labels return
   * null — callers omit the field rather than silently shipping Open(2).
   */
  async _fsStatusCode(ticket) {
    if (FS_STATUS_CODES[ticket.status] !== undefined) return FS_STATUS_CODES[ticket.status];
    // A status bound to a FreshService status ("Pending Response" -> 6) sends
    // that id, so FreshService's own pending-response rules run (23 Sep 2026).
    const bound = boundFsStatusForName(ticket.status, { workspaceId: ticket.workspaceId });
    if (bound !== null) return bound;
    try {
      const base = await statusService.resolveBaseStatus(ticket.workspaceId, ticket.status);
      return FS_STATUS_CODES[base] ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Latest change wins, per field (status, agent), for a TP-born ticket whose
   * FreshService copy disagrees. Reads the FS activity feed once:
   *   - FS change newer than TP's last change (and not our own echo) ->
   *     adopted in Ticket Pulse, attributed "<name> (in FreshService)", not
   *     written back;
   *   - TP newer, or no FS change found -> TP value re-queued to the copy
   *     (at most once an hour per ticket);
   *   - a DELETED FS copy deletes the TP ticket too (soft delete: status
   *     'Deleted', kept under the Deleted view with its history) — Vahid,
   *     23 Sep 2026, symmetric with a TP delete removing the FS copy.
   * @returns {{ status: boolean, agent: boolean, notes: string[] }} settled fields
   */
  async _applyLatestChangeWins(ticket, fsTicket, client, { statusDrift, assigneeDrift }) {
    const out = { status: false, agent: false, notes: [] };
    if (!statusDrift && !assigneeDrift) return out;
    if (['Deleted', 'Spam'].includes(ticket.status)) return out;
    // Adopted from FreshService (A3): never deleted, re-statused or re-assigned
    // from the old FreshService ticket. Off workspace: FreshService is not read.
    if (ticket.mirrorState === ADOPTED) return { ...out, status: true, agent: true };
    if ((await this._workspaceState(ticket.workspaceId)).off) return { ...out, status: true, agent: true };
    // Our own write is still queued: Ticket Pulse is the newer side by definition.
    if (ticket.mirrorState === 'pending') return out;
    if (typeof client.fetchTicketActivities !== 'function') return out;

    const fsId = Number(ticket.freshserviceTicketId);
    const activities = await client.fetchTicketActivities(fsId);
    const changes = latestFsFieldChanges(activities);
    if (fsTicket.deleted || changes.deletedBy) {
      const who = changes.deletedBy?.actor || 'someone';
      const { default: ticketSvc } = await import('./ticketService.js');
      try {
        await ticketSvc.deleteTicket(ticket.id, ticket.workspaceId, fsActor({ actor: who, actorType: 'agent' }), { fromFreshService: true });
        out.status = true;
        out.agent = true;
        logger.info(`Latest change wins: ${ticketDisplayRef(ticket)} deleted (its FreshService copy was deleted by ${who})`);
      } catch (err) {
        out.notes.push(`FS copy deleted in FreshService by ${who}, but deleting here failed: ${err.message}`);
      }
      return out;
    }
    // A copy someone marked Spam in FreshService (16 Nov 2026): FreshService
    // refuses every PUT on it (405 "PUT method is not allowed"), so re-pushing
    // our status or agent only failed, about 28 times an hour on four Accounting
    // tickets. Leave the copy alone; Ticket Pulse keeps its own values.
    if (fsTicket.spam === true) {
      out.status = true;
      out.agent = true;
      out.notes.push('FS copy is in Spam; left alone');
      return out;
    }

    const tpLast = async (types) => {
      const row = await prisma.ticketActivity.findFirst({
        where: { ticketId: ticket.id, activityType: { in: types } },
        orderBy: { performedAt: 'desc' },
        select: { performedAt: true },
      }).catch(() => null);
      return row?.performedAt ? new Date(row.performedAt) : new Date(ticket.createdAt || 0);
    };
    const { default: ticketService } = await import('./ticketService.js');
    let repush = false;

    if (statusDrift) {
      const tpAt = await tpLast(['status_changed']);
      if (changes.status && changes.status.at.getTime() > tpAt.getTime() + LATEST_WINS_SKEW_MS) {
        const name = getStatusString(Number(fsTicket.status), { workspaceId: ticket.workspaceId });
        try {
          await ticketService.changeStatus(ticket.id, ticket.workspaceId, name, fsActor(changes.status), { fromFreshService: true });
          out.status = true;
          logger.info(`Latest change wins: ${ticketDisplayRef(ticket)} status -> "${name}" (changed in FreshService by ${changes.status.actor})`);
        } catch (err) {
          out.notes.push(`FS status "${changes.status.value}" by ${changes.status.actor} could not be applied: ${err.message}`);
        }
      } else {
        repush = true;
      }
    }

    if (assigneeDrift) {
      const tpAt = await tpLast(['assigned']);
      const fsResponder = fsTicket.responder_id ? String(fsTicket.responder_id) : null;
      if (changes.agent && fsResponder && changes.agent.at.getTime() > tpAt.getTime() + LATEST_WINS_SKEW_MS) {
        const tech = await prisma.technician.findFirst({
          where: { workspaceId: ticket.workspaceId, freshserviceId: BigInt(fsResponder) },
          select: { id: true, name: true },
        }).catch(() => null);
        if (tech) {
          try {
            await ticketService.assignTicket(ticket.id, ticket.workspaceId, tech.id, fsActor(changes.agent), { fromFreshService: true });
            out.agent = true;
            logger.info(`Latest change wins: ${ticketDisplayRef(ticket)} agent -> ${tech.name} (changed in FreshService by ${changes.agent.actor})`);
          } catch (err) {
            out.notes.push(`FS agent ${changes.agent.value} by ${changes.agent.actor} could not be applied: ${err.message}`);
          }
        } else {
          out.notes.push(`FS agent ${changes.agent.value} is not a technician in this workspace`);
        }
      } else {
        repush = true;
      }
    }

    if (repush) {
      if (!this._latestWinsRepushAt) this._latestWinsRepushAt = new Map();
      const last = this._latestWinsRepushAt.get(ticket.id) || 0;
      if (Date.now() - last >= LATEST_WINS_REPUSH_INTERVAL_MS) {
        this._latestWinsRepushAt.set(ticket.id, Date.now());
        if (this._latestWinsRepushAt.size > 5000) this._latestWinsRepushAt.delete(this._latestWinsRepushAt.keys().next().value);
        await this.enqueueFieldSync(ticket.workspaceId, ticket.id).catch(() => {});
      }
    }
    return out;
  }

  async _mirrorCreate(job, client) {
    const ticket = await this._loadTicket(job.ticketId);
    if (ticket.freshserviceTicketId) return; // already mirrored (idempotent)

    if (!ticket.requester?.email) throw new Error('Requester email is required to mirror a ticket');
    const ref = ticketDisplayRef(ticket);

    const basePayload = {
      email: ticket.requester.email,
      subject: `${ticket.subject || '(no subject)'}`,
      description: ticket.description || textToHtml(ticket.descriptionText) || textToHtml(ticket.subject),
      // FS requires a status on create — base-mapped, Open only as the final
      // fallback for labels with no resolvable base.
      status: (await this._fsStatusCode(ticket)) ?? FS_STATUS_CODES.Open,
      priority: ticket.priority || 2,
      // Mail that arrived on the team's front-door mailbox is copied as Email, so FreshService
      // workflows that branch on "source is Email" (IT's 'Received' e-mail, priority, after-hours)
      // run for it as they do for mail FreshService received itself; mail on a side mailbox stays
      // Portal. Every other source goes to the closest FreshService source (QA 11-24 item 10,
      // utils/fsSourceMap.js): Phone as Phone, Walk-up as Walkup, Teams as Chat.
      source: await this._fsSourceFor(ticket),
      // Marks the copy for FreshService rules and for a person looking at it (12 Oct 2026).
      tags: ['tp-copy', `tp-${ticket.nativeNumber || ticket.id}`],
      workspace_id: ticket.workspace?.freshserviceWorkspaceId ? Number(ticket.workspace.freshserviceWorkspaceId) : undefined,
      group_id: ticket.groupId ? Number(ticket.groupId) : undefined,
      responder_id: ticket.assignedTech?.freshserviceId ? Number(ticket.assignedTech.freshserviceId) : undefined,
      department_id: await this.resolveDepartmentId(client, ticket),
      // "Also for" additional requesters (Phase MR5): the FS copy carries them
      // as cc_emails so FS-side replies reach them too (before MR the
      // fallback copy silently lost every additional requester).
      cc_emails: mirrorCcEmails(ticket),
      // The support address the copy replies from (6 Nov 2026): without it FreshService uses the
      // workspace default, so an Accounts Receivable copy answered as Accounts Payable.
      email_config_id: await import('../utils/fsEmailConfig.js')
        .then(({ fsEmailConfigIdFor }) => fsEmailConfigIdFor(ticket.workspaceId, ticket.groupId))
        .catch(() => undefined),
    };
    // Ticket type rides along only when the registry maps it to an FS choice
    // for this workspace — TP-native-only types (fsTypeValue null) stay
    // TP-side; sending an unknown value would render inconsistently in FS.
    if (ticket.ticketType) {
      const typeDef = await ticketTypeService.resolveType(ticket.workspaceId, ticket.ticketType);
      if (typeDef?.fsTypeValue) basePayload.type = typeDef.fsTypeValue;
    }
    // The Ticket Pulse category fields (lf_ticket_pulse_*) are LOOKUP fields that
    // FreshService validates strictly on CREATE ("should be of type Number") but
    // accepts on UPDATE — and they need the record ID, not the category name. So
    // create WITHOUT them, then set the resolved ids via a follow-up update.
    // Tell the ingest this copy is ours BEFORE FreshService can call back about it (utils/mirrorInFlight.js).
    markCreating(ticket.id, { workspaceId: ticket.workspaceId, subject: basePayload.subject, email: basePayload.email });
    let fsTicket;
    // Review round 2: a Cc list FreshService refused is said on the ticket, not only in the log.
    let ccNote = null;
    try {
      try {
        fsTicket = await client.createTicket({ ...basePayload });
      } catch (err) {
        // One retry repairs EVERY field FreshService named (review 11-24): one
        // error can refuse both the source and the support address.
        //  - a source it will not take: the copy is made as Portal;
        //  - a support address it refuses: the copy is made with its default.
        // QA 12-17 Q-B (review round 1): Ticket Pulse now takes every RFC 5322
        // address ("ap/invoices@…", "r&d@…"); FreshService may not. Its refusal
        // of the requester address can never succeed on a retry: no copy, one
        // clear note on the ticket, and the ticket itself carries on here.
        if (isRequesterEmailRejection(err)) {
          throw terminalMirrorError(`${REQUESTER_REFUSED_PREFIX} ${basePayload.email} (${err.message}). The ticket carries on in Ticket Pulse.`);
        }
        const badSource = isSourceRejection(err) && basePayload.source !== FS_SOURCE.PORTAL;
        const badAddress = basePayload.email_config_id !== undefined && isEmailConfigRejection(err);
        // An "Also for" address FreshService will not take: the copy is made without the Cc list.
        const badCc = basePayload.cc_emails !== undefined && isCcEmailsRejection(err);
        if (!badSource && !badAddress && !badCc) throw err;
        const retry = { ...basePayload };
        if (badCc) {
          logger.warn(`Mirror: FreshService refused cc_emails for ${ref} (${err.message}) — creating the copy without them`);
          ccNote = `FreshService refused these addresses in the copy's Cc: ${basePayload.cc_emails.join(', ')}. They stay on the ticket here.`.slice(0, 2000);
          retry.cc_emails = undefined;
        }
        if (badSource) {
          logger.warn(`Mirror: FreshService refused source ${basePayload.source} for ${ref} (${err.message}) — creating the copy as Portal`);
          retry.source = FS_SOURCE.PORTAL;
        }
        if (badAddress) {
          logger.warn(`Mirror: FreshService refused support address ${basePayload.email_config_id} for ${ref} (${err.message}) — creating the copy with its default address`);
          retry.email_config_id = undefined;
        }
        fsTicket = await client.createTicket(retry);
      }
      if (!fsTicket?.id) throw new Error('FreshService did not return a ticket id');
    } catch (err) {
      clearCreating(ticket.id);
      throw err;
    }

    // Persist the FS id IMMEDIATELY — before any other await. A failure between
    // createTicket and this write used to leave freshserviceTicketId null, so
    // the retry called createTicket again and produced a second FS ticket
    // (QA 07-08: TP-1006 ended up with two orphan copies).
    await prisma.ticket.update({
      where: { id: ticket.id },
      data: {
        freshserviceTicketId: BigInt(fsTicket.id),
        mirrorState: 'mirrored',
        mirroredAt: new Date(),
        mirrorError: ccNote,
      },
    });
    settleCreating(ticket.id);

    const customFields = await this._skillCustomFields(client, ticket);
    if (customFields) {
      await client.updateTicket(fsTicket.id, { custom_fields: customFields })
        .catch((err) => logger.warn(`Mirror: TP category fields not set on ${ref} (non-fatal): ${err.message}`));
    }

    // Backfill the requester's FS id the first time FS tells us who they are.
    if (!ticket.requester.freshserviceId && fsTicket.requester_id) {
      await prisma.requester.update({
        where: { id: ticket.requester.id },
        data: { freshserviceId: BigInt(fsTicket.requester_id) },
      }).catch(() => { /* another row may already own that FS id — harmless */ });
    }

    await client.addNote(
      fsTicket.id,
      `${fsNoteHeader({ who: 'Ticket Pulse', action: 'copy', ref, url: ticketUrl(ticket), marker: MIRROR_MARKER })}`
      + `<p>This is the FreshService copy of <b>${ref}</b>. The ticket lives in Ticket Pulse: work it there unless Ticket Pulse is down. `
      + 'Notes and replies written in Ticket Pulse appear here with the name of the person who wrote them.</p>',
      { isPrivate: true },
    ).catch((err) => logger.warn(`Mirror intro note failed for ${ref} (non-fatal): ${err.message}`));

    // Push any tasks that were added before this FS copy existed — their
    // write-back was skipped for lack of a freshserviceTicketId (QA 07-20 #14).
    import('./ticketTaskService.js')
      .then(({ default: taskService }) => taskService.backfillMirrorTasks(ticket.id, ticket.workspaceId))
      .catch((err) => logger.warn(`Mirror task backfill failed for ${ref} (non-fatal): ${err.message}`));

    this._broadcast(ticket, 'mirror');
    logger.info(`Mirrored ${ref} → FreshService #${fsTicket.id}`);
  }

  /**
   * A job that needs the FreshService copy, on a ticket that has none yet.
   * Normally the create job is still to run: fail softly and retry later. But
   * when FreshService refused the requester address, no copy will ever exist:
   * stop at once with the create job's own note, so the ticket keeps its clear
   * "No FreshService copy" explanation instead of "Awaiting …" (watch, 18 Dec 2026).
   */
  async _noCopyYet(ticket) {
    const refused = await Promise.resolve().then(() => prisma.mirrorJob.findFirst({
      where: { ticketId: ticket.id, kind: 'create_ticket', status: 'dead', lastError: { startsWith: REQUESTER_REFUSED_PREFIX } },
      select: { lastError: true },
    })).catch(() => null);
    if (refused?.lastError) return terminalMirrorError(refused.lastError);
    return new Error('Awaiting FreshService copy (create_ticket has not completed)');
  }

  async _mirrorFields(job, client) {
    const ticket = await this._loadTicket(job.ticketId);
    if (!ticket.freshserviceTicketId) {
      // The create job either hasn't run or failed — keep ordering, retry later.
      throw await this._noCopyYet(ticket);
    }

    const customFields = await this._skillCustomFields(client, ticket);
    const fsStatus = (await this._fsStatusCode(ticket)) ?? undefined;
    // FreshService refuses due_by on any status whose SLA timer is off
    // (Pending, Resolved, Closed): "It cannot be set, when the status of the
    // ticket doesn't have sla timer on". Sending it there failed the WHOLE
    // field sync, so a TP-born ticket moved to Pending stayed Open in
    // FreshService (TP-1504, four Project Accounting closures — 14 Sep).
    const dueByAllowed = fsStatus === undefined || Number(fsStatus) === 2;
    const payload = {
      subject: ticket.subject || undefined,
      status: fsStatus,
      priority: ticket.priority || undefined,
      group_id: ticket.groupId ? Number(ticket.groupId) : undefined,
      responder_id: ticket.assignedTech?.freshserviceId ? Number(ticket.assignedTech.freshserviceId) : null,
      // Due date (FR 09-11): the mirror pushed subject/status/priority/assignee
      // but never the date, so a due date set in Ticket Pulse left FreshService
      // showing its own SLA clock instead — two systems, two different dates on
      // the same ticket. FS expects ISO 8601; undefined when unset so
      // compactObject drops the key rather than clearing theirs.
      due_by: dueByAllowed && ticket.dueBy ? new Date(ticket.dueBy).toISOString() : undefined,
      // Resolution reason (Simorgh C4): the FS copy states why, in words, so
      // anyone still reading FreshService sees the same conclusion.
      resolution_notes: ticket.resolutionReason
        ? `${reasonLabel(ticket.resolutionReason) || ticket.resolutionReason}${ticket.resolutionNote ? ` — ${ticket.resolutionNote}` : ''}`
        : undefined,
      custom_fields: customFields || undefined,
      // "Also for" additional requesters (Phase MR5) — edits after create
      // propagate to the FS copy. cc_emails is accepted on ticket update by
      // FS; should a tenant reject it, retry once without so the rest of the
      // field sync still lands (and log it — the copy then keeps the cc list
      // it got at create time).
      cc_emails: mirrorCcEmails(ticket),
      // The support address follows the group (6 Nov 2026): a ticket moved from Accounts
      // Payable to Accounts Receivable replies as ARTickets@ from then on.
      email_config_id: await import('../utils/fsEmailConfig.js')
        .then(({ fsEmailConfigIdFor }) => fsEmailConfigIdFor(ticket.workspaceId, ticket.groupId))
        .catch(() => undefined),
      // QA 11-24 item 10: the source follows when it changes in Ticket Pulse
      // (the job is marked syncSource by enqueueFieldSync); otherwise left alone.
      source: job?.payload?.syncSource === true ? await this._fsSourceFor(ticket) : undefined,
    };
    let assigneeNote = null;
    // Already refused for this same assignee: don't ask again on every sync
    // (26 Sep: 19 refused round trips an hour on four Sentinel tickets). A new
    // assignee, or the note cleared by a later successful sync, asks again.
    const refusalKey = `${ticket.id}:${ticket.assignedTech?.id ?? ''}`;
    if (payload.responder_id && homeGroupFor.has(refusalKey)) payload.group_id = homeGroupFor.get(refusalKey);
    const lastAsked = groupRefusalAsked.get(refusalKey) || 0;
    if (payload.responder_id && ticket.assignedTech && ticket.mirrorError === groupRefusalNote(ticket.assignedTech.name)
      && Date.now() - lastAsked < GROUP_REFUSAL_RETRY_MS) {
      payload.responder_id = undefined;
      assigneeNote = ticket.mirrorError;
    }
    try {
      await client.updateTicket(Number(ticket.freshserviceTicketId), payload);
    } catch (err) {
      if (payload.source !== undefined && isSourceRejection(err)) {
        // The same one error may refuse the support address too: drop both in one retry.
        const alsoAddress = payload.email_config_id !== undefined && isEmailConfigRejection(err);
        logger.warn(`Mirror: FreshService rejected source ${payload.source}${alsoAddress ? ` and support address ${payload.email_config_id}` : ''} on update for #${ticket.freshserviceTicketId} (${err.message}) — re-sending the field sync without ${alsoAddress ? 'them' : 'it'}`);
        await client.updateTicket(Number(ticket.freshserviceTicketId), { ...payload, source: undefined, ...(alsoAddress ? { email_config_id: undefined } : {}) });
      } else if (payload.email_config_id !== undefined && isEmailConfigRejection(err)) {
        logger.warn(`Mirror: FreshService rejected support address ${payload.email_config_id} on update for #${ticket.freshserviceTicketId} (${err.message}) — re-sending the field sync without it`);
        await client.updateTicket(Number(ticket.freshserviceTicketId), { ...payload, email_config_id: undefined });
      } else if (payload.due_by !== undefined && isDueByRejection(err)) {
        logger.warn(`Mirror: FreshService rejected due_by on update for #${ticket.freshserviceTicketId} (${err.message}) — re-sending the field sync without it`);
        await client.updateTicket(Number(ticket.freshserviceTicketId), { ...payload, due_by: undefined });
      } else if (payload.cc_emails !== undefined && isCcEmailsRejection(err)) {
        logger.warn(`Mirror: FreshService rejected cc_emails on update for #${ticket.freshserviceTicketId} (${err.message}) — re-sending the field sync without it`);
        await client.updateTicket(Number(ticket.freshserviceTicketId), { ...payload, cc_emails: undefined });
      } else if (isDepartmentRejection(err)) {
        // Same ladder as the ticket page's write-back: the resolver used for
        // mirror creates (TP department → requester's office → workspace
        // fallback). Only on refusal, so a department FS already has is never
        // overwritten.
        const departmentId = await this.resolveDepartmentId(client, ticket);
        if (!departmentId) throw err;
        logger.warn(`Mirror: FreshService requires a department on #${ticket.freshserviceTicketId} — re-sending the field sync with department ${departmentId}`);
        await client.updateTicket(Number(ticket.freshserviceTicketId), { ...payload, department_id: Number(departmentId) });
      } else if (payload.responder_id && isGroupMembershipRejection(err) && await this._moveCopyToHomeGroup(client, ticket, payload, refusalKey)) {
        // moved to the assignee's own group and synced, assignee included
      } else if (payload.responder_id && isGroupMembershipRejection(err)) {
        if (groupRefusalAsked.size >= 1000) groupRefusalAsked.clear(); // bounded (Jul 9 leak lesson)
        groupRefusalAsked.set(`${ticket.id}:${ticket.assignedTech?.id ?? ''}`, Date.now());
        // Keep the rest of the sync (status, priority, due date…) and leave the
        // copy's assignee alone; say why on the ticket instead of retrying.
        const who = ticket.assignedTech?.name || 'The assignee';
        assigneeNote = groupRefusalNote(ticket.assignedTech?.name);
        logger.warn(`Mirror: FreshService refused assignee ${who} on #${ticket.freshserviceTicketId} (not in the copy's group) — synced the other fields without the assignee`);
        await client.updateTicket(Number(ticket.freshserviceTicketId), { ...payload, responder_id: undefined });
      } else if (isPutRefused(err)) {
        // 405 "PUT method is not allowed": FreshService will not take a write on
        // this copy (it is in Spam). Retrying can never succeed, so the job
        // ends here instead of burning eight attempts (16 Nov 2026).
        throw terminalMirrorError(`FreshService copy #${ticket.freshserviceTicketId} refuses updates (${err.message}); it is probably in Spam, so it was left alone`);
      } else {
        throw err;
      }
    }

    await prisma.ticket.update({
      where: { id: ticket.id },
      data: { mirrorState: 'mirrored', mirroredAt: new Date(), mirrorError: assigneeNote },
    });
    this._broadcast(ticket, 'mirror');
  }

  /**
   * FreshService refused the assignee for the copy's group. For an "other
   * teams" person, re-send the field sync with their own group (the same
   * rule the FS-born write-back follows). The Ticket Pulse ticket keeps its
   * group; only the copy moves. False when there is nothing to move to or
   * FreshService still refuses.
   */
  async _moveCopyToHomeGroup(client, ticket, payload, key) {
    const tech = ticket.assignedTech;
    if (!tech?.assignableOnly || !tech.freshserviceId) return false;
    try {
      const { getFsGroups } = await import('./fsHomeGroupService.js');
      const groups = await getFsGroups(ticket.workspaceId, client);
      const agent = String(tech.freshserviceId);
      const mine = (Array.isArray(groups) ? groups : []).filter((g) => g.members.has(agent) && g.active);
      if (mine.length === 0) return false;
      mine.sort((a, b) => a.members.size - b.members.size || a.name.localeCompare(b.name));
      const home = mine[0];
      if (payload.group_id && String(payload.group_id) === home.fsId) return false;
      await client.updateTicket(Number(ticket.freshserviceTicketId), { ...payload, group_id: Number(home.fsId) });
      if (homeGroupFor.size >= 1000) homeGroupFor.clear();
      homeGroupFor.set(key, Number(home.fsId));
      logger.info(`Mirror: moved the FreshService copy #${ticket.freshserviceTicketId} to group "${home.name}" so ${tech.name} could be copied as the assignee`);
      return true;
    } catch (err) {
      logger.warn(`Mirror: could not move #${ticket.freshserviceTicketId} to the assignee's own group (${err.message})`);
      return false;
    }
  }

  /** The FreshService source for this ticket's copy (utils/fsSourceMap.js). Never throws. */
  async _fsSourceFor(ticket) {
    const frontDoorMail = Number(ticket?.source) === 1 ? await this._isFrontDoorMail(ticket) : false;
    return fsSourceFor(ticket?.source, { frontDoorMail });
  }

  /** Did this ticket arrive by mail on a mailbox marked as the team's front door? Never throws. */
  async _isFrontDoorMail(ticket) {
    if (Number(ticket?.source) !== 1) return false;
    try {
      const row = await prisma.mailboxConnection.findFirst({
        where: { workspaceId: ticket.workspaceId, intakeProfile: 'helpdesk', isEnabled: true }, select: { id: true },
      });
      return Boolean(row);
    } catch {
      return false;
    }
  }

  /** Mirror-prefixed FS body for a thread entry (create AND edit reuse this). */
  _threadEntryMirrorBody(ticket, entry) {

    // Private notes carry the author's email too: the FS conversation is
    // authored by the service account's API key, so the body line is the only
    // machine-parseable attribution the FS side ever gets (resolution-notes
    // review, Sep 2026). Public notes stay name-only — no agent emails on
    // portal-visible content.
    // 12 Oct 2026: the person leads the line in bold; the marker trails it (utils/fsNoteHeader.js).
    // A message that CAME IN (the requester's answer by e-mail) is not a reply we sent.
    const received = entry.incoming === true && !entry.isPrivate;
    return fsNoteHeader({
      who: entry.actorName || 'Ticket Pulse',
      email: entry.isPrivate ? entry.actorEmail : null,
      action: entry.isPrivate ? 'note' : (received ? 'received' : 'reply'),
      ref: ticketDisplayRef(ticket),
      url: entry.isPrivate ? ticketUrl(ticket) : null,
      marker: MIRROR_MARKER,
    }) + (entry.bodyHtml || textToHtml(entry.bodyText || entry.content || ''))
      // Answers the requester typed inside the quote of our message (20 Nov 2026):
      // the pairs as simple HTML, never the whole e-mail.
      + inlineAnswersHtml(entry.rawPayload?.inlineAnswers);
  }

  async _mirrorThreadEntry(job, client) {
    const ticket = await this._loadTicket(job.ticketId);
    if (!ticket.freshserviceTicketId) {
      throw await this._noCopyYet(ticket);
    }
    const entry = await prisma.ticketThreadEntry.findUnique({ where: { id: job.threadEntryId } });
    if (!entry) return; // deleted — nothing to mirror
    if (entry.mirrorState === 'mirrored') return; // idempotent

    let body = this._threadEntryMirrorBody(ticket, entry);

    // Re-attach any files staged on this entry so the FS copy carries them too — as many as fit
    // one FreshService request (QA 11-16: a message can now carry 20 files; one over FreshService's
    // limit used to fail the whole copy). Files that don't fit are named in the note instead.
    const all = await attachmentService.buffersForThreadEntry(entry.id);
    const attachments = [];
    const leftOut = [];
    let bytes = 0;
    for (const file of all) {
      const size = file.buffer?.length || 0;
      if (bytes + size > FS_THREAD_ATTACHMENT_CAP_BYTES) { leftOut.push(file.filename); continue; }
      bytes += size;
      attachments.push(file);
    }
    if (leftOut.length) {
      const esc = (s) => String(s || '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
      body += `<p>Not copied (too large for FreshService): ${leftOut.map(esc).join(', ')}. Open them in Ticket Pulse.</p>`;
    }

    // Public replies mirror as PUBLIC NOTES (portal-visible, no requester email —
    // Ticket Pulse already emailed them). Internal notes mirror privately.
    // The requester's e-mailed answer is written as an INCOMING message from them, so an agent
    // working in FreshService sees a reply and not a note (the FreshService-born lane already does this).
    // QA 11-09 #3: a reply that must keep its closed ticket closed (an answer to a
    // workflow mail) is written as a note: FreshService reopens on an incoming reply,
    // and the reconcile would carry that reopen back to Ticket Pulse.
    const keepClosed = entry.rawPayload?.keepClosed === true;
    const received = !keepClosed && entry.incoming === true && entry.isPrivate !== true;
    const requesterFsId = received && ticket.requester?.freshserviceId ? Number(ticket.requester.freshserviceId) : null;
    // An assignee who works in FreshService only is told by FreshService that the requester answered.
    const notify = received ? await fsOnlyAssigneeEmail(ticket) : null;
    const result = await client.addNote(Number(ticket.freshserviceTicketId), body, {
      isPrivate: entry.isPrivate === true,
      attachments,
      ...(received ? { incoming: true } : {}),
      ...(requesterFsId ? { userId: requesterFsId } : {}),
      ...(notify ? { notifyEmails: [notify] } : {}),
    });

    await prisma.ticketThreadEntry.update({
      where: { id: entry.id },
      data: {
        mirrorState: 'mirrored',
        mirroredAt: new Date(),
        externalEntryId: result?.conversation?.id ? `mirror-${result.conversation.id}` : entry.externalEntryId,
      },
    });
  }

  /**
   * WS-A.5: ticket-level attachment → private note with the file on the FS
   * copy. Size-capped (FS rejects very large uploads); a missing blob or an
   * oversize file resolves the job with a warning instead of dead-lettering.
   */
  async _mirrorAttachment(job, client) {
    const FS_ATTACHMENT_CAP_BYTES = 15 * 1024 * 1024; // FreshService per-request cap
    const ticket = await this._loadTicket(job.ticketId);
    if (!ticket.freshserviceTicketId) {
      throw await this._noCopyYet(ticket);
    }
    if (Array.isArray(job.payload?.attachmentIds)) {
      await this._mirrorMailFiles(job, client, ticket, FS_ATTACHMENT_CAP_BYTES);
      return;
    }
    const row = await prisma.ticketAttachment.findFirst({
      where: { id: Number(job.payload?.attachmentId), ticketId: job.ticketId },
    });
    if (!row) return; // deleted before the mirror ran — nothing to do
    if (row.sizeBytes > FS_ATTACHMENT_CAP_BYTES) {
      logger.warn(`Mirror: attachment "${row.fileName}" (${row.sizeBytes}B) exceeds the FS cap — skipped`);
      return;
    }
    const buffers = await attachmentService.buffersForThreadEntry(row.threadEntryId ?? -1);
    let files = buffers;
    if (!files.length) {
      // Ticket-level rows have no threadEntryId — fetch the single blob.
      try {
        const buffer = await attachmentService._container().getBlockBlobClient(row.blobName).downloadToBuffer();
        files = [{ filename: row.fileName, buffer, contentType: row.contentType }];
      } catch (err) {
        logger.warn(`Mirror: attachment blob fetch failed for "${row.fileName}": ${err.message} — skipped`);
        return;
      }
    }
    const body = `${fsNoteHeader({ who: row.uploadedByName || 'Ticket Pulse', action: 'attachment', ref: ticketDisplayRef(ticket), url: ticketUrl(ticket), marker: MIRROR_MARKER })}<p>${String(row.fileName).replace(/</g, '&lt;')}</p>`;
    await client.addNote(Number(ticket.freshserviceTicketId), body, { isPrivate: true, attachments: files });
    logger.info(`Mirror: attachment "${row.fileName}" pushed to FS copy of ticket ${job.ticketId}`);
  }

  /**
   * The files of the e-mail that opened the ticket, as one private note on the FreshService copy
   * (QA 10-13 #1). FreshService has no way to show a picture inside the description from a file we
   * hold (it needs an address anyone can open, and ours are private), so the description keeps the
   * "[Image: name]" text and the note names the same files. Over the request cap, the files go in
   * as many notes as it takes; a file too large on its own, or one whose bytes are gone, is named
   * as left out instead of failing the job.
   */
  async _mirrorMailFiles(job, client, ticket, capBytes) {
    const rows = await Promise.resolve().then(() => prisma.ticketAttachment.findMany({
      where: { id: { in: job.payload.attachmentIds.map(Number) }, ticketId: job.ticketId },
      orderBy: { id: 'asc' },
    })).then((r) => (Array.isArray(r) ? r : []));
    if (rows.length === 0) return; // deleted before the mirror ran
    const esc = (v) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const batches = [];
    const leftOut = [];
    let current = { files: [], bytes: 0 };
    for (const row of rows) {
      if (row.sizeBytes > capBytes) { leftOut.push(row.fileName); continue; }
      let buffer;
      try {
        buffer = await attachmentService._container().getBlockBlobClient(row.blobName).downloadToBuffer();
      } catch (err) {
        logger.warn(`Mirror: attachment blob fetch failed for "${row.fileName}": ${err.message} (skipped)`);
        leftOut.push(row.fileName);
        continue;
      }
      if (current.files.length > 0 && current.bytes + buffer.length > capBytes) {
        batches.push(current);
        current = { files: [], bytes: 0 };
      }
      current.files.push({ filename: row.fileName, buffer, contentType: row.contentType });
      current.bytes += buffer.length;
    }
    if (current.files.length > 0) batches.push(current);
    if (batches.length === 0) {
      logger.warn(`Mirror: none of the e-mail's ${rows.length} file(s) could be copied to the FS copy of ticket ${job.ticketId}`);
      return;
    }
    const header = fsNoteHeader({ who: 'Ticket Pulse', action: 'attachment', ref: ticketDisplayRef(ticket), url: ticketUrl(ticket), marker: MIRROR_MARKER });
    for (const [index, batch] of batches.entries()) {
      const names = batch.files.map((f) => esc(f.filename)).join(', ');
      const body = `${header}<p>Pictures and files that came with the e-mail${batches.length > 1 ? ` (${index + 1} of ${batches.length})` : ''}: ${names}.</p>`
        + '<p>Where the description says [Image: name], the picture with that name is here. FreshService cannot show it inside the description; Ticket Pulse does.</p>'
        + (index === 0 && leftOut.length ? `<p>Not copied (too large for FreshService, or no longer stored): ${leftOut.map(esc).join(', ')}. Open them in Ticket Pulse.</p>` : '');
      await client.addNote(Number(ticket.freshserviceTicketId), body, { isPrivate: true, attachments: batch.files });
    }
    logger.info(`Mirror: ${rows.length - leftOut.length} file(s) from the e-mail pushed to FS copy of ticket ${job.ticketId}`);
  }

  /**
   * Push an edited note's current body onto its mirrored FS conversation
   * (FR 08-07 #8). Only entries that already mirrored (`mirror-<id>`) qualify —
   * a still-pending entry's create job will carry the edited body anyway.
   */
  async _mirrorThreadEntryUpdate(job, client) {
    const ticket = await this._loadTicket(job.ticketId);
    const entry = await prisma.ticketThreadEntry.findUnique({ where: { id: job.threadEntryId } });
    if (!entry) return; // deleted since the edit — nothing to update
    const ext = typeof entry.externalEntryId === 'string' ? entry.externalEntryId : '';
    if (!ext.startsWith('mirror-')) return; // never mirrored — local edit only
    const fsConversationId = ext.slice('mirror-'.length);
    const body = this._threadEntryMirrorBody(ticket, entry);
    await client.updateConversation(Number(fsConversationId), { body });
    logger.info(`Mirror: updated FS conversation ${fsConversationId} for edited note ${entry.id} (ticket ${job.ticketId})`);
  }

  async _mirrorThreadEntryDelete(job, client) {
    const fsConversationId = job.payload?.fsConversationId;
    if (!fsConversationId) return; // note was never mirrored — nothing to delete
    if (await this._isAdopted(job.ticketId)) throw new AdoptedSkip(job.ticketId);
    await client.deleteConversation(Number(fsConversationId));
    logger.info(`Mirror: deleted FS conversation ${fsConversationId} for ticket ${job.ticketId}`);
  }

  async _mirrorDelete(job, client) {
    const ticket = await this._loadTicket(job.ticketId);
    if (!ticket.freshserviceTicketId) return; // never mirrored — nothing to delete
    await client.deleteTicket(Number(ticket.freshserviceTicketId));
    logger.info(`Mirror: trashed FS copy #${ticket.freshserviceTicketId} for deleted TP ticket ${ticket.id}`);
  }

  _broadcast(ticket, action) {
    try {
      sseManager.broadcast('ticket-change', {
        action,
        workspaceId: ticket.workspaceId,
        ticketId: ticket.id,
        origin: ticket.origin,
        displayRef: ticketDisplayRef(ticket),
      }, ticket.workspaceId);
    } catch { /* non-fatal */ }
  }

  // ------------------------------------------------------------- reconcile

  /**
   * Pull FS-side deltas on TP-born mirrored tickets back into Ticket Pulse:
   * conversation entries added in FS (skipping our own mirror notes) are
   * imported, and status/assignee drift is logged as a conflict — TP stays the
   * source of truth, so drift is surfaced, never auto-applied.
   *
   * activeOnly (default) scopes to open tickets so the periodic sweep stays
   * cheap on the FS rate limit; the full scan remains for post-outage recovery.
   * Read-only against FreshService — safe to run even when the OUTBOUND mirror
   * is disabled (dev).
   */
  async reconcile(workspaceId, { since = null, activeOnly = true, limit = 30, deferWhenBusy = false } = {}) {
    // FreshService switched off: no copies to read back (Shadow: counted).
    if (!(await this._fsAllowed(workspaceId, 'reconcile'))) return { skipped: true, reason: 'freshservice_off' };
    const client = await this._getClient(workspaceId);
    if (!client) return { skipped: true, reason: 'freshservice_not_configured' };

    if (deferWhenBusy) {
      const depth = this._limiterQueueDepth(client);
      if (!this._lastReconcileAt) this._lastReconcileAt = new Map();
      // A workspace never seen since boot counts from now, so the ceiling is
      // "15 min without a pass", not "run at boot while the queue is busiest".
      if (!this._lastReconcileAt.has(workspaceId)) this._lastReconcileAt.set(workspaceId, Date.now());
      const overdue = Date.now() - this._lastReconcileAt.get(workspaceId) >= RECONCILE_MAX_DEFER_MS;
      if (depth >= RECONCILE_BUSY_QUEUE_DEPTH && !overdue) {
        logger.info(`Mirror reconciliation for workspace ${workspaceId} deferred: FreshService queue busy (${depth} waiting)`);
        return { skipped: true, reason: 'limiter_busy', queueDepth: depth };
      }
      if (depth >= RECONCILE_BUSY_QUEUE_DEPTH && overdue) {
        logger.info(`Mirror reconciliation for workspace ${workspaceId} running despite a busy FreshService queue (${depth} waiting): last pass was over ${Math.round(RECONCILE_MAX_DEFER_MS / 60000)} min ago`);
      }
    }

    // activeOnly = Open/Pending-BASE names from the workspace registry
    // (Phase 8b): a TP-born ticket parked in a custom open status must keep
    // reconciling against its FS mirror copy.
    const activeNames = activeOnly
      ? await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending'])
      : null;
    const tickets = await prisma.ticket.findMany({
      where: {
        workspaceId,
        origin: TICKET_ORIGIN.TICKETPULSE,
        freshserviceTicketId: { not: null },
        AND: [NOT_ADOPTED],
        ...(activeNames ? { status: { in: activeNames } } : {}),
        ...(since ? { mirroredAt: { gte: new Date(since) } } : {}),
      },
      include: { assignedTech: { select: { freshserviceId: true, name: true } } },
      orderBy: activeOnly ? { lastRealActivityAt: 'desc' } : { id: 'asc' },
      take: activeOnly ? limit : 500,
    });

    // Latest change wins (23 Sep 2026): a ticket Ticket Pulse closed can be
    // reopened on its FreshService copy, so recently closed ones are checked
    // too — a bounded slice per pass that ROTATES through the window, so every
    // one is reached (IT had 23 in 3 days; a fixed "top 10" never reached
    // TP-1597, closed in FreshService by its supervisor rule).
    if (activeOnly && !since) {
      const terminalNames = await statusService.statusNamesForBase(workspaceId, ['Resolved', 'Closed']);
      if (!this._recentClosedOffset) this._recentClosedOffset = new Map();
      const offset = this._recentClosedOffset.get(workspaceId) || 0;
      const recentWhere = {
        workspaceId,
        origin: TICKET_ORIGIN.TICKETPULSE,
        freshserviceTicketId: { not: null },
        AND: [NOT_ADOPTED],
        status: { in: terminalNames },
        updatedAt: { gte: new Date(Date.now() - RECENTLY_CLOSED_WINDOW_MS) },
      };
      const recent = await prisma.ticket.findMany({
        where: recentWhere,
        include: { assignedTech: { select: { freshserviceId: true, name: true } } },
        orderBy: { id: 'asc' },
        skip: offset,
        take: RECENTLY_CLOSED_LIMIT,
      }).catch(() => []);
      this._recentClosedOffset.set(workspaceId, recent.length < RECENTLY_CLOSED_LIMIT ? 0 : offset + recent.length);
      tickets.push(...recent.filter((r) => !tickets.some((t) => t.id === r.id)));

      const resolvedNames = await statusService.statusNamesForBase(workspaceId, ['Resolved']);
      const awaitingClose = await Promise.resolve().then(() => prisma.ticket.findMany({
        where: { ...recentWhere, status: { in: resolvedNames } },
        include: { assignedTech: { select: { freshserviceId: true, name: true } } },
        orderBy: { updatedAt: 'asc' },
        take: AWAITING_CLOSE_LIMIT,
      })).then((rows) => (Array.isArray(rows) ? rows : [])).catch(() => []);
      tickets.push(...awaitingClose.filter((r) => !tickets.some((t) => t.id === r.id)));

      if (ACTIVE_ROTATE_LIMIT > 0 && tickets.length >= limit) {
        if (!this._activeRotateOffset) this._activeRotateOffset = new Map();
        const rotateAt = this._activeRotateOffset.get(workspaceId) || 0;
        const rest = await Promise.resolve().then(() => prisma.ticket.findMany({
          where: {
            workspaceId,
            origin: TICKET_ORIGIN.TICKETPULSE,
            freshserviceTicketId: { not: null },
            AND: [NOT_ADOPTED],
            status: { in: activeNames },
            id: { notIn: tickets.map((t) => t.id) },
          },
          include: { assignedTech: { select: { freshserviceId: true, name: true } } },
          orderBy: { id: 'asc' },
          skip: rotateAt,
          take: ACTIVE_ROTATE_LIMIT,
        })).then((rows) => (Array.isArray(rows) ? rows : [])).catch(() => []);
        this._activeRotateOffset.set(workspaceId, rest.length < ACTIVE_ROTATE_LIMIT ? 0 : rotateAt + rest.length);
        tickets.push(...rest.filter((r) => !tickets.some((t) => t.id === r.id)));
      }
    }

    // 6 Oct 2026: this loop used to fire one FreshService read per ticket
    // back to back (~50 in a few seconds, every 3 minutes). Together with the
    // 15-minute deleted-ticket check that drew 429s with a Retry-After longer
    // than a person's request waits. It now takes the shared background pace
    // (one call a second across both jobs) and stops whenever people are
    // waiting; the next pass resumes where this one stopped, so the tail of
    // the list is never starved.
    if (!this._reconcileResume) this._reconcileResume = new Map();
    const startAt = tickets.length ? (this._reconcileResume.get(workspaceId) || 0) % tickets.length : 0;
    const ordered = [...tickets.slice(startAt), ...tickets.slice(0, startAt)];
    let imported = 0;
    let conflicts = 0;
    let checked = 0;
    let yielded = false;
    for (const ticket of ordered) {
      if (checked > 0 && reconcileShouldYield(this._limiterStats(client))) { yielded = true; break; }
      try {
        await reconcileSlot();
        const result = await this._reconcileTicketAgainstFs(ticket, client);
        imported += result.imported;
        conflicts += result.conflicts;
      } catch (err) {
        logger.warn(`Reconciliation failed for ticket ${ticket.id} (non-fatal): ${err.message}`);
      }
      checked += 1;
    }
    this._reconcileResume.set(workspaceId, yielded ? startAt + checked : 0);

    if (tickets.length > 0) {
      logger.info(`Mirror reconciliation for workspace ${workspaceId}: ${checked} tickets checked${yielded ? ` of ${tickets.length} (yielded to people; the rest next pass)` : ''}, ${imported} entries imported, ${conflicts} conflicts`);
    }
    if (!this._lastReconcileAt) this._lastReconcileAt = new Map();
    this._lastReconcileAt.set(workspaceId, Date.now());
    return { checked, imported, conflicts, ...(yielded ? { yielded: true, remaining: tickets.length - checked } : {}) };
  }

  /** The shared limiter's stats as seen through this client; null when it cannot say. */
  _limiterStats(client) {
    try {
      if (typeof client?.getLimiterStats === 'function') return client.getLimiterStats() || null;
      return client?.limiter?.getStats?.() || null;
    } catch {
      return null;
    }
  }

  /** Shared-limiter queue depth as seen through this client; 0 when the client cannot say. */
  _limiterQueueDepth(client) {
    try {
      const stats = typeof client?.getLimiterStats === 'function' ? client.getLimiterStats() : null;
      const depth = Number(stats?.queueDepth);
      return Number.isFinite(depth) ? depth : 0;
    } catch {
      return 0;
    }
  }

  /** Reconcile ONE TP-born ticket right now (used when a ticket page opens). */
  async reconcileTicket(ticketId, workspaceId) {
    if (!(await this._fsAllowed(workspaceId, 'reconcile'))) return { skipped: true, reason: 'freshservice_off' };
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId, origin: TICKET_ORIGIN.TICKETPULSE, freshserviceTicketId: { not: null } },
      include: { assignedTech: { select: { freshserviceId: true, name: true } } },
    });
    if (!ticket) return { skipped: true };
    if (ticket.mirrorState === ADOPTED) return { skipped: true, reason: 'adopted' };
    const client = await this._getClient(workspaceId);
    if (!client) return { skipped: true, reason: 'freshservice_not_configured' };
    return this._reconcileTicketAgainstFs(ticket, client);
  }

  async _reconcileTicketAgainstFs(ticket, client) {
    const workspaceId = ticket.workspaceId;
    const fsId = Number(ticket.freshserviceTicketId);
    let imported = 0;
    let conflicts = 0;
    // Adopted from FreshService: the old ticket is never read back (A3).
    if (ticket.mirrorState === ADOPTED) return { imported, conflicts, skipped: 'adopted' };

    const [fsTicket, conversations] = await Promise.all([
      client.fetchTicketSafe ? client.fetchTicketSafe(fsId) : null,
      client.fetchTicketConversations(fsId),
    ]);

    for (const conv of conversations || []) {
      if (!conv?.id) continue;
      const bodyText = String(conv.body_text || conv.body || '');
      if (bodyText.includes(MIRROR_MARKER) || String(conv.body || '').includes(MIRROR_MARKER)) continue;
      // Canonical stamp (Phase DR1); the "already imported" check also
      // honours rows still carrying the legacy `fs-conv-` form.
      const externalEntryId = fsConversationEntryId(conv.id);
      const exists = await prisma.ticketThreadEntry.findFirst({
        where: { ticketId: ticket.id, externalEntryId: { in: fsConversationEntryIdCandidates(conv.id) } },
        select: { id: true, bodyHtml: true, bodyText: true, rawPayload: true },
      });
      if (exists) {
        // An EDITED FreshService note (TP-1504, 14 Sep: Anton kept editing his
        // note on the FS copy, adding text and two more pictures; we held the
        // first version for ever). The FS-born lane upserts by external id and
        // so picks edits up; this lane only ever created. Re-import when the
        // body differs or FS says it was updated after what we hold.
        const heldAt = exists.rawPayload?.fsUpdatedAt || null;
        const fsUpdatedAt = conv.updated_at || null;
        // FreshService's body_text keeps codes like &quot;: stored decoded (Dec 2026).
        const convText = decodeEntities(conv.body_text || null) || null;
        // Our older copy may still hold the codes (sandboxes are never backfilled):
        // compared decoded, so it is not stamped "edited in FreshService" for that alone.
        const bodyChanged = (conv.body || null) !== (exists.bodyHtml || null)
          || convText !== (decodeEntities(exists.bodyText || null) || null);
        const newer = fsUpdatedAt && heldAt ? new Date(fsUpdatedAt) > new Date(heldAt) : bodyChanged;
        if (bodyChanged && newer) {
          await prisma.ticketThreadEntry.update({
            where: { id: exists.id },
            data: {
              bodyHtml: conv.body || null,
              bodyText: convText,
              content: convText,
              rawPayload: {
                ...(exists.rawPayload && typeof exists.rawPayload === 'object' ? exists.rawPayload : {}),
                fsUpdatedAt,
                editedInFreshService: true,
                editHistory: [
                  ...((exists.rawPayload?.editHistory || []).slice(-9)),
                  { at: fsUpdatedAt || new Date().toISOString(), previousBodyHtml: String(exists.bodyHtml || '').slice(0, 20000) },
                ],
              },
            },
          });
          imported += 1;
          this._broadcast(ticket, 'reply');
        }
        continue;
      }
      // Per-message To/Cc (QA 08-05 #3): FS conversation objects carry
      // to_emails/cc_emails — keep them in rawPayload (the same shape the
      // regular FS conversation sync stores) so the UI can show recipients.
      const recipients = {};
      if (Array.isArray(conv.to_emails) && conv.to_emails.length) recipients.to_emails = conv.to_emails;
      if (Array.isArray(conv.cc_emails) && conv.cc_emails.length) recipients.cc_emails = conv.cc_emails;
      // Who wrote it: FS gives us `user_id`; look up the technician so the
      // thread shows a person instead of "FreshService user" (FR 09-10).
      // Non-fatal — an unknown id just falls back to the old label.
      // A line FreshService wrote itself on the copy ("<Name> has submitted
      // the survey response", flagged incoming): a system event, never a
      // requester reply. TP-1882 was reopened by one (QA 10-13 #5).
      const systemKind = fsSystemConversationKind(conv);
      let authorTech = null;
      if (conv.user_id && !systemKind) {
        authorTech = await prisma.technician.findFirst({
          where: { freshserviceId: BigInt(conv.user_id) },
          select: { name: true, email: true },
        }).catch(() => null);
      }
      await prisma.ticketThreadEntry.create({
        data: {
          ticketId: ticket.id,
          workspaceId,
          externalEntryId,
          source: 'freshservice_reconciliation',
          eventType: systemKind ? 'activity' : (conv.private ? 'note' : 'reply'),
          // Author (FR 09-10): FreshService's conversation payload carries
          // `user_id`, NOT `user_name`, and `from_email` is null for a note an
          // agent typed in the FS UI — so both sides of the old
          // `user_name || from_email` fallback were always empty and every
          // mirrored note read "FreshService user". Gaby Tonnova's note on
          // SR-241641 came back with user_id 1000008456, which is her exact
          // technician.freshserviceId; we simply never looked.
          //
          // The FS-BORN path (freshserviceTransformer) already did this
          // correctly — only this TP-born reconciliation lane was blind.
          actorName: systemKind ? 'FreshService' : (cleanDisplayName(conv.user_name || authorTech?.name || conv.from_email) || 'FreshService user'),
          actorEmail: systemKind ? null : (conv.from_email || authorTech?.email || null),
          actorFreshserviceId: conv.user_id && !systemKind ? BigInt(conv.user_id) : null,
          authorType: systemKind ? 'system' : (conv.incoming ? 'requester' : 'agent'),
          incoming: conv.incoming === true && !systemKind,
          isPrivate: conv.private === true,
          visibility: conv.private ? 'private' : 'public',
          bodyHtml: conv.body || null,
          bodyText: decodeEntities(conv.body_text || null) || null,
          content: decodeEntities(conv.body_text || null) || null,
          occurredAt: conv.created_at ? new Date(conv.created_at) : new Date(),
          // fsUpdatedAt lets the edit check above compare timestamps instead
          // of bodies on the next pass.
          ...((Object.keys(recipients).length || conv.updated_at || systemKind)
            ? { rawPayload: { ...recipients, ...(conv.updated_at ? { fsUpdatedAt: conv.updated_at } : {}), ...(systemKind ? { tpSystemKind: systemKind } : {}) } }
            : {}),
        },
      });
      imported += 1;

      // Requester replies that arrived via FS behave like any other reply:
      // fire the workflow event (stable per-conversation stamp) + live update.
      if (conv.incoming === true && conv.private !== true && !systemKind) {
        import('./ticketLifecycleNotificationService.js')
          .then(({ emitTicketEvent }) => emitTicketEvent('ticket.reply_received', ticket.id, {
            source: 'freshservice_reconciliation',
            dedupeStamp: externalEntryId,
            // The reply facts (replyFacts.js) read `from` (mail intake's name) or `fromEmail`.
            extra: { externalEntryId, from: conv.from_email || null, fromEmail: conv.from_email || null },
          }))
          .catch(() => {});
      }
      this._broadcast(ticket, 'reply');
    }

    // Tasks ticked off on the FreshService copy (Simorgh B5): pull their status
    // back here too, not only when someone lists the ticket's tasks. Cheap when
    // the ticket has no mirrored tasks (one indexed query, no FS call).
    try {
      const { default: ticketTaskService } = await import('./ticketTaskService.js');
      await ticketTaskService._syncMirroredStatusFromFs(ticket);
    } catch (err) {
      logger.debug?.(`Mirror task status pull-back skipped for ${ticketDisplayRef(ticket)}: ${err.message}`);
    }

    if (fsTicket && typeof fsTicket === 'object' && fsTicket.id) {
      // Compare against the ticket as it is NOW, not the row loaded when the
      // pass began: a pass can wait minutes in the FreshService queue, and a
      // change made meanwhile (TP-1621, closed by Power Apps at 06:58 PT, was
      // compared as Open at 07:01) read as "FS copy edited out-of-band".
      const fresh = await Promise.resolve()
        .then(() => prisma.ticket.findUnique?.({
          where: { id: ticket.id },
          select: { status: true, mirrorState: true, assignedTechId: true, assignedTech: { select: { freshserviceId: true, name: true } } },
        }))
        .catch(() => null);
      if (fresh && fresh.status) ticket = { ...ticket, ...fresh };
      // Adopted while this pass waited: no drift check, no latest-change-wins.
      if (ticket.mirrorState === ADOPTED) return { imported, conflicts };
      // Our own change is still on its way to the copy (TP-1547, set Pending
      // 10:12, compared at 10:16): the copy is behind, not edited out-of-band.
      const writePending = ticket.mirrorState === 'pending';
      const fsStatusCode = Number(fsTicket.status);
      const ourStatusCode = await this._fsStatusCode(ticket);
      const fsResponder = fsTicket.responder_id ? Number(fsTicket.responder_id) : null;
      const ourResponder = ticket.assignedTech?.freshserviceId ? Number(ticket.assignedTech.freshserviceId) : null;
      const drift = [];
      const statusDrift = !writePending && Boolean(ourStatusCode && fsStatusCode && fsStatusCode !== ourStatusCode);
      const assigneeDrift = !writePending && fsResponder !== ourResponder;
      // Latest change wins (Vahid, 23 Sep 2026): a change made on the
      // FreshService copy AFTER Ticket Pulse's own last change is adopted here.
      // Only what is left unresolved is recorded as a conflict.
      let settled = { status: false, agent: false, notes: [] };
      if (statusDrift || assigneeDrift) {
        settled = await this._applyLatestChangeWins(ticket, fsTicket, client, { statusDrift, assigneeDrift })
          .catch((err) => {
            logger.warn(`Latest-change check failed for ${ticketDisplayRef(ticket)} (non-fatal): ${err.message}`);
            return { status: false, agent: false, notes: [] };
          });
      }
      if (statusDrift && !settled.status) drift.push(`status (FS ${fsStatusCode} vs TP ${ourStatusCode})`);
      if (assigneeDrift && !settled.agent) drift.push(`assignee (FS ${fsResponder || 'none'} vs TP ${ourResponder || 'none'})`);
      drift.push(...settled.notes);
      if (drift.length) {
        conflicts += 1;
        // The DB row is already de-duplicated per drift signature (TU-3c); the
        // log line was not — four drifted tickets produced ~54 identical warns
        // an hour (16 Sep 2026). Warn once per ticket+signature per hour, then
        // go quiet at debug level until the drift changes.
        const signature = drift.join(', ');
        if (!this._conflictWarnedAt) this._conflictWarnedAt = new Map();
        const prev = this._conflictWarnedAt.get(ticket.id);
        const stale = !prev || prev.signature !== signature || Date.now() - prev.at >= CONFLICT_WARN_INTERVAL_MS;
        if (stale) {
          logger.warn(`Mirror conflict on ${ticketDisplayRef(ticket)}: FS copy drifted — ${signature}`);
          this._conflictWarnedAt.set(ticket.id, { signature, at: Date.now() });
          if (this._conflictWarnedAt.size > 2000) this._conflictWarnedAt.delete(this._conflictWarnedAt.keys().next().value);
        } else {
          logger.debug?.(`Mirror conflict on ${ticketDisplayRef(ticket)} unchanged (${signature})`);
        }
        await this._recordMirrorConflict(ticket.id, { drift, fsId });
      }
    }

    return { imported, conflicts };
  }

  /**
   * One mirror_conflict row per drift signature (TU-3c). The 3-min sweep used
   * to re-log the identical drift every pass (116 rows on 27 ws5 tickets);
   * now a repeat bumps `lastSeenAt` / `count` on the latest row instead.
   */
  async _recordMirrorConflict(ticketId, { drift, fsId }) {
    const now = new Date();
    try {
      const last = await prisma.ticketActivity.findFirst({
        where: { ticketId, activityType: 'mirror_conflict' },
        orderBy: { performedAt: 'desc' },
        select: { id: true, details: true },
      });
      if (last && JSON.stringify(last.details?.drift ?? null) === JSON.stringify(drift)) {
        await prisma.ticketActivity.update({
          where: { id: last.id },
          data: {
            details: {
              ...(last.details || {}),
              lastSeenAt: now.toISOString(),
              count: (Number(last.details?.count) || 1) + 1,
            },
          },
        });
        return { deduped: true, id: last.id };
      }
    } catch { /* fall through to a fresh row */ }
    await ticketActivityRepository.create({
      ticketId,
      activityType: 'mirror_conflict',
      performedBy: 'Mirror reconciliation',
      performedAt: now,
      details: {
        drift,
        freshserviceTicketId: fsId,
        note: 'FS copy was edited out-of-band; Ticket Pulse remains source of truth',
        actorKind: 'mirror',
        firstSeenAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        count: 1,
      },
    }).catch(() => {});
    return { deduped: false };
  }

  // -------------------------------------------------- periodic reconcile

  /**
   * Periodic inbound reconcile (QA 07-06 #4: requester replies made in FS
   * never appeared in TP conversations because reconcile was never scheduled).
   * Independent of the OUTBOUND mirror flag — it's read-only against FS.
   */
  startReconcile() {
    if (this._reconcileTimer) return;
    if (process.env.NATIVE_TICKET_RECONCILE_ENABLED === 'false') return;
    const intervalMs = Number(process.env.NATIVE_TICKET_RECONCILE_INTERVAL_MS) || 3 * 60 * 1000;
    this._reconcileTimer = setInterval(() => {
      this._reconcileSweepOnce().catch((err) => logger.warn(`Mirror reconcile sweep failed (non-fatal): ${err.message}`));
    }, intervalMs);
    this._reconcileTimer.unref?.();
    logger.info(`Mirror inbound-reconcile worker started (every ${Math.round(intervalMs / 1000)}s)`);
  }

  stopReconcile() {
    if (this._reconcileTimer) clearInterval(this._reconcileTimer);
    this._reconcileTimer = null;
  }

  async _reconcileAllWorkspaces() {
    // Only workspaces that actually have TP-born mirrored tickets. This
    // candidate scan is cross-workspace (no registry to resolve against), so
    // it excludes the KNOWN-dead labels instead of listing open ones — a
    // workspace whose only mirrored tickets sit in custom statuses still
    // becomes a candidate; reconcile() then applies the workspace's own
    // registry-resolved open scope (Phase 8b).
    const rows = await prisma.ticket.groupBy({
      by: ['workspaceId'],
      where: {
        origin: TICKET_ORIGIN.TICKETPULSE,
        freshserviceTicketId: { not: null },
        status: { notIn: ['Deleted', 'Spam'] },
      },
    });
    for (const row of rows) {
      if (!(await this._workspaceActive(row.workspaceId))) continue;
      await this.reconcile(row.workspaceId, { activeOnly: true, limit: 30, deferWhenBusy: true }).catch(() => {});
    }
  }

  /**
   * One sweep at a time (13 Oct 2026). The timer fired every 3 minutes whether or not the last
   * sweep had finished. A sweep is paced at one FreshService read a second and stops for people,
   * so on a busy morning it outlasts the interval; the sweeps then piled up, each taking one
   * ticket and yielding (workspace 4 logged 30 passes in one minute at 08:19 PT). A tick that
   * finds a sweep still running does nothing: that sweep already resumes where it stopped.
   */
  async _reconcileSweepOnce() {
    if (this._reconcileSweeping) return { skipped: true, reason: 'sweep_running' };
    this._reconcileSweeping = true;
    try {
      await this._reconcileAllWorkspaces();
      return { skipped: false };
    } finally {
      this._reconcileSweeping = false;
    }
  }
}

const mirrorService = new MirrorService();

// A workspace's FreshService mode changed (FreshService exit A1): drop its
// cached clients and state; jobs parked while it was off resume on the way back.
onModeChange((workspaceId, mode) => mirrorService._onModeChange(workspaceId, mode));

export default mirrorService;
