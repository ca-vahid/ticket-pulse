import { fsTicketInclude } from './fsTagSyncService.js';
import { RECONCILE_MIN_GAP_MS, reconcileShouldYield, reconcileSlot } from '../utils/fsBackgroundPace.js';
import { findInFlightCopy } from '../utils/mirrorInFlight.js';
import { handOverClearedOnReopen, terminalBaseByName } from '../utils/handOverMarker.js';
import { createFreshServiceClient, FORBIDDEN_TICKET } from '../integrations/freshservice.js';
import {
  transformTickets,
  transformAgents,
  mapTechnicianIds,
  analyzeTicketActivities,
  transformTicketThreadEntries,
  transformTicketConversationEntries,
  getStatusString,
  getPriorityNumber,
} from '../integrations/freshserviceTransformer.js';
import { formatInTimeZone } from 'date-fns-tz';
import { runJobsInPool } from '../utils/parallelPool.js';
import technicianRepository from './technicianRepository.js';
import ticketRepository from './ticketRepository.js';
import ticketActivityRepository from './ticketActivityRepository.js';
import requesterRepository from './requesterRepository.js';
import ticketThreadRepository from './ticketThreadRepository.js';
import settingsRepository from './settingsRepository.js';
import syncLogRepository from './syncLogRepository.js';
import { recordFailedUpsert, retryFailedUpserts } from './syncFailedUpsertRegistry.js';
import { markQueueStatsDirty } from './queueStatsVersion.js';
import csatService from './csatService.js';
import noiseRuleService from './noiseRuleService.js';
import assignmentRepository from './assignmentRepository.js';
import assignmentPipelineService from './assignmentPipelineService.js';
import freshServiceActionService from './freshServiceActionService.js';
import ticketPriorityEventService from './ticketPriorityEventService.js';
import { recordPriorityChange } from './priorityHistoryService.js';
import notificationPreferenceService from './notificationPreferenceService.js';
import ticketLifecycleNotificationService from './ticketLifecycleNotificationService.js';
import {
  shouldTriggerAssignmentForLatestRun,
  shouldTriggerClassificationForLatestRun,
} from './assignmentFlowGuards.js';
import { getActivityRefreshReason } from './activitySyncFreshness.js';
import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { clearReadCache } from './dashboardReadCache.js';
import { ExternalAPIError } from '../utils/errors.js';
import { FreshServiceNotLinkedError, FreshServiceOffError, assertFreshServiceLinked } from '../utils/workspaceFsBinding.js';
import { fsGate, getModeRecord, isFreshServiceOff } from './fsModeService.js';
import { TICKET_ORIGIN, isTicketPulseOrigin } from '../utils/ticketOrigin.js';
import { repairMojibake } from '../utils/textEncoding.js';
import groupSyncService from './groupSyncService.js';
import ticketTypeService from './ticketTypeService.js';
import statusService from './statusService.js';

// Cap how much thread-preheat work runs per scheduled sync cycle so we keep
// budget headroom on the shared FS rate limiter (110/min). At ~24% already
// used by CSAT (see csat sync below), this leaves ~80 req/min available.
// 60 tickets x ~2 endpoints = ~120 requests = well inside the headroom and
// drains a typical day's backlog over 1-2 cycles.
const MAX_PREHEAT_TICKETS_PER_CYCLE = 60;
// Match the cap the daily review applies — keeps preheated and on-demand
// hydration consistent in shape, and bounds the conversation pagination
// for very long-running tickets.
const PREHEAT_MAX_CONVERSATIONS_PER_TICKET = 30;
// Worker-pool size for parallel FS calls during preheat. The shared rate
// limiter (maxConcurrent: 3) is the real cap; oversizing the pool just lets
// workers refill the limiter's queue without idle gaps.
const PREHEAT_POOL_SIZE = 8;
const NOISE_RULE_TRIGGER_SOURCE = 'noise_rule';
// Canonical actionable set. Phase 8b: sites with a workspaceId in scope
// resolve Open/Pending-BASE names via statusService instead; this Set remains
// only for isActionableUnassignedFreshServiceTicket, which inspects RAW
// FreshService payloads (label or numeric status id) before any workspace
// resolution exists — FS payloads never carry TP custom statuses.
const ACTIONABLE_TICKET_STATUSES = new Set(['Open', 'Pending']);
const ACTIONABLE_FRESHSERVICE_STATUS_IDS = new Set([2, 3]);
const INCREMENTAL_SYNC_OVERLAP_MS = 5 * 60 * 1000;
const RECENT_ASSIGNED_TICKET_NOTIFICATION_WINDOW_MS = 30 * 60 * 1000;
const ASSIGNMENT_CLEAR_VERIFICATION_WINDOW_MS = 90 * 1000;

function isRecentDate(value, now = Date.now()) {
  if (!value) return false;
  const time = new Date(value).getTime();
  return Number.isFinite(time) && now - time >= 0 && now - time <= RECENT_ASSIGNED_TICKET_NOTIFICATION_WINDOW_MS;
}

function shouldQueueFreshServiceAssignmentNotification(existingTicket, upsertedTicket) {
  if (!upsertedTicket?.assignedTechId) return false;
  if (existingTicket) {
    return Number(existingTicket.assignedTechId || 0) !== Number(upsertedTicket.assignedTechId);
  }
  return isRecentDate(upsertedTicket.createdAt) || isRecentDate(upsertedTicket.freshserviceUpdatedAt);
}

function hasActivityBackedRebound(analysis) {
  return analysis?.currentEpisode?.endMethod === 'rejected'
    && Boolean(analysis.currentEpisode.startedAt || analysis.currentEpisode.endedAt);
}

function isRecentAssignmentClearRisk(existingTicket, now = Date.now()) {
  const assignedAt = existingTicket?.assignedAt ? new Date(existingTicket.assignedAt).getTime() : NaN;
  const updatedAt = existingTicket?.updatedAt ? new Date(existingTicket.updatedAt).getTime() : NaN;
  const lastAssignmentWriteAt = Number.isFinite(assignedAt) ? assignedAt : updatedAt;
  return Number.isFinite(lastAssignmentWriteAt)
    && now - lastAssignmentWriteAt >= 0
    && now - lastAssignmentWriteAt <= ASSIGNMENT_CLEAR_VERIFICATION_WINDOW_MS;
}

