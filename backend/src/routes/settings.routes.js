import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import {
  requireAuth, requireAdmin, requireReviewer, requireWorkspaceAccess,
  requireWorkspaceMemberOrAgent,
} from '../middleware/auth.js';
import { requireWorkspace } from '../middleware/workspace.js';
import { AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import { isFreshServiceUnlinked, NOT_LINKED_MESSAGE } from '../utils/workspaceFsBinding.js';
import { requireFreshServiceOn } from '../middleware/requireFreshServiceLink.js';
import settingsRepository from '../services/settingsRepository.js';
import prisma from '../services/prisma.js';
import technicianRepository from '../services/technicianRepository.js';
import fsModeService from '../services/fsModeService.js';
import groupRepository from '../services/groupRepository.js';
import groupCoordinatorService from '../services/groupCoordinatorService.js';
import approvalCategoryService from '../services/approvalCategoryService.js';
import azureAdService from '../services/azureAdService.js';
import syncService from '../services/syncService.js';
import scheduledSyncService from '../services/scheduledSyncService.js';
import { clearReadCache } from '../services/dashboardReadCache.js';
import { sendAssignmentEmail } from '../services/sendgridNotificationService.js';
import emailHealthService from '../services/emailHealthService.js';
import { placeVoiceCall, sendSms, sendWhatsApp } from '../services/twilioNotificationService.js';
import {
  buildPublicTicketStatusUrl,
  ensurePublicTicketStatusLink,
  getPublicTicketStatusSettings,
  previewPublicTicketStatus,
  resetPublicTicketStatusLink,
  revokePublicTicketStatusLink,
  updatePublicTicketStatusSettings,
} from '../services/publicTicketStatusService.js';
import {
  getFeedbackSettings,
  updateFeedbackSettings,
  listFeedbackSubmissions,
  deleteFeedbackSubmission,
} from '../services/publicFeedbackService.js';
import urgentEscalationService from '../services/afterHoursUrgentEscalationService.js';
import userSignatureService from '../services/userSignatureService.js';
import {
  clearSenderIdentityCache,
  getSenderIdentity,
  upsertSenderIdentity,
} from '../services/workspaceEmailIdentityService.js';
import { MAX_FROM_NAME_LENGTH } from '../utils/emailSender.js';
import logger from '../utils/logger.js';

const router = express.Router();
const MASKED_SETTING_VALUE = '***MASKED***';
const SENSITIVE_SETTING_KEYS = new Set(['freshservice_api_key', 'sendgrid_api_key', 'twilio_auth_token']);
// GET /settings returns every app_settings row, so a secret stored under any
// other key (the SendGrid event-webhook token, 22 Nov 2026) is masked by name too.
const SENSITIVE_SETTING_NAME = /(^|_)(api_key|auth_token|token|secret|password)(_ws\d+)?$/i;

function isSensitiveSettingKey(key) {
  return SENSITIVE_SETTING_KEYS.has(key) || SENSITIVE_SETTING_NAME.test(String(key || ''));
}

function maskSensitiveSettings(settings) {
  for (const key of Object.keys(settings)) {
    if (settings[key] && isSensitiveSettingKey(key)) settings[key] = MASKED_SETTING_VALUE;
  }
  return settings;
}

function normalizeSettingsForUpdate(settings) {
  const normalized = { ...settings };
  for (const key of Object.keys(normalized)) {
    // The mask is never a value; a blank secret means "keep the saved one".
    if (normalized[key] === MASKED_SETTING_VALUE || (normalized[key] === '' && isSensitiveSettingKey(key))) {
      delete normalized[key];
    }
  }
  return normalized;
}

function validateE164(value, fieldName) {
  if (value === undefined || value === null || String(value).trim() === '') return;
  if (!/^\+[1-9]\d{6,14}$/.test(String(value).trim())) {
    throw new ValidationError(`${fieldName} must be in E.164 format, for example +16045550100`);
  }
}

function validateWhatsAppSender(value, fieldName) {
  if (value === undefined || value === null || String(value).trim() === '') return;
  const text = String(value).trim();
  const e164 = text.toLowerCase().startsWith('whatsapp:') ? text.slice('whatsapp:'.length) : text;
  validateE164(e164, fieldName);
}

function validateEmail(value, fieldName) {
  if (value === undefined || value === null || String(value).trim() === '') return;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value).trim())) {
    throw new ValidationError(`${fieldName} must be a valid email address`);
  }
}

function validateFromDisplayName(value, fieldName) {
  if (value === undefined || value === null || String(value).trim() === '') return;
  const text = String(value).trim();
  if (/[<>\r\n]/.test(text)) {
    throw new ValidationError(`${fieldName} cannot contain angle brackets or line breaks`);
  }
  if (text.length > MAX_FROM_NAME_LENGTH) {
    throw new ValidationError(`${fieldName} must be ${MAX_FROM_NAME_LENGTH} characters or fewer`);
  }
}

function attachWorkspaceIdIfPresent(req, _res, next) {
  const raw = req.headers['x-workspace-id'] || (req.session?.user ?? req.user)?.selectedWorkspaceId || req.query.workspaceId;
  if (raw !== undefined && raw !== null && raw !== '') {
    const workspaceId = Number(raw);
    if (!Number.isNaN(workspaceId)) req.workspaceId = workspaceId;
  }
  next();
}

function requestActor(req) {
  return req.session?.user ?? req.user ?? null;
}

/**
 * Offboarding (4.4.05): a switched-off technician's personal API keys are
 * revoked and they come off the API access list. Never throws.
 */
async function revokePersonalKeysOnDisable(tech, req) {
  if (!tech?.id || !tech.workspaceId) return;
  await import('../services/personalApiKeyService.js')
    .then(({ offboardTechnician }) => offboardTechnician(tech.workspaceId, tech.id, { reason: 'offboarded', actorEmail: requestActor(req)?.email || null }))
    .catch(() => {});
}

/**
 * The generic writers (PUT /settings, PUT /settings/:key) take any key. A
 * workspace admin must not reach another workspace's per-workspace settings
 * through them (second look, QA 11-19 item 2): `x-workspace-id: 2` and a key
 * `dashboard_viewers_ws1` granted a ws1 agent the ws1 Dashboard. Rules, for
 * everyone but super admins:
 *   - a key ending in `_ws<N>` is refused unless N is the workspace the
 *     caller is an admin of (requireAdmin checked req.workspaceId);
 *   - `dashboard_viewers_ws*` is refused outright: change it under Settings →
 *     Members, where the person is checked to belong to the workspace.
 * No screen writes `_ws<N>` keys through these routes (each feature has its
 * own route), so nothing that works today is refused.
 *
 * Company-wide settings (22 Nov 2026): every key that is NOT a `_ws<N>` key of
 * the caller's own admin workspace is global — the FreshService API key,
 * SendGrid/Twilio credentials, the sync interval, the super admin list — and
 * needs a super admin. A workspace admin gets 403 super_admin_required. The
 * Settings page shows those fields read-only to them, so no save fails there.
 */
const WORKSPACE_KEY_SUFFIX = /_ws(\d+)$/;
export const COMPANY_WIDE_SETTINGS_MESSAGE = 'Only a super admin can change company-wide settings.';
function refuseForeignWorkspaceKeys(req, keys) {
  // The super admin list is changed only through PUT /settings/admins, which records each change in
  // Access history (4.4.01). Refused here for everyone, super admins included, so no change goes unrecorded.
  if (keys.some((key) => String(key || '') === 'admin_emails')) {
    throw new AuthorizationError('The super admin list is changed under Settings → Super admins, not here.', 'setting_not_writable');
  }
  // Who may have a personal API key (4.4.05) is an access grant: changed only
  // through PUT /api/admin/personal-api-keys/users, which records each person
  // in Access history and revokes the keys of people taken off. Everyone, super admins included.
  if (keys.some((key) => String(key || '').startsWith('personal_api_key_users_ws'))) {
    throw new AuthorizationError('Who may have an API key is changed under Members → API keys, not here.', 'setting_not_writable');
  }
  if (requestActor(req)?.role === 'admin') return;
  for (const key of keys) {
    const text = String(key || '');
    if (text.startsWith('dashboard_viewers_ws')) {
      throw new AuthorizationError('Who can see the Dashboard is changed under Settings → Members, not here.', 'setting_not_writable');
    }
    const m = text.match(WORKSPACE_KEY_SUFFIX);
    if (m && Number(m[1]) !== Number(req.workspaceId)) {
      throw new AuthorizationError("That setting belongs to another workspace. You can only change your own workspace's settings.", 'workspace_mismatch');
    }
    if (!m) {
      throw new AuthorizationError(COMPANY_WIDE_SETTINGS_MESSAGE, 'super_admin_required');
    }
  }
}

// Same rule as auth.js requireGlobalAdmin (a global 'admin' role), kept local
// so the many tests that stub auth.js for this router need no new export.
function superAdminOnly(req, _res, next) {
  if (requestActor(req)?.role === 'admin') return next();
  return next(new AuthorizationError('Super admin access required', 'super_admin_required'));
}

function parsePositiveId(value, label = 'id') {
  const id = Number.parseInt(value, 10);
  if (!Number.isFinite(id) || id <= 0) throw new ValidationError(`Invalid ${label}`);
  return id;
}

function parsePositiveBigInt(value, label = 'id') {
  const text = String(value || '').trim();
  if (!/^\d+$/.test(text)) throw new ValidationError(`Invalid ${label}`);
  return BigInt(text);
}

async function ticketIdForFreshserviceNumber(workspaceId, freshserviceTicketId) {
  const ticket = await prisma.ticket.findFirst({
    where: { workspaceId, freshserviceTicketId },
    select: { id: true },
  });
  if (!ticket) throw new ValidationError('Ticket number was not found in this workspace');
  return ticket.id;
}

