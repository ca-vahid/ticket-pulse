import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { requireFreshServiceLink } from '../middleware/requireFreshServiceLink.js';
import { isFreshServiceUnlinked } from '../utils/workspaceFsBinding.js';
import assignmentRepository from '../services/assignmentRepository.js';
import competencyRepository from '../services/competencyRepository.js';
import agentCompetencyService from '../services/agentCompetencyService.js';
import assignmentPipelineService from '../services/assignmentPipelineService.js';
import competencyAnalysisService from '../services/competencyAnalysisService.js';
import competencyPromptRepository from '../services/competencyPromptRepository.js';
import freshServiceActionService from '../services/freshServiceActionService.js';
import competencyFeedbackService from '../services/competencyFeedbackService.js';
import assignmentDailyReviewService from '../services/assignmentDailyReviewService.js';
import assignmentDailyReviewConsolidationService from '../services/assignmentDailyReviewConsolidationService.js';
import assignmentCorrectionService from '../services/assignmentCorrectionService.js';
import skillHierarchyService from '../services/skillHierarchyService.js';
import ticketReclassificationService from '../services/ticketReclassificationService.js';
import syncService from '../services/syncService.js';
import promptRepository from '../services/promptRepository.js';
import priorityBackfillService from '../services/priorityBackfillService.js';
import { priorityReasonForTicket } from '../services/priorityHistoryService.js';
import workspaceWebhookService from '../services/workspaceWebhookService.js';
import providerGateway from '../services/aiProviders/providerGateway.js';
import graphMailClient from '../integrations/graphMailClient.js';
import availabilityService from '../services/availabilityService.js';
import settingsRepository from '../services/settingsRepository.js';
import { createFreshServiceClient } from '../integrations/freshservice.js';
import { fsGate } from '../services/fsModeService.js';
import { analyzeTicketActivities } from '../integrations/freshserviceTransformer.js';
import { convertToTimezone } from '../utils/timezone.js';
import { DEFAULT_ANTHROPIC_MODEL } from '../utils/anthropicModels.js';
import { normalizeAiModel, providerForModel } from '../utils/aiProviders.js';
import { attachSseDisconnectAbort } from '../utils/sseDisconnect.js';
import { requireReviewer, requireAdmin } from '../middleware/auth.js';
import appConfig from '../config/index.js';
// Flag-split assignment (Phase PA): the GET /config payload exposes BOTH sets.
// `skillHierarchyEnabled` (legacy name the frontend already reads) follows the
// FS-SYNC set — it gates the FS drift/sync migration toolbar. The canonical
// set ships alongside as `canonicalCategoriesEnabled` for canonical-only
// surfaces (e.g. the Reclassify batch UI).
import { isCanonicalCategoryWorkspace, isFsTaxonomySyncWorkspace } from '../utils/workspaceFeatureFlags.js';
import { getCategorySystem } from '../services/categorySystemSettingService.js';
import noiseCloseDigestService from '../services/noiseCloseDigestService.js';
import prisma from '../services/prisma.js';
import logger from '../utils/logger.js';
import { resolveApiPublicBase } from '../utils/apiPublicBase.js';
import { invalidateAiSuggestionSetting, isAiVisibilityLevel, levelFromConfig } from '../services/aiSuggestionVisibility.js';

const router = express.Router();
const ASSIGNMENT_STATS_TIMEZONE = 'America/Vancouver';
const ESCALATION_CHANNELS = new Set(['email', 'sms', 'whatsapp', 'phone_call']);
const PRIORITY_AUDIT_TRIGGERS = ['priority_assessment_after_hours', 'priority_assessment_only', 'priority_changed'];

// The FreshService webhook URL an admin pastes into FS: the API host this
// request came in on when it is a known one, else the configured API origin
// (4.4.24; before, any x-forwarded-host was echoed back unchecked).
function getRequestBaseUrl(req) {
  return resolveApiPublicBase(req);
}

async function getWebhookConfigExtras(req) {
  const workspace = await prisma.workspace.findUnique({
    where: { id: req.workspaceId },
    select: { slug: true, isActive: true },
  });
  return {
    workspaceSlug: workspace?.slug || null,
    workspaceActive: workspace?.isActive === true,
    webhookUrl: workspace?.slug
      ? workspaceWebhookService.buildWebhookUrl(getRequestBaseUrl(req), workspace.slug)
      : null,
    headerName: workspaceWebhookService.headerName,
    tokenQueryParam: 'token',
  };
}

function normalizeConfigStringArray(value) {
  if (value === undefined) return undefined;
  const rawValues = Array.isArray(value)
    ? value
    : String(value || '').split(/[\n,]+/);
  return [...new Set(
    rawValues
      .map((item) => String(item || '').trim())
      .filter(Boolean),
  )];
}

function normalizeEscalationChannels(value) {
  const channels = normalizeConfigStringArray(value);
  if (channels === undefined) return undefined;
  return channels.filter((channel) => ESCALATION_CHANNELS.has(channel));
}

// ROLE MODEL (QA 08-24 #3, v3.7.02): the Assignment Review PAGE is workspace-
// admin only, so its reads (queue, runs list/detail, freshness, audit, queued
// runs, competency technicians, FS domain) are requireAdmin. The TICKET-
// SURFACE AI path stays requireReviewer — reviewers approve/dismiss AI
// suggestions from the queue/detail: runs/:id/decide, ticket/:id/latest-run,
// ticket/:id/runs, ticket/:id/override-reason.
router.get('/freshservice-domain', requireAdmin, (req, res) => {
  const domain = appConfig.freshservice.domain;
  const fullDomain = domain?.includes('.freshservice.com') ? domain : domain ? `${domain}.freshservice.com` : null;
  res.json({ success: true, domain: fullDomain });
});

// ─── Assignment Config ──────────────────────────────────────────────────

/**
 * QA 12-03 #2: how many active technicians the AI can match tickets to — the
 * config panel warns when nobody has a competency yet. Two cheap counts; null
 * on any failure (the panel then shows no warning rather than a wrong one).
 */
export async function competencyCoverage(workspaceId) {
  try {
    const [activeTechnicians, withCompetencies] = await Promise.all([
      prisma.technician.count({ where: { workspaceId, isActive: true } }),
      // Only competencies in ACTIVE categories: a retired category matches nothing.
      prisma.technician.count({ where: { workspaceId, isActive: true, competencies: { some: { competencyCategory: { isActive: true } } } } }),
    ]);
    return { activeTechnicians, withCompetencies };
  } catch (err) {
    logger.warn(`Competency coverage count failed (ws ${workspaceId}): ${err.message}`);
    return null;
  }
}

router.get('/config', requireAdmin, asyncHandler(async (req, res) => {
  const [config, coverage] = await Promise.all([
    assignmentRepository.getConfig(req.workspaceId),
    competencyCoverage(req.workspaceId),
  ]);
  res.json({
    success: true,
    // QA 12-08 #5: the level as it applies today (a row that never chose one
    // derives it from the old switch), so the radio list shows the truth.
    data: config ? { ...config, aiVisibilityLevel: levelFromConfig(config) } : {
      aiVisibilityLevel: levelFromConfig(null),
      isEnabled: false,
      autoAssign: false,
      llmModel: DEFAULT_ANTHROPIC_MODEL,
      maxRecommendations: 3,
      scoringWeights: null,
      pollForUnassigned: true,
      pollMaxPerCycle: 5,
      monitoredMailbox: null,
      emailPollingEnabled: false,
      emailPollingIntervalSec: 60,
      lastEmailCheckAt: null,
      autoCloseNoise: false,
      duplicateBurstEnabled: true,
      dryRunMode: true,
      dailyReviewEnabled: false,
      dailyReviewRunHour: 18,
      dailyReviewRunMinute: 5,
      dailyReviewLookbackDays: 14,
      dailyReviewPreheatEnabled: false,
      priorityAssessmentEnabled: true,
      priorityWritebackEnabled: true,
      typeWritebackEnabled: false,
      priorityAssessmentAfterHoursEnabled: false,
      afterHoursUrgentEscalationEnabled: false,
      afterHoursUrgentEscalationChannels: [],
      afterHoursUrgentEscalationEmails: [],
      afterHoursUrgentEscalationPhones: [],
    },
    anthropicConfigured: providerGateway.isConfigured('anthropic'),
    openAiConfigured: providerGateway.isConfigured('openai'),
    graphConfigured: graphMailClient.isConfigured(),
    // QA 12-03 #2: { activeTechnicians, withCompetencies } or null.
    competencyCoverage: coverage,
    // Env-driven category-system flags, mirroring the backend service gates so
    // the UI can't drift from what the API allows (split in Phase PA):
    // - skillHierarchyEnabled (legacy name): FS taxonomy sync — gates the FS
    //   drift/sync migration toolbar and FS category write-back surfaces.
    // - canonicalCategoriesEnabled: internal canonical taxonomy — gates
    //   canonical-only tools like batch reclassification.
    skillHierarchyEnabled: isFsTaxonomySyncWorkspace(req.workspaceId),
    fsTaxonomySyncEnabled: isFsTaxonomySyncWorkspace(req.workspaceId),
    canonicalCategoriesEnabled: isCanonicalCategoryWorkspace(req.workspaceId),
    // QA 12-01 #1: the per-workspace switch. The caller is already an admin of
    // this workspace (requireAdmin), so only an env lock stops a change.
    categorySystem: (() => {
      const { mode, source } = getCategorySystem(req.workspaceId);
      return { mode, source, canChange: source !== 'env' };
    })(),
  });
}));

router.put('/config', requireAdmin, asyncHandler(async (req, res) => {
  const {
    isEnabled, autoAssign, llmModel, maxRecommendations,
    scoringWeights, classificationPrompt, categorizationPrompt,
    recommendationPrompt, pollForUnassigned, pollMaxPerCycle,
    monitoredMailbox, emailPollingEnabled, emailPollingIntervalSec,
    autoCloseNoise, duplicateBurstEnabled, dryRunMode, excludedGroupIds, observeOnlyGroupIds, autoCategorizeEnabled,
    noiseGuidance,
    competencyFeedbackEnabled,
    observeCategoryWritebackEnabled,
    dailyReviewEnabled, dailyReviewRunHour, dailyReviewRunMinute, dailyReviewLookbackDays,
    dailyReviewPreheatEnabled, priorityAssessmentEnabled, priorityWritebackEnabled,
    typeWritebackEnabled, aiSuggestionsForBasic, aiVisibilityLevel,
    priorityAssessmentAfterHoursEnabled,
    afterHoursUrgentEscalationEnabled, afterHoursUrgentEscalationChannels,
    afterHoursUrgentEscalationEmails, afterHoursUrgentEscalationPhones,
  } = req.body;

  const data = {};
  if (isEnabled !== undefined) data.isEnabled = isEnabled;
  if (autoAssign !== undefined) data.autoAssign = autoAssign;
  if (llmModel !== undefined) data.llmModel = normalizeAiModel(llmModel, providerForModel(llmModel) || 'anthropic');
  if (maxRecommendations !== undefined) data.maxRecommendations = maxRecommendations;
  if (scoringWeights !== undefined) data.scoringWeights = scoringWeights;
  if (classificationPrompt !== undefined) data.classificationPrompt = classificationPrompt;
  if (categorizationPrompt !== undefined) data.categorizationPrompt = categorizationPrompt;
  if (recommendationPrompt !== undefined) data.recommendationPrompt = recommendationPrompt;
  if (pollForUnassigned !== undefined) data.pollForUnassigned = pollForUnassigned;
  if (pollMaxPerCycle !== undefined) data.pollMaxPerCycle = pollMaxPerCycle;
  if (monitoredMailbox !== undefined) data.monitoredMailbox = monitoredMailbox || null;
  if (emailPollingEnabled !== undefined) data.emailPollingEnabled = emailPollingEnabled;
  if (emailPollingIntervalSec !== undefined) data.emailPollingIntervalSec = emailPollingIntervalSec;
  if (autoCloseNoise !== undefined) data.autoCloseNoise = autoCloseNoise;
  // Per-workspace noise guidance (QA 09-05, option 2). Empty string clears it
  // back to the built-in guidance; capped so a paste can't bloat every prompt.
  if (noiseGuidance !== undefined) {
    const trimmed = String(noiseGuidance || '').trim();
    data.noiseGuidance = trimmed ? trimmed.slice(0, 4000) : null;
  }
  if (duplicateBurstEnabled !== undefined) data.duplicateBurstEnabled = !!duplicateBurstEnabled;
  if (autoCategorizeEnabled !== undefined) data.autoCategorizeEnabled = !!autoCategorizeEnabled;
  if (competencyFeedbackEnabled !== undefined) data.competencyFeedbackEnabled = !!competencyFeedbackEnabled;
  if (observeCategoryWritebackEnabled !== undefined) data.observeCategoryWritebackEnabled = !!observeCategoryWritebackEnabled;
  if (dryRunMode !== undefined) data.dryRunMode = dryRunMode;
  if (dailyReviewEnabled !== undefined) data.dailyReviewEnabled = dailyReviewEnabled;
  if (dailyReviewRunHour !== undefined) data.dailyReviewRunHour = Math.max(0, Math.min(23, parseInt(dailyReviewRunHour, 10) || 0));
  if (dailyReviewRunMinute !== undefined) data.dailyReviewRunMinute = Math.max(0, Math.min(59, parseInt(dailyReviewRunMinute, 10) || 0));
  if (dailyReviewLookbackDays !== undefined) data.dailyReviewLookbackDays = Math.max(1, Math.min(90, parseInt(dailyReviewLookbackDays, 10) || 14));
  if (dailyReviewPreheatEnabled !== undefined) data.dailyReviewPreheatEnabled = !!dailyReviewPreheatEnabled;
  if (priorityAssessmentEnabled !== undefined) {
    data.priorityAssessmentEnabled = !!priorityAssessmentEnabled;
  }
  // QA 12-08 #5: the level keeps the old switch truthful (level > 0 =
  // suggestions shown). When a save carries both and they disagree (a stale
  // tab), the switch wins: OFF → Hidden; ON with Hidden → derived from the
  // switch again. The old switch alone (an older client) clears the level too.
  if (aiVisibilityLevel !== undefined && aiVisibilityLevel !== null) {
    let level = Number(aiVisibilityLevel);
    if (!isAiVisibilityLevel(level)) {
      return res.status(400).json({ success: false, message: 'aiVisibilityLevel must be 0, 1, 2 or 3' });
    }
    if (aiSuggestionsForBasic !== undefined && !!aiSuggestionsForBasic !== level > 0) {
      level = aiSuggestionsForBasic ? null : 0;
    }
    data.aiVisibilityLevel = level;
    data.aiSuggestionsForBasic = level === null ? true : level > 0;
  } else if (aiSuggestionsForBasic !== undefined) {
    data.aiSuggestionsForBasic = !!aiSuggestionsForBasic;
    data.aiVisibilityLevel = null;
  }
  if (priorityWritebackEnabled !== undefined) {
    data.priorityWritebackEnabled = !!priorityWritebackEnabled;
  }
  if (typeWritebackEnabled !== undefined) {
    data.typeWritebackEnabled = !!typeWritebackEnabled;
  }
  if (priorityAssessmentAfterHoursEnabled !== undefined) {
    data.priorityAssessmentAfterHoursEnabled = !!priorityAssessmentAfterHoursEnabled;
  }
  if (afterHoursUrgentEscalationEnabled !== undefined) {
    data.afterHoursUrgentEscalationEnabled = !!afterHoursUrgentEscalationEnabled;
  }
  if (afterHoursUrgentEscalationChannels !== undefined) {
    data.afterHoursUrgentEscalationChannels = normalizeEscalationChannels(afterHoursUrgentEscalationChannels);
  }
  if (afterHoursUrgentEscalationEmails !== undefined) {
    data.afterHoursUrgentEscalationEmails = normalizeConfigStringArray(afterHoursUrgentEscalationEmails);
  }
  if (afterHoursUrgentEscalationPhones !== undefined) {
    data.afterHoursUrgentEscalationPhones = normalizeConfigStringArray(afterHoursUrgentEscalationPhones);
  }
  if (excludedGroupIds !== undefined) {
    // Defensive normalization: accept array of numbers or numeric strings,
    // coerce to ints, dedupe. Postgres Int[] rejects non-int values.
    data.excludedGroupIds = Array.isArray(excludedGroupIds)
      ? [...new Set(excludedGroupIds.map((v) => parseInt(v)).filter((v) => Number.isInteger(v) && v > 0))]
      : [];
  }
  if (observeOnlyGroupIds !== undefined) {
    data.observeOnlyGroupIds = Array.isArray(observeOnlyGroupIds)
      ? [...new Set(observeOnlyGroupIds.map((v) => parseInt(v)).filter((v) => Number.isInteger(v) && v > 0))]
      : [];
  }

  const config = await assignmentRepository.upsertConfig(req.workspaceId, data);
  // The AI-suggestion switch is cached briefly for ticket reads; a save applies now.
  if (data.aiSuggestionsForBasic !== undefined || data.aiVisibilityLevel !== undefined) invalidateAiSuggestionSetting(req.workspaceId);

  // monitoredMailbox / emailPollingEnabled / emailPollingIntervalSec are still
  // persisted above (retire-don't-delete, MB-1f) but no longer start or stop
  // anything: the legacy emailPollingService is retired — inbound mail is
  // owned by Settings → Ticket Mailboxes (mailboxIngestService).

  res.json({ success: true, data: config });
}));

