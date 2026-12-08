import cron from 'node-cron';
import { clampFastSyncInterval, fastSyncCronExpression, fullSyncCronExpression } from '../utils/fastSyncCron.js';
import syncService from './syncService.js';
import vtService from './vacationTrackerService.js';
import vtRepo from './vacationTrackerRepository.js';
import calendarLeaveService from './calendarLeaveService.js';
import syncLogRepository from './syncLogRepository.js';
import workspaceRepository from './workspaceRepository.js';
import assignmentRepository from './assignmentRepository.js';
import assignmentDailyReviewService from './assignmentDailyReviewService.js';
import logger from '../utils/logger.js';
import { isFreshServiceUnlinked } from '../utils/workspaceFsBinding.js';
import { isFreshServiceOff, onModeChange } from './fsModeService.js';
import { AVAILABILITY_VT_IMPORT_CRON, scheduledVtImportEnabled } from './availability/vtImportPolicy.js';
import { isVacationTrackerRetired, logRetiredOnce } from './availability/vtRetirement.js';

/**
 * Multi-workspace scheduled sync service.
 * Manages one cron job per active workspace, each with its own interval.
 */


// VT catch-up (4 Oct 2026): check every 5 min; run when the last sync is over 70 min old.
export const VT_CATCHUP_CHECK_MS = 5 * 60 * 1000;
export const VT_STALE_MS = 70 * 60 * 1000;
// Integration sandboxes are never embedded (same list as
// ticketEmbeddingService.EMBEDDING_SANDBOX_WORKSPACES; kept local so this
// module does not load the OpenAI client at import).
const EMBEDDING_SANDBOX_WORKSPACES = [6, 7, 8, 9];

class ScheduledSyncService {
  constructor() {
    this.cronJobs = new Map();
    this.vtCronJobs = new Map();
    this.vtRunning = new Set();
    this.calendarLeaveCronJobs = new Map();
    this.assignmentFastSyncCronJobs = new Map();
    this.assignmentFastSyncInProgress = new Set();
    this.embeddingBackfillCronJobs = new Map();
    // FreshService exit A1: the daily review for workspaces with no FreshService
    // sync (switched off, or never connected). Today it rides the FS sync cron.
    this.dailyReviewCronJobs = new Map();
    this._started = false;
  }

  /**
   * Start sync schedules for all active workspaces.
   */
  async start() {
    try {
      this.stopAll();

      const workspaces = await workspaceRepository.getAllActive();
      if (workspaces.length === 0) {
        logger.warn('No active workspaces found, skipping scheduled sync');
        return false;
      }

      for (const ws of workspaces) {
        // A crash or deploy mid-run leaves sync_logs rows at 'started' for
        // ever (50 of them by 14 Sep, oldest 1 Aug). Close them at boot the
        // way the watchdog does when it breaks a stale lock.
        await syncLogRepository.failStaleStarted(ws.id).catch(() => {});
        await this.startForWorkspace(ws);
        await this.startAssignmentFastSyncForWorkspace(ws);
        await this.startVTSyncForWorkspace(ws);
        await this.startCalendarLeaveSyncForWorkspace(ws);
        this.startEmbeddingBackfillForWorkspace(ws);
      }

      // The legacy assignment-pipeline mailbox poller (emailPollingService,
      // assignment_configs.monitored_mailbox) is retired (MB-1f): inbound
      // mail is owned by mailboxIngestService (Settings → Ticket Mailboxes),
      // booted from app.js. Nothing to start here.

      this.startHolidayAutoload();
      this.startAvailabilityVtImport();
      this.startGraphSubscriptionMaintenance();
      this.startMailboxHoldDigest();
      this.startNoiseCloseDigest();
      this.startUrgentResponseDigest();
      this.startPersonalKeyExpirySweep();
      this.startAttachmentNamingCatchUp();
      this.startMailboxSafetyNet();
      this.startRequesterEntraNightly();
      this.startSyncLogCleanup();

      this._started = true;
      logger.info(`Scheduled sync started for ${workspaces.length} workspace(s)`);
      return true;
    } catch (error) {
      logger.error('Failed to start scheduled sync:', error);
      return false;
    }
  }