function serializePublicStatusTicketRow(ticket, baseUrl = null) {
  const link = ticket.publicStatusLinks?.[0] || null;
  const ticketPulseCategory = ticket.internalCategory?.name || ticket.tpSkill || null;
  const ticketPulseSubcategory = ticket.internalSubcategory?.name || ticket.tpSubskill || null;
  return {
    id: ticket.id,
    workspaceId: ticket.workspaceId,
    freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || String(ticket.freshserviceTicketId || ''),
    subject: ticket.subject || 'No subject',
    status: ticket.status || null,
    priority: ticket.assessedPriority || ({
      1: 'Low',
      2: 'Medium',
      3: 'High',
      4: 'Urgent',
    }[Number(ticket.priority)] || String(ticket.priority || '')),
    requesterName: ticket.requester?.name || null,
    assignedAgentName: ticket.assignedTech?.name || null,
    createdAt: ticket.createdAt?.toISOString?.() || null,
    updatedAt: (ticket.freshserviceUpdatedAt || ticket.updatedAt)?.toISOString?.() || null,
    ticketPulseCategory,
    ticketPulseSubcategory,
    classificationSource: ticket.internalCategory?.name || ticket.internalSubcategory?.name
      ? 'internal_taxonomy'
      : ticket.tpSkill || ticket.tpSubskill
        ? 'ticket_pulse_fields'
        : 'not_classified',
    publicLink: link ? {
      id: link.id,
      enabled: link.enabled,
      revoked: Boolean(link.revokedAt),
      expiresAt: link.expiresAt?.toISOString?.() || null,
      viewCount: link.viewCount || 0,
      lastViewedAt: link.lastViewedAt?.toISOString?.() || null,
      url: link.enabled && !link.revokedAt ? buildPublicTicketStatusUrl(link.token, baseUrl) : null,
    } : null,
  };
}

// Protect all settings routes with authentication
router.use(requireAuth);

/**
 * GET /api/settings
 * Get all settings. Admin-only (v3.7.02 role lockdown): the only caller is the
 * Settings page (SettingsContext.fetchSettings), which is itself admin-only —
 * nothing on the ticket surface reads the global settings bundle. Workspace
 * admins pass via the attached workspace id; global admins always pass.
 */
router.get(
  '/',
  attachWorkspaceIdIfPresent,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const settings = await settingsRepository.getAll();
    maskSensitiveSettings(settings);

    res.json({
      success: true,
      data: settings,
    });
  }),
);

/**
 * PUT /api/settings
 * Update multiple settings
 */
router.put(
  '/',
  attachWorkspaceIdIfPresent,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { settings } = req.body;

    if (!settings || typeof settings !== 'object') {
      throw new ValidationError('Settings object is required');
    }
    refuseForeignWorkspaceKeys(req, Object.keys(settings));

    const normalizedSettings = normalizeSettingsForUpdate(settings);

    // Validate specific settings
    if (normalizedSettings.sync_interval_minutes !== undefined) {
      const interval = Number(normalizedSettings.sync_interval_minutes);
      if (isNaN(interval) || interval < 1 || interval > 60) {
        throw new ValidationError('Sync interval must be between 1 and 60 minutes');
      }
    }

    if (normalizedSettings.dashboard_refresh_seconds !== undefined) {
      const refresh = Number(normalizedSettings.dashboard_refresh_seconds);
      if (isNaN(refresh) || refresh < 10 || refresh > 300) {
        throw new ValidationError('Dashboard refresh must be between 10 and 300 seconds');
      }
    }

    validateE164(normalizedSettings.twilio_from_number, 'Twilio phone number');
    validateWhatsAppSender(normalizedSettings.twilio_whatsapp_sender, 'WhatsApp sender');
    validateEmail(normalizedSettings.sendgrid_from_email, 'SendGrid from email');
    if (normalizedSettings.sendgrid_from_name !== undefined) {
      normalizedSettings.sendgrid_from_name = String(normalizedSettings.sendgrid_from_name ?? '').trim();
      validateFromDisplayName(normalizedSettings.sendgrid_from_name, 'From display name');
    }
    if (normalizedSettings.twilio_account_sid !== undefined
      && normalizedSettings.twilio_account_sid
      && !String(normalizedSettings.twilio_account_sid).trim().startsWith('AC')) {
      throw new ValidationError('Twilio Account SID should start with AC');
    }
    if (normalizedSettings.twilio_whatsapp_messaging_service_sid !== undefined
      && normalizedSettings.twilio_whatsapp_messaging_service_sid
      && !String(normalizedSettings.twilio_whatsapp_messaging_service_sid).trim().startsWith('MG')) {
      throw new ValidationError('Twilio WhatsApp Messaging Service SID should start with MG');
    }
    if (normalizedSettings.twilio_whatsapp_content_sid !== undefined
      && normalizedSettings.twilio_whatsapp_content_sid
      && !String(normalizedSettings.twilio_whatsapp_content_sid).trim().startsWith('HX')) {
      throw new ValidationError('Twilio WhatsApp Content SID should start with HX');
    }
    if (normalizedSettings.twilio_whatsapp_content_variables !== undefined
      && normalizedSettings.twilio_whatsapp_content_variables) {
      try {
        const parsed = JSON.parse(String(normalizedSettings.twilio_whatsapp_content_variables));
        if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
          throw new Error('must be a JSON object');
        }
      } catch (error) {
        throw new ValidationError(`WhatsApp content variables must be valid JSON: ${error.message}`);
      }
    }

    // Update settings
    const count = await settingsRepository.setMany(normalizedSettings);

    logger.info(`Updated ${count} settings`);

    // If sync interval changed, restart scheduled sync
    if (normalizedSettings.sync_interval_minutes !== undefined) {
      const newInterval = Number(normalizedSettings.sync_interval_minutes);
      logger.info(`Restarting scheduled sync after sync interval setting update: ${newInterval}m`);
      await scheduledSyncService.restart();
    }

    // The global From display name feeds the cached per-workspace sender
    // identity resolution — drop the cache so sends pick it up immediately.
    if (normalizedSettings.sendgrid_from_name !== undefined) {
      clearSenderIdentityCache();
    }

    res.json({
      success: true,
      message: `${count} settings updated successfully`,
    });
  }),
);

/**
 * GET/PUT /api/settings/reply-greeting (QA 09-18 #4)
 * Per-workspace "Hi <requester>," greeting and sign-off pre-filled into the
 * reply composer. Admin-only; agents read it through /tickets/meta.
 */
router.get(
  '/reply-greeting',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { getReplyGreetingSettings } = await import('../services/replyGreetingService.js');
    res.json({ success: true, data: await getReplyGreetingSettings(req.workspaceId) });
  }),
);

router.put(
  '/reply-greeting',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const patch = {};
    if (req.body?.enabled !== undefined) {
      if (typeof req.body.enabled !== 'boolean') throw new ValidationError('enabled must be true or false');
      patch.enabled = req.body.enabled;
    }
    for (const key of ['greeting', 'signoff']) {
      if (req.body?.[key] === undefined) continue;
      if (typeof req.body[key] !== 'string') throw new ValidationError(`${key} must be a string`);
      if (req.body[key].length > 400) throw new ValidationError(`${key} is too long (max 400 characters)`);
      patch[key] = req.body[key];
    }
    const { setReplyGreetingSettings } = await import('../services/replyGreetingService.js');
    res.json({ success: true, data: await setReplyGreetingSettings(req.workspaceId, patch) });
  }),
);

/**
 * GET/PUT /api/settings/mail-subject (3 Nov 2026)
 * Where the ticket number sits in the subject of mail Ticket Pulse sends:
 * "after" (Re: Laptop broken [TP-1]) or "before" (Re: [TP-1] Laptop broken).
 */
router.get(
  '/mail-subject',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { getMailSubjectSettings } = await import('../services/mailSubjectService.js');
    res.json({ success: true, data: await getMailSubjectSettings(req.workspaceId) });
  }),
);

router.put(
  '/mail-subject',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { REF_POSITIONS, setMailSubjectSettings } = await import('../services/mailSubjectService.js');
    if (!REF_POSITIONS.includes(req.body?.refPosition)) throw new ValidationError('refPosition must be "before" or "after"');
    const data = await setMailSubjectSettings(req.workspaceId, { refPosition: req.body.refPosition });
    logger.info(`Mail subject for workspace ${req.workspaceId}: ticket number ${data.refPosition} the subject, set by ${req.session?.user?.email || req.user?.email || 'unknown'}`);
    res.json({ success: true, data });
  }),
);

/**
 * GET /api/settings/sender-identity
 * Workspace-scoped outbound sender identity (Phase EB): the From display
 * name override, the inherited global default, and the addresses it rides on.
 */
router.get(
  '/sender-identity',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const identity = await getSenderIdentity(req.workspaceId);
    res.json({ success: true, data: { ...identity, ...(await freshserviceLaneFlags(req.workspaceId)) } });
  }),
);

// FreshService lanes (17 Sep 2026), stored in app_settings beside the identity:
// who FreshService attributes our replies/notes to, and which system mails a
// reply on an FS-born ticket. Read together with the identity so one card shows both.
async function freshserviceLaneFlags(workspaceId) {
  const [{ isFsReplyAsAgentEnabled }, { isFsBornRepliesViaTicketPulseEnabled }, { getRequesterReplyCopySettings }, { getFsHelpdeskSetting, fsHelpdeskAddresses }] = await Promise.all([
    import('../services/fsReplyAsAgentService.js'),
    import('../services/fsBornReplyLaneService.js'),
    import('../services/requesterReplyCopyService.js'),
    import('../services/fsHelpdeskAddressService.js'),
  ]);
  const [fsReplyAsAgent, fsBornRepliesViaTicketPulse, copy, fsHelpdeskEmails, effective] = await Promise.all([
    isFsReplyAsAgentEnabled(workspaceId),
    isFsBornRepliesViaTicketPulseEnabled(workspaceId),
    getRequesterReplyCopySettings(workspaceId),
    getFsHelpdeskSetting(workspaceId),
    fsHelpdeskAddresses(workspaceId).catch(() => new Set()),
  ]);
  // fsHelpdeskEmails = the override (blank = learned); fsHelpdeskEmailsEffective = what the ingest ladder uses right now.
  return {
    fsReplyAsAgent, fsBornRepliesViaTicketPulse, requesterReplyCopy: copy.enabled, requesterReplyCopyExtra: copy.extra.join(', '),
    fsHelpdeskEmails, fsHelpdeskEmailsEffective: [...effective].join(', '),
  };
}