/**
 * List all FreshService groups for the workspace. Used by the assignment
 * config UI to populate the "exclude from auto-assign" picker. Live fetch
 * from FS each time — no local cache, since group lists are short and rarely
 * changing, and this endpoint is only hit when the admin opens the config tab.
 */
router.get('/groups', requireAdmin, asyncHandler(async (req, res) => {
  // FreshService switch: Off → the groups Ticket Pulse already holds (the
  // exclusion list keys on FreshService group ids, so those with one).
  if (!(await fsGate(req.workspaceId, 'groups'))) {
    const ws = await prisma.workspace.findUnique({ where: { id: req.workspaceId }, select: { freshserviceWorkspaceId: true } });
    // Never connected (FS id 0): no FreshService groups belong here, as before.
    if (isFreshServiceUnlinked(ws)) return res.json({ success: true, data: [] });
    const rows = await prisma.group.findMany({
      where: { workspaceId: req.workspaceId, isActive: true, freshserviceId: { not: null } },
      select: { freshserviceId: true, name: true, _count: { select: { members: true } } },
      orderBy: { name: 'asc' },
    });
    const data = rows.map((g) => ({
      id: Number(g.freshserviceId),
      name: g.name || `Group #${g.freshserviceId}`,
      agentCount: g._count?.members ?? 0,
      observerCount: 0,
      leaderCount: 0,
      source: 'ticketpulse',
    }));
    return res.json({ success: true, data, freshserviceOff: true });
  }
  const fsConfig = await settingsRepository.getFreshServiceConfigForWorkspace(req.workspaceId);
  if (!fsConfig?.domain || !fsConfig?.apiKey) {
    return res.status(400).json({ success: false, message: 'FreshService not configured for this workspace' });
  }
  const workspace = await prisma.workspace.findUnique({
    where: { id: req.workspaceId },
    select: { freshserviceWorkspaceId: true },
  });
  // QA 11-24 #4 review: no FS link → no FreshService groups belong here (an
  // empty filter would list every group in the account).
  if (isFreshServiceUnlinked(workspace)) return res.json({ success: true, data: [] });
  const client = createFreshServiceClient(fsConfig.domain, fsConfig.apiKey);
  const filters = workspace?.freshserviceWorkspaceId
    ? { workspace_id: Number(workspace.freshserviceWorkspaceId) }
    : {};
  try {
    const groups = await client.listGroups(filters);
    // Trim to just what the picker needs. The FreshService API response uses
    // `members` for the list of agent IDs on a group (not `agent_ids` as
    // Freshdesk does and as the in-code comments previously assumed). We read
    // both for safety — if FS ever flips back or a future API version returns
    // the older shape, the picker still shows accurate counts.
    const trimmed = groups.map((g) => {
      const memberIds = Array.isArray(g.members)
        ? g.members
        : Array.isArray(g.agent_ids) ? g.agent_ids : [];
      const observerIds = Array.isArray(g.observers) ? g.observers : [];
      const leaderIds = Array.isArray(g.leaders) ? g.leaders : [];
      return {
        id: Number(g.id),
        name: g.name || `Group #${g.id}`,
        agentCount: memberIds.length,
        observerCount: observerIds.length,
        leaderCount: leaderIds.length,
      };
    }).sort((a, b) => a.name.localeCompare(b.name));
    res.json({ success: true, data: trimmed });
  } catch (err) {
    logger.error('Failed to list FreshService groups', { workspaceId: req.workspaceId, error: err.message });
    res.status(502).json({ success: false, message: `Could not fetch groups from FreshService: ${err.message}` });
  }
}));

// ─── FreshService Webhook Config ────────────────────────────────────────

router.get('/webhook-config', requireAdmin, asyncHandler(async (req, res) => {
  const extras = await getWebhookConfigExtras(req);
  const config = await workspaceWebhookService.getConfig(req.workspaceId, extras);
  res.json({ success: true, data: config });
}));

router.put('/webhook-config', requireAdmin, asyncHandler(async (req, res) => {
  const extras = await getWebhookConfigExtras(req);
  const config = await workspaceWebhookService.updateConfig(req.workspaceId, {
    enabled: req.body?.enabled,
  }, extras);
  res.json({ success: true, data: config });
}));

router.post('/webhook-config/rotate', requireAdmin, asyncHandler(async (req, res) => {
  const extras = await getWebhookConfigExtras(req);
  const config = await workspaceWebhookService.rotateSecret(req.workspaceId, extras);
  res.json({ success: true, data: config });
}));

router.post('/webhook-config/test', requireAdmin, asyncHandler(async (req, res) => {
  const extras = await getWebhookConfigExtras(req);
  const config = await workspaceWebhookService.getConfig(req.workspaceId, extras);
  const issues = [];
  if (!extras.workspaceActive) issues.push('workspace_inactive');
  if (!config.enabled) issues.push('webhook_disabled');
  if (!config.hasSecret) issues.push('secret_missing');
  if (!config.webhookUrl) issues.push('webhook_url_unavailable');

  res.json({
    success: issues.length === 0,
    data: {
      ok: issues.length === 0,
      issues,
      webhookUrl: config.webhookUrl,
      headerName: config.headerName,
      hasSecret: config.hasSecret,
      enabled: config.enabled,
    },
  });
}));

// ─── Pipeline Runs ──────────────────────────────────────────────────────

router.get('/queued', requireAdmin, asyncHandler(async (req, res) => {
  // limit defaults to 500 (was 50, which silently truncated large queues
  // and hid that the queue had problems). Also return totalCount so the UI
  // can warn when the queue exceeds the display cap.
  const limit = Math.min(Math.max(parseInt(req.query.limit) || 500, 1), 2000);

  const [runs, totalCount] = await Promise.all([
    assignmentRepository.listQueuedRuns(req.workspaceId, limit),
    assignmentRepository.countQueuedRuns(req.workspaceId),
  ]);
  res.json({
    success: true,
    data: runs,
    total: runs.length,
    totalCount,
    truncated: runs.length < totalCount,
    reconciliation: null,
  });
}));

// ─── Queue Pruning ──────────────────────────────────────────────────────
// Mark stale queued runs as skipped_stale if the underlying ticket is no
// longer eligible for assignment (closed, deleted, or assigned). FreshService
// live checks are intentionally batch-limited here; scheduled reconciliation
// and drain-time validation provide the deeper safety net.
router.post('/queued/prune', requireAdmin, asyncHandler(async (req, res) => {
  const result = await assignmentPipelineService.reconcileQueuedRuns(req.workspaceId, {
    limit: 40,
    source: 'assignment-queued-prune',
  });
  logger.info('Queue pruned', { workspaceId: req.workspaceId, ...result });
  res.json({ success: true, data: result });
}));

router.get('/queue-status', requireAdmin, asyncHandler(async (req, res) => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: req.workspaceId },
    select: { defaultTimezone: true },
  });
  const tz = workspace?.defaultTimezone || 'America/Vancouver';
  const bh = await availabilityService.isBusinessHours(new Date(), tz, req.workspaceId);
  const queuedCount = await assignmentRepository.countQueuedRuns(req.workspaceId);

  let nextWindow = null;
  if (!bh.isBusinessHours) {
    const now = new Date();
    const hours = await availabilityService.getBusinessHours(req.workspaceId);
    const enabledDays = hours.filter((h) => h.isEnabled).sort((a, b) => a.dayOfWeek - b.dayOfWeek);

    if (enabledDays.length > 0) {
      const { toZonedTime } = await import('date-fns-tz');
      const zoned = toZonedTime(now, tz);
      const todayDow = zoned.getDay();
      const currentMinutes = zoned.getHours() * 60 + zoned.getMinutes();

      for (let offset = 0; offset < 7; offset++) {
        const checkDow = (todayDow + offset) % 7;
        const dayConfig = enabledDays.find((d) => d.dayOfWeek === checkDow);
        if (!dayConfig) continue;

        const [sh, sm] = dayConfig.startTime.split(':').map(Number);
        const startMinutes = sh * 60 + sm;

        if (offset === 0 && currentMinutes >= startMinutes) continue;

        const daysUntil = offset;
        const dayNames = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

        const hour12 = sh === 0 ? 12 : sh > 12 ? sh - 12 : sh;
        const ampm = sh >= 12 ? 'PM' : 'AM';
        const timeLabel = sm > 0 ? `${hour12}:${String(sm).padStart(2, '0')} ${ampm}` : `${hour12} ${ampm}`;

        const TZ_ABBREV = {
          'America/Los_Angeles': 'PT', 'America/Vancouver': 'PT',
          'America/Denver': 'MT', 'America/Edmonton': 'MT', 'America/Calgary': 'MT',
          'America/Chicago': 'CT', 'America/Winnipeg': 'CT',
          'America/New_York': 'ET', 'America/Toronto': 'ET',
          'America/Halifax': 'AT', 'America/St_Johns': 'NT',
        };
        const tzAbbrev = TZ_ABBREV[tz] || tz.replace('America/', '');

        nextWindow = {
          dayName: dayNames[checkDow],
          startTime: dayConfig.startTime,
          timeLabel,
          timezone: tz,
          tzAbbrev,
          daysUntil,
          label: daysUntil === 0
            ? `Today at ${timeLabel} ${tzAbbrev}`
            : daysUntil === 1
              ? `Tomorrow at ${timeLabel} ${tzAbbrev}`
              : `${dayNames[checkDow]} at ${timeLabel} ${tzAbbrev}`,
        };
        break;
      }
    }
  }

  // Pull the workspace's assignment config + today's pipeline stats so the
  // Review Queue can render a richer empty-state when auto-assign is on
  // (instead of a sad "no tickets" placeholder). Both are cheap — single
  // row read for config, one groupBy + one count for stats.
  const cfg = await assignmentRepository.getConfig(req.workspaceId);
  const { getTodayStats } = await import('../services/assignmentDailyStats.js');
  const today = await getTodayStats(req.workspaceId, ASSIGNMENT_STATS_TIMEZONE);

  res.json({
    success: true,
    data: {
      isBusinessHours: bh.isBusinessHours,
      reason: bh.reason,
      timezone: tz,
      queuedCount,
      nextWindow,
      autoAssign: !!cfg?.autoAssign,
      autoCloseNoise: !!cfg?.autoCloseNoise,
      noiseGuidance: cfg?.noiseGuidance || '',
      pipelineEnabled: !!cfg?.isEnabled,
      dryRunMode: !!cfg?.dryRunMode,
      excludedGroupCount: Array.isArray(cfg?.excludedGroupIds) ? cfg.excludedGroupIds.length : 0,
      today,
    },
  });
}));