  /**
   * Start a cron job for a single workspace.
   */
  async startForWorkspace(workspace) {
    const wsId = workspace.id;
    const wsName = workspace.name;

    // QA 11-24 #4: a Ticket Pulse-only workspace (no FreshService link) has
    // nothing to sync. Scheduling it would pull from the global FreshService
    // account with no workspace filter. FreshService exit A1: the same for a
    // workspace switched off. Either way its daily review keeps its own
    // schedule, on the cadence the sync would have had.
    // Every await happens BEFORE the stop below (data-safety review, 25 Nov):
    // from stop to set the code is synchronous, so two overlapping restarts
    // can never both stop, then both schedule, and orphan a cron.
    const unlinked = isFreshServiceUnlinked(workspace);
    const noSync = unlinked || await isFreshServiceOff(workspace);

    this.stopForWorkspace(wsId);

    let intervalMinutes = workspace.syncIntervalMinutes || 5;
    if (intervalMinutes < 1 || intervalMinutes > 60) {
      logger.warn(`Invalid sync interval ${intervalMinutes}m for workspace ${wsName}, defaulting to 5m`);
      intervalMinutes = 5;
    }

    // Staggered per workspace (22 Sep 2026): see fullSyncCronExpression.
    const cronExpression = fullSyncCronExpression(intervalMinutes, wsId);

    if (noSync) {
      logger.info(`Workspace "${wsName}" (id=${wsId}) ${unlinked ? 'has no FreshService link' : 'has FreshService switched off'}; FreshService sync not scheduled (daily review keeps its own schedule)`);
      this.startDailyReviewForWorkspace(workspace, cronExpression);
      return;
    }

    logger.info(`Starting scheduled sync for workspace "${wsName}" (id=${wsId}) every ${intervalMinutes}m (cron "${cronExpression}")`);

    const tz = workspace.defaultTimezone || 'America/Vancouver';

    const job = cron.schedule(
      cronExpression,
      async () => {
        try {
          logger.info(`Scheduled sync triggered for workspace "${wsName}"`);
          // A deploy restart mid-run leaves the previous row at 'started';
          // the boot-time sweep only catches rows older than its threshold.
          await syncLogRepository.failStaleStarted(wsId).catch(() => {});
          await syncService.performFullSync({ workspaceId: wsId });
        } catch (error) {
          logger.error(`Scheduled sync failed for workspace "${wsName}":`, error);
        }

        // NOTE: business-hours-queued assignment runs are drained by the
        // independent assignmentPipelineService queue-drain worker (started in
        // app.js), not here — so draining no longer depends on the FS sync tick.

        try {
          const reviewResult = await assignmentDailyReviewService.maybeRunScheduledReview(workspace);
          if (reviewResult.triggered) {
            logger.info(`[${wsName}] Scheduled daily review triggered`);
          }
        } catch (error) {
          logger.error(`[${wsName}] Scheduled daily review check failed:`, error);
        }
      },
      {
        scheduled: true,
        timezone: tz,
      },
    );

    this.cronJobs.set(wsId, { job, workspaceName: wsName });

    setImmediate(async () => {
      try {
        const lastSync = await syncLogRepository.getLatestSuccessful(wsId);
        if (lastSync?.completedAt) {
          const gapMs = Date.now() - new Date(lastSync.completedAt).getTime();
          const gapHours = (gapMs / 3600000).toFixed(1);

          if (gapMs > 3600000) {
            const gapDays = Math.ceil(gapMs / 86400000);
            const daysToSync = Math.min(gapDays + 7, 90);
            logger.warn(`[${wsName}] Sync gap: ${gapHours}h. Running catch-up full sync (${daysToSync} days)`);
            await syncService.performFullSync({ workspaceId: wsId, fullSync: true, daysToSync });
          } else {
            const gapMinutes = Math.round(gapMs / 60000);
            logger.info(`[${wsName}] Last sync was ${gapMinutes}m ago. Running normal incremental sync`);
            await syncService.performFullSync({ workspaceId: wsId });
          }
        } else {
          logger.info(`[${wsName}] No previous sync found. Running initial full sync`);
          await syncService.performFullSync({ workspaceId: wsId, fullSync: true, daysToSync: 30 });
        }

        try {
          const reviewResult = await assignmentDailyReviewService.maybeRunScheduledReview(workspace);
          if (reviewResult.triggered) {
            logger.info(`[${wsName}] Scheduled daily review triggered after initial sync`);
          }
        } catch (error) {
          logger.error(`[${wsName}] Initial daily review check failed:`, error);
        }
      } catch (error) {
        logger.error(`[${wsName}] Initial sync failed:`, error);
      }
    });
  }

  /**
   * The daily review for a workspace with no FreshService sync (FreshService
   * exit A1: switched off or never connected). For a synced workspace the
   * review rides the sync cron above, so this never runs for one of those —
   * startForWorkspace only calls it on the no-sync branch, and stopForWorkspace
   * clears it before either branch starts. Checks on the cadence the sync
   * would have had, plus once now (the boot catch-up's review check).
   */
  startDailyReviewForWorkspace(workspace, cronExpression) {
    const wsId = workspace.id;
    const wsName = workspace.name;
    this.stopDailyReviewForWorkspace(wsId);
    const check = async (why) => {
      try {
        const reviewResult = await assignmentDailyReviewService.maybeRunScheduledReview(workspace);
        if (reviewResult?.triggered) logger.info(`[${wsName}] Scheduled daily review triggered (${why}, no FreshService sync)`);
      } catch (error) {
        logger.error(`[${wsName}] Scheduled daily review check failed:`, error);
      }
    };
    const job = cron.schedule(cronExpression, () => check('schedule'), {
      scheduled: true,
      timezone: workspace.defaultTimezone || 'America/Vancouver',
    });
    this.dailyReviewCronJobs.set(wsId, { job, workspaceName: wsName });
    setImmediate(() => { check('start'); });
  }

  stopDailyReviewForWorkspace(wsId) {
    const entry = this.dailyReviewCronJobs.get(wsId);
    if (entry) {
      entry.job.stop();
      this.dailyReviewCronJobs.delete(wsId);
    }
  }