/**
 * PUT /api/settings/sender-identity
 * Update the workspace From display name. Blank clears back to inherit.
 */
router.put(
  '/sender-identity',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    validateFromDisplayName(req.body?.fromName, 'From display name');
    if (req.body?.replyUsesAgentName !== undefined && typeof req.body.replyUsesAgentName !== 'boolean') {
      throw new ValidationError('replyUsesAgentName must be true or false');
    }
    for (const key of ['fsReplyAsAgent', 'fsBornRepliesViaTicketPulse', 'requesterReplyCopy']) {
      if (req.body?.[key] !== undefined && typeof req.body[key] !== 'boolean') throw new ValidationError(`${key} must be true or false`);
    }
    if (req.body?.requesterReplyCopyExtra !== undefined && typeof req.body.requesterReplyCopyExtra !== 'string') {
      throw new ValidationError('requesterReplyCopyExtra must be a string of e-mail addresses');
    }
    if (typeof req.body?.requesterReplyCopyExtra === 'string' && req.body.requesterReplyCopyExtra.length > 1000) {
      throw new ValidationError('requesterReplyCopyExtra is too long');
    }
    // Partial patch: only the keys the client sent are touched — a toggle
    // flip must not clear the display-name override and vice versa (SN2).
    const patch = {};
    if (req.body?.fromName !== undefined) patch.fromName = req.body.fromName;
    if (typeof req.body?.replyUsesAgentName === 'boolean') patch.replyUsesAgentName = req.body.replyUsesAgentName;
    const identity = await upsertSenderIdentity(req.workspaceId, patch, requestActor(req));
    if (typeof req.body?.fsReplyAsAgent === 'boolean') {
      const { setFsReplyAsAgentEnabled } = await import('../services/fsReplyAsAgentService.js');
      await setFsReplyAsAgentEnabled(req.workspaceId, req.body.fsReplyAsAgent);
    }
    if (typeof req.body?.fsBornRepliesViaTicketPulse === 'boolean') {
      const { setFsBornRepliesViaTicketPulseEnabled } = await import('../services/fsBornReplyLaneService.js');
      await setFsBornRepliesViaTicketPulseEnabled(req.workspaceId, req.body.fsBornRepliesViaTicketPulse);
    }
    if (typeof req.body?.fsHelpdeskEmails === 'string') {
      if (req.body.fsHelpdeskEmails.length > 1000) throw new ValidationError('fsHelpdeskEmails is too long');
      const { setFsHelpdeskAddresses } = await import('../services/fsHelpdeskAddressService.js');
      await setFsHelpdeskAddresses(req.workspaceId, req.body.fsHelpdeskEmails);
    }
    if (typeof req.body?.requesterReplyCopy === 'boolean' || typeof req.body?.requesterReplyCopyExtra === 'string') {
      const { setRequesterReplyCopySettings, parseAddressList } = await import('../services/requesterReplyCopyService.js');
      if (typeof req.body?.requesterReplyCopyExtra === 'string') {
        // A copy to a mailbox Ticket Pulse (or FreshService) reads would come straight back in as a reply or a new ticket.
        const { default: prismaClient } = await import('../services/prisma.js');
        const ours = new Set((await prismaClient.mailboxConnection.findMany({ select: { address: true } }).catch(() => [])).map((m) => String(m.address || '').toLowerCase()));
        const clash = parseAddressList(req.body.requesterReplyCopyExtra).find((a) => ours.has(a));
        if (clash) throw new ValidationError(`${clash} is a ticket mailbox — a copy there would be filed as a reply. Use a team address that no ticketing system reads.`);
      }
      await setRequesterReplyCopySettings(req.workspaceId, {
        ...(typeof req.body?.requesterReplyCopy === 'boolean' ? { enabled: req.body.requesterReplyCopy } : {}),
        ...(typeof req.body?.requesterReplyCopyExtra === 'string' ? { extra: req.body.requesterReplyCopyExtra } : {}),
      });
    }
    res.json({ success: true, data: { ...identity, ...(await freshserviceLaneFlags(req.workspaceId)) } });
  }),
);

/**
 * GET /api/settings/public-ticket-status
 * Get workspace-scoped public ticket status settings.
 */
router.get(
  '/public-ticket-status',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const settings = await getPublicTicketStatusSettings(req.workspaceId);
    res.json({ success: true, data: settings });
  }),
);

/**
 * PUT /api/settings/public-ticket-status
 * Update workspace-scoped public ticket status settings.
 */
router.put(
  '/public-ticket-status',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const settings = await updatePublicTicketStatusSettings(
      req.workspaceId,
      req.body || {},
      requestActor(req),
    );
    res.json({ success: true, data: settings });
  }),
);

/**
 * GET /api/settings/feedback-settings
 * Get workspace-scoped public feedback page settings.
 */
router.get(
  '/feedback-settings',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const settings = await getFeedbackSettings(req.workspaceId);
    res.json({ success: true, data: settings });
  }),
);

/**
 * PUT /api/settings/feedback-settings
 * Update workspace-scoped public feedback page settings.
 */
router.put(
  '/feedback-settings',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const settings = await updateFeedbackSettings(
      req.workspaceId,
      req.body || {},
      requestActor(req),
    );
    res.json({ success: true, data: settings });
  }),
);

/**
 * GET /api/settings/feedback-submissions
 * List recent first-party feedback submissions (admin; review / test cleanup).
 */
router.get(
  '/feedback-submissions',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const data = await listFeedbackSubmissions(req.workspaceId, { limit: req.query.limit });
    res.json({ success: true, data });
  }),
);

/**
 * DELETE /api/settings/feedback-submissions/:id
 * Permanently delete one feedback submission (admin).
 */
router.delete(
  '/feedback-submissions/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const data = await deleteFeedbackSubmission(req.workspaceId, req.params.id);
    res.json({ success: true, data });
  }),
);

router.get(
  '/public-ticket-status/tickets',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const workspaceId = Number(req.workspaceId);
    if (!Number.isInteger(workspaceId) || workspaceId <= 0) {
      throw new ValidationError('Workspace selection required');
    }
    const search = String(req.query.search || '').trim();
    const page = Math.max(1, Number.parseInt(req.query.page || '1', 10) || 1);
    const pageSize = Math.min(25, Math.max(5, Number.parseInt(req.query.pageSize || '10', 10) || 10));
    const skip = (page - 1) * pageSize;
    const classification = String(req.query.classification || 'all');

    const where = { workspaceId };
    const and = [];
    if (search) {
      const or = [
        { subject: { contains: search, mode: 'insensitive' } },
        { status: { contains: search, mode: 'insensitive' } },
        { ticketCategory: { contains: search, mode: 'insensitive' } },
        { tpSkill: { contains: search, mode: 'insensitive' } },
        { tpSubskill: { contains: search, mode: 'insensitive' } },
        { internalCategory: { name: { contains: search, mode: 'insensitive' } } },
        { internalSubcategory: { name: { contains: search, mode: 'insensitive' } } },
        { requester: { name: { contains: search, mode: 'insensitive' } } },
        { assignedTech: { name: { contains: search, mode: 'insensitive' } } },
      ];
      if (/^\d+$/.test(search)) {
        or.push({ freshserviceTicketId: BigInt(search) });
      }
      and.push({ OR: or });
    }
    if (classification === 'classified') {
      and.push({
        OR: [
          { internalCategoryId: { not: null } },
          { internalSubcategoryId: { not: null } },
          { tpSkill: { not: null } },
          { tpSubskill: { not: null } },
        ],
      });
    } else if (classification === 'unclassified') {
      and.push({
        internalCategoryId: null,
        internalSubcategoryId: null,
        tpSkill: null,
        tpSubskill: null,
      });
    }
    if (and.length > 0) where.AND = and;

    const [workspace, total, rows] = await Promise.all([
      prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { id: true, name: true, slug: true },
      }),
      prisma.ticket.count({ where }),
      prisma.ticket.findMany({
        where,
        orderBy: [
          { freshserviceUpdatedAt: 'desc' },
          { updatedAt: 'desc' },
          { createdAt: 'desc' },
        ],
        skip,
        take: pageSize,
        select: {
          id: true,
          freshserviceTicketId: true,
          workspaceId: true,
          subject: true,
          status: true,
          priority: true,
          assessedPriority: true,
          ticketCategory: true,
          tpSkill: true,
          tpSubskill: true,
          internalCategoryId: true,
          internalSubcategoryId: true,
          createdAt: true,
          updatedAt: true,
          freshserviceUpdatedAt: true,
          requester: { select: { name: true } },
          assignedTech: { select: { name: true } },
          internalCategory: { select: { name: true } },
          internalSubcategory: { select: { name: true } },
          publicStatusLinks: {
            where: { workspaceId },
            orderBy: { updatedAt: 'desc' },
            take: 1,
            select: {
              id: true,
              token: true,
              enabled: true,
              expiresAt: true,
              revokedAt: true,
              viewCount: true,
              lastViewedAt: true,
            },
          },
        },
      }),
    ]);

    res.json({
      success: true,
      data: {
        workspace,
        tickets: rows.map(ticket => serializePublicStatusTicketRow(ticket, req.headers.origin)),
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    });
  }),
);

router.get(
  '/public-ticket-status/tickets/:ticketId/preview',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const ticketId = parsePositiveId(req.params.ticketId, 'ticket id');
    const preview = await previewPublicTicketStatus(req.workspaceId, ticketId);
    res.json({ success: true, data: preview });
  }),
);

router.post(
  '/public-ticket-status/tickets/:ticketId/ensure-link',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const ticketId = parsePositiveId(req.params.ticketId, 'ticket id');
    const result = await ensurePublicTicketStatusLink({
      workspaceId: req.workspaceId,
      ticketId,
      actor: requestActor(req),
      baseUrl: req.headers.origin,
    });
    res.json({ success: true, data: result });
  }),
);

router.post(
  '/public-ticket-status/tickets/:ticketId/reset-link',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const ticketId = parsePositiveId(req.params.ticketId, 'ticket id');
    const result = await resetPublicTicketStatusLink({
      workspaceId: req.workspaceId,
      ticketId,
      actor: requestActor(req),
      baseUrl: req.headers.origin,
    });
    res.json({ success: true, data: result });
  }),
);