// QA 11-24 #4 review: refused (409) for a workspace with no FreshService link.
router.post('/sync-now', requireAdmin, requireFreshServiceLink, asyncHandler(async (req, res) => {
  const lookbackMinutes = parseInt(req.query.lookbackMinutes || req.body?.lookbackMinutes, 10) || 90;
  const maxTickets = parseInt(req.query.maxTickets || req.body?.maxTickets, 10) || 50;
  const maxPipelineRuns = parseInt(req.query.maxPipelineRuns || req.body?.maxPipelineRuns, 10) || 10;

  const result = await syncService.syncAssignmentCandidatesNow(req.workspaceId, {
    lookbackMinutes,
    maxTickets,
    maxPipelineRuns,
  });

  res.json({ success: true, data: result });
}));

router.post('/runs/:id/run-now', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id);
  const stream = req.query.stream === 'true';

  const run = await assignmentRepository.getPipelineRun(runId);
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Run belongs to a different workspace' });
  }
  if (run.status !== 'queued') {
    return res.status(400).json({ success: false, message: `Run is not queued (status: ${run.status})` });
  }

  const claimed = await assignmentRepository.claimQueuedRun(runId);
  if (!claimed) {
    return res.status(409).json({ success: false, message: 'Run already claimed by another process' });
  }

  const validation = await assignmentPipelineService.validateQueuedRun(run);
  if (!validation.valid) {
    await assignmentRepository.markRunSkippedStale(runId, validation.reason);
    if (stream) {
      // Open the SSE response just long enough to deliver the stale reason and
      // a terminal event, so the live view can show "Skipped: <reason>" instead
      // of dying on a 409 the EventSource can't read.
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      res.flushHeaders();
      res.write(`data: ${JSON.stringify({ type: 'error', message: `Skipped: ${validation.reason}`, code: 'skipped_stale' })}\n\n`);
      res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
      return res.end();
    }
    return res.status(409).json({ success: false, message: validation.reason });
  }

  if (!stream) {
    res.status(202).json({ success: true, message: 'Run promoted to immediate execution' });
    assignmentPipelineService._executeRun(runId, run.ticketId, run.workspaceId, 'manual', Date.now(), () => {}, null).catch((error) => {
      logger.error('Run-now execution failed', { runId, error: error.message });
    });
    return;
  }

  // SSE streaming mode — mirrors the manual /trigger?stream=true contract so
  // the existing LivePipelineView component can be reused unchanged.
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  const abortController = new AbortController();
  let clientDisconnected = false;
  const markSseEnding = attachSseDisconnectAbort({
    req,
    res,
    abortController,
    onDisconnect: () => {
      clientDisconnected = true;
      logger.debug('SSE client disconnected during run-now', { runId });
    },
  });

  const onEvent = (event) => {
    if (clientDisconnected) return;
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      clientDisconnected = true;
      abortController.abort();
    }
  };

  try {
    await assignmentPipelineService._executeRun(runId, run.ticketId, run.workspaceId, 'manual', Date.now(), onEvent, abortController.signal);
  } catch (error) {
    logger.error('Run-now stream execution failed', { runId, error: error.message });
    if (!clientDisconnected) {
      res.write(`data: ${JSON.stringify({ type: 'error', message: error.message })}\n\n`);
    }
  }

  if (!clientDisconnected) {
    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
    markSseEnding();
    res.end();
  }
}));