  async startVTSyncForWorkspace(workspace) {
    const wsId = workspace.id;
    const wsName = workspace.name;

    // Read before the stop: stop → schedule stays synchronous (no orphaned job).
    const config = await vtRepo.getConfig(wsId);
    const retired = await isVacationTrackerRetired();
    this.stopVTSyncForWorkspace(wsId);
    if (!config?.apiKey || !config?.syncEnabled) {
      return;
    }
    // Retired (26 Nov 2026): no hourly job, no catch-up watchdog.
    if (retired) {
      logRetiredOnce('the hourly sync schedule');
      return;
    }

    logger.info(`Starting VT sync for workspace "${wsName}" (id=${wsId}) every 60m`);

    const job = cron.schedule(
      '0 * * * *',
      () => this.runVTSync(wsId, wsName, 'scheduled'),
      {
        scheduled: true,
        timezone: workspace.defaultTimezone || 'America/Vancouver',
      },
    );

    // 4 Oct 2026: the top-of-hour cron silently skipped two slots (01:00 and
    // 15:00 UTC, no restart, no error). Every 5 minutes, a sync older than 70
    // minutes is run as a catch-up, so a missed slot costs minutes, not hours.
    const watchdog = setInterval(() => {
      this.vtCatchUp(wsId, wsName).catch((err) => logger.warn(`VT catch-up check failed for workspace "${wsName}": ${err.message}`));
    }, VT_CATCHUP_CHECK_MS);
    watchdog.unref?.();

    this.vtCronJobs.set(wsId, { job, watchdog, workspaceName: wsName });
  }

  /** Run a catch-up VT sync when the last successful one is older than VT_STALE_MS. */
  async vtCatchUp(wsId, wsName, now = Date.now()) {
    const config = await vtRepo.getConfig(wsId);
    if (!config?.apiKey || !config?.syncEnabled) return false;
    // Retired since this job started: stop the hourly job and this watchdog.
    if (await isVacationTrackerRetired()) {
      logRetiredOnce('the hourly sync catch-up');
      this.stopVTSyncForWorkspace(wsId);
      return false;
    }
    const last = config.lastSyncAt ? new Date(config.lastSyncAt).getTime() : 0;
    if (now - last < VT_STALE_MS) return false;
    logger.warn(`VT sync for workspace "${wsName}" is ${last ? Math.round((now - last) / 60000) : '∞'} min old; running a catch-up`);
    await this.runVTSync(wsId, wsName, 'catch-up');
    return true;
  }

  /** One VT sync (+ the Availability copy). Never two at once per workspace. */
  async runVTSync(wsId, wsName, trigger = 'scheduled') {
    if (this.vtRunning.has(wsId)) return { skipped: true };
    this.vtRunning.add(wsId);
    let logEntry = null;
    try {
      // Retired while the job was already scheduled: no sync, no sync-log row, no write-back sweep.
      if (await isVacationTrackerRetired()) {
        logRetiredOnce('the hourly sync');
        return { skipped: 'retired' };
      }
      logEntry = await syncLogRepository.createLog({
        syncType: 'vacation-tracker',
        status: 'started',
        workspaceId: wsId,
      });
      logger.info(`${trigger === 'catch-up' ? 'Catch-up' : 'Scheduled'} VT sync triggered for workspace "${wsName}"`);
      const result = await vtService.fullSync(wsId);
      await syncLogRepository.completeLog(logEntry.id, {
        ticketsSynced: result.leaveDaysCreated || 0,
        techniciansSynced: result.leavesProcessed || 0,
      });
      logger.info(`Scheduled VT sync completed for workspace "${wsName}": ${result.leaveDaysCreated} leave-days`);
      // The Vacation Tracker → Availability copy no longer runs here (QA 11-09
      // #1): it has its own 15-minute job (startAvailabilityVtImport), so it
      // neither waits for this hourly sync nor depends on it succeeding.
      // The other direction stays hourly: approved requests still owed to
      // Vacation Tracker. Never fails the VT sync.
      try {
        const { default: vtWriteBack } = await import('./availability/vtWriteBack.js');
        await vtWriteBack.sweep();
      } catch (avErr) {
        logger.warn(`Availability: Vacation Tracker write-back sweep failed for workspace "${wsName}" (non-fatal): ${avErr.message}`);
      }
      return result;
    } catch (error) {
      logger.error(`Scheduled VT sync failed for workspace "${wsName}":`, error);
      if (logEntry) await syncLogRepository.failLog(logEntry.id, error.message).catch(() => {});
      return { error: error.message };
    } finally {
      this.vtRunning.delete(wsId);
    }
  }