router.post(
  '/public-ticket-status/tickets/by-number/:freshserviceTicketId/reset-link',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const freshserviceTicketId = parsePositiveBigInt(req.params.freshserviceTicketId, 'ticket number');
    const ticketId = await ticketIdForFreshserviceNumber(req.workspaceId, freshserviceTicketId);
    const result = await resetPublicTicketStatusLink({
      workspaceId: req.workspaceId,
      ticketId,
      actor: requestActor(req),
      baseUrl: req.headers.origin,
    });
    res.json({ success: true, data: result });
  }),
);

router.post(
  '/public-ticket-status/tickets/:ticketId/revoke-link',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const ticketId = parsePositiveId(req.params.ticketId, 'ticket id');
    const result = await revokePublicTicketStatusLink({
      workspaceId: req.workspaceId,
      ticketId,
      actor: requestActor(req),
    });
    res.json({ success: true, data: result });
  }),
);

router.post(
  '/public-ticket-status/tickets/by-number/:freshserviceTicketId/revoke-link',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const freshserviceTicketId = parsePositiveBigInt(req.params.freshserviceTicketId, 'ticket number');
    const ticketId = await ticketIdForFreshserviceNumber(req.workspaceId, freshserviceTicketId);
    const result = await revokePublicTicketStatusLink({
      workspaceId: req.workspaceId,
      ticketId,
      actor: requestActor(req),
    });
    res.json({ success: true, data: result });
  }),
);

router.get(
  '/urgent-escalation',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const data = await urgentEscalationService.getPolicyWithDependencies(req.workspaceId);
    res.json({ success: true, data });
  }),
);

router.put(
  '/urgent-escalation',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const data = await urgentEscalationService.updatePolicy(
      req.workspaceId,
      req.body || {},
      requestActor(req),
    );
    res.json({ success: true, data });
  }),
);

router.get(
  '/urgent-escalation/candidates',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const data = await urgentEscalationService.listCandidates(req.workspaceId);
    res.json({ success: true, data });
  }),
);

// --------------------------------------------------- ticket ops (enterprise)
// SLA policies (TP-born due-date clocks), macros (quick-action bundles) and
// custom field definitions. Admin-only, per-workspace.

router.get(
  '/sla-policies',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: slaPolicyService } = await import('../services/slaPolicyService.js');
    res.json({ success: true, data: await slaPolicyService.list(req.workspaceId) });
  }),
);

router.put(
  '/sla-policies',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: slaPolicyService } = await import('../services/slaPolicyService.js');
    const policy = await slaPolicyService.upsert(req.workspaceId, req.body || {}, (req.session?.user ?? req.user) || null);
    res.json({ success: true, data: policy });
  }),
);

router.delete(
  '/sla-policies/:priority',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: slaPolicyService } = await import('../services/slaPolicyService.js');
    res.json({ success: true, data: await slaPolicyService.remove(req.workspaceId, req.params.priority, req.query.ticketTypeId ?? null) });
  }),
);

// Workspace calendar styles for the SLA routes below (QA 09-17 #1).
const CALENDAR_STYLES = ['business_hours', 'business_days'];

// Calendar-aware SLA flag (Phase SLA, QA 08-17 #9): per-workspace opt-in that
// makes SLA clocks count business minutes only (weekends + holidays pause).
// Kept as a dedicated settings route rather than widening the global
// workspace-update whitelist — it is workspace-admin config, not platform
// admin config.
router.get(
  '/sla-calendar',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: prisma } = await import('../services/prisma.js');
    const ws = await prisma.workspace.findUnique({
      where: { id: req.workspaceId },
      select: { slaCalendarAware: true, slaCalendarStyle: true },
    });
    res.json({
      success: true,
      data: {
        slaCalendarAware: ws?.slaCalendarAware === true,
        slaCalendarStyle: CALENDAR_STYLES.includes(ws?.slaCalendarStyle) ? ws.slaCalendarStyle : 'business_hours',
      },
    });
  }),
);

router.put(
  '/sla-calendar',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const enabled = req.body?.slaCalendarAware === true;
    // Style is optional — a client that only flips the switch keeps the
    // workspace's current style (QA 09-17 #1).
    const style = req.body?.slaCalendarStyle;
    if (style !== undefined && !CALENDAR_STYLES.includes(style)) {
      throw new ValidationError(`slaCalendarStyle must be one of ${CALENDAR_STYLES.join(', ')}`);
    }
    const { default: prisma } = await import('../services/prisma.js');
    const ws = await prisma.workspace.update({
      where: { id: req.workspaceId },
      data: {
        slaCalendarAware: enabled,
        ...(style !== undefined ? { slaCalendarStyle: style } : {}),
      },
      select: { slaCalendarAware: true, slaCalendarStyle: true },
    });
    // dueDatesFor caches the flag (60s) — new tickets must see the change now.
    const { default: slaPolicyService } = await import('../services/slaPolicyService.js');
    slaPolicyService.clearCalendarFlagCache();
    res.json({
      success: true,
      data: {
        slaCalendarAware: ws.slaCalendarAware === true,
        slaCalendarStyle: CALENDAR_STYLES.includes(ws?.slaCalendarStyle) ? ws.slaCalendarStyle : 'business_hours',
      },
    });
  }),
);

// API resubmission matching (Mega 08-31 Phase PA, QA #4) — Workspace-domain
// settings behind POST /api/v1/tickets' upsert: the custom-field key the
// externalRef is derived from (zero-sender-change bridge; ws5 →
// 'power_app_record_id') and the DEPRECATED transition heuristic (requester +
// subject within N days, default OFF). Same dedicated-route pattern as
// /sla-calendar — workspace-admin config, not the global workspace whitelist.
const API_RESUBMISSION_SELECT = {
  apiResubmissionMatchEnabled: true,
  apiResubmissionMatchWindowDays: true,
  externalRefCustomFieldKey: true,
};
const apiResubmissionShape = (ws) => ({
  apiResubmissionMatchEnabled: ws?.apiResubmissionMatchEnabled === true,
  apiResubmissionMatchWindowDays: Number(ws?.apiResubmissionMatchWindowDays) || 7,
  externalRefCustomFieldKey: ws?.externalRefCustomFieldKey || null,
});

router.get(
  '/api-resubmission',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const ws = await prisma.workspace.findUnique({ where: { id: req.workspaceId }, select: API_RESUBMISSION_SELECT });
    res.json({ success: true, data: apiResubmissionShape(ws) });
  }),
);

router.put(
  '/api-resubmission',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const body = req.body || {};
    const data = {};
    if (body.apiResubmissionMatchEnabled !== undefined) data.apiResubmissionMatchEnabled = body.apiResubmissionMatchEnabled === true;
    if (body.apiResubmissionMatchWindowDays !== undefined) {
      const days = Number(body.apiResubmissionMatchWindowDays);
      if (!Number.isInteger(days) || days < 1 || days > 90) {
        throw new ValidationError('apiResubmissionMatchWindowDays must be a whole number between 1 and 90');
      }
      data.apiResubmissionMatchWindowDays = days;
    }
    if (body.externalRefCustomFieldKey !== undefined) {
      const raw = body.externalRefCustomFieldKey;
      if (raw === null || raw === '') {
        data.externalRefCustomFieldKey = null;
      } else {
        const { normalizeFieldKey } = await import('../services/customFieldService.js');
        const key = normalizeFieldKey(raw);
        if (!/^[a-z][a-z0-9_]{1,59}$/.test(key)) throw new ValidationError('externalRefCustomFieldKey must be a custom-field key (snake_case, ≤60 chars)');
        // Must be one of this workspace's definitions (active or retired) —
        // a typo here would silently disable the bridge.
        const { default: customFieldService } = await import('../services/customFieldService.js');
        const defs = await customFieldService.listDefinitions(req.workspaceId, { includeInactive: true });
        if (!defs.some((d) => d.key === key)) {
          throw new ValidationError(`Unknown custom field "${key}" — pick one of this workspace's custom-field definitions`);
        }
        data.externalRefCustomFieldKey = key;
      }
    }
    if (!Object.keys(data).length) throw new ValidationError('Nothing to update');
    const ws = await prisma.workspace.update({ where: { id: req.workspaceId }, data, select: API_RESUBMISSION_SELECT });
    res.json({ success: true, data: apiResubmissionShape(ws) });
  }),
);

// Ticket-type registry: the per-workspace catalogue of ticket types (names,
// LLM descriptions, FS mapping, pill styling). Read is open to any workspace
// member AND to agent-role technicians (Phase A1 agent-allowed tier — the
// queue's type pills/filters need it); writes are admin-only.
router.get(
  '/ticket-types',
  requireWorkspace,
  requireWorkspaceMemberOrAgent,
  asyncHandler(async (req, res) => {
    const { default: ticketTypeService } = await import('../services/ticketTypeService.js');
    res.json({ success: true, data: await ticketTypeService.listTypes(req.workspaceId) });
  }),
);

router.post(
  '/ticket-types',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: ticketTypeService } = await import('../services/ticketTypeService.js');
    const created = await ticketTypeService.createType(req.workspaceId, req.body || {}, (req.session?.user ?? req.user)?.email);
    res.status(201).json({ success: true, data: created });
  }),
);

router.patch(
  '/ticket-types/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: ticketTypeService } = await import('../services/ticketTypeService.js');
    const updated = await ticketTypeService.updateType(req.workspaceId, req.params.id, req.body || {}, (req.session?.user ?? req.user)?.email);
    res.json({ success: true, data: updated });
  }),
);

// Retire (never delete) — historical tickets keep the type string.
router.delete(
  '/ticket-types/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: ticketTypeService } = await import('../services/ticketTypeService.js');
    const retired = await ticketTypeService.retireType(req.workspaceId, req.params.id, (req.session?.user ?? req.user)?.email);
    res.json({ success: true, data: retired });
  }),
);