function formatNoiseCategory(category) {
  if (!category) return null;
  return String(category)
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map(part => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ');
}

function isActionableUnassignedFreshServiceTicket(ticket) {
  if (!ticket || ticket.responder_id) return false;
  const status = ticket.status;
  if (typeof status === 'number') return ACTIONABLE_FRESHSERVICE_STATUS_IDS.has(status);
  return ACTIONABLE_TICKET_STATUSES.has(status);
}

// Note: SSE manager will be imported lazily to avoid circular dependency
let sseManager = null;
const getSSEManager = async () => {
  if (!sseManager) {
    const module = await import('../routes/sse.routes.js');
    sseManager = module.sseManager;
  }
  return sseManager;
};

// If a sync run holds the per-workspace lock longer than this, presume it hung
// (a hung 00:00Z run on 2026-07-07 silently blocked ALL ticket ingest for 64
// minutes) and let the next scheduled run take the lock over.
// FR 08-07 #13 cut this 30min → 10min, but prod (2026-08-18) showed HEALTHY
// Accounting full cycles run ~13 min median on the 5-min cadence: the 10-min
// watchdog stole the lock mid-run, flipped the sync_log row to failed, started
// a concurrent duplicate, then the original completed anyway — out-of-order
// completions + doubled FS load, and the flapping fed the sync-health alert
// storm. 20 min sits above the observed p95 cycle while still catching
// genuinely hung runs well before the old 30-min ceiling. The 60s fast lane
// keeps ticket data fresh throughout, so a slow full cycle costs nothing.
// Exported: syncHealthService uses the same threshold to void the in-flight
// "a sync is running" credit for hung runs.
export const SYNC_LOCK_STALE_MS = 20 * 60 * 1000;
// Open-ticket reconcile: re-check an open FS ticket at most this often.
// 3 Oct 2026 (Vahid): 15 min (was 1 h) so tickets deleted in FreshService
// leave Ticket Pulse sooner. ~800 open FS tickets -> ~50 low-priority
// calls/min, which always yield to interactive requests.
export const RECONCILE_RECHECK_MS = 15 * 60 * 1000;
// 3 Oct 2026: at 15 min the per-workspace loops (250 ms apart) burst to ~100
// calls/min while a 429 had cut the account cap to 134/min, and a person's
// request timed out in the queue. All workspaces now share one pace (1 call
// per RECONCILE_MIN_GAP_MS), and a batch stops early whenever the limiter is
// busy; the rest is picked up next cycle.
// 6 Oct 2026: the pace is shared with mirrorService.reconcile, so it lives in
// utils/fsBackgroundPace.js (re-exported here for existing imports).
export { RECONCILE_MIN_GAP_MS, reconcileShouldYield };

/**
 * Service for syncing data from FreshService
 */
// ---------------------------------------------------------------------------
// FS actor attribution + pending-writeback guard (MEGA 09-01 Phase RO-1/RO-5)
// ---------------------------------------------------------------------------

/** How far around the observed change we look for the FS status/assignment event. */
export const FS_ACTOR_WINDOW_MS = 2 * 60 * 1000;
/** A TP→FS status write-back protects the local status for at most this long. */
export const PENDING_WRITEBACK_WINDOW_MS = 10 * 60 * 1000;
/** Reconcile writers skip an identical status_changed row inside this window. */
export const DUPLICATE_STATUS_ROW_WINDOW_MS = 10 * 60 * 1000;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** "Dominic Bautista (FreshService)" — or plain "FreshService" when nobody is known. Never "System". */
export function fsActorLabel(name) {
  const clean = String(name || '').trim();
  return clean ? `${clean} (FreshService)` : 'FreshService';
}

/**
 * Pick the FS activity-feed line that explains a status/assignment change.
 * Accepts raw FS activities ({ actor:{name,id}, content, created_at }) or
 * cached thread entries ({ actorName, actorFreshserviceId, content,
 * occurredAt }). Prefers a line naming the new status; latest wins on ties.
 * Pure — unit-tested directly.
 */
export function resolveFsActorFromActivities(activities, {
  kind = 'status', sinceMs = null, untilMs = null, statusName = null,
} = {}) {
  if (!Array.isArray(activities) || activities.length === 0) return null;
  const pattern = kind === 'assignment' ? /set Agent as /i : /set Status as /i;
  const statusPattern = statusName && kind !== 'assignment'
    ? new RegExp(`set Status as ${escapeRegExp(statusName)}(?:\\b|$)`, 'i')
    : null;
  let best = null;
  for (const a of activities) {
    if (!a) continue;
    const content = String(a.content || '');
    if (!pattern.test(content)) continue;
    const rawAt = a.created_at ?? a.occurredAt ?? null;
    const at = rawAt ? new Date(rawAt).getTime() : NaN;
    if (!Number.isFinite(at)) continue;
    if (sinceMs !== null && at < sinceMs) continue;
    if (untilMs !== null && at > untilMs) continue;
    const score = statusPattern && statusPattern.test(content) ? 1 : 0;
    if (!best || score > best.score || (score === best.score && at > best.at)) {
      const fsId = a.actor?.id ?? a.actorFreshserviceId ?? null;
      best = {
        score,
        at,
        name: a.actor?.name ?? a.actorName ?? null,
        fsId: fsId === null || fsId === undefined ? null : String(fsId),
        content,
      };
    }
  }
  if (!best) return null;
  return { name: best.name || null, fsId: best.fsId, at: new Date(best.at), content: best.content };
}

class SyncService {
  constructor() {
    // ticketId -> { status, at (ms), fsUpdatedAt (ms|null) } — statuses Ticket
    // Pulse just wrote to FreshService (RO-5). Consulted by every FS→TP status
    // writer so a stale list snapshot can't revert a reopen we just made.
    this._pendingStatusWritebacks = new Map();
    // workspaceId (or 'backfill:<ws>') -> lock acquisition timestamp (ms)
    this.runningWorkspaces = new Map();
    this.lastSyncTime = null;
    this.currentStep = null;
    this.progressByWorkspace = new Map();
    this._embeddedRequesterNames = new Map();
    this._ticketPulseLookupCache = new Map();
    this.progress = {
      currentStep: null,
      techniciansSynced: 0,
      ticketsSynced: 0,
      requestersSynced: 0,
      totalSteps: 4,
      currentStepNumber: 0,
    };
  }

  get isRunning() {
    return this.runningWorkspaces.size > 0;
  }

  /**
   * Initialize FreshService client from settings
   * @returns {Promise<Object>} FreshService client instance
   */
  async _initializeClient(options = {}) {
    try {
      const config = await settingsRepository.getFreshServiceConfig();
      return createFreshServiceClient(config.domain, config.apiKey, options);
    } catch (error) {
      logger.error('Failed to initialize FreshService client:', error);
      throw new ExternalAPIError(
        'FreshService',
        'Failed to initialize API client. Check your FreshService credentials.',
        error,
      );
    }
  }

  /**
   * Get current rate limiter stats + FS headers from a single probe call.
   * Used by the /rate-limit-stats diagnostics endpoint.
   */
  async getRateLimitInfo() {
    try {
      const client = await this._initializeClient();
      return await client.getRateLimitInfo();
    } catch (error) {
      logger.error('Failed to fetch rate limit info:', error);
      return null;
    }
  }

  /**
   * Get the FreshService workspace ID for a given internal workspace ID.
   * Falls back to global settings if workspaceId is not provided.
   */
  async _getWorkspaceConfig(workspaceId) {
    if (workspaceId) {
      const config = await settingsRepository.getFreshServiceConfigForWorkspace(workspaceId);
      // QA 11-24 #4 review: a workspace with no FreshService link has a null
      // FS workspace filter, which would read EVERY FreshService workspace and
      // re-home their tickets here. Refuse it (configs without the flag —
      // older callers, test doubles — are taken as linked).
      // A linked workspace switched off (FreshService exit A1) gives its own code.
      if (config && config.freshserviceLinked === false) {
        throw config.freshserviceOff === true ? new FreshServiceOffError() : new FreshServiceNotLinkedError();
      }
      return config;
    }
    const config = await settingsRepository.getFreshServiceConfig();
    return { ...config, defaultTimezone: 'America/Vancouver', syncIntervalMinutes: 5 };
  }

  /**
   * Refuse a FreshService entry point (sync week, backfills, technician sync)
   * for a workspace with no FreshService link, before any lock or run row is
   * taken. A lookup failure is not a refusal — a live workspace is never
   * blocked by a hiccup; _getWorkspaceConfig is the backstop.
   */
  async _assertWorkspaceLinked(workspaceId) {
    if (!workspaceId) return;
    let row = null;
    try {
      row = await prisma.workspace.findUnique({ where: { id: Number(workspaceId) }, select: { freshserviceWorkspaceId: true } });
    } catch {
      return;
    }
    assertFreshServiceLinked(row);
    // FreshService exit A1: a workspace switched off is refused the same way
    // (409 freshservice_off). In Shadow the run goes ahead and is counted.
    const { mode } = await getModeRecord(workspaceId);
    if (mode === 'off') throw new FreshServiceOffError();
    if (mode === 'shadow') await fsGate(workspaceId, 'sync');
  }

  async _getTicketPulseLookupMaps(wsConfig) {
    const categoryField = wsConfig?.tpSkillCustomField;
    const subcategoryField = wsConfig?.tpSubskillCustomField;
    if (!categoryField || !subcategoryField) return {};
    const usesTicketPulseLookups = categoryField === 'lf_ticket_pulse_category'
      && subcategoryField === 'lf_ticket_pulse_subcategory';
    if (!usesTicketPulseLookups || !wsConfig.domain || !wsConfig.apiKey || !wsConfig.workspaceId) return {};

    const cacheKey = `${wsConfig.domain}:${wsConfig.workspaceId}:${categoryField}:${subcategoryField}`;
    const cached = this._ticketPulseLookupCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) return cached.maps;

    try {
      const client = createFreshServiceClient(wsConfig.domain, wsConfig.apiKey, {
        priority: 'low',
        source: 'ticket-pulse-lookup-map',
      });
      const objects = await client.listCustomObjects({ workspace_id: wsConfig.workspaceId });
      const byTitle = new Map(objects.map((object) => [object.title, object]));
      const categoryObject = byTitle.get('Ticket Pulse Skills');
      const subcategoryObject = byTitle.get('Ticket Pulse Subskills');
      if (!categoryObject || !subcategoryObject) return {};

      const [categoryRecords, subcategoryRecords] = await Promise.all([
        client.listCustomObjectRecords(categoryObject.id),
        client.listCustomObjectRecords(subcategoryObject.id),
      ]);
      const toLookupMap = (records) => new Map(records
        .map((record) => [record?.data?.bo_display_id ?? record?.bo_display_id ?? record?.id, record?.data?.name || record?.name])
        .filter(([id, name]) => id !== undefined && id !== null && name)
        .map(([id, name]) => [String(id), String(name)]));
      const maps = {
        tpSkillLookupMap: toLookupMap(categoryRecords),
        tpSubskillLookupMap: toLookupMap(subcategoryRecords),
      };
      this._ticketPulseLookupCache.set(cacheKey, { maps, expiresAt: Date.now() + 5 * 60 * 1000 });
      return maps;
    } catch (error) {
      logger.warn('Could not build Ticket Pulse lookup maps from FreshService custom objects', {
        workspaceId: wsConfig.workspaceId,
        error: error.message,
      });
      return {};
    }
  }

  // ========================================
  // EPISODE RECONCILIATION
  // ========================================

  /**
   * Reconcile assignment episodes from FS activity analysis into DB.
   * Inserts new episodes and closes stale open ones.
   */
  async _reconcileEpisodes(ticketId, workspaceId, analysis, techNameMap) {
    try {
      const existingEpisodes = await prisma.ticketAssignmentEpisode.findMany({
        where: { ticketId },
        orderBy: { startedAt: 'asc' },
      });
      const existingSet = new Set(existingEpisodes.map((e) => e.startedAt.getTime()));

      for (const ep of analysis.episodes) {
        const techId = techNameMap.get(ep.agentName);
        if (!techId) {
          logger.debug(`Episode skip: tech "${ep.agentName}" not found in map for ticket ${ticketId}`);
          continue;
        }

        const startMs = new Date(ep.startedAt).getTime();
        if (existingSet.has(startMs)) {
          // Update existing episode end state if it changed
          const existing = existingEpisodes.find((e) => e.startedAt.getTime() === startMs);
          if (existing && existing.endMethod !== ep.endMethod) {
            await prisma.ticketAssignmentEpisode.update({
              where: { id: existing.id },
              data: {
                endedAt: ep.endedAt ? new Date(ep.endedAt) : null,
                endMethod: ep.endMethod || null,
                endActorName: ep.endActorName || null,
              },
            });
          }
          continue;
        }

        // Two episodes in one analysis can share a start (two hand-offs in the
        // same second). Remember each start we insert, and treat a unique
        // clash on (ticket_id, started_at) as "already there" so the rest of
        // the ticket's episodes still land instead of the loop aborting.
        existingSet.add(startMs);
        try {
          await prisma.ticketAssignmentEpisode.create({
            data: {
              ticketId,
              technicianId: techId,
              workspaceId,
              startedAt: new Date(ep.startedAt),
              endedAt: ep.endedAt ? new Date(ep.endedAt) : null,
              startMethod: ep.startMethod || 'unknown',
              startAssignedByName: ep.startAssignedByName || null,
              endMethod: ep.endMethod || null,
              endActorName: ep.endActorName || null,
            },
          });
        } catch (createErr) {
          if (createErr?.code !== 'P2002') throw createErr;
          logger.debug(`Episode skip: ticket ${ticketId} already has an episode starting ${new Date(ep.startedAt).toISOString()}`);
        }
      }
    } catch (error) {
      logger.error(`Failed to reconcile episodes for ticket ${ticketId}:`, error);
    }
  }

  /**
   * Resolve an FS responder ID to our internal technician ID. If the agent
   * isn't in our DB at all (e.g. contractor, agent from a different
   * workspace, or never-synced), fetch them from FS and insert as an
   * inactive tech so future assignments resolve cleanly without manual
   * intervention. Returns { techId, tech } or null if resolution failed.
   */
  async _resolveResponderTech(fsResponderId, workspaceId, client = null) {
    if (!fsResponderId) return null;
    const fsIdBig = BigInt(fsResponderId);

    // First: look in our DB. We deliberately accept inactive techs here —
    // a deactivated agent is still the responder for tickets assigned to
    // them, and we want the assignment tracked. Prefer the matching
    // workspace if present, otherwise fall back to any workspace match.
    let tech = await prisma.technician.findFirst({
      where: { freshserviceId: fsIdBig, workspaceId },
      select: { id: true, name: true, workspaceId: true, isActive: true },
    });
    if (!tech) {
      tech = await prisma.technician.findFirst({
        where: { freshserviceId: fsIdBig },
        select: { id: true, name: true, workspaceId: true, isActive: true },
      });
    }
    if (tech) return { techId: tech.id, tech };

    // FreshService switched off for this workspace: local rows only.
    if (workspaceId && !(await fsGate(workspaceId, 'sync'))) return null;

    // Not in DB: fetch from FS and upsert as inactive. This closes the gap
    // where a ticket is assigned to an agent that our system doesn't
    // track (e.g. external contractor, agent in a different group).
    try {
      const fsClient = client || await this._initializeClient();
      const fsAgent = await fsClient.fetchAgent(Number(fsResponderId));
      if (!fsAgent) return null;
      const firstName = fsAgent.first_name || '';
      const lastName = fsAgent.last_name || '';
      const name = `${firstName} ${lastName}`.trim() || fsAgent.email || `FS Agent ${fsResponderId}`;
      const created = await prisma.technician.create({
        data: {
          freshserviceId: fsIdBig,
          name,
          email: fsAgent.email || null,
          isActive: false, // Inactive by default — don't affect load counts / recs
          workspaceId,
        },
        select: { id: true, name: true, workspaceId: true, isActive: true },
      });
      logger.info('Auto-upserted untracked FS agent for assignment resolution', {
        fsAgentId: fsResponderId, name, workspaceId, techId: created.id,
      });
      return { techId: created.id, tech: created };
    } catch (error) {
      // Composite unique constraint collision can happen if a parallel sync
      // inserted them first — re-fetch.
      if (error.code === 'P2002') {
        const retry = await prisma.technician.findFirst({
          where: { freshserviceId: fsIdBig },
          select: { id: true, name: true, workspaceId: true, isActive: true },
        });
        if (retry) return { techId: retry.id, tech: retry };
      }
      logger.warn('Failed to resolve unknown FS responder', {
        fsAgentId: fsResponderId, workspaceId, error: error.message,
      });
      return null;
    }
  }

  /**
   * Bounce-detection: a technician returned the ticket to the queue (verified
   * by FreshService activity) and it is still active. Exactly ONE pipeline
   * run is created per rejection EVENT — the trigger condition ("last episode
   * rejected + unassigned + open") is a STATE that stays true on every sync
   * pass, so without event-level dedupe a single unassignment used to spawn a
   * new run per pass (the #230490 review-queue loop).
   *
   * Guards:
   *  - Skip without FS rejection-activity evidence (or without a timestamp
   *    identifying the event — nothing to dedupe on means nothing safe to do)
   *  - Skip if assignment pipeline isn't enabled for the workspace
   *  - Skip if ANY prior run already handled this same rejection event
   *  - Skip if there's already an open (queued/running) run for this ticket
   *  - Past MAX_AUTO_REBOUNDS_PER_TICKET distinct returns, park ONE
   *    "needs manual review" run instead of auto-rerouting forever
   */
  async _handleTicketRebound(upsertedTicket, existingTicket, analysis, workspaceId) {
    // Run creation + guards live in reboundRunService (shared with TP-born
    // hand-backs, QA 09-25 item 3).
    try {
      if (!hasActivityBackedRebound(analysis)) {
        logger.warn('Bounce detection skipped: no FreshService rejection activity evidence', {
          ticketId: upsertedTicket?.id,
          freshserviceTicketId: upsertedTicket?.freshserviceTicketId?.toString?.(),
          previousTechId: existingTicket?.assignedTechId || null,
          currentEpisodeEndMethod: analysis?.currentEpisode?.endMethod || null,
        });
        return;
      }

      // Identify the rejection EVENT and the previous assignee up front —
      // both branches need them, and the event timestamp is the dedupe key.
      const lastEpisode = analysis?.currentEpisode;
      let prevTechName = lastEpisode?.agentName || null;
      let unassignedAt = lastEpisode?.endedAt || null;
      let unassignedByName = lastEpisode?.endActorName || null;
      if ((!unassignedAt || !unassignedByName) && analysis?.events?.length) {
        const lastReject = [...analysis.events].reverse().find((e) => e.type === 'rejected');
        if (lastReject) {
          unassignedAt = unassignedAt || lastReject.timestamp;
          unassignedByName = unassignedByName || lastReject.actorName;
        }
      }
      if (!unassignedAt) {
        logger.warn('Bounce detection skipped: rejection carries no timestamp to identify the event', {
          ticketId: upsertedTicket.id,
        });
        return;
      }
      const rejectionKey = new Date(unassignedAt).toISOString();

      // Cheap early exits first (pipeline off / event already handled): the
      // rebound STATE stays true on every sync pass.
      const { reboundPrecheck, queueReboundRun } = await import('./reboundRunService.js');
      const pre = await reboundPrecheck({ ticketId: upsertedTicket.id, workspaceId, rejectionKey });
      if (pre) return;

      // The REAL bounce count: distinct rejected episodes — never run rows,
      // which historically duplicated per sync pass and inflated the story
      // ("rejected by 3 successive technicians" after ONE return).
      const rejectionCount = Math.max(1, await prisma.ticketAssignmentEpisode.count({
        where: { ticketId: upsertedTicket.id, endMethod: 'rejected' },
      }));

      // Resolve the previous assignee id (snapshot first, then by name —
      // the snapshot can miss short-lived assignments between sync ticks).
      let prevTechId = null;
      if (existingTicket?.assignedTechId) {
        const prevTech = await prisma.technician.findUnique({
          where: { id: existingTicket.assignedTechId },
          select: { id: true, name: true },
        });
        if (prevTech) {
          prevTechId = prevTech.id;
          prevTechName = prevTechName || prevTech.name;
        }
      } else if (prevTechName) {
        const prevTech = await prisma.technician.findFirst({
          where: { name: prevTechName, workspaceId },
          select: { id: true, name: true },
        });
        if (prevTech) {
          prevTechId = prevTech.id;
          prevTechName = prevTech.name;
        }
      }

      // Hand-back reason (QA 09-25 item 3): the unassign was done in Ticket
      // Pulse and the agent said why — FreshService only shows the API user.
      const { default: ticketHandBackService, reasonForRebound } = await import('./ticketHandBackService.js');
      const pendingHandBack = await ticketHandBackService.findPendingForRebound({
        ticketId: upsertedTicket.id, technicianId: prevTechId, unassignedAt: rejectionKey,
      });
      const handBackReason = reasonForRebound(pendingHandBack);
      // QA 10-07 #2: the hand-back sweep already routed this unassign from
      // our own record (the sync was late) - one run per hand-back.
      if (pendingHandBack?.pipelineRunId) {
        logger.debug('Bounce detection: hand-back already routed by the sweep, skipping', {
          ticketId: upsertedTicket.id, handBackId: pendingHandBack.id, runId: pendingHandBack.pipelineRunId,
        });
        return;
      }

      const reboundFrom = {
        previousTechId: prevTechId,
        previousTechName: prevTechName || 'Unknown',
        unassignedAt: rejectionKey,
        unassignedByName: pendingHandBack?.actorName || unassignedByName || null,
        reboundCount: rejectionCount,
        verifiedByFreshserviceActivity: true,
        source: 'freshservice_activity',
        ...(handBackReason ? { reason: handBackReason } : {}),
      };
      // Honest phrasing: a self-picked assignment that was returned is a very
      // different story than an auto-assignment that bounced.
      const selfPicked = lastEpisode?.startMethod === 'self_picked';
      const returnedPhrase = `${prevTechName || 'The previous assignee'} ${selfPicked
        ? 'picked this ticket up themselves and later returned it to the queue'
        : 'was assigned this ticket and returned it to the queue'} on ${rejectionKey.slice(0, 10)}`;

      if (pendingHandBack) {
        const episode = await Promise.resolve().then(() => prisma.ticketAssignmentEpisode.findFirst({
          where: { ticketId: upsertedTicket.id, endMethod: 'rejected', ...(prevTechId ? { technicianId: prevTechId } : {}) },
          orderBy: { endedAt: 'desc' },
          select: { id: true },
        })).catch(() => null);
        if (episode?.id) await ticketHandBackService.attach(pendingHandBack.id, { episodeId: episode.id });
      }

      await queueReboundRun({
        ticketId: upsertedTicket.id,
        workspaceId,
        reboundFrom,
        returnedPhrase,
        prechecked: true,
        freshserviceTicketId: upsertedTicket.freshserviceTicketId,
        onRun: pendingHandBack ? (run) => ticketHandBackService.attach(pendingHandBack.id, { pipelineRunId: run.id }) : null,
      });
    } catch (error) {
      logger.error(`Bounce detection failed for ticket ${upsertedTicket.id}:`, error);
    }
  }

  // ------------------------------------------------------------------
  // RO-1 / RO-5 / TU-3 helpers
  // ------------------------------------------------------------------

  /**
   * Who did it in FreshService? Looks at this pass's activity feed first, then
   * the cached status_event / assignment_event thread entries (an earlier pass
   * may already have stored the line). `since` = the FS updated_at we last
   * stored — the change we're attributing happened after it (±2 min slack).
   */
  async _resolveFsActor(ticketId, activities, { kind = 'status', since = null, statusName = null } = {}) {
    const untilMs = Date.now() + FS_ACTOR_WINDOW_MS;
    const sinceBase = since ? new Date(since).getTime() : NaN;
    const sinceMs = Number.isFinite(sinceBase)
      ? sinceBase - FS_ACTOR_WINDOW_MS
      : Date.now() - 24 * 60 * 60 * 1000;
    let hit = resolveFsActorFromActivities(activities, { kind, sinceMs, untilMs, statusName });
    if (hit) return hit;
    try {
      const rows = await prisma.ticketThreadEntry.findMany({
        where: {
          ticketId,
          source: 'freshservice_activity',
          eventType: kind === 'assignment' ? 'assignment_event' : 'status_event',
          occurredAt: { gte: new Date(sinceMs) },
        },
        orderBy: { occurredAt: 'desc' },
        take: 10,
        select: { actorName: true, actorFreshserviceId: true, content: true, occurredAt: true },
      });
      hit = resolveFsActorFromActivities(rows, { kind, sinceMs, untilMs, statusName });
    } catch { /* attribution is best-effort */ }
    return hit || null;
  }

  /** Details block shared by every sync-observed audit row. */
  _fsActorDetails(fsActor, actorKind = 'freshservice_sync') {
    return {
      via: 'freshservice',
      actorKind,
      actorName: fsActor?.name || null,
      actorFsId: fsActor?.fsId || null,
    };
  }

  /** Called by ticketService.updateFsTicket right after a confirmed status write. */
  notePendingStatusWriteback(ticketId, { status, fsUpdatedAt = null } = {}) {
    if (!ticketId || !status) return;
    const echo = fsUpdatedAt ? new Date(fsUpdatedAt).getTime() : NaN;
    this._pendingStatusWritebacks.set(Number(ticketId), {
      status,
      at: Date.now(),
      fsUpdatedAt: Number.isFinite(echo) ? echo : null,
    });
  }

  /**
   * Should an FS→TP status overwrite be held back? True while Ticket Pulse
   * wrote a status to FreshService (≤10 min ago) and the incoming payload's
   * FS updated_at is OLDER than that write — i.e. the snapshot predates our
   * write-back and would revert it. Falls back to the durable fs_write_back
   * audit row when the in-process marker is gone (restart, other instance).
   */
  async _statusWritebackHold(existingTicket, incomingFsUpdatedAt) {
    const ticketId = Number(existingTicket?.id);
    if (!ticketId) return null;
    const now = Date.now();
    let marker = this._pendingStatusWritebacks.get(ticketId) || null;
    if (marker && now - marker.at > PENDING_WRITEBACK_WINDOW_MS) {
      this._pendingStatusWritebacks.delete(ticketId);
      marker = null;
    }
    if (!marker) {
      try {
        const row = await prisma.ticketActivity.findFirst({
          where: {
            ticketId,
            activityType: 'fs_write_back',
            performedAt: { gte: new Date(now - PENDING_WRITEBACK_WINDOW_MS) },
          },
          orderBy: { performedAt: 'desc' },
          select: { performedAt: true, details: true },
        });
        const statusChange = row?.details?.changes?.status;
        if (row && statusChange?.to) {
          const echo = row.details?.fsUpdatedAt ? new Date(row.details.fsUpdatedAt).getTime() : NaN;
          marker = {
            status: statusChange.to,
            at: new Date(row.performedAt).getTime(),
            fsUpdatedAt: Number.isFinite(echo) ? echo : null,
          };
        }
      } catch { /* guard is best-effort */ }
    }
    if (!marker) return null;
    const incoming = incomingFsUpdatedAt ? new Date(incomingFsUpdatedAt).getTime() : NaN;
    const writeStamp = marker.fsUpdatedAt ?? marker.at;
    // FreshService has caught up (its updated_at is at/after our write) —
    // whatever it says now is newer truth, release the hold.
    if (Number.isFinite(incoming) && incoming >= writeStamp) {
      this._pendingStatusWritebacks.delete(ticketId);
      return null;
    }
    return marker;
  }

  /**
   * TU-3d: the reconcile writers used to log the same Open→Spam row every
   * sweep (86 rows in 3.5 min on one ticket). Skip when the latest
   * status_changed on the ticket already says the same thing recently.
   */
  async _recentDuplicateStatusChange(ticketId, newStatus, note) {
    try {
      const last = await prisma.ticketActivity.findFirst({
        where: { ticketId, activityType: 'status_changed' },
        orderBy: { performedAt: 'desc' },
        select: { performedAt: true, details: true },
      });
      if (!last) return false;
      const age = Date.now() - new Date(last.performedAt).getTime();
      return age <= DUPLICATE_STATUS_ROW_WINDOW_MS
        && last.details?.newStatus === newStatus
        && (last.details?.note || null) === (note || null);
    } catch {
      return false;
    }
  }

  /** Advance the reconcile cursor only — never touches updated_at. */
  async _touchReconciled(ticketId) {
    try {
      await prisma.$executeRaw`UPDATE tickets SET last_reconciled_at = NOW() WHERE id = ${ticketId}`;
    } catch (error) {
      logger.debug(`last_reconciled_at touch failed for ticket ${ticketId} (non-fatal): ${error.message}`);
    }
  }

  /**
   * Write FS-sourced events as TicketActivity rows, deduplicating by timestamp + type.
   */
  async _writeEventActivities(ticketId, events) {
    try {
      const existing = await prisma.ticketActivity.findMany({
        where: { ticketId },
        select: { activityType: true, performedAt: true },
      });
      const existingSet = new Set(
        existing.map((e) => `${e.activityType}:${e.performedAt.getTime()}`),
      );

      for (const evt of events) {
        const key = `${evt.type}:${new Date(evt.timestamp).getTime()}`;
        if (existingSet.has(key)) continue;

        // These rows replay FreshService's own activity feed — the actor is
        // whoever acted in FS (a human or an FS workflow), observed by sync.
        const details = { via: 'freshservice', actorKind: 'freshservice_sync' };
        if (evt.actorFsId) details.actorFsId = evt.actorFsId;
        if (evt.agentName) details.agentName = evt.agentName;
        if (evt.groupName !== undefined) details.groupName = evt.groupName;
        if (evt.source) details.source = evt.source;

        await prisma.ticketActivity.create({
          data: {
            ticketId,
            activityType: evt.type,
            performedBy: evt.actorName || 'FreshService',
            performedAt: new Date(evt.timestamp),
            details,
          },
        });
      }
    } catch (error) {
      logger.error(`Failed to write event activities for ticket ${ticketId}:`, error);
    }
  }

  async _writeThreadEntries(ticketId, workspaceId, activities) {
    try {
      const entries = transformTicketThreadEntries(activities, { ticketId, workspaceId });
      if (entries.length === 0) return;
      await ticketThreadRepository.bulkUpsert(entries);
    } catch (error) {
      logger.error(`Failed to write thread entries for ticket ${ticketId}:`, error);
    }
  }

  async _verifyAssignedToUnassignedSnapshot({
    client,
    ticket,
    existingTicket,
    workspaceId,
    analysisPayload,
    source,
  }) {
    const result = {
      analysisPayload,
      confirmedRebound: hasActivityBackedRebound(analysisPayload?.analysis),
      assignmentClearVerification: null,
    };

    if (
      !existingTicket?.assignedTechId
      || (ticket.assignedTechId !== null && ticket.assignedTechId !== undefined)
    ) {
      return result;
    }

    const freshserviceTicketId = ticket.freshserviceTicketId || existingTicket.freshserviceTicketId;
    const recentLocalAssignment = isRecentAssignmentClearRisk(existingTicket);

    if (result.confirmedRebound) {
      result.assignmentClearVerification = {
        source: 'freshservice_activity',
        verifiedByFreshserviceActivity: true,
        reason: 'activity_rejected_episode',
        recentLocalAssignment,
      };
      return result;
    }

    let currentSnapshot = null;
    try {
      if (client?.fetchTicketSnapshot) {
        currentSnapshot = await client.fetchTicketSnapshot(Number(freshserviceTicketId));
      } else if (client?.getTicket) {
        currentSnapshot = await client.getTicket(Number(freshserviceTicketId));
      }
    } catch (error) {
      logger.warn('Assignment clear verification failed; preserving existing local assignee', {
        ticketId: existingTicket.id,
        freshserviceTicketId: freshserviceTicketId?.toString?.() || String(freshserviceTicketId),
        previousTechId: existingTicket.assignedTechId,
        source,
        error: error.message,
      });
      ticket.assignedTechId = existingTicket.assignedTechId;
      result.assignmentClearVerification = {
        source: 'verification_failed',
        verifiedByFreshserviceActivity: false,
        reason: 'current_snapshot_fetch_failed',
        recentLocalAssignment,
      };
      return result;
    }

    if (!currentSnapshot) {
      logger.warn('Assignment clear verification skipped; preserving existing local assignee because current snapshot is unavailable', {
        ticketId: existingTicket.id,
        freshserviceTicketId: freshserviceTicketId?.toString?.() || String(freshserviceTicketId),
        previousTechId: existingTicket.assignedTechId,
        source,
      });
      ticket.assignedTechId = existingTicket.assignedTechId;
      result.assignmentClearVerification = {
        source: 'verification_unavailable',
        verifiedByFreshserviceActivity: false,
        reason: 'current_snapshot_unavailable',
        recentLocalAssignment,
      };
      return result;
    }

    const currentResponderId = currentSnapshot?.responder_id || null;
    if (currentResponderId) {
      const resolved = await this._resolveResponderTech(
        currentResponderId,
        workspaceId,
        client,
      );
      ticket.assignedFreshserviceId = currentResponderId;
      ticket.assignedTechId = resolved?.techId || existingTicket.assignedTechId;
      ticket.assignedAt = ticket.assignedAt || existingTicket.assignedAt || undefined;
      result.assignmentClearVerification = {
        source: 'freshservice_current_snapshot',
        verifiedByFreshserviceActivity: false,
        reason: 'current_snapshot_has_responder',
        currentResponderId: Number(currentResponderId),
        preservedTechId: ticket.assignedTechId,
        recentLocalAssignment,
      };
      logger.info('Ignored stale unassigned snapshot because FreshService current ticket is assigned', {
        ticketId: existingTicket.id,
        freshserviceTicketId: freshserviceTicketId?.toString?.() || String(freshserviceTicketId),
        previousTechId: existingTicket.assignedTechId,
        currentResponderId: Number(currentResponderId),
        resolvedTechId: resolved?.techId || null,
        source,
      });
      return result;
    }

    let effectivePayload = analysisPayload;
    if (!hasActivityBackedRebound(effectivePayload?.analysis) && client?.fetchTicketActivities) {
      try {
        const activities = await client.fetchTicketActivities(Number(freshserviceTicketId));
        const analysis = analyzeTicketActivities(Array.isArray(activities) ? activities : []);
        effectivePayload = {
          analysis,
          activities: Array.isArray(activities) ? activities : [],
          activityFetchSucceeded: true,
          freshserviceUpdatedAt: currentSnapshot?.updated_at
            ? new Date(currentSnapshot.updated_at)
            : (ticket.freshserviceUpdatedAt || null),
        };
      } catch (error) {
        logger.warn('Assignment clear activity verification failed; accepting current unassigned snapshot without rebound', {
          ticketId: existingTicket.id,
          freshserviceTicketId: freshserviceTicketId?.toString?.() || String(freshserviceTicketId),
          previousTechId: existingTicket.assignedTechId,
          source,
          error: error.message,
        });
        effectivePayload = {
          ...effectivePayload,
          activityFetchSucceeded: false,
          errorMessage: error.message || String(error),
          freshserviceUpdatedAt: currentSnapshot?.updated_at
            ? new Date(currentSnapshot.updated_at)
            : (ticket.freshserviceUpdatedAt || null),
        };
      }
    }

    result.analysisPayload = effectivePayload;
    result.confirmedRebound = hasActivityBackedRebound(effectivePayload?.analysis);
    result.assignmentClearVerification = {
      source: result.confirmedRebound ? 'freshservice_activity' : 'freshservice_current_snapshot',
      verifiedByFreshserviceActivity: result.confirmedRebound,
      reason: result.confirmedRebound
        ? 'activity_rejected_episode'
        : 'current_snapshot_unassigned_without_rejection_activity',
      currentResponderId: null,
      recentLocalAssignment,
    };

    return result;
  }

  /**
   * Preheat ticket thread data (activities + conversations) for today's
   * cohort during regular sync so the daily review has near-zero cold
   * fetches and finishes in seconds instead of minutes.
   *
   * Cohort: any ticket created OR updated OR resolved OR closed since the
   * start of today in the workspace's timezone — this matches the cohort
   * the daily review actually scores.
   *
   * Skip rule: per (ticketId, source) pair, if the most recent cached
   * thread entry's occurredAt is >= ticket.updatedAt, the cache is fresh
   * for that source and we don't re-fetch.
   *
   * Cap: at most MAX_PREHEAT_TICKETS_PER_CYCLE tickets per call, oldest
   * ticket.updatedAt first so a backlog drains over a few cycles and one
   * cycle never blows the FS rate-limit budget.
   *
   * Errors on a single ticket are logged + swallowed; one bad ticket
   * never aborts the cycle.
   */
  async _preheatTicketThreads(workspaceId) {
    try {
      const workspace = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { id: true, name: true, defaultTimezone: true },
      });
      if (!workspace) return { skipped: true, reason: 'workspace_not_found' };

      // Per-workspace opt-in. Workspaces that don't use Daily Review
      // shouldn't pay the FS API budget tax for conversation pulls they
      // will never read, so this is off by default. Admin enables it via
      // Configuration → Daily Review Automation in the UI.
      const assignmentConfig = await prisma.assignmentConfig.findUnique({
        where: { workspaceId },
        select: { dailyReviewPreheatEnabled: true },
      });
      if (!assignmentConfig?.dailyReviewPreheatEnabled) {
        return { skipped: true, reason: 'preheat_disabled_for_workspace' };
      }

      // FreshService switched off: the daily review reads the cache only.
      if (!(await fsGate(workspaceId, 'thread_pull'))) {
        return { skipped: true, reason: 'freshservice_off' };
      }

      const fsConfig = await settingsRepository.getFreshServiceConfigForWorkspace(workspaceId);
      if (!fsConfig?.domain || !fsConfig?.apiKey) {
        return { skipped: true, reason: 'freshservice_not_configured' };
      }

      const tz = workspace.defaultTimezone || 'America/Vancouver';
      const todayLocal = formatInTimeZone(new Date(), tz, 'yyyy-MM-dd');
      // ISO datetime at 00:00 in the workspace TZ → JS Date in UTC
      const startIso = formatInTimeZone(new Date(`${todayLocal}T12:00:00.000Z`), tz, 'yyyy-MM-dd\'T\'00:00:00XXX');
      const startOfDay = new Date(startIso);

      // Cohort: only include tickets whose FS-side state changed today.
      // We deliberately do NOT key off `updatedAt` because Prisma's
      // `@updatedAt` auto-bumps on every local DB write (every sync
      // touches every recent ticket), which would balloon the cohort to
      // thousands of tickets a day and the cap would never drain a
      // useful subset.
      const cohort = await prisma.ticket.findMany({
        where: {
          workspaceId,
          origin: TICKET_ORIGIN.FRESHSERVICE, // preheat fetches FS activities/conversations; TP-born threads are local
          // Perf Phase 1 (6 Dec 2026): two indexed columns instead of five.
          // assignedAt / resolvedAt / closedAt were dropped from the OR: every
          // assignment, resolution or close of a FreshService ticket — made in
          // FreshService or written back from Ticket Pulse — bumps FreshService's
          // updated_at, which sync stores in freshserviceUpdatedAt, so those
          // tickets are already in the cohort. Three unindexed date columns
          // forced a scan of the workspace's tickets on every sync cycle.
          OR: [
            { createdAt: { gte: startOfDay } },
            // FreshService's own updated_at (QA 09-09 #5) — NOT Prisma's
            // local `updatedAt`, which the caveat above rightly warns about.
            // This is the only signal that catches a ticket whose sole change
            // today was a note added on the FreshService side: merging into an
            // older ticket writes two notes onto it and touches nothing else,
            // so without this the merge TARGET never enters the cohort at all.
            // Bounded by the per-ticket conversations cursor below and by
            // MAX_PREHEAT_TICKETS_PER_CYCLE.
            { freshserviceUpdatedAt: { gte: startOfDay } },
          ],
        },
        select: {
          id: true,
          freshserviceTicketId: true,
          createdAt: true,
          assignedAt: true,
          resolvedAt: true,
          closedAt: true,
          freshserviceUpdatedAt: true,
          conversationsSyncFreshserviceUpdatedAt: true,
        },
        orderBy: { createdAt: 'asc' },
      });

      if (cohort.length === 0) {
        return { skipped: false, ticketsConsidered: 0, ticketsHydrated: 0 };
      }

      // Per-source latest occurredAt across the entire cohort in one query
      // instead of N round-trips; without this, preheat would ironically
      // become its own bottleneck on workspaces with thousands of cached
      // entries per ticket.
      const cohortIds = cohort.map((t) => t.id);
      const latestRows = await prisma.ticketThreadEntry.groupBy({
        by: ['ticketId', 'source'],
        where: { workspaceId, ticketId: { in: cohortIds } },
        _max: { occurredAt: true },
      });
      const latestByPair = new Map(); // key = `${ticketId}::${source}` → Date
      for (const row of latestRows) {
        latestByPair.set(`${row.ticketId}::${row.source}`, row._max.occurredAt);
      }

      // Per-ticket "newest known FS state change" — used to decide whether
      // the cache is fresh. Compare against the latest entry's occurredAt
      // per source: if the cache hasn't seen this state change yet, refetch.
      const newestFsChange = (t) => {
        const candidates = [t.createdAt, t.assignedAt, t.resolvedAt, t.closedAt]
          .filter(Boolean)
          .map((d) => d.getTime());
        return candidates.length > 0 ? new Date(Math.max(...candidates)) : null;
      };

      // Build the actual job list, applying the per-source freshness skip.
      // Activities source key matches what transformTicketThreadEntries writes
      // ("freshservice_activity"); conversations writes "freshservice_conversation".
      const jobs = [];
      const ticketsToHydrate = new Set();
      for (const ticket of cohort) {
        const fsChange = newestFsChange(ticket);
        const latestActivities = latestByPair.get(`${ticket.id}::freshservice_activity`);
        const latestConversations = latestByPair.get(`${ticket.id}::freshservice_conversation`);

        if (!latestActivities || (fsChange && latestActivities < fsChange)) {
          jobs.push({ ticket, kind: 'activities' });
          ticketsToHydrate.add(ticket.id);
        }
        // Conversations use FreshService's own updated_at, not newestFsChange
        // (QA 09-09 #5). A note added on the FS side — a merge note on the
        // merge TARGET being the case Kirsten hit — bumps updated_at but
        // touches none of created/assigned/resolved/closed, so the old test
        // never re-read the thread and the note was invisible in Ticket Pulse.
        // The per-ticket cursor stops an updated_at that moved for some other
        // reason from re-fetching this ticket on every cycle for ever.
        const fsUpdated = ticket.freshserviceUpdatedAt || null;
        const convCursor = ticket.conversationsSyncFreshserviceUpdatedAt || null;
        // The cursor is authoritative once it has caught up with FS's
        // updated_at: a ticket with no conversations at all (a fresh e-mail
        // ticket nobody has replied to) or whose only reply predates its
        // resolvedAt would otherwise count as stale for ever and be re-read
        // every cycle — 60 wasted FS calls per 5 min on a busy day (14 Sep
        // 2026, Accounting, 194-ticket cohort), enough to starve the mirror.
        const cursorCaughtUp = Boolean(fsUpdated && convCursor && convCursor >= fsUpdated);
        const conversationsStale = !cursorCaughtUp && (
          !latestConversations
          || (fsUpdated && (!convCursor || convCursor < fsUpdated))
          || (fsChange && latestConversations < fsChange)
        );
        if (conversationsStale) {
          jobs.push({ ticket, kind: 'conversations', fsUpdated });
          ticketsToHydrate.add(ticket.id);
        }

        if (ticketsToHydrate.size >= MAX_PREHEAT_TICKETS_PER_CYCLE) break;
      }

      if (jobs.length === 0) {
        logger.info(`[preheat ws=${workspaceId}] All ${cohort.length} today-cohort ticket(s) already have fresh thread cache.`);
        return { skipped: false, ticketsConsidered: cohort.length, ticketsHydrated: 0 };
      }

      logger.info(`[preheat ws=${workspaceId}] Preheating threads for ${ticketsToHydrate.size}/${cohort.length} today-cohort ticket(s) (${jobs.length} FS endpoint call(s)).`);

      const client = createFreshServiceClient(fsConfig.domain, fsConfig.apiKey, {
        priority: 'low',
        source: 'thread-preheat',
      });

      let activitiesFetched = 0;
      let conversationsFetched = 0;
      let failures = 0;

      const runJob = async (job) => {
        const { ticket, kind } = job;
        const fsTicketId = Number(ticket.freshserviceTicketId);
        try {
          if (kind === 'activities') {
            const activities = await client.fetchTicketActivities(fsTicketId);
            if (activities?.length) {
              const entries = transformTicketThreadEntries(activities, {
                ticketId: ticket.id, workspaceId,
              });
              if (entries.length) {
                await ticketThreadRepository.bulkUpsert(entries);
                activitiesFetched += entries.length;
              }
            }
          } else {
            const conversations = await client.fetchTicketConversations(fsTicketId, {
              maxEntries: PREHEAT_MAX_CONVERSATIONS_PER_TICKET,
            });
            if (conversations?.length) {
              const entries = transformTicketConversationEntries(conversations, {
                ticketId: ticket.id, workspaceId,
              });
              if (entries.length) {
                await ticketThreadRepository.bulkUpsert(entries);
                conversationsFetched += entries.length;
              }
            }
            // Advance the cursor only after the fetch actually succeeded, so a
            // failed read is retried rather than silently marked done.
            if (job.fsUpdated) {
              await prisma.ticket.update({
                where: { id: ticket.id },
                data: { conversationsSyncFreshserviceUpdatedAt: job.fsUpdated },
              }).catch((err) => logger.warn(`[preheat ws=${workspaceId}] conversations cursor update failed for ticket ${ticket.id}: ${err.message}`));
            }
          }
        } catch (error) {
          failures += 1;
          // Log but never abort the cycle — preheat is opportunistic.
          logger.warn(`[preheat ws=${workspaceId}] ${kind} fetch failed for ticket #${fsTicketId}: ${error.message || error}`);
        }
      };

      await runJobsInPool(jobs, runJob, { poolSize: PREHEAT_POOL_SIZE });

      logger.info(`[preheat ws=${workspaceId}] Done: ${ticketsToHydrate.size} ticket(s), ${activitiesFetched} activity row(s) + ${conversationsFetched} conversation row(s), ${failures} failure(s).`);

      return {
        skipped: false,
        ticketsConsidered: cohort.length,
        ticketsHydrated: ticketsToHydrate.size,
        activitiesFetched,
        conversationsFetched,
        failures,
      };
    } catch (error) {
      logger.error(`[preheat ws=${workspaceId}] Preheat cycle failed:`, error);
      return { skipped: true, reason: 'error', error: error.message };
    }
  }

  // ========================================
  // CORE SYNC METHODS (Private - Single Source of Truth)
  // ========================================

  /**
   * Transform FreshService tickets and map to internal technician IDs
   * CRITICAL: This is the SINGLE SOURCE OF TRUTH for technician ID mapping
   *
   * @param {Array} fsTickets - Raw FreshService tickets
   * @returns {Promise<Array>} Tickets with assignedTechId populated
   * @private
   */
  async _prepareTicketsForDatabase(fsTickets, workspaceId = null) {
    if (!Array.isArray(fsTickets) || fsTickets.length === 0) {
      return [];
    }

    const transformOptions = {};
    if (workspaceId) {
      transformOptions.workspaceId = workspaceId;
      const wsConfig = await this._getWorkspaceConfig(workspaceId);
      if (wsConfig.categoryCustomField) {
        transformOptions.categoryCustomField = wsConfig.categoryCustomField;
      }
      if (wsConfig.tpSkillCustomField) {
        transformOptions.tpSkillCustomField = wsConfig.tpSkillCustomField;
      }
      if (wsConfig.tpSubskillCustomField) {
        transformOptions.tpSubskillCustomField = wsConfig.tpSubskillCustomField;
      }
      Object.assign(transformOptions, await this._getTicketPulseLookupMaps(wsConfig));
    }

    const transformedTickets = transformTickets(fsTickets, transformOptions);
    logger.debug(`Transformed ${transformedTickets.length} tickets`);

    // Include ALL technicians (active + inactive) so assignments to hidden/disabled agents are tracked
    const technicians = await technicianRepository.getAll(workspaceId, { lite: true });
    const fsIdToInternalId = new Map(
      technicians.map(tech => [Number(tech.freshserviceId), tech.id]),
    );
    logger.debug(`Built technician ID map for ${technicians.length} technicians (including inactive)`);

    const ticketsWithTechIds = mapTechnicianIds(transformedTickets, fsIdToInternalId);

    if (workspaceId) {
      ticketsWithTechIds.forEach(t => { t.workspaceId = workspaceId; });
    }

    logger.info(`Prepared ${ticketsWithTechIds.length} tickets for database (mapped to ${technicians.length} technicians)`);
    return ticketsWithTechIds;
  }

  async _ensureRequesterLinkedForNotification(upsertedTicket, preparedTicket = {}, fsTicket = null, client = null) {
    if (!upsertedTicket?.id || upsertedTicket.requesterId) {
      return upsertedTicket;
    }

    const requesterFreshserviceId = upsertedTicket.requesterFreshserviceId
      || preparedTicket?.requesterId
      || fsTicket?.requester_id
      || null;
    if (!requesterFreshserviceId) {
      return upsertedTicket;
    }

    const requesterIdString = BigInt(requesterFreshserviceId).toString();
    // Repair-on-write: never hand a mojibake display name to the requester
    // upsert (FR 08-05 item 2).
    const embeddedName = repairMojibake(
      fsTicket?.requester?.name
      || preparedTicket?.requesterName
      || this._embeddedRequesterNames.get(requesterIdString)
      || null,
    );

    let requester = null;
    try {
      requester = await requesterRepository.findByFreshserviceId(requesterFreshserviceId);
      if (!requester && client?.fetchRequester) {
        const freshserviceRequester = await client.fetchRequester(Number(requesterIdString));
        requester = await requesterRepository.upsert(freshserviceRequester, { embeddedName });
      }
      if (!requester) return upsertedTicket;

      return await prisma.ticket.update({
        where: { id: upsertedTicket.id },
        data: { requesterId: requester.id },
        include: {
          assignedTech: true,
          requester: true,
        },
      });
    } catch (error) {
      logger.warn('Could not link requester before notification workflow dispatch', {
        ticketId: upsertedTicket.id,
        freshserviceTicketId: upsertedTicket.freshserviceTicketId?.toString?.() || upsertedTicket.freshserviceTicketId,
        requesterFreshserviceId: requesterIdString,
        error: error.message,
      });
      return upsertedTicket;
    }
  }

  /**
   * Fetch and analyze ticket activities with configurable rate limiting
   *
   * @param {Object} client - FreshService API client
   * @param {Array} tickets - Raw FreshService tickets or ticket objects with id/freshserviceTicketId
   * @param {Object} options - Configuration options
   * @param {number} options.concurrency - Number of parallel requests (default: 1 for sequential)
   * @param {number} options.batchDelay - Delay in ms between batches (default: 1100)
   * @param {Function} options.ticketFilter - Filter function (ticket) => boolean
   * @param {Map} options.existingTicketsMap - Map of existing tickets to skip if they have analysis
   * @returns {Promise<Map>} Map of ticketId → { isSelfPicked, assignedBy, firstAssignedAt }
   * @private
   */
  /**
   * Analyze ticket activities. Rate limiting + concurrency are handled
   * centrally by the FreshServiceClient's shared rate limiter.
   *
   * Caller fires ALL activity fetches as parallel promises; the limiter
   * queues them and launches up to maxConcurrent at a time, spaced by
   * minDelayMs. This lets us saturate the rate budget instead of idling
   * between round-trips.
   */
  async _analyzeTicketActivities(client, tickets, options = {}) {
    const { ticketFilter = null, onProgress = null } = options;

    if (!Array.isArray(tickets) || tickets.length === 0) {
      return new Map();
    }

    let ticketsToAnalyze = tickets;
    if (ticketFilter) {
      ticketsToAnalyze = tickets.filter(ticketFilter);
    }

    const totalCount = ticketsToAnalyze.length;
    logger.info(`Analyzing ${totalCount} tickets (concurrent via shared rate limiter)`);

    const analysisMap = new Map();
    let processedCount = 0;
    let errorCount = 0;

    const processOne = async (ticket) => {
      const ticketId = ticket.id || ticket.freshserviceTicketId;
      const freshserviceUpdatedAt = ticket.updated_at
        ? new Date(ticket.updated_at)
        : (ticket.freshserviceUpdatedAt || null);
      try {
        const activities = await client.fetchTicketActivities(Number(ticketId));
        const analysis = analyzeTicketActivities(Array.isArray(activities) ? activities : []);
        analysisMap.set(ticketId.toString(), {
          analysis,
          activities: Array.isArray(activities) ? activities : [],
          activityFetchSucceeded: true,
          freshserviceUpdatedAt,
        });
        processedCount++;
      } catch (error) {
        errorCount++;
        analysisMap.set(ticketId.toString(), {
          activityFetchSucceeded: false,
          freshserviceUpdatedAt,
          errorMessage: error.message || String(error),
        });
        if (!String(error).includes('500')) {
          logger.warn(`Failed to analyze ticket ${ticketId}: ${error.message || error}`);
        }
      }

      const done = processedCount + errorCount;
      if (onProgress && done % 5 === 0) onProgress(done, totalCount);
      if (done % 50 === 0) {
        logger.info(`Activity analysis: ${done}/${totalCount} (${Math.round(done / totalCount * 100)}%) — ${errorCount} errors`);
      }
    };

    // Fire all requests in parallel; the shared limiter serializes them
    // up to maxConcurrent at a time while respecting the per-minute cap.
    await Promise.all(ticketsToAnalyze.map(processOne));

    if (onProgress) onProgress(totalCount, totalCount);
    logger.info(`Activity analysis complete: ${processedCount} analyzed, ${errorCount} errors`);
    return analysisMap;
  }

  /**
   * Update tickets with activity analysis results.
   * When a workspaceId is supplied, also reconciles episodes and writes
   * per-event TicketActivity rows — keeping the historical-backfill path
   * feature-parity with performFullSync.
   *
   * @param {Map} analysisMap - Map of ticketId → analysis object
   * @param {Object} options
   * @param {number} options.workspaceId - Required for episode reconciliation
   * @returns {Promise<number>} Count of updated tickets
   * @private
   */
  async _updateTicketsWithAnalysis(analysisMap, { workspaceId = null } = {}) {
    if (!analysisMap || analysisMap.size === 0) {
      return 0;
    }

    // Build tech-name→id map once per batch when we need episode reconciliation
    let techNameMap = null;
    if (workspaceId) {
      const allTechs = await technicianRepository.getAll(workspaceId, { lite: true });
      techNameMap = new Map();
      for (const t of allTechs) {
        techNameMap.set(t.name, t.id);
        if (t.email) techNameMap.set(t.email, t.id);
      }
    }

    let updatedCount = 0;

    for (const [ticketId, payload] of analysisMap.entries()) {
      try {
        const analysis = payload?.analysis || payload;
        const activities = payload?.activities || null;
        const activityFetchSucceeded = payload?.activityFetchSucceeded !== false;
        const freshserviceUpdatedAt = payload?.freshserviceUpdatedAt || null;
        const syncFinishedAt = new Date();
        const updated = await prisma.ticket.update({
          where: { freshserviceTicketId: BigInt(ticketId) },
          data: {
            firstAssignedAt: activityFetchSucceeded ? analysis.firstAssignedAt : undefined,
            // Prefer currentIsSelfPicked (new semantic) over legacy isSelfPicked
            isSelfPicked: activityFetchSucceeded
              ? (analysis.currentIsSelfPicked ?? analysis.isSelfPicked ?? false)
              : undefined,
            assignedBy: activityFetchSucceeded ? analysis.assignedBy : undefined,
            firstPublicAgentReplyAt: activityFetchSucceeded ? (analysis.firstPublicAgentReplyAt || undefined) : undefined,
            rejectionCount: activityFetchSucceeded ? (analysis.rejectionCount || 0) : undefined,
            activitiesSyncedAt: activityFetchSucceeded ? syncFinishedAt : undefined,
            activitiesSyncFreshserviceUpdatedAt: activityFetchSucceeded ? freshserviceUpdatedAt : undefined,
            activitiesSyncError: activityFetchSucceeded ? null : (payload?.errorMessage || 'FreshService activity fetch failed'),
            activitiesSyncErrorAt: activityFetchSucceeded ? null : syncFinishedAt,
          },
          select: { id: true, workspaceId: true },
        });
        updatedCount++;

        if (!activityFetchSucceeded) continue;

        // Reconcile episodes + write event activities (if we have tech map)
        if (techNameMap && analysis.episodes?.length) {
          const wsId = updated.workspaceId || workspaceId;
          await this._reconcileEpisodes(updated.id, wsId, analysis, techNameMap);
        }
        if (analysis.events?.length) {
          await this._writeEventActivities(updated.id, analysis.events);
        }
        if (activities?.length) {
          const wsId = updated.workspaceId || workspaceId;
          await this._writeThreadEntries(updated.id, wsId, activities);
        }
      } catch (error) {
        logger.warn(`Failed to update ticket ${ticketId} with analysis: ${error.message || error}`);
      }
    }

    logger.info(`Updated ${updatedCount} tickets with activity analysis (episodes: ${techNameMap ? 'reconciled' : 'skipped'})`);
    return updatedCount;
  }

  /**
   * Re-fetch and re-save the tickets a previous sync could not save. Never
   * throws: a retry problem must not fail the sync that hosts it.
   */
  async _retryFailedUpserts(workspaceId) {
    if (!workspaceId) return null;
    // Switched off: the persisted retry list waits (a rollback resumes it).
    if (await isFreshServiceOff(workspaceId)) return null;
    try {
      let client = null;
      const summary = await retryFailedUpserts(workspaceId, async (freshserviceTicketId) => {
        if (!client) {
          const wsConfig = await this._getWorkspaceConfig(workspaceId);
          client = createFreshServiceClient(wsConfig.domain, wsConfig.apiKey, { priority: 'low', source: 'failed-upsert-retry' });
        }
        let fsTicket;
        try {
          fsTicket = await client.fetchTicketSnapshot(freshserviceTicketId);
        } catch (error) {
          const status = error?.response?.status || error?.status;
          if (status === 404 || status === 403 || error === FORBIDDEN_TICKET) return 'gone';
          throw error;
        }
        if (!fsTicket || fsTicket.deleted === true) return 'gone';
        await this.syncFreshServiceTicketSnapshot(workspaceId, fsTicket, { client, source: 'failed_upsert_retry', clearReadCache: true });
        return 'saved';
      });
      if (summary.tried > 0 || summary.givenUp > 0) {
        logger.info('Sync: retried tickets that previously failed to save', { workspaceId, ...summary });
      }
      return summary;
    } catch (error) {
      logger.warn(`Sync: failed-upsert retry skipped for workspace ${workspaceId}: ${error.message}`);
      return null;
    }
  }

  /**
   * Batch upsert tickets to database
   *
   * @param {Array} tickets - Prepared tickets (with assignedTechId)
   * @returns {Promise<number>} Count of synced tickets
   * @private
   */
  async _upsertTickets(tickets) {
    if (!Array.isArray(tickets) || tickets.length === 0) {
      return 0;
    }

    let syncedCount = 0;

    for (const ticket of tickets) {
      try {
        const noiseWorkspaceId = ticket.workspaceId !== null ? ticket.workspaceId : 1;
        const noiseVerdict = await noiseRuleService.evaluate(
          ticket.subject,
          ticket.createdAt ? new Date(ticket.createdAt) : null,
          noiseWorkspaceId,
          // The FS requester link is resolved AFTER this upsert, so these are often empty here;
          // the authoritative check runs again in _noiseAutoCloseGuard before anything is closed.
          { requesterEmail: ticket.requesterEmail || ticket.email || null, requesterId: ticket.requesterId || null },
        );
        ticket.isNoise = noiseVerdict.isNoise;
        ticket.noiseRuleMatched = noiseVerdict.ruleId;
        // QA 09-04 (F): a match the human-sender guard held back is recorded, not lost.
        ticket.noiseRuleSuppressed = noiseVerdict.suppressedRule || null;
        ticket.noiseSuppressReason = noiseVerdict.suppressReason || null;
        await ticketRepository.upsert(ticket);
        syncedCount++;
      } catch (error) {
        const ticketId = ticket.freshserviceTicketId || ticket.id;
        logger.warn(`Failed to upsert ticket ${ticketId}: ${error.message || error}`);
        // The sync window moves on whether or not this ticket was saved — without
        // this it is never fetched again (18 Sep 2026, see the registry).
        if (ticket.workspaceId && ticket.freshserviceTicketId) {
          await recordFailedUpsert(ticket.workspaceId, ticket.freshserviceTicketId, error);
        }
      }
    }

    logger.info(`Upserted ${syncedCount}/${tickets.length} tickets`);
    return syncedCount;
  }

  /**
   * Shared FreshService ticket ingest boundary for scheduled sync, assignment
   * fast-sync, and the v2 FreshService webhook.
   */
  async syncFreshServiceTicketSnapshot(workspaceId, fsTicket, options = {}) {
    if (!workspaceId) {
      throw new Error('workspaceId is required to sync a FreshService ticket snapshot');
    }
    if (!fsTicket && !options.preparedTicket) {
      throw new Error('FreshService ticket payload is required');
    }

    if (fsTicket?.requester_id && fsTicket.requester?.name) {
      this._embeddedRequesterNames.set(
        BigInt(fsTicket.requester_id).toString(),
        fsTicket.requester.name,
      );
    }

    let client = options.client || null;
    if (!client) {
      const wsConfig = await this._getWorkspaceConfig(workspaceId);
      client = createFreshServiceClient(wsConfig.domain, wsConfig.apiKey, {
        priority: 'high',
        source: options.source || 'ticket-snapshot-ingest',
      });
    }

    let ticket = options.preparedTicket || null;
    if (!ticket) {
      const preparedTickets = await this._prepareTicketsForDatabase([fsTicket], workspaceId);
      ticket = preparedTickets[0] || null;
    }
    if (!ticket) {
      throw new Error(`Could not transform FreshService ticket ${fsTicket?.id || 'unknown'}`);
    }

    const ticketWorkspaceId = ticket.workspaceId ?? workspaceId;
    const existingTicket = Object.prototype.hasOwnProperty.call(options, 'existingTicket')
      ? options.existingTicket
      : (await ticketRepository.getByFreshserviceIds([ticket.freshserviceTicketId]))[0] || null;

    // Dual-origin guardrail: FS snapshots of a TP-born ticket's mirror copy must
    // never overwrite the TP-owned row (no field writes, no activities, no
    // notifications). The mirror/reconciliation service is the only deliberate
    // path for FS-side deltas on these tickets.
    if (isTicketPulseOrigin(existingTicket)) {
      logger.debug('FS snapshot ingest skipped for TP-born ticket', {
        ticketId: existingTicket.id,
        freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || ticket.freshserviceTicketId,
        source: options.source || 'freshservice_sync',
      });
      return {
        ticket: existingTicket,
        existingTicket,
        workspaceId: ticketWorkspaceId,
        isNew: false,
        isNoise: existingTicket.isNoise === true,
        noiseRuleMatched: null,
        noiseRuleCategory: null,
        assignmentClearVerification: null,
        assignmentChanged: false,
        statusChanged: false,
        skippedTicketPulseOrigin: true,
      };
    }

    // The same guard for a copy the mirror is creating RIGHT NOW (12 Oct 2026): FreshService
    // calls back (workflow webhook) and lists the new ticket before its number is saved on our
    // row, so the lookup above finds nothing and a second, FreshService-born ticket was created
    // (#241182, #246727). Every FreshService-to-Ticket-Pulse path passes here.
    if (!existingTicket) {
      const ownId = findInFlightCopy({ workspaceId: ticketWorkspaceId, subject: ticket.subject, email: ticket.requesterEmail || ticket.email || null });
      const own = ownId ? await prisma.ticket.findUnique({ where: { id: ownId } }).catch(() => null) : null;
      if (own && isTicketPulseOrigin(own)) {
        logger.info(`FS snapshot ingest skipped: FreshService #${ticket.freshserviceTicketId} is the copy of Ticket Pulse ticket ${own.id}, still being created`, {
          source: options.source || 'freshservice_sync',
        });
        return {
          ticket: own,
          existingTicket: own,
          workspaceId: ticketWorkspaceId,
          isNew: false,
          isNoise: own.isNoise === true,
          noiseRuleMatched: null,
          noiseRuleCategory: null,
          assignmentClearVerification: null,
          assignmentChanged: false,
          statusChanged: false,
          skippedTicketPulseOrigin: true,
          skippedInFlightCopy: true,
        };
      }
    }

    if (ticket.assignedFreshserviceId && !ticket.assignedTechId) {
      const resolved = await this._resolveResponderTech(
        ticket.assignedFreshserviceId,
        ticketWorkspaceId,
        client,
      );
      if (resolved) {
        ticket.assignedTechId = resolved.techId;
      }
    }

    const {
      isNoise, ruleId, category: noiseCategory, suppressedRule = null, suppressReason = null,
    } = await noiseRuleService.evaluate(
      ticket.subject,
      ticket.createdAt ? new Date(ticket.createdAt) : null,
      ticketWorkspaceId,
      { requesterEmail: ticket.requesterEmail || ticket.email || null, requesterId: ticket.requesterId || null },
    );
    const normalizedNoiseCategory = formatNoiseCategory(noiseCategory);

    let analyzedPayload = options.analysisPayload || null;
    const assignmentClearCheck = await this._verifyAssignedToUnassignedSnapshot({
      client,
      ticket,
      existingTicket,
      workspaceId: ticketWorkspaceId,
      analysisPayload: analyzedPayload,
      source: options.source || 'freshservice_sync',
    });
    analyzedPayload = assignmentClearCheck.analysisPayload;
    const assignmentClearVerification = assignmentClearCheck.assignmentClearVerification;
    const confirmedRebound = assignmentClearCheck.confirmedRebound;

    const analysis = analyzedPayload?.analysis || null;
    const activities = analyzedPayload?.activities || null;
    const activityFetchSucceeded = analyzedPayload?.activityFetchSucceeded === true;
    const activityFetchFailed = analyzedPayload?.activityFetchSucceeded === false;

    let isSelfPicked = false;
    let assignedBy = null;
    let firstAssignedAt = null;
    let rejectionCount = existingTicket?.rejectionCount || 0;

    if (analysis) {
      isSelfPicked = analysis.currentIsSelfPicked;
      assignedBy = analysis.assignedBy;
      firstAssignedAt = analysis.firstAssignedAt;
      rejectionCount = analysis.rejectionCount || 0;
    } else if (existingTicket) {
      isSelfPicked = existingTicket.isSelfPicked;
      assignedBy = existingTicket.assignedBy;
      firstAssignedAt = existingTicket.firstAssignedAt;
    }

    const source = options.source || 'freshservice_sync';
    const ingestRecordedAt = new Date();
    const isWebhookIngest = source === 'freshservice_webhook';

    // NT-10: isNoise durability. The deterministic subject rules re-run on
    // every sync, but isNoise is also written by the AI pipeline
    // (noise_dismissed → isNoise=true) and protected by noise vetoes — and a
    // routine re-sync used to clobber those verdicts with the rule result.
    // There is no provenance column (schema is frozen this phase), so the
    // minimal safe rule is: once ANY pipeline run has recorded a decision for
    // this ticket (decidedAt set — machine or human), routine sync no longer
    // flips isNoise in either direction; the stored verdict stands. Tickets
    // with no decided run keep today's behavior (rule verdict wins), and the
    // lookup only runs when the rule verdict would actually flip the flag.
    let effectiveIsNoise = isNoise;
    let effectiveNoiseRuleId = ruleId;
    let noiseVerdictPreserved = false;
    // Ticket grouping (12 Oct 2026): a copy closed into another ticket is out of
    // the totals with "Grouped: ..." as its reason. A noise rule that matches the
    // same subject agrees on the flag, so the flip guard below never ran and the
    // rule's name was written over the reason. The grouped mark stands until Undo
    // clears it.
    const groupedCopy = existingTicket?.isNoise === true
      && String(existingTicket.noiseRuleMatched || '').startsWith('Grouped:');
    if (groupedCopy) {
      noiseVerdictPreserved = true;
      effectiveIsNoise = undefined;
      effectiveNoiseRuleId = undefined;
    } else if (
      existingTicket
      && typeof existingTicket.isNoise === 'boolean'
      && existingTicket.isNoise !== isNoise
    ) {
      try {
        const decidedRun = await prisma.assignmentPipelineRun.findFirst({
          where: { ticketId: existingTicket.id, decidedAt: { not: null } },
          select: { id: true, decision: true },
        });
        if (decidedRun) {
          noiseVerdictPreserved = true;
          // undefined = "leave the stored value alone" in ticketRepository.upsert
          effectiveIsNoise = undefined;
          effectiveNoiseRuleId = undefined;
          logger.debug('Sync isNoise guard: preserving decided noise verdict', {
            ticketId: existingTicket.id,
            freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || ticket.freshserviceTicketId,
            storedIsNoise: existingTicket.isNoise,
            ruleVerdict: isNoise,
            decidedRunId: decidedRun.id,
            decidedRunDecision: decidedRun.decision,
          });
        }
      } catch (guardError) {
        logger.warn('Sync isNoise guard lookup failed — keeping stored verdict to be safe', {
          ticketId: existingTicket.id,
          error: guardError.message,
        });
        noiseVerdictPreserved = true;
        effectiveIsNoise = undefined;
        effectiveNoiseRuleId = undefined;
      }
    }

    // RO-5 sync guard: a status Ticket Pulse just wrote to FreshService must
    // not be reverted by a list snapshot that predates the write. Hold the
    // local status (and its resolution stamps) until FS's updated_at catches up.
    let statusHeldForWriteback = false;
    if (existingTicket && ticket.status !== existingTicket.status) {
      const hold = await this._statusWritebackHold(existingTicket, ticket.freshserviceUpdatedAt);
      if (hold) {
        statusHeldForWriteback = true;
        ticket = {
          ...ticket,
          status: existingTicket.status,
          resolvedAt: existingTicket.resolvedAt ?? null,
          closedAt: existingTicket.closedAt ?? null,
        };
        logger.info('Sync guard: kept local status pending FreshService write-back echo', {
          ticketId: existingTicket.id,
          freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || ticket.freshserviceTicketId,
          localStatus: existingTicket.status,
          snapshotStatus: fsTicket?.status ?? null,
          writtenStatus: hold.status,
          source: options.source || 'freshservice_sync',
        });
      }
    }

    // FS thread gap (24 Sep 2026): the fast sync records the close itself, so
    // the reconcile's resolution hook never saw a first resolve. Queue the
    // conversation pull here, on the transition, for every sync path.
    const closedNow = Boolean(existingTicket)
      && !statusHeldForWriteback
      && ['Resolved', 'Closed'].includes(ticket.status)
      && !['Resolved', 'Closed', 'Deleted', 'Spam'].includes(existingTicket.status);

    let upsertedTicket = await ticketRepository.upsert({
      ...ticket,
      workspaceId: ticketWorkspaceId,
      isNoise: effectiveIsNoise,
      noiseRuleMatched: effectiveNoiseRuleId,
      // QA 09-04 (F): a rule the sender guard held back is recorded so the audit
      // panel can show it. Left untouched when a stored verdict is being preserved.
      ...(effectiveIsNoise === undefined ? {} : { noiseRuleSuppressed: suppressedRule, noiseSuppressReason: suppressReason }),
      // Don't stamp a noise category label when the noise flip itself was
      // suppressed — the rule verdict didn't take effect.
      ticketCategory: ticket.ticketCategory || (noiseVerdictPreserved ? null : normalizedNoiseCategory),
      freshserviceUpdatedAt: ticket.freshserviceUpdatedAt || null,
      lastIngestSource: source,
      lastIngestedAt: ingestRecordedAt,
      lastWebhookIngestedAt: isWebhookIngest ? ingestRecordedAt : undefined,
      incrementWebhookIngestCount: isWebhookIngest,
      isSelfPicked,
      assignedBy,
      firstAssignedAt,
      rejectionCount,
    });

    if (closedNow && upsertedTicket?.id && (upsertedTicket.origin || 'freshservice') === 'freshservice') {
      import('./fsThreadPullService.js')
        .then((m) => m.default.enqueue(upsertedTicket.id, ticketWorkspaceId, 'resolved', { delayMs: 30 * 1000 }))
        .catch((err) => logger.warn(`resolution thread pull not queued for ticket ${upsertedTicket.id}: ${err.message}`));
    }

    if (options.allowNotificationWorkflows === true) {
      upsertedTicket = await this._ensureRequesterLinkedForNotification(
        upsertedTicket,
        ticket,
        fsTicket,
        client,
      );
    }

    await ticketPriorityEventService.recordFreshServicePriorityChange({
      existingTicket,
      upsertedTicket,
      source,
    }).catch((err) => {
      logger.warn('FreshService priority-change event recording failed (non-fatal)', {
        workspaceId: ticketWorkspaceId,
        ticketId: upsertedTicket.id,
        freshserviceTicketId: upsertedTicket.freshserviceTicketId?.toString?.() || upsertedTicket.freshserviceTicketId,
        source,
        error: err.message,
      });
    });

    await this._ensureNoiseTicketDismissed(upsertedTicket, ticketWorkspaceId, {
      noiseRuleCategory: normalizedNoiseCategory,
      waitForSync: options.waitForNoiseSync === true,
    });

    // Custom agent alerts for genuinely-new FS-born tickets (fire-and-forget).
    // TP-born mirror snapshots short-circuit earlier, so they don't double-fire.
    if (!existingTicket) {
      import('./agentAlertService.js').then(({ default: s }) => s.evaluate('created', upsertedTicket.id)).catch(() => {});
    }

    if (existingTicket && existingTicket.assignedTechId !== upsertedTicket.assignedTechId) {
      const details = {
        fromTechId: existingTicket.assignedTechId,
        toTechId: upsertedTicket.assignedTechId,
        note: 'Ticket reassigned',
        source: source || 'freshservice_sync',
      };
      if (existingTicket.assignedTechId && upsertedTicket.assignedTechId === null) {
        details.source = assignmentClearVerification?.source || source || 'freshservice_sync_snapshot';
        details.verifiedByFreshserviceActivity = assignmentClearVerification?.verifiedByFreshserviceActivity === true;
        details.verificationReason = assignmentClearVerification?.reason || 'snapshot_assignment_clear';
        if (assignmentClearVerification?.recentLocalAssignment !== undefined) {
          details.recentLocalAssignment = assignmentClearVerification.recentLocalAssignment;
        }
      }
      // RO-1: name the FS actor from this pass's assignment_event when known;
      // otherwise the row is "FreshService" — never "System".
      const fsAssignActor = await this._resolveFsActor(upsertedTicket.id, activities, {
        kind: 'assignment',
        since: existingTicket.freshserviceUpdatedAt || existingTicket.lastRealActivityAt || null,
      });
      await ticketActivityRepository.create({
        ticketId: upsertedTicket.id,
        activityType: 'assigned',
        performedBy: fsActorLabel(fsAssignActor?.name),
        performedAt: new Date(),
        details: { ...details, ...this._fsActorDetails(fsAssignActor) },
      });
    }

    if (shouldQueueFreshServiceAssignmentNotification(existingTicket, upsertedTicket)) {
      await notificationPreferenceService.queueNotificationsForFreshServiceAssignment(upsertedTicket, {
        technicianId: upsertedTicket.assignedTechId,
        previousTechnicianId: existingTicket?.assignedTechId || null,
        source: existingTicket
          ? (options.assignmentChangeNotificationSource || 'freshservice_assignment_change')
          : (options.initialAssignmentNotificationSource || 'freshservice_initial_assignment'),
        sourceUpdatedAt: upsertedTicket.freshserviceUpdatedAt,
      }).catch((err) => {
        logger.warn('FreshService assignment notification queueing failed (non-fatal)', {
          workspaceId: ticketWorkspaceId,
          ticketId: upsertedTicket.id,
          freshserviceTicketId: upsertedTicket.freshserviceTicketId?.toString?.() || upsertedTicket.freshserviceTicketId,
          assignedTechId: upsertedTicket.assignedTechId,
          previousTechId: existingTicket?.assignedTechId || null,
          source,
          error: err.message,
        });
      });
    }

    if (existingTicket && existingTicket.status !== upsertedTicket.status) {
      // RO-1: "Closed by Dominic Bautista (FreshService)" instead of "System" —
      // the actor comes from the FS status_event of the same pass (±2 min),
      // falling back to the cached thread entries, then to plain "FreshService".
      const fsStatusActor = await this._resolveFsActor(upsertedTicket.id, activities, {
        kind: 'status',
        since: existingTicket.freshserviceUpdatedAt || existingTicket.lastRealActivityAt || null,
        statusName: upsertedTicket.status,
      });
      await ticketActivityRepository.create({
        ticketId: upsertedTicket.id,
        activityType: 'status_changed',
        performedBy: fsActorLabel(fsStatusActor?.name),
        performedAt: new Date(),
        details: {
          oldStatus: existingTicket.status,
          newStatus: upsertedTicket.status,
          note: `Status changed from ${existingTicket.status} to ${upsertedTicket.status}`,
          source: source || 'freshservice_sync',
          ...this._fsActorDetails(fsStatusActor),
        },
      });
    }

    if (analysis && analysis.episodes && analysis.episodes.length > 0 && options.techNameMap) {
      await this._reconcileEpisodes(upsertedTicket.id, ticketWorkspaceId, analysis, options.techNameMap);
    }
    if (analysis && analysis.events && analysis.events.length > 0) {
      await this._writeEventActivities(upsertedTicket.id, analysis.events);
    }
    if (activities && activities.length > 0) {
      await this._writeThreadEntries(upsertedTicket.id, ticketWorkspaceId, activities);
    }

    if (activityFetchSucceeded || activityFetchFailed) {
      const activitySyncFinishedAt = new Date();
      const activitySyncData = activityFetchSucceeded
        ? {
          activitiesSyncedAt: activitySyncFinishedAt,
          activitiesSyncFreshserviceUpdatedAt: analyzedPayload.freshserviceUpdatedAt || ticket.freshserviceUpdatedAt || null,
          activitiesSyncError: null,
          activitiesSyncErrorAt: null,
        }
        : {
          activitiesSyncError: analyzedPayload.errorMessage || 'FreshService activity fetch failed',
          activitiesSyncErrorAt: activitySyncFinishedAt,
        };
      await prisma.ticket.update({
        where: { id: upsertedTicket.id },
        data: activitySyncData,
      });
    }

    if (
      confirmedRebound
      && upsertedTicket.assignedTechId === null
      && (await statusService.statusNamesForBase(ticketWorkspaceId, ['Open', 'Pending'])).includes(upsertedTicket.status)
      && !upsertedTicket.isNoise
    ) {
      this._handleTicketRebound(
        upsertedTicket,
        existingTicket,
        analysis,
        ticketWorkspaceId,
      ).catch((err) => {
        logger.warn('Bounce-detection follow-up failed (non-fatal)', {
          ticketId: upsertedTicket.id, error: err.message,
        });
      });
    }

    await ticketLifecycleNotificationService.emitTicketLifecycleNotifications({
      existingTicket,
      upsertedTicket,
      source,
      allowNotificationWorkflows: options.allowNotificationWorkflows === true,
    }).catch((err) => {
      logger.warn('Ticket lifecycle notification workflow dispatch failed (non-fatal)', {
        workspaceId: ticketWorkspaceId,
        ticketId: upsertedTicket.id,
        freshserviceTicketId: upsertedTicket.freshserviceTicketId?.toString?.() || upsertedTicket.freshserviceTicketId,
        source,
        error: err.message,
      });
    });

    if (options.clearReadCache) {
      clearReadCache();
    }

    const assignmentChanged = Boolean(existingTicket && existingTicket.assignedTechId !== upsertedTicket.assignedTechId);
    const statusChanged = Boolean(existingTicket && existingTicket.status !== upsertedTicket.status);
    if (statusHeldForWriteback && upsertedTicket) upsertedTicket.statusHeldForWriteback = true;

    // Instant status sync (FR 08-07 #13): every ingest lane that lands a real
    // status/assignee change — webhook, 60s fast lane, 5-min full sync —
    // notifies open queue/detail views over SSE. No-op snapshots stay silent
    // so re-syncs of unchanged tickets don't cause refetch storms.
    if (statusChanged || assignmentChanged) {
      await this._broadcastTicketChange(ticketWorkspaceId, upsertedTicket);
    }

    return {
      ticket: upsertedTicket,
      existingTicket,
      workspaceId: ticketWorkspaceId,
      isNew: !existingTicket,
      // NT-10: report the verdict that actually landed on the ticket — when a
      // decided pipeline run froze the flag, that's the stored value, not the
      // rule result computed above.
      isNoise: noiseVerdictPreserved ? existingTicket.isNoise : isNoise,
      noiseRuleMatched: noiseVerdictPreserved ? (existingTicket.noiseRuleMatched ?? null) : ruleId,
      noiseRuleCategory: noiseVerdictPreserved ? null : normalizedNoiseCategory,
      noiseVerdictPreserved,
      assignmentClearVerification,
      assignmentChanged,
      statusChanged,
    };
  }

  /**
   * Build FreshService API filters based on sync type and parameters
   *
   * @param {Object} params - Sync parameters
   * @param {string} params.syncType - 'incremental', 'full', or 'week'
   * @param {boolean} params.fullSync - Force full sync (for incremental type)
   * @param {number} params.daysToSync - Days to sync back (default: 30)
   * @param {string} params.weekStart - Week start date (YYYY-MM-DD)
   * @param {string} params.weekEnd - Week end date (YYYY-MM-DD)
   * @returns {Promise<Object>} FreshService API filters { updated_since, include }
   * @private
   */
  async _buildSyncFilters(params) {
    const {
      syncType = 'incremental',
      fullSync = false,
      daysToSync = 30,
      weekStart = null,
      workspaceId = null,
    } = params;

    const filters = {
      // QA 10-22 #2: a tag-sync workspace also asks for the tags.
      include: fsTicketInclude(workspaceId),
    };

    // Add FreshService workspace_id so we only get tickets from this workspace
    if (workspaceId) {
      const wsConfig = await this._getWorkspaceConfig(workspaceId);
      if (wsConfig.workspaceId) {
        filters.workspace_id = wsConfig.workspaceId;
      }
    }

    if (syncType === 'week' && weekStart) {
      filters.updated_since = new Date(weekStart + 'T00:00:00Z').toISOString();
    } else if (syncType === 'full' || fullSync) {
      const historicalDate = new Date();
      historicalDate.setDate(historicalDate.getDate() - daysToSync);
      filters.updated_since = historicalDate.toISOString();
    } else {
      const latestSync = await syncLogRepository.getLatestSuccessful(workspaceId);

      if (latestSync && (latestSync.startedAt || latestSync.completedAt)) {
        // Use the previous sync start as the watermark. FreshService tickets
        // updated while a long sync is already running can be missed forever
        // if the next run starts from completedAt.
        const watermarkBase = latestSync.startedAt || latestSync.completedAt;
        filters.updated_since = new Date(watermarkBase.getTime() - INCREMENTAL_SYNC_OVERLAP_MS).toISOString();
      } else {
        const historicalDate = new Date();
        historicalDate.setDate(historicalDate.getDate() - daysToSync);
        filters.updated_since = historicalDate.toISOString();
      }
    }

    return filters;
  }

  // ========================================
  // END CORE SYNC METHODS
  // ========================================

  /**
   * Sync technicians from FreshService
   * @returns {Promise<number>} Number of technicians synced
   */
  async syncTechnicians(workspaceId = null) {
    // Without a link the filter below is empty and EVERY FreshService agent
    // would be upserted into this workspace (QA 11-24 #4 review).
    await this._assertWorkspaceLinked(workspaceId);
    try {
      this.progress.currentStep = 'Syncing technicians from FreshService';
      this.progress.currentStepNumber = 1;
      logger.info(`Starting technician sync${workspaceId ? ` for workspace ${workspaceId}` : ''}`);
      const client = await this._initializeClient();
      const wsConfig = await this._getWorkspaceConfig(workspaceId);

      const filters = {};
      if (wsConfig.workspaceId) {
        filters.workspace_id = wsConfig.workspaceId;
      }

      const fsAgents = await client.fetchAgents(filters);
      logger.info(`Fetched ${fsAgents.length} agents from FreshService`);

      const transformedAgents = transformAgents(fsAgents, wsConfig.workspaceId);

      let syncedCount = 0;
      const syncedFreshserviceIds = [];
      for (const agent of transformedAgents) {
        try {
          if (workspaceId) agent.workspaceId = workspaceId;
          await technicianRepository.upsert(agent);
          syncedCount++;
          syncedFreshserviceIds.push(agent.freshserviceId);
        } catch (error) {
          logger.error(`Failed to upsert technician ${agent.name}:`, error);
        }
      }

      if (workspaceId && syncedFreshserviceIds.length > 0) {
        try {
          const deactivatedCount = await technicianRepository.deactivateNotInList(
            workspaceId,
            syncedFreshserviceIds,
          );
          if (deactivatedCount > 0) {
            logger.info(`Deactivated ${deactivatedCount} technicians no longer in workspace ${workspaceId}`);
            // Offboarding (4.4.05): the bulk switch-off returns a count only, so
            // sweep: every listed person or key owner no longer active is offboarded.
            await import('./personalApiKeyService.js')
              .then(({ offboardInactiveTechnicians }) => offboardInactiveTechnicians(workspaceId))
              .catch(() => {});
          }
        } catch (error) {
          logger.error('Failed to deactivate removed technicians:', error);
        }
      }

      // An agent deactivated in FreshService stays in /agents with active:false,
      // so the step above never sees it. Disable it here too (never re-enable).
      const fsDeactivatedIds = transformedAgents
        .filter(agent => agent.isActive === false)
        .map(agent => agent.freshserviceId);
      if (workspaceId && fsDeactivatedIds.length > 0) {
        try {
          const disabled = await technicianRepository.deactivateFsDeactivated(workspaceId, fsDeactivatedIds);
          for (const t of disabled || []) {
            logger.info(`Technician ${t.name} (${t.id}) disabled: deactivated in FreshService (workspace ${workspaceId})`);
            const ends = await Promise.resolve()
              .then(() => technicianRepository.looseEnds(t, workspaceId))
              .catch(() => null);
            const held = ends ? [
              ends.openTickets && `${ends.openTickets} open ticket${ends.openTickets === 1 ? '' : 's'} still assigned`,
              ends.categoryManager && `manager on ${ends.categoryManager} approval categor${ends.categoryManager === 1 ? 'y' : 'ies'}`,
              ends.availabilityApprover && `approver in ${ends.availabilityApprover} Vacation Pulse approval group${ends.availabilityApprover === 1 ? '' : 's'}`,
              ends.pendingApprovals && `${ends.pendingApprovals} pending ticket approval${ends.pendingApprovals === 1 ? '' : 's'} waiting on them`,
            ].filter(Boolean) : [];
            if (held.length) logger.warn(`Technician ${t.name} (${t.id}) is switched off but still has: ${held.join('; ')}. Reassign these.`);
            // Offboarding (4.4.05): their personal API keys stop with them.
            await import('./personalApiKeyService.js')
              .then(({ offboardTechnician }) => offboardTechnician(workspaceId, t.id, { reason: 'offboarded' }))
              .catch(() => {});
          }
        } catch (error) {
          logger.error('Failed to disable FreshService-deactivated technicians:', error);
        }
      }

      // Auto-enrich photo + location for technicians missing them — new
      // agents used to render as initials until an admin remembered the
      // manual "Sync Photos & Locations" button (QA 07-12, Alexa). Keys off
      // photoUrl IS NULL so it covers every creation path, self-heals prior
      // failures, and is fire-and-forget so agent sync never waits on Graph.
      if (workspaceId) {
        this._enrichNewTechnicians(workspaceId).catch((err) => {
          logger.warn(`Technician photo auto-enrich failed (non-fatal): ${err.message}`);
        });
      }

      // Refresh the FS group cache alongside agents (self-throttled, non-fatal).
      if (workspaceId) {
        await groupSyncService.syncWorkspaceGroups(workspaceId, wsConfig.workspaceId, client);
      }

      this.progress.techniciansSynced = syncedCount;
      logger.info(`Synced ${syncedCount} technicians`);
      return syncedCount;
    } catch (error) {
      logger.error('Error syncing technicians:', error);
      throw error;
    }
  }

  /**
   * Fill photo + location from Entra for active technicians missing them
   * (runs after each agent sync). Mirrors the manual "Sync Photos &
   * Locations" button's rules: photo always welcome, location only when the
   * DB value is empty (manual edits win). Each email is retried at most once
   * per 24h so people with no GAL photo don't cost Graph calls every cycle.
   */
  async _enrichNewTechnicians(workspaceId, { max = 10 } = {}) {
    const { default: azureAdService } = await import('./azureAdService.js');
    if (!azureAdService.isConfigured()) return;
    if (!this._photoEnrichAttempts) this._photoEnrichAttempts = new Map(); // email -> last attempt ms
    const RETRY_MS = 24 * 60 * 60 * 1000;

    const candidates = await prisma.technician.findMany({
      where: { workspaceId, isActive: true, photoUrl: null, email: { not: null } },
      select: { id: true, email: true, name: true, location: true },
      take: 50,
    });
    const now = Date.now();
    const due = candidates
      .filter((t) => now - (this._photoEnrichAttempts.get(t.email.toLowerCase()) || 0) > RETRY_MS)
      .slice(0, max);
    if (due.length === 0) return;

    for (const tech of due) {
      this._photoEnrichAttempts.set(tech.email.toLowerCase(), now);
      try {
        const [photo, profile] = await Promise.all([
          azureAdService.getUserPhoto(tech.email),
          azureAdService.getUserProfile(tech.email).catch(() => null),
        ]);
        const data = {};
        if (photo) data.photoUrl = photo;
        const adLocation = profile?.officeLocation || profile?.city || null;
        if (adLocation && !tech.location) data.location = adLocation;
        if (Object.keys(data).length > 0) {
          await prisma.technician.update({ where: { id: tech.id }, data });
          clearReadCache();
          logger.info(`Auto-enriched technician ${tech.name}: ${Object.keys(data).join(' + ')} from Entra`);
        }
      } catch (err) {
        logger.debug(`Auto-enrich skipped for ${tech.email}: ${err.message}`);
      }
    }
  }

  /**
   * Sync tickets from FreshService
   *
   * REFACTORED: Now uses core private methods for consistency and maintainability
   *
   * @param {Object} options - Sync options
   * @returns {Promise<number>} Number of tickets synced
   */
  async syncTickets(options = {}) {
    if (options.workspaceId && await isFreshServiceOff(options.workspaceId)) return 0;
    try {
      this.progress.currentStep = 'Syncing tickets from FreshService';
      this.progress.currentStepNumber = 2;
      logger.info('Starting ticket sync');
      const client = await this._initializeClient();

      // Step 1: Use _buildSyncFilters() to determine time range
      const filters = await this._buildSyncFilters({
        syncType: options.fullSync ? 'full' : 'incremental',
        fullSync: options.fullSync,
        daysToSync: options.daysToSync || 30,
        workspaceId: options.workspaceId || null,
      });

      if (options.status) {
        filters.status = options.status;
      }

      // Step 2: Fetch tickets from FreshService
      const fsTickets = await client.fetchTickets(filters);
      logger.info(`Fetched ${fsTickets.length} tickets from FreshService`);

      // Collect embedded requester display names from ticket payloads.
      // The ticket list API returns a pre-formatted requester.name that is often
      // more complete than the first_name/last_name from the requester API.
      for (const fsTicket of fsTickets) {
        if (fsTicket.requester_id && fsTicket.requester?.name) {
          this._embeddedRequesterNames.set(
            BigInt(fsTicket.requester_id).toString(),
            fsTicket.requester.name,
          );
        }
      }

      // Step 3: Use _prepareTicketsForDatabase() for transform + mapping
      const ticketsWithTechIds = await this._prepareTicketsForDatabase(fsTickets, options.workspaceId);

      // Step 4: OPTIMIZATION - Batch fetch existing tickets in one query
      const ticketIds = ticketsWithTechIds.map(t => t.freshserviceTicketId);
      const existingTicketsArray = await ticketRepository.getByFreshserviceIds(ticketIds);
      const existingTicketsMap = new Map(
        existingTicketsArray.map(t => [t.freshserviceTicketId.toString(), t]),
      );
      logger.info(`Found ${existingTicketsMap.size} existing tickets out of ${ticketIds.length}`);

      const preparedTicketMap = new Map(
        ticketsWithTechIds.map(t => [t.freshserviceTicketId.toString(), t]),
      );
      const fsTicketMap = new Map(fsTickets.map(t => [t.id?.toString?.() || String(t.id), t]));
      const activeEpisodeMap = new Map();
      if (existingTicketsArray.length > 0) {
        const activeEpisodes = await prisma.ticketAssignmentEpisode.findMany({
          where: {
            ticketId: { in: existingTicketsArray.map(t => t.id) },
            endedAt: null,
            OR: [
              { endMethod: 'still_active' },
              { endMethod: null },
            ],
          },
          select: {
            ticketId: true,
            technicianId: true,
            startedAt: true,
          },
          orderBy: { startedAt: 'desc' },
        });
        for (const episode of activeEpisodes) {
          if (!activeEpisodeMap.has(episode.ticketId)) {
            activeEpisodeMap.set(episode.ticketId, episode);
          }
        }
      }

      // Step 5: Use _analyzeTicketActivities() with broadened filter
      // Fetch activities when: new ticket, assignment data incomplete,
      // FS updated_at newer than our record, or ticket has an active pipeline run.
      const ticketsWithActiveRuns = new Set();
      try {
        const activeRuns = await prisma.assignmentPipelineRun.findMany({
          where: { status: { in: ['running', 'completed'] }, decision: 'pending_review' },
          select: { ticket: { select: { freshserviceTicketId: true } } },
        });
        for (const r of activeRuns) {
          if (r.ticket?.freshserviceTicketId) ticketsWithActiveRuns.add(r.ticket.freshserviceTicketId.toString());
        }
      } catch { /* non-fatal */ }

      const activityRefreshReasons = new Map();
      const ticketFilter = (fsTicket) => {
        const existingTicket = existingTicketsMap.get(fsTicket.id.toString());
        const preparedTicket = preparedTicketMap.get(fsTicket.id.toString()) || null;
        const reason = getActivityRefreshReason({
          fsTicket,
          preparedTicket,
          existingTicket,
          activeEpisode: existingTicket ? activeEpisodeMap.get(existingTicket.id) : null,
          hasActiveRun: ticketsWithActiveRuns.has(fsTicket.id.toString()),
        });
        if (reason) {
          activityRefreshReasons.set(fsTicket.id.toString(), reason);
          return true;
        }
        return false;
      };

      const activityAnalysisMap = await this._analyzeTicketActivities(client, fsTickets, {
        ticketFilter,
      });

      logger.info(`Analyzed ${activityAnalysisMap.size} tickets for activity data`, {
        refreshReasons: [...activityRefreshReasons.entries()].slice(0, 50),
        refreshReasonCount: activityRefreshReasons.size,
      });

      // Build tech name→id map for episode reconciliation
      const allTechs = await technicianRepository.getAll(options.workspaceId, { lite: true });
      const techNameMap = new Map();
      for (const t of allTechs) {
        techNameMap.set(t.name, t.id);
        if (t.email) techNameMap.set(t.email, t.id);
      }

      // Step 6: Upsert tickets through the shared snapshot ingest boundary.
      let syncedCount = 0;
      const touchedWorkspaceIds = new Set();
      for (const ticket of ticketsWithTechIds) {
        try {
          const existingTicket = existingTicketsMap.get(ticket.freshserviceTicketId.toString());
          const ticketWorkspaceId = ticket.workspaceId ?? options.workspaceId ?? 1;
          touchedWorkspaceIds.add(ticketWorkspaceId);
          await this.syncFreshServiceTicketSnapshot(ticketWorkspaceId, fsTicketMap.get(ticket.freshserviceTicketId.toString()), {
            client,
            preparedTicket: ticket,
            existingTicket,
            source: 'freshservice_sync',
            analysisPayload: activityAnalysisMap.get(ticket.freshserviceTicketId.toString()) || null,
            techNameMap,
            waitForNoiseSync: false,
            allowNotificationWorkflows: true,
          });
          syncedCount++;
        } catch (error) {
          logger.error(`Failed to upsert ticket ${ticket.freshserviceTicketId}:`, error);
        }
      }

      const recoveryWorkspaceIds = touchedWorkspaceIds.size > 0
        ? [...touchedWorkspaceIds]
        : (options.workspaceId ? [options.workspaceId] : []);
      for (const workspaceId of recoveryWorkspaceIds) {
        this._recoverOpenNoiseTickets(workspaceId, { waitForSync: false }).catch((err) => {
          logger.warn('Open noise-ticket recovery failed (non-fatal)', {
            workspaceId,
            error: err.message,
          });
        });
        ticketPriorityEventService.processPendingEvents(workspaceId).catch((err) => {
          logger.warn('Priority-change event recovery failed (non-fatal)', {
            workspaceId,
            error: err.message,
          });
        });
      }

      this.progress.ticketsSynced = syncedCount;
      logger.info(`Synced ${syncedCount} tickets`);
      return syncedCount;
    } catch (error) {
      logger.error('Error syncing tickets:', error);
      throw error;
    }
  }

  /**
   * Fast path for the Assignment Review "sync now" button.
   *
   * This intentionally does NOT run the broad dashboard sync tail work
   * (requesters, CSAT, stale-ticket reconciliation, thread preheat). It only
   * pulls recently changed FS tickets for the active workspace, upserts their
   * snapshot fields, then starts assignment polling for those exact rows.
   */
  async syncAssignmentCandidatesNow(workspaceId, options = {}) {
    const lookbackMinutes = Math.max(5, Math.min(parseInt(options.lookbackMinutes, 10) || 90, 24 * 60));
    const maxTickets = Math.max(1, Math.min(parseInt(options.maxTickets, 10) || 50, 200));
    const maxPipelineRuns = Math.max(1, Math.min(parseInt(options.maxPipelineRuns, 10) || 10, 50));
    const cutoff = new Date(Date.now() - lookbackMinutes * 60 * 1000);

    logger.info('Assignment fast sync started', {
      workspaceId,
      lookbackMinutes,
      maxTickets,
      maxPipelineRuns,
    });

    // FreshService switched off: the fast lane has nothing to read (Shadow counts it).
    if (!(await fsGate(workspaceId, 'fast_lane'))) {
      return { status: 'skipped', reason: 'freshservice_off', ticketsFetched: 0, ticketsSynced: 0 };
    }

    const wsConfig = await this._getWorkspaceConfig(workspaceId);
    if (!wsConfig?.domain || !wsConfig?.apiKey) {
      // The 60s lane now runs for every active workspace (FR 08-07 #13), so a
      // workspace without FS credentials must skip quietly, not error a log
      // line every minute.
      return { status: 'skipped', reason: 'freshservice_not_configured', ticketsFetched: 0, ticketsSynced: 0 };
    }
    const client = createFreshServiceClient(wsConfig.domain, wsConfig.apiKey, {
      priority: 'high',
      source: 'assignment-fast-sync',
    });
    const filters = {
      include: fsTicketInclude(workspaceId),
      updated_since: cutoff.toISOString(),
    };
    if (wsConfig.workspaceId) {
      filters.workspace_id = wsConfig.workspaceId;
    }

    const fsTickets = await client.fetchTickets(filters);
    const sortedTickets = [...fsTickets]
      .sort((a, b) => {
        const aTime = new Date(a.updated_at || a.created_at || 0).getTime();
        const bTime = new Date(b.updated_at || b.created_at || 0).getTime();
        return bTime - aTime;
      });
    const unassignedTickets = sortedTickets.filter(isActionableUnassignedFreshServiceTicket);
    // Budget split (FR 08-07 #13): unassigned tickets used to claim the ENTIRE
    // per-cycle budget, starving assigned tickets' status changes out of the
    // fast lane on busy days. Now unassigned get first claim on half the
    // budget, assigned tickets (most-recently-updated first) get the reserved
    // remainder, and any slots still left fall back to overall recency.
    const unassignedBudget = Math.ceil(maxTickets / 2);
    const selectedTicketIds = new Set();
    const recentTickets = [];
    const take = (ticket) => {
      const id = ticket.id?.toString?.() || String(ticket.id);
      if (selectedTicketIds.has(id)) return;
      selectedTicketIds.add(id);
      recentTickets.push(ticket);
    };

    for (const ticket of unassignedTickets.slice(0, unassignedBudget)) take(ticket);
    for (const ticket of sortedTickets) {
      if (recentTickets.length >= maxTickets) break;
      if (isActionableUnassignedFreshServiceTicket(ticket)) continue; // reserved share is for the rest
      take(ticket);
    }
    for (const ticket of sortedTickets) {
      if (recentTickets.length >= maxTickets) break;
      take(ticket); // leftover budget: overall recency, unassigned included
    }

    if (unassignedTickets.length > unassignedBudget) {
      logger.warn('Assignment fast sync: unassigned candidates exceed their reserved share; overflow competes on recency', {
        workspaceId,
        unassignedCandidates: unassignedTickets.length,
        unassignedBudget,
        maxTickets,
      });
    }

    for (const fsTicket of recentTickets) {
      if (fsTicket.requester_id && fsTicket.requester?.name) {
        this._embeddedRequesterNames.set(
          BigInt(fsTicket.requester_id).toString(),
          fsTicket.requester.name,
        );
      }
    }

    const ticketsWithTechIds = await this._prepareTicketsForDatabase(recentTickets, workspaceId);
    const ticketIds = ticketsWithTechIds.map(t => t.freshserviceTicketId);
    const existingTicketsArray = await ticketRepository.getByFreshserviceIds(ticketIds);
    const existingTicketsMap = new Map(
      existingTicketsArray.map(t => [t.freshserviceTicketId.toString(), t]),
    );
    const fsTicketMap = new Map(recentTickets.map(t => [t.id?.toString?.() || String(t.id), t]));

    const upsertedIds = [];
    let syncedCount = 0;

    for (const ticket of ticketsWithTechIds) {
      try {
        const existingTicket = existingTicketsMap.get(ticket.freshserviceTicketId.toString());
        const result = await this.syncFreshServiceTicketSnapshot(workspaceId, fsTicketMap.get(ticket.freshserviceTicketId.toString()), {
          client,
          preparedTicket: ticket,
          existingTicket,
          source: 'assignment_fast_sync',
          waitForNoiseSync: true,
          assignmentChangeNotificationSource: 'assignment_fast_sync_assignment_change',
          initialAssignmentNotificationSource: 'assignment_fast_sync_initial_assignment',
          allowNotificationWorkflows: true,
        });
        upsertedIds.push(result.ticket.id);
        syncedCount++;
      } catch (error) {
        logger.warn('Assignment fast sync: failed to upsert ticket', {
          workspaceId,
          freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || ticket.freshserviceTicketId,
          error: error.message,
        });
        if (ticket.freshserviceTicketId) await recordFailedUpsert(workspaceId, ticket.freshserviceTicketId, error);
      }
    }

    const polling = await this._pollForUnassignedTickets(workspaceId, {
      ticketIdsOverride: upsertedIds,
      cutoffOverride: cutoff,
      maxPerCycleOverride: maxPipelineRuns,
      waitForCompletion: false,
      settleAfterMs: 1000,
    });
    const classification = await this._classifyAssignedTicketsMissingCategories(workspaceId, {
      ticketIdsOverride: upsertedIds,
      cutoffOverride: cutoff,
      maxPerCycleOverride: maxPipelineRuns,
      waitForCompletion: false,
      settleAfterMs: 1000,
    }).catch((err) => {
      logger.warn('Assignment fast sync: classification-only polling failed', {
        workspaceId,
        error: err.message,
      });
      return { skipped: true, reason: 'classification_polling_failed', candidates: 0, triggered: 0, error: err.message };
    });
    const noiseRecovery = await this._recoverOpenNoiseTickets(workspaceId, {
      waitForSync: true,
      limit: Math.max(10, maxTickets),
    }).catch((err) => {
      logger.warn('Assignment fast sync: open noise-ticket recovery failed', {
        workspaceId,
        error: err.message,
      });
      return { skipped: true, reason: 'recovery_failed', error: err.message };
    });
    const priorityEventRecovery = await ticketPriorityEventService.processPendingEvents(workspaceId).catch((err) => {
      logger.warn('Assignment fast sync: priority-change event recovery failed', {
        workspaceId,
        error: err.message,
      });
      return { skipped: true, reason: 'priority_event_recovery_failed', error: err.message };
    });

    clearReadCache();
    // Perf Phase 2D: the Tickets page's open-work cards follow FreshService changes.
    if (syncedCount > 0) markQueueStatsDirty(workspaceId);

    const result = {
      status: 'completed',
      mode: 'assignment-fast-sync',
      lookbackMinutes,
      ticketsFetched: fsTickets.length,
      ticketsConsidered: recentTickets.length,
      ticketsSynced: syncedCount,
      candidateTicketIds: upsertedIds,
      polling,
      classification,
      noiseRecovery,
      priorityEventRecovery,
      timestamp: new Date(),
    };

    logger.info('Assignment fast sync completed', result);
    return result;
  }

  async _recoverOpenNoiseTickets(workspaceId, options = {}) {
    const config = await assignmentRepository.getConfig(workspaceId);
    if (!config?.isEnabled || !config?.autoCloseNoise) {
      return { skipped: true, reason: 'noise_auto_close_disabled', checked: 0, created: 0 };
    }

    const limit = Math.max(1, Math.min(parseInt(options.limit, 10) || 25, 100));
    const lookbackDays = Math.max(1, Math.min(parseInt(options.lookbackDays, 10) || 7, 30));
    const cutoff = new Date(Date.now() - lookbackDays * 24 * 60 * 60 * 1000);

    // IT intake (12 Oct 2026): where the team's front-door mailbox is read by Ticket Pulse, a machine
    // notice that a noise rule catches is a Ticket Pulse-born ticket. It was flagged, never triaged
    // and never closed, because this sweep only looked at FreshService-born tickets. Mail-born
    // tickets (source 1) of such a workspace are included; every other Ticket Pulse-born ticket
    // stays out, as before.
    const frontDoor = await Promise.resolve().then(() => prisma.mailboxConnection.findFirst({
      where: { workspaceId, intakeProfile: 'helpdesk', isEnabled: true }, select: { id: true },
    })).then(Boolean).catch(() => false);
    const tickets = await prisma.ticket.findMany({
      where: {
        workspaceId,
        ...(frontDoor
          ? { OR: [{ origin: TICKET_ORIGIN.FRESHSERVICE }, { origin: TICKET_ORIGIN.TICKETPULSE, source: 1 }] }
          : { origin: TICKET_ORIGIN.FRESHSERVICE }),
        assignedTechId: null,
        isNoise: true,
        status: { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) },
        createdAt: { gte: cutoff },
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    let created = 0;
    let skipped = 0;
    let syncTriggered = 0;
    const runIds = [];

    for (const ticket of tickets) {
      const result = await this._ensureNoiseTicketDismissed(ticket, workspaceId, {
        config,
        waitForSync: !!options.waitForSync,
      });
      if (result.created) {
        created++;
        runIds.push(result.runId);
      } else {
        skipped++;
      }
      if (result.syncTriggered) syncTriggered++;
    }

    if (created > 0 || syncTriggered > 0) {
      logger.info('Recovered open noise tickets', {
        workspaceId,
        checked: tickets.length,
        created,
        syncTriggered,
        runIds,
      });
    }

    return { skipped: false, checked: tickets.length, created, alreadyHandled: skipped, syncTriggered, runIds };
  }

  /**
   * Re-runs the human-sender guard against the STORED ticket (QA 09-04). Fails
   * safe: anything unexpected blocks the auto-close rather than allowing it.
   */
  async _noiseAutoCloseGuard(ticket, workspaceId) {
    try {
      const row = await prisma.ticket.findUnique({
        where: { id: ticket.id },
        select: { subject: true, requesterId: true, requester: { select: { email: true } } },
      });
      const rule = ticket.noiseRuleMatched
        ? await prisma.noiseRule.findFirst({
          where: { workspaceId, name: ticket.noiseRuleMatched },
          select: { name: true, autoCloseFromPeople: true },
        })
        : null;
      const verdict = await noiseRuleService.canAutoClose(rule, {
        subject: row?.subject ?? ticket.subject ?? null,
        requesterEmail: row?.requester?.email ?? null,
        requesterId: row?.requesterId ?? ticket.requesterId ?? null,
      });
      return { allowed: verdict.allowed, reason: verdict.reason, ruleName: rule?.name || null };
    } catch (err) {
      logger.warn(`Noise auto-close guard failed for ticket ${ticket.id} — holding the ticket: ${err.message}`);
      return { allowed: false, reason: 'guard_error', ruleName: ticket.noiseRuleMatched || null };
    }
  }

  async _ensureNoiseTicketDismissed(ticket, workspaceId, options = {}) {
    if (!ticket?.isNoise) {
      return { skipped: true, reason: 'not_noise' };
    }
    // Base-aware (Phase 8b): only Open/Pending-base statuses are actionable.
    const ticketBase = await statusService.baseStatusOf(workspaceId, ticket.status);
    if (ticket.assignedTechId || !['Open', 'Pending'].includes(ticketBase)) {
      return { skipped: true, reason: 'not_open_unassigned' };
    }

    const config = options.config || await assignmentRepository.getConfig(workspaceId);
    if (!config?.isEnabled || !config?.autoCloseNoise) {
      return { skipped: true, reason: 'noise_auto_close_disabled' };
    }

    // QA 09-04 (A + C): last line of defence before a ticket is closed with no human
    // and no AI ever reading it. Ingest may have flagged this before the requester was
    // known (or under an older build), so the sender is re-checked here against the
    // stored row. A person's mail loses the noise flag and stays in the queue, where the
    // AI pipeline classifies it with the body and the requester in hand.
    const guard = await this._noiseAutoCloseGuard(ticket, workspaceId);
    if (!guard.allowed) {
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: {
          isNoise: false,
          noiseRuleMatched: null,
          noiseRuleSuppressed: ticket.noiseRuleMatched || guard.ruleName || 'unknown rule',
          noiseSuppressReason: guard.reason,
        },
      }).catch((err) => logger.warn(`Noise suppression not recorded for ticket ${ticket.id}: ${err.message}`));
      logger.info('Noise auto-close blocked: the sender looks like a person, not a machine', {
        ticketId: ticket.id, rule: ticket.noiseRuleMatched, reason: guard.reason,
      });
      return { skipped: true, reason: `noise_guard_${guard.reason}` };
    }

    let matchedNoiseCategory = options.noiseRuleCategory || null;
    if (!matchedNoiseCategory && ticket.noiseRuleMatched) {
      const matchedRule = await prisma.noiseRule.findFirst({
        where: { workspaceId, name: ticket.noiseRuleMatched },
        select: { category: true },
      });
      matchedNoiseCategory = formatNoiseCategory(matchedRule?.category);
    }
    const noiseRuleCategory = matchedNoiseCategory || ticket.ticketCategory || ticket.category || 'Noise';
    if (!ticket.ticketCategory && noiseRuleCategory) {
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: { ticketCategory: noiseRuleCategory },
      });
    }
    const closureNoticeHtml = 'This ticket matched an automated non-actionable notification rule and does not require helpdesk follow-up.';
    const now = new Date();
    const runResult = await prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${ticket.id})`;
      const existing = await tx.assignmentPipelineRun.findFirst({
        where: {
          ticketId: ticket.id,
          decision: 'noise_dismissed',
          status: 'completed',
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, syncStatus: true },
      });
      if (existing) return { existing };

      const run = await tx.assignmentPipelineRun.create({
        data: {
          ticketId: ticket.id,
          workspaceId,
          status: 'completed',
          triggerSource: NOISE_RULE_TRIGGER_SOURCE,
          llmModel: 'noise-rule',
          totalDurationMs: 0,
          totalTokensUsed: 0,
          decision: 'noise_dismissed',
          decidedAt: now,
          recommendation: {
            recommendations: [],
            overallReasoning: `Matched noise rule: ${ticket.noiseRuleMatched || 'unknown'}.`,
            closureNoticeHtml,
            ticketClassification: noiseRuleCategory,
            noiseRuleMatched: ticket.noiseRuleMatched || null,
            noiseRuleCategory,
            senderKind: 'machine',
            source: 'noise_rule',
          },
          errorMessage: ticket.noiseRuleMatched
            ? `Auto-dismissed by noise rule: ${ticket.noiseRuleMatched}`
            : 'Auto-dismissed by noise rule',
          syncStatus: 'pending',
        },
        select: { id: true },
      });
      return { run };
    });

    if (runResult.existing) {
      return {
        skipped: true,
        reason: 'existing_noise_dismissal',
        runId: runResult.existing.id,
        syncStatus: runResult.existing.syncStatus,
      };
    }

    const run = runResult.run;

    logger.info('Created noise dismissal run for rule-filtered ticket', {
      workspaceId,
      ticketId: ticket.id,
      freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || ticket.freshserviceTicketId,
      runId: run.id,
      noiseRuleMatched: ticket.noiseRuleMatched,
      noiseRuleCategory,
    });

    // A Ticket Pulse-born ticket is closed HERE (its FreshService copy follows through the mirror);
    // a FreshService-born one is closed in FreshService, as before. Dry-run mode closes nothing.
    const closeOwn = async () => {
      if (config?.dryRunMode ?? true) {
        await prisma.assignmentPipelineRun.update({ where: { id: run.id }, data: { syncStatus: 'dry_run', syncedAt: new Date() } }).catch(() => {});
        return { success: true, dryRun: true };
      }
      const { default: ticketService } = await import('./ticketService.js');
      await ticketService.changeStatus(ticket.id, workspaceId, 'Closed', {
        email: 'noise-rule@ticketpulse.internal', name: 'Ticket Pulse', role: 'system', technicianId: null,
      }, { resolutionReason: 'no_action_required', resolutionNote: `Closed by the noise rule "${ticket.noiseRuleMatched || 'unknown'}": an automated notification that needs no follow-up.` });
      await prisma.assignmentPipelineRun.update({ where: { id: run.id }, data: { syncStatus: 'synced', syncedAt: new Date(), syncError: null } });
      return { success: true };
    };
    const executeSync = () => (isTicketPulseOrigin(ticket) ? closeOwn() : freshServiceActionService.execute(
      run.id,
      workspaceId,
      config?.dryRunMode ?? true,
    )).catch((err) => {
      logger.warn('FreshService noise close failed after rule dismissal run', {
        workspaceId,
        ticketId: ticket.id,
        runId: run.id,
        error: err.message,
      });
      return { success: false, error: err.message };
    });

    if (options.waitForSync) {
      await executeSync();
    } else {
      executeSync();
    }

    return { created: true, runId: run.id, syncTriggered: true };
  }

  /**
   * Sync requesters from FreshService
   * Fetches requester details for all tickets that don't have cached requester data
   * @returns {Promise<number>} Number of requesters synced
   */
  async syncRequesters() {
    try {
      this.progress.currentStep = 'Syncing requester details from FreshService';
      this.progress.currentStepNumber = 3;
      logger.info('Starting requester sync');
      const client = await this._initializeClient();

      // Get all requester IDs that need to be fetched
      const uncachedRequesterIds = await requesterRepository.getUncachedRequesterIds();

      let syncedCount = 0;

      // Only fetch requesters if there are uncached ones
      if (uncachedRequesterIds.length > 0) {
        logger.info(`Found ${uncachedRequesterIds.length} requesters to fetch`);

        // Convert BigInt to Number for API calls
        const requesterIdsToFetch = uncachedRequesterIds.map(id => Number(id));

        // Fetch all requesters from FreshService with rate limiting
        const fsRequesters = await client.fetchAllRequesters(requesterIdsToFetch);

        if (fsRequesters.length > 0) {
          const syncedRequesters = await requesterRepository.bulkUpsert(
            fsRequesters,
            { embeddedNames: this._embeddedRequesterNames },
          );
          syncedCount = syncedRequesters.length;
          logger.info(`Synced ${syncedCount} requesters`);
        } else {
          logger.warn('No requesters fetched from FreshService');
        }
      } else {
        logger.info('No new requesters to fetch');
      }

      // Update existing requesters whose stored name is shorter than the
      // embedded display name from ticket payloads (fixes incomplete names).
      if (this._embeddedRequesterNames.size > 0) {
        const namesFixed = await requesterRepository.fixIncompleteNames(this._embeddedRequesterNames);
        if (namesFixed > 0) {
          logger.info(`Fixed ${namesFixed} requester names from embedded ticket data`);
        }
      }

      // ALWAYS link tickets to requesters (even if no new ones were fetched)
      // This handles cases where requesters already exist but tickets weren't linked
      const linkedCount = await requesterRepository.linkTicketsToRequesters();
      logger.info(`Linked ${linkedCount} tickets to requesters`);

      this.progress.requestersSynced = syncedCount;
      return syncedCount;
    } catch (error) {
      logger.error('Error syncing requesters:', error);
      throw error;
    }
  }

  /**
   * Perform a full sync of both technicians and tickets
   * @returns {Promise<Object>} Sync summary
   */
  /**
   * Reconcile the per-workspace ticket-type registry against FreshService's
   * ticket_type form-field choices (auto-register new FS types, bump
   * fsDetectedAt for drift display). One FS request, throttled to ~6h.
   */
  async _syncTicketTypeRegistry(workspaceId) {
    this._ticketTypeSyncAt = this._ticketTypeSyncAt || new Map();
    const last = this._ticketTypeSyncAt.get(workspaceId) || 0;
    if (Date.now() - last < 6 * 60 * 60 * 1000) return { skipped: true };
    this._ticketTypeSyncAt.set(workspaceId, Date.now());

    const workspace = await prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { freshserviceWorkspaceId: true },
    });
    const fsConfig = await settingsRepository.getFreshServiceConfigForWorkspace(workspaceId);
    if (!workspace || !fsConfig?.domain || !fsConfig?.apiKey) return { skipped: true };
    const client = createFreshServiceClient(fsConfig.domain, fsConfig.apiKey, {
      priority: 'low',
      source: 'ticket-type-sync',
    });
    const result = await ticketTypeService.syncFromFreshService(workspaceId, client, workspace.freshserviceWorkspaceId);
    // Same cadence, same form-field read: FreshService tenant statuses
    // ("Pending response" = 6) bind to registry rows (23 Sep 2026).
    try {
      const statuses = await statusService.syncFsStatusChoices(workspaceId, client, workspace.freshserviceWorkspaceId);
      if (statuses.bound || statuses.created) {
        logger.info(`Status registry: FreshService statuses for workspace ${workspaceId} — ${statuses.bound} bound, ${statuses.created} created`);
      }
    } catch (err) {
      logger.warn(`Status choice sync failed for workspace ${workspaceId} (non-fatal): ${err.message}`);
    }
    if (result.registered > 0) {
      logger.info(`Ticket-type registry: auto-registered ${result.registered} new FS type(s) for workspace ${workspaceId}`);
    }
    return result;
  }

  async performFullSync(options = {}) {
    const workspaceId = options.workspaceId || 1;

    // FreshService switched off for this workspace (FreshService exit A1): no
    // run, no lock, no sync-log row. The schedulers already skip it; this is
    // the backstop for every other caller. (In Shadow the run goes ahead; the
    // technician step counts it.)
    if (await isFreshServiceOff(workspaceId)) {
      return { status: 'skipped', reason: 'freshservice_off' };
    }

    const lockHeldSince = this.runningWorkspaces.get(workspaceId);
    if (lockHeldSince) {
      const heldMs = Date.now() - lockHeldSince;
      if (heldMs < SYNC_LOCK_STALE_MS) {
        logger.warn(`Sync already in progress for workspace ${workspaceId}, skipping`);
        // Tell open dashboards too (realtime plan Phase 1 — "Sync now" was a
        // silent no-op here: the 200 {skipped} response was ignored and no
        // event ever reached other tabs).
        getSSEManager()
          .then((manager) => manager.broadcast('sync-skipped', {
            workspaceId,
            reason: 'A sync is already running for this workspace',
          }, workspaceId))
          .catch(() => { /* SSE feedback is best-effort */ });
        return { status: 'skipped', reason: `Sync already in progress for workspace ${workspaceId}` };
      }
      // Watchdog: the previous run hung (or died without cleanup). Take the
      // lock over so one bad run can't silently stop ingest indefinitely.
      logger.warn(`Breaking stale sync lock for workspace ${workspaceId}: held ${Math.round(heldMs / 60000)}min (> ${Math.round(SYNC_LOCK_STALE_MS / 60000)}min) — presumed hung; taking over`, {
        workspaceId,
        heldMs,
        staleThresholdMs: SYNC_LOCK_STALE_MS,
      });
      syncLogRepository.failStaleStarted(workspaceId, SYNC_LOCK_STALE_MS).catch(() => {});
    }

    this.runningWorkspaces.set(workspaceId, Date.now());
    this._embeddedRequesterNames = new Map();
    this.progress = {
      currentStep: 'Initializing sync',
      techniciansSynced: 0,
      ticketsSynced: 0,
      requestersSynced: 0,
      csatSynced: 0,
      totalSteps: 5,
      currentStepNumber: 0,
      workspaceId,
    };

    // The lock is held from here on; a failure before the try below (the
    // sync-log insert itself, 24 Sep 2026 15:14 PT during a 16-s pool squeeze)
    // must release it, or every later cycle skips as "already in progress"
    // until the 20-min stale-lock watchdog (Field Equipment lost 20 min).
    let syncLog;
    try {
      syncLog = await syncLogRepository.createLog({ status: 'started', workspaceId });
    } catch (err) {
      this.runningWorkspaces.delete(workspaceId);
      throw err;
    }

    try {
      logger.info(`Starting full sync for workspace ${workspaceId}`);

      // Capture the previous successful sync time so we can detect outage gaps.
      // We need this before our own sync log gets completed (otherwise it'd return our own current run).
      const prevSync = await syncLogRepository.getLatestSuccessful(workspaceId);
      const prevSyncCompletedAt = prevSync?.completedAt || null;

      // Sync technicians first (needed for ticket assignment mapping)
      const techniciansSynced = await this.syncTechnicians(workspaceId);

      // Ticket-type registry drift check (FS form-field choices), throttled to
      // ~6h per workspace — cheap (1 request) but has no business running
      // every 5-min cycle. Non-fatal.
      this._syncTicketTypeRegistry(workspaceId).catch((err) => {
        logger.warn('Ticket-type registry sync failed (non-fatal)', { workspaceId, error: err.message });
      });

      // Sync tickets with options (including fullSync flag and workspaceId)
      const ticketsSynced = await this.syncTickets({ ...options, workspaceId });

      this._pollForUnassignedTickets(workspaceId, { prevSyncCompletedAt }).catch((err) => {
        logger.warn('Assignment polling failed after ticket sync (non-fatal)', { workspaceId, error: err.message });
      });
      this._classifyAssignedTicketsMissingCategories(workspaceId, { prevSyncCompletedAt }).catch((err) => {
        logger.warn('Classification-only polling failed after ticket sync (non-fatal)', { workspaceId, error: err.message });
      });

      // Sync requesters (fetch requester details for tickets)
      const requestersSynced = await this.syncRequesters();

      // Sync CSAT responses for recent closed tickets
      let csatSynced = 0;
      try {
        this.progress.currentStep = 'Syncing CSAT responses';
        this.progress.currentStepNumber = 4;

        // Skip scheduled CSAT sync entirely if an admin backfill is running
        // for any workspace — the backfill will handle CSAT more thoroughly
        // and we don't want to compete for the shared FS rate limiter budget.
        const backfillActive = [...this.runningWorkspaces.keys()].some((k) => String(k).startsWith('backfill:'));
        if (backfillActive) {
          logger.info('Skipping scheduled CSAT sync: admin backfill is active');
        } else {
          const csatDaysBack = parseInt(await settingsRepository.get('csat_sync_days'), 10) || 90;
          // Tight cap per scheduled cycle: 4 workspaces × 30 = 120 CSAT calls
          // per 5-min window = ~24 calls/min = 22% of the 110/min limiter budget.
          // Leaves room for the actual sync work + any admin operations.
          const csatResults = await this.syncRecentCSAT(csatDaysBack, workspaceId, { limit: 30 });
          csatSynced = csatResults.csatFound;
          this.progress.csatSynced = csatSynced;
        }
      } catch (error) {
        logger.error('CSAT sync failed (non-fatal):', error);
        // Continue even if CSAT sync fails
      }

      // Mark sync as completed
      this.progress.currentStep = 'Finalizing sync';
      this.progress.currentStepNumber = 5;

      await syncLogRepository.completeLog(syncLog.id, {
        techniciansSynced,
        ticketsSynced,
        requestersSynced,
        csatSynced,
      });

      this.lastSyncTime = new Date();
      this.runningWorkspaces.delete(workspaceId);
      this.progress.currentStep = 'Completed';
      this.progress.currentStepNumber = 5;

      const summary = {
        status: 'completed',
        techniciansSynced,
        ticketsSynced,
        requestersSynced,
        csatSynced,
        timestamp: this.lastSyncTime,
      };

      logger.info('Full sync completed', summary);
      clearReadCache();
      // Perf Phase 2D: tickets changed in FreshService refresh the Tickets
      // page's open-work cards on the next ask (an indexed read); the history
      // cards keep their up-to-3-minute window.
      if (Number(ticketsSynced) > 0) markQueueStatsDirty(workspaceId);

      // Broadcast sync completion to SSE clients for this workspace
      try {
        const manager = await getSSEManager();
        if (manager) {
          manager.broadcast('sync-completed', summary, workspaceId);
        }
      } catch (error) {
        logger.error('Failed to broadcast SSE update:', error);
      }

      // Assignment pipeline polling fallback: the primary kick-off happens
      // immediately after ticket upsert so auto-assign does not wait behind
      // requester, CSAT, and other sync tail work. This second pass is safe
      // because _pollForUnassignedTickets skips tickets with active/completed
      // runs, and it can catch tickets that changed during the tail phase.
      this._pollForUnassignedTickets(workspaceId, { prevSyncCompletedAt }).catch((err) => {
        logger.warn('Assignment polling failed (non-fatal)', { workspaceId, error: err.message });
      });

      // Recover orphaned syncs (decision saved but FS write never completed —
      // typically caused by a process restart between the decidedAt update and
      // the fire-and-forget freshServiceActionService.execute call). Without
      // this, runs would show "auto-assigned to X" in our DB while the ticket
      // sat unassigned in FS forever. Fire-and-forget; per-run errors are logged
      // inside the recovery routine.
      this._recoverOrphanedSyncs(workspaceId).catch((err) => {
        logger.warn('Orphan sync recovery failed (non-fatal)', { workspaceId, error: err.message });
      });

      // Reconcile ticket statuses: detect deleted/spam tickets not returned by list API (fire-and-forget)
      this._reconcileTicketStatuses(workspaceId).catch((err) => {
        logger.warn('Ticket status reconciliation failed (non-fatal)', { workspaceId, error: err.message });
      });

      // Preheat thread data (activities + conversation BODIES) for today's
      // cohort so the daily review hits an already-warm cache and doesn't
      // need to do dozens of cold FS calls right when the user clicks
      // "Run Daily Review". Fire-and-forget; cap + skip-if-fresh logic
      // bound the FS rate-limit budget per cycle.
      this._preheatTicketThreads(workspaceId).catch((err) => {
        logger.warn('Thread preheat failed (non-fatal)', { workspaceId, error: err.message });
      });

      return summary;
    } catch (error) {
      logger.error('Full sync failed:', error);

      // Mark sync as failed
      await syncLogRepository.failLog(syncLog.id, error.message);

      this.runningWorkspaces.delete(workspaceId);

      throw error;
    }
  }

  /**
   * Test FreshService connection
   * @returns {Promise<boolean>} True if connection successful
   */
  async testConnection() {
    try {
      const client = await this._initializeClient();
      return await client.testConnection();
    } catch (error) {
      logger.error('Connection test failed:', error);
      return false;
    }
  }

  /**
   * Get sync status
   * @returns {Object} Sync status
   */
  getSyncStatus() {
    return {
      isRunning: this.isRunning,
      lastSyncTime: this.lastSyncTime,
      progress: this.isRunning ? this.progress : null,
    };
  }

  /**
   * Force stop sync (emergency use only)
   */
  forceStop() {
    logger.warn('Force stopping sync');
    this.runningWorkspaces.clear();
  }

  /**
   * Process a single ticket for backfill (helper function)
   * @private
   */
  async _backfillSingleTicket(client, prisma, ticket) {
    try {
      // Fetch activities for this ticket
      const activities = await client.fetchTicketActivities(
        Number(ticket.freshserviceTicketId),
      );

      // Analyze activities to get firstAssignedAt
      const analysis = analyzeTicketActivities(activities);
      await this._writeThreadEntries(ticket.id, ticket.workspaceId || 1, activities);

      if (analysis.firstAssignedAt || analysis.firstPublicAgentReplyAt) {
        // Update ticket with activity-derived timestamps
        await prisma.ticket.update({
          where: { id: ticket.id },
          data: {
            firstAssignedAt: analysis.firstAssignedAt || undefined,
            isSelfPicked: analysis.isSelfPicked,
            assignedBy: analysis.assignedBy,
            firstPublicAgentReplyAt: analysis.firstPublicAgentReplyAt || undefined,
          },
        });

        logger.debug(`Updated ticket ${ticket.freshserviceTicketId} with activity timestamps`, {
          firstAssignedAt: analysis.firstAssignedAt,
          firstPublicAgentReplyAt: analysis.firstPublicAgentReplyAt,
        });
        return { success: true, ticketId: ticket.freshserviceTicketId };
      } else {
        logger.debug(`No assignment found in activities for ticket ${ticket.freshserviceTicketId}`);
        return { success: false, ticketId: ticket.freshserviceTicketId, reason: 'no_assignment' };
      }
    } catch (error) {
      const errorMsg = String(error.message || error);
      logger.warn(`Failed to backfill ticket ${ticket.freshserviceTicketId}: ${errorMsg}`);
      return { success: false, ticketId: ticket.freshserviceTicketId, error: errorMsg };
    }
  }

  /**
   * Process tickets in parallel with concurrency limit
   * @private
   */
  async _processTicketsInParallel(client, prisma, tickets, concurrency = 5) {
    const results = [];

    // Process tickets in chunks based on concurrency limit
    for (let i = 0; i < tickets.length; i += concurrency) {
      const chunk = tickets.slice(i, i + concurrency);

      // Add staggered delays to respect rate limits (200ms between starts)
      const promises = chunk.map((ticket, index) =>
        new Promise(resolve =>
          setTimeout(
            () => this._backfillSingleTicket(client, prisma, ticket).then(resolve),
            index * 200, // Stagger by 200ms
          ),
        ),
      );

      // Wait for this chunk to complete
      const chunkResults = await Promise.all(promises);
      results.push(...chunkResults);

      // Brief pause between chunks to avoid overwhelming the API
      if (i + concurrency < tickets.length) {
        await new Promise(resolve => setTimeout(resolve, 300));
      }
    }

    return results;
  }

  /**
   * Backfill pickup times for tickets missing firstAssignedAt
   * Fetches activities for assigned tickets without firstAssignedAt and updates them
   * @param {Object} options - Backfill options
   * @param {number} options.limit - Maximum number of tickets to process per batch (default: 100)
   * @param {number} options.daysToSync - Only backfill tickets created in last N days (default: 30)
   * @param {boolean} options.processAll - Process all batches until complete (default: false)
   * @param {number} options.concurrency - Number of parallel API calls (default: 5)
   * @returns {Promise<Object>} Backfill summary
   */
  async backfillPickupTimes(options = {}) {
    const limit = options.limit || 100;
    const daysToSync = options.daysToSync || 30;
    const processAll = options.processAll || false;
    const concurrency = options.concurrency || 5;
    await this._assertWorkspaceLinked(options.workspaceId);

    try {
      logger.info(`Starting pickup time backfill (limit=${limit}, daysToSync=${daysToSync}, processAll=${processAll}, concurrency=${concurrency})`);
      const client = await this._initializeClient({
        priority: 'low',
        source: 'pickup-time-backfill',
      });

      // Calculate date range
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - daysToSync);

      const prismaModule = await import('./prisma.js');
      const db = prismaModule.default;
      const wsId = options.workspaceId || 1;

      let totalSuccessCount = 0;
      let totalFailureCount = 0;
      let totalProcessed = 0;
      let batchNumber = 1;
      let hasMore = true;

      while (hasMore) {
        const tickets = await db.ticket.findMany({
          where: {
            origin: TICKET_ORIGIN.FRESHSERVICE, // backfills from FS activities; TP-born tickets have none
            assignedTechId: { not: null },
            firstAssignedAt: null,
            createdAt: { gte: cutoffDate },
            workspaceId: wsId,
          },
          select: {
            id: true,
            freshserviceTicketId: true,
            workspaceId: true,
          },
          take: limit,
        });

        if (tickets.length === 0) {
          logger.info('No more tickets to backfill');
          hasMore = false;
          break;
        }

        logger.info(`Processing batch ${batchNumber}: ${tickets.length} tickets (${concurrency} parallel requests)`);

        const batchStartTime = Date.now();

        // Process tickets in parallel with concurrency limit
        const results = await this._processTicketsInParallel(client, db, tickets, concurrency);

        // Count successes and failures
        const batchSuccessCount = results.filter(r => r.success).length;
        const batchFailureCount = results.filter(r => !r.success).length;

        totalSuccessCount += batchSuccessCount;
        totalFailureCount += batchFailureCount;
        totalProcessed += tickets.length;

        const batchDuration = ((Date.now() - batchStartTime) / 1000).toFixed(1);
        logger.info(`Batch ${batchNumber} completed in ${batchDuration}s: ${batchSuccessCount} success, ${batchFailureCount} failures`);

        batchNumber++;

        // If not processing all, stop after first batch
        if (!processAll) {
          hasMore = false;
        }

        // If batch was smaller than limit, we've reached the end
        if (tickets.length < limit) {
          hasMore = false;
        }
      }

      const summary = {
        ticketsProcessed: totalProcessed,
        successCount: totalSuccessCount,
        failureCount: totalFailureCount,
        batchesProcessed: batchNumber - 1,
        message: `Backfilled ${totalSuccessCount} tickets across ${batchNumber - 1} batches, ${totalFailureCount} failures`,
      };

      logger.info('Pickup time backfill completed', summary);
      return summary;
    } catch (error) {
      logger.error('Pickup time backfill failed:', error);
      throw error;
    }
  }

  async backfillThreadEntries(options = {}) {
    const limit = options.limit || 100;
    const daysToSync = options.daysToSync || 14;
    const processAll = options.processAll || false;
    const workspaceId = options.workspaceId || 1;
    await this._assertWorkspaceLinked(workspaceId);

    try {
      logger.info(`Starting thread-entry backfill (workspace=${workspaceId}, limit=${limit}, days=${daysToSync})`);
      const client = await this._initializeClient({
        priority: 'low',
        source: 'thread-entry-backfill',
      });
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - daysToSync);

      let totalProcessed = 0;
      let totalHydrated = 0;
      let totalErrors = 0;
      let batchNumber = 1;
      let hasMore = true;

      while (hasMore) {
        const tickets = await prisma.ticket.findMany({
          where: {
            workspaceId,
            origin: TICKET_ORIGIN.FRESHSERVICE, // preheat pulls FS conversations; TP-born threads are authored locally
            createdAt: { gte: cutoffDate },
          },
          select: {
            id: true,
            freshserviceTicketId: true,
            _count: { select: { threadEntries: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: limit,
          skip: (batchNumber - 1) * limit,
        });

        if (tickets.length === 0) {
          hasMore = false;
          break;
        }

        for (const ticket of tickets) {
          totalProcessed++;
          if (ticket._count?.threadEntries > 0 && !options.refreshExisting) {
            continue;
          }

          try {
            const activities = await client.fetchTicketActivities(Number(ticket.freshserviceTicketId));
            if (!activities?.length) continue;
            await this._writeThreadEntries(ticket.id, workspaceId, activities);
            totalHydrated++;
          } catch (error) {
            totalErrors++;
            logger.warn(`Thread-entry backfill failed for ticket ${ticket.freshserviceTicketId}: ${error.message}`);
          }
        }

        if (!processAll || tickets.length < limit) {
          hasMore = false;
        }
        batchNumber++;
      }

      return {
        ticketsProcessed: totalProcessed,
        ticketsHydrated: totalHydrated,
        errors: totalErrors,
        batches: batchNumber - 1,
        daysToSync,
      };
    } catch (error) {
      logger.error('Thread-entry backfill failed:', error);
      throw error;
    }
  }

  /**
   * Sync a specific week with full details
   * This is a comprehensive sync that includes:
   * 1. Fetch all tickets updated/created in the week
   * 2. Fetch activities for all tickets in the week (with parallel processing)
   * 3. Analyze activities for assignment tracking
   * 4. Backfill pickup times for assigned tickets
   *
   * REFACTORED: Now uses core private methods for consistency and maintainability
   *
   * @param {Object} options - Sync options
   * @param {string} options.startDate - Monday of the week (YYYY-MM-DD)
   * @param {string} options.endDate - Sunday of the week (YYYY-MM-DD)
   * @param {number} options.concurrency - Number of parallel API calls (default: 10 for 10x speedup with retry logic)
   * @returns {Promise<Object>} Sync result summary
   */
  async syncWeek({ startDate, endDate, concurrency = 10, workspaceId = 1 }) {
    await this._assertWorkspaceLinked(workspaceId);
    try {
      this.runningWorkspaces.set(workspaceId, Date.now());
      this.progress = {
        currentStep: 'Initializing week sync',
        currentStepNumber: 1,
        totalSteps: 5,
        ticketsToProcess: 0,
        ticketsProcessed: 0,
        percentage: 0,
      };

      logger.info(`Starting week sync: ${startDate} to ${endDate} (concurrency: ${concurrency})`);
      const client = await this._initializeClient({
        priority: 'low',
        source: 'week-sync',
      });
      const wsConfig = await this._getWorkspaceConfig(workspaceId);

      // Convert dates to Date objects
      const start = new Date(startDate + 'T00:00:00Z');
      const end = new Date(endDate + 'T23:59:59Z');

      // Step 1: Fetch tickets from FreshService for this week
      this.progress.currentStep = 'Fetching tickets from FreshService';
      this.progress.currentStepNumber = 1;
      this.progress.percentage = 5; // Show some progress immediately
      logger.info(`Fetching tickets updated/created between ${startDate} and ${endDate}`);

      const filters = {
        updated_since: start.toISOString(),
        include: 'requester,stats',
      };
      if (wsConfig.workspaceId) {
        filters.workspace_id = wsConfig.workspaceId;
      }

      // Fetch tickets with progress callback to update UI in real-time
      const allTickets = await client.fetchTickets(filters, (page, itemCount) => {
        // Update progress with page and item count (updates every 10 pages)
        this.progress.currentStep = `Fetching tickets from FreshService (${itemCount} items, page ${page})`;
        // Progress from 5% to 20% based on estimated 80 pages max
        this.progress.percentage = Math.min(5 + Math.floor((page / 80) * 15), 20);
      });

      // Filter to only include tickets updated within this specific week
      const tickets = allTickets.filter(ticket => {
        const updatedAt = new Date(ticket.updated_at);
        return updatedAt >= start && updatedAt <= end;
      });

      logger.info(`Found ${tickets.length} tickets in this week (filtered from ${allTickets.length} total)`);

      // Update progress with total count
      this.progress.ticketsToProcess = tickets.length;

      // Step 2: Transform tickets and map technician IDs using core method
      this.progress.currentStep = 'Preparing tickets for database';
      this.progress.currentStepNumber = 2;
      this.progress.percentage = 20;
      const preparedTickets = await this._prepareTicketsForDatabase(tickets, workspaceId);

      // Step 3: Upsert tickets using core method
      this.progress.currentStep = 'Saving tickets to database';
      this.progress.currentStepNumber = 3;
      this.progress.percentage = 30;
      const ticketsSynced = await this._upsertTickets(preparedTickets);
      const ticketsSkipped = tickets.length - ticketsSynced;
      // Tickets an earlier sync could not save are outside this run's window by
      // now; fetch them by id and try again.
      await this._retryFailedUpserts(workspaceId);

      // Step 4: Analyze activities using core method
      this.progress.currentStep = `Analyzing ticket activities (0/${tickets.length})`;
      this.progress.currentStepNumber = 4;
      this.progress.percentage = 40;
      this.progress.ticketsProcessed = 0;

      const analysisMap = await this._analyzeTicketActivities(client, tickets, {
        concurrency,
        batchDelay: 3000, // 3s delay per batch (10 concurrent = 3.3 req/sec avg, safer with retry logic)
        onProgress: (processed, total) => {
          this.progress.ticketsProcessed = processed;
          this.progress.currentStep = `Analyzing ticket activities (${processed}/${total})`;
          // Progress from 40% to 90% during analysis (the longest step)
          this.progress.percentage = 40 + Math.floor((processed / total) * 50);
        },
      });

      // Step 5: Update tickets with analysis results using core method
      this.progress.currentStep = 'Finalizing sync and updating database';
      this.progress.currentStepNumber = 5;
      this.progress.percentage = 90;
      await this._updateTicketsWithAnalysis(analysisMap, { workspaceId });

      // Count pickup times backfilled (tickets that had firstAssignedAt set)
      let pickupTimesBackfilled = 0;
      for (const analysis of analysisMap.values()) {
        if (analysis.firstAssignedAt) {
          pickupTimesBackfilled++;
        }
      }

      const summary = {
        ticketsSynced,
        ticketsSkipped,
        activitiesAnalyzed: analysisMap.size,
        pickupTimesBackfilled,
        totalProcessed: tickets.length,
        successRate: tickets.length > 0 ? `${Math.round((ticketsSynced / tickets.length) * 100)}%` : '100%',
        weekRange: `${startDate} to ${endDate}`,
        message: `Synced ${ticketsSynced}/${tickets.length} tickets, analyzed ${analysisMap.size} activities, backfilled ${pickupTimesBackfilled} pickup times`,
      };

      // Mark as complete
      this.progress.currentStep = 'Completed';
      this.progress.percentage = 100;
      this.runningWorkspaces.delete(workspaceId);

      logger.info('Week sync completed', summary);
      return summary;

    } catch (error) {
      this.runningWorkspaces.delete(workspaceId);
      logger.error('Week sync failed:', error);
      throw error;
    }
  }

  /**
   * Historical backfill: fetch and sync tickets for a date range with progress tracking.
   *
   * Designed as the primary workspace onboarding tool. Processes tickets in
   * date-based batches with live SSE feedback, supports resuming after failure,
   * and can optionally skip tickets that already exist in the database.
   *
   * @param {Object} options
   * @param {string} options.startDate - YYYY-MM-DD
   * @param {string} options.endDate   - YYYY-MM-DD
   * @param {number} options.workspaceId
   * @param {boolean} options.skipExisting - Skip tickets already in DB
   * @param {number} options.activityConcurrency - Parallel activity fetches (default 3)
   * @param {Function} options.onProgress - Callback({phase, step, total, processed, pct, detail, batchRange})
   * @returns {Promise<Object>} Summary
   */
  async backfillDateRange(options = {}) {
    const {
      startDate,
      endDate,
      workspaceId = 1,
      skipExisting = true,
      activityConcurrency = 3,
      onProgress = null,
      triggeredByEmail = null,
    } = options;

    await this._assertWorkspaceLinked(workspaceId);

    const backfillKey = `backfill:${workspaceId}`;
    if (this.runningWorkspaces.has(backfillKey)) {
      // Find the existing run row so the caller can attach to it
      const existing = await prisma.backfillRun.findFirst({
        where: { workspaceId, status: 'running' },
        orderBy: { startedAt: 'desc' },
      });
      return { status: 'skipped', reason: 'Backfill already running for this workspace', backfillRunId: existing?.id };
    }

    this.runningWorkspaces.set(backfillKey, Date.now());

    // Create a DB row tracking this run — so the UI can rejoin after navigation
    // and we have a permanent history of all backfills. A failed insert must
    // release the lock (same hole as performFullSync's sync-log insert).
    const runRow = await Promise.resolve().then(() => prisma.backfillRun.create({
      data: {
        workspaceId,
        status: 'running',
        startDate,
        endDate,
        skipExisting,
        activityConcurrency,
        triggeredByEmail,
      },
    })).catch((err) => {
      this.runningWorkspaces.delete(backfillKey);
      throw err;
    });
    const runId = runRow.id;

    // Throttled DB progress writer — coalesce updates to at most 1/sec
    let lastDbWrite = 0;
    let lastEmittedProgress = null;
    const persistProgress = async (data, force = false) => {
      lastEmittedProgress = data;
      const now = Date.now();
      if (!force && now - lastDbWrite < 1000) return;
      lastDbWrite = now;
      try {
        await prisma.backfillRun.update({
          where: { id: runId },
          data: {
            progressPct: Math.max(0, Math.min(100, data.pct ?? 0)),
            progressStep: data.step?.slice(0, 255) || null,
            progressPhase: data.phase || null,
            ticketsTotal: data.total ?? undefined,
            ticketsProcessed: data.processed ?? undefined,
          },
        });
      } catch (e) {
        logger.warn(`Backfill run ${runId} progress persist failed: ${e.message}`);
      }
    };

    // Cancellation check — read from DB, throttled to avoid spamming queries
    let lastCancelCheck = 0;
    let cachedCancelRequested = false;
    const isCancelRequested = async () => {
      const now = Date.now();
      if (now - lastCancelCheck < 1000) return cachedCancelRequested;
      lastCancelCheck = now;
      try {
        const r = await prisma.backfillRun.findUnique({
          where: { id: runId },
          select: { cancelRequested: true },
        });
        cachedCancelRequested = !!r?.cancelRequested;
        return cachedCancelRequested;
      } catch {
        return false;
      }
    };

    const emit = (data) => {
      // Persist + forward to caller's SSE stream
      persistProgress(data).catch(() => {});
      if (onProgress) onProgress(data);
    };
    const startTime = Date.now();

    try {
      const client = await this._initializeClient({
        priority: 'low',
        source: 'historical-backfill',
      });
      const wsConfig = await this._getWorkspaceConfig(workspaceId);

      emit({ phase: 'init', step: 'Initializing backfill', pct: 0, detail: `${startDate} → ${endDate}` });

      // Phase 1: Sync technicians for this workspace
      emit({ phase: 'technicians', step: 'Syncing technicians', pct: 2 });
      const techsSynced = await this.syncTechnicians(workspaceId);
      emit({ phase: 'technicians', step: `Synced ${techsSynced} technicians`, pct: 5 });

      // Phase 2: Fetch all tickets in the date range from FreshService
      emit({ phase: 'fetch', step: 'Fetching tickets from FreshService', pct: 6, detail: `Since ${startDate}` });

      const fetchStart = new Date(startDate + 'T00:00:00Z');
      const fetchEnd = new Date(endDate + 'T23:59:59Z');

      const filters = {
        updated_since: fetchStart.toISOString(),
        include: 'requester,stats',
        // Oldest-first, stopping past the window: a window in 2023 no longer
        // lists every ticket touched since (≈45k in IT) just to keep a month.
        order_by: 'updated_at',
        order_type: 'asc',
        stopWhen: (t) => t?.updated_at && new Date(t.updated_at) > fetchEnd,
      };
      if (wsConfig.workspaceId) {
        filters.workspace_id = wsConfig.workspaceId;
      }

      const allTickets = await client.fetchTickets(filters, (page, itemCount) => {
        emit({ phase: 'fetch', step: `Fetching tickets (page ${page}, ${itemCount} so far)`, pct: Math.min(6 + Math.floor(page * 0.5), 20) });
      });

      // Filter to tickets updated within the target range
      const rangeTickets = allTickets.filter(t => {
        const updated = new Date(t.updated_at);
        return updated >= fetchStart && updated <= fetchEnd;
      });

      const totalTickets = rangeTickets.length;
      emit({ phase: 'fetch', step: `Found ${totalTickets} tickets in range`, pct: 20, total: totalTickets });

      // Collect embedded requester display names from ticket payloads
      for (const fsTicket of rangeTickets) {
        if (fsTicket.requester_id && fsTicket.requester?.name) {
          this._embeddedRequesterNames.set(
            BigInt(fsTicket.requester_id).toString(),
            fsTicket.requester.name,
          );
        }
      }

      if (totalTickets === 0) {
        this.runningWorkspaces.delete(backfillKey);
        // Close the run row too — it used to stay 'running' for ever.
        await prisma.backfillRun.update({
          where: { id: runId },
          data: { status: 'completed', progressPct: 100, progressStep: 'No tickets in range', ticketsTotal: 0, ticketsProcessed: 0, completedAt: new Date() },
        }).catch(() => {});
        return { status: 'completed', ticketsFetched: 0, ticketsSynced: 0, activitiesAnalyzed: 0, skipped: 0, elapsed: `${((Date.now() - startTime) / 1000).toFixed(0)}s` };
      }

      // Phase 3: Transform + map technician IDs
      emit({ phase: 'prepare', step: 'Mapping tickets to technicians', pct: 22 });
      const preparedTickets = await this._prepareTicketsForDatabase(rangeTickets, workspaceId);

      // Phase 4: Skip existing (optional)
      let ticketsToSync = preparedTickets;
      let skippedCount = 0;

      if (skipExisting) {
        emit({ phase: 'dedup', step: 'Checking for existing tickets', pct: 24 });
        const ticketIds = preparedTickets.map(t => t.freshserviceTicketId);
        const existingArr = await ticketRepository.getByFreshserviceIds(ticketIds);
        const existingSet = new Set(existingArr.map(t => t.freshserviceTicketId.toString()));

        ticketsToSync = preparedTickets.filter(t => !existingSet.has(t.freshserviceTicketId.toString()));
        skippedCount = preparedTickets.length - ticketsToSync.length;
        emit({ phase: 'dedup', step: `Skipping ${skippedCount} existing tickets, ${ticketsToSync.length} to sync`, pct: 26 });
      }

      // Phase 5: Upsert tickets in batches
      const batchSize = 50;
      let syncedCount = 0;
      const totalToSync = ticketsToSync.length;

      for (let i = 0; i < totalToSync; i += batchSize) {
        if (await isCancelRequested()) throw new Error('CANCELLED');

        const batch = ticketsToSync.slice(i, i + batchSize);
        const batchNum = Math.floor(i / batchSize) + 1;
        const totalBatches = Math.ceil(totalToSync / batchSize);
        const batchPct = 26 + Math.floor(((i + batch.length) / totalToSync) * 30);

        emit({
          phase: 'upsert',
          step: `Saving batch ${batchNum}/${totalBatches}`,
          pct: batchPct,
          processed: syncedCount,
          total: totalToSync,
          batchRange: `${i + 1}-${Math.min(i + batchSize, totalToSync)}`,
        });

        const batchSynced = await this._upsertTickets(batch);
        syncedCount += batchSynced;
      }

      emit({ phase: 'upsert', step: `Saved ${syncedCount} tickets`, pct: 56, processed: syncedCount, total: totalToSync });

      if (await isCancelRequested()) throw new Error('CANCELLED');

      // Phase 6: Analyze activities for assignment tracking
      emit({ phase: 'activities', step: 'Analyzing ticket activities', pct: 58, processed: 0, total: totalTickets });

      const analysisMap = await this._analyzeTicketActivities(client, rangeTickets, {
        concurrency: activityConcurrency,
        batchDelay: 2000,
        onProgress: async (processed, total) => {
          const actPct = 58 + Math.floor((processed / total) * 34);
          emit({
            phase: 'activities',
            step: `Analyzing activities (${processed}/${total})`,
            pct: actPct,
            processed,
            total,
          });
          // Periodic cancel check during the long activity-analysis phase
          if (processed % 50 === 0 && await isCancelRequested()) {
            throw new Error('CANCELLED');
          }
        },
      });

      if (await isCancelRequested()) throw new Error('CANCELLED');

      // Phase 7: Update tickets with analysis (includes episode reconciliation)
      emit({ phase: 'finalize', step: 'Updating tickets with analysis data', pct: 90 });
      await this._updateTicketsWithAnalysis(analysisMap, { workspaceId });

      if (await isCancelRequested()) throw new Error('CANCELLED');

      // Phase 8: Sync CSAT responses for every closed/resolved ticket in the
      // backfill's date range. We iterate through `rangeTickets` directly so
      // every ticket the user asked about gets checked — rather than using
      // the priority-ordered candidate query, which (correctly for the
      // scheduled sweep) may return a different subset.
      //
      // FS status codes: 4=Resolved, 5=Closed. Only those two states can have
      // CSAT responses. Anything else is skipped.
      let csatSynced = 0;
      let csatChecked = 0;
      try {
        const closedTicketIds = rangeTickets
          .filter((t) => t.status === 4 || t.status === 5)
          .map((t) => Number(t.id));

        emit({
          phase: 'csat',
          step: `Checking CSAT for ${closedTicketIds.length} closed/resolved tickets in range`,
          pct: 92,
          total: closedTicketIds.length,
          processed: 0,
        });

        if (closedTicketIds.length > 0) {
          const csatResult = await csatService.syncMultipleTicketsCSAT(
            client,
            ticketRepository,
            closedTicketIds,
            (cur, total, found) => {
              const pct = 92 + Math.floor((cur / total) * 4); // 92 → 96
              emit({
                phase: 'csat',
                step: `CSAT sync: ${cur}/${total} checked, ${found} responses found`,
                pct,
                processed: cur,
                total,
              });
            },
            isCancelRequested,
          );
          csatSynced = csatResult.csatFound || 0;
          csatChecked = csatResult.total || 0;
        }

        emit({
          phase: 'csat',
          step: `CSAT sync complete — ${csatSynced} found in ${csatChecked} checked`,
          pct: 96,
        });
      } catch (e) {
        logger.warn(`Backfill CSAT phase failed (non-fatal): ${e.message}`);
        emit({ phase: 'csat', step: `CSAT sync failed: ${e.message}`, pct: 96 });
      }

      if (await isCancelRequested()) throw new Error('CANCELLED');

      // Phase 9: Sync requesters
      emit({ phase: 'requesters', step: 'Syncing requester details', pct: 97 });
      await this.syncRequesters();

      const elapsedMs = Date.now() - startTime;
      const elapsed = `${(elapsedMs / 1000).toFixed(0)}s`;
      const summary = {
        status: 'completed',
        backfillRunId: runId,
        ticketsFetched: totalTickets,
        ticketsSynced: syncedCount,
        activitiesAnalyzed: analysisMap.size,
        csatSynced,
        csatChecked,
        skipped: skippedCount,
        dateRange: `${startDate} → ${endDate}`,
        elapsed,
      };

      // Persist final state to DB row
      await prisma.backfillRun.update({
        where: { id: runId },
        data: {
          status: 'completed',
          progressPct: 100,
          progressStep: 'Backfill complete',
          progressPhase: 'done',
          ticketsFetched: totalTickets,
          ticketsSynced: syncedCount,
          activitiesAnalyzed: analysisMap.size,
          skippedCount: skippedCount,
          elapsedMs,
          completedAt: new Date(),
        },
      }).catch((e) => logger.warn(`Failed to persist completed state for run ${runId}: ${e.message}`));

      emit({ phase: 'done', step: 'Backfill complete', pct: 100, detail: summary.elapsed, ...summary });

      this.runningWorkspaces.delete(backfillKey);
      clearReadCache();
      logger.info('Historical backfill completed', summary);

      // Trigger the assignment pipeline for any unassigned tickets in the backfilled range
      this._pollForUnassignedTickets(workspaceId, {
        cutoffOverride: fetchStart,
        maxPerCycleOverride: 50,
      }).catch((err) => {
        logger.warn('Post-backfill pipeline polling failed (non-fatal)', { workspaceId, error: err.message });
      });

      return summary;
    } catch (error) {
      this.runningWorkspaces.delete(backfillKey);
      const elapsedMs = Date.now() - startTime;
      const isCancellation = error.message === 'CANCELLED';

      // Persist final state to DB row
      await prisma.backfillRun.update({
        where: { id: runId },
        data: {
          status: isCancellation ? 'cancelled' : 'failed',
          progressPhase: isCancellation ? 'cancelled' : 'error',
          progressStep: isCancellation ? 'Cancelled by user' : `Failed: ${error.message?.slice(0, 240)}`,
          errorMessage: isCancellation ? null : error.message,
          elapsedMs,
          completedAt: new Date(),
        },
      }).catch((e) => logger.warn(`Failed to persist failure state for run ${runId}: ${e.message}`));

      if (isCancellation) {
        emit({ phase: 'cancelled', step: 'Backfill cancelled by user', pct: lastEmittedProgress?.pct ?? -1, backfillRunId: runId });
        logger.info(`Backfill run ${runId} cancelled by user`);
        return { status: 'cancelled', backfillRunId: runId };
      }

      emit({ phase: 'error', step: `Backfill failed: ${error.message}`, pct: -1, backfillRunId: runId });
      logger.error('Historical backfill failed:', error);
      throw error;
    }
  }

  /**
   * Sync CSAT responses for recently closed tickets
   * @param {number} daysBack - Number of days to look back (default 30)
   * @returns {Promise<Object>} Summary of CSAT sync results
   */
  /**
   * Sync CSAT for recently closed tickets.
   * @param {number} daysBack
   * @param {number|null} workspaceId
   * @param {Object} [options]
   * @param {number} [options.limit=200] - Max tickets to check per call
   * @param {Function} [options.onProgress] - Extra progress callback
   * @param {Function} [options.shouldCancel] - Abort hook
   */
  async syncRecentCSAT(daysBack = 30, workspaceId = null, options = {}) {
    try {
      const { limit = 200, onProgress = null, shouldCancel = null, minRecheckHours = 24 } = options;
      const client = await this._initializeClient({
        priority: 'low',
        source: 'csat-sync',
      });
      return await csatService.syncRecentCSAT(
        client,
        ticketRepository,
        daysBack,
        (current, total, found) => {
          this.progress.currentStep = `Syncing CSAT responses (${current}/${total}, found ${found})`;
          onProgress?.(current, total, found);
        },
        workspaceId,
        { limit, shouldCancel, minRecheckHours },
      );
    } catch (error) {
      logger.error('Error syncing recent CSAT:', error);
      throw error;
    }
  }

  /**
   * Post-sync polling: find unassigned tickets that haven't been processed
   * by the assignment pipeline and trigger it for them.
   *
   * Outage recovery: if the gap since the last successful sync exceeds the
   * normal cycle (i.e. the API was down or sync was paused), automatically
   * widen the lookback window to cover the gap and increase the per-cycle
   * limit so we catch up quickly. Without this, tickets that arrive during
   * downtime never get pipeline runs because they're already older than 24h
   * by the time sync resumes.
   *
   * @param {number} workspaceId
   * @param {Object} [opts]
   * @param {Date|null} [opts.prevSyncCompletedAt] - When the previous successful sync finished
   * @param {Date|null} [opts.cutoffOverride] - Force a specific lookback cutoff (used by weekly sync)
   * @param {number|null} [opts.maxPerCycleOverride] - Force a specific per-cycle limit
   */
  async _pollForUnassignedTickets(workspaceId, opts = {}) {
    const config = await assignmentRepository.getConfig(workspaceId);
    if (!config?.isEnabled || !config?.pollForUnassigned) {
      return { skipped: true, reason: 'assignment_polling_disabled', candidates: 0, triggered: 0 };
    }

    const NORMAL_LOOKBACK_HOURS = 24;
    const OUTAGE_THRESHOLD_MS = 30 * 60 * 1000; // 30 min between syncs counts as an outage
    const MAX_RECOVERY_LOOKBACK_DAYS = 7;       // never look further back than this
    const RECOVERY_MAX_PER_CYCLE = 50;          // boost catch-up rate during recovery

    let cutoff;
    let maxPerCycle = opts.maxPerCycleOverride ?? (config.pollMaxPerCycle || 5);
    let mode = 'normal';

    if (opts.cutoffOverride instanceof Date) {
      cutoff = opts.cutoffOverride;
      mode = 'forced';
    } else if (opts.prevSyncCompletedAt) {
      const gapMs = Date.now() - new Date(opts.prevSyncCompletedAt).getTime();
      if (gapMs > OUTAGE_THRESHOLD_MS) {
        // Recovery mode: cover the gap (plus a small buffer) but cap the lookback.
        const lookbackMs = Math.min(
          gapMs + 60 * 60 * 1000,
          MAX_RECOVERY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
        );
        cutoff = new Date(Date.now() - lookbackMs);
        maxPerCycle = Math.max(maxPerCycle, RECOVERY_MAX_PER_CYCLE);
        mode = 'recovery';
        logger.warn('Sync gap detected — entering pipeline recovery mode', {
          workspaceId,
          gapMinutes: Math.round(gapMs / 60000),
          lookbackHours: Math.round(lookbackMs / 3600000),
          maxPerCycle,
        });
      }
    }

    if (!cutoff) {
      cutoff = new Date(Date.now() - NORMAL_LOOKBACK_HOURS * 60 * 60 * 1000);
    }

    const { default: prisma } = await import('./prisma.js');
    const where = {
      workspaceId,
      origin: TICKET_ORIGIN.FRESHSERVICE, // FS-driven sweep; TP-born tickets get pipeline runs via their own trigger
      assignedTechId: null,
      isNoise: false,
    };
    if (Array.isArray(opts.ticketIdsOverride) && opts.ticketIdsOverride.length > 0) {
      where.id = { in: opts.ticketIdsOverride };
    } else {
      where.createdAt = { gte: cutoff };
    }

    const candidateTickets = await prisma.ticket.findMany({
      where,
      select: {
        id: true,
        freshserviceTicketId: true,
        subject: true,
        pipelineRuns: {
          select: { id: true, status: true, decision: true, createdAt: true, syncStatus: true, syncError: true, assignedTechId: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' },
      take: Math.max(maxPerCycle * 3, maxPerCycle),
    });

    const unassignedTickets = candidateTickets
      .filter((ticket) => shouldTriggerAssignmentForLatestRun(ticket.pipelineRuns?.[0] || null))
      .slice(0, maxPerCycle)
      .map(({ pipelineRuns: _pipelineRuns, ...ticket }) => ticket);

    if (unassignedTickets.length === 0) {
      return { skipped: false, mode, candidates: candidateTickets.length, triggered: 0 };
    }

    logger.info('Assignment polling found unassigned tickets', {
      workspaceId,
      count: unassignedTickets.length,
      mode,
      cutoff: cutoff.toISOString(),
    });

    const waitForCompletion = opts.waitForCompletion !== false;
    const triggerSource = opts.triggerSourceOverride || 'poll';
    const pipelinePromises = [];
    let triggered = 0;

    for (const ticket of unassignedTickets) {
      const run = assignmentPipelineService.runPipeline(ticket.id, workspaceId, triggerSource)
        .catch((err) => {
          logger.warn('Assignment polling: pipeline failed for ticket', {
            ticketId: ticket.id,
            error: err.message,
          });
          return { skipped: true, reason: 'pipeline_failed', error: err.message };
        });
      triggered++;
      if (waitForCompletion) {
        await run;
      } else {
        pipelinePromises.push(run);
      }
    }

    if (!waitForCompletion && opts.settleAfterMs) {
      await Promise.race([
        Promise.allSettled(pipelinePromises),
        new Promise((resolve) => setTimeout(resolve, opts.settleAfterMs)),
      ]);
    }

    return {
      skipped: false,
      mode,
      async: !waitForCompletion,
      candidates: candidateTickets.length,
      triggered,
      triggerSource,
      ticketIds: unassignedTickets.map(t => t.id),
    };
  }

  /**
   * Assigned/self-picked tickets should not be auto-rerouted, but they still
   * need Ticket Pulse taxonomy. This starts classification-only runs for
   * recent assigned tickets that have not received internal categories yet.
   */
  /**
   * Classification sweep: open tickets with no Ticket Pulse category get a
   * classification-only pipeline run; then (QA 10-22 #1) tickets that arrived
   * or were closed before the sweep reached them get the light, Ticket
   * Pulse-only reclassification (never a FreshService write, never a full run
   * on a closed ticket).
   */
  async _classifyAssignedTicketsMissingCategories(workspaceId, opts = {}) {
    const result = await this._classifyOpenTicketsMissingCategories(workspaceId, opts);
    if (result?.skipped && result.reason === 'assignment_pipeline_disabled') return result;
    const closed = await this._classifyClosedTicketsMissingCategories(workspaceId, opts).catch((err) => {
      logger.warn('Closed-ticket classification sweep failed', { workspaceId, error: err.message });
      return null;
    });
    return closed ? { ...result, closed } : result;
  }

  async _classifyClosedTicketsMissingCategories(workspaceId, opts = {}) {
    const { default: reclassification, classifyClosedWorkspaceIds } = await import('./ticketReclassificationService.js');
    if (!classifyClosedWorkspaceIds().has(Number(workspaceId))) return null;
    if (!this._closedClassifyTried) this._closedClassifyTried = new Map();
    const tried = this._closedClassifyTried;
    const now = Date.now();
    for (const [id, at] of tried) if (now - at > 7 * 86400e3) tried.delete(id);
    const gapMs = opts.prevSyncCompletedAt ? now - new Date(opts.prevSyncCompletedAt).getTime() : 0;
    const lookbackMs = Math.min(Math.max(48 * 3600e3, gapMs + 3600e3), 7 * 86400e3);
    const cutoff = opts.cutoffOverride instanceof Date ? opts.cutoffOverride : new Date(now - lookbackMs);
    const rows = await prisma.ticket.findMany({
      where: {
        workspaceId,
        internalCategoryId: null,
        isNoise: false,
        status: { in: ['Closed', 'Resolved'] },
        createdAt: { gte: cutoff },
        triageMode: { not: 'trusted' },
      },
      select: { id: true },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    const ids = (rows || []).map((r) => r.id).filter((id) => !tried.has(id)).slice(0, 10);
    if (!ids.length) return null;
    for (const id of ids) tried.set(id, now);
    const run = await reclassification.run(workspaceId, {
      apply: true,
      ticketIds: ids,
      days: 8,
      limit: ids.length,
      onlyNeedsReview: false,
      unclassifiedOnly: true,
      actorEmail: 'Ticket Pulse (closed-ticket sweep)',
    }, { allowNonCanonical: true });
    logger.info('Closed tickets without a category classified', { workspaceId, runId: run?.id, scanned: run?.scanned, classified: run?.classified, failed: run?.failed });
    return { runId: run?.id || null, scanned: run?.scanned || 0, classified: run?.classified || 0, failed: run?.failed || 0 };
  }

  async _classifyOpenTicketsMissingCategories(workspaceId, opts = {}) {
    const config = await assignmentRepository.getConfig(workspaceId);
    if (!config?.isEnabled) {
      return { skipped: true, reason: 'assignment_pipeline_disabled', candidates: 0, triggered: 0 };
    }

    const NORMAL_LOOKBACK_HOURS = 24;
    const OUTAGE_THRESHOLD_MS = 30 * 60 * 1000;
    const MAX_RECOVERY_LOOKBACK_DAYS = 7;
    const RECOVERY_MAX_PER_CYCLE = 25;

    let cutoff;
    let maxPerCycle = opts.maxPerCycleOverride ?? (config.pollMaxPerCycle || 5);
    let mode = 'normal';

    if (opts.cutoffOverride instanceof Date) {
      cutoff = opts.cutoffOverride;
      mode = 'forced';
    } else if (opts.prevSyncCompletedAt) {
      const gapMs = Date.now() - new Date(opts.prevSyncCompletedAt).getTime();
      if (gapMs > OUTAGE_THRESHOLD_MS) {
        const lookbackMs = Math.min(
          gapMs + 60 * 60 * 1000,
          MAX_RECOVERY_LOOKBACK_DAYS * 24 * 60 * 60 * 1000,
        );
        cutoff = new Date(Date.now() - lookbackMs);
        maxPerCycle = Math.max(maxPerCycle, RECOVERY_MAX_PER_CYCLE);
        mode = 'recovery';
      }
    }

    if (!cutoff) {
      cutoff = new Date(Date.now() - NORMAL_LOOKBACK_HOURS * 60 * 60 * 1000);
    }

    const TERMINAL_STATUSES = ['Closed', 'Resolved', 'closed', 'resolved', 'Deleted', 'Spam', '4', '5'];
    const where = {
      workspaceId,
      origin: TICKET_ORIGIN.FRESHSERVICE, // FS-driven sweep; TP-born tickets classify via their own trigger
      assignedTechId: { not: null },
      internalCategoryId: null,
      isNoise: false,
      status: { notIn: TERMINAL_STATUSES },
    };
    if (Array.isArray(opts.ticketIdsOverride) && opts.ticketIdsOverride.length > 0) {
      where.id = { in: opts.ticketIdsOverride };
    } else {
      where.createdAt = { gte: cutoff };
    }

    const candidateTickets = await prisma.ticket.findMany({
      where,
      select: {
        id: true,
        freshserviceTicketId: true,
        subject: true,
        assignedTechId: true,
        pipelineRuns: {
          select: { id: true, status: true, decision: true, createdAt: true },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' },
      take: Math.max(maxPerCycle * 3, maxPerCycle),
    });

    const ticketsToClassify = candidateTickets
      .filter((ticket) => shouldTriggerClassificationForLatestRun(ticket.pipelineRuns?.[0] || null))
      .slice(0, maxPerCycle)
      .map(({ pipelineRuns: _pipelineRuns, ...ticket }) => ticket);

    if (ticketsToClassify.length === 0) {
      return { skipped: false, mode, candidates: candidateTickets.length, triggered: 0 };
    }

    logger.info('Classification-only polling found assigned tickets missing categories', {
      workspaceId,
      count: ticketsToClassify.length,
      mode,
      cutoff: cutoff.toISOString(),
    });

    const waitForCompletion = opts.waitForCompletion !== false;
    const pipelinePromises = [];
    let triggered = 0;

    for (const ticket of ticketsToClassify) {
      const run = assignmentPipelineService.runPipeline(ticket.id, workspaceId, 'classification_only')
        .catch((err) => {
          logger.warn('Classification-only polling: pipeline failed for ticket', {
            ticketId: ticket.id,
            error: err.message,
          });
          return { skipped: true, reason: 'pipeline_failed', error: err.message };
        });
      triggered++;
      if (waitForCompletion) {
        await run;
      } else {
        pipelinePromises.push(run);
      }
    }

    if (!waitForCompletion && opts.settleAfterMs) {
      await Promise.race([
        Promise.allSettled(pipelinePromises),
        new Promise((resolve) => setTimeout(resolve, opts.settleAfterMs)),
      ]);
    }

    return {
      skipped: false,
      mode,
      async: !waitForCompletion,
      candidates: candidateTickets.length,
      triggered,
      ticketIds: ticketsToClassify.map(t => t.id),
    };
  }

  /**
   * Recover orphaned syncs — runs whose decision was finalized
   * (auto_assigned / classified_only / noise_dismissed) but whose FreshService write never
   * completed (syncStatus is null or 'pending'). This happens when the
   * Node.js process restarts between the decisionAt-set DB update and the
   * fire-and-forget freshServiceActionService.execute() call dispatched
   * from _executeRun.
   *
   * Without recovery, our DB shows the run as "completed / auto_assigned"
   * but the ticket stays unassigned in FS forever — confusing for admins
   * and breaks auto-assign reliability.
   *
   * Runs as part of every sync cycle. Conservative threshold (5 min)
   * avoids racing in-flight syncs that are just slow.
   */
  async _recoverOrphanedSyncs(workspaceId) {
    // FreshService switched off: there is no FreshService write to retry.
    if (await isFreshServiceOff(workspaceId)) return;
    const orphans = await assignmentRepository.findOrphanedSyncRuns({
      workspaceId,
      olderThanMinutes: 5,
    });
    if (orphans.length === 0) return;
    await fsGate(workspaceId, 'writeback'); // Shadow: counted

    logger.info('Orphan sync recovery: found stuck runs to retry', {
      workspaceId,
      count: orphans.length,
      runIds: orphans.map((r) => r.id),
    });

    const cfg = await assignmentRepository.getConfig(workspaceId);
    const dryRun = cfg?.dryRunMode ?? true;

    for (const orphan of orphans) {
      try {
        await freshServiceActionService.execute(orphan.id, workspaceId, dryRun);
        logger.info('Orphan sync recovery: re-executed FS sync', { runId: orphan.id, decision: orphan.decision });
      } catch (err) {
        logger.warn('Orphan sync recovery: retry failed', { runId: orphan.id, error: err.message });
      }
    }
  }

  /**
   * On-demand reconcile for a SINGLE FS-born ticket — used when a user opens a
   * ticket so a just-deleted/spammed FreshService ticket flips to its terminal
   * status immediately, instead of waiting for the batched background sweep.
   * Best-effort: any FS/client error leaves the ticket untouched.
   *
   * @returns {Promise<{changed: boolean, status?: string}>}
   */
  async reconcileSingleTicket(ticketId, workspaceId) {
    const { default: prisma } = await import('./prisma.js');
    const TERMINAL_STATUSES = ['Closed', 'Resolved', 'closed', 'resolved', 'Deleted', 'Spam', '4', '5'];

    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      select: { id: true, origin: true, freshserviceTicketId: true, status: true, priority: true, resolvedAt: true, createdAt: true, freshserviceUpdatedAt: true, updatedAt: true, mirrorState: true },
    });
    if (!ticket || !ticket.freshserviceTicketId) {
      return { changed: false };
    }
    // Adopted from FreshService (FreshService exit A3): its FS id is a
    // tombstone, never a live copy to read or pull back from.
    if (ticket.mirrorState === 'adopted') return { changed: false, skipped: 'adopted' };
    // TP-born tickets already in a terminal state have nothing left to heal.
    // FS-born tickets ALWAYS fetch FS truth on open (FR 08-07 #13) — a plain
    // status flip (Open→Resolved) or even an FS-side reopen must show
    // immediately, not wait for the batched background sweep.
    if (ticket.origin === TICKET_ORIGIN.TICKETPULSE && TERMINAL_STATUSES.includes(String(ticket.status))) {
      return { changed: false };
    }
    // FreshService switched off for this workspace: nothing to heal from.
    if (!(await fsGate(workspaceId, 'reconcile'))) return { changed: false, skipped: 'freshservice_off' };

    let client;
    try {
      client = await this._initializeClient({ priority: 'low', source: 'ticket-open-reconcile' });
    } catch {
      return { changed: false };
    }

    let fsTicket;
    try {
      fsTicket = await client.fetchTicketSafe(Number(ticket.freshserviceTicketId));
    } catch {
      return { changed: false };
    }
    if (fsTicket === FORBIDDEN_TICKET) return { changed: false };

    // TP-born mirrored tickets: pull a FreshService-side CLOSURE back so the two
    // sides don't diverge (the reported "TP shows Open, FS shows Resolved" case).
    // Only terminal transitions (Resolved/Closed) are mirrored back — TP remains
    // the source of truth for the ticket's existence and its open lifecycle, so a
    // deleted/absent FS mirror never removes the TP original.
    if (ticket.origin === TICKET_ORIGIN.TICKETPULSE) {
      if (!fsTicket || fsTicket.deleted === true || fsTicket.spam === true) return { changed: false };
      const fsStatus = Number(fsTicket.status);
      const fsTerminal = fsStatus === 4 ? 'Resolved' : fsStatus === 5 ? 'Closed' : null;
      if (!fsTerminal) return { changed: false };
      // QA 09-15 #5 (TP-1526): Power Apps reopened the ticket, the mirror push
      // sat 2 min in a busy FS queue, and this pull-back — seeing the FS copy
      // still Closed — re-closed the ticket 21 s after the reopen. FS's
      // terminal status is only truth when FS is the NEWER side: never while
      // TP still has an outbound mirror job in flight, and never when TP's
      // own change is more recent than the FS copy.
      const inFlight = await Promise.resolve().then(() => prisma.mirrorJob.count({
        where: { ticketId: ticket.id, status: { in: ['pending', 'processing'] } },
      })).catch(() => 0);
      const fsUpdatedAt = fsTicket.updated_at ? new Date(fsTicket.updated_at) : null;
      const tpNewer = fsUpdatedAt && ticket.updatedAt && ticket.updatedAt > fsUpdatedAt;
      if (inFlight > 0 || tpNewer) {
        logger.info(`FS→TP mirror-back skipped for TP ticket ${ticket.id} (FS #${ticket.freshserviceTicketId}): ${inFlight > 0 ? `${inFlight} mirror job(s) still in flight` : 'Ticket Pulse change is newer than the FreshService copy'}`);
        return { changed: false, skipped: inFlight > 0 ? 'mirror_in_flight' : 'tp_newer' };
      }
      const now = new Date();
      const patch = { status: fsTerminal, updatedAt: now };
      if (!ticket.resolvedAt) {
        patch.resolvedAt = now;
        patch.resolutionTimeSeconds = Math.max(0, Math.round((now.getTime() - new Date(ticket.createdAt).getTime()) / 1000));
        // Who resolved it: somebody, in FreshService. Without this the read
        // shape said nothing at all (TP-1504, 14 Sep 2026).
        patch.resolvedByKind = 'freshservice';
      }
      if (fsTerminal === 'Closed') patch.closedAt = now;
      // Full rows on both sides of the write: the lifecycle emitter diffs them.
      const lifecycleInclude = { assignedTech: true, requester: true };
      const beforeRow = await Promise.resolve()
        .then(() => prisma.ticket.findUnique({ where: { id: ticket.id }, include: lifecycleInclude }))
        .catch(() => null);
      const afterRow = await prisma.ticket.update({ where: { id: ticket.id }, data: patch, include: lifecycleInclude });
      await ticketActivityRepository.create({
        ticketId: ticket.id,
        activityType: 'status_changed',
        performedBy: 'FreshService',
        performedAt: now,
        details: {
          oldStatus: ticket.status,
          newStatus: fsTerminal,
          note: `Mirrored back from FreshService — the ticket was ${fsTerminal.toLowerCase()} there.`,
          ...this._fsActorDetails(null, 'freshservice_sync'),
        },
      });
      await prisma.assignmentPipelineRun.updateMany({
        where: { ticketId: ticket.id, status: 'queued' },
        data: { status: 'skipped_stale' },
      }).catch(() => {});
      logger.info(`FS→TP mirror-back: TP ticket ${ticket.id} (FS #${ticket.freshserviceTicketId}) → ${fsTerminal}`);
      await this._broadcastReconcile(workspaceId, ticket, fsTerminal);
      // A close is a close wherever it was clicked. This path wrote the row and
      // a history line and told nobody: no ticket.status_changed webhook, no
      // workflow run. Simorgh's TP-1504 closed on 14 Sep and only its reconciler
      // noticed. Mirror-driven assignments already emit; closes do now too.
      if (beforeRow && afterRow) {
        await ticketLifecycleNotificationService.emitTicketLifecycleNotifications({
          existingTicket: beforeRow,
          upsertedTicket: afterRow,
          source: 'freshservice_mirror_back',
          allowNotificationWorkflows: true,
          actorKind: 'freshservice',
        }).catch((err) => {
          logger.warn('Mirror-back lifecycle notification dispatch failed (non-fatal)', { ticketId: ticket.id, error: err.message });
        });
      }
      return { changed: true, status: fsTerminal };
    }

    const isGone = fsTicket === null;
    const isSoftDeleted = fsTicket?.deleted === true;
    const isSpam = fsTicket?.spam === true;
    if (!isGone && !isSoftDeleted && !isSpam) {
      // The ticket is alive in FreshService — the detail we just fetched is
      // ground truth, so heal ALL the plain drift on open (FR 08-07 #13):
      //  - status (Open→Resolved, Pending→Open, even a reopen of Closed…)
      //  - priority
      //  - assignee (QA 07-09: a mid-cycle race can leave TP's assignee stale
      //    — the FS responder was set within the same second the sync wrote
      //    pre-assignment data — #232260/Andrii)
      // Previously only the assignee healed here; plain status transitions
      // waited for the batched sweep, so an open ticket could show a stale
      // status for up to an hour.
      try {
        const current = await prisma.ticket.findUnique({
          where: { id: ticket.id },
          select: { assignedTechId: true, status: true, priority: true, resolvedAt: true, closedAt: true, createdAt: true, handedOverTo: true },
        });
        if (!current) return { changed: false };
        const now = new Date();
        const patch = {};

        // Status
        const fsStatusName = getStatusString(Number(fsTicket.status), { workspaceId, fsWorkspaceId: fsTicket.workspace_id ?? null });
        let statusChanged = fsStatusName !== current.status;
        // RO-5: don't revert a status Ticket Pulse just wrote to FS while FS's
        // updated_at still predates that write.
        if (statusChanged && await this._statusWritebackHold({ id: ticket.id, status: current.status }, fsTicket.updated_at)) {
          statusChanged = false;
        }
        if (statusChanged) {
          patch.status = fsStatusName;
          patch.updatedAt = now;
          if ((fsStatusName === 'Resolved' || fsStatusName === 'Closed') && !current.resolvedAt) {
            patch.resolvedAt = fsTicket.stats?.resolved_at ? new Date(fsTicket.stats.resolved_at) : now;
            patch.resolutionTimeSeconds = Math.max(0, Math.round((patch.resolvedAt.getTime() - new Date(current.createdAt).getTime()) / 1000));
            // Analysis-grade mirror (Sep 2026): hydrate the FS conversation
            // thread the moment a ticket first resolves. On-open hydration
            // never fires for tickets nobody views in TP, which made fast
            // FS-side closers look "silent" in every thread-based measurement.
            // Fire-and-forget on the low-priority lane; dynamic import avoids
            // a sync↔ticket service cycle.
            // 24 Sep 2026: through the thread-pull queue (no 60-entry cap,
            // re-queued on a busy FreshService queue instead of a silent debug).
            import('./fsThreadPullService.js')
              .then((m) => m.default.enqueue(ticket.id, workspaceId, 'resolved', { delayMs: 30 * 1000 }))
              .catch((err) => logger.warn(`resolution thread pull not queued for ticket ${ticket.id}: ${err.message}`));
          }
          if (fsStatusName === 'Closed' && !current.closedAt) {
            patch.closedAt = fsTicket.stats?.closed_at ? new Date(fsTicket.stats.closed_at) : now;
          }
          // Reopened in FreshService: no longer resolved by anyone (an
          // Auto-help close included — Auto-help P1 audit).
          if (!TERMINAL_STATUSES.includes(fsStatusName) && TERMINAL_STATUSES.includes(String(current.status))) {
            patch.resolvedByKind = null;
          }
          // Reopened in FreshService after a hand-over: the team's ticket again (DS hand-over, Nov 2026).
          Object.assign(patch, handOverClearedOnReopen(current, {
            fromBase: terminalBaseByName(current.status), toBase: terminalBaseByName(fsStatusName), toStatus: fsStatusName,
          }));
        }

        // Priority
        const fsPriority = getPriorityNumber(Number(fsTicket.priority));
        const priorityChanged = Number.isFinite(Number(fsTicket.priority)) && fsPriority !== current.priority;
        if (priorityChanged) patch.priority = fsPriority;

        // Assignee
        const fsResponder = fsTicket.responder_id ? BigInt(fsTicket.responder_id) : null;
        let targetTechId = null;
        let targetTechName = null;
        let mappable = true;
        if (fsResponder) {
          const tech = await prisma.technician.findFirst({
            where: { freshserviceId: fsResponder, workspaceId },
            select: { id: true, name: true },
          });
          if (tech) { targetTechId = tech.id; targetTechName = tech.name; } else mappable = false;
        }
        const assigneeChanged = mappable && (current.assignedTechId ?? null) !== targetTechId;
        if (assigneeChanged) patch.assignedTechId = targetTechId;

        if (Object.keys(patch).length === 0) return { changed: false };

        const updated = await prisma.ticket.update({ where: { id: ticket.id }, data: patch });
        if (priorityChanged) {
          // QA 11-23 item 2: every priority change leaves a history row.
          await recordPriorityChange({
            ticketId: ticket.id,
            from: current.priority,
            to: fsPriority,
            source: 'sync',
            note: 'Priority reconciled from FreshService on open.',
          });
        }
        if (statusChanged) {
          // Name the human when the cached FS feed knows them; otherwise this
          // is a reconcile row ("FreshService", kind=reconcile).
          const fsActor = await this._resolveFsActor(ticket.id, null, {
            kind: 'status', since: ticket.freshserviceUpdatedAt || null, statusName: fsStatusName,
          });
          await ticketActivityRepository.create({
            ticketId: ticket.id,
            activityType: 'status_changed',
            performedBy: fsActorLabel(fsActor?.name),
            performedAt: now,
            details: {
              oldStatus: current.status,
              newStatus: fsStatusName,
              note: `Status reconciled from FreshService on open: ${current.status} → ${fsStatusName}`,
              ...this._fsActorDetails(fsActor, fsActor ? 'freshservice_sync' : 'reconcile'),
            },
          });
          // Re-opened counter (QA 09-25 #1): this writer bypasses the
          // lifecycle service. Never throws.
          await import('./ticketReopenService.js')
            .then(({ default: svc }) => svc.observeStatusTransition({
              ticketId: ticket.id, workspaceId, from: current.status, to: fsStatusName, at: now,
            }))
            .catch(() => {});
          if (TERMINAL_STATUSES.includes(fsStatusName)) {
            await prisma.assignmentPipelineRun.updateMany({
              where: { ticketId: ticket.id, status: 'queued' },
              data: { status: 'skipped_stale' },
            }).catch(() => {});
          }
        }
        if (assigneeChanged) {
          const fsAssignActor = await this._resolveFsActor(ticket.id, null, {
            kind: 'assignment', since: ticket.freshserviceUpdatedAt || null,
          });
          await ticketActivityRepository.create({
            ticketId: ticket.id,
            activityType: targetTechId ? 'assigned' : 'status_changed',
            performedBy: fsActorLabel(fsAssignActor?.name),
            performedAt: now,
            details: {
              fromTechId: current.assignedTechId ?? null,
              toTechId: targetTechId,
              note: targetTechId
                ? `Assignee reconciled from FreshService on open: ${targetTechName}`
                : 'FreshService shows this ticket unassigned — cleared the stale local assignee',
              ...this._fsActorDetails(fsAssignActor, fsAssignActor ? 'freshservice_sync' : 'reconcile'),
            },
          });
        }
        // MEGA 11-14 Part B: this writer bypasses the lifecycle service too, so
        // settle any AI suggestion the new owner / close has made moot.
        await this._settleReviewQueue(current, updated);
        // 20 Nov 2026: and a close seen here ends the ticket's open approvals.
        if (statusChanged) await this._closeApprovalsOnClose(current, updated);
        logger.info(`On-open reconcile: ticket ${ticket.id} healed from FS`, {
          workspaceId,
          status: statusChanged ? `${current.status} → ${fsStatusName}` : undefined,
          priority: priorityChanged ? `${current.priority} → ${fsPriority}` : undefined,
          assignee: assigneeChanged ? (targetTechName || 'unassigned') : undefined,
        });
        await this._broadcastTicketChange(workspaceId, updated);
        return {
          changed: true,
          ...(statusChanged ? { status: fsStatusName } : {}),
          ...(assigneeChanged ? { assignee: targetTechName } : {}),
        };
      } catch (err) {
        logger.debug(`On-open reconcile failed (non-fatal): ${err.message}`);
      }
      return { changed: false };
    }

    const newStatus = isSpam ? 'Spam' : 'Deleted';
    // FS-born tickets now reconcile on EVERY open (no terminal early-return),
    // so an already-Deleted/Spam row must not re-log the transition each time.
    if (String(ticket.status) === newStatus) return { changed: false };
    const reason = isGone
      ? 'Ticket no longer exists in FreshService (hard deleted / 404)'
      : isSoftDeleted
        ? 'Ticket was trashed/soft-deleted in FreshService (deleted=true)'
        : 'Ticket was marked as spam in FreshService (spam=true)';

    await prisma.ticket.update({
      where: { id: ticket.id },
      data: { status: newStatus, updatedAt: new Date() },
    });
    // TU-3d: one row per flip — a Spam/Deleted row that keeps getting
    // re-observed must not re-log the same transition every open.
    if (!(await this._recentDuplicateStatusChange(ticket.id, newStatus, reason))) {
      await ticketActivityRepository.create({
        ticketId: ticket.id,
        activityType: 'status_changed',
        performedBy: 'FreshService',
        performedAt: new Date(),
        details: { oldStatus: ticket.status, newStatus, note: reason, ...this._fsActorDetails(null, 'reconcile') },
      });
    }
    await prisma.assignmentPipelineRun.updateMany({
      where: { ticketId: ticket.id, status: 'queued' },
      data: { status: 'skipped_stale' },
    });
    await this._settleReviewQueue(ticket, { ...ticket, status: newStatus });
    logger.info(`On-open reconcile: ticket ${ticket.id} (FS #${ticket.freshserviceTicketId}) → ${newStatus}`);
    await this._broadcastReconcile(workspaceId, ticket, newStatus);
    return { changed: true, status: newStatus };
  }

  /**
   * Notify open viewers when a background reconcile flipped a ticket's status,
   * so the (debounced) SSE refetch reflects it — this is what lets the ticket
   * page load instantly without blocking on the FreshService round-trip.
   */
  /**
   * MEGA 11-14 Part B: settle open AI review suggestions on a ticket whose
   * owner or status a reconcile just changed (writers that bypass the
   * lifecycle service). Never throws.
   */
  async _settleReviewQueue(before, after) {
    try {
      const { default: settle } = await import('./reviewQueueSettleService.js');
      await settle.settleOnChange(before, after, { source: 'freshservice' });
    } catch (err) {
      logger.debug?.(`Review settle skipped on reconcile (non-fatal): ${err.message}`);
    }
  }

  /**
   * 20 Nov 2026: a ticket a reconcile just closed ends its open approvals
   * ("not needed any more", quietly). Writers that bypass the lifecycle
   * service only. Never throws.
   */
  async _closeApprovalsOnClose(before, after) {
    try {
      const { closeApprovalsAfterStatusChange } = await import('./approvalTicketCloseService.js');
      await closeApprovalsAfterStatusChange(before, after, { source: 'freshservice_reconcile' });
    } catch (err) {
      logger.debug?.(`Approval close skipped on reconcile (non-fatal): ${err.message}`);
    }
  }

  async _broadcastReconcile(workspaceId, ticket, status) {
    await this._broadcastTicketChange(workspaceId, { ...ticket, status });
  }

  /**
   * Workspace-scoped SSE 'ticket-change' for a synced FS-side delta (FR 08-07
   * #13). Same shape as the reconcile broadcast (action:'sync') plus the fields
   * the queue needs to update a row in place. Never throws — a dead SSE layer
   * must not fail an ingest.
   */
  async _broadcastTicketChange(workspaceId, ticket) {
    try {
      const mgr = await getSSEManager();
      mgr?.broadcast?.('ticket-change', {
        action: 'sync',
        workspaceId,
        ticketId: ticket.id,
        origin: ticket.origin,
        status: ticket.status,
        assignedTechId: ticket.assignedTechId ?? null,
        updatedAt: ticket.updatedAt || null,
      }, workspaceId);
    } catch { /* non-fatal */ }
  }

  /**
   * Post-sync reconciliation: verify non-terminal tickets still exist and are
   * active in FreshService. The list API silently excludes deleted and spam
   * tickets, so tickets trashed/spammed after initial sync become stale.
   *
   * Checks a batch of 200 tickets per cycle (sorted by updatedAt ASC so the
   * stalest tickets are verified first) with a 250ms inter-call delay to stay
   * under the 160 req/min API rate limit. fetchTicketSafe retries on 429.
   * Tickets confirmed OK get their updatedAt touched so they rotate to the
   * back of the queue.
   */
  async _reconcileTicketStatuses(workspaceId) {
    // FreshService switched off (FreshService exit A1): the deleted-ticket check
    // NEVER runs — a FreshService "not found" must never mark tickets Deleted.
    if (!(await fsGate(workspaceId, 'deleted_check'))) return;
    const { default: prisma } = await import('./prisma.js');
    const TERMINAL_STATUSES = ['Closed', 'Resolved', 'closed', 'resolved', 'Deleted', 'Spam', '4', '5'];
    const BATCH_SIZE = 200;

    const ticketsToCheck = await prisma.ticket.findMany({
      where: {
        workspaceId,
        // Deletion/spam reconciliation mirrors FS state onto FS-born rows only —
        // pruning a TP-born ticket's mirror copy must not delete the original.
        origin: TICKET_ORIGIN.FRESHSERVICE,
        status: { notIn: TERMINAL_STATUSES },
        // 25 Sep 2026 (Vahid): each open ticket at most once an hour (15 min
        // since 3 Oct 2026). This
        // check re-read every open ticket every few minutes — 60–78 of the
        // old 110 calls a minute — only to catch deletions and silent
        // reassignments, which the 5-minute sync cannot see.
        OR: [
          { lastReconciledAt: null },
          { lastReconciledAt: { lt: new Date(Date.now() - RECONCILE_RECHECK_MS) } },
        ],
      },
      select: { id: true, freshserviceTicketId: true, subject: true, status: true, assignedTechId: true },
      // Dedicated cursor (TU-3e): never-reconciled rows first, then the stalest
      // check. updatedAt used to double as the cursor, which meant every
      // verified ticket got a meaningless updated_at bump each sweep.
      orderBy: [{ lastReconciledAt: { sort: 'asc', nulls: 'first' } }, { id: 'asc' }],
      take: BATCH_SIZE,
    });

    if (ticketsToCheck.length === 0) return;

    let client;
    try {
      client = await this._initializeClient({
        priority: 'low',
        source: 'ticket-status-reconciliation',
      });
    } catch {
      return;
    }

    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    let deletedCount = 0;
    let spamCount = 0;
    let verifiedCount = 0;
    let forbiddenCount = 0;
    let yielded = false;
    for (const ticket of ticketsToCheck) {
      if (reconcileShouldYield(client.limiter?.getStats?.())) { yielded = true; break; }
      try {
        await reconcileSlot(sleep);
        // A batch takes minutes: stop the moment the workspace is switched off (cached read).
        if (await isFreshServiceOff(workspaceId)) break;
        const fsTicket = await client.fetchTicketSafe(Number(ticket.freshserviceTicketId));

        // 403 from FS — ticket exists but this API key can't see it (e.g.
        // moved to a workspace we're not authorized for). Don't mark as
        // Deleted; just bump updatedAt so it rotates to the back of the
        // reconciliation queue and we don't burn the FS budget on it
        // every 5 minutes.
        if (fsTicket === FORBIDDEN_TICKET) {
          await this._touchReconciled(ticket.id);
          forbiddenCount++;
          continue;
        }

        const isGone = fsTicket === null;
        const isSoftDeleted = fsTicket?.deleted === true;
        const isSpam = fsTicket?.spam === true;

        if (isGone || isSoftDeleted || isSpam) {
          let newStatus;
          let reason;
          if (isGone) {
            newStatus = 'Deleted';
            reason = 'Ticket no longer exists in FreshService (hard deleted / 404)';
          } else if (isSoftDeleted) {
            newStatus = 'Deleted';
            reason = 'Ticket was trashed/soft-deleted in FreshService (deleted=true)';
          } else {
            newStatus = 'Spam';
            reason = 'Ticket was marked as spam in FreshService (spam=true)';
          }

          // Only while the row is still FS-born (data-safety review, 25 Nov): a
          // ticket adopted while this batch waited (origin now 'ticketpulse')
          // is never marked Deleted by a late check. No match = skip quietly.
          try {
            await prisma.ticket.update({
              where: { id: ticket.id, origin: TICKET_ORIGIN.FRESHSERVICE },
              data: { status: newStatus, lastReconciledAt: new Date() },
            });
          } catch (err) {
            if (err?.code === 'P2025') {
              logger.info(`Reconciliation: ticket ${ticket.id} is no longer FreshService-born (adopted); not marked ${newStatus}`);
              continue;
            }
            throw err;
          }
          // TU-3d: skip the audit row when the previous sweep already logged
          // exactly this transition (the 956-identical-rows case).
          if (!(await this._recentDuplicateStatusChange(ticket.id, newStatus, reason))) {
            await ticketActivityRepository.create({
              ticketId: ticket.id,
              activityType: 'status_changed',
              performedBy: 'FreshService',
              performedAt: new Date(),
              details: {
                oldStatus: ticket.status,
                newStatus,
                note: reason,
                ...this._fsActorDetails(null, 'reconcile'),
              },
            });
          }

          // Clear queued assignment work for tickets that FreshService has
          // already removed/terminalized. Without this, a hard-deleted ticket
          // can sit in the business-hours queue until a user manually prunes.
          await prisma.assignmentPipelineRun.updateMany({
            where: {
              ticketId: ticket.id,
              status: 'queued',
            },
            data: {
              status: 'skipped_stale',
              errorMessage: reason,
            },
          });

          // Supersede any completed pending-review runs for this ticket.
          await prisma.assignmentPipelineRun.updateMany({
            where: {
              ticketId: ticket.id,
              status: 'completed',
              decision: 'pending_review',
            },
            data: {
              status: 'superseded',
              errorMessage: reason,
            },
          });

          if (isSpam) spamCount++;
          else deletedCount++;

          logger.info('Reconciliation: marked ticket as ' + newStatus, {
            ticketId: ticket.id,
            fsId: Number(ticket.freshserviceTicketId),
            subject: ticket.subject,
            reason: isGone ? 'hard_delete_404' : isSoftDeleted ? 'soft_delete_flag' : 'spam_flag',
          });
        } else {
          // Ticket still active — also sync responder drift. The 5-min
          // incremental sync filters by FS updated_since, so a ticket
          // assigned externally days ago (that hasn't received any other
          // update) never gets re-processed. Reconciliation is the only
          // path that touches these stale tickets, so it has to do more
          // than bump updatedAt — it has to repair assignedTechId drift
          // and auto-resolve any stuck pending pipeline runs.
          const fsResponderId = fsTicket.responder_id || null;
          let newAssignedTechId = null;
          if (fsResponderId) {
            const resolved = await this._resolveResponderTech(fsResponderId, workspaceId, client);
            if (resolved) {
              newAssignedTechId = resolved.techId;
            }
          }

          if ((ticket.assignedTechId ?? null) !== newAssignedTechId) {
            await prisma.ticket.update({
              where: { id: ticket.id },
              data: { assignedTechId: newAssignedTechId, lastReconciledAt: new Date() },
            });
            await this._settleReviewQueue(ticket, { ...ticket, assignedTechId: newAssignedTechId });
          } else {
            // Verified, nothing drifted: advance the cursor WITHOUT bumping
            // updated_at (raw SQL sidesteps Prisma's @updatedAt).
            await this._touchReconciled(ticket.id);
          }

          // MEGA 11-14 Part B: a pending_review run on a ticket that now has
          // an owner is settled ('settled_elsewhere') above. The "Decided >
          // Manually in FreshService" sub-tab still lists it (it reads
          // settled runs with an owner), so the AI's pick and the real
          // owner stay side by side.

          verifiedCount++;
        }
      } catch (err) {
        logger.warn('Reconciliation: error checking ticket in FreshService', {
          ticketId: ticket.id,
          fsId: Number(ticket.freshserviceTicketId),
          error: err.message,
        });
      }
    }

    if (deletedCount > 0 || spamCount > 0 || verifiedCount > 0 || forbiddenCount > 0) {
      logger.info('Ticket reconciliation complete', {
        workspaceId,
        checked: ticketsToCheck.length,
        deleted: deletedCount,
        spam: spamCount,
        verified: verifiedCount,
        forbidden: forbiddenCount,
        ...(yielded ? { yieldedToPeople: true } : {}),
      });
    }
  }
  /**
   * Backfill assignment episodes for historical tickets.
   * Fetches activities from FreshService and populates ticket_assignment_episodes.
   * @param {Object} options
   * @param {number} options.daysToSync - How many days of history to backfill (default 180)
   * @param {number} options.limit - Max tickets per batch (default 100)
   * @param {boolean} options.processAll - Process all batches until complete
   * @param {number} options.concurrency - Parallel FS API calls (default 3)
   * @param {number} options.workspaceId
   * @param {Function} options.onProgress - SSE progress callback
   */
  async backfillEpisodes(options = {}) {
    const daysToSync = options.daysToSync || 180;
    const limit = options.limit || 100;
    const processAll = options.processAll !== false;
    const concurrency = options.concurrency || 3;
    const wsId = options.workspaceId || 1;
    const onProgress = options.onProgress || null;
    await this._assertWorkspaceLinked(wsId);

    try {
      logger.info(`Starting episode backfill (days=${daysToSync}, limit=${limit}, concurrency=${concurrency})`);
      const client = await this._initializeClient({
        priority: 'low',
        source: 'episode-backfill',
      });

      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - daysToSync);

      // Build tech name→id map
      const allTechs = await technicianRepository.getAll(wsId, { lite: true });
      const techNameMap = new Map();
      for (const t of allTechs) {
        techNameMap.set(t.name, t.id);
        if (t.email) techNameMap.set(t.email, t.id);
      }

      let totalProcessed = 0;
      let totalEpisodesCreated = 0;
      let totalErrors = 0;
      let batchNumber = 0;
      let hasMore = true;

      while (hasMore) {
        batchNumber++;

        // Fetch tickets that need episode backfill:
        // 1. Have been updated since cutoff
        // 2. Have at least one assignment in their history (assignedTechId not null OR firstAssignedAt exists)
        // 3. Don't yet have episodes (or have fewer episodes than expected)
        const tickets = await prisma.ticket.findMany({
          where: {
            workspaceId: wsId,
            origin: TICKET_ORIGIN.FRESHSERVICE, // hydrates episodes from FS activities; TP-born episodes are written locally
            createdAt: { gte: cutoffDate },
            OR: [
              { assignedTechId: { not: null } },
              { firstAssignedAt: { not: null } },
            ],
          },
          select: {
            id: true,
            freshserviceTicketId: true,
            _count: { select: { assignmentEpisodes: true } },
          },
          take: limit,
          skip: (batchNumber - 1) * limit,
          orderBy: { createdAt: 'desc' },
        });

        if (tickets.length === 0) {
          hasMore = false;
          break;
        }

        logger.info(`Episode backfill batch ${batchNumber}: ${tickets.length} tickets`);
        if (onProgress) onProgress({ batch: batchNumber, ticketCount: tickets.length, totalProcessed });

        for (const ticket of tickets) {
          try {
            const fsTicketId = Number(ticket.freshserviceTicketId);
            const activities = await client.fetchTicketActivities(fsTicketId);
            if (!activities || activities.length === 0) {
              totalProcessed++;
              continue;
            }

            const analysis = analyzeTicketActivities(activities);
            await this._writeThreadEntries(ticket.id, wsId, activities);

            if (analysis.episodes && analysis.episodes.length > 0) {
              await this._reconcileEpisodes(ticket.id, wsId, analysis, techNameMap);
              totalEpisodesCreated += analysis.episodes.length;
            }

            if (analysis.events && analysis.events.length > 0) {
              await this._writeEventActivities(ticket.id, analysis.events);
            }

            // Update ticket-level fields
            await prisma.ticket.update({
              where: { id: ticket.id },
              data: {
                isSelfPicked: analysis.currentIsSelfPicked,
                rejectionCount: analysis.rejectionCount || 0,
                assignedBy: analysis.assignedBy || null,
                firstAssignedAt: analysis.firstAssignedAt || undefined,
              },
            });

            totalProcessed++;
            // Rate limiting is handled centrally by FreshServiceClient.limiter
          } catch (error) {
            totalErrors++;
            logger.error(`Episode backfill failed for ticket ${ticket.freshserviceTicketId}:`, error);
          }
        }

        if (!processAll || tickets.length < limit) {
          hasMore = false;
        }
      }

      const summary = {
        ticketsProcessed: totalProcessed,
        episodesCreated: totalEpisodesCreated,
        errors: totalErrors,
        batches: batchNumber,
        daysToSync,
      };

      logger.info('Episode backfill complete', summary);
      return summary;
    } catch (error) {
      logger.error('Episode backfill failed:', error);
      throw error;
    }
  }
}

export default new SyncService();