  async startAssignmentFastSyncForWorkspace(workspace) {
    const wsId = workspace.id;
    const wsName = workspace.name;
    const tz = workspace.defaultTimezone || 'America/Vancouver';
    const secondOffset = (wsId * 13) % 60;
    // v3.8.91: per-workspace cadence (Settings → Workspaces). 1 = every minute
    // (the historical behaviour); N = every N minutes, N in 1..30.
    const every = clampFastSyncInterval(workspace.fastSyncIntervalMinutes);

    // QA 11-24 #4: the fast lane reads FreshService; nothing to read here.
    // FreshService exit A1: nor for a workspace switched off. The mode is read
    // BEFORE the stop, so stop → schedule has no await in between.
    const unlinked = isFreshServiceUnlinked(workspace);
    const off = !unlinked && await isFreshServiceOff(workspace);

    this.stopAssignmentFastSyncForWorkspace(wsId);

    if (unlinked) return;
    if (off) {
      logger.info(`Workspace "${wsName}" (id=${wsId}) has FreshService switched off; assignment fast sync not scheduled`);
      return;
    }

    logger.info(`Starting assignment fast sync for workspace "${wsName}" (id=${wsId}) every ${every}m at :${secondOffset.toString().padStart(2, '0')}`);

    const job = cron.schedule(
      fastSyncCronExpression(every, secondOffset),
      async () => {
        if (this.assignmentFastSyncInProgress.has(wsId)) {
          logger.debug(`[${wsName}] Assignment fast sync already in progress, skipping`);
          return;
        }

        this.assignmentFastSyncInProgress.add(wsId);
        try {
          // FR 08-07 #13: the 60s lane no longer requires assignment polling.
          // Status refresh runs for every active workspace so FS-side
          // status/assignee changes land within ~1 min everywhere; assignment
          // polling and classification stay gated by their own config checks
          // inside _pollForUnassignedTickets/_classifyAssignedTickets…
          // (isEnabled + pollForUnassigned), exactly as before.
          // Env kill-switch: FAST_STATUS_REFRESH=false restores the old gate.
          const cfg = await assignmentRepository.getConfig(wsId);
          const assignmentPollingEnabled = Boolean(cfg?.isEnabled && cfg?.pollForUnassigned);
          if (!assignmentPollingEnabled && process.env.FAST_STATUS_REFRESH === 'false') {
            return;
          }

          const result = await syncService.syncAssignmentCandidatesNow(wsId, {
            lookbackMinutes: 30,
            maxTickets: 50,
            maxPipelineRuns: cfg?.pollMaxPerCycle || 5,
          });

          // QA 10-07 #2: unassigns done in Ticket Pulse that the sync never
          // reported get their re-routing run from our own hand-back record.
          if (cfg?.isEnabled) {
            await import('./ticketHandBackService.js')
              .then(({ default: ticketHandBackService }) => ticketHandBackService.sweepUnroutedFsHandBacks(wsId))
              .catch((sweepError) => logger.warn(`[${wsName}] Hand-back sweep failed: ${sweepError.message}`));
          }

          if (result.polling?.triggered || result.ticketsSynced > 0) {
            logger.info(`[${wsName}] Assignment fast sync completed`, {
              ticketsFetched: result.ticketsFetched,
              ticketsSynced: result.ticketsSynced,
              candidates: result.polling?.candidates || 0,
              triggered: result.polling?.triggered || 0,
            });
          }
        } catch (error) {
          logger.error(`[${wsName}] Assignment fast sync failed:`, error);
        } finally {
          this.assignmentFastSyncInProgress.delete(wsId);
        }
      },
      {
        scheduled: true,
        timezone: tz,
      },
    );

    this.assignmentFastSyncCronJobs.set(wsId, { job, workspaceName: wsName });
  }

  async startCalendarLeaveSyncForWorkspace(workspace) {
    const wsId = workspace.id;
    const wsName = workspace.name;

    // Read before the stop: stop → schedule stays synchronous (no orphaned job).
    const config = await calendarLeaveService.getConfig(wsId);
    this.stopCalendarLeaveSyncForWorkspace(wsId);
    if (!config?.syncEnabled || !config?.graphGroupId) {
      return;
    }

    logger.info(`Starting shared calendar leave sync for workspace "${wsName}" (id=${wsId}) every 60m`);

    const job = cron.schedule(
      '15 * * * *',
      async () => {
        const logEntry = await syncLogRepository.createLog({
          syncType: 'calendar-leave',
          status: 'started',
          workspaceId: wsId,
        });
        try {
          logger.info(`Scheduled shared calendar leave sync triggered for workspace "${wsName}"`);
          const result = await calendarLeaveService.sync(wsId, { useLlm: true });
          await syncLogRepository.completeLog(logEntry.id, {
            ticketsSynced: result.leaveDaysCreated || 0,
            techniciansSynced: result.eventsProcessed || 0,
          });
          logger.info(`Scheduled shared calendar leave sync completed for workspace "${wsName}": ${result.leaveDaysCreated} leave-days`);
        } catch (error) {
          logger.error(`Scheduled shared calendar leave sync failed for workspace "${wsName}":`, error);
          await syncLogRepository.failLog(logEntry.id, error.message);
        }
      },
      {
        scheduled: true,
        timezone: workspace.defaultTimezone || config.timezone || 'America/Vancouver',
      },
    );

    this.calendarLeaveCronJobs.set(wsId, { job, workspaceName: wsName });
  }

  stopVTSyncForWorkspace(wsId) {
    const entry = this.vtCronJobs.get(wsId);
    if (entry) {
      logger.info(`Stopping VT sync for workspace "${entry.workspaceName}"`);
      entry.job.stop();
      if (entry.watchdog) clearInterval(entry.watchdog);
      this.vtCronJobs.delete(wsId);
    }
  }

  stopCalendarLeaveSyncForWorkspace(wsId) {
    const entry = this.calendarLeaveCronJobs.get(wsId);
    if (entry) {
      logger.info(`Stopping shared calendar leave sync for workspace "${entry.workspaceName}"`);
      entry.job.stop();
      this.calendarLeaveCronJobs.delete(wsId);
    }
  }