// On-demand FS drift check (Settings "Check FreshService now" button).
router.post(
  '/ticket-types/sync',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  requireFreshServiceOn('ticket_types'),
  asyncHandler(async (req, res) => {
    const { default: ticketTypeService } = await import('../services/ticketTypeService.js');
    const { default: prisma } = await import('../services/prisma.js');
    const { default: settingsRepository } = await import('../services/settingsRepository.js');
    const { createFreshServiceClient } = await import('../integrations/freshservice.js');
    const workspace = await prisma.workspace.findUnique({
      where: { id: req.workspaceId },
      select: { freshserviceWorkspaceId: true },
    });
    // QA 11-24 #4 review: no FS link → no FS workspace filter; never read the
    // whole FreshService account's ticket-type choices into this workspace.
    if (isFreshServiceUnlinked(workspace)) {
      return res.status(409).json({ success: false, code: 'freshservice_not_linked', message: NOT_LINKED_MESSAGE });
    }
    const fsConfig = await settingsRepository.getFreshServiceConfigForWorkspace(req.workspaceId);
    if (!workspace || !fsConfig?.domain || !fsConfig?.apiKey) {
      return res.status(400).json({ success: false, message: 'FreshService is not configured for this workspace' });
    }
    const client = createFreshServiceClient(fsConfig.domain, fsConfig.apiKey, { priority: 'high', source: 'ticket-type-sync-ui' });
    const result = await ticketTypeService.syncFromFreshService(req.workspaceId, client, workspace.freshserviceWorkspaceId);
    res.json({ success: true, data: { ...result, types: await ticketTypeService.listTypes(req.workspaceId) } });
  }),
);

router.get(
  '/macros',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: ticketMacroService } = await import('../services/ticketMacroService.js');
    res.json({ success: true, data: await ticketMacroService.list(req.workspaceId, { includeInactive: true }) });
  }),
);

router.post(
  '/macros',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: ticketMacroService } = await import('../services/ticketMacroService.js');
    const macro = await ticketMacroService.create(req.workspaceId, req.body || {}, (req.session?.user ?? req.user) || null);
    res.status(201).json({ success: true, data: macro });
  }),
);

router.patch(
  '/macros/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: ticketMacroService } = await import('../services/ticketMacroService.js');
    const macro = await ticketMacroService.update(req.workspaceId, req.params.id, req.body || {}, (req.session?.user ?? req.user) || null);
    res.json({ success: true, data: macro });
  }),
);

router.delete(
  '/macros/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: ticketMacroService } = await import('../services/ticketMacroService.js');
    res.json({ success: true, data: await ticketMacroService.remove(req.workspaceId, req.params.id) });
  }),
);

router.get(
  '/ticket-templates',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const templates = await prisma.ticketTemplate.findMany({
      where: { workspaceId: req.workspaceId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    res.json({ success: true, data: templates });
  }),
);

// Create-form templates (Settings → Ticket Ops). POST + PATCH share one
// coercion table so an edit can change EVERY captured field (QA 08-26 #2:
// PATCH used to whitelist name/subject/description/priority/isActive only,
// silently dropping type/category/sort edits).
const TEMPLATE_PRIORITY_ERROR = 'Priority must be 1–4';
function coerceTemplatePriority(value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  const priority = Number(value);
  if (!Number.isInteger(priority) || priority < 1 || priority > 4) throw new ValidationError(TEMPLATE_PRIORITY_ERROR);
  return priority;
}
function coerceTemplateFields(body = {}, { partial = false } = {}) {
  const has = (key) => !partial || body[key] !== undefined;
  const data = {};
  if (has('name')) {
    const name = String(body.name || '').trim();
    if (!name) throw new ValidationError('Template needs a name');
    data.name = name.slice(0, 120);
  }
  if (has('subject')) data.subject = String(body.subject || '').slice(0, 500) || null;
  if (has('description')) data.description = body.description || null;
  if (has('priority')) data.priority = coerceTemplatePriority(body.priority) ?? null;
  if (has('ticketType')) data.ticketType = String(body.ticketType || '').trim().slice(0, 30) || null;
  if (has('internalCategoryId')) data.internalCategoryId = Number(body.internalCategoryId) || null;
  if (has('internalSubcategoryId')) data.internalSubcategoryId = Number(body.internalSubcategoryId) || null;
  if (has('sortOrder')) data.sortOrder = Number.isFinite(Number(body.sortOrder)) ? Math.trunc(Number(body.sortOrder)) : 0;
  if (partial && body.isActive !== undefined) data.isActive = body.isActive !== false;
  return data;
}
/** Prisma P2002 on @@unique([workspaceId, name]) → a friendly 400 (create + rename). */
function isTemplateNameCollision(err) {
  return err?.code === 'P2002';
}
function templateNameTakenError(name) {
  const err = new ValidationError(`A template named "${name}" already exists in this workspace — pick another name`);
  err.code = 'template_name_taken';
  return err;
}

router.post(
  '/ticket-templates',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const data = coerceTemplateFields(req.body || {});
    let template;
    try {
      template = await prisma.ticketTemplate.create({
        data: {
          workspaceId: req.workspaceId,
          ...data,
          createdBy: requestActor(req)?.email || null,
        },
      });
    } catch (err) {
      if (isTemplateNameCollision(err)) throw templateNameTakenError(data.name);
      throw err;
    }
    res.status(201).json({ success: true, data: template });
  }),
);

router.patch(
  '/ticket-templates/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const existing = await prisma.ticketTemplate.findFirst({
      where: { id: parsePositiveId(req.params.id, 'template id'), workspaceId: req.workspaceId },
    });
    if (!existing) throw new NotFoundError('Template not found');
    const patch = coerceTemplateFields(req.body || {}, { partial: true });
    let template;
    try {
      template = await prisma.ticketTemplate.update({ where: { id: existing.id }, data: patch });
    } catch (err) {
      if (isTemplateNameCollision(err)) throw templateNameTakenError(patch.name ?? existing.name);
      throw err;
    }
    res.json({ success: true, data: template });
  }),
);

router.delete(
  '/ticket-templates/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const existing = await prisma.ticketTemplate.findFirst({
      where: { id: parsePositiveId(req.params.id, 'template id'), workspaceId: req.workspaceId },
    });
    if (!existing) throw new NotFoundError('Template not found');
    await prisma.ticketTemplate.delete({ where: { id: existing.id } });
    res.json({ success: true, data: { deleted: true } });
  }),
);

// New-ticket form config (Mega 08-23 Phase TF): built-in field visibility/
// required/defaults + workspace default source / default FS-group preselect.
// TP composer only — FreshService-owned forms are untouched. Reads for the
// composer itself ride meta.form; these admin routes serve the editor.
router.get(
  '/ticket-form',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: ticketFormConfigService } = await import('../services/ticketFormConfigService.js');
    res.json({ success: true, data: await ticketFormConfigService.getResolvedForm(req.workspaceId) });
  }),
);

router.put(
  '/ticket-form',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: ticketFormConfigService } = await import('../services/ticketFormConfigService.js');
    const form = await ticketFormConfigService.update(req.workspaceId, req.body || {}, requestActor(req)?.email || null);
    res.json({ success: true, data: form });
  }),
);

router.get(
  '/custom-fields',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: customFieldService } = await import('../services/customFieldService.js');
    res.json({ success: true, data: await customFieldService.listDefinitions(req.workspaceId, { includeInactive: true }) });
  }),
);

router.post(
  '/custom-fields',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: customFieldService } = await import('../services/customFieldService.js');
    const definition = await customFieldService.createDefinition(req.workspaceId, req.body || {});
    res.status(201).json({ success: true, data: definition });
  }),
);

router.patch(
  '/custom-fields/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: customFieldService } = await import('../services/customFieldService.js');
    const definition = await customFieldService.updateDefinition(req.workspaceId, req.params.id, req.body || {});
    res.json({ success: true, data: definition });
  }),
);

router.delete(
  '/custom-fields/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: customFieldService } = await import('../services/customFieldService.js');
    res.json({ success: true, data: await customFieldService.removeDefinition(req.workspaceId, req.params.id) });
  }),
);

// ------------------------------------------------- quick notes (QA 07-06 #12)
// Canned internal notes, optionally scoped to top-level internal categories.

router.get(
  '/quick-notes',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const notes = await prisma.quickNote.findMany({
      where: { workspaceId: req.workspaceId },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });
    res.json({ success: true, data: notes });
  }),
);

router.post(
  '/quick-notes',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const name = String(req.body?.name || '').trim();
    const bodyText = String(req.body?.bodyText || '').trim();
    if (!name) throw new ValidationError('Quick note needs a name');
    if (!bodyText) throw new ValidationError('Quick note needs a body');
    const note = await prisma.quickNote.create({
      data: {
        workspaceId: req.workspaceId,
        name: name.slice(0, 120),
        bodyText,
        bodyHtml: req.body?.bodyHtml || null,
        internalCategoryIds: (Array.isArray(req.body?.internalCategoryIds) ? req.body.internalCategoryIds : [])
          .map(Number).filter((n) => Number.isInteger(n) && n > 0),
        sortOrder: Number(req.body?.sortOrder) || 0,
        createdBy: requestActor(req)?.email || null,
      },
    });
    res.status(201).json({ success: true, data: note });
  }),
);

router.patch(
  '/quick-notes/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const existing = await prisma.quickNote.findFirst({
      where: { id: parsePositiveId(req.params.id, 'quick note id'), workspaceId: req.workspaceId },
    });
    if (!existing) throw new ValidationError('Quick note not found');
    const patch = {};
    if (req.body?.name !== undefined) patch.name = String(req.body.name).trim().slice(0, 120);
    if (req.body?.bodyText !== undefined) patch.bodyText = String(req.body.bodyText).trim();
    if (req.body?.bodyHtml !== undefined) patch.bodyHtml = req.body.bodyHtml || null;
    if (req.body?.internalCategoryIds !== undefined) {
      patch.internalCategoryIds = (Array.isArray(req.body.internalCategoryIds) ? req.body.internalCategoryIds : [])
        .map(Number).filter((n) => Number.isInteger(n) && n > 0);
    }
    if (req.body?.isActive !== undefined) patch.isActive = req.body.isActive !== false;
    if (req.body?.sortOrder !== undefined) patch.sortOrder = Number(req.body.sortOrder) || 0;
    const note = await prisma.quickNote.update({ where: { id: existing.id }, data: patch });
    res.json({ success: true, data: note });
  }),
);