// Parse a comma-separated query param into an array of trimmed non-empty strings.
// Returns undefined when the param is missing or yields no values, so downstream
// repository code can rely on `if (param)` to mean "filter requested".
function parseCsv(raw) {
  if (!raw || typeof raw !== 'string') return undefined;
  const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

// Parse CSV of integers, dropping any non-numeric entries. Same undefined-when-empty contract.
function parseCsvInt(raw) {
  const parts = parseCsv(raw);
  if (!parts) return undefined;
  const ints = parts.map((p) => parseInt(p, 10)).filter((n) => Number.isFinite(n));
  return ints.length > 0 ? ints : undefined;
}

function parseIngestSources(raw) {
  const allowed = new Set(['webhook', 'poll', 'manual', 'rebound']);
  const parts = parseCsv(raw)?.filter((part) => allowed.has(part));
  return parts && parts.length > 0 ? parts : undefined;
}

// Sanitize free-text search to keep accidental load-balancer rejection at bay.
// 200 chars is more than enough for ticket subject / requester name / #ID.
function parseSearch(raw) {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim().slice(0, 200);
  return trimmed || undefined;
}

function parseAuditSince(range, explicitSince) {
  if (explicitSince) {
    const parsed = new Date(explicitSince);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  const now = Date.now();
  if (range === '24h') return new Date(now - 24 * 60 * 60 * 1000);
  if (range === '7d') return new Date(now - 7 * 24 * 60 * 60 * 1000);
  if (range === '90d') return new Date(now - 90 * 24 * 60 * 60 * 1000);
  if (range === 'all') return undefined;
  return new Date(now - 30 * 24 * 60 * 60 * 1000);
}

function parseSearchId(search) {
  if (!search) return null;
  const numeric = String(search).trim().replace(/^#/, '');
  if (!/^\d{1,15}$/.test(numeric)) return null;
  const intId = parseInt(numeric, 10);
  return Number.isSafeInteger(intId) ? intId : null;
}

function buildAuditTicketSearch(search) {
  if (!search) return null;
  const id = parseSearchId(search);
  const ticketOr = [
    { subject: { contains: search, mode: 'insensitive' } },
    { requester: { is: { name: { contains: search, mode: 'insensitive' } } } },
    { requester: { is: { email: { contains: search, mode: 'insensitive' } } } },
    { requester: { is: { department: { contains: search, mode: 'insensitive' } } } },
  ];
  if (id) {
    ticketOr.push({ freshserviceTicketId: BigInt(id) });
  }
  return { OR: ticketOr };
}

function buildAuditSearchWhere(search) {
  const ticketSearch = buildAuditTicketSearch(search);
  if (!ticketSearch) return null;
  const id = parseSearchId(search);
  const or = [{ ticket: { is: ticketSearch } }];
  if (id) or.push({ id });
  return { OR: or };
}

function compactAnd(clauses) {
  const filtered = clauses.filter(Boolean);
  return filtered.length > 1 ? { AND: filtered } : filtered[0] || {};
}

router.get('/queue', requireAdmin, asyncHandler(async (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const offset = parseInt(req.query.offset) || 0;
  const assignmentStatus = ['unassigned', 'outside_assigned', 'all'].includes(req.query.assignmentStatus)
    ? req.query.assignmentStatus
    : 'all';
  const ticketStatus = ['all', 'active', 'in_progress', 'pending', 'closed_resolved', 'deleted'].includes(req.query.ticketStatus)
    ? req.query.ticketStatus
    : 'all';
  const { since, sinceField } = req.query;
  const result = await assignmentRepository.getPendingQueue(req.workspaceId, {
    limit,
    offset,
    assignmentStatus,
    ticketStatus,
    since,
    sinceField,
    priorities: parseCsvInt(req.query.priorities),
    prioritySource: req.query.prioritySource === 'assessed' ? 'assessed' : 'freshservice',
    statuses: parseCsv(req.query.statuses),
    assignedTechIds: parseCsvInt(req.query.assignedTechIds),
    reboundFromTechIds: parseCsvInt(req.query.reboundFromTechIds),
    ingestSources: parseIngestSources(req.query.ingestSources),
    search: parseSearch(req.query.search),
  });
  res.json({ success: true, ...result });
}));

router.get('/runs', requireAdmin, asyncHandler(async (req, res) => {
  const limit = parseInt(req.query.limit) || 50;
  const offset = parseInt(req.query.offset) || 0;
  const { status, decision, since, sinceField, decisions } = req.query;
  const decisionsArr = decisions ? decisions.split(',') : undefined;
  const ticketStatus = ['all', 'active', 'in_progress', 'pending', 'closed_resolved', 'deleted'].includes(req.query.ticketStatus)
    ? req.query.ticketStatus
    : undefined;
  const result = await assignmentRepository.getPipelineRuns(req.workspaceId, {
    limit,
    offset,
    status,
    decision,
    since,
    sinceField,
    decisions: decisionsArr,
    ticketStatus,
    priorities: parseCsvInt(req.query.priorities),
    prioritySource: req.query.prioritySource === 'assessed' ? 'assessed' : 'freshservice',
    statuses: parseCsv(req.query.statuses),
    assignedTechIds: parseCsvInt(req.query.assignedTechIds),
    reboundFromTechIds: parseCsvInt(req.query.reboundFromTechIds),
    ingestSources: parseIngestSources(req.query.ingestSources),
    search: parseSearch(req.query.search),
    // MEGA 11-14 Part B: settled suggestions are left out unless asked for.
    includeSettled: req.query.includeSettled === '1' || req.query.includeSettled === 'true',
  });
  res.json({ success: true, ...result });
}));

// ─── Settled suggestions (MEGA 11-14 Part B) ────────────────────────────
// The review queue now settles itself when a ticket gets an owner, closes or
// is removed. These two clear what was left from before: how many there are,
// and one click that settles them through the same code. Admin only (the
// whole page is), idempotent: a second click finds nothing to do.
router.get('/settled-backlog', requireAdmin, asyncHandler(async (req, res) => {
  const { default: settle } = await import('../services/reviewQueueSettleService.js');
  const count = await settle.countBacklog(req.workspaceId);
  res.json({ success: true, data: { count } });
}));

router.post('/settled-backlog/clear', requireAdmin, asyncHandler(async (req, res) => {
  const { default: settle } = await import('../services/reviewQueueSettleService.js');
  const user = req.session?.user ?? req.user;
  const result = await settle.clearBacklog(req.workspaceId, {
    actor: user?.email ? { email: user.email, name: user.name || user.email } : null,
  });
  res.json({ success: true, data: result });
}));

router.get('/audit/priority-alerts', requireAdmin, asyncHandler(async (req, res) => {
  const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);
  const offset = Math.max(parseInt(req.query.offset, 10) || 0, 0);
  const pageWindow = offset + limit;
  const since = parseAuditSince(req.query.range, req.query.since);
  const search = parseSearch(req.query.search);
  const recordType = [
    'all',
    'priority_decision',
    'freshservice_change',
    'after_hours',
    'alert_delivery',
    'writeback',
  ].includes(req.query.recordType) ? req.query.recordType : 'all';
  const priorities = parseCsvInt(req.query.priorities);
  const alertStatuses = parseCsv(req.query.alertStatuses);
  const channels = parseCsv(req.query.channels);
  const writebackStatuses = parseCsv(req.query.writebackStatuses);

  let includeRuns = true;
  let includeEvents = true;
  const runOnlyClauses = [];
  const eventOnlyClauses = [];

  if (recordType === 'priority_decision') includeEvents = false;
  if (recordType === 'freshservice_change') includeRuns = false;
  if (recordType === 'after_hours') {
    includeEvents = false;
    runOnlyClauses.push({ triggerSource: 'priority_assessment_after_hours' });
  }
  if (recordType === 'alert_delivery') {
    runOnlyClauses.push({ notificationDeliveries: { some: {} } });
    eventOnlyClauses.push({ notificationDeliveries: { some: {} } });
  }
  if (recordType === 'writeback') {
    includeEvents = false;
    runOnlyClauses.push({
      OR: [
        { priorityWritebackStatus: { not: null } },
        { ticketTypeWritebackStatus: { not: null } },
      ],
    });
  }
  if (writebackStatuses) {
    includeEvents = false;
    runOnlyClauses.push({
      OR: [
        { priorityWritebackStatus: { in: writebackStatuses } },
        { ticketTypeWritebackStatus: { in: writebackStatuses } },
      ],
    });
  }

  const ticketSelect = {
    id: true,
    freshserviceTicketId: true,
    subject: true,
    status: true,
    priority: true,
    assessedPriority: true,
    assessedPriorityId: true,
    priorityRationale: true,
    priorityConfidence: true,
    priorityEvidence: true,
    priorityAssessedAt: true,
    ticketType: true,
    assessedTicketType: true,
    ticketTypeRationale: true,
    ticketTypeConfidence: true,
    ticketTypeAssessedAt: true,
    createdAt: true,
    requester: { select: { name: true, email: true, department: true } },
    assignedTech: { select: { id: true, name: true } },
  };
  const notificationSelect = {
    id: true,
    channel: true,
    status: true,
    assessedPriority: true,
    recipient: true,
    provider: true,
    providerMessageId: true,
    retryCount: true,
    error: true,
    payload: true,
    queuedAt: true,
    sentAt: true,
    createdAt: true,
    updatedAt: true,
  };

  const runClauses = [
    {
      workspaceId: req.workspaceId,
      OR: [
        { triggerSource: { in: PRIORITY_AUDIT_TRIGGERS } },
        { priorityWritebackStatus: { not: null } },
        { ticketTypeWritebackStatus: { not: null } },
        { notificationDeliveries: { some: {} } },
      ],
    },
    since ? { createdAt: { gte: since } } : null,
    priorities ? {
      ticket: {
        is: {
          OR: [
            { assessedPriorityId: { in: priorities } },
            { priority: { in: priorities } },
          ],
        },
      },
    } : null,
    alertStatuses ? { notificationDeliveries: { some: { status: { in: alertStatuses } } } } : null,
    channels ? { notificationDeliveries: { some: { channel: { in: channels } } } } : null,
    buildAuditSearchWhere(search),
    ...runOnlyClauses,
  ];
  const eventClauses = [
    { workspaceId: req.workspaceId },
    since ? { detectedAt: { gte: since } } : null,
    priorities ? {
      OR: [
        { toPriorityId: { in: priorities } },
        { ticket: { is: { assessedPriorityId: { in: priorities } } } },
      ],
    } : null,
    alertStatuses ? { notificationDeliveries: { some: { status: { in: alertStatuses } } } } : null,
    channels ? { notificationDeliveries: { some: { channel: { in: channels } } } } : null,
    buildAuditSearchWhere(search),
    ...eventOnlyClauses,
  ];
  const auditWhere = includeRuns ? compactAnd(runClauses) : { id: -1 };
  const priorityEventWhere = includeEvents ? compactAnd(eventClauses) : { id: -1 };
  const deliveryOr = [];
  if (includeRuns) deliveryOr.push({ pipelineRun: { is: auditWhere } });
  if (includeEvents) deliveryOr.push({ priorityEvent: { is: priorityEventWhere } });
  const deliveryWhere = deliveryOr.length > 0 ? compactAnd([
    { workspaceId: req.workspaceId },
    { OR: deliveryOr },
    alertStatuses ? { status: { in: alertStatuses } } : null,
    channels ? { channel: { in: channels } } : null,
  ]) : { id: -1 };

  const [runItems, runTotal, eventItems, eventTotal, priorityProcessed, urgentRuns, urgentPriorityChanges, deliveryStatuses] = await Promise.all([
    includeRuns ? prisma.assignmentPipelineRun.findMany({
      where: auditWhere,
      include: {
        ticket: { select: ticketSelect },
        assignedTech: { select: { id: true, name: true, email: true } },
        notificationDeliveries: {
          orderBy: { queuedAt: 'asc' },
          select: notificationSelect,
        },
        steps: {
          where: { stepName: 'after_hours_urgent_escalation' },
          orderBy: { stepNumber: 'asc' },
          select: {
            id: true,
            stepName: true,
            status: true,
            output: true,
            errorMessage: true,
            createdAt: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      take: pageWindow,
    }) : Promise.resolve([]),
    includeRuns ? prisma.assignmentPipelineRun.count({ where: auditWhere }) : Promise.resolve(0),
    includeEvents ? prisma.ticketPriorityEvent.findMany({
      where: priorityEventWhere,
      include: {
        ticket: { select: ticketSelect },
        notificationDeliveries: {
          orderBy: { queuedAt: 'asc' },
          select: notificationSelect,
        },
      },
      orderBy: { detectedAt: 'desc' },
      take: pageWindow,
    }) : Promise.resolve([]),
    includeEvents ? prisma.ticketPriorityEvent.count({ where: priorityEventWhere }) : Promise.resolve(0),
    includeRuns ? prisma.assignmentPipelineRun.count({
      where: compactAnd([auditWhere, { ticket: { is: { assessedPriority: { not: null } } } }]),
    }) : Promise.resolve(0),
    includeRuns ? prisma.assignmentPipelineRun.count({
      where: compactAnd([auditWhere, { ticket: { is: { assessedPriority: 'Urgent' } } }]),
    }) : Promise.resolve(0),
    includeEvents ? prisma.ticketPriorityEvent.count({
      where: compactAnd([priorityEventWhere, { toPriorityLabel: 'Urgent' }]),
    }) : Promise.resolve(0),
    prisma.notificationDelivery.groupBy({
      by: ['status'],
      where: deliveryWhere,
      _count: { _all: true },
    }),
  ]);

  const normalizedRunItems = runItems.map((item) => ({ ...item, auditKind: 'pipeline_run' }));
  const normalizedEventItems = eventItems.map((event) => ({
    id: event.id,
    auditKind: 'priority_event',
    ticketId: event.ticketId,
    workspaceId: event.workspaceId,
    triggerSource: event.source,
    status: event.status,
    decision: null,
    createdAt: event.detectedAt,
    updatedAt: event.updatedAt,
    priorityWritebackStatus: null,
    priorityWritebackError: null,
    ticketTypeWritebackStatus: null,
    ticketTypeWritebackError: null,
    ticketTypeWritebackPayload: null,
    notificationDeliveries: event.notificationDeliveries || [],
    steps: [],
    ticket: event.ticket,
    priorityEvent: {
      id: event.id,
      eventType: event.eventType,
      source: event.source,
      fromPriorityId: event.fromPriorityId,
      fromPriorityLabel: event.fromPriorityLabel,
      toPriorityId: event.toPriorityId,
      toPriorityLabel: event.toPriorityLabel,
      direction: event.direction,
      detectedAt: event.detectedAt,
      sourceUpdatedAt: event.sourceUpdatedAt,
      status: event.status,
      skipReason: event.skipReason,
      notificationSummary: event.notificationSummary,
      reassessmentRunId: event.reassessmentRunId,
    },
    reassessmentRunId: event.reassessmentRunId,
  }));
  const items = [...normalizedRunItems, ...normalizedEventItems]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(offset, offset + limit);

  const ticketIds = [...new Set(items.map((item) => item.ticketId).filter(Boolean))];
  const oldestAuditCreatedAt = items.reduce((oldest, item) => (
    !oldest || item.createdAt < oldest ? item.createdAt : oldest
  ), null);
  const reassessmentRunIds = [...new Set(items
    .filter((item) => item.auditKind === 'priority_event' && item.reassessmentRunId)
    .map((item) => item.reassessmentRunId))];
  const relatedRuns = ticketIds.length > 0 && oldestAuditCreatedAt
    ? await prisma.assignmentPipelineRun.findMany({
      where: {
        workspaceId: req.workspaceId,
        ticketId: { in: ticketIds },
        triggerSource: { notIn: PRIORITY_AUDIT_TRIGGERS },
        createdAt: { gte: oldestAuditCreatedAt },
      },
      select: {
        id: true,
        ticketId: true,
        status: true,
        decision: true,
        triggerSource: true,
        queuedAt: true,
        queuedReason: true,
        claimedAt: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: { createdAt: 'asc' },
    })
    : [];
  const reassessmentRuns = reassessmentRunIds.length > 0
    ? await prisma.assignmentPipelineRun.findMany({
      where: { id: { in: reassessmentRunIds } },
      select: {
        id: true,
        ticketId: true,
        status: true,
        decision: true,
        triggerSource: true,
        createdAt: true,
        updatedAt: true,
      },
    })
    : [];
  const reassessmentRunById = new Map(reassessmentRuns.map((run) => [run.id, run]));

  const enrichedItems = items.map((item) => ({
    ...item,
    relatedAssignmentRun: item.auditKind === 'pipeline_run'
      ? relatedRuns.find((run) => (
        run.ticketId === item.ticketId
        && run.id !== item.id
        && run.createdAt >= item.createdAt
      )) || null
      : null,
    reassessmentRun: item.auditKind === 'priority_event'
      ? reassessmentRunById.get(item.reassessmentRunId) || null
      : null,
  }));

  res.json({
    success: true,
    data: {
      items: enrichedItems,
      total: runTotal + eventTotal,
      summary: {
        priorityProcessed: priorityProcessed + eventTotal,
        priorityChanges: eventTotal,
        urgent: urgentRuns + urgentPriorityChanges,
        deliveries: deliveryStatuses.reduce((sum, item) => sum + item._count._all, 0),
        sent: deliveryStatuses.find((item) => item.status === 'sent')?._count._all || 0,
        failed: deliveryStatuses.find((item) => item.status === 'failed')?._count._all || 0,
        queued: deliveryStatuses.find((item) => item.status === 'queued')?._count._all || 0,
      },
      limit,
      offset,
      filters: {
        range: req.query.range || '30d',
        recordType,
        priorities: priorities || [],
        alertStatuses: alertStatuses || [],
        channels: channels || [],
        writebackStatuses: writebackStatuses || [],
        search: search || '',
      },
    },
  });
}));

router.get('/runs/:id', requireAdmin, asyncHandler(async (req, res) => {
  const run = await assignmentRepository.getPipelineRun(parseInt(req.params.id));
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Pipeline run belongs to a different workspace' });
  }
  // NT-8: prompt-version context so the UI can flag runs that were decided
  // under a now-stale prompt (run prompt version vs current published one).
  // Decorative metadata — never fail the run fetch over it.
  let promptVersionNumber = null;
  let currentPublishedPromptVersion = null;
  try {
    const published = await promptRepository.getPublished(req.workspaceId);
    currentPublishedPromptVersion = published?.version ?? null;
    if (run.promptVersionId) {
      if (published?.id === run.promptVersionId) {
        promptVersionNumber = published.version;
      } else {
        const runVersion = await promptRepository.getVersion(run.promptVersionId).catch(() => null);
        promptVersionNumber = runVersion?.version ?? null;
      }
    }
  } catch { /* prompt metadata unavailable — run detail still renders */ }
  // QA 11-23: "Why this priority" on the run's ticket (e.g. raised by the requester from their status link).
  const ticket = run.ticket ? { ...run.ticket, priorityReason: await priorityReasonForTicket(run.ticket) } : run.ticket;
  res.json({ success: true, data: { ...run, ticket, promptVersionNumber, currentPublishedPromptVersion } });
}));

router.post('/runs/:id/decide', requireReviewer, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id);
  const { decision, assignedTechId, overrideReason, decisionNote, force } = req.body;

  if (!['approved', 'modified', 'rejected'].includes(decision)) {
    return res.status(400).json({ success: false, message: 'decision must be: approved, modified, or rejected' });
  }

  const run = await assignmentRepository.getPipelineRun(runId);
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Pipeline run belongs to a different workspace' });
  }
  if (run.status !== 'completed' || run.decision !== 'pending_review') {
    return res.status(409).json({
      success: false,
      message: `Run is not awaiting review (status: ${run.status}, decision: ${run.decision || 'none'})`,
    });
  }

  const decidedByEmail = (req.session?.user ?? req.user)?.email || 'unknown';

  // QA 12-18 #4 (review round 2): approving a pick on a family parent — the
  // held one included — moves it away from the Comings & Goings owner, so the
  // reviewer is asked first (409 family_parent_owner; `confirmFamilyParent`
  // goes ahead). Checked before the decision is recorded.
  let familyParentOverride = null;
  if (decision === 'approved' || decision === 'modified') {
    const target = assignedTechId || run.recommendation?.recommendations?.[0]?.techId || null;
    try {
      const { checkManualMove } = await import('../services/familyParentGuard.js');
      familyParentOverride = target
        ? await checkManualMove({ ticketId: run.ticketId, workspaceId: req.workspaceId, toTechId: target, confirm: req.body?.confirmFamilyParent === true, actorEmail: decidedByEmail })
        : null;
    } catch (err) {
      if (err?.statusCode === 409) return res.status(409).json({ success: false, code: err.code || null, message: err.message });
      throw err;
    }
  }

  const updated = await assignmentRepository.recordDecisionIfPending(runId, {
    decision,
    assignedTechId: assignedTechId || run.recommendation?.recommendations?.[0]?.techId,
    decidedByEmail,
    overrideReason: decision === 'modified' ? overrideReason : null,
    decisionNote: decisionNote?.trim() || null,
  });
  if (!updated) {
    return res.status(409).json({ success: false, message: 'Run was already decided or is no longer pending review' });
  }

  // Let ticket surfaces (queue rows, peek, detail) drop their "AI suggests"
  // chips without polling — same event shape the pipeline itself emits.
  assignmentPipelineService._broadcastRunUpdate(req.workspaceId, run.ticketId, runId, 'completed', decision);

  // Record feedback for learning (include decision note for all decisions)
  const ticket = run.ticket;
  const ticketRef = `Ticket #${ticket?.freshserviceTicketId} (${ticket?.subject || 'unknown'})`;
  const noteAppendix = decisionNote ? ` Admin note: ${decisionNote.trim()}` : '';
  const workspace = await prisma.workspace.findUnique({
    where: { id: req.workspaceId },
    select: { defaultTimezone: true },
  });
  const workspaceTimezone = workspace?.defaultTimezone || 'America/Vancouver';
  const feedbackTimestamp = convertToTimezone(new Date(), workspaceTimezone);

  if (decision === 'modified' && overrideReason) {
    const feedbackEntry = `[${feedbackTimestamp}] ${ticketRef}: Admin overrode recommendation. Chosen tech ID: ${assignedTechId}. Reason: ${overrideReason}.${noteAppendix}`;
    await assignmentRepository.appendFeedback(req.workspaceId, feedbackEntry).catch((err) =>
      logger.warn('Failed to append feedback', { error: err.message }),
    );
  } else if (decision === 'approved') {
    const topRec = run.recommendation?.recommendations?.[0];
    if (topRec) {
      const feedbackEntry = `[${feedbackTimestamp}] ${ticketRef}: Approved assignment to ${topRec.techName}.${noteAppendix}`;
      await assignmentRepository.appendFeedback(req.workspaceId, feedbackEntry).catch((err) =>
        logger.warn('Failed to append feedback', { error: err.message }),
      );
    }
  } else if (decision === 'rejected' && decisionNote) {
    const feedbackEntry = `[${feedbackTimestamp}] ${ticketRef}: Rejected recommendation.${noteAppendix}`;
    await assignmentRepository.appendFeedback(req.workspaceId, feedbackEntry).catch((err) =>
      logger.warn('Failed to append feedback', { error: err.message }),
    );
  }

  // FreshService write-back (fire-and-forget)
  if (decision === 'approved' || decision === 'modified') {
    const config = await assignmentRepository.getConfig(req.workspaceId);
    freshServiceActionService.execute(runId, req.workspaceId, config?.dryRunMode ?? true, { force: !!force, familyConfirmed: Boolean(familyParentOverride) }).catch((err) =>
      logger.warn('FreshService sync failed after decide', { runId, error: err.message }),
    );
  }

  // No competency feedback here any more (QA 10-09 item 12): a decision is
  // not evidence of skill. The matrix learns when the ticket is closed, for
  // whoever holds it then (competencyFeedbackService.processTicketClosed).

  res.json({ success: true, data: updated });
}));

router.post('/runs/:id/reassign', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id, 10);
  const result = await assignmentCorrectionService.reassignRun(
    runId,
    req.workspaceId,
    req.body || {},
    (req.session?.user ?? req.user)?.email || 'admin',
  );

  if (!result.success) {
    return res.status(result.status || 400).json({
      success: false,
      message: result.message,
      ...(result.code ? { code: result.code } : {}), // family_parent_owner → the review asks first
      freshserviceError: result.freshserviceError,
    });
  }

  res.json({ success: true, data: result.data });
}));