  /**
   * Nightly similar-tickets embedding backfill (gap plan 2 P5.2): sweeps
   * recent tickets that never got an embedding (created before the feature,
   * or whose fire-and-forget upsert was lost). Quiet no-op without an
   * OpenAI key.
   */
  startEmbeddingBackfillForWorkspace(workspace) {
    const wsId = workspace.id;
    this.stopEmbeddingBackfillForWorkspace(wsId);
    // Semantic search (8 Dec 2026): integration sandboxes are never embedded.
    if (EMBEDDING_SANDBOX_WORKSPACES.includes(Number(wsId))) return;
    const tz = workspace.defaultTimezone || 'America/Vancouver';
    const job = cron.schedule('30 3 * * *', async () => {
      try {
        const { default: ticketEmbeddingService } = await import('./ticketEmbeddingService.js');
        const result = await ticketEmbeddingService.backfillWorkspace(wsId);
        if (result.embedded > 0) {
          logger.info(`[${workspace.name}] Nightly embedding backfill: ${result.embedded}/${result.scanned}`);
        }
      } catch (error) {
        logger.error(`[${workspace.name}] Embedding backfill failed:`, error);
      }
    }, { scheduled: true, timezone: tz });
    // Every 10 minutes: new tickets from every intake path (FreshService sync,
    // webhook, mailbox, API) and edited text get their embedding, so "Similar
    // meaning" finds today's tickets. Explicit minute list (node-cron's stepped
    // ranges are unreliable). One run at a time per workspace.
    let refreshing = false;
    const recentJob = cron.schedule('4,14,24,34,44,54 * * * *', async () => {
      if (refreshing) return;
      refreshing = true;
      try {
        const { default: ticketEmbeddingService } = await import('./ticketEmbeddingService.js');
        await ticketEmbeddingService.refreshRecent(wsId);
      } catch (error) {
        logger.error(`[${workspace.name}] Embedding refresh failed:`, error);
      } finally {
        refreshing = false;
      }
    }, { scheduled: true, timezone: tz });
    this.embeddingBackfillCronJobs.set(wsId, { job, recentJob, workspaceName: workspace.name });
  }

  stopEmbeddingBackfillForWorkspace(wsId) {
    const entry = this.embeddingBackfillCronJobs.get(wsId);
    if (entry) {
      entry.job.stop();
      entry.recentJob?.stop();
      this.embeddingBackfillCronJobs.delete(wsId);
    }
  }

  /**
   * Yearly holiday auto-load (Phase HD4): Jan 1, 04:00 Pacific — ensures the
   * new current year AND the next one have their Canadian floating holidays
   * for every workspace with business hours, so SLA math never silently
   * treats Labour Day as a working day. One global job (not per workspace);
   * the boot-time backfill in app.js covers a server that was down on Jan 1.
   * Kill switch: HOLIDAY_AUTOLOAD=false (honored inside the service).
   */
  startHolidayAutoload() {
    this.stopHolidayAutoload();
    this.holidayAutoloadJob = cron.schedule('0 4 1 1 *', async () => {
      try {
        const { default: holidayAutoloadService } = await import('./holidayAutoloadService.js');
        await holidayAutoloadService.ensureHolidaysLoaded({ reason: 'yearly-cron' });
      } catch (error) {
        logger.error('Yearly holiday auto-load failed:', error);
      }
    }, { scheduled: true, timezone: 'America/Vancouver' });
  }

  stopHolidayAutoload() {
    if (this.holidayAutoloadJob) {
      this.holidayAutoloadJob.stop();
      this.holidayAutoloadJob = null;
    }
  }

  /**
   * Vacation Tracker → Availability import (QA 11-09 #1): every 15 minutes,
   * off the quarter hours the leave (:00) and calendar (:15) syncs use. One
   * global job: availabilityService.runScheduledVtImport reads every active
   * workspace with a VT key each tick (so a key added later is picked up),
   * one at a time, and never throws. Off outside production unless
   * AVAILABILITY_VT_IMPORT=true; AVAILABILITY_VT_IMPORT=false is the kill
   * switch. Plain minute list: node-cron 3.0.3 mishandles stepped ranges.
   */
  startAvailabilityVtImport() {
    this.stopAvailabilityVtImport();
    if (!scheduledVtImportEnabled()) return;
    this.availabilityVtImportJob = cron.schedule(AVAILABILITY_VT_IMPORT_CRON, () => this.runAvailabilityVtImport(), { scheduled: true, timezone: 'America/Vancouver' });
  }

  async runAvailabilityVtImport() {
    try {
      const { default: availabilityService } = await import('./availability/availabilityService.js');
      return await availabilityService.runScheduledVtImport();
    } catch (error) {
      logger.warn(`Availability: automatic Vacation Tracker import tick failed (non-fatal): ${error.message}`);
      return { error: error.message };
    }
  }

  stopAvailabilityVtImport() {
    if (this.availabilityVtImportJob) {
      this.availabilityVtImportJob.stop();
      this.availabilityVtImportJob = null;
    }
  }

  stopForWorkspace(wsId) {
    const entry = this.cronJobs.get(wsId);
    if (entry) {
      logger.info(`Stopping scheduled sync for workspace "${entry.workspaceName}"`);
      entry.job.stop();
      this.cronJobs.delete(wsId);
    }
    this.stopDailyReviewForWorkspace(wsId);
    this.stopAssignmentFastSyncForWorkspace(wsId);
    this.stopVTSyncForWorkspace(wsId);
    this.stopCalendarLeaveSyncForWorkspace(wsId);
    this.stopEmbeddingBackfillForWorkspace(wsId);
  }

  stopAssignmentFastSyncForWorkspace(wsId) {
    const entry = this.assignmentFastSyncCronJobs.get(wsId);
    if (entry) this.assignmentFastSyncIntervals?.delete?.(wsId);
    if (entry) {
      logger.info(`Stopping assignment fast sync for workspace "${entry.workspaceName}"`);
      entry.job.stop();
      this.assignmentFastSyncCronJobs.delete(wsId);
    }
    this.assignmentFastSyncInProgress.delete(wsId);
  }