router.delete(
  '/quick-notes/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const existing = await prisma.quickNote.findFirst({
      where: { id: parsePositiveId(req.params.id, 'quick note id'), workspaceId: req.workspaceId },
    });
    if (!existing) throw new ValidationError('Quick note not found');
    await prisma.quickNote.delete({ where: { id: existing.id } });
    res.json({ success: true, data: { deleted: true } });
  }),
);

// ---------------------------------------------------- ticket tags (gap plan P1)
// Admin CRUD for the workspace tag palette. Tags in use can be renamed,
// recolored, deactivated (hidden from pickers, links kept) or merged; hard
// delete only when unused.

const TAG_COLORS = new Set(['slate', 'red', 'orange', 'amber', 'emerald', 'sky', 'blue', 'violet', 'pink']);

router.get(
  '/ticket-tags',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const tags = await prisma.ticketTag.findMany({
      where: { workspaceId: req.workspaceId },
      include: { _count: { select: { links: true } } },
      orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    });
    res.json({
      success: true,
      data: tags.map((t) => ({
        id: t.id, name: t.name, color: t.color, isActive: t.isActive,
        ticketCount: t._count.links, createdBy: t.createdBy,
      })),
    });
  }),
);

router.post(
  '/ticket-tags',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const name = String(req.body?.name || '').trim();
    if (!name || name.length > 60) throw new ValidationError('Tag name is required (max 60 characters)');
    const color = TAG_COLORS.has(req.body?.color) ? req.body.color : 'slate';
    try {
      const tag = await prisma.ticketTag.create({
        data: { workspaceId: req.workspaceId, name, color, createdBy: requestActor(req)?.email || null },
      });
      res.status(201).json({ success: true, data: tag });
    } catch (error) {
      if (error.code === 'P2002') throw new ValidationError('A tag with that name already exists');
      throw error;
    }
  }),
);

router.patch(
  '/ticket-tags/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const existing = await prisma.ticketTag.findFirst({
      where: { id: parsePositiveId(req.params.id, 'tag id'), workspaceId: req.workspaceId },
    });
    if (!existing) throw new ValidationError('Tag not found');
    const patch = {};
    if (req.body?.name !== undefined) {
      const name = String(req.body.name).trim();
      if (!name || name.length > 60) throw new ValidationError('Tag name is required (max 60 characters)');
      patch.name = name;
    }
    if (req.body?.color !== undefined && TAG_COLORS.has(req.body.color)) patch.color = req.body.color;
    if (req.body?.isActive !== undefined) patch.isActive = req.body.isActive !== false;
    try {
      const tag = await prisma.ticketTag.update({ where: { id: existing.id }, data: patch });
      res.json({ success: true, data: tag });
    } catch (error) {
      if (error.code === 'P2002') throw new ValidationError('A tag with that name already exists');
      throw error;
    }
  }),
);

// Merge source tag into target: relink tickets (skipping duplicates), delete source.
router.post(
  '/ticket-tags/:id/merge',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const sourceId = parsePositiveId(req.params.id, 'tag id');
    const targetId = parsePositiveId(req.body?.targetTagId, 'target tag id');
    if (sourceId === targetId) throw new ValidationError('A tag cannot be merged into itself');
    const [source, target] = await Promise.all([
      prisma.ticketTag.findFirst({ where: { id: sourceId, workspaceId: req.workspaceId } }),
      prisma.ticketTag.findFirst({ where: { id: targetId, workspaceId: req.workspaceId, isActive: true } }),
    ]);
    if (!source) throw new ValidationError('Source tag not found');
    if (!target) throw new ValidationError('Merge target must be an active tag in this workspace');
    const moved = await prisma.$transaction(async (tx) => {
      const links = await tx.ticketTagLink.findMany({ where: { tagId: sourceId }, select: { ticketId: true, createdBy: true } });
      if (links.length) {
        await tx.ticketTagLink.createMany({
          data: links.map((l) => ({ ticketId: l.ticketId, tagId: targetId, createdBy: l.createdBy })),
          skipDuplicates: true,
        });
      }
      await tx.ticketTag.delete({ where: { id: sourceId } }); // cascades source links
      return links.length;
    });
    res.json({ success: true, data: { merged: true, relinked: moved, targetTagId: targetId } });
  }),
);

router.delete(
  '/ticket-tags/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const existing = await prisma.ticketTag.findFirst({
      where: { id: parsePositiveId(req.params.id, 'tag id'), workspaceId: req.workspaceId },
      include: { _count: { select: { links: true } } },
    });
    if (!existing) throw new ValidationError('Tag not found');
    if (existing._count.links > 0) {
      throw new ValidationError(`"${existing.name}" is on ${existing._count.links} ticket${existing._count.links === 1 ? '' : 's'} — deactivate or merge it instead of deleting`);
    }
    await prisma.ticketTag.delete({ where: { id: existing.id } });
    res.json({ success: true, data: { deleted: true } });
  }),
);


/**
 * GET / PUT /api/settings/mail-triage
 * Mail triage for this workspace (plans/MAIL_TRIAGE_PLAN.md): mode off | shadow | on,
 * the team's guidance text and the monthly AI limit. `stats` is read-only.
 * Workspace admins only. Declared before PUT /:key, which would otherwise take it.
 */
router.get(
  '/mail-triage',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: mailTriageService } = await import('../services/mailTriageService.js');
    res.json({ success: true, data: await mailTriageService.settingsWithStats(req.workspaceId) });
  }),
);

router.put(
  '/mail-triage',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { default: mailTriageService } = await import('../services/mailTriageService.js');
    const body = req.body || {};
    await mailTriageService.saveSettings(req.workspaceId, {
      ...(body.mode !== undefined ? { mode: body.mode } : {}),
      ...(body.guidance !== undefined ? { guidance: body.guidance } : {}),
      ...(body.monthlyCapUsd !== undefined ? { monthlyCapUsd: body.monthlyCapUsd } : {}),
    });
    logger.info(`Mail triage settings for workspace ${req.workspaceId} changed by ${requestActor(req)?.email || 'unknown'}${body.mode !== undefined ? ` (mode ${body.mode})` : ''}`);
    res.json({ success: true, data: await mailTriageService.settingsWithStats(req.workspaceId) });
  }),
);

/**
 * PUT /api/settings/admins
 * Update the super admin list (app_settings admin_emails). Super admins only.
 * Declared before PUT /:key (22 Nov 2026): declared after it, /:key took the
 * request, found no `value` in `{ emails }` and answered 400 "Value is required",
 * so the Super admins panel could never save.
 */
router.put(
  '/admins',
  superAdminOnly,
  asyncHandler(async (req, res) => {
    const { emails } = req.body;
    if (!Array.isArray(emails) || emails.length === 0) {
      return res.status(400).json({ success: false, message: 'emails array is required and must not be empty' });
    }

    const currentUserEmail = (req.session?.user ?? req.user)?.email?.toLowerCase();
    const cleaned = emails.map(e => String(e || '').trim().toLowerCase()).filter(Boolean);

    if (currentUserEmail && !cleaned.includes(currentUserEmail)) {
      return res.status(400).json({ success: false, message: 'You cannot remove yourself from the admin list' });
    }

    const previous = await Promise.resolve().then(() => settingsRepository.get('admin_emails')).catch(() => null);
    const before = String(previous || process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
    await settingsRepository.set('admin_emails', cleaned.join(','));
    logger.info(`Admin emails updated to: ${cleaned.join(', ')}`);
    const added = cleaned.filter((e) => !before.includes(e));
    const removed = before.filter((e) => !cleaned.includes(e));
    if (added.length || removed.length) {
      const { recordAccessEvent, ACTIONS } = await import('../services/accessAuditService.js');
      await recordAccessEvent({
        workspaceId: null, actorEmail: currentUserEmail, action: ACTIONS.ADMIN_LIST_CHANGED,
        targetLabel: 'Super admins', newValue: `+${added.length} / -${removed.length}`, details: { added, removed },
      });
    }

    res.json({ success: true, data: { emails: cleaned } });
  }),
);

/**
 * PUT /api/settings/:key
 * Update a single setting
 */
router.put(
  '/:key',
  attachWorkspaceIdIfPresent,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { key } = req.params;
    const { value } = req.body;

    if (value === undefined) {
      throw new ValidationError('Value is required');
    }
    refuseForeignWorkspaceKeys(req, [key]);

    // Same rule as PUT /: the mask (or a blank secret) means "keep the saved
    // one" and is never written over the real value.
    if (Object.keys(normalizeSettingsForUpdate({ [key]: value })).length === 0) {
      return res.json({ success: true, unchanged: true, message: `Setting ${key} kept as it was` });
    }

    await settingsRepository.set(key, value);

    logger.info(`Updated setting: ${key}`);

    res.json({
      success: true,
      message: `Setting ${key} updated successfully`,
    });
  }),
);

/**
 * POST /api/settings/test-connection
 * Test FreshService connection
 */
router.post(
  '/test-connection',
  attachWorkspaceIdIfPresent,
  requireAdmin,
  asyncHandler(async (req, res) => {
    logger.info('Testing FreshService connection');

    const isConnected = await syncService.testConnection();

    res.json({
      success: true,
      connected: isConnected,
      message: isConnected
        ? 'FreshService connection successful'
        : 'FreshService connection failed',
    });
  }),
);

/**
 * GET /api/settings/email-health
 * Delivery-health summary for outbound email: current status, last success/
 * failure, 24h counts, an actionable hint, and recent failures. Powers the
 * Settings health card and the admin "email delivery failing" banner.
 */
router.get(
  '/email-health',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [status, recentFailures] = await Promise.all([
      emailHealthService.getStatus({ channel: 'email' }),
      emailHealthService.getRecentFailures({ channel: 'email', limit: 10 }),
    ]);
    res.json({ success: true, data: { ...status, recentFailures } });
  }),
);

/**
 * POST /api/settings/notification-providers/test
 * Send a real provider test using the saved global provider configuration.
 */