router.delete('/runs/:id', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id);
  const run = await assignmentRepository.getPipelineRun(runId);
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Pipeline run belongs to a different workspace' });
  }
  if (run.status === 'running') {
    return res.status(400).json({ success: false, message: 'Cannot delete a running pipeline' });
  }
  await assignmentRepository.deletePipelineRun(runId);
  res.json({ success: true, message: 'Pipeline run deleted' });
}));

router.post('/runs/bulk-delete', requireAdmin, asyncHandler(async (req, res) => {
  const { status, decision } = req.body;
  const result = await assignmentRepository.bulkDeleteRuns(req.workspaceId, { status, decision });
  res.json({ success: true, ...result });
}));

router.post('/runs/:id/dismiss', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id);
  const run = await assignmentRepository.getPipelineRun(runId);
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Pipeline run belongs to a different workspace' });
  }
  if (run.status !== 'completed' || run.decision !== 'pending_review') {
    return res.status(409).json({
      success: false,
      message: `Run is not awaiting review (status: ${run.status}, decision: ${run.decision || 'none'})`,
    });
  }
  const dismissed = await assignmentRepository.dismissRunIfPending(runId, (req.session?.user ?? req.user)?.email || 'admin');
  if (!dismissed) {
    return res.status(409).json({ success: false, message: 'Run was already decided or is no longer pending review' });
  }

  const hadRecommendations = run.recommendation?.recommendations?.length > 0;

  if (!hadRecommendations) {
    // True noise (LLM produced no candidates) — sync to FreshService to close
    const config = await assignmentRepository.getConfig(req.workspaceId);
    freshServiceActionService.execute(runId, req.workspaceId, config?.dryRunMode ?? true).catch((err) =>
      logger.warn('FreshService sync failed after dismiss', { runId, error: err.message }),
    );
  } else {
    logger.info('Dismiss skipped FreshService sync: run had valid recommendations', { runId, recCount: run.recommendation.recommendations.length });
  }

  res.json({ success: true, message: 'Run dismissed' });
}));

router.post('/runs/:id/sync', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id);
  const force = req.query.force === 'true';
  const run = await assignmentRepository.getPipelineRun(runId);
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Run belongs to a different workspace' });
  }
  if (run.status !== 'completed' || !['approved', 'modified', 'auto_assigned', 'noise_dismissed'].includes(run.decision)) {
    return res.status(400).json({ success: false, message: 'Run is not in a syncable state' });
  }
  if (run.syncStatus === 'synced' && !force) {
    return res.status(409).json({ success: false, message: 'Run already synced. Use force=true to resync intentionally.' });
  }
  const result = await freshServiceActionService.execute(runId, req.workspaceId, false, { force });
  res.json({ success: true, data: result });
}));

router.post('/runs/:id/sync-preview', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id);
  const run = await assignmentRepository.getPipelineRun(runId);
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Run belongs to a different workspace' });
  }
  if (run.status !== 'completed' || !['approved', 'modified', 'auto_assigned', 'noise_dismissed'].includes(run.decision)) {
    return res.status(400).json({ success: false, message: 'Run is not in a syncable state' });
  }
  const result = await freshServiceActionService.execute(runId, req.workspaceId, true);
  res.json({ success: true, data: result });
}));

// ─── Freshness Check & Rerun ──────────────────────────────────────────────

router.get('/runs/:id/freshness', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id);
  const run = await assignmentRepository.getPipelineRun(runId);
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Run belongs to a different workspace' });
  }

  // FreshService switch: Off (or an adopted ticket, whose FS id is a
  // tombstone) → nothing in FreshService to compare with.
  if (!(await fsGate(req.workspaceId, 'assignment_check'))) {
    return res.json({ success: true, data: { diffs: [], fresh: true, skipped: 'freshservice_off' } });
  }
  if (run.ticketId) {
    const tk = await prisma.ticket.findUnique({ where: { id: run.ticketId }, select: { mirrorState: true } }).catch(() => null);
    if (tk?.mirrorState === 'adopted') {
      return res.json({ success: true, data: { diffs: [], fresh: true, skipped: 'adopted' } });
    }
  }

  const fsConfig = await settingsRepository.getFreshServiceConfigForWorkspace(req.workspaceId);
  if (!fsConfig?.domain || !fsConfig?.apiKey) {
    return res.status(400).json({ success: false, message: 'FreshService not configured' });
  }

  const fsTicketId = Number(run.ticket?.freshserviceTicketId);
  if (!fsTicketId) {
    return res.json({ success: true, data: { diffs: [], fresh: true } });
  }

  const client = createFreshServiceClient(fsConfig.domain, fsConfig.apiKey, {
    priority: 'high',
    source: 'assignment-freshness-check',
  });
  const [fsTicket, fsActivities] = await Promise.all([
    client.getTicket(fsTicketId),
    client.fetchTicketActivities(fsTicketId),
  ]);

  const diffs = [];
  let currentAssigneeName = null;
  let currentGroupName = null;

  // Check if assignee has changed
  if (fsTicket?.responder_id) {
    const currentTech = await prisma.technician.findFirst({
      where: { freshserviceId: BigInt(fsTicket.responder_id) },
      select: { id: true, name: true },
    });
    currentAssigneeName = currentTech?.name || `FS Agent #${fsTicket.responder_id}`;

    const recommendedTechId = run.recommendation?.recommendations?.[0]?.techId;
    if (currentTech && recommendedTechId && currentTech.id !== recommendedTechId) {
      diffs.push('assignee_changed');
    } else if (!currentTech) {
      diffs.push('assignee_changed');
    }
  } else if (run.ticket?.assignedTechId) {
    diffs.push('assignee_changed');
  }

  // Check group
  if (fsTicket?.group_id) {
    const group = await client.getGroup(fsTicket.group_id);
    currentGroupName = group?.name || `Group #${fsTicket.group_id}`;

    const topRecTechId = run.recommendation?.recommendations?.[0]?.techId;
    if (topRecTechId) {
      const recTech = await prisma.technician.findUnique({
        where: { id: topRecTechId },
        select: { freshserviceId: true },
      });
      if (recTech && group?.agent_ids && !group.agent_ids.includes(Number(recTech.freshserviceId))) {
        diffs.push('group_incompatible');
      }
    }
  }

  // Check rejection history from episodes
  const rejectionHistory = await prisma.ticketAssignmentEpisode.findMany({
    where: { ticketId: run.ticket?.id, endMethod: 'rejected' },
    select: {
      technicianId: true,
      endedAt: true,
      technician: { select: { name: true } },
    },
    orderBy: { endedAt: 'desc' },
  });

  // Check if recommended tech already rejected this ticket
  const topRecTechId = run.recommendation?.recommendations?.[0]?.techId;
  if (topRecTechId && rejectionHistory.some((r) => r.technicianId === topRecTechId)) {
    diffs.push('rejected_by_recommended_tech');
  }

  // Analyze FS activities for bounce info
  const analysis = fsActivities?.length ? analyzeTicketActivities(fsActivities) : null;

  res.json({
    success: true,
    data: {
      fresh: diffs.length === 0,
      diffs,
      currentAssigneeName,
      currentResponderId: fsTicket?.responder_id || null,
      currentGroupId: fsTicket?.group_id || null,
      currentGroupName,
      currentStatus: fsTicket?.status || null,
      recommendedTechId: topRecTechId || null,
      recommendedTechName: run.recommendation?.recommendations?.[0]?.techName || null,
      rejectionHistory: rejectionHistory.map((r) => ({
        techId: r.technicianId,
        techName: r.technician.name,
        rejectedAt: r.endedAt,
      })),
      bounceCount: analysis?.rejectionCount || 0,
    },
  });
}));

router.post('/runs/:id/rerun', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id);
  const run = await assignmentRepository.getPipelineRun(runId);
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Run belongs to a different workspace' });
  }

  // NT-7: in-flight runs cannot be re-run — the pipeline would dedupe on the
  // open run anyway, and superseding it here would orphan a live execution.
  if (run.status === 'queued' || run.status === 'running') {
    return res.status(409).json({
      success: false,
      message: `Run #${runId} is still ${run.status} — wait for it to finish before re-running`,
    });
  }

  // Awaiting-review runs are superseded so the review queue never holds two
  // pending runs for one ticket (pre-NT-7 behavior, unchanged). Every other
  // terminal state (noise_dismissed, auto_assigned, approved, rejected,
  // modified, failed, …) is KEPT intact for history — the re-run simply
  // creates a NEW run, and runPipeline always fetches the CURRENT published
  // prompt fresh (promptRepository.getPublished).
  const supersede = run.status === 'completed' && run.decision === 'pending_review';
  if (supersede) {
    await prisma.assignmentPipelineRun.update({
      where: { id: runId },
      data: { status: 'superseded', decision: null },
    });
  }

  // Trigger new pipeline run
  res.status(202).json({
    success: true,
    message: supersede
      ? 'Pipeline re-run triggered, old run superseded'
      : 'Pipeline re-run triggered, existing run kept for history',
    data: { ticketId: run.ticketId, supersededRunId: supersede ? runId : null },
  });
  assignmentPipelineService.runPipeline(run.ticketId, req.workspaceId, 'manual').catch((error) => {
    logger.error('Pipeline rerun failed', { runId, ticketId: run.ticketId, error: error.message });
  });
}));

// Reopen & route (27 Sep 2026): a ticket closed as noise that needed a
// person. Reopens it (through FreshService for an FS-born ticket), clears the
// noise flag - which stops any later AI run from closing it again - and
// starts a routing run. The noise digest e-mail links here.
router.post('/runs/:id/reopen-and-route', requireReviewer, asyncHandler(async (req, res) => {
  const user = req.session?.user ?? req.user ?? {};
  const actor = { name: user.name || user.email || 'Ticket Pulse user', email: user.email || null, role: user.role || null };
  const result = await noiseCloseDigestService.reopenAndRoute(parseInt(req.params.id), req.workspaceId, actor);
  res.json({ success: true, data: result });
}));

// Correction feedback loop: a coordinator reassigned a ticket away from an AI
// pick via the normal assign path and picked a why-chip. No FreshService
// write-back — the reassignment already happened; this only records the reason
// and feeds it to the assignment LLM prompt. 200 {recorded:false} when the
// ticket has no correctable run (nothing to learn from).
router.post('/ticket/:ticketId/override-reason', requireReviewer, asyncHandler(async (req, res) => {
  const ticketId = parseInt(req.params.ticketId);
  const { toTechnicianId, reasonCode, reason } = req.body || {};
  const correction = await assignmentCorrectionService.recordManualReassignReason(ticketId, req.workspaceId, {
    toTechnicianId,
    reasonCode,
    reason,
    actorEmail: (req.session?.user ?? req.user)?.email || 'admin',
  });
  res.json({ success: true, recorded: Boolean(correction) });
}));