  /**
   * Graph mail-subscription maintenance (Mega 08-31 MB-2c): every 30 min
   * renew (< 48 h left), recreate (expired/removed) or bootstrap the delta
   * cursor for each ingest mailbox. The service itself is feature-flagged
   * (GRAPH_NOTIFICATIONS_ENABLED) and no-ops when off; loaded lazily so this
   * module stays light for tests and dev boxes.
   */
  startGraphSubscriptionMaintenance() {
    this.stopGraphSubscriptionMaintenance();
    this.graphSubscriptionJob = cron.schedule('*/30 * * * *', async () => {
      try {
        const { default: graphSubscriptionService } = await import('./graphSubscriptionService.js');
        await graphSubscriptionService.ensureSubscriptions();
      } catch (error) {
        logger.warn(`Graph subscription maintenance tick failed (non-fatal): ${error.message}`);
      }
    }, { scheduled: true });
  }

  stopGraphSubscriptionMaintenance() {
    if (this.graphSubscriptionJob) {
      this.graphSubscriptionJob.stop();
      this.graphSubscriptionJob = null;
    }
  }

  /**
   * Mailbox hold-queue digest (Phase RL, RL-4): every weekday-and-weekend
   * morning at 08:00 Pacific, one email per workspace whose "Unmatched
   * replies" queue is non-empty, to that workspace's admins. Quiet no-op
   * when every queue is empty. Kill switch: MAILBOX_HOLD_DIGEST=false.
   */
  startMailboxHoldDigest() {
    this.stopMailboxHoldDigest();
    if (process.env.MAILBOX_HOLD_DIGEST === 'false') return;
    this.mailboxHoldDigestJob = cron.schedule('0 8 * * *', async () => {
      try {
        const { default: mailboxHoldService } = await import('./mailboxHoldService.js');
        const result = await mailboxHoldService.sendDailyDigests();
        if (result.sent.length) {
          logger.info(`Mailbox hold digest: ${result.sent.length} workspace digest(s) sent`);
        }
      } catch (error) {
        logger.warn(`Mailbox hold digest tick failed (non-fatal): ${error.message}`);
      }
    }, { scheduled: true, timezone: 'America/Vancouver' });
  }

  /**
   * Noise auto-close digest (27 Sep 2026): weekdays at 08:05 Pacific, what the
   * AI closed as noise since the last digest (Monday covers the weekend), to
   * the admins of each workspace that auto-closes noise. Quiet when there is
   * nothing to report. Kill switch: NOISE_CLOSE_DIGEST=false.
   */
  startNoiseCloseDigest() {
    this.stopNoiseCloseDigest();
    if (process.env.NOISE_CLOSE_DIGEST === 'false') return;
    this.noiseCloseDigestJob = cron.schedule('5 8 * * 1,2,3,4,5', async () => {
      try {
        const { default: noiseCloseDigestService } = await import('./noiseCloseDigestService.js');
        const result = await noiseCloseDigestService.sendDigests();
        const sent = result.filter((r) => r.sent);
        if (sent.length) logger.info(`Noise close digest: ${sent.length} workspace digest(s) sent`);
      } catch (error) {
        logger.warn(`Noise close digest tick failed (non-fatal): ${error.message}`);
      }
    }, { scheduled: true, timezone: 'America/Vancouver' });
  }

  stopNoiseCloseDigest() {
    if (this.noiseCloseDigestJob) {
      this.noiseCloseDigestJob.stop();
      this.noiseCloseDigestJob = null;
    }
  }

  /**
   * Urgent response weekly e-mail (plans/URGENT_RESPONSE_PLAN.md): Mondays at
   * 08:10 Pacific, what the Urgent rule did in the last seven days (in Shadow:
   * what it would have done), to the admins of each workspace where it is in
   * Shadow or Live. Quiet when nothing happened. Kill switch:
   * URGENT_RESPONSE_DIGEST=false. Plain cron values only: node-cron 3.0.3
   * mishandles stepped ranges.
   */
  startUrgentResponseDigest() {
    this.stopUrgentResponseDigest();
    if (process.env.URGENT_RESPONSE_DIGEST === 'false') return;
    this.urgentResponseDigestJob = cron.schedule('10 8 * * 1', async () => {
      try {
        const { default: urgentResponseDigestService } = await import('./urgentResponse/urgentResponseDigestService.js');
        const result = await urgentResponseDigestService.sendDigests();
        const sent = result.filter((r) => r.sent);
        if (sent.length) logger.info(`Urgent response digest: ${sent.length} workspace digest(s) sent`);
      } catch (error) {
        logger.warn(`Urgent response digest tick failed (non-fatal): ${error.message}`);
      }
    }, { scheduled: true, timezone: 'America/Vancouver' });
  }

  stopUrgentResponseDigest() {
    if (this.urgentResponseDigestJob) {
      this.urgentResponseDigestJob.stop();
      this.urgentResponseDigestJob = null;
    }
  }

  /**
   * Personal API keys (4.4.05): daily at 09:00 Pacific, mail each owner once
   * 7 days before their key ends, and record Access history once a key has
   * ended. Quiet when nothing is due. Kill switch: PERSONAL_KEY_EXPIRY_SWEEP=false.
   */
  startPersonalKeyExpirySweep() {
    this.stopPersonalKeyExpirySweep();
    if (process.env.PERSONAL_KEY_EXPIRY_SWEEP === 'false') return;
    this.personalKeyExpiryJob = cron.schedule('0 9 * * *', async () => {
      try {
        const { runExpirySweep } = await import('./personalApiKeyService.js');
        const result = await runExpirySweep();
        if (result.warned || result.expired) logger.info(`Personal API keys: ${result.warned} expiry warning(s) sent, ${result.expired} key(s) marked ended`);
      } catch (error) {
        logger.warn(`Personal API key expiry sweep failed (non-fatal): ${error.message}`);
      }
    }, { scheduled: true, timezone: 'America/Vancouver' });
  }