router.post(
  '/notification-providers/test',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const channel = String(req.body?.channel || '').trim();
    const recipient = String(req.body?.recipient || '').trim();

    if (!recipient) throw new ValidationError('Test recipient is required');

    let result;
    if (channel === 'sendgrid') {
      validateEmail(recipient, 'Test recipient');
      result = await sendAssignmentEmail({
        to: recipient,
        subject: 'Ticket Pulse notification provider test',
        body: 'This is a Ticket Pulse SendGrid test email. If you received it, email notifications are configured.',
        context: 'test',
      });
    } else if (channel === 'twilio_sms') {
      validateE164(recipient, 'Test recipient');
      result = await sendSms({
        to: recipient,
        body: 'Ticket Pulse Twilio SMS test. If you received this, SMS notifications are configured.',
      });
    } else if (channel === 'twilio_whatsapp') {
      validateE164(recipient, 'Test recipient');
      result = await sendWhatsApp({
        to: recipient,
        body: 'Ticket Pulse Twilio WhatsApp test. If you received this, WhatsApp notifications are configured.',
        variables: {
          priority: 'Test',
          ticketId: '000000',
          link: 'https://ticketpulse.local/settings',
        },
      });
    } else if (channel === 'twilio_voice') {
      validateE164(recipient, 'Test recipient');
      result = await placeVoiceCall({
        to: recipient,
        message: 'Ticket Pulse Twilio voice test. If you received this call, voice notifications are configured.',
      });
    } else {
      throw new ValidationError('Unknown notification provider test channel');
    }

    res.json({
      success: true,
      data: {
        provider: result.provider,
        providerMessageId: result.providerMessageId,
        status: result.status,
        recipient: result.to,
      },
    });
  }),
);

/**
 * POST /api/settings/initialize
 * Initialize default settings
 */
router.post(
  '/initialize',
  attachWorkspaceIdIfPresent,
  requireAdmin,
  asyncHandler(async (req, res) => {
    logger.info('Initializing default settings');

    const count = await settingsRepository.initializeDefaults();

    res.json({
      success: true,
      message: `${count} default settings initialized`,
    });
  }),
);

/**
 * GET /api/settings/admins
 * Get the list of admin emails. Falls back to ADMIN_EMAILS env var if not in DB.
 */
router.get(
  '/admins',
  requireAdmin,
  asyncHandler(async (req, res) => {
    const dbVal = await settingsRepository.get('admin_emails');
    let emails;
    if (dbVal && dbVal.trim()) {
      emails = dbVal.split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
    } else {
      emails = (process.env.ADMIN_EMAILS || '').split(',').map(e => e.trim().toLowerCase()).filter(Boolean);
    }
    res.json({ success: true, data: { emails, source: dbVal ? 'database' : 'env' } });
  }),
);

/**
 * GET /api/settings/directory/search?q=<term>
 * Entra (GAL) typeahead for adding members. Returns matching directory users
 * with photos + a workspace-aware `alreadyMember` flag so the UI can skip
 * people already on this workspace's roster. Reviewer-tier (QA 08-17 #7):
 * a read-only top-7 typeahead — reviewers manage approval categories and
 * need it to pick approval managers; admins keep it for member management.
 */
router.get(
  '/directory/search',
  requireWorkspace,
  requireWorkspaceAccess,
  requireReviewer,
  asyncHandler(async (req, res) => {
    const q = (req.query.q || '').trim();
    if (q.length < 2) return res.json({ success: true, data: [] });
    if (!azureAdService.isConfigured()) {
      return res.status(400).json({ success: false, message: 'Directory (Entra) is not configured' });
    }
    const results = await azureAdService.searchUsers(q, 7);
    // Photos in parallel (best-effort — a missing photo just renders initials).
    const withPhotos = await Promise.all(
      results.map(async (u) => ({
        ...u,
        photoUrl: u.mail ? await azureAdService.getUserPhoto(u.mail).catch(() => null) : null,
      })),
    );
    // Workspace-aware: flag directory users already on this workspace's roster.
    const emails = withPhotos.map((u) => u.mail).filter(Boolean);
    const existing = emails.length
      ? await prisma.technician.findMany({
        where: { workspaceId: req.workspaceId, email: { in: emails } },
        select: { email: true, isActive: true },
      })
      : [];
    const byEmail = new Map(existing.map((e) => [(e.email || '').toLowerCase(), e]));
    res.json({
      success: true,
      data: withPhotos.map((u) => {
        const match = byEmail.get(u.mail);
        return {
          name: u.displayName,
          email: u.mail,
          jobTitle: u.jobTitle,
          department: u.department,
          photoUrl: u.photoUrl,
          alreadyMember: !!match,
          alreadyMemberActive: match ? match.isActive : false,
        };
      }),
    });
  }),
);

/**
 * GET /api/settings/technicians
 * Get all technicians for the current workspace (active + inactive).
 */
router.get(
  '/technicians',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const techs = await technicianRepository.getAll(req.workspaceId, { lite: true });
    res.json({
      success: true,
      data: techs.map(t => ({
        id: t.id,
        name: t.name,
        email: t.email,
        photoUrl: t.photoUrl,
        isActive: t.isActive,
        origin: t.origin, // 'freshservice' | 'local'
        location: t.location,
        timezone: t.timezone,
        routingGuidance: t.routingGuidance || null,
        assignableOnly: t.assignableOnly === true, // QA 09-25 item 6
      })),
      // FreshService exit: once it is off here, the page offers to make its members local.
      freshServiceOff: await fsModeService.isFreshServiceOff(req.workspaceId),
    });
  }),
);

/**
 * POST /api/settings/technicians/make-local
 * FreshService exit, last step: this workspace's FreshService members become local
 * members. Refused while FreshService is still connected, because the sync owns them.
 */
router.post(
  '/technicians/make-local',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    if (!(await fsModeService.isFreshServiceOff(req.workspaceId))) {
      return res.status(409).json({ success: false, message: 'Turn FreshService off for this workspace first. Until then its sync manages these members.' });
    }
    const changed = await technicianRepository.makeMembersLocal(req.workspaceId);
    if (changed.length) {
      clearReadCache();
      const { recordAccessEvent, ACTIONS } = await import('../services/accessAuditService.js');
      const actorEmail = (req.session?.user ?? req.user)?.email || null;
      await recordAccessEvent({
        workspaceId: req.workspaceId, actorEmail, action: ACTIONS.MEMBERS_MADE_LOCAL,
        oldValue: 'freshservice', newValue: 'local',
        details: { count: changed.length, technicianIds: changed.map((t) => t.id) },
      });
      logger.info(`${changed.length} FreshService member(s) made local in workspace ${req.workspaceId}`);
    }
    return res.json({ success: true, data: { changed: changed.length } });
  }),
);

/**
 * GET /api/settings/signatures
 * Settings → Signatures (Mega 08-15 Phase D): workspace member list joined
 * with per-user email signatures. Admin-gated — this is the management view;
 * self-service lives at /api/agent/signature.
 */
router.get(
  '/signatures',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const result = await userSignatureService.listWorkspaceSignatures(req.workspaceId);
    res.json({ success: true, data: result });
  }),
);

/**
 * PUT /api/settings/signatures/:email
 * Admin edit of ANY member's signature in this workspace (enable/disable,
 * html/text). Owner comes from the path; the audit stamp from the session.
 */
router.put(
  '/signatures/:email',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const ownerEmail = decodeURIComponent(req.params.email || '');
    const actor = (req.session?.user ?? req.user) || null;
    const result = await userSignatureService.saveSignature(req.workspaceId, ownerEmail, req.body || {}, actor);
    res.json({ success: true, data: result });
  }),
);

/**
 * POST /api/settings/signatures/mass-apply
 * Apply a signature template ({{name}} / {{title}} / {{email}} substituted
 * from technician + Entra fields) to selected members. body.preview=true
 * renders the per-member results WITHOUT writing (preview-before-apply).
 */
router.post(
  '/signatures/mass-apply',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const actor = (req.session?.user ?? req.user) || null;
    const result = await userSignatureService.massApplySignatureTemplate(req.workspaceId, req.body || {}, actor);
    res.json({ success: true, data: result });
  }),
);

/**
 * POST /api/settings/technicians
 * Create a LOCAL (non-FreshService) agent — assignable to TP-born tickets only.
 * FreshService agents are managed by sync and cannot be created here.
 */
router.post(
  '/technicians',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { name, email, timezone, location, photoUrl } = req.body || {};
    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'name is required' });
    }
    // Enrich from Entra (authoritative): photo + location, when we have an email
    // and the client didn't already pass them from the directory pick.
    let resolvedLocation = location?.trim() || null;
    let resolvedPhoto = photoUrl || null;
    if (email && azureAdService.isConfigured()) {
      const [profile, photo] = await Promise.all([
        azureAdService.getUserProfile(email).catch(() => null),
        resolvedPhoto ? Promise.resolve(null) : azureAdService.getUserPhoto(email).catch(() => null),
      ]);
      if (!resolvedLocation) resolvedLocation = profile?.officeLocation || profile?.city || null;
      if (!resolvedPhoto) resolvedPhoto = photo || null;
    }
    const tech = await technicianRepository.createLocalAgent({
      workspaceId: req.workspaceId,
      name: name.trim(),
      email: email?.trim() || null,
      timezone: timezone || undefined,
      location: resolvedLocation,
      photoUrl: resolvedPhoto,
    });
    clearReadCache();
    logger.info(`Local agent created: ${tech.name} (${tech.id}) in workspace ${req.workspaceId}`);
    res.status(201).json({ success: true, data: { id: tech.id, name: tech.name, email: tech.email, origin: tech.origin, isActive: tech.isActive, location: tech.location, photoUrl: tech.photoUrl, timezone: tech.timezone } });
  }),
);

/**
 * PATCH /api/settings/technicians/:id
 * Edit a LOCAL agent (name/email/timezone/location). FreshService agents are
 * read-only here (managed by sync).
 */