router.get('/ticket/:ticketId/latest-run', requireReviewer, asyncHandler(async (req, res) => {
  const ticketId = parseInt(req.params.ticketId);
  const run = await prisma.assignmentPipelineRun.findFirst({
    where: { ticketId, workspaceId: req.workspaceId },
    orderBy: { createdAt: 'desc' },
    include: {
      steps: { orderBy: { stepNumber: 'asc' } },
      ticket: {
        select: {
          id: true, freshserviceTicketId: true, subject: true, status: true, priority: true,
          // QA 09-16 #3: the OUTCOME next to the AI's verdict — a "noise" run
          // whose ticket stayed a ticket (sender veto) must not read as noise.
          isNoise: true, noiseSuppressReason: true,
          assessedPriority: true, assessedPriorityId: true, priorityRationale: true,
          priorityConfidence: true, priorityEvidence: true, priorityAssessedAt: true,
          ticketType: true, assessedTicketType: true, ticketTypeRationale: true,
          ticketTypeConfidence: true, ticketTypeAssessedAt: true,
          lastIngestSource: true, lastIngestedAt: true, lastWebhookIngestedAt: true, webhookIngestCount: true,
          category: true, ticketCategory: true, tpSkill: true, tpSubskill: true,
          internalCategory: { select: { id: true, name: true } },
          internalSubcategory: { select: { id: true, name: true, parentId: true } },
          internalCategoryConfidence: true,
          internalCategoryRationale: true,
          internalCategoryFit: true,
          internalSubcategoryFit: true,
          taxonomyReviewNeeded: true,
          suggestedInternalCategoryName: true,
          suggestedInternalSubcategoryName: true,
          assignedTechId: true, createdAt: true,
          requester: { select: { name: true, email: true, department: true } },
        },
      },
      assignedTech: { select: { id: true, name: true, email: true } },
    },
  });
  res.json({ success: true, data: run });
}));

// All AI runs for one ticket — powers the ticket page's "AI & Routing" tab.
// Lean select: everything the run cards show (recommendation, decision,
// write-backs, rebound, provider stats, step summaries) minus fullTranscript
// and the per-step prompt/response blobs — the Assignment Review run page
// stays the deep-dive for those.
router.get('/ticket/:ticketId/runs', requireReviewer, asyncHandler(async (req, res) => {
  const ticketId = parseInt(req.params.ticketId);
  const runs = await prisma.assignmentPipelineRun.findMany({
    where: { ticketId, workspaceId: req.workspaceId },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true, status: true, triggerSource: true, reboundFrom: true,
      llmProvider: true, llmModel: true, llmFallbackUsed: true, llmFallbackReason: true, llmAttemptCount: true,
      totalDurationMs: true, totalTokensUsed: true,
      recommendation: true,
      decision: true, decidedByEmail: true, decidedAt: true, overrideReason: true, decisionNote: true,
      errorMessage: true, queuedAt: true, queuedReason: true, claimedAt: true,
      syncStatus: true, syncedAt: true, syncError: true,
      priorityWritebackStatus: true, priorityWritebackError: true, priorityWrittenAt: true,
      ticketTypeWritebackStatus: true, ticketTypeWritebackError: true, ticketTypeWrittenAt: true,
      createdAt: true,
      assignedTechId: true,
      assignedTech: { select: { id: true, name: true, email: true } },
      steps: {
        orderBy: { stepNumber: 'asc' },
        select: { id: true, stepNumber: true, stepName: true, status: true, durationMs: true, tokensUsed: true, errorMessage: true },
      },
      corrections: {
        orderBy: { createdAt: 'asc' },
        select: {
          id: true, reason: true, selectionSource: true, recommendationRank: true, createdByEmail: true, createdAt: true,
          fromTechnician: { select: { id: true, name: true } },
          toTechnician: { select: { id: true, name: true } },
        },
      },
    },
  });
  res.json({ success: true, data: runs });
}));

router.post('/trigger/:ticketId', requireAdmin, asyncHandler(async (req, res) => {
  const ticketId = parseInt(req.params.ticketId);
  const stream = req.query.stream === 'true';

  logger.info('Pipeline trigger', { ticketId, workspaceId: req.workspaceId, stream });

  if (!stream) {
    res.status(202).json({ success: true, message: 'Pipeline triggered' });
    assignmentPipelineService.runPipeline(ticketId, req.workspaceId, 'manual').catch((error) => {
      logger.error('Pipeline trigger failed', { ticketId, error: error.message });
    });
    return;
  }

  // SSE streaming mode
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  const abortController = new AbortController();
  let clientDisconnected = false;
  const markSseEnding = attachSseDisconnectAbort({
    req,
    res,
    abortController,
    onDisconnect: () => {
      clientDisconnected = true;
      logger.debug('SSE client disconnected during pipeline', { ticketId });
    },
  });

  const onEvent = (event) => {
    if (clientDisconnected) return;
    try {
      res.write(`data: ${JSON.stringify(event)}\n\n`);
    } catch {
      clientDisconnected = true;
      abortController.abort();
    }
  };

  try {
    await assignmentPipelineService.runPipeline(ticketId, req.workspaceId, 'manual', onEvent, abortController.signal);
  } catch (error) {
    if (!clientDisconnected) {
      res.write(`data: ${JSON.stringify({ type: 'error', message: error.message })}\n\n`);
    }
  }

  if (!clientDisconnected) {
    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
    markSseEnding();
    res.end();
  }
}));

router.post('/priority-assessment/backfill', requireAdmin, asyncHandler(async (req, res) => {
  const run = req.body?.run === true;
  const result = await priorityBackfillService.planOrStart(req.workspaceId, {
    days: req.body?.days,
    limit: req.body?.limit,
    run,
  });
  res.status(run ? 202 : 200).json({
    success: true,
    dryRun: !run,
    data: result,
  });
}));

// ─── Email Monitoring ───────────────────────────────────────────────────

router.post('/email/test', requireAdmin, asyncHandler(async (req, res) => {
  const mailbox = req.body.mailbox;
  if (!mailbox) {
    return res.status(400).json({ success: false, message: 'mailbox is required' });
  }
  if (!graphMailClient.isConfigured()) {
    return res.status(400).json({ success: false, message: 'Azure Graph API credentials not configured on server' });
  }

  logger.info('Testing email connection', { mailbox });
  const result = await graphMailClient.testConnection(mailbox);
  logger.info('Email connection test result', { mailbox, success: result.success, message: result.message });
  res.json({ success: true, data: result });
}));

// Legacy assignment-pipeline mailbox poller — RETIRED (MB-1f). The endpoints
// stay so older clients don't 404, but they report the retirement instead of
// touching a poller: inbound mail lives in Settings → Ticket Mailboxes.
const LEGACY_POLLER_RETIRED = 'Legacy mailbox poller is retired — inbound mail is handled by Settings → Ticket Mailboxes';

router.get('/email/status', requireAdmin, asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: { running: false, retired: true, message: LEGACY_POLLER_RETIRED, lastCheck: null, emailsFound: 0, lastError: null },
  });
}));

router.post('/email/poll-now', requireAdmin, asyncHandler(async (req, res) => {
  res.status(410).json({ success: false, retired: true, message: LEGACY_POLLER_RETIRED });
}));

// ─── Recent Tickets (for manual trigger UI) ─────────────────────────────

router.get('/recent-tickets', requireAdmin, asyncHandler(async (req, res) => {
  await assignmentRepository.sweepStaleRunningRuns(req.workspaceId);
  const limit = parseInt(req.query.limit) || 20;
  const onlyUnassigned = req.query.unassigned === 'true';

  const where = { workspaceId: req.workspaceId };
  if (onlyUnassigned) where.assignedTechId = null;

  const tickets = await prisma.ticket.findMany({
    where,
    select: {
      id: true,
      freshserviceTicketId: true,
      subject: true,
      status: true,
      priority: true,
      assessedPriority: true,
      assessedPriorityId: true,
      priorityRationale: true,
      priorityConfidence: true,
      priorityAssessedAt: true,
      ticketType: true,
      assessedTicketType: true,
      ticketTypeRationale: true,
      ticketTypeConfidence: true,
      ticketTypeAssessedAt: true,
      category: true,
      ticketCategory: true,
      internalCategory: { select: { id: true, name: true } },
      internalSubcategory: { select: { id: true, name: true, parentId: true } },
      internalCategoryConfidence: true,
      internalCategoryRationale: true,
      internalCategoryFit: true,
      internalSubcategoryFit: true,
      taxonomyReviewNeeded: true,
      suggestedInternalCategoryName: true,
      suggestedInternalSubcategoryName: true,
      assignedTechId: true,
      createdAt: true,
      requester: { select: { name: true, email: true } },
      assignedTech: { select: { name: true } },
      pipelineRuns: { select: { id: true, status: true, decision: true }, take: 1, orderBy: { createdAt: 'desc' } },
    },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });

  res.json({ success: true, data: tickets });
}));

// ─── Prompt Management ──────────────────────────────────────────────────

router.get('/prompts', requireAdmin, asyncHandler(async (req, res) => {
  const versions = await promptRepository.getVersions(req.workspaceId);
  const published = await promptRepository.getPublished(req.workspaceId);
  res.json({ success: true, data: { versions, published } });
}));

router.get('/prompts/:id', requireAdmin, asyncHandler(async (req, res) => {
  const version = await promptRepository.getVersion(parseInt(req.params.id));
  if (version.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Prompt belongs to a different workspace' });
  }
  res.json({ success: true, data: version });
}));

router.post('/prompts', requireAdmin, asyncHandler(async (req, res) => {
  const { systemPrompt, toolConfig, notes } = req.body;
  if (!systemPrompt?.trim()) {
    return res.status(400).json({ success: false, message: 'systemPrompt is required' });
  }
  const version = await promptRepository.createVersion(req.workspaceId, {
    systemPrompt,
    toolConfig,
    notes,
    createdBy: (req.session?.user ?? req.user)?.email,
  });
  res.status(201).json({ success: true, data: version });
}));

router.post('/prompts/:id/publish', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id);
  const version = await promptRepository.getVersion(id);
  if (version.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Prompt belongs to a different workspace' });
  }
  const published = await promptRepository.publish(id, (req.session?.user ?? req.user)?.email);
  res.json({ success: true, data: published });
}));

router.post('/prompts/:id/restore', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id);
  const version = await promptRepository.getVersion(id);
  if (version.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Prompt belongs to a different workspace' });
  }
  const draft = await promptRepository.restore(id, (req.session?.user ?? req.user)?.email);
  res.json({ success: true, data: draft });
}));

router.delete('/prompts/:id', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id);
  const version = await promptRepository.getVersion(id);
  if (version.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Prompt belongs to a different workspace' });
  }
  if (version.status === 'published') {
    return res.status(400).json({ success: false, message: 'Cannot delete the published prompt version' });
  }
  await promptRepository.deleteVersion(id);
  res.json({ success: true, message: 'Prompt version deleted' });
}));

// ─── Tool Schemas (for UI display) ──────────────────────────────────────

router.get('/tools', requireAdmin, asyncHandler(async (req, res) => {
  const { TOOL_SCHEMAS } = await import('../services/assignmentTools.js');
  const tools = TOOL_SCHEMAS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.input_schema?.properties || {},
    required: t.input_schema?.required || [],
    type: t.type || 'custom',
  }));
  res.json({ success: true, data: tools });
}));

// ─── Category Deduplication ──────────────────────────────────────────────

router.get('/competencies/duplicates', requireAdmin, asyncHandler(async (req, res) => {
  const { findDuplicateGroups } = await import('../utils/categoryMatcher.js');
  const categories = await competencyRepository.getCategories(req.workspaceId);
  // Names are only unique per parent now — pass the parent through so the
  // matcher never pairs legit same-named siblings under different parents,
  // and labels can disambiguate ("Project Setup > Quebec").
  const nameById = new Map(categories.map((c) => [c.id, c.name]));
  const groups = findDuplicateGroups(categories.map((c) => ({
    id: c.id,
    name: c.name,
    parentId: c.parentId ?? null,
    parentName: c.parentId ? nameById.get(c.parentId) ?? null : null,
  })));

  for (const group of groups) {
    const keepMappings = await competencyRepository.getTechniciansWithCompetency(req.workspaceId, group.keepId);
    group.keepTechCount = keepMappings.length;
    for (const dup of group.duplicates) {
      const dupMappings = await competencyRepository.getTechniciansWithCompetency(req.workspaceId, dup.id);
      dup.techCount = dupMappings.length;
    }
  }

  res.json({ success: true, data: groups });
}));

router.get('/competency-requests', requireAdmin, asyncHandler(async (req, res) => {
  const [items, pendingCount] = await Promise.all([
    agentCompetencyService.listCompetencyRequests(req.workspaceId, {
      status: req.query.status || 'pending',
      limit: req.query.limit || 100,
    }),
    agentCompetencyService.getPendingRequestCount(req.workspaceId),
  ]);
  res.json({ success: true, data: items, pendingCount });
}));

router.post('/competency-requests/groups/:groupId/decision', requireAdmin, asyncHandler(async (req, res) => {
  const items = await agentCompetencyService.decideCompetencyRequestGroup(
    req.workspaceId,
    req.params.groupId,
    req.body?.decision,
    (req.session?.user ?? req.user)?.email,
    req.body?.decisionNote,
  );
  const pendingCount = await agentCompetencyService.getPendingRequestCount(req.workspaceId);
  res.json({ success: true, data: items, pendingCount });
}));

router.post('/competency-requests/:id/decision', requireAdmin, asyncHandler(async (req, res) => {
  const items = await agentCompetencyService.decideCompetencyRequest(
    req.workspaceId,
    req.params.id,
    req.body?.decision,
    (req.session?.user ?? req.user)?.email,
    req.body?.decisionNote,
  );
  const pendingCount = await agentCompetencyService.getPendingRequestCount(req.workspaceId);
  res.json({ success: true, data: items, pendingCount });
}));

