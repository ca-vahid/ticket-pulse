import express from 'express';
import session from 'express-session';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import os from 'os';
import { createRequire } from 'module';
import connectPgSimple from 'connect-pg-simple';
import pg from 'pg';
import config from './config/index.js';
import logger from './utils/logger.js';
import { setupBigIntSerialization } from './utils/bigIntSerializer.js';
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js';
import { slowRequestLog } from './middleware/slowRequestLog.js';
import { corsOptions, shouldCompress, throttleSessionTouch, invalidateOnWrites } from './middleware/httpPerf.js';
import { invalidateTicketMetaCache } from './services/ticketService.js';
import { usageActionCapture, start as startUsageStats } from './services/usageStatsService.js';
import routes from './routes/index.js';
import prisma from './services/prisma.js';
import scheduledSyncService from './services/scheduledSyncService.js';
import { retryBoot, isTransientDbError } from './utils/bootRetry.js';
import { logTimeZoneDataCheck } from './utils/tzDataCheck.js';
import graphNotificationRoutes from './routes/graphNotifications.routes.js';
import sendgridEventRoutes from './routes/sendgridEvents.routes.js';
import settingsRepository from './services/settingsRepository.js';
import availabilityService from './services/availabilityService.js';
import llmConfigService from './services/llmConfigService.js';
import noiseRuleService from './services/noiseRuleService.js';
import notificationWorkflowRunWatchdogService from './services/notificationWorkflowRunWatchdogService.js';
import notificationWorkflowWatchService from './services/notificationWorkflowWatchService.js';

const require = createRequire(import.meta.url);
const pkg = require('../package.json');

// Setup BigInt serialization for JSON responses
setupBigIntSerialization();

const { Pool } = pg;
const PgSession = connectPgSimple(session);

// Create Express app
const app = express();

// Trust proxy (needed for session cookies in production behind reverse proxy)
app.set('trust proxy', 1);

// Security middleware
app.use(helmet({
  contentSecurityPolicy: false, // Disable for SSE
  crossOriginEmbedderPolicy: false,
}));

// CORS configuration. maxAge (perf Phase 1): browsers keep a preflight for
// 2 h instead of sending OPTIONS before almost every call.
app.use(cors(corsOptions(config.cors.origin)));

// Response compression (perf Phase 1, 6 Dec 2026): JSON lists, meta and
// Analytics payloads were sent uncompressed. gzip/brotli via the standard
// `compression` middleware; never for server-sent event streams or bodies
// that are already encoded (middleware/httpPerf.js → shouldCompress).
app.use(compression({
  filter: (req, res) => shouldCompress(req, res, compression.filter),
  threshold: 1024,
}));

// Body parsing middleware. Branding settings carry uploaded images as data URLs (logo <= ~512 KB
// plus an optional feedback-page background <= ~700 KB in one PUT), so allow up to 3 MB.
// 8 MB: a reply or note may carry pasted pictures inline until ticketService
// lifts them into attachments (30 Sep 2026; was 3 MB).
app.use(express.json({ limit: '8mb' }));
app.use(express.urlencoded({ extended: true, limit: '3mb' }));

// Session configuration with PostgreSQL store
const pgPool = new Pool({
  connectionString: config.database.url,
  max: 5,
});

app.use(
  session({
    // Perf Phase 1: the store's per-request touch (an UPDATE of the session
    // row on every API call) runs at most once an hour per session; the 7-day
    // sliding session is unchanged (see throttleSessionTouch).
    store: throttleSessionTouch(new PgSession({
      pool: pgPool,
      tableName: 'session', // Will be created automatically
      // connect-pg-simple derives each row's expiry from the cookie maxAge (7d) at write time.
      // Prune expired rows once an hour instead of the default 15 min — plenty at a 7-day TTL.
      pruneSessionInterval: 60 * 60, // seconds
    })),
    secret: config.session.secret,
    resave: false,
    saveUninitialized: false,
    rolling: true, // re-issue the cookie on every response → 7-day *sliding* session
    cookie: {
      secure: config.isProduction,
      httpOnly: true,
      maxAge: config.session.maxAge,
      // COOKIE_SAMESITE lets ops flip to 'lax' once the API serves from a
      // first-party subdomain (Phase A2) without a redeploy; rollback = 'none'.
      sameSite: process.env.COOKIE_SAMESITE || (config.isProduction ? 'none' : 'lax'),
    },
  }),
);