router.patch(
  '/technicians/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const existing = await technicianRepository.getById(id);
    if (!existing || existing.workspaceId !== req.workspaceId) {
      return res.status(404).json({ success: false, message: 'Technician not found in this workspace' });
    }
    const { name, email, timezone, location, isActive, routingGuidance } = req.body || {};
    // routingGuidance is Ticket Pulse's own annotation (the AI reads it when
    // ranking candidates) — editable for ANY origin. Identity fields stay
    // sync-managed for FreshService agents.
    const identityEdit = [name, email, timezone, location, isActive].some((v) => v !== undefined);
    if (existing.origin !== 'local' && identityEdit) {
      return res.status(400).json({ success: false, message: 'FreshService agents are managed by sync and cannot be edited here.' });
    }
    const tech = await technicianRepository.update(id, {
      ...(name !== undefined ? { name: name.trim() } : {}),
      ...(email !== undefined ? { email: email?.trim()?.toLowerCase() || null } : {}),
      ...(timezone !== undefined ? { timezone } : {}),
      ...(location !== undefined ? { location: location?.trim() || null } : {}),
      ...(isActive !== undefined ? { isActive: !!isActive } : {}),
      ...(routingGuidance !== undefined ? { routingGuidance: String(routingGuidance || '').trim().slice(0, 500) || null } : {}),
    });
    clearReadCache();
    if (isActive !== undefined && !isActive) await revokePersonalKeysOnDisable(tech, req);
    res.json({ success: true, data: { id: tech.id, name: tech.name, email: tech.email, origin: tech.origin, isActive: tech.isActive } });
  }),
);

/**
 * PUT /api/settings/technicians/:id/active
 * Enable or disable a technician.
 */
router.put(
  '/technicians/:id/active',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const { isActive } = req.body;
    if (typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'isActive boolean is required' });
    }
    const tech = await technicianRepository.update(id, { isActive });
    clearReadCache();
    logger.info(`Technician ${tech.name} (${id}) ${isActive ? 'enabled' : 'disabled'}`);
    // Offboarding (4.4.05): switching a person off revokes their personal API keys.
    if (isActive === false) await revokePersonalKeysOnDisable(tech, req);
    res.json({ success: true, data: { id: tech.id, name: tech.name, isActive: tech.isActive } });
  }),
);

/**
 * GET /api/settings/groups
 * All groups (FreshService + internal) for the current workspace, with member
 * counts. Each row carries `isDefault` — whether it is the workspace's default
 * internal group for new tickets (QA 08-06 #1; at most one, workspace column).
 */
router.get(
  '/groups',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const [groups, workspace, coordinators] = await Promise.all([
      groupRepository.listForWorkspace(req.workspaceId),
      prisma.workspace.findUnique({
        where: { id: req.workspaceId },
        select: { defaultInternalGroupId: true },
      }),
      // Never fails the list: unreadable = none set.
      groupCoordinatorService.getAll(req.workspaceId),
    ]);
    const defaultId = workspace?.defaultInternalGroupId ?? null;
    res.json({
      success: true,
      data: groups.map((group) => ({
        ...group,
        isDefault: group.id === defaultId,
        coordinatorTechnicianId: coordinators[String(group.id)]?.coordinatorTechnicianId ?? null,
        backupTechnicianId: coordinators[String(group.id)]?.backupTechnicianId ?? null,
      })),
    });
  }),
);

/**
 * PUT /api/settings/groups/:id/coordinator
 * A group's coordinator and backup ({ coordinatorTechnicianId, backupTechnicianId },
 * null clears). Any group — FreshService groups too: who coordinates is
 * Ticket Pulse's own setting, used by Urgent response. Admins only, like the
 * rest of group editing.
 */
router.put(
  '/groups/:id/coordinator',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const result = await groupCoordinatorService.setForGroup(
      req.workspaceId,
      id,
      { coordinatorTechnicianId: req.body?.coordinatorTechnicianId ?? null, backupTechnicianId: req.body?.backupTechnicianId ?? null },
      requestActor(req),
    );
    res.json({ success: true, data: result });
  }),
);

/**
 * PUT /api/settings/groups/default
 * Set (or clear with groupId: null) the workspace's default internal group for
 * new tickets. Internal, active groups only — a single workspace column, so
 * "one max" is structural: setting a new default unsets the old one.
 */
router.put(
  '/groups/default',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const raw = req.body?.groupId;
    let groupId = null;
    if (raw !== null && raw !== undefined && raw !== '') {
      groupId = Number.parseInt(raw, 10);
      if (!Number.isInteger(groupId) || groupId <= 0) {
        return res.status(400).json({ success: false, message: 'groupId must be a group id or null' });
      }
      const group = await groupRepository.getById(groupId);
      if (!group || group.workspaceId !== req.workspaceId || group.origin !== 'local') {
        return res.status(400).json({ success: false, message: 'Default group must be an internal group in this workspace' });
      }
      if (!group.isActive) {
        return res.status(400).json({ success: false, message: 'Reactivate the group before making it the default' });
      }
    }
    await prisma.workspace.update({
      where: { id: req.workspaceId },
      data: { defaultInternalGroupId: groupId },
    });
    clearReadCache();
    logger.info(`Workspace ${req.workspaceId} default internal group set to ${groupId ?? 'none'}`);
    res.json({ success: true, data: { defaultInternalGroupId: groupId } });
  }),
);

/**
 * POST /api/settings/groups
 * Create an INTERNAL (TP-native) group. FreshService groups come from sync.
 */
router.post(
  '/groups',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const { name, description } = req.body || {};
    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'name is required' });
    }
    const group = await groupRepository.createInternal({
      workspaceId: req.workspaceId,
      name,
      description,
    });
    clearReadCache();
    logger.info(`Internal group created: ${group.name} (${group.id}) in workspace ${req.workspaceId}`);
    res.status(201).json({
      success: true,
      data: { id: group.id, name: group.name, origin: group.origin, isActive: group.isActive, memberCount: 0 },
    });
  }),
);

/**
 * PATCH /api/settings/groups/:id
 * Edit an internal group (name/description/isActive). FreshService groups are read-only here.
 */
router.patch(
  '/groups/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const existing = await groupRepository.getById(id);
    if (!existing || existing.workspaceId !== req.workspaceId) {
      return res.status(404).json({ success: false, message: 'Group not found in this workspace' });
    }
    const { name, description, isActive } = req.body || {};
    const group = await groupRepository.updateInternal(id, { name, description, isActive });
    clearReadCache();
    res.json({ success: true, data: { id: group.id, name: group.name, origin: group.origin, isActive: group.isActive } });
  }),
);

/**
 * GET /api/settings/groups/:id/members
 * List the technicians in a group.
 */
router.get(
  '/groups/:id/members',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const existing = await groupRepository.getById(id);
    if (!existing || existing.workspaceId !== req.workspaceId) {
      return res.status(404).json({ success: false, message: 'Group not found in this workspace' });
    }
    const members = await groupRepository.getMembers(id);
    res.json({ success: true, data: members });
  }),
);

/**
 * PUT /api/settings/groups/:id/members
 * Replace a group's membership with { technicianIds: [...] }. Internal groups only.
 */
router.put(
  '/groups/:id/members',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const existing = await groupRepository.getById(id);
    if (!existing || existing.workspaceId !== req.workspaceId) {
      return res.status(404).json({ success: false, message: 'Group not found in this workspace' });
    }
    const { technicianIds } = req.body || {};
    if (!Array.isArray(technicianIds)) {
      return res.status(400).json({ success: false, message: 'technicianIds array is required' });
    }
    const count = await groupRepository.setMembers(id, technicianIds, req.workspaceId);
    clearReadCache();
    const members = await groupRepository.getMembers(id);
    res.json({ success: true, data: { memberCount: count, members } });
  }),
);

// ------------------------------------------------------ approval categories
// Per-workspace approval categories + their approval managers. TP-only.
// Reviewer-tier (FR 08-07 #11): approvals are daily coordination, not
// admin-only setup — workspace reviewers can manage them too.

router.get(
  '/approval-categories',
  requireWorkspace,
  requireWorkspaceAccess,
  requireReviewer,
  asyncHandler(async (req, res) => {
    const categories = await approvalCategoryService.list(req.workspaceId);
    res.json({ success: true, data: categories });
  }),
);

router.post(
  '/approval-categories',
  requireWorkspace,
  requireWorkspaceAccess,
  requireReviewer,
  asyncHandler(async (req, res) => {
    const { name, description, managerEmails, sortOrder, tiers, hasAmount, amountCurrency } = req.body || {};
    const category = await approvalCategoryService.create(req.workspaceId, { name, description, managerEmails, sortOrder, tiers, hasAmount, amountCurrency });
    logger.info(`Approval category created: ${category.name} (${category.id}) in workspace ${req.workspaceId}`);
    res.status(201).json({ success: true, data: category });
  }),
);

router.patch(
  '/approval-categories/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireReviewer,
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const category = await approvalCategoryService.update(id, req.workspaceId, req.body || {});
    res.json({ success: true, data: category });
  }),
);

router.delete(
  '/approval-categories/:id',
  requireWorkspace,
  requireWorkspaceAccess,
  requireReviewer,
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const result = await approvalCategoryService.remove(id, req.workspaceId);
    res.json({ success: true, data: result });
  }),
);

/**
 * GET /api/settings/technicians/:id/workspaces
 * List workspaces where a technician (same freshserviceId) is active.
 * Useful for identifying shared technicians across workspaces.
 */
router.get(
  '/technicians/:id/workspaces',
  requireWorkspace,
  requireWorkspaceAccess,
  requireAdmin,
  asyncHandler(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const tech = await technicianRepository.getById(id);
    if (!tech) {
      return res.status(404).json({ success: false, message: 'Technician not found' });
    }
    const prismaClient = (await import('../services/prisma.js')).default;
    const siblings = await prismaClient.technician.findMany({
      where: {
        freshserviceId: tech.freshserviceId,
        isActive: true,
      },
      include: { workspace: { select: { id: true, name: true, slug: true } } },
    });
    res.json({
      success: true,
      data: siblings.map(s => ({
        workspaceId: s.workspace.id,
        workspaceName: s.workspace.name,
        workspaceSlug: s.workspace.slug,
        technicianId: s.id,
        isCurrent: s.id === id,
      })),
    });
  }),
);

export default router;