router.post('/competencies/merge', requireAdmin, asyncHandler(async (req, res) => {
  const keepId = Number(req.body?.keepId);
  const mergeIds = Array.isArray(req.body?.mergeIds) ? req.body.mergeIds.map(Number) : [];
  if (!Number.isInteger(keepId) || mergeIds.length === 0 || !mergeIds.every(Number.isInteger)) {
    return res.status(400).json({ success: false, message: 'keepId and mergeIds[] are required' });
  }

  const keepCat = await competencyRepository.getCategoryById(keepId);
  if (keepCat.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Category belongs to a different workspace' });
  }

  // Same-level (and same-parent for subs) is enforced in the repository;
  // allowCrossParent is intentionally NOT exposed over the API.
  const result = await competencyRepository.mergeCategories(req.workspaceId, keepId, mergeIds);
  logger.info('Categories merged', { workspaceId: req.workspaceId, keepId, mergeIds, merged: result.merged });
  res.json({ success: true, data: result });
}));

// ─── Skills / Subskills Hierarchy Migration ─────────────────────────────
// The draft editor UI was retired in the Aug 2026 surface unification (the
// Categories tree is the single editor). saveDraft/importSummit/publish stay
// admin-callable for emergencies, log their use, and publish is protected by
// a stale-publish guard in skillHierarchyService.

function logLegacyDraftEndpointUse(req, endpoint) {
  logger.warn('Legacy draft endpoint used', {
    endpoint,
    workspaceId: req.workspaceId,
    actorEmail: (req.session?.user ?? req.user)?.email,
  });
}

router.get('/skills/draft', requireAdmin, asyncHandler(async (req, res) => {
  const data = await skillHierarchyService.getDraft(req.workspaceId);
  res.json({ success: true, data });
}));

router.delete('/skills/draft', requireAdmin, asyncHandler(async (req, res) => {
  const draft = await skillHierarchyService.discardDraft(req.workspaceId, (req.session?.user ?? req.user)?.email);
  logger.info('Legacy skill hierarchy draft discarded', {
    workspaceId: req.workspaceId,
    draftId: draft.id,
    source: draft.source,
    actorEmail: (req.session?.user ?? req.user)?.email,
  });
  res.json({ success: true, data: draft });
}));

router.post('/skills/draft', requireAdmin, asyncHandler(async (req, res) => {
  logLegacyDraftEndpointUse(req, 'POST /skills/draft');
  const draft = await skillHierarchyService.saveDraft(req.workspaceId, req.body || {}, (req.session?.user ?? req.user)?.email);
  res.json({ success: true, data: draft });
}));

router.post('/skills/import-summit', requireAdmin, asyncHandler(async (req, res) => {
  logLegacyDraftEndpointUse(req, 'POST /skills/import-summit');
  const draft = await skillHierarchyService.importSummit(req.workspaceId, (req.session?.user ?? req.user)?.email);
  res.status(201).json({ success: true, data: draft });
}));

router.post('/skills/publish', requireAdmin, asyncHandler(async (req, res) => {
  logLegacyDraftEndpointUse(req, 'POST /skills/publish');
  const result = await skillHierarchyService.publish(req.workspaceId, (req.session?.user ?? req.user)?.email);
  logger.info('Skill hierarchy draft published', {
    workspaceId: req.workspaceId,
    actorEmail: (req.session?.user ?? req.user)?.email,
    skillCount: result.skillCount,
    subskillCount: result.subskillCount,
    retiredCount: result.retiredCount,
  });
  res.json({ success: true, data: result });
}));

router.get('/skills/mappings', requireAdmin, asyncHandler(async (req, res) => {
  const data = await skillHierarchyService.getMappings(req.workspaceId);
  res.json({ success: true, data });
}));

router.put('/skills/mappings', requireAdmin, asyncHandler(async (req, res) => {
  logLegacyDraftEndpointUse(req, 'PUT /skills/mappings');
  const draft = await skillHierarchyService.updateMappings(req.workspaceId, req.body?.mappings || [], (req.session?.user ?? req.user)?.email);
  res.json({ success: true, data: draft });
}));

router.get('/skills/freshservice-fields', requireAdmin, asyncHandler(async (req, res) => {
  const data = await skillHierarchyService.getFreshserviceFields(req.workspaceId);
  res.json({ success: true, data });
}));

router.get('/skills/freshservice-drift', requireAdmin, asyncHandler(async (req, res) => {
  const data = await skillHierarchyService.getFreshserviceDrift(req.workspaceId);
  res.json({ success: true, data });
}));

router.post('/skills/freshservice-sync', requireAdmin, asyncHandler(async (req, res) => {
  const data = await skillHierarchyService.syncFreshserviceObjects(req.workspaceId, req.body || {});
  res.json({ success: true, data });
}));

router.post('/tickets/reclassify', requireAdmin, asyncHandler(async (req, res) => {
  const data = await ticketReclassificationService.run(req.workspaceId, {
    ...(req.body || {}),
    actorEmail: (req.session?.user ?? req.user)?.email || 'admin',
  });
  logger.info('Internal ticket reclassification completed', {
    workspaceId: req.workspaceId,
    runId: data.id,
    dryRun: data.dryRun,
    scanned: data.scanned,
    classified: data.classified,
    failed: data.failed,
    actorEmail: (req.session?.user ?? req.user)?.email,
  });
  res.json({ success: true, data });
}));

router.get('/tickets/reclassify/runs', requireAdmin, asyncHandler(async (req, res) => {
  const data = await ticketReclassificationService.listRuns(req.workspaceId, { limit: req.query.limit });
  res.json({ success: true, data });
}));

router.post('/tickets/reclassify/runs/:id/rollback', requireAdmin, asyncHandler(async (req, res) => {
  const data = await ticketReclassificationService.rollback(
    req.workspaceId,
    req.params.id,
    (req.session?.user ?? req.user)?.email || 'admin',
  );
  res.json({ success: true, data });
}));

// ─── Competency Categories ──────────────────────────────────────────────

router.get('/competencies', requireAdmin, asyncHandler(async (req, res) => {
  const categories = await competencyRepository.getActiveCategories(req.workspaceId);
  const categoryTree = competencyRepository.buildCategoryTree(categories);
  const [mappings, suggestedCategories, categoriesDetailed] = await Promise.all([
    competencyRepository.getAllCompetenciesForWorkspace(req.workspaceId),
    competencyRepository.getSystemSuggestedCategories(req.workspaceId),
    competencyRepository.getCategoriesDetailed(req.workspaceId),
  ]);
  res.json({
    success: true,
    data: {
      categories,
      categoryTree,
      categoriesDetailed,
      mappings,
      suggestedCategories,
      suggestedCategoryCount: suggestedCategories.length,
      terminology: { top: 'Category', child: 'Subcategory', topPlural: 'Categories', childPlural: 'Subcategories' },
    },
  });
}));

router.get('/competencies/category-suggestions', requireAdmin, asyncHandler(async (req, res) => {
  const categories = await competencyRepository.getSystemSuggestedCategories(req.workspaceId);
  res.json({ success: true, data: categories, count: categories.length });
}));

router.post('/competencies/category-suggestions/:id/review', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const { action, name, description, parentId, targetCategoryId } = req.body || {};
  const result = await competencyRepository.reviewSystemSuggestedCategory(req.workspaceId, id, action, {
    name,
    description,
    parentId,
    targetCategoryId,
  });
  logger.info('AI-suggested competency category reviewed', {
    workspaceId: req.workspaceId,
    id,
    action,
    actorEmail: (req.session?.user ?? req.user)?.email,
    targetCategoryId,
  });
  const categories = await competencyRepository.getSystemSuggestedCategories(req.workspaceId);
  res.json({ success: true, data: result, suggestions: categories, count: categories.length });
}));

router.post('/competencies/categories', requireAdmin, asyncHandler(async (req, res) => {
  const { name, description, parentId, isActive, sortOrder } = req.body;
  if (!name?.trim()) {
    return res.status(400).json({ success: false, message: 'Category name is required' });
  }
  const category = await competencyRepository.createCategory(req.workspaceId, {
    name: name.trim(),
    description,
    parentId,
    isActive,
    sortOrder,
    source: req.body.source || 'manual',
    isSystemSuggested: Boolean(req.body.isSystemSuggested),
  });
  res.status(201).json({ success: true, data: category });
}));

router.put('/competencies/categories/:id', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id);
  const category = await competencyRepository.getCategoryById(id);
  if (category.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Category belongs to a different workspace' });
  }
  // Whitelist the editable surface: name/description/isActive/sortOrder plus
  // guarded parentId moves and the hardware-handout flag. source and
  // isSystemSuggested stay server-owned.
  const {
    name, description, isActive, sortOrder, parentId, gatesHardware,
  } = req.body || {};
  if (name !== undefined && !String(name).trim()) {
    return res.status(400).json({ success: false, message: 'Category name cannot be empty' });
  }
  const updated = await competencyRepository.updateCategory(id, {
    ...(name !== undefined && { name: String(name).trim() }),
    ...(description !== undefined && { description }),
    ...(isActive !== undefined && { isActive: Boolean(isActive) }),
    ...(sortOrder !== undefined && { sortOrder }),
    ...(parentId !== undefined && { parentId }),
    ...(gatesHardware !== undefined && { gatesHardware: Boolean(gatesHardware) }),
  });
  res.json({ success: true, data: updated });
}));

router.delete('/competencies/categories/:id', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id);
  const category = await competencyRepository.getCategoryById(id);
  if (category.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Category belongs to a different workspace' });
  }
  await competencyRepository.deleteCategory(id);
  res.json({ success: true, message: 'Category deleted' });
}));

// ─── Technician Competency Mappings ─────────────────────────────────────

router.get('/competencies/technician/:techId', requireAdmin, asyncHandler(async (req, res) => {
  const techId = parseInt(req.params.techId);
  const competencies = await competencyRepository.getTechnicianCompetencies(techId, req.workspaceId);
  res.json({ success: true, data: competencies });
}));

router.put('/competencies/technician/:techId', requireAdmin, asyncHandler(async (req, res) => {
  const techId = parseInt(req.params.techId);
  const { competencies } = req.body;

  if (!Array.isArray(competencies)) {
    return res.status(400).json({ success: false, message: 'competencies must be an array' });
  }

  await competencyRepository.bulkUpdateTechnicianCompetencies(techId, req.workspaceId, competencies);
  const updated = await competencyRepository.getTechnicianCompetencies(techId, req.workspaceId);
  res.json({ success: true, data: updated });
}));

// ─── Learned skills review (QA 10-09 item 12) ───────────────────────────
// Skills the system added from closed tickets ("Auto-created…" notes), with
// the evidence behind each. Admin only, like the rest of the matrix. Keep
// confirms a row (drops the marker), Remove deletes it; both are scoped to
// this workspace AND to learner rows, so a hand-set skill cannot be touched
// through these routes.

router.get('/competencies/learned', requireAdmin, asyncHandler(async (req, res) => {
  const data = await competencyFeedbackService.listLearnedSkills(req.workspaceId);
  res.json({ success: true, data });
}));

router.post('/competencies/learned/keep', requireAdmin, asyncHandler(async (req, res) => {
  const data = await competencyFeedbackService.keepLearnedSkills(
    req.workspaceId, req.body?.ids, (req.session?.user ?? req.user)?.email || null,
  );
  res.json({ success: true, data });
}));

router.post('/competencies/learned/remove', requireAdmin, asyncHandler(async (req, res) => {
  const data = await competencyFeedbackService.removeLearnedSkills(
    req.workspaceId, req.body?.ids, (req.session?.user ?? req.user)?.email || null,
  );
  res.json({ success: true, data });
}));

router.put('/competencies/learned/:id/level', requireAdmin, asyncHandler(async (req, res) => {
  const data = await competencyFeedbackService.setLearnedSkillLevel(
    req.workspaceId, req.params.id, req.body?.level, (req.session?.user ?? req.user)?.email || null,
  );
  res.json({ success: true, data });
}));

// ─── Competency Analysis Pipeline ───────────────────────────────────────

router.get('/competency-prompts', requireAdmin, asyncHandler(async (req, res) => {
  const published = await competencyPromptRepository.getPublished(req.workspaceId);
  const versions = await competencyPromptRepository.getVersions(req.workspaceId);
  res.json({ success: true, data: { versions, published } });
}));

router.get('/competency-prompts/:id', requireAdmin, asyncHandler(async (req, res) => {
  const version = await competencyPromptRepository.getVersion(parseInt(req.params.id));
  if (version.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Prompt belongs to a different workspace' });
  }
  res.json({ success: true, data: version });
}));

router.post('/competency-prompts', requireAdmin, asyncHandler(async (req, res) => {
  const { systemPrompt, toolConfig, notes } = req.body;
  if (!systemPrompt?.trim()) {
    return res.status(400).json({ success: false, message: 'systemPrompt is required' });
  }
  const version = await competencyPromptRepository.createVersion(req.workspaceId, {
    systemPrompt, toolConfig, notes, createdBy: (req.session?.user ?? req.user)?.email,
  });
  res.status(201).json({ success: true, data: version });
}));

router.post('/competency-prompts/:id/publish', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id);
  const version = await competencyPromptRepository.getVersion(id);
  if (version.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Prompt belongs to a different workspace' });
  }
  const published = await competencyPromptRepository.publish(id, (req.session?.user ?? req.user)?.email);
  res.json({ success: true, data: published });
}));

router.post('/competency-prompts/:id/restore', requireAdmin, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id);
  const version = await competencyPromptRepository.getVersion(id);
  if (version.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Prompt belongs to a different workspace' });
  }
  const draft = await competencyPromptRepository.restore(id, (req.session?.user ?? req.user)?.email);
  res.json({ success: true, data: draft });
}));