// Slow-request warn line (> 1.5 s, route path only, streams skipped) — the
// http-level access log below is dropped in production (QA 09-25).
app.use(slowRequestLog());

// Site stats: one buffered event per finished request that changed something
// (route pattern only). Never waits for the database; off with
// USAGE_STATS_ENABLED=false.
app.use(usageActionCapture());

// Request logging middleware (exclude polling endpoints to reduce log spam)
app.use((req, res, next) => {
  // Skip logging for frequent polling endpoints
  if (
    req.path !== '/api/sync/status'
    && !/^\/api\/assignment\/daily-review\/runs\/\d+\/progress$/.test(req.path)
  ) {
    logger.http(`${req.method} ${req.path}`, {
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
  }
  next();
});

const APP_START_TIME = Date.now();

// Monitoring-compatible health endpoint (AI Monitor integration)
// Always returns HTTP 200; overall status is determined by the JSON body.
app.get('/health', async (req, res) => {
  if (config.monitor.key && req.headers['x-monitor-key'] !== config.monitor.key) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  const checks = {};
  let overallStatus = 'healthy';

  const degradeOverall = (checkStatus) => {
    if (checkStatus === 'unhealthy') overallStatus = 'unhealthy';
    else if (checkStatus === 'degraded' && overallStatus !== 'unhealthy') overallStatus = 'degraded';
  };

  // --- Database check ---
  try {
    const dbStart = Date.now();
    await prisma.$queryRawUnsafe('SELECT 1');
    const responseTime = Date.now() - dbStart;
    const dbStatus = responseTime > 2000 ? 'unhealthy' : responseTime > 200 ? 'degraded' : 'healthy';
    checks.database = { status: dbStatus, responseTime, message: 'Connected to PostgreSQL' };
    degradeOverall(dbStatus);
  } catch (err) {
    checks.database = { status: 'unhealthy', message: err.message };
    overallStatus = 'unhealthy';
  }

  // --- Memory check ---
  const totalMem = Math.round(os.totalmem() / 1048576);
  const freeMem = Math.round(os.freemem() / 1048576);
  const memPct = ((totalMem - freeMem) / totalMem) * 100;
  const memStatus = memPct > 95 ? 'unhealthy' : memPct > 80 ? 'degraded' : 'healthy';
  checks.memory = {
    status: memStatus,
    totalMB: totalMem,
    usedMB: totalMem - freeMem,
    freePercent: Math.round(100 - memPct),
  };
  degradeOverall(memStatus);

  // --- Process memory (heap) ---
  const heapUsed = Math.round(process.memoryUsage().heapUsed / 1048576);
  const heapTotal = Math.round(process.memoryUsage().heapTotal / 1048576);
  checks.processMemory = {
    status: 'healthy',
    heapUsedMB: heapUsed,
    heapTotalMB: heapTotal,
  };

  // --- Leak-hunt instrumentation (Jul 9 OOM incident) ---
  // Sizes of every registered in-process collection; whichever climbs in
  // step with heapUsed across samples is the leak.
  try {
    const { snapshot } = await import('./services/memoryDiagnostics.js');
    checks.memoryDiagnostics = snapshot();
  } catch { /* diagnostics are best-effort */ }

  res.json({
    status: overallStatus,
    timestamp: new Date().toISOString(),
    app: {
      name: 'ticket-pulse',
      version: pkg.version,
      environment: config.env,
      tzData: process.versions.tz || null,
    },
    uptime: Math.floor((Date.now() - APP_START_TIME) / 1000),
    checks,
  });
});

// Microsoft Graph change-notification webhooks (Mega 08-31 MB-2b): PRE-AUTH,
// like /api/freshservice-webhooks — Graph carries no session; the per-
// connection clientState is the credential (checked by the worker). Must sit
// before the main router so nothing auth-gated runs in front of the 202.
app.use('/api', graphNotificationRoutes);
// SendGrid Event Webhook (12 Oct 2026): bounces and blocks for mail we sent. PRE-AUTH for the
// same reason; the token in the URL is the credential.
app.use('/api', sendgridEventRoutes);

// Mount API routes
// Auth routes are public
// Read-only role gate: one server-side write-block for 'readonly' grants
// (see middleware/auth.js). Sits in front of the main router so no
// sub-router needs its own role sprinkles; token/API-key requests pass.
const { blockReadonlyWrites } = await import('./middleware/auth.js');
app.use('/api', blockReadonlyWrites);
// /tickets/meta is cached 60 s per workspace; a successful settings-type write clears it.
app.use(invalidateOnWrites(() => invalidateTicketMetaCache()));
app.use('/api', routes);

// Protected routes - require authentication
// Note: Individual routes can override this with requireAuth middleware
// For now, we'll apply auth to specific routes in the route files

// 404 handler for undefined routes
app.use(notFoundHandler);

// Global error handler (must be last)
app.use(errorHandler);

// Initialize server
async function initialize() {
  try {
    logger.info('Initializing server...');

    // Initialize default settings
    await settingsRepository.initializeDefaults();
    logger.info('Default settings initialized');

    // Initialize default business hours and LLM config per active workspace
    const workspaceRepo = (await import('./services/workspaceRepository.js')).default;
    const activeWorkspaces = await workspaceRepo.getAllActive();
    for (const ws of activeWorkspaces) {
      await availabilityService.initializeDefaultBusinessHours(ws.id);
      try {
        await llmConfigService.initializeDefaultConfig(ws.id);
      } catch (error) {
        logger.warn(`Failed to initialize LLM config for workspace ${ws.id}, will use defaults:`, error);
      }
    }
    logger.info('Availability and LLM configuration initialized for all active workspaces');

    // Boot-time holiday backfill (Phase HD4): make sure this year + next have
    // their Canadian floating holidays in every workspace with business
    // hours, independent of the FS sync scheduler (dev boxes run with sync
    // off). Off the critical path — a slow DB must not delay listen().
    setImmediate(async () => {
      try {
        const { default: holidayAutoloadService } = await import('./services/holidayAutoloadService.js');
        await holidayAutoloadService.ensureHolidaysLoaded({ reason: 'boot' });
      } catch (error) {
        logger.warn('Boot-time holiday auto-load failed (non-fatal):', error.message || error);
      }
    });

    // Seed default IT noise rules only; other workspaces intentionally start empty.
    try {
      await noiseRuleService.seedDefaults();
      logger.info('Noise rules initialized');
    } catch (noiseError) {
      logger.warn('Noise rules initialization failed (non-fatal):', noiseError.message || noiseError);
    }

    // Start sync for all active workspaces (checks FreshService config internally)
    const isConfigured = await settingsRepository.isFreshServiceConfigured();

    if (!config.sync.enableScheduledSync) {
      logger.warn('Scheduled sync auto-start disabled by environment', {
        environment: config.env,
        enableScheduledSync: config.sync.enableScheduledSync,
      });
    } else if (isConfigured) {
      // Boot grace (17 Sep 2026): a container that starts on a sync tick while the
      // previous container is still syncing, with every open tab reconnecting at
      // once, wedged the 9-connection pool for six minutes. Let the reconnect
      // storm pass before the schedulers add their own load.
      const bootDelayMs = Math.max(0, Number(process.env.SYNC_BOOT_DELAY_MS ?? 45_000) || 0);
      if (bootDelayMs > 0) {
        logger.info(`FreshService is configured — scheduled sync starts in ${Math.round(bootDelayMs / 1000)} s (boot grace)`);
        const t = setTimeout(() => {
          scheduledSyncService.start().catch((err) => logger.error('Scheduled sync start failed after boot grace:', err));
        }, bootDelayMs);
        t.unref?.();
      } else {
        logger.info('FreshService is configured, starting scheduled sync for all workspaces');
        await scheduledSyncService.start();
      }

      // If the pool wedges anyway, do not sit behind a red /health for ever:
      // the watchdog exits after a minute of pool timeouts and the platform restarts us.
      try {
        const { DbPoolWatchdog } = await import('./services/dbPoolWatchdog.js');
        new DbPoolWatchdog({ prisma }).start();
      } catch (err) {
        logger.warn(`DB pool watchdog not started: ${err.message}`);
      }

      // Sync liveness self-monitoring (realtime plan Phase 3): alerts admins
      // once per incident when a workspace hasn't completed a sync in >3× its
      // interval. Only armed when the scheduler itself runs — a dev box with
      // sync disabled must not page anyone. Kill switch: SYNC_HEALTH_ALERTS=false.
      try {
        const { default: syncHealthService } = await import('./services/syncHealthService.js');
        syncHealthService.start();
      } catch (e) {
        logger.warn('Sync health monitor failed to start (non-fatal):', e.message);
      }
    } else {
      logger.warn('FreshService not configured. Please configure in settings.');
    }

    // Assignment queue-drain worker — independent of the FS sync cron so
    // business-hours-queued runs always process when hours resume, even if FS
    // sync is off/paused. Gated by the same automation switch to keep dev quiet.
    if (config.sync.enableScheduledSync) {
      try {
        const { default: assignmentPipelineService } = await import('./services/assignmentPipelineService.js');
        assignmentPipelineService.startQueueDrainWorker();
      } catch (e) {
        logger.warn('Assignment queue-drain worker failed to start (non-fatal):', e.message);
      }
    }

    // Memory-leak instrumentation (Jul 9 OOM incident): 5-minute [mem] log
    // lines + gauges over the collections that background workers own.
    try {
      const { startMemoryDiagnostics, registerGauge } = await import('./services/memoryDiagnostics.js');
      const { default: syncService } = await import('./services/syncService.js');
      const { default: mirrorService } = await import('./services/mirrorService.js');
      const { sseManager } = await import('./routes/sse.routes.js');
      registerGauge('sync.embeddedRequesterNames', () => syncService._embeddedRequesterNames?.size ?? -1);
      registerGauge('sync.tpLookupCache', () => syncService._ticketPulseLookupCache?.size ?? -1);
      registerGauge('sync.progressByWorkspace', () => syncService.progressByWorkspace?.size ?? -1);
      registerGauge('mirror.clients', () => (mirrorService._clients?.size ?? 0) + (mirrorService._interactiveClients?.size ?? 0));
      registerGauge('mirror.inFlight', () => mirrorService._inFlightTickets?.size ?? -1);
      registerGauge('sse.channels', () => sseManager.channels?.size ?? -1);
      registerGauge('sse.clients', () => {
        let n = 0;
        for (const clients of sseManager.channels?.values() ?? []) n += clients.size;
        return n;
      });
      startMemoryDiagnostics();
    } catch (e) {
      logger.warn('Memory diagnostics failed to start (non-fatal):', e.message);
    }

    // Reconcile any backfill runs left in 'running' state from a prior crash/restart.
    // The backfill loop only lives in-process, so a 'running' row at boot is orphaned.
    try {
      const prismaModule = await import('./services/prisma.js');
      const orphans = await prismaModule.default.backfillRun.updateMany({
        where: { status: 'running' },
        data: {
          status: 'interrupted',
          progressStep: 'Server restarted before backfill completed',
          progressPhase: 'interrupted',
          completedAt: new Date(),
        },
      });
      if (orphans.count > 0) {
        logger.warn(`Marked ${orphans.count} orphaned backfill run(s) as 'interrupted' on startup`);
      }
    } catch (e) {
      logger.warn('Backfill run reconciliation failed (non-fatal):', e.message);
    }

    // Reconcile assignment pipeline runs left 'running' at boot. A run only
    // executes in-process, so any 'running' row now was orphaned by this
    // restart — otherwise the ticket pins on "AI matching…" forever and its
    // live view has no stream to show.
    try {
      const { default: assignmentPipelineService } = await import('./services/assignmentPipelineService.js');
      const rec = await assignmentPipelineService.reconcileStuckAnalysisRuns({ olderThanMs: 0 });
      if (rec.recovered > 0) {
        logger.warn(`Recovered ${rec.recovered} orphaned assignment pipeline run(s) as 'failed' on startup`);
      }
    } catch (e) {
      logger.warn('Assignment pipeline run reconciliation failed (non-fatal):', e.message);
    }

    try {
      const staleRuns = await notificationWorkflowRunWatchdogService.reconcileStaleRuns();
      if (staleRuns.runCount > 0) {
        logger.warn(`Marked ${staleRuns.runCount} stale notification workflow run(s) as failed on startup`);
      }
      notificationWorkflowRunWatchdogService.start();
      notificationWorkflowWatchService.start();
    } catch (e) {
      logger.warn('Notification workflow stale-run reconciliation failed (non-fatal):', e.message);
    }

    // FreshService status bindings ("Pending Response" <-> FS 6) for the
    // synchronous transformer / write-back helpers (23 Sep 2026).
    try {
      const { default: statusService } = await import('./services/statusService.js');
      const loaded = await statusService.loadFsBindings();
      logger.info(`FreshService status bindings loaded (${loaded.bindings} across ${loaded.workspaces} workspace(s))`);
    } catch (e) {
      logger.warn('FreshService status bindings not loaded (non-fatal):', e.message);
    }

    // Workspace link names for short ticket links in e-mails (/it/TP-10000), 14 Oct 2026.
    try {
      const { default: workspaceLinkNameService } = await import('./services/workspaceLinkNameService.js');
      workspaceLinkNameService.startRefresh();
    } catch (e) {
      logger.warn('Workspace link names not started (non-fatal):', e.message);
    }

    // Native-ticketing fallback mirror: pushes TP-born ticket copies to FreshService.
    try {
      const { default: mirrorService } = await import('./services/mirrorService.js');
      mirrorService.start();
      // Inbound reconcile (FS→TP replies on TP-born tickets) is read-only and
      // runs even when the outbound mirror is disabled.
      mirrorService.startReconcile();
    } catch (e) {
      logger.warn('FreshService mirror worker failed to start (non-fatal):', e.message);
    }

    // Native-ticketing mailbox ingest: email-to-ticket + email-updates-ticket.
    try {
      const { default: mailboxIngestService } = await import('./services/mailboxIngestService.js');
      mailboxIngestService.start();
    } catch (e) {
      logger.warn('Mailbox ingest worker failed to start (non-fatal):', e.message);
    }

    // Graph change notifications for those mailboxes (MB-2): creates/renews
    // the webhook subscriptions shortly after boot; the 30-min maintenance
    // tick rides scheduledSyncService. No-op (logged) unless
    // GRAPH_NOTIFICATIONS_ENABLED=true and the base URL is https.
    try {
      const { default: graphSubscriptionService } = await import('./services/graphSubscriptionService.js');
      graphSubscriptionService.start();
    } catch (e) {
      logger.warn('Graph subscription manager failed to start (non-fatal):', e.message);
    }

    // Scheduled tickets: activates due payloads through the normal create path.
    try {
      const { default: scheduledTicketService } = await import('./services/scheduledTicketService.js');
      scheduledTicketService.start();
    } catch (e) {
      logger.warn('Scheduled-ticket worker failed to start (non-fatal):', e.message);
    }

    // FS-born notes and replies: pull on change / on close + the gap sweep
    // (plans/FS_THREAD_SYNC_GAP_REPORT.md, 24 Sep 2026).
    try {
      const { default: fsThreadPullService } = await import('./services/fsThreadPullService.js');
      fsThreadPullService.start();
    } catch (e) {
      logger.warn('FS thread pull worker failed to start (non-fatal):', e.message);
    }

    // IT history backfill to Sep 2023, one month a run in quiet hours (24 Sep 2026).
    try {
      const { default: historyBackfillService } = await import('./services/historyBackfillService.js');
      historyBackfillService.start();
    } catch (e) {
      logger.warn('History backfill driver failed to start (non-fatal):', e.message);
    }
    // FreshService exit A4: the final import of conversations and files (1 Dec 2026). Idle until a plan is armed.
    try {
      const { default: fsFinalImportService } = await import('./services/fsFinalImportService.js');
      fsFinalImportService.start();
    } catch (e) {
      logger.warn('FS final import driver failed to start (non-fatal):', e.message);
    }
    // FreshService exit A4 part 2: pictures pasted in descriptions and replies (2 Dec 2026). Idle until armed.
    try {
      const { default: fsInlinePictureService } = await import('./services/fsInlinePictureService.js');
      fsInlinePictureService.start();
    } catch (e) {
      logger.warn('FS pictures driver failed to start (non-fatal):', e.message);
    }
    // FreshService exit A4 part 3: the raw archive of everything FreshService holds (7 Dec 2026). Idle until armed.
    try {
      const { default: fsRawArchiveService } = await import('./services/fsRawArchiveService.js');
      fsRawArchiveService.start();
    } catch (e) {
      logger.warn('FS raw archive driver failed to start (non-fatal):', e.message);
    }

    // Entra lookup for requesters that sync or the history import created (QA 09-25 #2).
    try {
      const { default: requesterEntraSweepService } = await import('./services/requesterEntraSweepService.js');
      requesterEntraSweepService.start();
    } catch (e) {
      logger.warn('Requester Entra sweep failed to start (non-fatal):', e.message);
    }

    // Parked tickets: wakes due parks, ends parks whose ticket moved off
    // Pending, announces parks due within a day (plans/PARKED_BUILD_PLAN.md).
    try {
      const { default: ticketParkService } = await import('./services/ticketParkService.js');
      ticketParkService.start();
    } catch (e) {
      logger.warn('Park sweep failed to start (non-fatal):', e.message);
    }

    // Urgent response: the minute sweep behind layers 2 and 3 - an Urgent
    // ticket has an owner who is at work and is touched in time
    // (plans/URGENT_RESPONSE_PLAN.md). Only on the instance that runs the
    // scheduled sync; kill switch URGENT_RESPONSE_SWEEP_ENABLED=false.
    if (config.sync.enableScheduledSync && process.env.URGENT_RESPONSE_SWEEP_ENABLED !== 'false') {
      try {
        const { default: urgentResponseService } = await import('./services/urgentResponse/urgentResponseService.js');
        urgentResponseService.start();
      } catch (e) {
        logger.warn('Urgent response sweep failed to start (non-fatal):', e.message);
      }
    }

    // Ticket grouping: the 5-minute catch-up behind the arrival check - repeats
    // of an open alert and second tickets about one request
    // (plans/TICKET_GROUPING_PLAN.md). Kill switch TICKET_GROUPING_SWEEP_ENABLED=false.
    if (config.sync.enableScheduledSync && process.env.TICKET_GROUPING_SWEEP_ENABLED !== 'false') {
      try {
        const { default: ticketGroupingService } = await import('./services/ticketGrouping/groupingService.js');
        ticketGroupingService.start();
      } catch (e) {
        logger.warn('Ticket grouping sweep failed to start (non-fatal):', e.message);
      }
    }

    // Mail triage: the AI reviewer for held e-mail (plans/MAIL_TRIAGE_PLAN.md).
    // Every workspace is Off until an admin picks Shadow or On.
    // Kill switch MAIL_TRIAGE_ENABLED=false.
    if (config.sync.enableScheduledSync && process.env.MAIL_TRIAGE_ENABLED !== 'false') {
      try {
        const { default: mailTriageService } = await import('./services/mailTriageService.js');
        mailTriageService.start();
      } catch (e) {
        logger.warn('Mail triage failed to start (non-fatal):', e.message);
      }
    }

    // Close resolved tickets: Ticket Pulse tickets that stayed Resolved for the
    // workspace's chosen time (Settings → Ticket Ops → When a ticket is
    // resolved). Kill switch AUTO_CLOSE_RESOLVED_ENABLED=false.
    if (config.sync.enableScheduledSync && process.env.AUTO_CLOSE_RESOLVED_ENABLED !== 'false') {
      try {
        const { default: autoCloseResolvedService } = await import('./services/autoCloseResolvedService.js');
        autoCloseResolvedService.start();
      } catch (e) {
        logger.warn('Auto-close of resolved tickets failed to start (non-fatal):', e.message);
      }
    }

    // "Work finished but the requester wasn't told" (10 Dec 2026): hourly in business hours, per workspace
    // with Ticket Ops → When a requester replies → the nudge switch on. Only on
    // the instance that runs the scheduled sync. Kill switch FOLLOW_UP_NUDGE_SWEEP_ENABLED=false.
    if (config.sync.enableScheduledSync && process.env.FOLLOW_UP_NUDGE_SWEEP_ENABLED !== 'false') {
      try {
        const { default: followUpNudgeService } = await import('./services/followUpNudgeService.js');
        followUpNudgeService.start();
      } catch (e) {
        logger.warn('Follow-up nudge sweep failed to start (non-fatal):', e.message);
      }
    }
    // Alerts the agents' quiet hours held back (the reminder guard and the
    // sweep both defer them): their own tick, so switching the sweep off never
    // drops them. Kill switch FOLLOW_UP_ALERT_FLUSH_ENABLED=false.
    if (config.sync.enableScheduledSync && process.env.FOLLOW_UP_ALERT_FLUSH_ENABLED !== 'false') {
      try {
        const { default: followUpNudgeService } = await import('./services/followUpNudgeService.js');
        followUpNudgeService.startDeferredAlertFlush();
      } catch (e) {
        logger.warn('Deferred follow-up alerts failed to start (non-fatal):', e.message);
      }
    }

    // Alert bundles: owners for new children and resolving bundles whose
    // servers are all done (alertBundleService). Kill switch ALERT_BUNDLE_SWEEP_ENABLED=false.
    if (config.sync.enableScheduledSync && process.env.ALERT_BUNDLE_SWEEP_ENABLED !== 'false') {
      try {
        const { default: alertBundleService } = await import('./services/alertBundleService.js');
        alertBundleService.start();
      } catch (e) {
        logger.warn('Alert bundle sweep failed to start (non-fatal):', e.message);
      }
    }

    // Auto-help settle jobs: their own tick and running guard, never inside
    // the park sweep (a drain runs model calls — audit S1, 26 Sep 2026).
    try {
      const { default: autoHelpIntakeService } = await import('./services/autoHelpIntakeService.js');
      autoHelpIntakeService.start();
    } catch (e) {
      logger.warn('Auto-help job queue failed to start (non-fatal):', e.message);
    }

    // Time-based workflow triggers: ticket.aging / sla_pre_breach / sla_breach.
    try {
      const { default: notificationTimeTriggerService } = await import('./services/notificationTimeTriggerService.js');
      notificationTimeTriggerService.start();
    } catch (e) {
      logger.warn('Notification time-trigger worker failed to start (non-fatal):', e.message);
    }

    // Assetron laptop holds: sends every approval outcome to Assetron and retries until it lands.
    try {
      const { default: assetronReservationService } = await import('./services/assetronReservationService.js');
      assetronReservationService.start();
      const { default: assetronReturnService } = await import('./services/assetronReturnService.js');
      assetronReturnService.startSweep();
    } catch (e) {
      logger.warn('Assetron reservation sweep failed to start (non-fatal):', e.message);
    }

    // Alert correlation: 5-minute sweep pairing fired/cleared machine alerts and grouping storms.
    try {
      const { default: alertCorrelationService } = await import('./services/alertCorrelationService.js');
      alertCorrelationService.start();
    } catch (e) {
      logger.warn('Alert correlation sweep failed to start (non-fatal):', e.message);
    }

    // Knowledge growth (Auto-help P1): verified-solution embeddings, Confluence
    // sync and the Knowledge review in quiet hours, review-due digest Mondays 08:00 PT.
    try {
      const { default: knowledgeGrowthWorker } = await import('./services/knowledgeGrowthWorker.js');
      knowledgeGrowthWorker.start();
    } catch (e) {
      logger.warn('Knowledge growth worker failed to start (non-fatal):', e.message);
    }

    // Custom agent alerts: coalescing flush worker (storm protection).
    try {
      const { default: agentAlertService } = await import('./services/agentAlertService.js');
      agentAlertService.start();
    } catch (e) {
      logger.warn('Agent-alert flush worker failed to start (non-fatal):', e.message);
    }

    // Teams notifications: daily digest runner (plans/TEAMS_NOTIFICATIONS_PLAN.md).
    try {
      const { default: teamsNotificationService } = await import('./services/teamsNotificationService.js');
      teamsNotificationService.start();
    } catch (e) {
      logger.warn('Teams digest runner failed to start (non-fatal):', e.message);
    }

    // Availability: Teams reminder the working day before time away (QA 10-13 #6).
    try {
      const { default: availabilityTeams } = await import('./services/availability/availabilityTeams.js');
      availabilityTeams.start();
    } catch (e) {
      logger.warn('Availability Teams reminders failed to start (non-fatal):', e.message);
    }

    // App-level backup schedules: due-snapshot runner + retention sweeps.
    try {
      const { default: backupService } = await import('./services/backupService.js');
      backupService.start();
    } catch (e) {
      logger.warn('Backup schedule worker failed to start (non-fatal):', e.message);
    }

    // Public API: durable outbound-webhook delivery worker + housekeeping sweep.
    // The sweep also carries the nightly 1-year log retention (logRetentionService),
    // only on the instance that runs the schedulers. Its kill switch
    // LOG_RETENTION_ENABLED (false/0/off/no) is read by the service itself.
    try {
      const { start: startWebhookWorker } = await import('./services/webhookDispatchService.js');
      startWebhookWorker();
      const { default: apiMaintenanceService } = await import('./services/apiMaintenanceService.js');
      apiMaintenanceService.start({ logRetention: config.sync.enableScheduledSync });
    } catch (e) {
      logger.warn('Public-API workers failed to start (non-fatal):', e.message);
    }

    // Site stats: buffered writes every 15 s, daily rollup every 10 min, prune.
    try {
      startUsageStats();
    } catch (e) {
      logger.warn('Site stats worker failed to start (non-fatal):', e.message);
    }

    logger.info('Server initialization complete');
  } catch (error) {
    // A database that is unreachable at boot (Azure PostgreSQL maintenance,
    // 14 Sep 2026 07:21 UTC) is transient: hand it to the boot retry loop
    // instead of leaving the schedulers unstarted behind a green /health.
    if (isTransientDbError(error)) throw error;
    logger.error('Server initialization failed:', error);
    // Last resort: still try to start the sync service
    try {
      const isConfigured = await settingsRepository.isFreshServiceConfigured();
      if (config.sync.enableScheduledSync && isConfigured) {
        logger.info('Attempting to start scheduled sync despite initialization error');
        await scheduledSyncService.start();
      } else if (!config.sync.enableScheduledSync) {
        logger.warn('Skipping scheduled sync fallback because auto-start is disabled by environment');
      }
    } catch (syncError) {
      logger.error('Failed to start scheduled sync after initialization error:', syncError);
    }
  }
}

// Start server
const PORT = config.port;

app.listen(PORT, () => {
  logger.info(`Server started on port ${PORT}`);
  logTimeZoneDataCheck(logger);
  logger.info(`Environment: ${config.env}`);
  logger.info(`Database: ${config.database.url.split('@')[1] || 'configured'}`);

  // Initialize after server starts — retried with backoff while the database
  // is still coming back (up to ~10 minutes), because the HTTP server is
  // already answering and a one-shot failure here used to strand every
  // scheduler until the next deploy.
  retryBoot(initialize, {
    onRetry: (n, ms, err) => logger.warn(`Server initialization attempt ${n} hit a database connectivity error — retrying in ${Math.round(ms / 1000)}s`, { message: err?.message }),
    onGiveUp: (err, n) => logger.error(`Server initialization gave up after ${n} attempt(s)`, { message: err?.message, stack: err?.stack }),
  });
});

// Crash visibility (Jul 9): Node kills the process on unhandled rejections
// and uncaught exceptions with no app-level record of WHY. Log the cause;
// rejections are logged-and-survived (Express keeps serving), exceptions are
// logged then exit so the platform restarts us into a clean state.
process.on('unhandledRejection', (reason) => {
  logger.error('UNHANDLED REJECTION (survived — fix the missing .catch):', {
    message: reason?.message || String(reason),
    stack: reason?.stack,
  });
});
process.on('uncaughtException', (err) => {
  logger.error('UNCAUGHT EXCEPTION (fatal — restarting):', { message: err?.message, stack: err?.stack });
  setTimeout(() => process.exit(1), 500).unref();
});

// FreshService Shadow counts (FreshService exit A1) are flushed every 10
// minutes; a deploy would lose the last window, so flush them on the way out
// (bounded: never more than 3 s).
async function flushFreshServiceShadow() {
  try {
    const { flushShadow } = await import('./services/fsModeService.js');
    await Promise.race([flushShadow(), new Promise((resolve) => { setTimeout(resolve, 3000).unref?.(); })]);
  } catch { /* best effort */ }
}

// Graceful shutdown
process.on('SIGTERM', async () => {
  logger.info('SIGTERM received, shutting down gracefully');

  scheduledSyncService.stop();
  notificationWorkflowRunWatchdogService.stop();
  notificationWorkflowWatchService.stop();
  await flushFreshServiceShadow();
  pgPool.end();

  process.exit(0);
});

process.on('SIGINT', async () => {
  logger.info('SIGINT received, shutting down gracefully');

  scheduledSyncService.stop();
  notificationWorkflowRunWatchdogService.stop();
  notificationWorkflowWatchService.stop();
  await flushFreshServiceShadow();
  pgPool.end();

  process.exit(0);
});

export default app;
