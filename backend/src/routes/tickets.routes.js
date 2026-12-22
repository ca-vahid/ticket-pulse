import { recordCredentialEvent, ACTIONS } from '../services/accessAuditService.js';
import express from 'express';
import multer from 'multer';
import { asyncHandler } from '../middleware/errorHandler.js';
import { readCache } from '../services/dashboardReadCache.js';
import { requireWorkspace } from '../middleware/workspace.js';
import { AppError, AuthenticationError, AuthorizationError, NotFoundError, ValidationError } from '../utils/errors.js';
import { locateTicketWorkspaceForUser } from '../services/ticketWorkspaceLocator.js';
import ticketService from '../services/ticketService.js';
import scheduledTicketService from '../services/scheduledTicketService.js';
import ticketParkService, { parkView } from '../services/ticketParkService.js';
import attachmentService, { MAX_ATTACHMENT_BYTES } from '../services/attachmentService.js';
import { contentDisposition, shownName, withNameFields } from '../services/attachmentNamingRules.js';
import workspaceRepository from '../services/workspaceRepository.js';
import { heartbeatPresence, leavePresence, presenceSnapshot } from '../services/presenceService.js';
import prisma from '../services/prisma.js';
import { TICKET_SOURCE_LABELS, isRetiredInAppSource } from '../utils/ticketOrigin.js';
import logger from '../utils/logger.js';
import { csvCell } from '../utils/csv.js';
import { scopeMentions } from '../utils/mentionScope.js';
import { isValidTimeZonePreference, resolveViewerTimeZone } from '../services/viewerTimeZoneService.js';
import {
  aiVisibilityFor, hideAiSuggestionsFor, scrubRunForLevel, ticketWithAiLevel, withoutAwaitingApproval, AI_VISIBILITY,
} from '../services/aiSuggestionVisibility.js';

// Files one reply / note / forward may carry. QA 11-16 #3: it was 5, and the
// composer dropped every pasted screenshot after the fifth while the text kept
// its "[Image: pasted-image-6.png]" — 7 of 12 pictures never left the browser.
// The composer uses the same number (frontend MAX_COMPOSER_FILES).
export const MAX_FILES_PER_MESSAGE = 20;

const attachmentUpload = multer({
  storage: multer.memoryStorage(),
  // fieldSize: the reply/note text may carry pasted pictures inline; the
  // service lifts them into attachments (30 Sep 2026), so let them arrive
  // (multer's default 1 MB refused them first).
  limits: { fileSize: MAX_ATTACHMENT_BYTES, files: MAX_FILES_PER_MESSAGE, fieldSize: 8 * 1024 * 1024 },
});

/**
 * multer for a composer message, with its errors as 400s the composer can show
 * (a raw MulterError has no statusCode, so "too many files" surfaced as a 500).
 */
// Files are held in memory while a message is saved: 20 × 100 MB could pin 2 GB in one request
// (QA 11-16 review). One message may carry 150 MB in all; checked from Content-Length before
// multer reads anything (browsers always send it for FormData).
export const MAX_MESSAGE_UPLOAD_BYTES = 150 * 1024 * 1024;

function messageFilesUpload(req, res, next) {
  const declared = Number(req.headers?.['content-length']);
  if (Number.isFinite(declared) && declared > MAX_MESSAGE_UPLOAD_BYTES) {
    return next(new ValidationError(`One message can carry up to ${Math.round(MAX_MESSAGE_UPLOAD_BYTES / 1024 / 1024)} MB of files in all.`));
  }
  attachmentUpload.array('files', MAX_FILES_PER_MESSAGE)(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const message = err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE'
        ? `A message can carry up to ${MAX_FILES_PER_MESSAGE} files.`
        : err.code === 'LIMIT_FILE_SIZE'
          ? `Attachments are limited to ${Math.round(MAX_ATTACHMENT_BYTES / 1024 / 1024)} MB each.`
          : err.message;
      return next(new ValidationError(message));
    }
    return next(err);
  });
}

/**
 * Native ticketing API.
 *
 * Mounted BEFORE the global requireWorkspaceAccess chain (see routes/index.js)
 * because agents — who have no workspace_access rows — are first-class users
 * here: an active technician profile in the workspace grants access.
 */
const router = express.Router();

router.use(requireWorkspace);

async function resolveTicketActor(req, _res, next) {
  try {
    const user = (req.session?.user ?? req.user);
    const email = user?.email?.toLowerCase();
    if (!email) throw new AuthenticationError('Authentication required');

    const [workspaceRole, technician] = await Promise.all([
      user.role === 'admin'
        ? Promise.resolve('admin')
        : workspaceRepository.getAccessRole(email, req.workspaceId),
      prisma.technician.findFirst({
        where: {
          workspaceId: req.workspaceId,
          isActive: true,
          email: { equals: email, mode: 'insensitive' },
        },
        select: { id: true, name: true, timezone: true },
      }),
    ]);

    if (!workspaceRole && !technician) {
      logger.warn(`Ticketing access denied for ${email} in workspace ${req.workspaceId}`);
      // 403, not 401: authenticated-but-not-a-member must never trip the
      // frontend's credential recovery/sign-out loop (Phase A1).
      throw new AuthorizationError('You do not have access to tickets in this workspace', 'workspace_access_denied');
    }

    req.ticketActor = {
      email,
      name: user.name || technician?.name || email,
      role: user.role,
      workspaceRole: workspaceRole || null,
      technicianId: technician?.id || null,
      kind: user.role === 'admin' ? 'admin' : (workspaceRole ? 'member' : 'agent'),
    };
    // The viewer's own time zone (QA 12-14 #2): the ticket header shows times in
    // it. Kept beside the actor, not on it (the actor is written into audits).
    req.ticketViewerTimeZone = technician?.timezone || null;
    next();
  } catch (err) {
    next(err);
  }
}

router.use(resolveTicketActor);

/**
 * QA 12-01: GET waiting-on-me — the approval questions addressed to the
 * signed-in person (in To) that nobody has answered and they have not
 * written on since, while the approval is still open. Oldest first.
 * → { items: [{ ticketId, ticketRef, subject, approvalId, questionId, excerpt, askedByName, askedAt }] }
 */
async function waitingOnMeHandler(req, res) {
  const { waitingOnMe } = await import('../services/approvalQuestionService.js');
  const items = await waitingOnMe(req.workspaceId, req.ticketActor?.email);
  res.json({ success: true, data: { items } });
}

/**
 * /api/approvals (QA 12-01): the same workspace + actor gate as /api/tickets
 * (agents without a workspace_access row are first-class, like the inbox).
 */
export const approvalsRouter = express.Router();
approvalsRouter.use(requireWorkspace);
approvalsRouter.use(resolveTicketActor);
approvalsRouter.get('/waiting-on-me', asyncHandler(waitingOnMeHandler));

/** Gate for mutations: the workspace must have native ticketing switched on. */
const requireNativeTicketing = asyncHandler(async (req, _res, next) => {
  const workspace = await prisma.workspace.findUnique({
    where: { id: req.workspaceId },
    select: { nativeTicketingEnabled: true },
  });
  if (!workspace?.nativeTicketingEnabled) {
    throw new ValidationError('Native ticketing is not enabled for this workspace');
  }
  next();
});

function parseTicketId(req) {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new ValidationError('Invalid ticket id');
  return id;
}

// ------------------------------------------- autofill intake (Phase AF)
//
// POST /autofill-extract — multimodal "Autofill": the agent pastes a dump
// (Teams chat, email text, screenshots) and the model PROPOSES ticket fields.
// Declared before any `/:id` route so it is never shadowed. Any workspace
// member/agent may call it (intake is the agents' job) — NOT admin-gated —
// but the workspace must have native ticketing on. Own multer instance: the
// attachment uploader above allows 100 MB files, far too generous for a
// request that is forwarded to a paid vision model. Caps are duplicated in
// ticketIntakeExtractService (which is imported lazily, like summarize).
const AUTOFILL_MAX_TEXT_CHARS = 20000;
const AUTOFILL_MAX_NOTES_CHARS = 2000;
const AUTOFILL_MAX_IMAGES = 6;
const AUTOFILL_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const AUTOFILL_MAX_TOTAL_IMAGE_BYTES = 20 * 1024 * 1024;
const AUTOFILL_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const AUTOFILL_RATE = Object.freeze({ perMinute: 10, perHour: 60 });

const autofillUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: AUTOFILL_MAX_IMAGE_BYTES,
    files: AUTOFILL_MAX_IMAGES,
    fields: 5,
    fieldSize: 256 * 1024,
  },
  fileFilter(_req, file, cb) {
    const type = String(file.mimetype || '').toLowerCase();
    if (!type.startsWith('image/') || !AUTOFILL_IMAGE_TYPES.has(type)) {
      cb(new ValidationError(`Only JPEG, PNG, GIF or WebP images are accepted (got ${type || 'unknown'})`));
      return;
    }
    cb(null, true);
  },
});

/** multer errors carry no statusCode (→ 500); translate them into 400s. */
function autofillUploadMiddleware(req, res, next) {
  autofillUpload.array('images', AUTOFILL_MAX_IMAGES)(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      const messages = {
        LIMIT_FILE_SIZE: 'Each image must be 5 MB or smaller',
        LIMIT_FILE_COUNT: `Up to ${AUTOFILL_MAX_IMAGES} images per request`,
        LIMIT_UNEXPECTED_FILE: `Up to ${AUTOFILL_MAX_IMAGES} images per request, sent as the "images" field`,
        LIMIT_FIELD_VALUE: `Pasted text is limited to ${AUTOFILL_MAX_TEXT_CHARS.toLocaleString()} characters`,
        LIMIT_FIELD_COUNT: 'Too many form fields',
      };
      return next(new ValidationError(messages[err.code] || `Upload rejected: ${err.message}`));
    }
    return next(err);
  });
}

class AutofillRateLimitError extends AppError {
  constructor(message, retryAfterSec) {
    super(message, 429);
    this.code = 'rate_limited';
    this.retryAfterSec = retryAfterSec;
  }
}

// Per-actor sliding windows (in-memory; per instance). This is the one
// endpoint where a client loop burns dollars, so it is limited independently
// of any global limiter. Bounded: idle actors are pruned on each pass.
const autofillHits = new Map(); // actorKey -> number[] (timestamps, ascending)
const AUTOFILL_MAX_TRACKED_ACTORS = 5000;

function autofillRateLimit(req, res, next) {
  const now = Date.now();
  const key = String(req.ticketActor?.email || req.ip || 'anonymous').toLowerCase();
  const hourAgo = now - 60 * 60 * 1000;
  const minuteAgo = now - 60 * 1000;

  if (autofillHits.size >= AUTOFILL_MAX_TRACKED_ACTORS && !autofillHits.has(key)) {
    for (const [actor, stamps] of autofillHits) {
      if (!stamps.length || stamps[stamps.length - 1] < hourAgo) autofillHits.delete(actor);
    }
  }

  const stamps = (autofillHits.get(key) || []).filter((t) => t > hourAgo);
  const lastMinute = stamps.filter((t) => t > minuteAgo);

  let retryAfterSec = 0;
  if (lastMinute.length >= AUTOFILL_RATE.perMinute) {
    retryAfterSec = Math.max(1, Math.ceil((lastMinute[0] + 60 * 1000 - now) / 1000));
  } else if (stamps.length >= AUTOFILL_RATE.perHour) {
    retryAfterSec = Math.max(1, Math.ceil((stamps[0] + 60 * 60 * 1000 - now) / 1000));
  }

  if (retryAfterSec > 0) {
    autofillHits.set(key, stamps);
    res.set('Retry-After', String(retryAfterSec));
    return next(new AutofillRateLimitError(
      `Autofill is limited to ${AUTOFILL_RATE.perMinute} requests per minute and ${AUTOFILL_RATE.perHour} per hour — try again in ${retryAfterSec}s`,
      retryAfterSec,
    ));
  }

  stamps.push(now);
  autofillHits.set(key, stamps);
  return next();
}

/** Test hook: clear the per-actor windows between cases. */
export function __resetAutofillRateLimitForTests() {
  autofillHits.clear();
}

router.post(
  '/autofill-extract',
  requireNativeTicketing,
  autofillRateLimit,
  autofillUploadMiddleware,
  asyncHandler(async (req, res) => {
    const rawText = req.body?.text;
    const text = typeof rawText === 'string'
      ? rawText
      : (rawText === null || rawText === undefined ? '' : String(rawText));
    if (text.length > AUTOFILL_MAX_TEXT_CHARS) {
      throw new ValidationError(`Pasted text is limited to ${AUTOFILL_MAX_TEXT_CHARS.toLocaleString()} characters`);
    }
    // AF3: the technician's own notes (authoritative) ride in a separate field.
    const rawNotes = req.body?.notes;
    const notes = typeof rawNotes === 'string' ? rawNotes : '';
    if (notes.length > AUTOFILL_MAX_NOTES_CHARS) {
      throw new ValidationError(`Notes are limited to ${AUTOFILL_MAX_NOTES_CHARS.toLocaleString()} characters`);
    }
    const files = req.files || [];
    const totalBytes = files.reduce((sum, file) => sum + (file.size || file.buffer?.length || 0), 0);
    if (totalBytes > AUTOFILL_MAX_TOTAL_IMAGE_BYTES) {
      throw new ValidationError('Images total more than 20 MB — remove or downscale some');
    }
    if (!text.trim() && files.length === 0) {
      throw new ValidationError('Paste some text or add at least one image');
    }

    const images = files.map((file) => ({
      mimeType: file.mimetype,
      buffer: file.buffer,
      fileName: file.originalname,
    }));
    const { default: ticketIntakeExtractService } = await import('../services/ticketIntakeExtractService.js');
    const result = await ticketIntakeExtractService.extract({
      workspaceId: req.workspaceId,
      text,
      images,
      notes,
      actorEmail: req.ticketActor?.email || null,
      actorTechnicianId: req.ticketActor?.technicianId || null,
    });
    // AF2: persist what the model returned (never the images). The id comes
    // back as meta.runId so the create form can link the run to the ticket it
    // produces (POST / with intakeRunId).
    const { default: ticketIntakeRunService } = await import('../services/ticketIntakeRunService.js');
    const runId = await ticketIntakeRunService.record({
      workspaceId: req.workspaceId,
      actor: req.ticketActor,
      text,
      images,
      notes: result.data?.technicianNotes || notes,
      data: result.data,
      meta: result.meta,
    });
    res.json({ success: true, data: result.data, meta: { ...result.meta, runId } });
  }),
);

// GET /intake-runs?limit=50 — recent Autofill runs for the workspace
// (Settings → AI Usage). Admin-gated: runs carry pasted-text previews and the
// model's proposal for anyone's request. Declared before `/:id`.
router.get('/intake-runs', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: ticketIntakeRunService } = await import('../services/ticketIntakeRunService.js');
  const runs = await ticketIntakeRunService.listRecent(req.workspaceId, req.query.limit);
  res.json({ success: true, data: runs });
}));

// ------------------------------------------------------------------- reads
// "Mentions me": scopeMentions (utils/mentionScope.js) puts the session's own
// agent id on every list-shaped query — list, relief, CSV, bulk-by-query.

// "Your filters are hiding this" (FR 09-09): given the SAME query the list was
// fetched with, how many more rows would appear if each filter group were
// dropped. Read-only, and asked only when the page has something to offer.
router.get('/filter-relief', asyncHandler(async (req, res) => {
  const { default: ticketFilterReliefService } = await import('../services/ticketFilterReliefService.js');
  const data = await ticketFilterReliefService.analyse(req.workspaceId, { ...scopeMentions(req.query, req), qWords: true });
  res.json({ success: true, data });
}));

router.get('/', asyncHandler(async (req, res) => {
  // Up to 200 a page (17 Oct 2026: the Tickets pager offers 25 / 50 / 100 / 200).
  const query = scopeMentions(req.query, req);
  // QA 11-09 #5: a typed ticket number finds that ticket whatever its noise flag, grouping or status.
  query.exactRefAnyState = true;
  // Every typed word must be in the subject (set here, never read from the URL; the public API never sets it).
  query.qWords = true;
  const result = await ticketService.listTickets(req.workspaceId, query, { actor: req.ticketActor, maxPageSize: 200 });
  res.json({ success: true, data: result });
}));

// How many tickets have a mention of the signed-in agent they have not opened yet.
router.get('/mentions/unseen-count', asyncHandler(async (req, res) => {
  const { default: ticketMentionService } = await import('../services/ticketMentionService.js');
  const count = await ticketMentionService.unseenTicketCount(req.workspaceId, req.ticketActor?.technicianId || null);
  res.json({ success: true, data: { count } });
}));

// QA 11-24 #1: the department table (job class → department) the ticket pages
// use to show Department and City apart. Read-only; admins change it through
// the app_settings key `department_map`.
router.get('/department-map', asyncHandler(async (_req, res) => {
  const { describeDepartmentMap } = await import('../services/departmentMapService.js');
  res.json({ success: true, data: await describeDepartmentMap() });
}));

// Perf Phase 1 (6 Dec 2026): technician photos, apart from /meta and the list
// rows, so the base64 data crosses the wire once per 10 minutes instead of in
// every meta and list response. Private cache + the default ETag (a 304 when
// nothing changed). [{ id, photoUrl }] so demo mode scrubs it like any photo.
router.get('/meta/photos', asyncHandler(async (req, res) => {
  const technicians = await ticketService.getTechnicianPhotos(req.workspaceId);
  res.set('Cache-Control', 'private, max-age=600');
  // Perf Phase 2C review: the workspace rides a header, so the browser cache
  // must key on it (the client also puts ?ws=<id> in the URL) — a cached map
  // can never answer for another workspace.
  res.vary('X-Workspace-Id');
  res.json({ success: true, data: { technicians } });
}));

/** The viewer's resolved time zone (QA 12-17 #1); null on any failure (the page then uses today's rule). */
function viewerTimeFor(req, { includeAutomatic = false } = {}) {
  return Promise.resolve()
    .then(() => resolveViewerTimeZone({
      prisma,
      email: req.ticketActor?.email,
      technicianId: req.ticketActor?.technicianId || null,
      technicianZone: req.ticketViewerTimeZone || null,
      includeAutomatic,
    }))
    .catch(() => null);
}

// QA 12-17 #1: the account menu's "Time zone" row — the person's choice and
// what Automatic resolves to right now (`automatic`). The choice itself is
// written through PUT /preferences/ui.timeZone ('auto' or an IANA zone).
router.get('/me/time-zone', asyncHandler(async (req, res) => {
  res.json({ success: true, data: await viewerTimeFor(req, { includeAutomatic: true }) });
}));

/**
 * QA 12-18 #5: how the hand-back reason dialog behaves for the signed-in
 * person in this workspace → { mode, ask, canSkip, showAdvancedTeam }.
 * Any member or agent (everyone who can change an assignee). Never fails:
 * the defaults (always ask) when the setting cannot be read.
 */
router.get('/hand-back-policy', asyncHandler(async (req, res) => {
  const { default: settingsService } = await import('../services/handBackReasonSettingsService.js');
  const policy = await settingsService.policy(req.workspaceId, req.ticketActor?.technicianId || null);
  res.json({ success: true, data: policy });
}));

router.get('/meta', asyncHandler(async (req, res) => {
  // QA 12-17 #1: started first so its reads run beside the ones below (never rejects).
  const viewerTimePending = viewerTimeFor(req);
  const meta = await ticketService.getMeta(req.workspaceId);
  // QA 09-18 #4: the composer's greeting settings ride along so agents (who
  // cannot read /settings) get them with the rest of the workspace vocabulary.
  const replyGreeting = await import('../services/replyGreetingService.js')
    .then(({ getReplyGreetingSettings }) => getReplyGreetingSettings(req.workspaceId))
    .catch(() => null);
  // 31 Oct 2026 (Vahid): who is away at the next working moment, for the
  // assignee and @mention pickers ("Away · back Mon 16 Nov").
  const away = await import('../services/assigneeAwayService.js')
    .then(({ default: svc }) => svc.forWorkspace(req.workspaceId))
    .catch(() => new Map());
  const technicians = Array.isArray(meta?.technicians) && away.size
    ? meta.technicians.map((t) => (away.has(t.id) ? { ...t, away: away.get(t.id) } : t))
    : meta?.technicians;
  // QA 10-30 #2: a workspace that retired Resolved does not offer it.
  const resolvedRetired = await import('../services/autoCloseResolvedService.js')
    .then(({ default: svc }) => svc.isResolvedRetired(req.workspaceId))
    .catch(() => false);
  const statuses = resolvedRetired && Array.isArray(meta?.statuses)
    ? meta.statuses.filter((s) => s.baseStatus !== 'Resolved')
    : meta?.statuses;
  // FreshService switch (25 Nov 2026): the ticket pages hide every FreshService
  // affordance when the workspace is Off or never connected. Cached lookup; a
  // read error means "connected" (today's behaviour).
  const freshserviceMode = await import('../services/fsModeService.js')
    .then(({ getMode }) => getMode(req.workspaceId))
    .catch(() => 'connected');
  const freshserviceEnabled = freshserviceMode === 'connected' || freshserviceMode === 'shadow';
  // QA 12-07 #1: whether agents may pin internal notes here (composer toggle,
  // the note menu). Cached lookup; a read error means off.
  const pinnedNotesEnabled = await import('../services/ticketPinnedNoteService.js')
    .then(({ default: svc }) => svc.isEnabled(req.workspaceId))
    .catch(() => false);
  // QA 12-08 #5: how much of AI assignment this viewer may see ({ level, full }).
  const aiVisibility = await aiVisibilityFor(req.workspaceId, req.ticketActor);
  // actor.timeZone (QA 12-14 #2): the viewer's technician time zone, null without one.
  // actor.viewerTime (QA 12-17 #1): the zone they read times in and why — their
  // own choice, an approved Vacation Pulse trip covering today, or the profile.
  const viewerTime = await viewerTimePending;
  const actor = { ...req.ticketActor, timeZone: req.ticketViewerTimeZone || null, viewerTime };
  res.json({ success: true, data: { ...meta, ...(technicians ? { technicians } : {}), ...(statuses ? { statuses } : {}), resolvedRetired, freshserviceEnabled, freshserviceMode, pinnedNotesEnabled, actor, aiVisibility, ...(replyGreeting ? { replyGreeting } : {}) } });
}));

// Stat cards: several tabs (and the page + its refresh) asked at the same
// moment and each ran 17 counts on the 9-connection pool — 2-3.5 s in the
// slow-request log (26 Sep). Identical requests now share one computation;
// the 2 s window keeps cards honest right after an assign or status change.
// QA 12-03 #1 (review): "N awaiting AI approval" is a suggestion count, so a
// viewer the workspace hides AI from never gets it. Stripped on the way OUT:
// this runs before readCache, so its res.json wrapper also covers cache hits
// and coalesced replies, and the cache (keyed on workspace + URL, shared by
// every role) keeps the full body.
const stripAwaitingApprovalForHidden = asyncHandler(async (req, res, next) => {
  if (await hideAiSuggestionsFor(req.workspaceId, req.ticketActor)) {
    const send = res.json.bind(res);
    res.json = (body) => send(withoutAwaitingApproval(body));
  }
  next();
});

router.get('/stats', stripAwaitingApprovalForHidden, readCache(2000), asyncHandler(async (req, res) => {
  // ?createdWithin=7d|30d|90d (QA 10-16 #7): the list's date window, so the
  // All / Resolved / Deleted / Noise counts match what their click lists.
  const stats = await ticketService.getQueueStats(req.workspaceId, { createdWithin: req.query.createdWithin || null });
  res.json({ success: true, data: stats });
}));