router.get('/competency-tools', requireAdmin, asyncHandler(async (req, res) => {
  const { COMPETENCY_TOOL_SCHEMAS } = await import('../services/competencyTools.js');
  const tools = COMPETENCY_TOOL_SCHEMAS.map((t) => ({
    name: t.name, description: t.description,
    parameters: t.input_schema?.properties || {},
    required: t.input_schema?.required || [],
  }));
  res.json({ success: true, data: tools });
}));

router.post('/competencies/analyze/:techId', requireAdmin, asyncHandler(async (req, res) => {
  const techId = parseInt(req.params.techId);
  const stream = req.query.stream === 'true';
  const triggeredBy = (req.session?.user ?? req.user)?.email || 'admin';

  if (!stream) {
    res.status(202).json({ success: true, message: 'Competency analysis triggered' });
    competencyAnalysisService.runAnalysis(techId, req.workspaceId, triggeredBy).catch((error) => {
      logger.error('Competency analysis trigger failed', { techId, error: error.message });
    });
    return;
  }

  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();

  let clientDisconnected = false;
  const onEvent = (event) => {
    if (clientDisconnected) return;
    try { res.write(`data: ${JSON.stringify(event)}\n\n`); } catch { clientDisconnected = true; }
  };

  req.on('close', () => { clientDisconnected = true; });

  try {
    await competencyAnalysisService.runAnalysis(techId, req.workspaceId, triggeredBy, onEvent);
  } catch (error) {
    if (!clientDisconnected) {
      res.write(`data: ${JSON.stringify({ type: 'error', message: error.message })}\n\n`);
    }
  }

  if (!clientDisconnected) {
    res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
    res.end();
  }
}));

router.get('/competencies/runs', requireAdmin, asyncHandler(async (req, res) => {
  const techId = req.query.techId ? parseInt(req.query.techId) : undefined;
  const limit = parseInt(req.query.limit) || 50;
  const offset = parseInt(req.query.offset) || 0;
  const result = await competencyAnalysisService.getRuns(req.workspaceId, { technicianId: techId, limit, offset });
  res.json({ success: true, ...result });
}));

router.get('/competencies/runs/:id', requireAdmin, asyncHandler(async (req, res) => {
  const run = await competencyAnalysisService._getRunWithSteps(parseInt(req.params.id));
  if (!run) return res.status(404).json({ success: false, message: 'Run not found' });
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Run belongs to a different workspace' });
  }
  res.json({ success: true, data: run });
}));

router.post('/competencies/runs/:id/rollback', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id);
  const rolledBackBy = (req.session?.user ?? req.user)?.email || 'admin';
  const result = await competencyAnalysisService.rollback(runId, rolledBackBy);
  res.json({ success: true, data: result });
}));

router.post('/competencies/runs/:id/cancel', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id);
  const run = await prisma.competencyAnalysisRun.findUnique({ where: { id: runId }, select: { status: true, workspaceId: true } });
  if (!run) return res.status(404).json({ success: false, message: 'Run not found' });
  if (run.workspaceId !== req.workspaceId) return res.status(403).json({ success: false, message: 'Run belongs to a different workspace' });
  if (run.status !== 'running') return res.status(400).json({ success: false, message: `Run is not running (status: ${run.status})` });
  await prisma.competencyAnalysisRun.update({ where: { id: runId }, data: { status: 'failed', errorMessage: 'Manually cancelled by admin' } });
  logger.info('Competency run manually cancelled', { runId });
  res.json({ success: true, message: 'Run cancelled' });
}));

router.get('/competencies/technicians', requireAdmin, asyncHandler(async (req, res) => {
  const technicians = await prisma.technician.findMany({
    where: { workspaceId: req.workspaceId, isActive: true },
    select: {
      id: true, name: true, email: true, location: true, photoUrl: true,
      competencies: {
        include: { competencyCategory: { select: { id: true, name: true, parentId: true } } },
      },
      competencyRuns: {
        select: { id: true, status: true, decision: true, createdAt: true },
        orderBy: { createdAt: 'desc' },
        take: 1,
      },
    },
    orderBy: { name: 'asc' },
  });
  res.json({ success: true, data: technicians });
}));

// ─── Daily Review ────────────────────────────────────────────────────────

// POST /daily-review now ALWAYS kicks off the run in the background and
// returns the run row to the caller within ~50ms. Live progress is exposed
// via the `progress` JSON column on the run row, which the frontend polls
// with GET /daily-review/runs/:id every 1-2s. This is robust against the
// Azure App Service Linux 230-second request timeout that used to kill
// long-lived SSE connections mid-collection (502 Bad Gateway in the
// browser even though the work itself was healthy).
router.post('/daily-review', requireAdmin, asyncHandler(async (req, res) => {
  const { reviewDate, startDate, endDate, reviewStartDate, reviewEndDate, force, forceRefreshThreads } = req.body;
  const triggeredBy = (req.session?.user ?? req.user)?.email || 'admin';

  const result = await assignmentDailyReviewService.kickOffReview(req.workspaceId, reviewDate, triggeredBy, {
    triggerSource: 'manual',
    reviewStartDate: reviewStartDate || startDate,
    reviewEndDate: reviewEndDate || endDate,
    force: !!force,
    forceRefreshThreads: !!forceRefreshThreads,
  });

  res.status(202).json({ success: true, data: result });
}));

// Lightweight polling endpoint — returns just the latest live progress
// payload + status without the heavy summary/cases/recommendations the
// full run-detail GET serializes. Reduces traffic when the UI polls every
// 1-2 seconds during an active run.
router.get('/daily-review/runs/:id/progress', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id, 10);
  const row = await assignmentDailyReviewService.getRunProgress(runId, req.workspaceId);
  if (!row) return res.status(404).json({ success: false, message: 'Run not found' });
  res.json({ success: true, data: row });
}));

router.get('/daily-review/runs', requireAdmin, asyncHandler(async (req, res) => {
  const limit = parseInt(req.query.limit) || 20;
  const offset = parseInt(req.query.offset) || 0;
  const result = await assignmentDailyReviewService.getRuns(req.workspaceId, { limit, offset });
  res.json({ success: true, ...result });
}));

router.get('/daily-review/runs/:id', requireAdmin, asyncHandler(async (req, res) => {
  const run = await assignmentDailyReviewService.getRun(parseInt(req.params.id, 10));
  if (!run) return res.status(404).json({ success: false, message: 'Daily review run not found' });
  if (run.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Run belongs to a different workspace' });
  }
  res.json({ success: true, data: run });
}));

router.get('/daily-review/recommendations', requireAdmin, asyncHandler(async (req, res) => {
  const limit = parseInt(req.query.limit, 10) || 100;
  const offset = parseInt(req.query.offset, 10) || 0;
  const result = await assignmentDailyReviewService.listRecommendations(req.workspaceId, {
    status: req.query.status,
    kind: req.query.kind,
    severity: req.query.severity,
    startDate: req.query.startDate,
    endDate: req.query.endDate,
    runId: req.query.runId,
    limit,
    offset,
  });
  res.json({ success: true, ...result });
}));

router.post('/daily-review/recommendations/bulk-status', requireAdmin, asyncHandler(async (req, res) => {
  const { ids, status, reviewNotes } = req.body;
  const result = await assignmentDailyReviewService.bulkUpdateRecommendations(req.workspaceId, {
    ids,
    status,
    reviewNotes,
    actorEmail: (req.session?.user ?? req.user)?.email || 'admin',
  });
  res.json({ success: true, data: result });
}));

router.post('/daily-review/recommendations/:id/status', requireAdmin, asyncHandler(async (req, res) => {
  const recommendationId = parseInt(req.params.id, 10);
  const { status, reviewNotes } = req.body;
  const result = await assignmentDailyReviewService.updateRecommendation(recommendationId, req.workspaceId, {
    status,
    reviewNotes,
    actorEmail: (req.session?.user ?? req.user)?.email || 'admin',
  });
  if (!result) {
    return res.status(404).json({ success: false, message: 'Daily review recommendation not found' });
  }
  res.json({ success: true, data: result });
}));

router.post('/daily-review/consolidations', requireAdmin, asyncHandler(async (req, res) => {
  const result = await assignmentDailyReviewConsolidationService.kickOff(
    req.workspaceId,
    (req.session?.user ?? req.user)?.email || 'admin',
  );
  res.status(202).json({ success: true, data: result });
}));

router.get('/daily-review/consolidations/active', requireAdmin, asyncHandler(async (req, res) => {
  const result = await assignmentDailyReviewConsolidationService.getActive(req.workspaceId);
  res.json({ success: true, data: result });
}));

router.get('/daily-review/consolidations/runs', requireAdmin, asyncHandler(async (req, res) => {
  const limit = parseInt(req.query.limit, 10) || 10;
  const offset = parseInt(req.query.offset, 10) || 0;
  const result = await assignmentDailyReviewConsolidationService.getRuns(req.workspaceId, { limit, offset });
  res.json({ success: true, ...result });
}));

router.get('/daily-review/consolidations/runs/:id', requireAdmin, asyncHandler(async (req, res) => {
  const result = await assignmentDailyReviewConsolidationService.getRun(parseInt(req.params.id, 10), req.workspaceId);
  if (!result) return res.status(404).json({ success: false, message: 'Daily review consolidation run not found' });
  res.json({ success: true, data: result });
}));

router.post('/daily-review/consolidations/runs/:id/cancel', requireAdmin, asyncHandler(async (req, res) => {
  const result = await assignmentDailyReviewConsolidationService.cancel(
    parseInt(req.params.id, 10),
    req.workspaceId,
    (req.session?.user ?? req.user)?.email || 'admin',
  );
  if (!result) return res.status(404).json({ success: false, message: 'Daily review consolidation run not found' });
  res.json({ success: true, data: result });
}));

router.delete('/daily-review/consolidations/runs/:id', requireAdmin, asyncHandler(async (req, res) => {
  const result = await assignmentDailyReviewConsolidationService.deleteRun(parseInt(req.params.id, 10), req.workspaceId);
  if (!result) return res.status(404).json({ success: false, message: 'Daily review consolidation run not found' });
  res.json({ success: true, data: result });
}));

router.put('/daily-review/consolidations/items/:id', requireAdmin, asyncHandler(async (req, res) => {
  const result = await assignmentDailyReviewConsolidationService.updateItem(
    parseInt(req.params.id, 10),
    req.workspaceId,
    req.body || {},
  );
  if (!result) return res.status(404).json({ success: false, message: 'Daily review consolidation item not found' });
  res.json({ success: true, data: result });
}));

router.post('/daily-review/consolidations/runs/:id/apply', requireAdmin, asyncHandler(async (req, res) => {
  const result = await assignmentDailyReviewConsolidationService.apply(
    parseInt(req.params.id, 10),
    req.workspaceId,
    {
      applyPrompt: req.body?.applyPrompt,
      applySkills: req.body?.applySkills,
      applyTechnicianCompetencies: req.body?.applyTechnicianCompetencies,
      actorEmail: (req.session?.user ?? req.user)?.email || 'admin',
    },
  );
  res.json({ success: true, data: result });
}));

router.post('/daily-review/runs/:id/cancel', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id, 10);
  const result = await assignmentDailyReviewService.cancelRun(runId, req.workspaceId, (req.session?.user ?? req.user)?.email || 'admin');
  res.json({ success: true, data: result });
}));

router.delete('/daily-review/runs/:id', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id, 10);
  const result = await assignmentDailyReviewService.deleteRun(runId, req.workspaceId);
  if (!result) return res.status(404).json({ success: false, message: 'Daily review run not found' });
  res.json({ success: true, data: result });
}));

router.post('/daily-review/runs/:id/meeting-briefing', requireAdmin, asyncHandler(async (req, res) => {
  const runId = parseInt(req.params.id, 10);
  try {
    const result = await assignmentDailyReviewService.generateMeetingBriefing(runId, req.workspaceId, {
      actorEmail: (req.session?.user ?? req.user)?.email || 'admin',
      tone: req.body?.tone || 'standup',
    });
    res.json({ success: true, data: result });
  } catch (error) {
    logger.warn('Daily review meeting briefing generation failed', { runId, error: error.message });
    res.status(400).json({ success: false, message: error.message });
  }
}));

router.post('/daily-review/runs/:id/rerun', requireAdmin, asyncHandler(async (req, res) => {
  const existing = await assignmentDailyReviewService.getRun(parseInt(req.params.id, 10));
  if (!existing) return res.status(404).json({ success: false, message: 'Daily review run not found' });
  if (existing.workspaceId !== req.workspaceId) {
    return res.status(403).json({ success: false, message: 'Run belongs to a different workspace' });
  }

  const reviewDate = existing.reviewDate instanceof Date
    ? existing.reviewDate.toISOString().slice(0, 10)
    : String(existing.reviewDate).slice(0, 10);
  const reviewStartDate = existing.summaryMetrics?.reviewStartDate || existing.summaryMetrics?.reviewWindow?.localDate || reviewDate;
  const reviewEndDate = existing.summaryMetrics?.reviewEndDate || existing.summaryMetrics?.reviewWindow?.endLocalDate || reviewStartDate;
  const result = await assignmentDailyReviewService.runReview(
    req.workspaceId,
    reviewDate,
    (req.session?.user ?? req.user)?.email || 'admin',
    { triggerSource: 'rerun', force: true, reviewStartDate, reviewEndDate },
  );

  res.json({ success: true, data: result });
}));

export default router;