  stopPersonalKeyExpirySweep() {
    if (this.personalKeyExpiryJob) {
      this.personalKeyExpiryJob.stop();
      this.personalKeyExpiryJob = null;
    }
  }

  /**
   * Attachment names catch-up (4.4.08): 3 minutes after boot and daily at
   * 03:40 Pacific, queue e-mail documents from the last 48 hours in live
   * workspaces that a restart left unchecked (bounded at 500 per run). Quiet
   * when no workspace is live. Kill switch: ATTACHMENT_NAMING_CATCHUP=false.
   */
  startAttachmentNamingCatchUp() {
    this.stopAttachmentNamingCatchUp();
    if (process.env.ATTACHMENT_NAMING_CATCHUP === 'false') return;
    const run = async (why) => {
      try {
        const { catchUpRecentAttachments } = await import('./attachmentNamingService.js');
        const result = await catchUpRecentAttachments();
        if (result.found) logger.info(`Attachment naming catch-up (${why}): ${result.queued} of ${result.found} file(s) queued`);
      } catch (error) {
        logger.warn(`Attachment naming catch-up (${why}) failed (non-fatal): ${error.message}`);
      }
    };
    this.attachmentNamingBootTimer = setTimeout(() => run('boot'), 3 * 60_000);
    this.attachmentNamingBootTimer.unref?.();
    this.attachmentNamingCatchUpJob = cron.schedule('40 3 * * *', () => run('daily'), { scheduled: true, timezone: 'America/Vancouver' });
  }

  stopAttachmentNamingCatchUp() {
    if (this.attachmentNamingBootTimer) {
      clearTimeout(this.attachmentNamingBootTimer);
      this.attachmentNamingBootTimer = null;
    }
    if (this.attachmentNamingCatchUpJob) {
      this.attachmentNamingCatchUpJob.stop();
      this.attachmentNamingCatchUpJob = null;
    }
  }

  /**
   * Nightly mailbox safety net (4.4.41): 02:40 Pacific, re-reads the last 48 hours
   * of every ingest mailbox through normal intake and sends Junk mail to Mail
   * review (mailboxSafetyNetService). Production only unless MAILBOX_SAFETY_NET=true;
   * MAILBOX_SAFETY_NET=false is the kill switch.
   */
  startMailboxSafetyNet() {
    this.stopMailboxSafetyNet();
    this.mailboxSafetyNetJob = null;
    import('./mailboxSafetyNetService.js').then(({ safetyNetEnabled, SAFETY_NET_CRON, runMailboxSafetyNet }) => {
      if (!safetyNetEnabled()) return;
      this.mailboxSafetyNetJob = cron.schedule(SAFETY_NET_CRON, () => {
        runMailboxSafetyNet().catch((error) => logger.warn(`Mailbox safety net failed (non-fatal): ${error.message}`));
      }, { scheduled: true, timezone: 'America/Vancouver' });
    }).catch((error) => logger.warn(`Mailbox safety net not scheduled: ${error.message}`));
  }

  stopMailboxSafetyNet() {
    if (this.mailboxSafetyNetJob) {
      this.mailboxSafetyNetJob.stop();
      this.mailboxSafetyNetJob = null;
    }
  }

  /**
   * Nightly requester Entra refresh (Dec 2026): 02:20 Pacific, refreshes up to
   * 400 active requesters on our own domains whose directory profile is
   * missing or over 7 days old (requesterEntraNightlyService). On by default;
   * REQUESTER_ENTRA_NIGHTLY=false is the kill switch.
   */
  startRequesterEntraNightly() {
    this.stopRequesterEntraNightly();
    import('./requesterEntraNightlyService.js').then(({ nightlyEnabled, ENTRA_NIGHTLY_CRON, runNightlyEntraRefresh }) => {
      if (!nightlyEnabled()) return;
      this.requesterEntraNightlyJob = cron.schedule(ENTRA_NIGHTLY_CRON, () => {
        runNightlyEntraRefresh().catch((error) => logger.warn(`Requester Entra nightly refresh failed (non-fatal): ${error.message}`));
      }, { scheduled: true, timezone: 'America/Vancouver' });
    }).catch((error) => logger.warn(`Requester Entra nightly refresh not scheduled: ${error.message}`));
  }

  stopRequesterEntraNightly() {
    if (this.requesterEntraNightlyJob) {
      this.requesterEntraNightlyJob.stop();
      this.requesterEntraNightlyJob = null;
    }
  }

  /**
   * sync_logs retention (perf plan Phase 1 / D6, 6 Dec 2026): daily at 03:55
   * Pacific, delete sync log rows older than 30 days in batches. The table had
   * never been pruned (345k rows since Oct 2025) and its scans read 66 billion
   * rows. SYNC_LOG_RETENTION_DAYS changes the window; SYNC_LOG_CLEANUP=false
   * is the kill switch.
   */
  startSyncLogCleanup() {
    this.stopSyncLogCleanup();
    if (process.env.SYNC_LOG_CLEANUP === 'false') return;
    const days = Math.max(7, Number(process.env.SYNC_LOG_RETENTION_DAYS) || 30);
    this.syncLogCleanupJob = cron.schedule('55 3 * * *', async () => {
      try {
        const { default: syncLogRepository } = await import('./syncLogRepository.js');
        await syncLogRepository.cleanOldLogs(days);
      } catch (error) {
        logger.warn(`Sync log cleanup failed (non-fatal): ${error.message}`);
      }
    }, { scheduled: true, timezone: 'America/Vancouver' });
  }