// Admin-chosen quick filter cards (Mega 08-23 Phase FC). Reads ride
// meta.queueCards; this PUT is the only write. Validation (exactly 6 known
// unique keys) lives in queueCardConfigService; the admin gate is the same
// requireTicketingAdmin the sibling ticket-ops routes use (declared below —
// function declarations hoist).
// QA 09-23 #4: default status filter for the list, per workspace ([] = every status).
// QA 10-14 #1: ticket views hidden in this workspace (presentation only).
router.put('/hidden-views', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: ticketHiddenViewsService } = await import('../services/ticketHiddenViewsService.js');
  const views = await ticketHiddenViewsService.set(req.workspaceId, req.body?.views);
  res.json({ success: true, data: { views } });
}));

router.put('/default-statuses', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: ticketDefaultStatusService } = await import('../services/ticketDefaultStatusService.js');
  const statuses = await ticketDefaultStatusService.set(req.workspaceId, req.body?.statuses);
  res.json({ success: true, data: { statuses } });
}));

router.put('/queue-cards', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: queueCardConfigService } = await import('../services/queueCardConfigService.js');
  const cards = await queueCardConfigService.setCards(req.workspaceId, req.body?.cards, req.ticketActor.email);
  res.json({ success: true, data: { cards } });
}));

// ----------------------------------------------- saved filter views (per-user)

function actorIsAdmin(actor) {
  return actor?.role === 'admin' || actor?.workspaceRole === 'admin';
}

/** List the current user's own views + workspace-shared views. */
router.get('/saved-views', asyncHandler(async (req, res) => {
  const email = req.ticketActor.email;
  const views = await prisma.savedFilterView.findMany({
    where: { workspaceId: req.workspaceId, OR: [{ ownerEmail: email }, { shared: true }] },
    orderBy: [{ shared: 'asc' }, { name: 'asc' }],
  });
  res.json({
    success: true,
    data: views.map((v) => ({
      id: v.id, name: v.name, params: v.params, shared: v.shared,
      mine: v.ownerEmail === email, ownerEmail: v.ownerEmail,
    })),
  });
}));

router.post('/saved-views', asyncHandler(async (req, res) => {
  const email = req.ticketActor.email;
  const { name, params, shared } = req.body || {};
  if (!name || !String(name).trim()) return res.status(400).json({ success: false, message: 'name is required' });
  if (params === null || params === undefined || typeof params !== 'object') return res.status(400).json({ success: false, message: 'params object is required' });
  const wantShared = shared === true && actorIsAdmin(req.ticketActor);
  const view = await prisma.savedFilterView.create({
    data: { workspaceId: req.workspaceId, ownerEmail: email, name: String(name).trim().slice(0, 160), params, shared: wantShared },
  });
  res.status(201).json({ success: true, data: { id: view.id, name: view.name, params: view.params, shared: view.shared, mine: true } });
}));

router.patch('/saved-views/:id', asyncHandler(async (req, res) => {
  const email = req.ticketActor.email;
  const id = parseInt(req.params.id, 10);
  const existing = await prisma.savedFilterView.findFirst({ where: { id, workspaceId: req.workspaceId } });
  if (!existing) return res.status(404).json({ success: false, message: 'View not found' });
  const isOwner = existing.ownerEmail === email;
  const admin = actorIsAdmin(req.ticketActor);
  if (!isOwner && !admin) return res.status(403).json({ success: false, message: 'You can only edit your own views' });
  const data = {};
  if (req.body?.name !== undefined && isOwner) data.name = String(req.body.name).trim().slice(0, 160);
  if (req.body?.params !== undefined && isOwner) data.params = req.body.params;
  // Sharing is an admin-only action (owner or admin editing, but flag needs admin).
  if (req.body?.shared !== undefined) {
    if (!admin) return res.status(403).json({ success: false, message: 'Only admins can share views to the workspace' });
    data.shared = req.body.shared === true;
  }
  const view = await prisma.savedFilterView.update({ where: { id }, data });
  res.json({ success: true, data: { id: view.id, name: view.name, params: view.params, shared: view.shared, mine: view.ownerEmail === email } });
}));

router.delete('/saved-views/:id', asyncHandler(async (req, res) => {
  const email = req.ticketActor.email;
  const id = parseInt(req.params.id, 10);
  const existing = await prisma.savedFilterView.findFirst({ where: { id, workspaceId: req.workspaceId } });
  if (!existing) return res.status(404).json({ success: false, message: 'View not found' });
  if (existing.ownerEmail !== email && !actorIsAdmin(req.ticketActor)) {
    return res.status(403).json({ success: false, message: 'You can only delete your own views' });
  }
  await prisma.savedFilterView.delete({ where: { id } });
  res.json({ success: true });
}));

// -------------------------------------------- per-user UI preferences (QC1)
// Tiny JSON values keyed by (workspace, actor email, key) — queue column
// layout and friends. Keys are a hard allowlist (unknown key → 404, same
// posture as an unknown route) and values are size-capped: this is a
// preference store, not a document store.

// 'composer.greeting' (QA 09-18 #4): 'auto' adds the workspace greeting the
// moment a reply starts; 'manual' waits for the Greeting button.
const PREFERENCE_KEYS = new Set(['queue.columns', 'queue.columnWidths', 'queue.columnMap', 'queue.sideArrows', 'queue.freezeSubject', 'queue.pageSize', 'queue.createdWindow', 'queue.cards', 'ui.theme', 'ui.recentSearches', 'ui.layoutWidth', 'ui.ticketDensity', 'composer.greeting',
  // Composer (Nov 2026): the person's own switches. They were sent from the page
  // from 4.3.67 on but never listed here, so every one came back 404 and was
  // forgotten on reload.
  'composer.singleKeys', 'composer.sendStatus', 'composer.undoSend', 'composer.editor', 'composer.completion', 'composer.ai',
  // QA 11-12 #1: the morning held e-mail digest, per person per workspace ('off' = leave me out).
  'mail.heldDigest',
  // QA 12-17 #1: the time zone ticket times read in — 'auto' or an IANA zone.
  // Read user-wide (the newest row across workspaces) by viewerTimeZoneService.
  'ui.timeZone']);
// Closed-vocabulary keys get a value validator (Phase DM-A: 'ui.theme' is one
// of three strings — the cross-device seed for the theme choice).
const PREFERENCE_VALIDATORS = {
  'ui.theme': (v) => ['system', 'light', 'dark'].includes(v),
  // Search v2: the last few queries, newest first — strings only, short, few.
  'ui.recentSearches': (v) => Array.isArray(v) && v.length <= 12 && v.every((s) => typeof s === 'string' && s.trim().length > 0 && s.length <= 120),
  'ui.layoutWidth': (v) => ['full', 'comfortable', 'classic'].includes(v),
  'composer.greeting': (v) => ['auto', 'manual'].includes(v),
  'composer.singleKeys': (v) => ['on', 'off'].includes(v),
  // The status "send and set status" used last: a status name.
  'composer.sendStatus': (v) => typeof v === 'string' && v.trim().length > 0 && v.length <= 60,
  'composer.undoSend': (v) => ['on', 'off'].includes(v),
  'composer.editor': (v) => ['new', 'classic'].includes(v),
  'composer.completion': (v) => ['on', 'off'].includes(v),
  'composer.ai': (v) => ['on', 'off'].includes(v),
  'mail.heldDigest': (v) => ['on', 'off'].includes(v),
  'ui.timeZone': (v) => isValidTimeZonePreference(v),
  'ui.ticketDensity': (v) => ['compact', 'roomy', 'dense'].includes(v),
  // Column map over the wide Tickets list (2 Oct 2026): on / off.
  'queue.columnMap': (v) => typeof v === 'boolean',
  // Round scroll arrows over the wide Tickets list (QA 10-07 #1): on / off.
  'queue.sideArrows': (v) => typeof v === 'boolean',
  // Subject kept in place while the other columns scroll sideways (17 Oct 2026): on / off.
  'queue.freezeSubject': (v) => typeof v === 'boolean',
  // Tickets per page (17 Oct 2026): one of the choices the pager offers.
  'queue.pageSize': (v) => [25, 50, 100, 200].includes(v),
  // Tickets list date window (QA 10-16 #7): the person's default.
  'queue.createdWindow': (v) => ['7d', '30d', '90d', 'all'].includes(v),
  // The six quick filter cards or one slim line of counts (QA 10-21 #3).
  'queue.cards': (v) => ['cards', 'line'].includes(v),
};
const PREFERENCE_VALUE_MAX_BYTES = 8 * 1024;

function parsePreferenceKey(req) {
  const key = String(req.params.key || '');
  return PREFERENCE_KEYS.has(key) ? key : null;
}

router.get('/preferences/:key', asyncHandler(async (req, res) => {
  const key = parsePreferenceKey(req);
  if (!key) return res.status(404).json({ success: false, message: 'Unknown preference key' });
  const row = await prisma.userPreference.findUnique({
    where: { workspaceId_ownerEmail_key: { workspaceId: req.workspaceId, ownerEmail: req.ticketActor.email, key } },
  });
  // No row = "never customized" — the client falls back to its defaults.
  res.json({ success: true, data: { key, value: row ? row.value : null } });
}));

router.put('/preferences/:key', asyncHandler(async (req, res) => {
  const key = parsePreferenceKey(req);
  if (!key) return res.status(404).json({ success: false, message: 'Unknown preference key' });
  const value = req.body?.value;
  // null is rejected too: the column is a required Json (a "cleared" pref is
  // simply the row never written — GET then returns value:null for defaults).
  if (value === undefined || value === null) return res.status(400).json({ success: false, message: 'value is required' });
  let bytes;
  try {
    bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
  } catch {
    return res.status(400).json({ success: false, message: 'value must be JSON-serializable' });
  }
  if (!Number.isFinite(bytes) || bytes > PREFERENCE_VALUE_MAX_BYTES) {
    return res.status(400).json({ success: false, message: `value too large (max ${PREFERENCE_VALUE_MAX_BYTES} bytes)` });
  }
  if (PREFERENCE_VALIDATORS[key] && !PREFERENCE_VALIDATORS[key](value)) {
    return res.status(400).json({ success: false, message: `value not allowed for ${key}` });
  }
  const where = { workspaceId_ownerEmail_key: { workspaceId: req.workspaceId, ownerEmail: req.ticketActor.email, key } };
  const row = await prisma.userPreference.upsert({
    where,
    update: { value },
    create: { workspaceId: req.workspaceId, ownerEmail: req.ticketActor.email, key, value },
  });
  res.json({ success: true, data: { key, value: row.value } });
}));

// Requester typeahead for the create flow: known requesters + Entra directory.
// The workspace's Settings → Contacts people are always findable (isContact).
router.get('/requester-search', asyncHandler(async (req, res) => {
  const results = await ticketService.searchRequesters(String(req.query.q || ''), { workspaceId: req.workspaceId });
  res.json({ success: true, data: results });
}));

// Search v2: the requester page — person + service history in this workspace.
router.get('/requesters/:id', asyncHandler(async (req, res) => {
  const { requesterProfile } = await import('../services/requesterPageService.js');
  const data = await requesterProfile(req.params.id, req.workspaceId);
  res.json({ success: true, data });
}));

// Compact requester history (counts) for the peek/detail requester cards.
router.get('/requester-stats', asyncHandler(async (req, res) => {
  const stats = await ticketService.requesterStats(req.query.requesterId, req.workspaceId);
  res.json({ success: true, data: stats });
}));

// Requester profile photo from Entra — cache + decoder live in userPhotoService (shared with the
// public approval page's photo route and the approval e-mails' inline avatars); re-exported here
// for existing importers.
import { getCachedUserPhoto, decodePhotoDataUri } from '../services/userPhotoService.js';

export { getCachedUserPhoto, decodePhotoDataUri };

router.get('/requester-photo', asyncHandler(async (req, res) => {
  const photo = await getCachedUserPhoto(req.query.email);
  res.json({ success: true, data: { photo } });
}));

// ------------------------------------------------------ scheduled tickets

router.get('/scheduled', asyncHandler(async (req, res) => {
  const [pending, recent] = await Promise.all([
    scheduledTicketService.list(req.workspaceId),
    scheduledTicketService.recentlyActivated(req.workspaceId),
  ]);
  res.json({ success: true, data: { pending, recent } });
}));

router.post('/scheduled', requireNativeTicketing, asyncHandler(async (req, res) => {
  const row = await scheduledTicketService.schedule(
    req.workspaceId,
    {
      payload: req.body?.payload || {},
      scheduledForAt: req.body?.scheduledForAt,
      recurrence: req.body?.recurrence || 'none',
      endAt: req.body?.endAt || null,
      // QA 12-21 #3: "monthly on the 3rd Thursday" — 1-4 or 'last'.
      recurrenceWeek: req.body?.recurrenceWeek ?? null,
    },
    req.ticketActor,
  );
  res.status(201).json({ success: true, data: row });
}));

router.post('/scheduled/:sid/activate', requireNativeTicketing, asyncHandler(async (req, res) => {
  const result = await scheduledTicketService.activate(Number(req.params.sid), req.workspaceId, req.ticketActor);
  res.json({ success: true, data: result });
}));

router.delete('/scheduled/:sid', requireNativeTicketing, asyncHandler(async (req, res) => {
  const row = await scheduledTicketService.cancel(Number(req.params.sid), req.workspaceId, req.ticketActor);
  res.json({ success: true, data: row });
}));

// Staged attachments on a schedule (gap plan 2 P2): adopted at activation.
router.get('/scheduled/:sid/attachments', requireNativeTicketing, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await attachmentService.listStaged(Number(req.params.sid), req.workspaceId) });
}));

router.post(
  '/scheduled/:sid/attachments',
  requireNativeTicketing,
  attachmentUpload.array('files', 5),
  asyncHandler(async (req, res) => {
    const sid = Number(req.params.sid);
    const row = await prisma.scheduledTicket.findFirst({ where: { id: sid, workspaceId: req.workspaceId } });
    if (!row) throw new ValidationError('Scheduled ticket not found in this workspace');
    if (!['pending', 'error'].includes(row.status)) throw new ValidationError(`This scheduled ticket is already ${row.status}`);
    const files = req.files || [];
    if (files.length === 0) throw new ValidationError('No files were uploaded');
    const stored = [];
    for (const file of files) {
      stored.push(await attachmentService.stageForSchedule({
        workspaceId: req.workspaceId,
        scheduledTicketId: sid,
        fileName: file.originalname,
        contentType: file.mimetype,
        buffer: file.buffer,
        uploadedBy: req.ticketActor.email,
      }));
    }
    res.status(201).json({ success: true, data: stored });
  }),
);

router.delete('/scheduled/:sid/attachments/:attachmentId', requireNativeTicketing, asyncHandler(async (req, res) => {
  res.json({
    success: true,
    data: await attachmentService.removeStaged(Number(req.params.attachmentId), Number(req.params.sid), req.workspaceId),
  });
}));