  stopSyncLogCleanup() {
    if (this.syncLogCleanupJob) {
      this.syncLogCleanupJob.stop();
      this.syncLogCleanupJob = null;
    }
  }

  stopMailboxHoldDigest() {
    if (this.mailboxHoldDigestJob) {
      this.mailboxHoldDigestJob.stop();
      this.mailboxHoldDigestJob = null;
    }
  }

  stopAll() {
    this.stopSyncLogCleanup();
    this.stopHolidayAutoload();
    this.stopAvailabilityVtImport();
    this.stopGraphSubscriptionMaintenance();
    this.stopMailboxHoldDigest();
    this.stopNoiseCloseDigest();
    this.stopUrgentResponseDigest();
    this.stopPersonalKeyExpirySweep();
    this.stopAttachmentNamingCatchUp();
    this.stopMailboxSafetyNet();
    this.stopRequesterEntraNightly();
    if (this.cronJobs.size > 0) {
      logger.info(`Stopping all ${this.cronJobs.size} scheduled sync(s)`);
      for (const [wsId] of this.cronJobs) {
        this.stopForWorkspace(wsId);
      }
    }
    for (const [wsId] of this.assignmentFastSyncCronJobs) {
      this.stopAssignmentFastSyncForWorkspace(wsId);
    }
    for (const [wsId] of this.vtCronJobs) {
      this.stopVTSyncForWorkspace(wsId);
    }
    for (const [wsId] of this.calendarLeaveCronJobs) {
      this.stopCalendarLeaveSyncForWorkspace(wsId);
    }
    for (const [wsId] of this.embeddingBackfillCronJobs) {
      this.stopEmbeddingBackfillForWorkspace(wsId);
    }
    for (const [wsId] of this.dailyReviewCronJobs) {
      this.stopDailyReviewForWorkspace(wsId);
    }
  }

  /**
   * Legacy stop() — stops all workspaces (backward compatible).
   */
  stop() {
    this._started = false;
    this.stopAll();
  }

  /**
   * A workspace's FreshService mode changed (FreshService exit A1): restart
   * its schedules so the FS sync and fast lane stop (Off) or resume
   * (Connected/Shadow), and the daily review moves to the matching schedule.
   * Only when the schedulers are running: a dev box with scheduled sync
   * disabled must not start them because someone flipped a mode.
   */
  async onFreshServiceModeChange(workspaceId, mode) {
    if (!this._started) return;
    try {
      await this.restart(workspaceId);
      logger.info(`Schedules restarted for workspace ${workspaceId} (FreshService ${mode})`);
    } catch (error) {
      logger.error(`Schedules for workspace ${workspaceId} could not restart after the FreshService mode change:`, error);
    }
  }

  async restart(workspaceId = null) {
    if (workspaceId) {
      // One restart per workspace at a time (data-safety review, 25 Nov): a
      // mode flip and a settings save landing together run one after the other.
      return this._serialized(workspaceId, async () => {
        const ws = await workspaceRepository.getById(workspaceId);
        this.stopForWorkspace(workspaceId);
        await this.startForWorkspace(ws);
        await this.startAssignmentFastSyncForWorkspace(ws);
        await this.startVTSyncForWorkspace(ws);
        await this.startCalendarLeaveSyncForWorkspace(ws);
        this.startEmbeddingBackfillForWorkspace(ws);
      });
    }
    return await this.start();
  }

  /** Run `fn` after any earlier one for the same workspace has settled. */
  _serialized(workspaceId, fn) {
    if (!this._wsChains) this._wsChains = new Map();
    const key = Number(workspaceId);
    const prev = this._wsChains.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.catch(() => {});
    this._wsChains.set(key, tail);
    tail.then(() => { if (this._wsChains.get(key) === tail) this._wsChains.delete(key); });
    return run;
  }

  getStatus() {
    const workspaces = [];
    for (const [wsId, entry] of this.cronJobs) {
      workspaces.push({
        workspaceId: wsId,
        workspaceName: entry.workspaceName,
        isScheduled: true,
      });
    }

    return {
      isScheduled: this.cronJobs.size > 0,
      workspaceCount: this.cronJobs.size,
      workspaces,
    };
  }

  async triggerManualSync(fullSync = false, daysToSync = 30, workspaceId = null) {
    const wsId = workspaceId || 1;
    logger.info(`Manual sync triggered for workspace ${wsId} (fullSync=${fullSync}, daysToSync=${daysToSync})`);
    // QA 11-24 #4: "Sync now" in a workspace with no FreshService link is a no-op.
    const ws = await workspaceRepository.getById(wsId).catch(() => null);
    if (isFreshServiceUnlinked(ws)) {
      return { status: 'skipped', reason: 'This workspace has no FreshService link, so there is nothing to sync.' };
    }
    // FreshService exit A1: switched off, "Sync now" is a no-op.
    if (await isFreshServiceOff(ws || wsId)) {
      return { status: 'skipped', reason: 'freshservice_off' };
    }
    try {
      const options = { workspaceId: wsId };
      if (fullSync) {
        options.fullSync = true;
        options.daysToSync = daysToSync;
      }
      return await syncService.performFullSync(options);
    } catch (error) {
      logger.error(`Manual sync failed for workspace ${wsId}:`, error);
      throw error;
    }
  }
}

const scheduledSyncService = new ScheduledSyncService();

// FreshService exit A1: a mode flip restarts that workspace's schedules.
onModeChange((workspaceId, mode) => scheduledSyncService.onFreshServiceModeChange(workspaceId, mode));

export default scheduledSyncService;