router.get('/export.csv', asyncHandler(async (req, res) => {
  const result = await ticketService.listTickets(
    req.workspaceId,
    { ...scopeMentions(req.query, req), qWords: true, page: 1, pageSize: 5000 },
    // The actor: AI visibility (and the aiState filter) follow the person exporting.
    { maxPageSize: 5000, actor: req.ticketActor },
  );
  // Custom-field columns (Custom Fields Activation Phase 2): one column per
  // ACTIVE definition, capped at 10 by sortOrder (listDefinitions' order),
  // header = the definition label. Appended whenever the workspace has any
  // definitions — unconditional is simpler and more predictable for people
  // diffing exports than appearing only when a cf_* filter is active.
  const { default: customFieldService } = await import('../services/customFieldService.js');
  const cfDefs = (await customFieldService.listDefinitions(req.workspaceId)).slice(0, 10);
  // utils/csv.csvCell: quoting plus the spreadsheet-formula guard (a subject
  // "=HYPERLINK(…)" is written as text). Numbers stay numbers.
  const esc = csvCell;
  // "SLA State" = the clock-side stateChip (overdue/response_due/…) that this
  // column has always carried; "State" (Phase QX, QA 08-27 #3) = the queue's
  // FS-style "who acts next" state — appended so existing column positions
  // keep working for anyone diffing exports (custom fields still trail).
  const header = ['Ref', 'Subject', 'Status', 'Priority', 'Type', 'SLA State', 'Requester', 'Requester Email', 'Assignee', 'Category', 'Subcategory', 'Tags', 'Origin', 'Created', 'Last Activity', 'State', ...cfDefs.map((d) => d.label)];
  const lines = [header.map(esc).join(',')];
  for (const t of result.items) {
    lines.push([
      esc(t.displayRef), esc(t.subject), esc(t.status), esc(t.priority), esc(t.ticketType),
      esc(t.stateChip), esc(t.requester?.name), esc(t.requester?.email), esc(t.assignedTech?.name),
      // TP taxonomy first (canonical → tp custom fields), legacy single box last
      esc(t.internalCategory?.name || t.tpSkill || t.ticketCategory), esc(t.internalSubcategory?.name || t.tpSubskill),
      esc((t.tags || []).map((tag) => tag.name).join('; ')),
      esc(t.origin), esc(t.createdAt?.toISOString?.() || t.createdAt),
      esc(t.lastActivityAt?.toISOString?.() || t.lastActivityAt),
      esc(t.state),
      // Values stringified as stored (booleans → true/false, dates → ISO).
      ...cfDefs.map((d) => esc(t.customFields?.[d.key])),
    ].join(','));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="tickets-export-${new Date().toISOString().slice(0, 10)}.csv"`);
  res.send(`${lines.join('\n')}\n`);
}));

// ------------------------------------------------- mailbox connections (admin)

// Role refusals below are 403 AuthorizationError, never 401: the caller IS signed
// in, and a 401 sends the app into its credential-recovery loop (Phase A1). The
// Tickets page asks for the held-mail count on every load, so a viewer or
// observer hit that loop each time they opened it (18 Sep 2026).
function requireTicketingAdmin(req, _res, next) {
  const actor = req.ticketActor;
  if (actor.role !== 'admin' && actor.workspaceRole !== 'admin') {
    return next(new AuthorizationError('Admin access required', 'admin_required'));
  }
  next();
}

/**
 * API shape for a MailboxConnection row (MB-2e): strips the webhook secret
 * (clientState) and the delta cursor, adds the instant-ingest summary the
 * Ticket Mailboxes panel renders — `instantIngest` is true only while the
 * Graph subscription is active and unexpired; otherwise the poller is the
 * lane and `pollIntervalSec` is the cadence.
 */
function presentMailbox(mb) {
  if (!mb) return mb;
  const rest = { ...mb };
  delete rest.clientState;
  delete rest.deltaLink;
  const expires = mb.subscriptionExpiresAt ? new Date(mb.subscriptionExpiresAt).getTime() : 0;
  const ingestCapable = mb.isEnabled && ['ingest', 'both'].includes(mb.mode);
  return {
    ...rest,
    instantIngest: Boolean(ingestCapable && mb.subscriptionId && mb.notificationStatus === 'active' && expires > Date.now()),
    hasDeltaCursor: Boolean(mb.deltaLink),
  };
}

/**
 * Outbound Graph lane state for the workspace (Phase RL, RL-2): the most
 * recent msgraph send-health event decides whether the send lane is granted.
 * `permission_denied` (403 on createReply / sendMail) means every send is
 * silently falling back to SendGrid as ticketpulse@ — the panel shows that
 * in red with the exact grant text. Null when Graph has never been tried.
 */
async function graphSendLane(workspaceId) {
  try {
    const { default: emailHealthService } = await import('../services/emailHealthService.js');
    return await emailHealthService.getGraphSendLane(workspaceId);
  } catch (err) {
    logger.debug(`graphSendLane lookup failed (non-fatal): ${err.message}`);
    return null;
  }
}

router.get('/mailboxes', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const [mailboxes, sendLane] = await Promise.all([
    prisma.mailboxConnection.findMany({
      where: { workspaceId: req.workspaceId },
      orderBy: { id: 'asc' },
    }),
    graphSendLane(req.workspaceId),
  ]);
  const { ingestSkipCounts } = await import('../services/mailboxIngestService.js');
  // "Also known as" (11 Nov 2026): the public addresses that deliver into each mailbox.
  const { getMailboxAliases } = await import('../services/mailboxAliasService.js');
  const data = await Promise.all(mailboxes.map(async (mb) => ({ ...presentMailbox(mb), aliases: await getMailboxAliases(mb.id) })));
  res.json({ success: true, data, meta: { sendLane, ingestSkips: ingestSkipCounts(req.workspaceId) } });
}));

// Addresses that look like other names of this mailbox: the ones its recent mail was
// most often sent to, on the organisation's own domain, that are not a person. Read-only.
router.get('/mailboxes/:mailboxId/alias-suggestions', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const id = Number(req.params.mailboxId);
  const existing = Number.isInteger(id) ? await prisma.mailboxConnection.findFirst({ where: { id, workspaceId: req.workspaceId } }) : null;
  if (!existing) throw new ValidationError('Mailbox not found in this workspace');
  const { suggestMailboxAliases } = await import('../services/mailboxAliasService.js');
  res.json({ success: true, data: await suggestMailboxAliases(existing) });
}));

// ---------------------------------------------------------------- hold queue
// Phase RL (RL-4): inbound mail the ingest decision table parked for a human.
// Staff-gated (admins AND agents resolve held replies from the Tickets queue
// pill); mutations re-run the ordinary ingest paths.

function requireTicketingStaff(req, _res, next) {
  const actor = req.ticketActor;
  if (actor.role === 'admin' || actor.workspaceRole === 'admin' || actor.technicianId) return next();
  return next(new AuthorizationError('Agent or admin access required', 'staff_required'));
}

/**
 * POST /api/tickets/:id/adopt — "Adopt to edit" (FreshService switch, 25 Nov
 * 2026): an agent or admin makes an imported FreshService ticket a Ticket
 * Pulse ticket (TP-number, fully editable here). FreshService-born only; an
 * already adopted ticket answers 200 with itself (adoption is idempotent).
 */
router.post('/:id/adopt', requireTicketingStaff, requireNativeTicketing, asyncHandler(async (req, res) => {
  const id = parseTicketId(req);
  // Only once FreshService is off (or was never connected): while it is on,
  // the FreshService copy is live and adopting would fork the ticket.
  const { isFreshServiceOff } = await import('../services/fsModeService.js');
  if (!(await isFreshServiceOff(req.workspaceId))) {
    return res.status(409).json({
      success: false,
      code: 'freshservice_on',
      message: 'Adopt is only available once FreshService is off for this workspace.',
    });
  }
  const ticket = await prisma.ticket.findFirst({
    where: { id, workspaceId: req.workspaceId },
    select: { id: true, origin: true, status: true, nativeNumber: true, mirrorState: true, freshserviceTicketId: true },
  });
  if (!ticket) throw new NotFoundError('Ticket not found');
  if (ticket.status === 'Deleted') {
    throw new ValidationError('This ticket is deleted; restore it before adopting it.');
  }
  const alreadyAdopted = ticket.mirrorState === 'adopted';
  if (ticket.origin === 'ticketpulse' && !alreadyAdopted) {
    throw new ValidationError('This ticket was created in Ticket Pulse; there is nothing to adopt.');
  }
  if (!alreadyAdopted && !ticket.freshserviceTicketId) {
    throw new ValidationError('This ticket has no FreshService number to adopt from.');
  }
  const { default: fsAdoptionService } = await import('../services/fsAdoptionService.js');
  const adopted = alreadyAdopted
    ? ticket
    : await fsAdoptionService.adoptTicket(id, req.workspaceId, { actorEmail: req.ticketActor.email, reason: 'agent' });
  logger.info(`Ticket ${id} adopted from FreshService by ${req.ticketActor.email}`);
  res.json({
    success: true,
    data: {
      id: adopted?.id ?? id,
      nativeNumber: adopted?.nativeNumber ?? null,
      displayRef: adopted?.displayRef
        || (adopted?.nativeNumber !== null && adopted?.nativeNumber !== undefined ? `TP-${adopted.nativeNumber}` : null),
      mirrorState: 'adopted',
      alreadyAdopted,
    },
  });
}));

router.get('/mailboxes/held', requireTicketingStaff, asyncHandler(async (req, res) => {
  const { default: mailboxHoldService } = await import('../services/mailboxHoldService.js');
  const status = String(req.query?.status || 'held');
  const rows = await mailboxHoldService.list(req.workspaceId, { status });
  const heldCount = status === 'held' ? rows.length : await mailboxHoldService.count(req.workspaceId, 'held');
  // Mail review (11 Nov 2026): the Tickets button shows whenever Mail triage is not Off.
  const triageMode = await import('../services/mailTriageService.js')
    .then((m) => m.default.getSettings(req.workspaceId))
    .then((s) => s.mode)
    .catch(() => 'off');
  res.json({ success: true, data: rows, meta: { heldCount, triageMode } });
}));

// The queue grouped by device (QA 10-26 #3): one group per sender with three
// or more held mails, alert kinds inside; everything else as `singles`.
// Declared before /:heldId so "groups" is never read as an id.
router.get('/mailboxes/held/groups', requireTicketingStaff, asyncHandler(async (req, res) => {
  const { default: mailboxHoldService } = await import('../services/mailboxHoldService.js');
  res.json({ success: true, data: await mailboxHoldService.listGroups(req.workspaceId) });
}));

// One decision for many: { ids, action: 'attach' | 'discard', ticketId? }.
router.post('/mailboxes/held/bulk', requireTicketingStaff, asyncHandler(async (req, res) => {
  const { default: mailboxHoldService } = await import('../services/mailboxHoldService.js');
  const action = String(req.body?.action || '');
  const ticketId = req.body?.ticketId !== undefined && req.body?.ticketId !== null ? Number(req.body.ticketId) : null;
  if (action === 'attach' && (!Number.isInteger(ticketId) || ticketId <= 0)) throw new ValidationError('ticketId is required');
  const result = await mailboxHoldService.bulk(req.workspaceId, req.body?.ids, action, { ticketId, actor: req.ticketActor });
  res.json({ success: true, data: result });
}));

// Mail thread gaps (Dec 2026), one-off repair: held mail that belongs to a ticket's
// conversation (it answers the ticket's mail or held mail that does, or it shares the
// ticket's Outlook conversation with someone on the ticket), added in received order.
// Admin. { ticketId | ticketRef: 'TP-1234', dryRun = true, heldIds?, conversationIds?, useGraph = true, reopen = false }.
// A dry run (the default) only reads; send dryRun: false to add what the plan lists.
router.post('/mailboxes/held/conversation-backfill', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const body = req.body || {};
  let ticketId = Number(body.ticketId);
  if (!Number.isInteger(ticketId) || ticketId <= 0) {
    const ref = String(body.ticketRef || '').trim().match(/^TP-(\d+)$/i);
    if (ref) {
      const found = await prisma.ticket.findFirst({ where: { workspaceId: req.workspaceId, origin: 'ticketpulse', nativeNumber: Number(ref[1]) }, select: { id: true } });
      ticketId = found?.id || NaN;
    }
  }
  if (!Number.isInteger(ticketId) || ticketId <= 0) throw new ValidationError('ticketId (or ticketRef like TP-1234) is required');
  const list = (v) => (Array.isArray(v) ? v : []);
  const { default: mailboxHoldService } = await import('../services/mailboxHoldService.js');
  const data = await mailboxHoldService.conversationBackfill(ticketId, req.workspaceId, {
    dryRun: body.dryRun !== false,
    actor: req.ticketActor,
    heldIds: list(body.heldIds).map(Number).filter((n) => Number.isInteger(n) && n > 0).slice(0, 200),
    conversationIds: list(body.conversationIds).map((v) => String(v || '').trim()).filter(Boolean).slice(0, 20),
    useGraph: body.useGraph !== false,
    // Quiet by default: no event per mail, a closed ticket stays closed. reopen: true runs the
    // ordinary reopen rules once (one "Requester replied" for the newest requester mail).
    reopen: body.reopen === true,
  });
  res.json({ success: true, data });
}));

// Repeat alerts in a burst: off | shadow (default) | on. Reading is staff, changing is admin.
router.get('/mailboxes/burst-grouping', requireTicketingStaff, asyncHandler(async (req, res) => {
  const { default: mailboxHoldService } = await import('../services/mailboxHoldService.js');
  res.json({ success: true, data: { mode: await mailboxHoldService.getBurstFoldMode(req.workspaceId) } });
}));

router.put('/mailboxes/burst-grouping', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: mailboxHoldService } = await import('../services/mailboxHoldService.js');
  res.json({ success: true, data: { mode: await mailboxHoldService.setBurstFoldMode(req.workspaceId, req.body?.mode) } });
}));

// One held message in full (17 Oct 2026): the Tickets "unmatched replies"
// popup shows the email and why it is waiting next to the choices.
router.get('/mailboxes/held/:heldId', requireTicketingStaff, asyncHandler(async (req, res) => {
  const { default: mailboxHoldService } = await import('../services/mailboxHoldService.js');
  res.json({ success: true, data: await mailboxHoldService.get(Number(req.params.heldId), req.workspaceId) });
}));

router.post('/mailboxes/held/:heldId/attach', requireTicketingStaff, asyncHandler(async (req, res) => {
  const ticketId = Number(req.body?.ticketId);
  if (!Number.isInteger(ticketId) || ticketId <= 0) throw new ValidationError('ticketId is required');
  const { default: mailboxHoldService } = await import('../services/mailboxHoldService.js');
  // reopen: false adds the mail to a closed ticket without reopening it (as in Mail review).
  const reopen = typeof req.body?.reopen === 'boolean' ? { reopen: req.body.reopen } : {};
  const result = await mailboxHoldService.attach(Number(req.params.heldId), ticketId, req.ticketActor, { workspaceId: req.workspaceId, ...reopen });
  res.json({ success: true, data: result });
}));

// Replies sent from a team mailbox in Outlook are filed on their ticket (28 Nov
// 2026): on unless switched off. Reading is staff, changing is admin.
router.get('/mailboxes/self-send-filing', requireTicketingStaff, asyncHandler(async (req, res) => {
  const { selfSendReplyFilingEnabled } = await import('../services/mailboxIngestService.js');
  res.json({ success: true, data: { enabled: await selfSendReplyFilingEnabled(req.workspaceId) } });
}));

router.put('/mailboxes/self-send-filing', requireTicketingAdmin, asyncHandler(async (req, res) => {
  if (typeof req.body?.enabled !== 'boolean') throw new ValidationError('enabled must be true or false');
  const { setSelfSendReplyFiling } = await import('../services/mailboxIngestService.js');
  res.json({ success: true, data: { enabled: await setSelfSendReplyFiling(req.workspaceId, req.body.enabled) } });
}));

router.post('/mailboxes/held/:heldId/create', requireTicketingStaff, asyncHandler(async (req, res) => {
  const { default: mailboxHoldService } = await import('../services/mailboxHoldService.js');
  const result = await mailboxHoldService.createTicket(Number(req.params.heldId), {
    requesterEmail: req.body?.requesterEmail || null,
    actor: req.ticketActor,
    workspaceId: req.workspaceId,
  });
  res.status(201).json({ success: true, data: result });
}));

router.post('/mailboxes/held/:heldId/discard', requireTicketingStaff, asyncHandler(async (req, res) => {
  const { default: mailboxHoldService } = await import('../services/mailboxHoldService.js');
  const held = await mailboxHoldService.discard(Number(req.params.heldId), req.ticketActor, { workspaceId: req.workspaceId });
  res.json({ success: true, data: held });
}));

// ---------------------------------------------------------------- mail review
// Mail triage (plans/MAIL_TRIAGE_PLAN.md, 11 Nov 2026): the held-mail queue as a
// page, with the AI's suggestion on every row. Staff-gated like the hold queue;
// running a judgement again is for admins. Specific paths come before /:heldId.

const mailTriage = async () => (await import('../services/mailTriageService.js')).default;
function heldIdParam(req) {
  const id = Number(req.params.heldId);
  if (!Number.isInteger(id) || id <= 0) throw new ValidationError('heldId must be a number');
  return id;
}

router.get('/mail-review', requireTicketingStaff, asyncHandler(async (req, res) => {
  const tab = ['waiting', 'done', 'log', 'skipped'].includes(String(req.query?.tab)) ? String(req.query.tab) : 'waiting';
  const result = await (await mailTriage()).list(req.workspaceId, {
    tab,
    limit: req.query?.limit,
    before: req.query?.before,
    outcome: req.query?.outcome || null,
    confidence: req.query?.confidence || null,
    action: req.query?.action || null,
  });
  res.json({ success: true, data: result.data, meta: result.meta });
}));

router.get('/mail-review/ticket-search', requireTicketingStaff, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await (await mailTriage()).ticketSearch(req.workspaceId, req.query?.q) });
}));

router.post('/mail-review/bulk-accept', requireTicketingStaff, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await (await mailTriage()).bulkAccept(req.workspaceId, req.body?.heldIds, req.ticketActor) });
}));

// "Discard N as junk": only "Found in Junk" holds; same staff gate as the single discard.
router.post('/mail-review/discard-junk', requireTicketingStaff, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await (await mailTriage()).discardJunk(req.workspaceId, req.body?.heldIds, req.ticketActor) });
}));

// Mail thread gaps (Dec 2026): "Attach all N to TP-n" for one conversation's held mail.
router.post('/mail-review/conversation-attach', requireTicketingStaff, asyncHandler(async (req, res) => {
  const body = req.body || {};
  res.json({
    success: true,
    data: await (await mailTriage()).attachConversation(req.workspaceId, body.heldIds, Number(body.ticketId), req.ticketActor, {
      ...(typeof body.reopen === 'boolean' ? { reopen: body.reopen } : {}),
    }),
  });
}));

router.get('/mail-review/:heldId', requireTicketingStaff, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await (await mailTriage()).detail(req.workspaceId, heldIdParam(req)) });
}));

router.post('/mail-review/:heldId/resolve', requireTicketingStaff, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const data = await (await mailTriage()).resolve(req.workspaceId, heldIdParam(req), {
    action: body.action,
    ticketId: body.ticketId,
    ...(typeof body.reopen === 'boolean' ? { reopen: body.reopen } : {}),
    ...(body.requesterEmail !== undefined ? { requesterEmail: body.requesterEmail } : {}),
    decisionId: body.decisionId || null,
  }, req.ticketActor);
  res.json({ success: true, data });
}));

router.post('/mail-review/:heldId/undo', requireTicketingStaff, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await (await mailTriage()).undo(req.workspaceId, heldIdParam(req), req.ticketActor) });
}));

router.post('/mail-review/:heldId/rejudge', requireTicketingAdmin, asyncHandler(async (req, res) => {
  res.json({ success: true, data: await (await mailTriage()).rejudge(req.workspaceId, heldIdParam(req)) });
}));

/** Validates the optional mailbox→group/type routing fields (T3.1). */
async function resolveMailboxRouting(req) {
  const out = {};
  if (req.body?.defaultGroupId !== undefined) {
    const raw = req.body.defaultGroupId;
    if (raw === null || raw === '') {
      out.defaultGroupId = null;
    } else {
      if (!/^\d+$/.test(String(raw))) throw new ValidationError('defaultGroupId must be a group id');
      const groupFsId = BigInt(String(raw));
      const group = await prisma.group.findFirst({
        where: { workspaceId: req.workspaceId, freshserviceId: groupFsId, isActive: true },
      });
      if (!group) throw new ValidationError('Group not found in this workspace');
      out.defaultGroupId = groupFsId;
    }
  }
  if (req.body?.defaultInternalGroupId !== undefined) {
    const raw = req.body.defaultInternalGroupId;
    if (raw === null || raw === '') {
      out.defaultInternalGroupId = null;
    } else {
      const id = parseInt(raw, 10);
      if (!Number.isInteger(id)) throw new ValidationError('defaultInternalGroupId must be a group id');
      const group = await prisma.group.findFirst({
        where: { id, workspaceId: req.workspaceId, origin: 'local', isActive: true },
      });
      if (!group) throw new ValidationError('Internal group not found in this workspace');
      out.defaultInternalGroupId = id;
    }
  }
  if (req.body?.defaultTicketType !== undefined) {
    const type = req.body.defaultTicketType;
    if (type === null || type === '') out.defaultTicketType = null;
    else {
      // Validated against the workspace's ticket-type registry (normalizes
      // aliases/case to the canonical name; throws with the valid list).
      const { default: ticketTypeService } = await import('../services/ticketTypeService.js');
      out.defaultTicketType = await ticketTypeService.normalizeTypeName(req.workspaceId, type);
    }
  }
  return out;
}

/**
 * Which addresses are "our own mailboxes" (the mail-loop guard, 24 Nov 2026) is
 * cached for a minute: forget it when a connection is created, changed
 * (enabled, disabled, aliases) or deleted. The last good list stays as the
 * fallback for a failed read. Never throws.
 */
async function forgetOwnMailboxes() {
  await import('../services/originalRecipientsService.js')
    .then((m) => m.invalidateOwnMailboxCache({ keepLastGood: true }))
    .catch(() => {});
}

router.post('/mailboxes', requireTicketingAdmin, requireNativeTicketing, asyncHandler(async (req, res) => {
  const address = String(req.body?.address || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address)) throw new ValidationError('A valid mailbox address is required');
  const mode = ['ingest', 'send', 'both'].includes(req.body?.mode) ? req.body.mode : 'both';
  const routing = await resolveMailboxRouting(req);
  const wantsPrimary = req.body?.isPrimary === true;
  let mailbox = await prisma.mailboxConnection.create({
    data: {
      workspaceId: req.workspaceId,
      address,
      displayName: req.body?.displayName?.trim() || null,
      mode,
      pollIntervalSec: Math.max(15, Math.min(3600, Number(req.body?.pollIntervalSec) || 60)),
      createdBy: req.ticketActor.email,
      ...routing,
    },
  }).catch((err) => {
    if (err.code === 'P2002') throw new ValidationError('That mailbox is already connected to this workspace');
    throw err;
  });
  if (wantsPrimary) {
    // "Set primary" semantics (MB-1g): exactly one primary per workspace —
    // the transaction clears the previous one.
    const { setPrimaryMailbox } = await import('../services/mailboxPicker.js');
    mailbox = await setPrimaryMailbox(req.workspaceId, mailbox.id, true);
  }
  await forgetOwnMailboxes();
  res.status(201).json({ success: true, data: presentMailbox(mailbox) });
}));

router.patch('/mailboxes/:mailboxId', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const id = Number(req.params.mailboxId);
  const existing = await prisma.mailboxConnection.findFirst({ where: { id, workspaceId: req.workspaceId } });
  if (!existing) throw new ValidationError('Mailbox not found in this workspace');
  const data = await resolveMailboxRouting(req);
  if (req.body?.mode && ['ingest', 'send', 'both'].includes(req.body.mode)) data.mode = req.body.mode;
  if (req.body?.isEnabled !== undefined) data.isEnabled = req.body.isEnabled === true;
  if (req.body?.displayName !== undefined) data.displayName = req.body.displayName?.trim() || null;
  if (req.body?.pollIntervalSec !== undefined) data.pollIntervalSec = Math.max(15, Math.min(3600, Number(req.body.pollIntervalSec) || 60));
  // Phase RL (RL-4): per-mailbox safety switch + agent Cc intake toggle.
  if (req.body?.intakeProfile !== undefined) {
    const { INTAKE_PROFILES } = await import('../utils/mailboxProfile.js');
    if (!INTAKE_PROFILES.includes(req.body.intakeProfile)) {
      throw new ValidationError(`intakeProfile must be one of ${INTAKE_PROFILES.join(', ')}`);
    }
    data.intakeProfile = req.body.intakeProfile;
  }
  if (req.body?.newTicketPolicy !== undefined) {
    const { NEW_TICKET_POLICIES } = await import('../services/mailboxHoldService.js');
    if (!NEW_TICKET_POLICIES.includes(req.body.newTicketPolicy)) {
      throw new ValidationError(`newTicketPolicy must be one of ${NEW_TICKET_POLICIES.join(', ')}`);
    }
    data.newTicketPolicy = req.body.newTicketPolicy;
  }
  if (req.body?.agentCcIntake !== undefined) data.agentCcIntake = req.body.agentCcIntake === true;
  // "Also known as" is validated and saved first: a refused address changes nothing else.
  const aliasService = await import('../services/mailboxAliasService.js');
  if (req.body?.aliases !== undefined) await aliasService.setMailboxAliases(existing, req.body.aliases);
  let mailbox = Object.keys(data).length > 0
    ? await prisma.mailboxConnection.update({ where: { id }, data })
    : existing;
  if (req.body?.isPrimary !== undefined) {
    // "Set primary" semantics (MB-1g): `true` makes this the workspace's
    // outbound sender and clears any other primary in one transaction;
    // `false` just un-stars this row (the picker then falls back to id asc).
    const { setPrimaryMailbox } = await import('../services/mailboxPicker.js');
    mailbox = await setPrimaryMailbox(req.workspaceId, id, req.body.isPrimary === true);
  }
  if (req.body?.isEnabled !== undefined || req.body?.aliases !== undefined) await forgetOwnMailboxes();
  res.json({ success: true, data: { ...presentMailbox(mailbox), aliases: await aliasService.getMailboxAliases(id) } });
}));

router.delete('/mailboxes/:mailboxId', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const id = Number(req.params.mailboxId);
  const existing = await prisma.mailboxConnection.findFirst({ where: { id, workspaceId: req.workspaceId } });
  if (!existing) throw new ValidationError('Mailbox not found in this workspace');
  await prisma.mailboxConnection.delete({ where: { id } });
  await import('../services/mailboxAliasService.js').then((m) => m.clearMailboxAliases(id)).catch(() => {});
  await forgetOwnMailboxes();
  res.json({ success: true });
}));

// ---------------------------------- category↔group affinity (T3.3 groundwork)
// Admin API only for now — the full mapping UX ships with per-group taxonomies.

router.get('/category-group-links', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const links = await prisma.categoryGroupLink.findMany({
    where: { workspaceId: req.workspaceId },
    orderBy: { id: 'asc' },
  });
  res.json({ success: true, data: links });
}));

router.put('/category-group-links', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const entries = Array.isArray(req.body?.links) ? req.body.links : [];
  const cleaned = [];
  for (const entry of entries) {
    const categoryId = Number(entry?.categoryId);
    const groupRaw = String(entry?.groupId ?? '');
    if (!Number.isInteger(categoryId) || !/^\d+$/.test(groupRaw)) {
      throw new ValidationError('Each link needs a categoryId and a groupId');
    }
    cleaned.push({ categoryId, groupId: BigInt(groupRaw) });
  }
  const catIds = [...new Set(cleaned.map((c) => c.categoryId))];
  if (catIds.length) {
    const owned = await prisma.competencyCategory.count({ where: { id: { in: catIds }, workspaceId: req.workspaceId } });
    if (owned !== catIds.length) throw new ValidationError('A category does not belong to this workspace');
  }
  const groupIds = [...new Set(cleaned.map((c) => c.groupId))];
  if (groupIds.length) {
    const owned = await prisma.group.count({ where: { workspaceId: req.workspaceId, freshserviceId: { in: groupIds } } });
    if (owned !== groupIds.length) throw new ValidationError('A group does not belong to this workspace');
  }
  await prisma.$transaction([
    prisma.categoryGroupLink.deleteMany({ where: { workspaceId: req.workspaceId } }),
    ...(cleaned.length ? [prisma.categoryGroupLink.createMany({
      data: cleaned.map((c) => ({ workspaceId: req.workspaceId, ...c, createdBy: req.ticketActor.email })),
    })] : []),
  ]);
  const links = await prisma.categoryGroupLink.findMany({ where: { workspaceId: req.workspaceId }, orderBy: { id: 'asc' } });
  res.json({ success: true, data: links });
}));

// ------------------------------------------------------ reply templates (T3.7)

router.get('/templates', asyncHandler(async (req, res) => {
  const templates = await prisma.replyTemplate.findMany({
    where: { workspaceId: req.workspaceId, isActive: true },
    orderBy: { name: 'asc' },
  });
  res.json({ success: true, data: templates });
}));

router.post('/templates', asyncHandler(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const bodyText = String(req.body?.bodyText || '').trim();
  const bodyHtml = req.body?.bodyHtml ? String(req.body.bodyHtml) : null;
  if (!name || name.length > 120) throw new ValidationError('Template name is required (max 120 characters)');
  if (!bodyText) throw new ValidationError('Template body is required');
  const categoryId = req.body?.categoryId ? Number(req.body.categoryId) : null;
  if (categoryId) {
    const category = await prisma.competencyCategory.findFirst({ where: { id: categoryId, workspaceId: req.workspaceId } });
    if (!category) throw new ValidationError('Category not found in this workspace');
  }
  const template = await prisma.replyTemplate.create({
    data: { workspaceId: req.workspaceId, name, bodyText, bodyHtml, categoryId, createdBy: req.ticketActor.email },
  });
  res.status(201).json({ success: true, data: template });
}));

router.delete('/templates/:templateId', asyncHandler(async (req, res) => {
  const id = Number(req.params.templateId);
  const existing = await prisma.replyTemplate.findFirst({ where: { id, workspaceId: req.workspaceId, isActive: true } });
  if (!existing) throw new ValidationError('Template not found');
  const isOwner = existing.createdBy === req.ticketActor.email;
  const isAdmin = req.ticketActor.role === 'admin' || req.ticketActor.workspaceRole === 'admin';
  if (!isOwner && !isAdmin) throw new ValidationError('Only the creator or an admin can remove a template');
  await prisma.replyTemplate.update({ where: { id }, data: { isActive: false } });
  res.json({ success: true });
}));

// --------------------------------------------------- presence (gap plan 2 P4)
// In-memory "also viewing" only — nothing stored, no durations (team-safe).
// Works for both origins; not gated on the native-ticketing flag.

router.get('/presence', asyncHandler(async (req, res) => {
  res.json({ success: true, data: presenceSnapshot(req.workspaceId) });
}));

router.post('/:id/presence', asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  const { email, name } = req.ticketActor;
  if (req.body?.leaving) {
    leavePresence(req.workspaceId, ticketId, email);
    res.json({ success: true, data: { viewers: [] } });
    return;
  }
  const viewers = heartbeatPresence(req.workspaceId, ticketId, { email, name, composing: req.body?.composing ?? null });
  res.json({ success: true, data: { viewers: viewers.filter((v) => v.email !== email) } });
}));

// --------------------------------------------------------- tags (gap plan P1)
// TP-side tag layer for BOTH origins — never written back to FreshService.
// CRUD is admin-only (Settings → Ticket Ops); linking is any ticket actor.

router.get('/tags', asyncHandler(async (req, res) => {
  const tags = await prisma.ticketTag.findMany({
    where: { workspaceId: req.workspaceId, isActive: true },
    select: { id: true, name: true, color: true },
    orderBy: { name: 'asc' },
  });
  res.json({ success: true, data: tags });
}));

router.put('/:id/tags', asyncHandler(async (req, res) => {
  const result = await ticketService.setTags(
    parseTicketId(req), req.workspaceId, req.body?.tagIds, req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

// ---------------------------------------------- bulk by query (gap plan P2.2)
// Apply one action to EVERYTHING matching the current filter (not just the
// page). Preview first for the confirm count; expectedTotal guards staleness.

// ------------------------------------------------------------------ parked
// A park is a marker, not a status (plans/PARKED_BUILD_PLAN.md): the ticket
// goes to Pending (FreshService sees 3) and wakes on its date. Standard role
// or higher (readonly is refused app-wide by blockReadonlyWrites).

router.get('/:id/park', asyncHandler(async (req, res) => {
  const id = parseTicketId(req);
  const [active, history] = await Promise.all([ticketParkService.activePark(id), ticketParkService.history(id)]);
  res.json({ success: true, data: { active: parkView(active), history: history.map(parkView).map((p, i) => ({ ...p, endedAt: history[i].endedAt, endReason: history[i].endReason, endedBy: history[i].endedBy })) } });
}));

router.post('/:id/park', asyncHandler(async (req, res) => {
  const result = await ticketParkService.park(parseTicketId(req), req.workspaceId, {
    kind: req.body?.kind,
    until: req.body?.until,
    reason: req.body?.reason,
    waitingOn: req.body?.waitingOn,
  }, req.ticketActor, { source: 'agent' });
  res.status(201).json({ success: true, data: result });
}));

// HR notices: the clear date the notice states (null when there is none).
router.get('/:id/park-suggestion', asyncHandler(async (req, res) => {
  const data = await ticketParkService.hrSuggestion(parseTicketId(req), req.workspaceId);
  res.json({ success: true, data });
}));

router.delete('/:id/park', asyncHandler(async (req, res) => {
  // ?keepStatus=1 (the board's Parked → Pending drop, QA 12-18 #6): end the
  // park, leave the status as it is. Default: back to Open, as the button.
  const keepStatus = String(req.query?.keepStatus || '') === '1';
  const result = await ticketParkService.unpark(parseTicketId(req), req.workspaceId, { reason: 'unparked', reopen: !keepStatus, wake: true }, req.ticketActor);
  res.json({ success: true, data: result });
}));

// Bulk park / unpark for a selection (one reason for all). Coordinators+.
router.post('/bulk-park', asyncHandler(async (req, res) => {
  if (req.ticketActor.kind === 'agent') throw new ValidationError('Bulk parking requires coordinator or admin access');
  const ids = (Array.isArray(req.body?.ids) ? req.body.ids : []).map(Number).filter(Boolean).slice(0, 200);
  if (!ids.length) throw new ValidationError('Choose at least one ticket');
  const unpark = req.body?.unpark === true;
  const results = [];
  for (const id of ids) {
    try {
      const r = unpark
        ? await ticketParkService.unpark(id, req.workspaceId, { reason: 'unparked', reopen: true }, req.ticketActor)
        : await ticketParkService.park(id, req.workspaceId, {
          kind: req.body?.kind, until: req.body?.until, reason: req.body?.reason, waitingOn: req.body?.waitingOn,
        }, req.ticketActor, { source: 'bulk' });
      results.push({ id, ok: true, ...(unpark ? { unparked: r.unparked } : {}) });
    } catch (err) {
      results.push({ id, ok: false, error: err.message });
    }
  }
  res.json({ success: true, data: { done: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok), results } });
}));

// Bulk delete (2 Oct 2026): a mixed selection — TP-born via the TP delete,
// FS-born deleted IN FreshService — one at a time, continue-on-failure.
// Same people as the single deletes (reviewer/admin). Synchronous, capped at
// BULK_DELETE_MAX so a request stays well inside the client timeout even
// when every FreshService call waits its full interactive queue budget; the
// Tickets page sends one id per request so it can show exact progress.
const BULK_DELETE_MAX = 25;
router.post('/bulk-delete', asyncHandler(async (req, res) => {
  const actor = req.ticketActor;
  const allowed = actor.role === 'admin' || actor.workspaceRole === 'admin' || actor.workspaceRole === 'reviewer';
  if (!allowed) throw new AuthorizationError('Deleting tickets requires reviewer or admin access.', 'delete_requires_reviewer');
  const raw = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const ids = [...new Set(raw.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!ids.length) throw new ValidationError('Choose at least one ticket');
  if (ids.length > BULK_DELETE_MAX) {
    throw new ValidationError(`Delete up to ${BULK_DELETE_MAX} tickets at a time — FreshService deletes run one by one.`);
  }
  const results = await ticketService.bulkDeleteTickets(ids, req.workspaceId, actor);
  res.json({
    success: true,
    data: { deleted: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results },
  });
}));

router.post('/bulk-by-query', asyncHandler(async (req, res) => {
  if (req.ticketActor.kind === 'agent') {
    throw new ValidationError('Bulk editing requires coordinator or admin access');
  }
  const result = await ticketService.bulkByQuery(req.workspaceId, {
    // The same "Mentions me" scoping as the list: the id is the session's.
    query: { ...scopeMentions(req.body?.query || {}, req), qWords: true },
    action: req.body?.action,
    preview: req.body?.preview === true,
    expectedTotal: req.body?.expectedTotal ?? null,
  }, req.ticketActor);
  res.json({ success: true, data: result });
}));

// ------------------------------------------------------------------ split
// The inverse of merge: carve a conversation out of a ticket into a new
// TP-born child. Unlike merge, the PARENT may be FS-born — a split never
// touches the parent's conversation, it only adds a link and a note.
// Members/admins only, same gate as merge.

router.get('/:id/splittable', asyncHandler(async (req, res) => {
  const { default: ticketSplitService } = await import('../services/ticketSplitService.js');
  const data = await ticketSplitService.splittableEntries(parseTicketId(req), req.workspaceId);
  res.json({ success: true, data });
}));

router.post('/:id/split', asyncHandler(async (req, res) => {
  if (req.ticketActor.kind === 'agent') {
    throw new ValidationError('Splitting a ticket requires coordinator or admin access');
  }
  const { default: ticketSplitService } = await import('../services/ticketSplitService.js');
  const result = await ticketSplitService.split(parseTicketId(req), req.workspaceId, {
    entryIds: req.body?.entryIds,
    subject: req.body?.subject,
    description: req.body?.description,
    requesterId: req.body?.requesterId,
    priority: req.body?.priority,
    internalCategoryId: req.body?.internalCategoryId,
    internalSubcategoryId: req.body?.internalSubcategoryId,
    groupId: req.body?.groupId,
    internalGroupId: req.body?.internalGroupId,
    assignedTechId: req.body?.assignedTechId,
    moveAttachments: req.body?.moveAttachments,
    // QA 09-18 #6: the modal's "include the original description" box never
    // reached the service (the route dropped it), so it could not be turned off.
    includeDescription: req.body?.includeDescription,
    fromEntryId: req.body?.fromEntryId,
    requesterEmail: req.body?.requesterEmail,
    requesterName: req.body?.requesterName,
    parentStatus: req.body?.parentStatus,
    notifyRequester: req.body?.notifyRequester === true,
  }, req.ticketActor);
  res.status(201).json({ success: true, data: result });
}));

// ---------------------------------------------------- merge (gap plan P2.1)
// True merge: copies the source conversation onto the target, unions tags,
// links + closes the source. Members/admins only — agents cannot merge.

router.post('/:id/merge', asyncHandler(async (req, res) => {
  if (req.ticketActor.kind === 'agent') {
    throw new ValidationError('Merging tickets requires coordinator or admin access');
  }
  const { default: ticketMergeService } = await import('../services/ticketMergeService.js');
  let targetTicketId = req.body?.targetTicketId;
  if (req.body?.targetTicketRef !== undefined) {
    const { resolveTicketRefOrThrow } = await import('../services/ticketRefResolver.js');
    targetTicketId = (await resolveTicketRefOrThrow(req.body.targetTicketRef, req.workspaceId)).id;
  }
  // Merging a FreshService-born ticket can also delete it IN FreshService
  // (17 Oct 2026, the Related card's merge: an agent's reply that FS turned
  // into a new ticket). Same people as /:id/fs-delete; checked BEFORE the
  // merge so nothing half-happens on a refusal.
  const deleteFsSource = req.body?.deleteFsSource === true;
  const actor = req.ticketActor;
  if (deleteFsSource && !(actor.role === 'admin' || actor.workspaceRole === 'admin' || actor.workspaceRole === 'reviewer')) {
    throw new AuthorizationError('Deleting tickets requires reviewer or admin access.', 'delete_requires_reviewer');
  }
  const sourceId = parseTicketId(req);
  const result = await ticketMergeService.merge(sourceId, req.workspaceId, {
    targetTicketId,
    notifyRequester: req.body?.notifyRequester === true,
  }, actor);
  // The merge stands either way; a FreshService refusal is reported, not thrown.
  let fsDelete = null;
  if (deleteFsSource) {
    const source = await prisma.ticket.findFirst({ where: { id: sourceId, workspaceId: req.workspaceId }, select: { origin: true, freshserviceTicketId: true } });
    if (source?.origin === 'freshservice' && source.freshserviceTicketId) {
      try {
        await ticketService.deleteFsTicketInFreshService(sourceId, req.workspaceId, actor);
        fsDelete = { deleted: true };
      } catch (err) {
        logger.warn(`Merge: ticket ${sourceId} merged but the FreshService delete failed: ${err.message}`);
        fsDelete = { deleted: false, error: err.message };
      }
    }
  }
  res.json({ success: true, data: { ...result, ...(fsDelete ? { fsDelete } : {}) } });
}));

// Multi-merge (QA 07-13 #1): :id is the PRIMARY that survives; body.ticketIds
// are merged into it one by one (validated as a batch first).
router.post('/:id/merge-many', asyncHandler(async (req, res) => {
  if (req.ticketActor.kind === 'agent') {
    throw new ValidationError('Merging tickets requires coordinator or admin access');
  }
  const { default: ticketMergeService } = await import('../services/ticketMergeService.js');
  const result = await ticketMergeService.mergeMany(parseTicketId(req), req.workspaceId, {
    ticketIds: Array.isArray(req.body?.ticketIds) ? req.body.ticketIds : [],
    notifyRequester: req.body?.notifyRequester === true,
  }, req.ticketActor);
  res.json({ success: true, data: result });
}));

// ---------------------------------------------------- quick notes (QA 07-06 #12)
// Active canned INTERNAL notes for the composer's note mode. The client
// filters by the ticket's top category (empty internalCategoryIds = always
// shown). CRUD is admin-only in Settings → Ticket Ops.

router.get('/quick-notes', asyncHandler(async (req, res) => {
  const notes = await prisma.quickNote.findMany({
    where: { workspaceId: req.workspaceId, isActive: true },
    select: { id: true, name: true, bodyText: true, bodyHtml: true, internalCategoryIds: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
  });
  res.json({ success: true, data: notes });
}));

// ------------------------------- "Also for" additional requesters (Phase MR6)
// Per-workspace toggle: when ON, requester-facing lifecycle mails (created /
// status / resolution workflow sends) cc the ticket's "Also for" list. Replies
// ALWAYS reach the list; CSAT stays primary-only. Stored in app_settings
// (workspace-scoped key) — read by any member, written by admins.

router.get('/also-for-settings', asyncHandler(async (req, res) => {
  const { isAlsoForNotifyEnabled } = await import('../services/alsoForNotifyService.js');
  res.json({ success: true, data: { notifyAdditionalRequesters: await isAlsoForNotifyEnabled(req.workspaceId) } });
}));

router.put('/also-for-settings', asyncHandler(async (req, res) => {
  const actor = req.ticketActor;
  if (!(actor?.role === 'admin' || actor?.workspaceRole === 'admin')) {
    return res.status(403).json({ success: false, message: 'Changing requester notification settings requires admin access.' });
  }
  if (typeof req.body?.notifyAdditionalRequesters !== 'boolean') {
    throw new ValidationError('notifyAdditionalRequesters must be true or false');
  }
  const { setAlsoForNotifyEnabled } = await import('../services/alsoForNotifyService.js');
  const enabled = await setAlsoForNotifyEnabled(req.workspaceId, req.body.notifyAdditionalRequesters);
  logger.info(`Also-notify additional requesters ${enabled ? 'ON' : 'OFF'} for workspace ${req.workspaceId} by ${actor?.email || 'unknown'}`);
  res.json({ success: true, data: { notifyAdditionalRequesters: enabled } });
}));

// ----------------------------- When a requester replies (13 Oct 2026)
// The owner-away and new-request switches and the monthly limit for reading
// replies. Stored in app_settings (one workspace-scoped key). Reopening moved to
// Mail Workflows → "Reopen on requester reply" (MEGA 11-14, Part A: one reopen
// path): the reopen switch, the status ticks and the restore route are gone.

const requireReplySettingsAdmin = (req, res) => {
  const actor = req.ticketActor;
  if (actor?.role === 'admin' || actor?.workspaceRole === 'admin') return actor;
  res.status(403).json({ success: false, message: 'Changing what happens when a requester replies requires admin access.' });
  return null;
};

router.get('/requester-reply-settings', asyncHandler(async (req, res) => {
  const { default: replyReopen } = await import('../services/requesterReplyReopenService.js');
  res.json({ success: true, data: await replyReopen.pageContext(req.workspaceId) });
}));

router.put('/requester-reply-settings', asyncHandler(async (req, res) => {
  const actor = requireReplySettingsAdmin(req, res);
  if (!actor) return;
  const { RULE_KEYS, REPLY_CHECK_CAP_CHOICES, setRequesterReplyRules } = await import('../services/requesterReplyRulesService.js');
  const patch = {};
  for (const key of RULE_KEYS) {
    if (req.body?.[key] === undefined) continue;
    if (typeof req.body[key] !== 'boolean') throw new ValidationError(`${key} must be true or false`);
    patch[key] = req.body[key];
  }
  if (req.body?.replyCheckMonthlyCapUsd !== undefined) {
    if (!REPLY_CHECK_CAP_CHOICES.includes(Number(req.body.replyCheckMonthlyCapUsd))) {
      throw new ValidationError(`The monthly limit must be one of ${REPLY_CHECK_CAP_CHOICES.map((n) => `$${n}`).join(', ')}`);
    }
    patch.replyCheckMonthlyCapUsd = Number(req.body.replyCheckMonthlyCapUsd);
  }
  if (!Object.keys(patch).length) throw new ValidationError('Nothing to change');
  const rules = await setRequesterReplyRules(req.workspaceId, patch);
  logger.info(`Requester-reply rules for workspace ${req.workspaceId} set to ${JSON.stringify(rules)} by ${actor?.email || 'unknown'}`);
  const { default: replyReopen } = await import('../services/requesterReplyReopenService.js');
  res.json({ success: true, data: await replyReopen.pageContext(req.workspaceId) });
}));

// ----------------------------- When a ticket is resolved (17 Oct 2026)
// Close Ticket Pulse tickets that stayed Resolved for the chosen time
// (autoCloseResolvedService). Same admin gate as the requester-reply page.

router.get('/auto-close-settings', asyncHandler(async (req, res) => {
  const { default: autoClose } = await import('../services/autoCloseResolvedService.js');
  res.json({ success: true, data: await autoClose.pageContext(req.workspaceId) });
}));

router.put('/auto-close-settings', asyncHandler(async (req, res) => {
  const actor = requireReplySettingsAdmin(req, res);
  if (!actor) return;
  const { default: autoClose, AFTER_HOURS_CHOICES } = await import('../services/autoCloseResolvedService.js');
  const patch = {};
  if (req.body?.enabled !== undefined) {
    if (typeof req.body.enabled !== 'boolean') throw new ValidationError('enabled must be true or false');
    patch.enabled = req.body.enabled;
  }
  if (req.body?.retireResolved !== undefined) {
    if (typeof req.body.retireResolved !== 'boolean') throw new ValidationError('retireResolved must be true or false');
    patch.retireResolved = req.body.retireResolved;
  }
  if (req.body?.afterHours !== undefined) {
    if (!AFTER_HOURS_CHOICES.includes(Number(req.body.afterHours))) throw new ValidationError('Choose one of the offered times');
    patch.afterHours = Number(req.body.afterHours);
  }
  if (!Object.keys(patch).length) throw new ValidationError('Nothing to change');
  const saved = await autoClose.setSettings(req.workspaceId, patch, actor);
  logger.info(`Auto-close of resolved tickets for workspace ${req.workspaceId} set to ${JSON.stringify({ enabled: saved.enabled, afterHours: saved.afterHours, retireResolved: saved.retireResolved })} by ${actor?.email || 'unknown'}`);
  res.json({ success: true, data: await autoClose.pageContext(req.workspaceId) });
}));

// ----------------------------- Pinned notes (QA 12-07 #1)
// The workspace switch that lets agents pin an internal note to the top of a
// ticket (ticketPinnedNoteService). Read by anyone on tickets (it also rides
// /meta), written by admins.

router.get('/pinned-notes-settings', asyncHandler(async (req, res) => {
  const { default: pinnedNotes, MAX_PINNED_NOTES } = await import('../services/ticketPinnedNoteService.js');
  const settings = await pinnedNotes.getSettings(req.workspaceId);
  res.json({ success: true, data: { ...settings, maxPerTicket: MAX_PINNED_NOTES } });
}));

router.put('/pinned-notes-settings', asyncHandler(async (req, res) => {
  const actor = req.ticketActor;
  if (!(actor?.role === 'admin' || actor?.workspaceRole === 'admin')) {
    return res.status(403).json({ success: false, message: 'Changing pinned notes requires admin access.' });
  }
  if (typeof req.body?.enabled !== 'boolean') throw new ValidationError('enabled must be true or false');
  const { default: pinnedNotes, MAX_PINNED_NOTES } = await import('../services/ticketPinnedNoteService.js');
  const saved = await pinnedNotes.setSettings(req.workspaceId, { enabled: req.body.enabled }, actor);
  logger.info(`Pinned notes ${saved.enabled ? 'ON' : 'OFF'} for workspace ${req.workspaceId} by ${actor?.email || 'unknown'}`);
  res.json({ success: true, data: { ...saved, maxPerTicket: MAX_PINNED_NOTES } });
}));

// "This reply looks like a new request": the suggestion waiting on a ticket,
// and the two answers. Anyone on the ticket can keep the reply where it is;
// splitting needs the same access as the Split action.
router.get('/:id/new-request-suggestion', asyncHandler(async (req, res) => {
  const { default: newRequestSuggestionService } = await import('../services/newRequestSuggestionService.js');
  res.json({ success: true, data: await newRequestSuggestionService.forTicket(parseTicketId(req), req.workspaceId) });
}));

router.post('/:id/new-request-suggestion/:eventId/split', asyncHandler(async (req, res) => {
  if (req.ticketActor.kind === 'agent') {
    throw new ValidationError('Splitting a ticket requires coordinator or admin access');
  }
  const eventId = Number(req.params.eventId);
  if (!Number.isInteger(eventId) || eventId <= 0) throw new ValidationError('That suggestion id is not valid.');
  const { default: newRequestSuggestionService } = await import('../services/newRequestSuggestionService.js');
  const out = await newRequestSuggestionService.accept(eventId, req.workspaceId, req.ticketActor, { ticketId: parseTicketId(req) });
  res.status(out.changed ? 201 : 200).json({ success: true, data: { changed: out.changed, state: out.event.state, child: out.child || null, parentStatus: out.parentStatus || null } });
}));

router.post('/:id/new-request-suggestion/:eventId/dismiss', asyncHandler(async (req, res) => {
  const eventId = Number(req.params.eventId);
  if (!Number.isInteger(eventId) || eventId <= 0) throw new ValidationError('That suggestion id is not valid.');
  const { default: newRequestSuggestionService } = await import('../services/newRequestSuggestionService.js');
  const out = await newRequestSuggestionService.dismiss(eventId, req.workspaceId, req.ticketActor, { ticketId: parseTicketId(req) });
  res.json({ success: true, data: { changed: out.changed, state: out.event.state } });
}));

// ------------------------- FS replies posted as the acting agent (Phase DR4)
// Per-workspace flag, DEFAULT OFF: when ON, replies/notes Ticket Pulse posts
// to FS-born tickets carry `user_id: technicians.freshservice_id` so
// FreshService attributes (and addresses) them as the agent instead of the
// API-key owner. Same app_settings storage as the "Also for" toggle. Admin
// write; any member may read. Enable → send ONE test reply → verify (see
// qa/evidence-0830/phaseDRSN/FINDINGS.md) before leaving it on.

router.get('/fs-reply-as-agent-settings', asyncHandler(async (req, res) => {
  const { isFsReplyAsAgentEnabled } = await import('../services/fsReplyAsAgentService.js');
  res.json({ success: true, data: { fsReplyAsAgent: await isFsReplyAsAgentEnabled(req.workspaceId) } });
}));

router.put('/fs-reply-as-agent-settings', asyncHandler(async (req, res) => {
  const actor = req.ticketActor;
  if (!(actor?.role === 'admin' || actor?.workspaceRole === 'admin')) {
    return res.status(403).json({ success: false, message: 'Changing FreshService attribution settings requires admin access.' });
  }
  if (typeof req.body?.fsReplyAsAgent !== 'boolean') {
    throw new ValidationError('fsReplyAsAgent must be true or false');
  }
  const { setFsReplyAsAgentEnabled } = await import('../services/fsReplyAsAgentService.js');
  const enabled = await setFsReplyAsAgentEnabled(req.workspaceId, req.body.fsReplyAsAgent);
  logger.info(`FS reply-as-agent ${enabled ? 'ON' : 'OFF'} for workspace ${req.workspaceId} by ${actor?.email || 'unknown'}`);
  res.json({ success: true, data: { fsReplyAsAgent: enabled } });
}));

// ------------------------------------------------- watch subscriptions (T3.6)
// Per-category or per-group, never per-ticket (decision d7).

router.get('/watch-subscriptions', asyncHandler(async (req, res) => {
  const subs = await prisma.ticketWatchSubscription.findMany({
    where: { workspaceId: req.workspaceId, userEmail: req.ticketActor.email },
    orderBy: { id: 'asc' },
  });
  res.json({ success: true, data: subs });
}));

router.post('/watch-subscriptions', asyncHandler(async (req, res) => {
  const scopeType = req.body?.scopeType;
  const watch = req.body?.watch !== false;
  const notifyRequesterReply = req.body?.notifyRequesterReply === true;
  if (!['category', 'group'].includes(scopeType)) throw new ValidationError('scopeType must be category or group');

  let categoryId = null;
  let groupId = null;
  if (scopeType === 'category') {
    categoryId = Number(req.body?.categoryId);
    if (!Number.isInteger(categoryId) || categoryId <= 0) throw new ValidationError('categoryId is required for category scope');
    const category = await prisma.competencyCategory.findFirst({ where: { id: categoryId, workspaceId: req.workspaceId } });
    if (!category) throw new ValidationError('Category not found in this workspace');
  } else {
    const raw = String(req.body?.groupId ?? '');
    if (!/^\d+$/.test(raw)) throw new ValidationError('groupId is required for group scope');
    groupId = BigInt(raw);
    const group = await prisma.group.findFirst({ where: { workspaceId: req.workspaceId, freshserviceId: groupId } });
    if (!group) throw new ValidationError('Group not found in this workspace');
  }

  const where = { workspaceId: req.workspaceId, userEmail: req.ticketActor.email, scopeType, categoryId, groupId };
  const existing = await prisma.ticketWatchSubscription.findFirst({ where });
  if (!watch) {
    if (existing) await prisma.ticketWatchSubscription.delete({ where: { id: existing.id } });
    return res.json({ success: true, data: null });
  }
  const sub = existing
    ? await prisma.ticketWatchSubscription.update({ where: { id: existing.id }, data: { notifyRequesterReply } })
    : await prisma.ticketWatchSubscription.create({
      data: { ...where, userName: req.ticketActor.name, notifyCreated: true, notifyRequesterReply },
    });
  res.json({ success: true, data: sub });
}));

// ------------------------------------------------------ API keys (admin)

router.get('/api-keys', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: apiKeyService } = await import('../services/apiKeyService.js');
  res.json({ success: true, data: await apiKeyService.list(req.workspaceId) });
}));

// Access history (20 Nov 2026): the credential as it was before a change, and
// a compact record of what a PATCH changed. A switch from off to on alerts the
// admins like a new key does.
async function credentialBefore(model, id, workspaceId) {
  const select = model === 'apiKey'
    ? { id: true, name: true, keyPrefix: true, scopes: true, isEnabled: true, ipAllowlist: true, expiresAt: true }
    : { id: true, name: true, clientId: true, scopes: true, isEnabled: true, ipAllowlist: true, expiresAt: true, trustedIntake: true };
  return Promise.resolve()
    .then(() => prisma[model].findFirst({ where: { id: Number(id), workspaceId }, select }))
    .catch(() => null);
}

async function recordCredentialUpdate(req, action, before, after) {
  if (!after) return;
  const changed = {};
  for (const f of ['name', 'isEnabled', 'scopes', 'ipAllowlist', 'expiresAt', 'trustedIntake', 'structureOwnTicketsOnly', 'readPrivateNotes', 'readExcludeCategoryIds', 'rateLimitPerMin']) {
    if (before && JSON.stringify(before[f] ?? null) !== JSON.stringify(after[f] ?? null) && after[f] !== undefined) changed[f] = { from: before[f] ?? null, to: after[f] ?? null };
  }
  if (!Object.keys(changed).length) return;
  // Switched from off to on: its own event, which alerts like a new credential.
  const switchedOn = before && before.isEnabled === false && after.isEnabled === true;
  const isKey = action === ACTIONS.API_KEY_UPDATED;
  await recordCredentialEvent({
    workspaceId: req.workspaceId,
    actorEmail: req.ticketActor?.email,
    action: switchedOn ? (isKey ? ACTIONS.API_KEY_ENABLED : ACTIONS.OAUTH_CLIENT_ENABLED) : action,
    credential: after,
    extra: { changed },
  });
}

router.get('/api-keys/scopes', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { API_KEY_SCOPES } = await import('../services/apiKeyService.js');
  res.json({ success: true, data: API_KEY_SCOPES });
}));

router.post('/api-keys', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: apiKeyService } = await import('../services/apiKeyService.js');
  const key = await apiKeyService.create(req.workspaceId, {
    name: req.body?.name,
    scopes: req.body?.scopes,
    mode: req.body?.mode,
    expiresInDays: req.body?.expiresInDays,
    ipAllowlist: req.body?.ipAllowlist,
    rateLimitPerMin: req.body?.rateLimitPerMin,
  }, req.ticketActor);
  await recordCredentialEvent({ workspaceId: req.workspaceId, actorEmail: req.ticketActor?.email, action: ACTIONS.API_KEY_CREATED, credential: key });
  // The raw key is returned exactly once — only its hash is stored.
  res.status(201).json({ success: true, data: { ...key, apiKey: key.key } });
}));

router.patch('/api-keys/:keyId', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: apiKeyService } = await import('../services/apiKeyService.js');
  const before = await credentialBefore('apiKey', req.params.keyId, req.workspaceId);
  const updated = await apiKeyService.update(Number(req.params.keyId), req.workspaceId, req.body || {});
  await recordCredentialUpdate(req, ACTIONS.API_KEY_UPDATED, before, updated);
  res.json({ success: true, data: updated });
}));

router.post('/api-keys/:keyId/rotate', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: apiKeyService } = await import('../services/apiKeyService.js');
  const key = await apiKeyService.rotate(Number(req.params.keyId), req.workspaceId);
  await recordCredentialEvent({ workspaceId: req.workspaceId, actorEmail: req.ticketActor?.email, action: ACTIONS.API_KEY_ROTATED, credential: key });
  res.json({ success: true, data: { ...key, apiKey: key.key } });
}));

router.post('/api-keys/:keyId/revoke', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: apiKeyService } = await import('../services/apiKeyService.js');
  const key = await apiKeyService.revoke(Number(req.params.keyId), req.workspaceId);
  await recordCredentialEvent({ workspaceId: req.workspaceId, actorEmail: req.ticketActor?.email, action: ACTIONS.API_KEY_REVOKED, credential: key });
  res.json({ success: true, data: key });
}));

router.get('/api-keys/:keyId/usage', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const id = Number(req.params.keyId);
  const since = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const [total24h, total7d, recent] = await Promise.all([
    prisma.apiRequestLog.count({ where: { apiKeyId: id, createdAt: { gte: new Date(Date.now() - 86400000) } } }),
    prisma.apiRequestLog.count({ where: { apiKeyId: id, createdAt: { gte: since } } }),
    prisma.apiRequestLog.findMany({
      where: { apiKeyId: id }, orderBy: { createdAt: 'desc' }, take: 20,
      select: { method: true, path: true, statusCode: true, durationMs: true, createdAt: true },
    }),
  ]);
  res.json({ success: true, data: { calls24h: total24h, calls7d: total7d, recent } });
}));

router.delete('/api-keys/:keyId', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: apiKeyService } = await import('../services/apiKeyService.js');
  const before = await credentialBefore('apiKey', req.params.keyId, req.workspaceId);
  const result = await apiKeyService.remove(Number(req.params.keyId), req.workspaceId);
  await recordCredentialEvent({ workspaceId: req.workspaceId, actorEmail: req.ticketActor?.email, action: ACTIONS.API_KEY_DELETED, credential: before || { id: Number(req.params.keyId) } });
  res.json({ success: true, data: result });
}));

// ----------------------------------------- OAuth2 clients (admin)

router.get('/oauth-clients', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: oauthClientService } = await import('../services/oauthClientService.js');
  res.json({ success: true, data: await oauthClientService.list(req.workspaceId) });
}));

router.post('/oauth-clients', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: oauthClientService } = await import('../services/oauthClientService.js');
  const client = await oauthClientService.create(req.workspaceId, {
    name: req.body?.name, scopes: req.body?.scopes, expiresInDays: req.body?.expiresInDays,
    trustedIntake: req.body?.trustedIntake, structureOwnTicketsOnly: req.body?.structureOwnTicketsOnly, fsStatusWrite: req.body?.fsStatusWrite, ipAllowlist: req.body?.ipAllowlist, defaultSource: req.body?.defaultSource,
    readExcludeCategoryIds: req.body?.readExcludeCategoryIds, readPrivateNotes: req.body?.readPrivateNotes,
  }, req.ticketActor);
  await recordCredentialEvent({ workspaceId: req.workspaceId, actorEmail: req.ticketActor?.email, action: ACTIONS.OAUTH_CLIENT_CREATED, credential: client });
  // client_secret returned exactly once.
  res.status(201).json({ success: true, data: client });
}));

// Categories for a client's read limits (Simorgh IT read-search): the
// workspace's active categories, parents with their subcategories.
router.get('/oauth-clients/category-options', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const rows = await prisma.competencyCategory.findMany({ where: { workspaceId: req.workspaceId, isActive: true }, select: { id: true, name: true, parentId: true }, orderBy: { name: 'asc' } });
  res.json({ success: true, data: rows });
}));

router.patch('/oauth-clients/:clientId', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: oauthClientService } = await import('../services/oauthClientService.js');
  const before = await credentialBefore('oAuthClient', req.params.clientId, req.workspaceId);
  const updated = await oauthClientService.update(Number(req.params.clientId), req.workspaceId, req.body || {});
  await recordCredentialUpdate(req, ACTIONS.OAUTH_CLIENT_UPDATED, before, updated);
  res.json({ success: true, data: updated });
}));

router.post('/oauth-clients/:clientId/rotate', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: oauthClientService } = await import('../services/oauthClientService.js');
  const client = await oauthClientService.rotate(Number(req.params.clientId), req.workspaceId);
  await recordCredentialEvent({ workspaceId: req.workspaceId, actorEmail: req.ticketActor?.email, action: ACTIONS.OAUTH_CLIENT_ROTATED, credential: client });
  res.json({ success: true, data: client });
}));

router.post('/oauth-clients/:clientId/revoke', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: oauthClientService } = await import('../services/oauthClientService.js');
  const client = await oauthClientService.revoke(Number(req.params.clientId), req.workspaceId);
  await recordCredentialEvent({ workspaceId: req.workspaceId, actorEmail: req.ticketActor?.email, action: ACTIONS.OAUTH_CLIENT_REVOKED, credential: client });
  res.json({ success: true, data: client });
}));

router.delete('/oauth-clients/:clientId', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { default: oauthClientService } = await import('../services/oauthClientService.js');
  const before = await credentialBefore('oAuthClient', req.params.clientId, req.workspaceId);
  const result = await oauthClientService.remove(Number(req.params.clientId), req.workspaceId);
  await recordCredentialEvent({ workspaceId: req.workspaceId, actorEmail: req.ticketActor?.email, action: ACTIONS.OAUTH_CLIENT_DELETED, credential: before || { id: Number(req.params.clientId) } });
  res.json({ success: true, data: result });
}));

// ------------------------------------- outbound webhooks (gap plan 2 P3)

router.get('/webhook-subscriptions', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const subs = await prisma.webhookSubscription.findMany({
    where: { workspaceId: req.workspaceId },
    orderBy: { id: 'asc' },
    select: {
      id: true, url: true, events: true, externalRefPrefix: true, matchTag: true, isEnabled: true, failureCount: true,
      lastDeliveryAt: true, lastError: true, recentDeliveries: true, createdBy: true, createdAt: true,
    },
  });
  res.json({ success: true, data: subs });
}));

// undefined = not in the body (leave as is); null = clear; string = set (≤ 100 chars).
function webhookPrefixFromBody(body) {
  if (!body || body.externalRefPrefix === undefined) return undefined;
  const v = body.externalRefPrefix === null ? '' : String(body.externalRefPrefix).trim();
  if (v.length > 100) throw new ValidationError('externalRefPrefix must be 100 characters or fewer');
  return v || null;
}

// Same contract for the tag filter (ContinuIT search, 23 Sep 2026).
function webhookTagFromBody(body) {
  if (!body || body.matchTag === undefined) return undefined;
  const v = body.matchTag === null ? '' : String(body.matchTag).trim();
  if (v.length > 100) throw new ValidationError('matchTag must be 100 characters or fewer');
  return v || null;
}

router.post('/webhook-subscriptions', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { WEBHOOK_EVENTS, webhookUrlProblem, invalidateWebhookCache } = await import('../services/webhookDispatchService.js');
  const url = String(req.body?.url || '').trim();
  const problem = webhookUrlProblem(url);
  if (problem) throw new ValidationError(problem);
  const events = (Array.isArray(req.body?.events) ? req.body.events : []).filter((e) => WEBHOOK_EVENTS.includes(e));
  if (events.length === 0) throw new ValidationError(`Pick at least one event: ${WEBHOOK_EVENTS.join(', ')}`);
  const crypto = await import('node:crypto');
  // Standard base64 (not base64url): the Standard Webhooks convention decodes
  // the portion after `whsec_` as standard base64, so a base64url secret with
  // `-`/`_` fails verification in strict consumer libs (e.g. Python).
  const secret = `whsec_${crypto.randomBytes(24).toString('base64')}`;
  // ContinuIT D2: optional "only tickets whose externalRef starts with…".
  const externalRefPrefix = webhookPrefixFromBody(req.body);
  const matchTag = webhookTagFromBody(req.body);
  const sub = await prisma.webhookSubscription.create({
    data: {
      workspaceId: req.workspaceId, url, secret, events, createdBy: req.ticketActor.email,
      ...(externalRefPrefix !== undefined ? { externalRefPrefix } : {}),
      ...(matchTag !== undefined ? { matchTag } : {}),
    },
    select: { id: true, url: true, events: true, externalRefPrefix: true, matchTag: true, isEnabled: true, createdAt: true },
  });
  invalidateWebhookCache(req.workspaceId);
  // The signing secret is returned exactly once.
  res.status(201).json({ success: true, data: { ...sub, secret } });
}));

router.patch('/webhook-subscriptions/:subId', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { WEBHOOK_EVENTS, webhookUrlProblem, invalidateWebhookCache } = await import('../services/webhookDispatchService.js');
  const id = Number(req.params.subId);
  const existing = await prisma.webhookSubscription.findFirst({ where: { id, workspaceId: req.workspaceId } });
  if (!existing) throw new ValidationError('Webhook subscription not found');
  const data = {};
  if (req.body?.url !== undefined) {
    const problem = webhookUrlProblem(String(req.body.url).trim());
    if (problem) throw new ValidationError(problem);
    data.url = String(req.body.url).trim();
  }
  if (Array.isArray(req.body?.events)) {
    data.events = req.body.events.filter((e) => WEBHOOK_EVENTS.includes(e));
    if (data.events.length === 0) throw new ValidationError('Pick at least one event');
  }
  if (req.body?.isEnabled !== undefined) {
    data.isEnabled = req.body.isEnabled === true;
    if (data.isEnabled) data.failureCount = 0; // manual re-enable resets the strike counter
  }
  const externalRefPrefix = webhookPrefixFromBody(req.body);
  if (externalRefPrefix !== undefined) data.externalRefPrefix = externalRefPrefix;
  const matchTag = webhookTagFromBody(req.body);
  if (matchTag !== undefined) data.matchTag = matchTag;
  const sub = await prisma.webhookSubscription.update({
    where: { id },
    data,
    select: { id: true, url: true, events: true, externalRefPrefix: true, matchTag: true, isEnabled: true, failureCount: true },
  });
  invalidateWebhookCache(req.workspaceId);
  res.json({ success: true, data: sub });
}));

router.delete('/webhook-subscriptions/:subId', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const id = Number(req.params.subId);
  const existing = await prisma.webhookSubscription.findFirst({ where: { id, workspaceId: req.workspaceId } });
  if (!existing) throw new ValidationError('Webhook subscription not found');
  await prisma.webhookSubscription.delete({ where: { id } });
  const { invalidateWebhookCache } = await import('../services/webhookDispatchService.js');
  invalidateWebhookCache(req.workspaceId);
  res.json({ success: true });
}));

router.post('/webhook-subscriptions/:subId/test', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { testWebhookSubscription } = await import('../services/webhookDispatchService.js');
  res.json({ success: true, data: await testWebhookSubscription(Number(req.params.subId), req.workspaceId) });
}));

// Rotate the signing secret with a 24h grace window: the old secret keeps
// signing alongside the new one so consumers can switch without dropped events.
router.post('/webhook-subscriptions/:subId/rotate-secret', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { invalidateWebhookCache } = await import('../services/webhookDispatchService.js');
  const id = Number(req.params.subId);
  const existing = await prisma.webhookSubscription.findFirst({ where: { id, workspaceId: req.workspaceId } });
  if (!existing) throw new ValidationError('Webhook subscription not found');
  const crypto = await import('node:crypto');
  const secret = `whsec_${crypto.randomBytes(24).toString('base64')}`;
  await prisma.webhookSubscription.update({
    where: { id: existing.id },
    data: { secret, secretPrevious: existing.secret, secretRotatedAt: new Date() },
  });
  invalidateWebhookCache(req.workspaceId);
  // The new secret is returned exactly once; both sign for the next 24h.
  res.json({ success: true, data: { id: existing.id, secret, graceHours: 24 } });
}));

router.get('/webhook-subscriptions/:subId/deliveries', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { listDeliveries } = await import('../services/webhookDispatchService.js');
  res.json({ success: true, data: await listDeliveries(Number(req.params.subId), req.workspaceId, req.query.limit) });
}));

router.post('/webhook-deliveries/:deliveryId/redeliver', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const { redeliver } = await import('../services/webhookDispatchService.js');
  res.json({ success: true, data: await redeliver(Number(req.params.deliveryId), req.workspaceId) });
}));

// Re-check an inbox window through the ingest ladder (23 Sep 2026). dryRun
// (default) reports what each message would do; dryRun:false ingests. Mail
// that was already ingested or held dedupes on its Message-ID either way.
router.post('/mailboxes/:mailboxId/recheck', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const mailboxId = Number(req.params.mailboxId);
  const connection = await prisma.mailboxConnection.findFirst({ where: { id: mailboxId, workspaceId: req.workspaceId } });
  if (!connection) throw new NotFoundError('Mailbox not found in this workspace');
  const since = req.body?.since ? new Date(req.body.since) : new Date(Date.now() - 24 * 60 * 60 * 1000);
  if (Number.isNaN(since.getTime())) throw new ValidationError('since must be an ISO date');
  const dryRun = req.body?.dryRun !== false;
  // 4.4.41: `until` reads the whole [since, until] window oldest first; folder 'junkemail' holds Junk for review.
  const until = req.body?.until ? new Date(req.body.until) : null;
  if (until && Number.isNaN(until.getTime())) throw new ValidationError('until must be an ISO date');
  const folder = req.body?.folder === 'junkemail' ? 'junkemail' : 'inbox';
  const { default: mailboxIngestService } = await import('../services/mailboxIngestService.js');
  const report = await mailboxIngestService.recheckInbox(connection, { since, until, folder, dryRun, top: req.body?.top });
  logger.info(`Mailbox re-check ${dryRun ? 'dry run' : 'APPLIED'} on ${connection.address} (${folder}) since ${since.toISOString()}${until ? ` until ${until.toISOString()}` : ''} by ${req.ticketActor?.email || 'admin'}: ${JSON.stringify(report.counts)}`);
  res.json({ success: true, data: report });
}));

router.post('/mailboxes/:mailboxId/test', requireTicketingAdmin, asyncHandler(async (req, res) => {
  const id = Number(req.params.mailboxId);
  const existing = await prisma.mailboxConnection.findFirst({ where: { id, workspaceId: req.workspaceId } });
  if (!existing) throw new ValidationError('Mailbox not found in this workspace');
  const { default: graphMailClient } = await import('../integrations/graphMailClient.js');
  if (!graphMailClient.isConfigured()) {
    return res.json({ success: true, data: { success: false, message: 'Azure Graph credentials are not configured on the server' } });
  }
  // Phase RL (RL-7): the test proves READ and SEND capability — the app
  // token's roles decide canRead / canSend / canThread for this mode.
  const result = await graphMailClient.testConnection(existing.address, { mode: existing.mode });
  res.json({ success: true, data: result });
}));

// Static collection routes — MUST stay above /:id or Express eats them.
// Create-form presets (active only; '/templates' is taken by reply templates).
router.get('/create-templates', asyncHandler(async (req, res) => {
  const templates = await prisma.ticketTemplate.findMany({
    where: { workspaceId: req.workspaceId, isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    select: {
      id: true, name: true, subject: true, description: true, priority: true,
      ticketType: true, internalCategoryId: true, internalSubcategoryId: true,
    },
  });
  res.json({ success: true, data: templates });
}));

router.get('/macros', asyncHandler(async (req, res) => {
  const { default: ticketMacroService } = await import('../services/ticketMacroService.js');
  const macros = await ticketMacroService.list(req.workspaceId);
  res.json({ success: true, data: macros });
}));

// One macro on a bulk-bar selection (QA 11-09 #9): { macroId, ticketIds } (up
// to 50). The preview returns each ticket's plan plus a grouped summary; apply
// runs the single-ticket apply on each ticket in turn and returns per-ticket
// results. Same people as the single apply (any ticket actor; readonly is
// refused app-wide), and — like the ticket page's Macros menu, which only
// shows with native ticketing on — behind the native-ticketing switch.
router.post('/bulk-macros/preview', requireNativeTicketing, asyncHandler(async (req, res) => {
  const { default: ticketMacroService } = await import('../services/ticketMacroService.js');
  const result = await ticketMacroService.previewMany(req.body?.ticketIds, req.workspaceId, req.body?.macroId, req.ticketActor);
  res.json({ success: true, data: result });
}));

router.post('/bulk-macros/apply', requireNativeTicketing, asyncHandler(async (req, res) => {
  const { default: ticketMacroService } = await import('../services/ticketMacroService.js');
  const result = await ticketMacroService.applyMany(req.body?.ticketIds, req.workspaceId, req.body?.macroId, req.ticketActor);
  res.json({ success: true, data: result });
}));

router.get('/custom-fields/definitions', asyncHandler(async (req, res) => {
  const { default: customFieldService } = await import('../services/customFieldService.js');
  const definitions = await customFieldService.listDefinitions(req.workspaceId);
  res.json({ success: true, data: definitions });
}));

// QA 12-08 #5: the ticket page's "AI runs" card, for every role that reaches
// tickets (agents included — /assignment sits behind the members-only gate).
// Reviewers and admins get every field the card shows; everyone else what the
// workspace's level allows (aiSuggestionVisibility.scrubRunForLevel) — never a
// score, the transcript or step inputs/outputs. Level 0: 403.
const TICKET_AI_RUN_SELECT = Object.freeze({
  id: true, ticketId: true, workspaceId: true, status: true, triggerSource: true, reboundFrom: true,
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
});

function aiRunsRefused() {
  return new AuthorizationError('AI assignment details are not shown to your role in this workspace', 'ai_hidden');
}

router.get('/:id/ai-runs', asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  const view = await aiVisibilityFor(req.workspaceId, req.ticketActor);
  if (!view.full && view.level < AI_VISIBILITY.TOP3) throw aiRunsRefused();
  const runs = await prisma.assignmentPipelineRun.findMany({
    where: { ticketId, workspaceId: req.workspaceId },
    orderBy: { createdAt: 'desc' },
    select: TICKET_AI_RUN_SELECT,
  });
  const data = view.full ? runs : runs.map((r) => scrubRunForLevel(r, view.level));
  res.json({ success: true, data, visibility: view });
}));

// The run page's ticket header — what the ticket page already shows its viewer.
const AI_RUN_TICKET_HEADER_SELECT = Object.freeze({
  id: true, freshserviceTicketId: true, subject: true, description: true, descriptionText: true,
  status: true, priority: true, isNoise: true,
  assessedPriority: true, assessedPriorityId: true, priorityRationale: true,
  category: true, ticketCategory: true,
  internalCategory: { select: { id: true, name: true } },
  internalSubcategory: { select: { id: true, name: true, parentId: true } },
  assignedTechId: true, assignedTech: { select: { id: true, name: true } },
  createdAt: true,
  requester: { select: { name: true, email: true, department: true } },
});
// Reviewers and admins: the run page's fuller ticket block (as Assignment Review reads it).
const AI_RUN_TICKET_FULL_SELECT = Object.freeze({
  ...AI_RUN_TICKET_HEADER_SELECT,
  workspaceId: true, priorityConfidence: true, priorityEvidence: true, priorityAssessedAt: true,
  ticketType: true, assessedTicketType: true, ticketTypeRationale: true, ticketTypeConfidence: true,
  lastIngestSource: true, lastIngestedAt: true, lastWebhookIngestedAt: true, webhookIngestCount: true,
  tpSkill: true, tpSubskill: true, internalCategoryConfidence: true, internalCategoryRationale: true,
  internalCategoryFit: true, internalSubcategoryFit: true, taxonomyReviewNeeded: true,
  suggestedInternalCategoryName: true, suggestedInternalSubcategoryName: true, updatedAt: true,
});
const PG_INT_MAX = 2147483647;

// The read-only run view (the AI runs card's "Full run" for people who are not
// workspace admins). A plain read scoped to this ticket and workspace — no
// stale-run sweep (that write belongs to Assignment Review).
//   Reviewers and admins: the whole run read-only — steps with their data, the
//   transcript — but not its notification deliveries or provider attempts.
//   Everyone else: level 3 only, a lean select (no transcript, no step blobs),
//   then scrubbed.
router.get('/:id/ai-runs/:runId', asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  const raw = String(req.params.runId ?? '');
  const runId = /^\d{1,10}$/.test(raw) ? Number(raw) : NaN;
  // Not a positive int4 (a typo, an id past the column's range): no such run.
  if (!Number.isSafeInteger(runId) || runId <= 0 || runId > PG_INT_MAX) throw new NotFoundError('AI run not found on this ticket');
  const view = await aiVisibilityFor(req.workspaceId, req.ticketActor);
  if (!view.full && view.level < AI_VISIBILITY.FULL) throw aiRunsRefused();
  const where = { id: runId, ticketId, workspaceId: req.workspaceId };
  const run = view.full
    ? await prisma.assignmentPipelineRun.findFirst({
      where,
      include: {
        steps: { orderBy: { stepNumber: 'asc' } },
        ticket: { select: AI_RUN_TICKET_FULL_SELECT },
        assignedTech: { select: { id: true, name: true, email: true } },
        corrections: {
          orderBy: { createdAt: 'desc' },
          include: {
            fromTechnician: { select: { id: true, name: true, email: true } },
            toTechnician: { select: { id: true, name: true, email: true } },
          },
        },
      },
    })
    : await prisma.assignmentPipelineRun.findFirst({
      where,
      select: { ...TICKET_AI_RUN_SELECT, ticket: { select: AI_RUN_TICKET_HEADER_SELECT } },
    });
  if (!run) throw new NotFoundError('AI run not found on this ticket');
  if (view.full) {
    res.json({ success: true, data: run, visibility: view });
    return;
  }
  const scrubbed = scrubRunForLevel(run, view.level);
  if (run.ticket) scrubbed.ticket = run.ticket;
  res.json({ success: true, data: scrubbed, visibility: view });
}));

router.get('/:id', asyncHandler(async (req, res) => {
  // The peek preview passes ?reconcile=0 to skip the live FreshService check
  // (which otherwise fires a FS API call on every rapid step through tickets).
  const reconcile = req.query.reconcile !== '0';
  const ticketId = parseTicketId(req);
  try {
    // QA 12-03 #1: the same AI-suggestion gate as the list. A workspace that
    // keeps suggestions to reviewers and admins never ships the AI runs (each
    // carries the ranked recommendation) to anyone else — View as included.
    // The check runs beside the read, not after it.
    // Perf Phase 2D: the page gets the newest messages (threadView 'page') and
    // the counts its closed tabs and header show, so the tab data itself loads
    // only when that tab opens.
    // QA 12-08 #5: below reviewer, the workspace's level decides how much of
    // each run ships (names only → + reasoning → + stages), never a score.
    const [loaded, aiView] = await Promise.all([
      ticketService.getTicket(ticketId, req.workspaceId, { reconcile, threadView: 'page' }),
      aiVisibilityFor(req.workspaceId, req.ticketActor),
    ]);
    let ticket = loaded;
    if (ticket && !aiView.full) ticket = ticketWithAiLevel(ticket, aiView.level);
    if (ticket) ticket.aiVisibility = aiView;
    // The side reads run side by side; each failure only drops its own field.
    //  - counts: the closed tabs' and header's counts (perf Phase 2D).
    //  - zone (QA 10-26 #2): the zone a park wakes in (the assignee's, else
    //    the requester's, else the workspace's) — the dialog and the park line say it.
    //  - workflowRuns (QA 11-05 #9): Ticket Pulse workflow runs on this ticket,
    //    for the Activity tab (a run that only e-mailed, or stopped, left no
    //    other trace). Here in the internal route, never in getTicket, so the
    //    public v1 shape cannot pick it up.
    //  - pinnedNotes (QA 12-07 #1): pinned internal notes, from the live
    //    entries. Only this internal route ships them: the ticket page and the
    //    queue's peek preview (?reconcile=0), both agent-only surfaces that
    //    already show internal notes. getTicket leaves them out of pinnedCards,
    //    so API v1 and the public token pages never carry them. [] when the
    //    workspace switch is off.
    //  - creator (QA 12-07 #2): who wrote the ticket in Ticket Pulse, when that
    //    was an agent (the header says "by <agent>" only when it is not the requester).
    if (ticket) {
      const soft = (fn, fallback) => Promise.resolve().then(fn).catch(() => fallback);
      const [counts, zone, workflowRuns, pinnedNotes, creator] = await Promise.all([
        soft(() => ticketService.detailSideCounts(ticket, req.workspaceId), null),
        soft(() => ticketParkService.wakeZoneFor(ticketId, req.workspaceId), null),
        soft(() => import('../services/ticketWorkflowRunsService.js').then(({ listTicketWorkflowRuns }) => listTicketWorkflowRuns(ticketId)), []),
        soft(() => import('../services/ticketPinnedNoteService.js').then(({ default: svc }) => svc.listForTicket(ticketId, req.workspaceId)), []),
        ticket.createdByTechId
          ? soft(() => prisma.technician.findFirst({
            where: { id: ticket.createdByTechId, workspaceId: req.workspaceId },
            select: { id: true, name: true, email: true },
          }), null)
          : null,
      ]);
      if (counts) Object.assign(ticket, counts);
      if (zone) ticket.parkZone = zone;
      ticket.workflowRuns = workflowRuns || [];
      ticket.pinnedNotes = pinnedNotes || [];
      if (creator) ticket.createdByAgent = creator;
    }
    // Parked (plans/PARKED_BUILD_PLAN.md): the active park rides on the ticket.
    if (ticket?.parkedUntil) ticket.park = parkView(await ticketParkService.activePark(ticketId));
    // @mentions: the ones of the signed-in agent nobody had seen, marked seen
    // now. The peek preview (?reconcile=0) leaves them for the full page.
    if (ticket && reconcile && req.ticketActor?.technicianId) {
      const { default: ticketMentionService } = await import('../services/ticketMentionService.js');
      const mine = await ticketMentionService.takeUnseen(ticketId, req.workspaceId, req.ticketActor.technicianId);
      if (mine.length) ticket.mentionsForMe = mine;
    }
    // Urgent response (plans/URGENT_RESPONSE_PLAN.md): the running clock rides
    // on the ticket. Only High / Urgent tickets with an owner can have one, so
    // every other ticket costs no read; a failure never fails the page.
    if (ticket && Number(ticket.priority) >= 3 && ticket.assignedTechId && !ticket.parkedUntil) {
      try {
        const { default: urgentResponseService } = await import('../services/urgentResponse/urgentResponseService.js');
        // QA 12-21: the owner sees "I'm on it" (and, when switched on, sends the view heartbeat).
        // Review round 1: the REAL signed-in person (never a "view as" stand-in); nobody acks while viewing as.
        const realUser = req.session?.user || req.user || null;
        let viewerTechnicianId = null;
        if (realUser?.email && !realUser.viewAs) {
          const { default: urgentSettings } = await import('../services/urgentResponse/settingsService.js');
          viewerTechnicianId = (await urgentSettings.technicianForEmail(req.workspaceId, realUser.email).catch(() => null))?.id ?? null;
        }
        const clock = await urgentResponseService.clockView(ticketId, { viewerTechnicianId, assignedTechId: ticket.assignedTechId });
        if (clock) ticket.urgentClock = clock;
      } catch (error) {
        logger.debug?.(`Urgent clock not attached to ticket ${ticketId}: ${error.message}`);
      }
    }
    res.json({ success: true, data: ticket });
  } catch (err) {
    if (!(err instanceof NotFoundError)) throw err;
    // A canonical link opened from another workspace (a Simorgh link while
    // the session sat on Accounting, 14 Sep): tell the page where the ticket
    // lives so it can switch and stay on it, instead of a dead "not found".
    const elsewhere = await locateTicketWorkspaceForUser({
      ticketId,
      currentWorkspaceId: req.workspaceId,
      userEmail: (req.session?.user || req.user)?.email,
    });
    if (!elsewhere) throw err;
    res.status(404).json({
      success: false,
      code: 'ticket_in_other_workspace',
      message: `Ticket ${ticketId} is in the ${elsewhere.name} workspace`,
      workspace: elsewhere,
    });
  }
}));

// "Load earlier messages" (perf Phase 2D): GET /:id/thread?before=<cursor>
// returns the page of messages just older than the cursor the page holds,
// shaped like the detail's thread. 50 a page (limit ≤ 200).
router.get('/:id/thread', asyncHandler(async (req, res) => {
  const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
  const page = await ticketService.getThreadPage(parseTicketId(req), req.workspaceId, {
    before: req.query.before,
    limit: Number.isFinite(limit) ? limit : undefined,
  });
  res.json({ success: true, data: page });
}));

// --------------------------------------------------------------- mutations

// GET /:id/intake-runs — the Autofill runs that produced this ticket (AI &
// Routing tab). Same gate as any ticket read: the ticket must belong to the
// workspace the actor is in.
router.get('/:id/intake-runs', asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  const ticket = await prisma.ticket.findFirst({ where: { id: ticketId, workspaceId: req.workspaceId }, select: { id: true } });
  if (!ticket) throw new AppError('Ticket not found', 404);
  const { default: ticketIntakeRunService } = await import('../services/ticketIntakeRunService.js');
  const runs = await ticketIntakeRunService.listForTicket(ticketId, req.workspaceId);
  res.json({ success: true, data: runs });
}));

// QA 12-08 #4: "Portal" is retired as a choice in the app. A ticket that
// already carries it keeps it (re-sending its own value is not a new pick);
// API v1 is unaffected (its own routes, its own list).
function assertSourcePickable(source, currentSource = null) {
  if (source === undefined || source === null) return;
  if (!isRetiredInAppSource(source)) return;
  if (currentSource !== null && currentSource !== undefined && Number(currentSource) === Number(source)) return;
  throw new ValidationError(`${TICKET_SOURCE_LABELS[Number(source)] || `Source ${source}`} is retired as a ticket source — pick another channel.`);
}

router.post('/', requireNativeTicketing, asyncHandler(async (req, res) => {
  const { intakeRunId, ...body } = req.body || {};
  assertSourcePickable(body.source);
  // AF2: an Autofill run id links the proposal to the ticket it produces.
  // Validated BEFORE the create so a stale/foreign id is a 400, not a ticket
  // with a dangling link.
  let linkRunId = null;
  if (intakeRunId !== undefined && intakeRunId !== null && intakeRunId !== '') {
    const { default: ticketIntakeRunService } = await import('../services/ticketIntakeRunService.js');
    linkRunId = (await ticketIntakeRunService.assertLinkable(intakeRunId, req.workspaceId)).id;
  }
  // enforceRequired: the interactive composer binds the workspace's ticket-form
  // required fields (built-ins + custom) — automated intakes stay exempt
  // (contract in ticketFormConfigService).
  const ticket = await ticketService.createTicket(req.workspaceId, body, req.ticketActor, {
    enforceRequired: true,
    allowAssignableOnly: true,
    liftPastedImages: true,
    ...(linkRunId ? { intakeRunId: linkRunId } : {}),
  });
  res.status(201).json({ success: true, data: ticket });
}));

router.patch('/:id', requireNativeTicketing, asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  if (isRetiredInAppSource(req.body?.source)) {
    const current = await prisma.ticket.findFirst({ where: { id: ticketId, workspaceId: req.workspaceId }, select: { source: true } });
    assertSourcePickable(req.body.source, current?.source ?? null);
  }
  const ticket = await ticketService.updateTicketFields(
    ticketId, req.workspaceId, req.body || {}, req.ticketActor,
  );
  res.json({ success: true, data: ticket });
}));

router.post('/:id/status', requireNativeTicketing, asyncHandler(async (req, res) => {
  const status = String(req.body?.status || '').trim();
  const ticket = await ticketService.changeStatus(
    parseTicketId(req), req.workspaceId, status, req.ticketActor,
    // Simorgh C4: the resolve dialog sends a reason for Security tickets.
    { resolutionReason: req.body?.resolutionReason ?? null, resolutionNote: req.body?.resolutionNote ?? null },
  );
  res.json({ success: true, data: ticket });
}));

router.post('/:id/clone', requireNativeTicketing, asyncHandler(async (req, res) => {
  const ticket = await ticketService.cloneTicket(parseTicketId(req), req.workspaceId, req.ticketActor);
  res.status(201).json({ success: true, data: ticket });
}));

// Delete a TP-born ticket (soft-delete → status 'Deleted'). Reviewer/admin only;
// TP-owned tickets only (the service rejects FS-born ones).
router.delete('/:id', requireNativeTicketing, asyncHandler(async (req, res) => {
  const actor = req.ticketActor;
  const allowed = actor.role === 'admin' || actor.workspaceRole === 'admin' || actor.workspaceRole === 'reviewer';
  if (!allowed) {
    return res.status(403).json({ success: false, message: 'Deleting tickets requires reviewer or admin access.' });
  }
  const ticket = await ticketService.deleteTicket(parseTicketId(req), req.workspaceId, actor);
  res.json({ success: true, data: ticket });
}));

// Delete an FS-born ticket IN FreshService (2 Oct 2026): FS first (to its
// trash), then the TP row is marked Deleted. Same people as the TP delete
// (reviewer/admin); NOT behind requireNativeTicketing — FS-born tickets exist
// in every workspace (sibling of /:id/fs-update).
router.post('/:id/fs-delete', asyncHandler(async (req, res) => {
  const actor = req.ticketActor;
  const allowed = actor.role === 'admin' || actor.workspaceRole === 'admin' || actor.workspaceRole === 'reviewer';
  if (!allowed) throw new AuthorizationError('Deleting tickets requires reviewer or admin access.', 'delete_requires_reviewer');
  const ticket = await ticketService.deleteFsTicketInFreshService(parseTicketId(req), req.workspaceId, actor);
  res.json({ success: true, data: ticket });
}));

/**
 * QA 12-18 #4: a family parent stays with the Comings & Goings owner. A person
 * moving it to anyone else (or clearing it) must confirm: without
 * `confirmFamilyParent: true` the move is refused with a 409 the picker turns
 * into "This is the Onboarding family ticket for … Assign anyway?". Confirmed,
 * the override is returned for the activity row. Moving it to the owner, or
 * leaving it where it is, never asks.
 */
async function familyParentCheck(req, ticketId, toTechId) {
  const { checkManualMove } = await import('../services/familyParentGuard.js');
  return checkManualMove({
    ticketId, workspaceId: req.workspaceId, toTechId, confirm: req.body?.confirmFamilyParent === true, actorEmail: req.ticketActor?.email || null,
  });
}

/**
 * QA 12-21 Q3: hand-assigning an Urgent or High ticket to someone on a full day
 * of leave asks once ("On leave until Thu 24 Dec. This is an Urgent ticket.
 * Assign anyway?"): without `confirmOnLeave: true` a 409 with code
 * `assignee_on_leave`. Confirmed, the urgent rule keeps it with them and tells
 * the people at work. Live mode only; any failure lets the assignment through.
 */
async function onLeaveCheck(req, ticketId, toTechId) {
  if (toTechId === null || toTechId === undefined || toTechId === '') return null;
  const { default: urgentResponseService } = await import('../services/urgentResponse/urgentResponseService.js');
  return urgentResponseService.checkHandAssign({
    workspaceId: req.workspaceId, ticketId, technicianId: Number(toTechId), confirm: req.body?.confirmOnLeave === true,
  });
}

router.post('/:id/assign', requireNativeTicketing, asyncHandler(async (req, res) => {
  const technicianId = req.body?.technicianId ?? null;
  const ticketId = parseTicketId(req);
  const familyParentOverride = await familyParentCheck(req, ticketId, technicianId);
  await onLeaveCheck(req, ticketId, technicianId);
  const ticket = await ticketService.assignTicket(
    ticketId, req.workspaceId, technicianId, req.ticketActor,
    // Review N1: the manual picker may choose assignable-only people.
    { handBack: req.body?.handBack ?? null, allowAssignableOnly: true, refuseHandedOver: true, ...(familyParentOverride ? { familyParentOverride } : {}) },
  );
  res.json({ success: true, data: ticket });
}));

// FS-born field write-back: PUT to FreshService first, verify the echo, only
// then update Ticket Pulse — an FS failure changes nothing locally.
// Deliberately NOT behind requireNativeTicketing (it's an FS feature).
router.post('/:id/fs-update', asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  const input = { ...(req.body || {}) };
  delete input.confirmFamilyParent;
  delete input.confirmOnLeave;
  const familyParentOverride = input.assignedTechId !== undefined
    ? await familyParentCheck(req, ticketId, input.assignedTechId)
    : null;
  if (input.assignedTechId !== undefined) await onLeaveCheck(req, ticketId, input.assignedTechId);
  const ticket = await ticketService.updateFsTicket(
    ticketId, req.workspaceId, input, req.ticketActor,
    { allowAssignableOnly: true, ...(familyParentOverride ? { familyParentOverride } : {}) },
  );
  res.json({ success: true, data: ticket });
}));

// Manual AI-triage trigger (semi-manual assignment): fires the normal
// assignment pipeline for this ticket; results land in Assignment Review.
router.post('/:id/triage', asyncHandler(async (req, res) => {
  const result = await ticketService.requestTriage(parseTicketId(req), req.workspaceId, req.ticketActor);
  res.status(202).json({ success: true, data: result });
}));

// Related tickets: provable relations + clearly-labeled near-duplicate hints.
router.get('/:id/related', asyncHandler(async (req, res) => {
  // Cached 10 min per ticket (perf Phase 2D); ?fresh=1 right after a merge or link change.
  const related = await ticketService.relatedTickets(parseTicketId(req), req.workspaceId, { fresh: req.query.fresh === '1' });
  res.json({ success: true, data: related });
}));

// Does the requester read replies? (22 Nov 2026) The reply composer shows a
// quiet warning when the requester is an unattended mailbox (Simorgh A4) or on
// this workspace's machine-sender list (machineSenderService, the no-reply
// list). A hint only: nothing is refused here. Agents work the composer, and
// the admin-only /notification-workflows/machine-senders/check is not theirs,
// so the answer sits on the ticket. Never fails the page: errors read "reads".
router.get('/:id/reply-warning', asyncHandler(async (req, res) => {
  const ticket = await prisma.ticket.findFirst({
    where: { id: parseTicketId(req), workspaceId: req.workspaceId },
    select: { requester: { select: { email: true, unattended: true } } },
  });
  if (!ticket) throw new NotFoundError('Ticket not found');
  const email = String(ticket.requester?.email || '').trim();
  const unattended = ticket.requester?.unattended === true;
  let machineSender = null;
  if (!unattended && email.includes('@')) {
    const { machineSenderMatch } = await import('../services/machineSenderService.js');
    machineSender = await Promise.resolve().then(() => machineSenderMatch(req.workspaceId, email)).catch(() => null);
  }
  const kind = unattended ? 'unattended' : (machineSender ? 'machine_sender' : null);
  res.json({ success: true, data: { kind, unattended, machineSender } });
}));

// On-demand AI thread summary for the handling agent (read-only, never stored).
router.post('/:id/summarize', asyncHandler(async (req, res) => {
  const { default: ticketSummaryService } = await import('../services/ticketSummaryService.js');
  const summary = await ticketSummaryService.summarize(parseTicketId(req), req.workspaceId);
  res.json({ success: true, data: summary });
}));

// Composer writing help (12 Nov 2026): one rewrite of the agent's OWN draft text.
// The result is a suggestion for the page to show; nothing is stored or sent.
router.post('/:id/compose-assist', asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, workspaceId: req.workspaceId },
    select: { subject: true, requester: { select: { name: true } } },
  });
  if (!ticket) throw new NotFoundError('Ticket not found');
  const { default: composerAssistService } = await import('../services/composerAssistService.js');
  const data = await composerAssistService.assist({
    workspaceId: req.workspaceId,
    actorEmail: req.ticketActor.email,
    action: String(req.body?.action || ''),
    text: req.body?.text,
    subject: ticket.subject || '',
    firstName: ticket.requester?.name || '',
  });
  res.json({ success: true, data });
}));

// Composer drafts on the server (12 Nov 2026): a person's unsent reply or note
// follows them to another computer. One row per person per ticket; only the
// owner reads or writes it (the owner is the signed-in person, never the body).
const DRAFT_MAX_BYTES = 300 * 1024;
const draftWhere = (req, ticketId) => ({ ticketId_ownerEmail: { ticketId, ownerEmail: req.ticketActor.email.toLowerCase() } });
const draftOut = (row) => (row ? { mode: row.mode, body: row.bodyHtml, cc: Array.isArray(row.cc) ? row.cc : [], updatedAt: row.updatedAt } : null);

router.get('/:id/draft', asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  const row = await prisma.ticketDraft.findUnique({ where: draftWhere(req, ticketId) });
  // A row from another workspace is not this request's to show.
  res.json({ success: true, data: row && row.workspaceId === req.workspaceId ? draftOut(row) : null });
}));

router.put('/:id/draft', asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  const mode = req.body?.mode === 'note' ? 'note' : 'reply';
  const body = typeof req.body?.body === 'string' ? req.body.body : '';
  if (!body.trim()) throw new ValidationError('The draft is empty');
  if (Buffer.byteLength(body, 'utf8') > DRAFT_MAX_BYTES) throw new ValidationError('The draft is too large to keep on the server');
  const cc = (Array.isArray(req.body?.cc) ? req.body.cc : [])
    .filter((v) => typeof v === 'string' && v.length <= 255).slice(0, 30);
  const ticket = await prisma.ticket.findFirst({ where: { id: ticketId, workspaceId: req.workspaceId }, select: { id: true } });
  if (!ticket) throw new NotFoundError('Ticket not found');
  const ownerEmail = req.ticketActor.email.toLowerCase();
  const row = await prisma.ticketDraft.upsert({
    where: draftWhere(req, ticketId),
    update: { mode, bodyHtml: body, cc, workspaceId: req.workspaceId },
    create: { workspaceId: req.workspaceId, ticketId, ownerEmail, mode, bodyHtml: body, cc },
  });
  res.json({ success: true, data: draftOut(row) });
}));

router.delete('/:id/draft', asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  await prisma.ticketDraft.deleteMany({ where: { ticketId, ownerEmail: req.ticketActor.email.toLowerCase(), workspaceId: req.workspaceId } });
  res.json({ success: true, data: null });
}));

// Records in other systems (Sentinel incidents…) this ticket belongs to.
router.get('/:id/external-references', asyncHandler(async (req, res) => {
  const { default: refs } = await import('../services/ticketExternalReferenceService.js');
  res.json({ success: true, data: await refs.listReferences(parseTicketId(req), req.workspaceId) });
}));

// Explicit ticket links (duplicate_of / related_to / parent_of) + duplicate-close.
router.get('/:id/links', asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const links = await ticketLinkService.listForTicket(parseTicketId(req), req.workspaceId);
  res.json({ success: true, data: links });
}));

router.post('/:id/links', asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  // Users type visible refs (TP-1042 / #231164), not database ids (QA 07-07 #6).
  let relatedTicketId = req.body?.relatedTicketId;
  let resolved = null;
  if (req.body?.relatedTicketRef !== undefined) {
    const { resolveTicketRefOrThrow } = await import('../services/ticketRefResolver.js');
    resolved = await resolveTicketRefOrThrow(req.body.relatedTicketRef, req.workspaceId);
    relatedTicketId = resolved.id;
  }
  const link = await ticketLinkService.link(
    parseTicketId(req), req.workspaceId,
    { relatedTicketId, kind: req.body?.kind || 'related_to' },
    req.ticketActor,
  );
  res.status(201).json({ success: true, data: { ...link, resolvedTarget: resolved } });
}));

router.delete('/:id/links/:linkId', asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const result = await ticketLinkService.unlink(parseTicketId(req), req.workspaceId, req.params.linkId, req.ticketActor);
  res.json({ success: true, data: result });
}));

// "Not a duplicate" (QA 09-09 #1): undo a duplicate dismissal end to end —
// drop the link, revert the guard's run and reopen the copy it resolved.
router.post('/:id/not-duplicate', asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const result = await ticketLinkService.notDuplicate(
    parseTicketId(req), req.workspaceId, req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

router.post('/:id/duplicate-of/:targetId', asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  // The path segment accepts a visible ref (TP-1042 / #231164 / bare number).
  const { resolveTicketRefOrThrow } = await import('../services/ticketRefResolver.js');
  const target = await resolveTicketRefOrThrow(req.params.targetId, req.workspaceId);
  const result = await ticketLinkService.markDuplicate(
    parseTicketId(req), req.workspaceId, target.id, req.ticketActor,
  );
  res.json({ success: true, data: { ...result, resolvedTarget: target } });
}));

// Parent / child ticket relationship (QA 07-16 #4).
router.get('/:id/family', asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const ticketId = parseTicketId(req);
  // FS-born: bring FreshService's own parent/child links in first (cached a
  // few minutes per ticket; a FreshService hiccup just shows what TP has).
  const { syncFsRelations } = await import('../services/fsTicketRelationService.js');
  const fsRelations = await syncFsRelations(ticketId, req.workspaceId).catch(() => null);
  const family = await ticketLinkService.family(ticketId, req.workspaceId);
  res.json({
    success: true,
    data: {
      ...family,
      fsExternalChildren: fsRelations?.externalChildren || [],
      fsExternalParent: fsRelations?.externalParent || null,
    },
  });
}));

router.post('/:id/parent', asyncHandler(async (req, res) => {
  if (req.ticketActor.kind === 'agent') throw new ValidationError('Linking tickets requires coordinator or admin access');
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  let parentTicketId = req.body?.parentTicketId;
  if (req.body?.parentTicketRef !== undefined) {
    const { resolveTicketRefOrThrow } = await import('../services/ticketRefResolver.js');
    parentTicketId = (await resolveTicketRefOrThrow(req.body.parentTicketRef, req.workspaceId)).id;
  }
  const family = await ticketLinkService.setParent(parseTicketId(req), req.workspaceId, { parentTicketId }, req.ticketActor);
  res.status(201).json({ success: true, data: family });
}));

router.delete('/:id/parent', asyncHandler(async (req, res) => {
  if (req.ticketActor.kind === 'agent') throw new ValidationError('Linking tickets requires coordinator or admin access');
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const result = await ticketLinkService.removeParent(parseTicketId(req), req.workspaceId, req.ticketActor);
  res.json({ success: true, data: result });
}));

// Add a child to THIS (parent) ticket by its visible ref.
router.post('/:id/children', asyncHandler(async (req, res) => {
  if (req.ticketActor.kind === 'agent') throw new ValidationError('Linking tickets requires coordinator or admin access');
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  let childTicketId = req.body?.childTicketId;
  if (req.body?.childTicketRef !== undefined) {
    const { resolveTicketRefOrThrow } = await import('../services/ticketRefResolver.js');
    childTicketId = (await resolveTicketRefOrThrow(req.body.childTicketRef, req.workspaceId)).id;
  }
  const family = await ticketLinkService.addChild(parseTicketId(req), req.workspaceId, { childTicketId }, req.ticketActor);
  res.status(201).json({ success: true, data: family });
}));

// Ticket tasks (QA 07-16 #3).
router.get('/:id/tasks', asyncHandler(async (req, res) => {
  const { default: ticketTaskService } = await import('../services/ticketTaskService.js');
  const tasks = await ticketTaskService.listForTicket(parseTicketId(req), req.workspaceId);
  res.json({ success: true, data: tasks });
}));

router.post('/:id/tasks', asyncHandler(async (req, res) => {
  const { default: ticketTaskService } = await import('../services/ticketTaskService.js');
  const task = await ticketTaskService.create(parseTicketId(req), req.workspaceId, req.body || {}, req.ticketActor);
  res.status(201).json({ success: true, data: task });
}));

router.patch('/:id/tasks/:taskId', asyncHandler(async (req, res) => {
  const { default: ticketTaskService } = await import('../services/ticketTaskService.js');
  const task = await ticketTaskService.update(Number(req.params.taskId), req.workspaceId, req.body || {}, req.ticketActor, parseTicketId(req));
  res.json({ success: true, data: task });
}));

router.delete('/:id/tasks/:taskId', asyncHandler(async (req, res) => {
  const { default: ticketTaskService } = await import('../services/ticketTaskService.js');
  const result = await ticketTaskService.remove(Number(req.params.taskId), req.workspaceId, req.ticketActor, parseTicketId(req));
  res.json({ success: true, data: result });
}));

// What a macro would do on this ticket (QA 11-05 #2): the confirm dialog's
// step list, with the note/reply rendered and skipped steps explained.
router.get('/:id/macros/:macroId/preview', asyncHandler(async (req, res) => {
  const { default: ticketMacroService } = await import('../services/ticketMacroService.js');
  const result = await ticketMacroService.preview(
    parseTicketId(req), req.workspaceId, req.params.macroId, req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

// Apply a macro (quick-action bundle) to this ticket.
router.post('/:id/macros/:macroId/apply', asyncHandler(async (req, res) => {
  const { default: ticketMacroService } = await import('../services/ticketMacroService.js');
  const result = await ticketMacroService.apply(
    parseTicketId(req), req.workspaceId, req.params.macroId, req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

// Set custom-field values on a ticket (definitions are listed pre-/:id above).
router.patch('/:id/custom-fields', asyncHandler(async (req, res) => {
  const { default: customFieldService } = await import('../services/customFieldService.js');
  const result = await customFieldService.setValues(
    parseTicketId(req), req.workspaceId, req.body?.values || {}, req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

// AI-proposed replies (draft→approve): list open proposals, approve & send
// (optionally edited), or dismiss. Sending goes through the normal reply path
// so threading/mirroring/events behave like a hand-written reply.
router.get('/:id/proposed-replies', asyncHandler(async (req, res) => {
  const { default: ticketProposedReplyService } = await import('../services/ticketProposedReplyService.js');
  const proposals = await ticketProposedReplyService.listForTicket(parseTicketId(req), req.workspaceId, { actor: req.ticketActor });
  res.json({ success: true, data: proposals });
}));

router.post('/:id/proposed-replies/:proposalId/send', asyncHandler(async (req, res) => {
  const { default: ticketProposedReplyService } = await import('../services/ticketProposedReplyService.js');
  const result = await ticketProposedReplyService.send(
    parseTicketId(req), req.workspaceId, req.params.proposalId,
    { bodyHtml: req.body?.bodyHtml, bodyText: req.body?.bodyText, confirmResend: req.body?.confirmResend === true },
    req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

router.post('/:id/proposed-replies/:proposalId/dismiss', asyncHandler(async (req, res) => {
  const { default: ticketProposedReplyService } = await import('../services/ticketProposedReplyService.js');
  const proposal = await ticketProposedReplyService.dismiss(
    parseTicketId(req), req.workspaceId, req.params.proposalId, req.ticketActor,
    { reason: req.body?.reason ?? null },
  );
  res.json({ success: true, data: proposal });
}));

// Dismiss a pinned workflow card (Custom Fields Activation Phase 1). Ticket-
// level (any actor with ticket access), idempotent, audited. Deliberately NOT
// behind requireNativeTicketing — workflow cards annotate BOTH origins, like
// custom fields themselves.
router.post('/:id/pinned-cards/:cardId/dismiss', asyncHandler(async (req, res) => {
  const result = await ticketService.dismissPinnedCard(
    parseTicketId(req), req.workspaceId, req.params.cardId, req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

// Forward the public thread to any address, recorded as a private entry.
// JSON, or multipart when files ride along (QA 11-16 #2) — then `to` arrives
// as one comma-separated field, the same way a reply's Cc does.
router.post('/:id/forward', requireNativeTicketing, messageFilesUpload, asyncHandler(async (req, res) => {
  const rawTo = req.body?.to;
  const to = typeof rawTo === 'string' ? rawTo.split(',').map((s) => s.trim()).filter(Boolean) : rawTo;
  // QA 11-24 #5: the ticket's own files to send along (ids), a JSON array or,
  // multipart, one comma-separated field.
  const includeAttachmentIds = parseIdList(req.body?.includeAttachmentIds);
  // Files from internal notes go only when the agent ticked one on purpose
  // (the composer's "From internal notes" section sets this).
  const rawPrivate = req.body?.includePrivateAttachments;
  const includePrivateAttachments = rawPrivate === true || rawPrivate === 'true';
  const result = await ticketService.forwardTicket(
    parseTicketId(req), req.workspaceId,
    {
      to, note: req.body?.note, noteHtml: req.body?.noteHtml,
      ...(includeAttachmentIds ? { includeAttachmentIds } : {}),
      ...(includeAttachmentIds && includePrivateAttachments ? { includePrivateAttachments: true } : {}),
    },
    req.ticketActor,
    req.files || [],
  );
  res.status(201).json({ success: true, data: result });
}));

// Hand over to another team (DS hand-over, Nov 2026): forward the request to a
// hand-over team row's address with its files, tell the requester (workflow
// `ticket.handed_over`), clear the assignee and close the ticket here. Both
// origins. `includeAttachmentIds` omitted = the ticket's own files (never an
// internal note's). 201 with `partial: true` + `failures` when the forward
// went but a later step did not; 409 when the ticket is already handed over.
router.post('/:id/hand-over', requireNativeTicketing, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const teamForwardId = Number(body.teamForwardId);
  if (!Number.isInteger(teamForwardId) || teamForwardId <= 0) throw new ValidationError('teamForwardId must be the id of a team in Team forwards');
  if (body.note !== undefined && body.note !== null && typeof body.note !== 'string') throw new ValidationError('note must be text');
  const includeAttachmentIds = parseIdList(body.includeAttachmentIds);
  const rawPrivate = body.includePrivateAttachments;
  const result = await ticketService.handOverTicket(parseTicketId(req), req.workspaceId, {
    teamForwardId,
    note: body.note || '',
    // An empty list is a choice (send no files); absent means "the ticket's files".
    ...(includeAttachmentIds !== undefined ? { includeAttachmentIds } : {}),
    ...(includeAttachmentIds?.length && (rawPrivate === true || rawPrivate === 'true') ? { includePrivateAttachments: true } : {}),
  }, req.ticketActor);
  res.status(201).json({ success: true, data: result });
}));

/**
 * A list of ids from JSON ([1, 2]) or a form field ("1,2"). Undefined when the
 * field is absent; anything that is not a positive whole number is a 400.
 */
export function parseIdList(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const parts = Array.isArray(raw) ? raw : String(raw).split(',').map((s) => s.trim()).filter(Boolean);
  const ids = parts.map((v) => (typeof v === 'number' ? v : Number(String(v).trim())));
  if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new ValidationError('includeAttachmentIds must be a list of attachment ids');
  return [...new Set(ids)];
}

// Noise flag works for any origin (it's Ticket Pulse's own classification),
// so it deliberately skips requireNativeTicketing.
// Verified solutions (QA 09-22 #6): mark / unmark, and the suggestions card.
router.post('/:id/solution', asyncHandler(async (req, res) => {
  const ticket = await ticketService.setSolution(
    parseTicketId(req), req.workspaceId,
    { verified: req.body?.verified, note: req.body?.note },
    req.ticketActor,
  );
  res.json({ success: true, data: ticket });
}));

router.get('/:id/solutions', asyncHandler(async (req, res) => {
  const data = await ticketService.solutionSuggestions(parseTicketId(req), req.workspaceId);
  res.json({ success: true, data });
}));

router.post('/:id/noise', asyncHandler(async (req, res) => {
  const ticket = await ticketService.setNoise(
    parseTicketId(req), req.workspaceId,
    { noise: req.body?.noise, resolve: req.body?.resolve === true },
    req.ticketActor,
  );
  res.json({ success: true, data: ticket });
}));

// Multipart (files + fields) or plain JSON — multer only engages on multipart.
// `Idempotency-Key` (Phase DR3): the composer mints one per session; a replay
// (double-click, retry after a dropped response) returns the entry that
// already exists — 200, not 201 — and never sends twice.
function threadInput(req) {
  const idempotencyKey = String(req.headers['idempotency-key'] || '').trim();
  return { ...(req.body || {}), ...(idempotencyKey ? { idempotencyKey } : {}) };
}

router.post('/:id/replies', requireNativeTicketing, messageFilesUpload, asyncHandler(async (req, res) => {
  // QA 11-24 #7/#8: "Reply to <name>" on a message from someone who is not the
  // requester (the person a ticket was forwarded to). The reply goes to that
  // person only; the requester is never swapped in. Passed as an option, not
  // in the body input, so no other caller of addReply (the public API, macros)
  // can reach it.
  const { replyToEntryId, replyToEmail, ...body } = threadInput(req);
  const participant = replyToEntryId !== undefined && replyToEntryId !== null && replyToEntryId !== ''
    ? { entryId: Number(replyToEntryId), email: typeof replyToEmail === 'string' ? replyToEmail : null }
    : null;
  const result = await ticketService.addReply(
    parseTicketId(req), req.workspaceId, body, req.ticketActor, req.files || [],
    ...(participant ? [{ replyToParticipant: participant }] : []),
  );
  if (result.deduped) res.set('Idempotent-Replayed', 'true');
  res.status(result.deduped ? 200 : 201).json({ success: true, data: result });
}));

router.post('/:id/notes', requireNativeTicketing, messageFilesUpload, asyncHandler(async (req, res) => {
  const result = await ticketService.addPrivateNote(
    parseTicketId(req), req.workspaceId, threadInput(req), req.ticketActor, req.files || [],
  );
  if (result.deduped) res.set('Idempotent-Replayed', 'true');
  res.status(result.deduped ? 200 : 201).json({ success: true, data: result });
}));

// Manual "Mirror now" — force this native ticket's pending/failed FreshService
// mirror jobs to run immediately (the worker otherwise drains every ~60s).
router.post('/:id/mirror/retry', requireNativeTicketing, asyncHandler(async (req, res) => {
  const ticketId = parseTicketId(req);
  const ticket = await prisma.ticket.findFirst({
    where: { id: ticketId, workspaceId: req.workspaceId },
    select: { id: true, origin: true },
  });
  if (!ticket) throw new ValidationError('Ticket not found in this workspace');
  if (!actorIsAdmin(req.ticketActor)) throw new ValidationError('Only an admin can trigger a mirror');
  const { default: mirrorService } = await import('../services/mirrorService.js');
  // Mirroring calls FreshService through the shared rate limiter, whose queue
  // wait is unbounded — under pressure the drain can outlive the client's 30s
  // timeout, which surfaced as "network error" while the mirror kept running
  // server-side (QA 07-08). Time-box the response: if the drain is still going
  // after 20s, answer 202 and let it finish in the background (the per-ticket
  // in-flight lock in mirrorService makes a follow-up click safe).
  const drain = mirrorService.drainForTicket(ticketId, req.workspaceId);
  drain.catch((err) => logger.warn(`Mirror-now drain failed for ticket ${ticketId}: ${err.message}`));
  let timer;
  const timeoutMark = new Promise((resolve) => { timer = setTimeout(() => resolve('__timeout__'), 20_000); timer.unref?.(); });
  const result = await Promise.race([drain, timeoutMark]);
  clearTimeout(timer);
  if (result === '__timeout__') {
    res.status(202).json({ success: true, data: { inProgress: true } });
    return;
  }
  res.json({ success: true, data: result });
}));

// Delete an internal note: its author or an admin (QA 10-09 item 6). Native
// tickets only; also removes the FS fallback copy via the mirror. The service
// decides who may (403 for someone else's note).
router.delete('/:id/notes/:entryId', requireNativeTicketing, asyncHandler(async (req, res) => {
  const result = await ticketService.deleteNote(
    parseTicketId(req), req.workspaceId, Number(req.params.entryId), req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

// Edit an internal note (author-or-admin). Deliberately NOT behind
// requireNativeTicketing: TP-authored notes on FS-BORN tickets are editable
// too — the service gates by entry provenance (eventType/author/system).
router.patch('/:id/notes/:entryId', asyncHandler(async (req, res) => {
  const result = await ticketService.updateNote(
    parseTicketId(req), req.workspaceId, Number(req.params.entryId),
    { bodyHtml: req.body?.bodyHtml, bodyText: req.body?.bodyText },
    req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

// Pin / unpin an internal note (QA 12-07 #1). The same people as adding a
// note (native ticketing on; the app-wide guard refuses read-only roles and
// the service refuses them again), behind the workspace's pinned-notes switch
// (403 when off). 400 for anything but an internal note, 404 for a note of
// another ticket, 409 past five pinned notes. Both origins: a pin is Ticket
// Pulse's own, nothing is written to FreshService.
router.post('/:id/pinned-notes', requireNativeTicketing, asyncHandler(async (req, res) => {
  const { default: pinnedNotes } = await import('../services/ticketPinnedNoteService.js');
  const result = await pinnedNotes.pin(parseTicketId(req), req.workspaceId, req.body?.entryId, req.ticketActor);
  res.status(result.alreadyPinned ? 200 : 201).json({ success: true, data: result });
}));

router.delete('/:id/pinned-notes/:entryId', requireNativeTicketing, asyncHandler(async (req, res) => {
  const { default: pinnedNotes } = await import('../services/ticketPinnedNoteService.js');
  const result = await pinnedNotes.unpin(parseTicketId(req), req.workspaceId, req.params.entryId, req.ticketActor);
  res.json({ success: true, data: result });
}));

// The original e-mail behind a reply (inline answers, 20 Nov 2026): the whole
// body as it arrived, kept beside what the person wrote. Rendered by the page
// through the same sanitiser as every e-mail body (SafeHtml).
router.get('/:id/entries/:entryId/original', asyncHandler(async (req, res) => {
  const entryId = Number(req.params.entryId);
  if (!Number.isInteger(entryId) || entryId <= 0) throw new AppError('Invalid entry id', 400);
  const entry = await prisma.ticketThreadEntry.findFirst({
    where: { id: entryId, ticketId: parseTicketId(req), workspaceId: req.workspaceId },
    select: { id: true },
  });
  if (!entry) throw new AppError('No original e-mail is stored for this message', 404);
  // Its own table (21 Nov 2026), so thread reads never load it. A missing table reads as "none".
  const original = await Promise.resolve()
    .then(() => prisma.ticketThreadEntryOriginal.findUnique({ where: { entryId: entry.id } }))
    .catch(() => null);
  if (!original || original.workspaceId !== req.workspaceId || !(original.html || original.text)) {
    throw new AppError('No original e-mail is stored for this message', 404);
  }
  res.json({
    success: true,
    data: { entryId: entry.id, html: original.html || null, text: original.text || null, truncated: original.truncated === true },
  });
}));

// The whole e-mail behind a requester reply whose quoted history was trimmed
// (perf Phase 2D: no longer shipped inside every thread row).
router.get('/:id/entries/:entryId/full-mail', asyncHandler(async (req, res) => {
  const data = await ticketService.getQuotedOriginal(parseTicketId(req), req.workspaceId, req.params.entryId);
  res.json({ success: true, data });
}));

// -------------------------------------------------------------- attachments

router.get('/:id/attachments', asyncHandler(async (req, res) => {
  const attachments = await attachmentService.listForTicket(parseTicketId(req), req.workspaceId);
  res.json({ success: true, data: attachments });
}));

router.post(
  '/:id/attachments',
  requireNativeTicketing,
  attachmentUpload.array('files', 5),
  asyncHandler(async (req, res) => {
    const ticketId = parseTicketId(req);
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId: req.workspaceId },
      select: { id: true },
    });
    if (!ticket) throw new ValidationError('Ticket not found in this workspace');
    const files = req.files || [];
    if (files.length === 0) throw new ValidationError('No files were uploaded');

    const stored = [];
    for (const file of files) {
      stored.push(await attachmentService.upload({
        workspaceId: req.workspaceId,
        ticketId,
        fileName: file.originalname,
        contentType: file.mimetype,
        buffer: file.buffer,
        uploadedBy: req.ticketActor.email,
      }));
    }
    // WS-A.5: push ticket-level uploads to the FS fallback copy (TP-born only;
    // best-effort — a failed mirror never fails the upload).
    const full = await prisma.ticket.findUnique({ where: { id: ticketId }, select: { origin: true } });
    if (full?.origin === 'ticketpulse') {
      const { default: mirrorService } = await import('../services/mirrorService.js');
      for (const s of stored) {
        mirrorService.enqueueAttachment(req.workspaceId, ticketId, s.id).catch(() => {});
      }
    }
    res.status(201).json({ success: true, data: stored.map(withNameFields) });
  }),
);

router.get('/:id/attachments/:attachmentId/download', asyncHandler(async (req, res) => {
  const { attachment, stream } = await attachmentService.openDownload(
    Number(req.params.attachmentId), parseTicketId(req), req.workspaceId,
  );
  res.setHeader('Content-Type', attachment.contentType || 'application/octet-stream');
  res.setHeader('Content-Length', attachment.sizeBytes);
  // 4.4.08: downloads carry the display name (vendor name), RFC 5987 for non-ASCII.
  res.setHeader('Content-Disposition', contentDisposition(shownName(attachment)));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  stream.pipe(res);
}));

// 4.4.08: Revert or Edit an attachment's display name. Any member/agent of the
// workspace (read-only roles are stopped by the global gate). Not behind native
// ticketing: display names live in Ticket Pulse only and never reach FreshService.
router.post('/:id/attachments/:attachmentId/name', asyncHandler(async (req, res) => {
  const attachmentId = Number(req.params.attachmentId);
  if (!Number.isInteger(attachmentId) || attachmentId <= 0) throw new NotFoundError('Attachment not found');
  const { applyManualName } = await import('../services/attachmentNamingService.js');
  const data = await applyManualName({
    ticketId: parseTicketId(req),
    attachmentId,
    workspaceId: req.workspaceId,
    action: req.body?.action,
    name: req.body?.name,
    actor: req.ticketActor,
  });
  res.json({ success: true, data });
}));

router.delete('/:id/attachments/:attachmentId', requireNativeTicketing, asyncHandler(async (req, res) => {
  const result = await attachmentService.remove(
    Number(req.params.attachmentId), parseTicketId(req), req.workspaceId, req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

// ---------------------------------------------------------------- approvals
// Approvals are a TP-only layer that works on any ticket in the workspace
// (TP-born AND FS-born synced) — they never touch FreshService, so they are
// NOT gated by requireNativeTicketing.

// Cross-ticket approver inbox for the current actor (pending decisions for me).
router.get('/approvals/inbox', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const data = await ticketApprovalService.inboxFor(req.workspaceId, req.ticketActor);
  res.json({ success: true, data });
}));

// Lightweight count for the nav badge.
router.get('/approvals/inbox/count', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const count = await ticketApprovalService.inboxCountFor(req.workspaceId, req.ticketActor);
  res.json({ success: true, data: { count } });
}));

// Approvals I requested that are awaiting my clarification ("Needs your info").
router.get('/approvals/mine', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const data = await ticketApprovalService.needsMyInfo(req.workspaceId, req.ticketActor);
  res.json({ success: true, data });
}));

// Requests I asked about, parked until the answer arrives ("Waiting on an answer").
router.get('/approvals/waiting', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const data = await ticketApprovalService.waitingFor(req.workspaceId, req.ticketActor);
  res.json({ success: true, data });
}));

// QA 12-01: approval questions waiting for MY answer (badge + banner).
// Also answered at GET /api/approvals/waiting-on-me (approvalsRouter below).
router.get('/approvals/waiting-on-me', asyncHandler(waitingOnMeHandler));

// Admin/reviewer overview: stats + all approvals in the workspace (history).
router.get('/approvals/all', asyncHandler(async (req, res) => {
  const a = req.ticketActor;
  const canReview = a?.role === 'admin' || a?.workspaceRole === 'admin' || a?.workspaceRole === 'reviewer';
  if (!canReview) throw new AuthorizationError('Approvals overview is for reviewers and admins', 'reviewer_required');
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const data = await ticketApprovalService.overview(req.workspaceId, {
    status: req.query.status || null,
    categoryId: req.query.categoryId || null,
    // QA 09-16 #4: people / date / text filters + sort for the redesigned page.
    q: req.query.q || null,
    approver: req.query.approver || null,
    requestedBy: req.query.requestedBy || null,
    from: req.query.from || null,
    to: req.query.to || null,
    sort: ['newest', 'oldest', 'status'].includes(req.query.sort) ? req.query.sort : 'newest',
    limit: req.query.limit || 200,
  });
  res.json({ success: true, data });
}));

router.post('/:id/approvals', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const result = await ticketApprovalService.request(
    parseTicketId(req), req.workspaceId, req.body || {}, req.ticketActor,
  );
  res.status(201).json({ success: true, data: result });
}));

// Assetron (24 Sep 2026): the laptop picker talks to Assetron through us — the
// browser never holds an Assetron token. New laptops only (status forced NEW).
router.get('/assetron/status', asyncHandler(async (req, res) => {
  const { default: svc } = await import('../services/assetronReservationService.js');
  // ?check=1 (admins): actually call Assetron — token, role and URL in one go.
  const check = req.query.check === '1' && svc.isConfigured() && (req.ticketActor?.role === 'admin' || req.ticketActor?.workspaceRole === 'admin')
    ? await svc.checkConnection() : undefined;
  res.json({ success: true, data: { configured: svc.isConfigured(), ...(check ? { check } : {}) } });
}));

function assetronFail(err) {
  if (err?.name === 'AssetronError') {
    // Assetron's generic "Validation failed" says nothing on its own — name the field it refused.
    const where = err.field ? ` (${err.field}${err.reason && err.reason !== err.field ? `: ${err.reason}` : ''})` : '';
    return new ValidationError(`Assetron: ${err.message}${where}`);
  }
  return err;
}

router.get('/assetron/filter-options', asyncHandler(async (req, res) => {
  const { default: assetronClient } = await import('../integrations/assetronClient.js');
  try {
    const options = await assetronClient.filterOptions();
    delete options.status; // new laptops only for now
    res.json({ success: true, data: options });
  } catch (err) { throw assetronFail(err); }
}));

router.get('/assetron/assets', asyncHandler(async (req, res) => {
  const { default: assetronClient } = await import('../integrations/assetronClient.js');
  const filters = {};
  for (const [k, v] of Object.entries(req.query || {})) {
    if (['page', 'pageSize', 'sort', 'status'].includes(k)) continue;
    filters[k] = String(v).split(',').map((x) => x.trim()).filter(Boolean);
  }
  try {
    const result = await assetronClient.searchAssets(filters, { page: req.query.page, pageSize: req.query.pageSize, sort: req.query.sort || null });
    res.json({ success: true, data: result });
  } catch (err) { throw assetronFail(err); }
}));

// The device finder's one load: every NEW device (≤ 1,000), filtered in the browser.
router.get('/assetron/devices', asyncHandler(async (req, res) => {
  const { default: assetronClient } = await import('../integrations/assetronClient.js');
  try {
    res.json({ success: true, data: await assetronClient.listAllNew({ maxItems: 1000 }) });
  } catch (err) { throw assetronFail(err); }
}));

// Who a new laptop on this ticket is for: read off the ticket, found in the directory (22 Dec 2026).
router.get('/:id/hardware-owner', asyncHandler(async (req, res) => {
  const ticket = await prisma.ticket.findFirst({
    where: { id: parseTicketId(req), workspaceId: req.workspaceId },
    select: { id: true, workspaceId: true, subject: true, createdAt: true, requester: { select: { name: true, email: true } } },
  });
  if (!ticket) throw new NotFoundError('Ticket not found in this workspace');
  const { ownerForTicket } = await import('../services/hardwareOwnerService.js');
  res.json({ success: true, data: await ownerForTicket(ticket) });
}));

router.get('/:id/assetron-holds', asyncHandler(async (req, res) => {
  const { default: svc } = await import('../services/assetronReservationService.js');
  res.json({ success: true, data: await svc.forTicket(parseTicketId(req), req.workspaceId) });
}));

// Laptops coming back (22 Dec 2026). A POST for the lookup: an e-mail address stays out of URLs and logs.
router.post('/assetron/current-laptops', asyncHandler(async (req, res) => {
  const { default: svc } = await import('../services/assetronReturnService.js');
  try { res.json({ success: true, data: await svc.currentLaptops(req.body?.email) }); } catch (err) { throw assetronFail(err); }
}));

router.get('/assetron/locations', asyncHandler(async (req, res) => {
  const { default: svc } = await import('../services/assetronReturnService.js');
  try { res.json({ success: true, data: await svc.locations() }); } catch (err) { throw assetronFail(err); }
}));

router.get('/:id/laptop-return', asyncHandler(async (req, res) => {
  const { default: svc } = await import('../services/assetronReturnService.js');
  res.json({ success: true, data: await svc.forTicket(parseTicketId(req), req.workspaceId) });
}));

router.post('/:id/laptop-return/start', requireNativeTicketing, asyncHandler(async (req, res) => {
  const { default: svc } = await import('../services/assetronReturnService.js');
  const { email = null, name = null, assetIds = null } = req.body || {};
  try { res.json({ success: true, data: await svc.start(parseTicketId(req), req.workspaceId, { email, name, assetIds }, req.ticketActor) }); } catch (err) { throw assetronFail(err); }
}));

router.post('/:id/laptop-return/decisions', requireNativeTicketing, asyncHandler(async (req, res) => {
  const { default: svc } = await import('../services/assetronReturnService.js');
  try { res.json({ success: true, data: await svc.decide(parseTicketId(req), req.workspaceId, req.body?.items, req.ticketActor) }); } catch (err) { throw assetronFail(err); }
}));

router.post('/:id/laptop-return/skip', requireNativeTicketing, asyncHandler(async (req, res) => {
  const { default: svc } = await import('../services/assetronReturnService.js');
  res.json({ success: true, data: await svc.skip(parseTicketId(req), req.workspaceId, req.ticketActor) });
}));

router.put('/:id/approvals/:approvalId/hardware', asyncHandler(async (req, res) => {
  const { default: svc } = await import('../services/assetronReservationService.js');
  try {
    res.json({ success: true, data: await svc.change(parseTicketId(req), req.workspaceId, Number(req.params.approvalId), req.body || {}, req.ticketActor, Number(req.body?.itemIndex) || 0) });
  } catch (err) { throw assetronFail(err); }
}));

router.post('/:id/approvals/:approvalId/decide', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approval = await ticketApprovalService.decideInApp(
    parseTicketId(req), req.workspaceId, Number(req.params.approvalId),
    req.body?.decision, req.body?.note || null, req.ticketActor, req.body?.noteHtml || null,
    { conditionNote: req.body?.conditionNote || null, conditionNoteHtml: req.body?.conditionNoteHtml || null, ...(Array.isArray(req.body?.conditions) ? { conditions: req.body.conditions } : {}), notifyRequester: req.body?.notifyRequester === true, closeReason: req.body?.closeReason || null },
  );
  // QA 10-30 #8: @mentions in the approval note tell the colleagues named.
  if (req.body?.mentions) {
    await import('../services/ticketMentionService.js')
      .then(({ default: mentions }) => mentions.recordForApproval({
        ticketId: parseTicketId(req), workspaceId: req.workspaceId, actor: req.ticketActor,
        ids: req.body.mentions, bodyText: req.body?.note || '', bodyHtml: req.body?.noteHtml || null,
      }))
      .catch(() => {});
  }
  res.json({ success: true, data: approval });
}));

// 26 Oct 2026: IT answers an approver's conditions one by one. `submit: true`
// sends them straight back to the approver; without it they are a draft.
router.post('/:id/approvals/:approvalId/conditions', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approval = await ticketApprovalService.answerConditions(
    parseTicketId(req), req.workspaceId, Number(req.params.approvalId),
    { answers: Array.isArray(req.body?.answers) ? req.body.answers : [], submit: req.body?.submit === true },
    req.ticketActor,
  );
  res.json({ success: true, data: approval });
}));

// Approvals v3 — the conversation on a request.
// All messages on this ticket's approvals (internal ones included: this is the
// agent/approver side; the requester never sees this surface).
router.get('/:id/approvals/messages', asyncHandler(async (req, res) => {
  const { default: conversation } = await import('../services/approvalConversationService.js');
  const { waitingOnMeForTicket } = await import('../services/approvalQuestionService.js');
  const ticketId = parseTicketId(req);
  const [data, waitingOnMe] = await Promise.all([
    conversation.listForTicket(ticketId, req.workspaceId),
    // QA 12-01: the newest question on this ticket waiting for MY answer, or null.
    waitingOnMeForTicket(req.workspaceId, req.ticketActor?.email, ticketId).catch(() => null),
  ]);
  res.json({ success: true, data, waitingOnMe });
}));

// An approver (or admin) asks a question / leaves a comment with an audience.
router.post('/:id/approvals/:approvalId/messages', asyncHandler(async (req, res) => {
  const { default: conversation } = await import('../services/approvalConversationService.js');
  const approval = await prisma.ticketApproval.findFirst({ where: { id: Number(req.params.approvalId), ticketId: parseTicketId(req), workspaceId: req.workspaceId } });
  if (!approval) throw new NotFoundError('Approval not found');
  const a = req.ticketActor;
  const isApprover = a?.email && approval.approverEmail === String(a.email).toLowerCase();
  const isAdmin = a?.role === 'admin' || a?.workspaceRole === 'admin';
  // 26 Oct 2026: while conditions wait on IT, the technician may loop in the
  // requester (a question to them) before answering.
  const { readConditions, waitingOn } = await import('../services/approvalConditions.js');
  const loopIn = !isApprover && waitingOn(readConditions(approval.conditions), approval.status) === 'it'
    && (req.body?.mode || 'requester') === 'requester' && a?.email;
  if (!isApprover && !isAdmin && !loopIn) throw new ValidationError('Only the requested approver (or an admin) can write on this approval');
  const data = await conversation.postMessage(approval, {
    kind: req.body?.kind || 'question', mode: req.body?.mode || 'requester', to: req.body?.to, cc: req.body?.cc,
    bodyText: req.body?.bodyText || null, bodyHtml: req.body?.bodyHtml || null, via: 'app', author: { email: a?.email, name: a?.name },
  });
  // QA 10-30 #8: @mentions in an approval question or reply.
  if (req.body?.mentions) {
    await import('../services/ticketMentionService.js')
      .then(({ default: mentions }) => mentions.recordForApproval({
        ticketId: parseTicketId(req), workspaceId: req.workspaceId, actor: a,
        ids: req.body.mentions, bodyText: req.body?.bodyText || '', bodyHtml: req.body?.bodyHtml || null,
      }))
      .catch(() => {});
  }
  res.status(201).json({ success: true, data });
}));

// An internal question goes to the requester instead, as the asker's own (27 Oct 2026).
router.post('/:id/approvals/messages/:messageId/ask-requester', asyncHandler(async (req, res) => {
  const { default: conversation } = await import('../services/approvalConversationService.js');
  const q = await prisma.approvalMessage.findFirst({ where: { id: Number(req.params.messageId), ticketId: parseTicketId(req), workspaceId: req.workspaceId }, select: { id: true } });
  if (!q) throw new NotFoundError('Question not found');
  const data = await conversation.askRequesterInstead(q.id, req.ticketActor);
  res.status(201).json({ success: true, data });
}));

// A participant (agent, approver, or an admin) answers a question in-app.
router.post('/:id/approvals/messages/:messageId/answer', asyncHandler(async (req, res) => {
  const { default: conversation } = await import('../services/approvalConversationService.js');
  const a = req.ticketActor;
  const data = await conversation.answer({
    inReplyToId: Number(req.params.messageId), senderEmail: a?.email, senderName: a?.name,
    bodyText: req.body?.bodyText || null, bodyHtml: req.body?.bodyHtml || null, via: 'app',
  });
  res.status(201).json({ success: true, data });
}));

router.post('/:id/approvals/:approvalId/clarify', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approval = await ticketApprovalService.requestClarification(
    parseTicketId(req), req.workspaceId, Number(req.params.approvalId),
    req.body?.note || null, req.ticketActor,
  );
  res.json({ success: true, data: approval });
}));

// Approvals v2: current-tier approver (or admin) escalates to the next tier.
router.post('/:id/approvals/:approvalId/escalate', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approval = await ticketApprovalService.escalate(
    parseTicketId(req), req.workspaceId, Number(req.params.approvalId), { note: req.body?.note || null }, req.ticketActor,
  );
  res.json({ success: true, data: approval });
}));

// Approvals v2: approver (or admin) forwards to anyone in the workspace as the final approver.
router.post('/:id/approvals/:approvalId/forward', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approval = await ticketApprovalService.forward(
    parseTicketId(req), req.workspaceId, Number(req.params.approvalId),
    { toEmail: req.body?.toEmail || null, note: req.body?.note || null }, req.ticketActor,
  );
  res.json({ success: true, data: approval });
}));

router.post('/:id/approvals/:approvalId/resubmit', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approval = await ticketApprovalService.resubmit(
    parseTicketId(req), req.workspaceId, Number(req.params.approvalId), req.ticketActor,
    { note: req.body?.note },
  );
  res.json({ success: true, data: approval });
}));

router.post('/:id/approvals/:approvalId/cancel', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approval = await ticketApprovalService.cancel(
    parseTicketId(req), req.workspaceId, Number(req.params.approvalId), req.ticketActor,
  );
  res.json({ success: true, data: approval });
}));

// Approver (or admin) flips a decided approval: approved ↔ rejected.
router.post('/:id/approvals/:approvalId/change', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approval = await ticketApprovalService.changeDecision(
    parseTicketId(req), req.workspaceId, Number(req.params.approvalId),
    req.body?.decision, req.body?.note || null, req.ticketActor,
    { notifyRequester: req.body?.notifyRequester === true },
  );
  res.json({ success: true, data: approval });
}));

// Requester (or admin) deletes a request entirely (whole group).
router.delete('/:id/approvals/:approvalId', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const result = await ticketApprovalService.deleteRequest(
    parseTicketId(req), req.workspaceId, Number(req.params.approvalId), req.ticketActor,
  );
  res.json({ success: true, data: result });
}));

/**
 * Public magic-link router (no app auth — the token IS the credential).
 * Mounted pre-auth in routes/index.js at /api/ticket-approvals/public.
 */
export const ticketApprovalPublicRouter = express.Router();

// Light in-memory rate limit (Phase AP): 60 requests / minute per client IP
// per token prefix. Enough for a human plus the page's photo fetches; stops
// token-guessing sweeps and reload storms. Problem-style 429 body.
export const PUBLIC_APPROVAL_RATE_LIMIT = { windowMs: 60 * 1000, max: 60 };
const publicApprovalHits = new Map(); // `${ip}:${tokenPrefix}` -> { count, resetAt }

export function publicApprovalRateLimit(req, res, next) {
  const now = Date.now();
  const ip = String(req.ip || req.socket?.remoteAddress || 'unknown');
  const prefix = String(req.params?.token || '').slice(0, 12);
  const key = `${ip}:${prefix}`;
  let entry = publicApprovalHits.get(key);
  if (!entry || entry.resetAt <= now) {
    entry = { count: 0, resetAt: now + PUBLIC_APPROVAL_RATE_LIMIT.windowMs };
    publicApprovalHits.set(key, entry);
  }
  entry.count += 1;
  // Opportunistic pruning keeps the map bounded without a timer.
  if (publicApprovalHits.size > 5000) {
    for (const [k, v] of publicApprovalHits) if (v.resetAt <= now) publicApprovalHits.delete(k);
  }
  const remaining = Math.max(0, PUBLIC_APPROVAL_RATE_LIMIT.max - entry.count);
  res.setHeader('X-RateLimit-Limit', String(PUBLIC_APPROVAL_RATE_LIMIT.max));
  res.setHeader('X-RateLimit-Remaining', String(remaining));
  if (entry.count > PUBLIC_APPROVAL_RATE_LIMIT.max) {
    const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    return res.status(429).json({
      success: false,
      type: 'about:blank',
      title: 'Too many requests',
      status: 429,
      detail: `Slow down — this approval link allows ${PUBLIC_APPROVAL_RATE_LIMIT.max} requests per minute. Try again in ${retryAfterSec}s.`,
      retryAfter: retryAfterSec,
      error: 'rate_limited',
    });
  }
  return next();
}

/** Test/ops hook — clears the limiter's counters. */
export function resetPublicApprovalRateLimit() {
  publicApprovalHits.clear();
}

ticketApprovalPublicRouter.use('/:token', publicApprovalRateLimit);

ticketApprovalPublicRouter.get('/:token', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const data = await ticketApprovalService.getByToken(req.params.token);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ success: true, data });
}));

// Directory photo for the people on the page. The address is resolved from the
// approval row server-side — `who` picks WHICH person, never an email.
ticketApprovalPublicRouter.get('/:token/photo', asyncHandler(async (req, res) => {
  const who = String(req.query.who || '').trim();
  if (!['requester', 'requestedBy'].includes(who)) {
    throw new ValidationError('who must be "requester" or "requestedBy"');
  }
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const email = await ticketApprovalService.photoSubjectEmail(req.params.token, who);
  const decoded = email ? decodePhotoDataUri(await getCachedUserPhoto(email)) : null;
  // The public page lives on the app host and this API answers from api.<domain>; helmet's default
  // Cross-Origin-Resource-Policy: same-origin makes browsers refuse to paint the <img>. The response is
  // already token-gated (no email in the URL, no auth reuse), so opening it cross-origin is safe.
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  if (!decoded) {
    res.setHeader('Cache-Control', 'private, max-age=600');
    return res.status(404).json({ success: false, error: 'No photo available' });
  }
  res.setHeader('Content-Type', decoded.contentType);
  res.setHeader('Content-Length', String(decoded.buffer.length));
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.end(decoded.buffer);
}));

// A picture pasted into the request note (19 Oct 2026): the page, the e-mail and the
// Teams card show it in place. Only the files the note names; raster formats only
// (an SVG could carry script on the API's origin).
const NOTE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp', 'image/bmp']);
ticketApprovalPublicRouter.get('/:token/image/:imageId', asyncHandler(async (req, res) => {
  const imageId = Number(req.params.imageId);
  if (!Number.isInteger(imageId) || imageId <= 0) throw new ValidationError('Invalid picture');
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const { contentType, buffer } = await ticketApprovalService.noteImageByToken(req.params.token, imageId);
  const type = String(contentType || '').toLowerCase();
  if (!NOTE_IMAGE_TYPES.has(type)) throw new NotFoundError('Picture not found');
  res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', String(buffer.length));
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.end(buffer);
}));

// Approvals v2: escalate / forward from the magic link.
// Approvals v3 — the requester's / agent's reply link (no login). The token
// is personal to one recipient of one question; the thread shown is limited to
// what that recipient may see.
export const approvalReplyPublicRouter = express.Router();
approvalReplyPublicRouter.use('/:token', publicApprovalRateLimit);
approvalReplyPublicRouter.get('/:token', asyncHandler(async (req, res) => {
  const { default: conversation } = await import('../services/approvalConversationService.js');
  const data = await conversation.viewForReplyToken(req.params.token);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ success: true, data });
}));
approvalReplyPublicRouter.post('/:token', asyncHandler(async (req, res) => {
  const { default: conversation } = await import('../services/approvalConversationService.js');
  const data = await conversation.answer({
    token: req.params.token, bodyText: req.body?.bodyText || null, bodyHtml: req.body?.bodyHtml || null, via: 'link',
  });
  res.status(201).json({ success: true, data });
}));

ticketApprovalPublicRouter.post('/:token/handoff', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approval = await ticketApprovalService.handoffByToken(req.params.token, {
    mode: req.body?.mode, note: req.body?.note || null, toEmail: req.body?.toEmail || null,
  });
  res.json({
    success: true,
    data: {
      status: approval.status, decidedAt: approval.decidedAt || null, approverName: approval.approverName || null,
      handoff: approval.handoff || null,
    },
  });
}));

// Approvals v3: the approver asks a question / leaves a note from the link page.
ticketApprovalPublicRouter.post('/:token/messages', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const { default: conversation } = await import('../services/approvalConversationService.js');
  const approval = await ticketApprovalService._findByToken(req.params.token);
  const data = await conversation.postMessage(approval, {
    kind: req.body?.kind || 'question', mode: req.body?.mode || 'requester', to: req.body?.to, cc: req.body?.cc,
    bodyText: req.body?.bodyText || null, bodyHtml: req.body?.bodyHtml || null, via: 'link',
    author: { email: approval.approverEmail, name: approval.approverName },
  });
  res.status(201).json({ success: true, data });
}));

ticketApprovalPublicRouter.post('/:token/decide', asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approval = await ticketApprovalService.decideByToken(
    req.params.token, req.body?.decision, req.body?.note || null, req.body?.noteHtml || null,
    { conditionNote: req.body?.conditionNote || null, conditionNoteHtml: req.body?.conditionNoteHtml || null, ...(Array.isArray(req.body?.conditions) ? { conditions: req.body.conditions } : {}), notifyRequester: req.body?.notifyRequester === true, closeReason: req.body?.closeReason || null },
  );
  const { readConditions } = await import('../services/approvalConditions.js');
  res.json({
    success: true,
    data: { status: approval.status, decidedAt: approval.decidedAt || null, approverName: approval.approverName || null, conditions: readConditions(approval.conditions), conditionNote: approval.conditionNote || null, closeReason: approval.closeReason || null },
  });
}));

/**
 * Post-outage recovery: import FS-side deltas on TP-born mirrored tickets and
 * surface conflicts. Admin-only (global or workspace admin).
 */
router.post('/mirror/reconcile', asyncHandler(async (req, res) => {
  const actor = req.ticketActor;
  if (actor.role !== 'admin' && actor.workspaceRole !== 'admin') {
    throw new AuthorizationError('Admin access required for mirror reconciliation', 'admin_required');
  }
  const { default: mirrorService } = await import('../services/mirrorService.js');
  const result = await mirrorService.reconcile(req.workspaceId, req.body || {});
  res.json({ success: true, data: result });
}));

export default router;
