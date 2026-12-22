import { requesterTitle } from '../utils/requesterTitle.js';
import { z } from 'zod';
import { isValidEmailAddress } from '../utils/emailAddress.js';
import { Prisma } from '@prisma/client';
import sanitizeHtml from 'sanitize-html';
import prisma from './prisma.js';
import { categoryTiers } from '../utils/approvalTiers.js';
import { earlierConditionsFor } from './approvalConditions.js';
import logger from '../utils/logger.js';
import { textToHtml } from '../utils/forwardedMailParser.js';
import { paragraphSpacing } from '../utils/emailHtmlHardening.js';
import { validateResolution, requiresResolutionReason, resolvedByKindFromActor } from './resolutionReasonService.js';
import { AuthorizationError, AppError, ValidationError, NotFoundError, ServiceBusyError, ConflictError } from '../utils/errors.js';
import { TICKET_ORIGIN, TICKET_SOURCE, TICKET_SOURCE_LABELS, APP_NATIVE_TRIGGER_SOURCE, AGENT_SELECTABLE_SOURCES, ticketDisplayRef } from '../utils/ticketOrigin.js';
import { isFreshServiceUnlinked } from '../utils/workspaceFsBinding.js';
import { fsGate, isFreshServiceOff } from './fsModeService.js';
import { forwardMailSubject, refPositionFor, replyMailSubject } from './mailSubjectService.js';
import noiseRuleService from './noiseRuleService.js';
import ticketTypeService from './ticketTypeService.js';
import statusService, { heuristicBaseStatus } from './statusService.js';
import ticketActivityRepository from './ticketActivityRepository.js';
import ticketThreadRepository from './ticketThreadRepository.js';
import { decodeThreadCursor } from '../utils/threadCursor.js';
import { markQueueStatsDirty, queueStatsVersion, queueStatsHistoryVersion } from './queueStatsVersion.js';
import {
  RELATED_PENDING_TTL_MS, invalidateRelatedTicketsCache, readRelated, relatedCacheDefaultTtl, writeRelated,
} from './relatedTicketsCache.js';
import { isMirrorEcho } from '../utils/mirrorEcho.js';
import ticketLifecycleNotificationService from './ticketLifecycleNotificationService.js';
import ticketRollUpService from './ticketRollUpService.js';
import requesterRepository from './requesterRepository.js';
import sendgridNotificationService from './sendgridNotificationService.js';
import { resolveFromName, resolveReplyFromName } from './workspaceEmailIdentityService.js';
import { pickOutboundMailbox, pickIngestMailboxForTicket, pickOutboundMailboxForTicket } from './mailboxPicker.js';
import { plusAddressReplyTo, storeEntryMessageId, threadingHeadersForTicket } from './emailThreadingService.js';
import { fsConversationEntryId, parseFsConversationId } from '../utils/fsEntryId.js';
import { isFsReplyAsAgentEnabled } from './fsReplyAsAgentService.js';
import { isFsBornRepliesViaTicketPulseEnabled } from './fsBornReplyLaneService.js';
import { createHash } from 'node:crypto';
import { handOverClearedOnReopen, HAND_OVER_CLEARED } from '../utils/handOverMarker.js';
import { handBackFromActivities } from '../utils/handBackMarker.js';
import { actorAlwaysSeesAiSuggestions, hideAiSuggestionsFor, levelFromConfig, withoutAiScores } from './aiSuggestionVisibility.js';

// FS agent id by (workspace, e-mail) for reply attribution — see _fsAgentIdByEmail.
const FS_AGENT_ID_CACHE = new Map();
import mirrorService from './mirrorService.js';
import { getFreshServiceDetail, getFreshServiceStatus } from '../integrations/freshservice.js';
import attachmentService from './attachmentService.js';
import watcherNotificationService from './watcherNotificationService.js';
import customFieldService from './customFieldService.js';
import queueCardConfigService from './queueCardConfigService.js';
import ticketFormConfigService from './ticketFormConfigService.js';
import { zonedStartOfMonth, zonedStartOfWeek, zonedStartOfYear, isDateOnly, zonedDayStart, zonedDayEnd } from '../utils/zonedBoundaries.js';
import { createdWindowDays, createdWindowStart } from '../utils/createdWindow.js';
import { resolveCategoryNames } from './categoryNameResolver.js';
import { CALLER_CATEGORY_FIT } from '../utils/ticketCategoryFit.js';
import { decodeBasicEntities, looksLikeRealHtml, plainTextToHtml } from '../utils/htmlContent.js';
import { decodeEntities, htmlToDescriptionText, htmlToPlainText, sameMarkup } from '../utils/htmlText.js';
import {
  buildHandOverForwardHtml, escapeForwardText, forwardBlockHtml, formatPacificLong, handOverOpeningHtml, HAND_OVER_INLINE_CAP,
} from './handOverForward.js';
import { EMAIL_SANITIZE_OPTIONS } from './notificationWorkflowSignatureService.js';
import { appendSignatureToEmail, getEnabledSignatureForSend, signatureAsSent, trimTrailingBlankHtml, closeLastParagraphTight } from './userSignatureService.js';
import { createInlineBudget, inlinePictures, faceFor, inlineAttachments, ownFilePart, plainTextPictures } from './replyEmailPictures.js';
import { stripQuotedHtml } from '../utils/replyQuoteStripper.js';
import { inlineAnswersHtml, inlineAnswersText, withoutOriginalBody } from '../utils/inlineAnswers.js';
import { sseManager } from '../routes/sse.routes.js';
import { actorKindOf, deriveActorKind } from '../utils/actorKind.js';
import { buildFieldsUpdatedExtra } from './ticketChangeRenderer.js';
import { markRecurring } from './recurringImageService.js';
import { NAME_SELECT as ATTACHMENT_NAME_SELECT, withNameFields as withAttachmentNameFields, shownName as attachmentShownName } from './attachmentNamingRules.js';
import { recordPriorityChange, prioritySourceForActor, priorityReasonFrom } from './priorityHistoryService.js';
import ticketHandBackService, {
  normalizeHandBack, isRealReason as isRealHandBackReason, handBackLabel, reasonForRebound as reasonForHandBackRebound,
  HAND_BACK_KINDS, overrideCodeFor,
} from './ticketHandBackService.js';

// Actor-kind attribution (MEGA 09-01 RO-1/TU-1) — pure helpers, re-exported so
// callers that already import ticketService need no second import.
export { actorKindOf, deriveActorKind };

// The 4 canonical statuses. Since Phase 8a these are the BASE statuses of the
// per-workspace registry (statusService) — TP-born validation goes through
// assertValidStatus/baseStatusOf so workspaces can add custom labels. Since
// 8c the FS write-back (updateFsTicket) accepts custom labels too, mapping to
// an FS code via the label's base status.
export const NATIVE_TICKET_STATUSES = ['Open', 'Pending', 'Resolved', 'Closed'];
const TERMINAL_STATUSES = ['Resolved', 'Closed'];
// Ticket grouping (4.2.41) closes a repeat into its master with is_noise so it
// leaves the totals, and labels it "Grouped: ...". Those copies are not noise
// (QA 10-28 #4). NULL-safe: a bare NOT would also drop rows with no label.
export const NOT_GROUPED_COPY = Object.freeze({
  OR: [{ noiseRuleMatched: null }, { NOT: { noiseRuleMatched: { startsWith: 'Grouped:' } } }],
});

// The words of an in-app search: split on whitespace, punctuation trimmed off
// the ends, empties dropped, deduped (case-insensitively), at most 8.
function searchWords(q) {
  const seen = new Set();
  const out = [];
  for (const raw of String(q || '').split(/\s+/)) {
    const w = raw.replace(/^["'.,;:!?()]+|["'.,;:!?()]+$/g, '');
    const key = w.toLowerCase();
    if (!w || seen.has(key)) continue;
    seen.add(key);
    out.push(w);
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * The ticket-number clauses a search text stands for: "TP-1042" / "tp1042" →
 * the TP number; "1042", "#232558" → the TP number or the FreshService id (the
 * leading '#' people copy from FreshService must not defeat the match). [] when
 * the text is not a bare ticket number.
 */
export function ticketRefClauses(text) {
  const q = String(text ?? '').trim();
  // native_number is a 32-bit int: a longer number can only be a FreshService id.
  const INT_MAX = 2147483647;
  const tp = q.match(/^tp-?(\d{1,10})$/i);
  if (tp) return Number(tp[1]) <= INT_MAX ? [{ nativeNumber: Number(tp[1]) }] : [];
  const numeric = q.replace(/^#/, '');
  if (!/^\d{1,18}$/.test(numeric)) return [];
  return [
    ...(Number(numeric) <= INT_MAX ? [{ nativeNumber: Number(numeric) }] : []),
    { freshserviceTicketId: BigInt(numeric) },
  ];
}

// Lifecycle order for sort=status (QA 08-04 #14a): alphabetical is meaningless
// to operators — asc walks the ticket lifecycle Open-first (matching
// FreshService), desc reverses it. Since 8c the rank is BASE rank first, then
// the registry's per-workspace sortOrder within a base — customs slot into
// their lifecycle stage instead of sorting after Closed. Unknown labels rank
// by heuristic base (legacy 'Waiting on …' lands with Pending), then last.
const BASE_STATUS_RANK = { Open: 0, Pending: 1, Resolved: 2, Closed: 3 };

// External-requester flagging (QA 07-27 #4). Derived at read time from the
// workspace's internalDomains list — no per-ticket column, so editing the
// list in Settings retroactively re-labels every ticket. Empty list = off.
export function isExternalRequester(email, internalDomains) {
  if (!Array.isArray(internalDomains) || internalDomains.length === 0) return false;
  const domain = String(email || '').trim().toLowerCase().split('@')[1];
  if (!domain) return false; // no email → can't judge; don't flag
  return !internalDomains.some((d) => domain === d || domain.endsWith(`.${d}`));
}

// internalDomains per workspace, 60s cache — read on every queue page.
const internalDomainsCache = new Map(); // workspaceId → { list, fetchedAt }
async function workspaceInternalDomains(workspaceId) {
  const cached = internalDomainsCache.get(workspaceId);
  if (cached && Date.now() - cached.fetchedAt < 60_000) return cached.list;
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId }, select: { internalDomains: true },
  }).catch(() => null);
  const list = ws?.internalDomains || [];
  internalDomainsCache.set(workspaceId, { list, fetchedAt: Date.now() });
  return list;
}

// Workspace timezone per workspace, 60s cache — read by the created_* quick
// segments + counts on every queue page (Mega 08-23 Phase FC). Same pattern
// as internalDomainsCache above.
const workspaceTimezoneCache = new Map(); // workspaceId → { timezone, fetchedAt }
async function workspaceTimezone(workspaceId) {
  const cached = workspaceTimezoneCache.get(workspaceId);
  if (cached && Date.now() - cached.fetchedAt < 60_000) return cached.timezone;
  let timezone = 'America/Vancouver';
  try {
    const ws = await prisma.workspace.findUnique({
      where: { id: workspaceId }, select: { defaultTimezone: true },
    });
    timezone = ws?.defaultTimezone || timezone;
  } catch { /* fall back to the schema default */ }
  workspaceTimezoneCache.set(workspaceId, { timezone, fetchedAt: Date.now() });
  return timezone;
}

// FreshService 400s carry a structured errors[] the generic message hides —
// "Validation failed" told the user nothing about the missing department
// (QA 07-10, #231072). Translate field errors into actionable English.
const FS_FIELD_LABELS = {
  department_id: 'Department',
  category: 'Category',
  sub_category: 'Subcategory',
  item_category: 'Item',
  group_id: 'Group',
  responder_id: 'Assignee',
  custom_fields: 'a custom field',
};
function fsValidationError(err) {
  // getFreshServiceDetail reads the detail wherever it survived wrapping —
  // `.freshserviceDetail` from the FS client's catch, or the raw axios body
  // under `.originalError` when only the interceptor's ExternalAPIError
  // reached us (the QA 08-05 dead-branch bug).
  const detail = getFreshServiceDetail(err);
  const fieldErrors = Array.isArray(detail?.errors) ? detail.errors : [];
  if (!fieldErrors.length) {
    // No field list: FreshService refused the whole write. Name the reason
    // instead of leaking a raw Error (21 Sep 2026: an agent edited #243265
    // after FreshService had marked it spam; FS answered 405 "PUT method is
    // not allowed", the agent saw a generic 500 twice, and the log said
    // "consider restarting the process").
    const status = getFreshServiceStatus(err);
    const reason = detail?.description || detail?.message || err?.message || 'no reason given';
    if (status === 405) {
      return new ConflictError('FreshService no longer accepts changes to this ticket — it is marked spam or deleted there. Nothing was changed in Ticket Pulse; its status here is being brought across now.');
    }
    if (status === 404) return new NotFoundError('This ticket no longer exists in FreshService. Nothing was changed in Ticket Pulse.');
    if (status && status >= 400 && status < 500) {
      return new ValidationError(`FreshService rejected the change — ${reason}. Nothing was changed in Ticket Pulse.`);
    }
    return err;
  }
  const parts = fieldErrors.map((fe) => {
    const label = FS_FIELD_LABELS[fe.field] || fe.field || 'a field';
    const missing = /type Null/i.test(String(fe.message || '')) || fe.code === 'missing_field';
    return missing ? `${label} is required but not set` : `${label}: ${fe.message || fe.code || 'rejected'}`;
  });
  return new ValidationError(`FreshService rejected the change — ${parts.join('; ')}. Nothing was changed in Ticket Pulse.`);
}

// FreshService refuses a responder outside the ticket's group with
// "Assigned agent isn't a member of the group." (field responder_id).
function isFsGroupMembershipError(err) {
  const detail = getFreshServiceDetail(err);
  const texts = [
    detail?.description, detail?.message, err?.message,
    ...(Array.isArray(detail?.errors) ? detail.errors.map((fe) => fe?.message) : []),
  ].filter(Boolean).map(String);
  return texts.some((t) => /isn['’]?t a member of the group|is not a member of the group/i.test(t));
}

// The FS client wraps limiter rejections in plain Errors, so match on the
// preserved code OR message. A queue timeout means the request never launched
// — nothing reached FreshService, so "try again" is always safe advice.
const FS_BUSY_MESSAGE = 'FreshService is busy with background sync right now — nothing was changed. Please try again in a few seconds.';

/**
 * FreshService switch (FS exit A1, 25 Nov 2026): an FS-born ticket in a
 * workspace whose FreshService is Off is imported history. Nothing may write
 * it through FreshService; it is adopted first (fsAdoptionService) if someone
 * needs to work it.
 */
export const FRESHSERVICE_OFF_MESSAGE = 'Imported from FreshService (read-only). Adopt it to work on it here.';
export class FreshServiceOffError extends ConflictError {
  constructor(message = FRESHSERVICE_OFF_MESSAGE) {
    super(message);
    this.code = 'freshservice_off';
  }
}
/** Adopted from FreshService: its FS id is a tombstone, never a live copy. */
const isAdopted = (ticket) => ticket?.mirrorState === 'adopted';

// Closed FS-born tickets refresh their files and thread on open at most once
// per ticket in this window (QA 11-06 #2), so re-opening one costs nothing.
const CLOSED_FS_REFRESH_MS = 6 * 60 * 60 * 1000;
const closedFsRefreshAt = new Map(); // ticketId -> last refresh (ms)
/**
 * Should opening this ticket refresh it from FreshService although it is closed?
 * Never for API reads (`reconcile: false`, so an integration reading a hundred
 * closed tickets makes no FreshService calls), never for Ticket Pulse-born
 * tickets or Deleted/Spam ones.
 */
export function closedFsRefreshWanted(ticket, withReconcile) {
  return Boolean(withReconcile && ticket?.freshserviceTicketId && ticket.origin !== TICKET_ORIGIN.TICKETPULSE
    && !['Deleted', 'Spam'].includes(String(ticket.status)));
}

export function closedFsRefreshDue(ticketId, now = Date.now()) {
  const last = closedFsRefreshAt.get(ticketId);
  if (last && now - last < CLOSED_FS_REFRESH_MS) return false;
  if (closedFsRefreshAt.size >= 5000) closedFsRefreshAt.clear(); // bounded
  closedFsRefreshAt.set(ticketId, now);
  return true;
}
function isFsQueueTimeout(err) {
  return err?.code === 'FS_QUEUE_TIMEOUT' || /rate-limit queue/.test(err?.message || '');
}

// Marker for TP-authored notes pushed onto FS-BORN tickets (FR 08-07 #9).
// Mirror pushes on TP-born tickets already carry '[Ticket Pulse mirror]';
// FS-born notes carried nothing, so FreshService's own note-add automations
// (the "Service bot" spam) had no way to exclude Ticket Pulse traffic. The
// marker is a compact muted header line prepended ONLY to what is sent to
// FreshService — the local thread entry stays clean.
export const TP_NOTE_MARKER = '[Ticket Pulse note]';
function tpNoteMarkerHtml(actorLabel) {
  const esc = String(actorLabel || 'Ticket Pulse').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<p style="margin:0 0 8px"><b>${esc}</b> <span style="color:#475569">· 🔒 internal note written in Ticket Pulse</span> <span style="font-size:11px;color:#94a3b8">${TP_NOTE_MARKER}</span></p>`;
}

// Arrival-channel labels live in utils/ticketOrigin.js (TICKET_SOURCE_LABELS):
// FS's numeric codes 1–10 plus the TP extension range (API/Webhook/Agent).

// Accepts an array or a comma/semicolon-separated string of addresses.
// Normalized (trim + lowercase) and deduped BEFORE the ≤10 cap (Phase MR):
// "A@x.com, a@x.com" is one address, not two.
const emailListSchema = z.preprocess(
  (v) => [...new Set(
    (Array.isArray(v) ? v : String(v ?? '').split(/[,;]/))
      .map((s) => String(s).trim().toLowerCase())
      .filter(Boolean),
  )],
  // QA 12-17 Q-B: the shared RFC 5322 check (zod's .email() refused "/", "&", "=" …).
  z.array(z.string().refine(isValidEmailAddress, { message: 'Cc contains an invalid email address' })).max(10, { message: 'At most 10 addresses' }),
);

/**
 * createTicket's `mailRecipients` (24 Nov 2026) as the in-memory hand-off to
 * the ticket.created workflows: { toEmails, ccEmails, viaMailbox }, or null.
 */
export function cleanMailRecipients(mailRecipients) {
  if (!mailRecipients || typeof mailRecipients !== 'object') return null;
  const clean = (list) => [...new Set((Array.isArray(list) ? list : [])
    .map((a) => String(a || '').trim().toLowerCase())
    .filter((a) => a.includes('@')))];
  return {
    toEmails: clean(mailRecipients.toEmails),
    ccEmails: clean(mailRecipients.ccEmails),
    viaMailbox: mailRecipients.viaMailbox === true,
  };
}

/**
 * Reply recipients (Phase MR4): the ticket's "Also for" list ∪ the composer's
 * cc, deduped case-insensitively, the requester excluded (they are the To).
 * Runs server-side as the safety net — the composer seeds the same union,
 * but an address added to the ticket AFTER the draft was opened, or a client
 * that never seeds (API v1 replies), must still reach every additional
 * requester.
 *
 * `ccRemoved` (QA 09-09 #6) is the escape hatch that safety net was missing.
 * Marcus took mblackstock@ off a reply's Cc and it was mailed anyway, because
 * the same address sits on the ticket's "Also for" list and the union put it
 * straight back — the server could not tell "never in the draft" from "the
 * agent deliberately took this off". The composer now names what it removed,
 * and an explicit removal wins over the union. Addresses NOT named still come
 * through, so a late-added additional requester is as reachable as before.
 */
export function unionReplyCc(ticket, composerCc = [], ccRemoved = []) {
  const requester = String(ticket?.requester?.email || '').trim().toLowerCase();
  const dropped = new Set(
    (Array.isArray(ccRemoved) ? ccRemoved : [])
      .map((a) => String(a || '').trim().toLowerCase())
      .filter(Boolean),
  );
  const seen = new Set();
  const out = [];
  for (const raw of [...(Array.isArray(ticket?.ccEmails) ? ticket.ccEmails : []), ...(Array.isArray(composerCc) ? composerCc : [])]) {
    const address = String(raw || '').trim().toLowerCase();
    if (!address || address === requester || seen.has(address) || dropped.has(address)) continue;
    seen.add(address);
    out.push(address);
  }
  return out;
}

const createTicketSchema = z.object({
  subject: z.string().trim().min(3).max(500),
  description: z.string().max(100000).optional().nullable(),
  priority: z.number().int().min(1).max(4).default(2),
  // Arrival channel override (QA 07-10 #7): staff logging a phone/walk-up/
  // Teams request record how it actually reached them.
  source: z.number().int().refine((v) => AGENT_SELECTABLE_SOURCES.includes(v), {
    message: 'Source must be one of the selectable arrival channels',
  }).optional().nullable(),
  // Validated against the workspace's ticket-type registry in createTicket
  // (per-workspace vocabulary — 'Case' for Accounting, 'Incident'/'Service
  // Request'/'Major Incident' for IT…). Omitted -> workspace default type.
  ticketType: z.string().trim().min(1).max(40).optional().nullable(),
  // Validated against the workspace's status registry in createTicket (Phase
  // 8a): any ACTIVE status whose BASE is Open or Pending — new tickets can't
  // be born terminal, same rule the old z.enum(['Open','Pending']) enforced.
  status: z.string().trim().min(1).max(50).default('Open'),
  requesterId: z.number().int().positive().optional().nullable(),
  requesterEmail: z.string().trim().refine(isValidEmailAddress, { message: 'Invalid email' }).optional().nullable(),
  requesterName: z.string().trim().min(1).max(255).optional().nullable(),
  internalCategoryId: z.number().int().positive().optional().nullable(),
  internalSubcategoryId: z.number().int().positive().optional().nullable(),
  // Category/subcategory BY NAME (FR 08-05 #1, Phase 1a — API intake): resolved
  // case-insensitively against the workspace's active taxonomy in createTicket,
  // BEFORE _validateTaxonomy checks the resulting IDs. An explicit
  // internalCategoryId always wins over names when both are sent.
  category: z.string().trim().min(1).max(120).optional().nullable(),
  subcategory: z.string().trim().min(1).max(120).optional().nullable(),
  // Arbitrary structured intake metadata (FR 08-05 #1): known keys validate
  // against the workspace's custom-field definitions; unknown keys
  // auto-provision a definition (source:'api'). Scalar values only.
  customFields: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  groupId: z.union([z.number().int(), z.string().regex(/^\d+$/)]).optional().nullable(),
  internalGroupId: z.number().int().positive().optional().nullable(),
  assignedTechId: z.number().int().positive().optional().nullable(),
  // A due date the caller already agreed with the requester (ContinuIT B1,
  // 19 Sep 2026): stored as dueBySetBy='manual', so the SLA clock never
  // overwrites it. ISO datetime with offset.
  dueBy: z.string().datetime({ offset: true }).optional().nullable(),
  impact: z.number().int().min(1).max(3).optional().nullable(),
  urgency: z.number().int().min(1).max(3).optional().nullable(),
  // Tags applied at creation (gap plan 2 P1.3); validated in setTags semantics.
  tagIds: z.array(z.number().int().positive()).max(10).default([]),
  // runAiTriage = run the FULL pipeline (classify + priority + type + recommend
  // an assignee). aiClassifyOnly = run AI ASSESSMENT ONLY (classify + priority +
  // type), never touching the assignee — for tickets that are hand-assigned or
  // left unassigned but should still be AI-classified. The two are independent:
  // the create UI lets you assess without assigning.
  runAiTriage: z.boolean().default(true),
  aiClassifyOnly: z.boolean().default(false),
  // Suppresses ticket-created notification workflows (silent/imported tickets).
  notifyRequester: z.boolean().default(true),
  // Recorded on the created audit + seeded into the first reply's Cc.
  ccEmails: emailListSchema.default([]),
  // Caller's stable per-record key (Mega 08-31 Phase PA): unique per
  // workspace; a second create with the same ref is a resubmission (the API
  // route turns the P2002 into an update of the existing ticket).
  externalRef: z.string().trim().min(1).max(200).optional().nullable(),
}).refine((v) => v.requesterId || v.requesterEmail, {
  message: 'A requester is required (requesterId or requesterEmail)',
});

const updateTicketSchema = z.object({
  subject: z.string().trim().min(3).max(500).optional(),
  description: z.string().max(100000).optional().nullable(),
  priority: z.number().int().min(1).max(4).optional(),
  source: z.number().int().refine((v) => AGENT_SELECTABLE_SOURCES.includes(v), {
    message: 'Source must be one of the selectable arrival channels',
  }).optional(),
  ticketType: z.string().trim().min(1).max(40).optional().nullable(),
  internalCategoryId: z.number().int().positive().optional().nullable(),
  internalSubcategoryId: z.number().int().positive().optional().nullable(),
  groupId: z.union([z.number().int(), z.string().regex(/^\d+$/)]).optional().nullable(),
  internalGroupId: z.number().int().positive().optional().nullable(),
  impact: z.number().int().min(1).max(3).optional().nullable(),
  urgency: z.number().int().min(1).max(3).optional().nullable(),
  // Editable due dates (QA 08-04 #13, TP-born only via _requireNativeTicket):
  // ISO datetime sets the clock (stamps dueBySetBy='manual' for dueBy), null
  // clears it. FS-born tickets never reach this schema — FS owns their SLA.
  dueBy: z.string().datetime({ offset: true }).optional().nullable(),
  frDueBy: z.string().datetime({ offset: true }).optional().nullable(),
  // Custom-field edits ride the same PATCH but are applied through
  // customFieldService.setValues — NO auto-provisioning on update (creation
  // is the intake path); unknown keys are a hard ValidationError.
  customFields: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
  // "Also for" — additional requesters (Phase MR1). Normalized/deduped/≤10
  // by emailListSchema; [] clears the list. Every reply to the requester
  // reaches them (unionReplyCc), the FS mirror carries them as cc_emails.
  ccEmails: emailListSchema.optional(),
  // Requester change (Phase ET1, QA 08-27 #1): a known requester by id, or an
  // email (resolved / created through the same resolveRequester ladder the
  // create path uses — Entra-enriched when new). requesterName only matters
  // alongside a new email (directory picks carry the display name).
  requesterId: z.number().int().positive().optional(),
  requesterEmail: z.string().trim().max(255).refine(isValidEmailAddress, { message: 'Invalid email' }).optional(),
  requesterName: z.string().trim().max(255).optional(),
}).strict();

// FS-born edit surface (Phase ET2): subject / description / requester ride the
// PUT-first/verify seam next to status/priority/assignee/category/cc.
const fsSubjectSchema = z.string().trim().min(3).max(500);
const fsDescriptionSchema = z.string().max(100000).nullable();

// "This message is too long to send" (Marcus, 24 and 25 Sep 2026): the
// composer's paste path turns embedded pictures into attachments, yet some
// pastes still arrive over the limit and the rejected body is never stored.
// Log what an oversize body is made of, so the next one names its cause.
export function describeOversizeBody(html) {
  const s = typeof html === 'string' ? html : '';
  const dataUris = {};
  for (const m of s.matchAll(/data:([a-z0-9.+/-]+)[;,]/gi)) {
    const k = m[1].toLowerCase();
    dataUris[k] = (dataUris[k] || 0) + 1;
  }
  const runs = s.match(/[A-Za-z0-9+/=]{2000,}/g) || [];
  return {
    length: s.length,
    imgTags: (s.match(/<img\b/gi) || []).length,
    dataUris,
    vmlImages: (s.match(/<v:imagedata\b/gi) || []).length,
    styleBytes: (s.match(/<style[\s\S]*?<\/style>/gi) || []).reduce((n, b) => n + b.length, 0),
    base64Runs: runs.length,
    longestBase64Run: runs.reduce((n, r) => Math.max(n, r.length), 0),
  };
}

// Text limit for a reply / note body, in characters of HTML (30 Sep 2026:
// raised from 200 000 — pictures no longer count against it, see below).
export const MAX_BODY_CHARS = 400000;
const MAX_INLINE_IMAGES = 20;
const IMAGE_EXT = { jpeg: 'jpg', jpg: 'jpg', png: 'png', gif: 'gif', webp: 'webp', bmp: 'bmp', 'svg+xml': 'svg' };

/**
 * Pictures pasted INTO a reply or note arrive as <img src="data:image/…;base64,…">
 * (30 Sep 2026: a note with two pasted screenshots was 338 KB and refused).
 * The composer turns most pastes into attachments already; this catches the
 * rest on the server: each embedded picture becomes a real attachment and a
 * short "[Pasted image attached: …]" line stays where it was. Returns the
 * body unchanged when there is nothing to lift.
 * @returns {{ html: string, files: Array<{ originalname, size, buffer, mimetype }> }}
 */
export function extractInlineImages(html) {
  if (typeof html !== 'string' || !/data:image\//i.test(html)) return { html, files: [] };
  // The Auto-help signature block rides at the end of the body (buildPreview).
  // Its logo is part of the signature, not a pasted picture: lifting it left
  // "[Pasted image attached: …]" where the logo belongs (12 Oct 2026).
  const mark = html.indexOf('data-tp-signature="auto-help"');
  const cut = mark >= 0 ? html.lastIndexOf('<div', mark) : -1;
  const head = cut >= 0 ? html.slice(0, cut) : html;
  const tail = cut >= 0 ? html.slice(cut) : '';
  if (!/data:image\//i.test(head)) return { html, files: [] };
  const files = [];
  const out = head.replace(
    /<img\b[^>]*?\bsrc\s*=\s*(["'])\s*data:(image\/([a-z0-9.+-]+));base64,([A-Za-z0-9+/=\s]+?)\1[^>]*>/gi,
    (match, _q, mime, sub, b64) => {
      // A signature logo kept by mail intake (data-tp-logo, 8 Dec 2026) stays where it is.
      if (/\bdata-tp-logo\s*=/i.test(match)) return match;
      if (files.length >= MAX_INLINE_IMAGES) return '';
      let buffer;
      try { buffer = Buffer.from(b64.replace(/\s+/g, ''), 'base64'); } catch { return ''; }
      if (!buffer.length) return '';
      const name = `pasted-image-${files.length + 1}.${IMAGE_EXT[sub.toLowerCase()] || 'png'}`;
      files.push({ originalname: name, size: buffer.length, buffer, mimetype: mime.toLowerCase() });
      return `<p><em>[Pasted image attached: ${name}]</em></p>`;
    },
  );
  return { html: `${out}${tail}`, files };
}

function logOversizeBody(html, context = {}) {
  if (typeof html !== 'string' || html.length <= MAX_BODY_CHARS) return;
  try {
    logger.warn('Oversize message body rejected', { ...context, ...describeOversizeBody(html) });
  } catch { /* diagnostics only */ }
}

const threadBodySchema = z.object({
  bodyHtml: z.string().max(MAX_BODY_CHARS, 'This message is too long to send — shorten the text or attach it as a file.').optional().nullable(),
  bodyText: z.string().max(MAX_BODY_CHARS, 'This message is too long to send.').optional().nullable(),
  cc: emailListSchema.default([]),
  // Addresses the agent explicitly took OFF this reply's Cc (QA 09-09 #6).
  // Only meaningful for a client that seeds the row from the ticket's "Also
  // for" list; omitting it keeps the old union behaviour exactly.
  ccRemoved: emailListSchema.default([]),
  // Reply subject override (Phase SN4, QA 08-27 #8): TP-born replies only —
  // FreshService composes the subject for FS-born ones (its reply API has
  // no subject field). Trimmed, CR/LF stripped, ≤255.
  subject: z.preprocess(
    (v) => (typeof v === 'string' ? cleanReplySubject(v) : v),
    z.string().max(255, 'Subject must be 255 characters or fewer').optional().nullable(),
  ),
  // Composer session key (Phase DR3) — audit only; the dedupe itself keys on
  // (ticket, actor, body hash, kind) within 60s so retries without the
  // header are covered too.
  idempotencyKey: z.string().trim().max(255).optional().nullable(),
}).refine((v) => (v.bodyHtml && v.bodyHtml.trim()) || (v.bodyText && v.bodyText.trim()), {
  message: 'Reply body is required',
});

/** Subject text safe for a mail header: no CR/LF, collapsed spaces, trimmed. */
export function cleanReplySubject(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * The subject a TP-born requester reply goes out with when the agent does
 * not override it: `Re: <ticket subject> [TP-n]`, or `Re: [TP-n] <subject>`
 * where the workspace puts the number first (mailSubjectService, 3 Nov 2026).
 * Exposed on the ticket detail payload (`replySubjectDefault`) so the client
 * never recomputes the format. Null for FS-born tickets — FreshService
 * composes those.
 */
export function replySubjectDefault(ticket, position = 'after') {
  if (!ticket || ticket.origin !== TICKET_ORIGIN.TICKETPULSE) return null;
  return replyMailSubject(ticket.subject, ticketDisplayRef(ticket), position);
}

/**
 * Effective outbound subject for a TP-born reply: the agent's override when
 * given, else the default — and ALWAYS carrying the `[TP-n]` token, one of
 * the inbound threading signals (with In-Reply-To/References and the
 * plus-address).
 */
export function effectiveReplySubject(ticket, override = null, position = 'after') {
  return replyMailSubject(ticket?.subject, ticketDisplayRef(ticket), position, override);
}

/** Idempotency fingerprint of a reply/note body (Phase DR3). */
export function threadBodyFingerprint(bodyText) {
  return createHash('sha1').update(String(bodyText ?? '').replace(/\s+/g, ' ').trim()).digest('hex');
}

const OMITTED_MARKER_HTML = '<p style="color:#5f6b7a;font-size:12px;margin:0 0 14px;">[… earlier messages omitted — the full history is on the ticket]</p>';
const OMITTED_MARKER_TEXT = '[… earlier messages omitted — the full history is on the ticket]';

const THREAD_DEDUPE_WINDOW_MS = 60 * 1000;

/**
 * The plain text a composer sent. An editor body with no tags reached us as
 * raw HTML text, so a trailing space arrived as "&nbsp;" and showed on the
 * note (QA 10-14 #4). Entities are decoded once (the app's composer already
 * sends decoded text, so its words are unchanged).
 */
function composerText(text) {
  if (typeof text !== 'string') return null;
  // Dec 2026: every entity, not just &nbsp; — API callers and workflow / AI text
  // sent "&quot;" that then showed on the thread (as plain descriptions already were).
  return decodeEntities(text).replace(/\u00a0/g, ' ').trim() || null;
}

/**
 * The same markup in a thread body's TEXT field as in its HTML field (4.4.81).
 * `composerText` keeps whatever it is given, so a caller that sent the same
 * HTML as bodyText and bodyHtml stored the tags in body_text / content, and the
 * API, webhooks and Teams showed them. Only that shape is changed: bodyHtml is
 * present and bodyText is the same markup (sameMarkup) — bodyText is dropped so
 * the writer derives it from the sanitized HTML (`threadTextFromHtml`).
 * A text-only send is left exactly as typed (review of #815): the composer sends
 * bodyText alone for plain messages, and "use <b> for bold" or
 * "Call Pat <pat@example.com>" are text, e-mailed through textToReplyHtml.
 * Exported for tests.
 */
export function htmlSafeThreadInput(input) {
  const text = input?.bodyText;
  if (typeof text !== 'string' || !looksLikeRealHtml(text) || !sameMarkup(text, input?.bodyHtml)) {
    return { input, htmlInText: false };
  }
  return { input: { ...input, bodyText: null }, htmlInText: true };
}

/** The stored text for a body whose text field held HTML: plain text of the sanitized HTML. */
function threadTextFromHtml(sanitizedHtml) {
  return sanitizedHtml ? (htmlToPlainText(sanitizedHtml) || null) : null;
}

// Stored plain text (description_text, thread body_text) from HTML. Entities are
// decoded once, after the tags go, by the shared decoder (Dec 2026): this used to
// decode only &nbsp; &amp; &lt; &gt;, so a mail's &quot; reached the approval page.
function stripHtml(html) {
  if (!html) return null;
  return htmlToDescriptionText(html) || null;
}

/**
 * Server-side sanitize for agent-composed thread bodies (Phase C, 08-15).
 * The composer sanitizes client-side but the API must not trust it — this is
 * the trust boundary for everything _addThreadEntry persists AND sends (FS
 * reply/note bodies, requester emails, the cached entry the UI re-renders).
 * Reuses the shared permissive email allowlist so pasted tables/imgs survive.
 */
function sanitizeBodyHtml(html) {
  const raw = String(html || '').trim();
  if (!raw) return null;
  return sanitizeHtml(raw, EMAIL_SANITIZE_OPTIONS).trim() || null;
}

// E-mail attachment limits, the reply lane's (QA 11-24 #5 reuses them for the
// ticket's own files on a forward): Graph's simple attach takes ~3 MB a file,
// and SendGrid caps the whole message, so its attachments are held to the same
// 25 MB of base64 as sendgridNotificationService.MAX_ATTACHMENT_PAYLOAD_BYTES.
export const MAIL_FILE_BYTES = 3 * 1024 * 1024;
export const MAIL_TOTAL_ATTACHMENT_BYTES = 25 * 1024 * 1024;

// escapeForwardText, formatPacificLong ("Friday, November 27, 2026 9:14 AM
// Pacific") and forwardBlockHtml live in handOverForward.js (DS hand-over
// relay, Dec 2026) so the hand-over body can be built without this module;
// formatPacificLong and forwardBlockHtml are re-exported from here as before.
export { formatPacificLong, forwardBlockHtml };

// Hand-overs in flight, per workspace:ticket (a double-click, two tabs). The
// already-handed-over check in the database covers everything after the first.
const handOverInFlight = new Set();
// A hand-over to the same team this recently is a repeat, never sent twice.
const HAND_OVER_REPEAT_WINDOW_MS = 10 * 60 * 1000;
// Whether the requester is told of a hand-over: 'sent' (the team row says to
// and a live "Handed over to another team" workflow exists), 'no_workflow'
// (the row says to, but no such workflow is on), 'off_for_team'.
const HAND_OVER_NOTICE_WORDS = Object.freeze({
  sent: 'requester notified',
  no_workflow: 'requester not notified (no hand-over notice workflow on)',
  off_for_team: 'requester not notified',
});
// Plain words for a hand-over step that failed after the forward went out.
const HAND_OVER_STEP_WORDS = Object.freeze({
  mark: 'marking the ticket as handed over (so it was not closed)',
  unassign: 'clearing the assignee',
  close: 'closing the ticket',
  freshservice_note: 'the note on the FreshService ticket',
  record: 'saving the outcome on the hand-over entry',
});

/**
 * A "Reply to <name>" subject always carries the ticket's `[TP-n]` token (the
 * inbound threading signal, and what the composer shows): appended when the
 * subject does not hold it already. Case-insensitive.
 */
export function withTicketToken(subject, ref) {
  const s = cleanReplySubject(subject || '');
  if (!ref) return s;
  const token = `[${ref}]`;
  if (s.toLowerCase().includes(token.toLowerCase())) return s;
  return `${s} ${token}`.trim();
}

/**
 * The mail-loop guard for "Reply to <name>" (QA 11-24 review): refuses our own
 * mailboxes (any workspace's, their aliases and +tag variants, the global
 * sender, FreshService relays) and machine senders (the no-reply / daemon
 * defaults and the workspace's machine-sender list). When our mailbox list
 * cannot be read even from the last good copy, nothing is sent.
 */
export async function assertParticipantIsAPerson(workspaceId, address) {
  const { ownMailboxAddresses, isOwnAddress } = await import('./originalRecipientsService.js');
  let own;
  try {
    own = await ownMailboxAddresses({ staleOk: true });
  } catch (err) {
    logger.warn(`Reply to a participant refused: our mailbox list could not be read (${err.message})`);
    throw new ValidationError('Ticket Pulse could not check its own mailboxes just now, so nothing was sent. Try again in a minute.');
  }
  if (isOwnAddress(address, own)) {
    throw new ValidationError(`${address} is one of our own mailboxes. A reply to it would come straight back into Ticket Pulse, so it is not sent.`);
  }
  const { DEFAULT_ENTRIES, entryMatches, machineSenderMatch } = await import('./machineSenderService.js');
  const machine = DEFAULT_ENTRIES.find((entry) => entryMatches(entry, address))
    || await machineSenderMatch(workspaceId, address).catch(() => null);
  if (machine) {
    throw new ValidationError(`${address} is an automated sender (it matches "${machine}"), so nobody would read a reply. It is not sent.`);
  }
}

/**
 * The quote under a reply to someone who is not the requester (QA 11-24 #8):
 * their message only, "On <date>, <name> <address> wrote:" over it, so the
 * requester's own conversation is never e-mailed to them. Null without a body.
 */
export function participantQuote(source, timeZone = null) {
  if (!source) return null;
  const block = forwardBlockHtml(source.bodyHtml, source.bodyText || source.content);
  const plain = String(source.bodyText || source.content || stripHtml(source.bodyHtml) || '').trim();
  if (!block && !plain) return null;
  const options = { dateStyle: 'medium', timeStyle: 'short' };
  let when = '';
  if (source.occurredAt) {
    try {
      when = new Date(source.occurredAt).toLocaleString('en-CA', timeZone ? { ...options, timeZone } : options);
    } catch {
      when = new Date(source.occurredAt).toLocaleString('en-CA', options);
    }
  }
  const name = String(source.actorName || '').trim();
  const address = String(source.actorEmail || '').trim();
  const whoText = name && address ? `${name} <${address}>` : (name || address || 'they');
  const head = `On ${when ? `${when}, ` : ''}${whoText} wrote:`;
  const html = '<hr style="border:none;border-top:1px solid #d0d5dd;margin:28px 0 22px;" />'
    + '<div class="gmail_quote">'
    + `<p style="font-family:'Segoe UI',Arial,sans-serif;font-size:13px;color:#475569;margin:0 0 8px;">${escapeForwardText(head)}</p>`
    + `<blockquote style="margin:0 0 0 4px;padding:0 0 0 12px;border-left:3px solid #d0d5dd;">${block || escapeForwardText(plain).replace(/\n/g, '<br/>')}</blockquote>`
    + '</div>';
  const text = `\n\n${head}\n${plain.split(/\r?\n/).map((line) => `> ${line}`).join('\n')}`;
  return { html, text };
}

/**
 * Intake description handling (QA 08-06 #5). Real HTML keeps the historical
 * behavior (description = the html, descriptionText = stripped). PLAIN TEXT —
 * including API payloads carrying angle-bracket tokens like `<Processed>` —
 * keeps the raw text in descriptionText (brackets intact) and stores an
 * escaped, <br>-converted rendering in description so the tokens stay visible
 * everywhere instead of being eaten by tag-stripping.
 */
function normalizeDescriptionInput(raw) {
  const value = raw || null;
  if (!value) return { description: null, descriptionText: null };
  if (looksLikeRealHtml(value)) {
    return { description: value, descriptionText: stripHtml(value) };
  }
  // 1 Oct 2026: plain text from an API / app caller can carry entities
  // ("TEst&nbsp;", TP-1742) — decode them so they are not double-escaped.
  const text = decodeBasicEntities(String(value));
  return { description: plainTextToHtml(text), descriptionText: text.trim() || null };
}

/**
 * Derived at-a-glance state for queue rows / detail header.
 * Priority order: overdue > response_due > requester_responded > new.
 * `statusSets` (optional, Phase 8b): per-workspace base-keyed name Sets from
 * statusService.baseStatusSets — custom terminal statuses get no chip, custom
 * Pending-base statuses pause the SLA nags. Omitted → canonical behavior.
 */
/**
 * Simorgh C3: a trusted-intake caller marks low-confidence tickets for human
 * review with a boolean custom field. Keys arrive camelCase from the API and
 * are stored snake_case, so both spellings are accepted; the specific key is
 * `simorgh_review_needed`, but any `*review_needed` boolean counts.
 */
/**
 * Stage-as-data on a note (Simorgh A5): `{ stage: 'tier1'|'tier2', agent }` as
 * sent by the caller, validated and trimmed, or null when absent. `agent` is
 * a display name for the sub-agent ("Rostam"), never used for lookups.
 */
export const NOTE_STAGES = Object.freeze(['tier1', 'tier2', 'tier3']);
export function noteStageMeta(input) {
  const stage = String(input?.stage || '').trim().toLowerCase();
  const agent = String(input?.agent || '').trim().slice(0, 60);
  if (!stage && !agent) return null;
  if (stage && !NOTE_STAGES.includes(stage)) return agent ? { stage: null, agent } : null;
  return { stage: stage || null, agent: agent || null };
}

/** "Simorgh" + { tier2, Rostam } -> "Simorgh · Tier 2 (Rostam)". */
export function stagedActorName(baseName, meta) {
  const tier = meta?.stage ? ` · Tier ${meta.stage.replace('tier', '')}` : '';
  const agent = meta?.agent ? ` (${meta.agent})` : '';
  return `${baseName}${tier}${agent}`;
}

export function trustedReviewNeeded(customFields) {
  if (!customFields || typeof customFields !== 'object') return false;
  for (const [key, value] of Object.entries(customFields)) {
    if (/review_?needed$/i.test(String(key)) && (value === true || String(value).toLowerCase() === 'true')) return true;
  }
  return false;
}

// First-response SLA counts only on TP-born tickets (5 Nov 2026): FreshService
// replies don't stamp firstPublicAgentReplyAt, so 70 of 81 open FS-born IT
// tickets read as never answered and sat on the Overdue card for months.
// Used by the overdue / due_today segments and their card counts, so the card,
// the list and the row chip agree.
export const FIRST_RESPONSE_TRACKED = Object.freeze({ origin: 'ticketpulse' });

/**
 * A from/to date pair → a Prisma range, or null (createdFrom/createdTo and
 * resolvedFrom/resolvedTo). QA 11-30 #3: a date-only bound ('YYYY-MM-DD')
 * is that calendar day in `timezone` (the workspace's, Pacific by default):
 * the lower bound is its 00:00, the upper bound its 23:59:59.999 — never UTC
 * midnight or the server's own clock. A full ISO date-time is used as given.
 */
export function parseDateRange(fromRaw, toRaw, timezone = 'America/Vancouver') {
  if (!fromRaw && !toRaw) return null;
  const range = {};
  const from = !fromRaw ? null : isDateOnly(fromRaw) ? zonedDayStart(String(fromRaw).trim(), timezone) : new Date(fromRaw);
  const to = !toRaw ? null : isDateOnly(toRaw) ? zonedDayEnd(String(toRaw).trim(), timezone) : new Date(toRaw);
  if (from && !Number.isNaN(from.getTime())) range.gte = from;
  if (to && !Number.isNaN(to.getTime())) range.lte = to;
  return Object.keys(range).length ? range : null;
}

export function deriveStateChip(ticket, awaitingReply = false, statusSets = null) {
  const isTerminal = statusSets
    ? statusSets.terminal.has(ticket.status)
    : ['Resolved', 'Closed'].includes(ticket.status);
  if (isTerminal || ['Deleted', 'Spam'].includes(ticket.status)) return null;
  const now = Date.now();
  // First-response lateness only where Ticket Pulse knows the first reply
  // (TP-born): FreshService replies don't stamp firstPublicAgentReplyAt, so an
  // answered FS-born ticket read as "overdue / response due" forever (5 Nov 2026).
  const fr = ticket.frDueBy && ticket.origin === 'ticketpulse' ? new Date(ticket.frDueBy).getTime() : null;
  const due = ticket.dueBy ? new Date(ticket.dueBy).getTime() : null;
  const noFirstReply = !ticket.firstPublicAgentReplyAt;
  // Pending-base = the clock is stopped (waiting on the requester/a third
  // party): no overdue or response-due nags. A requester reply flips it back
  // to Open via the normal status flow, so the SLA chips resume naturally.
  const slaPaused = statusSets ? statusSets.pending.has(ticket.status) : ticket.status === 'Pending';
  if (!slaPaused && ((due && due < now) || (fr && fr < now && noFirstReply))) return 'overdue';
  if (!slaPaused && fr && fr >= now && noFirstReply) return 'response_due';
  if (awaitingReply) return 'requester_responded';
  if (!ticket.assignedTechId && noFirstReply) return 'new';
  return null;
}

/**
 * Queue "State" (Mega 08-30 Phase QX — QA 08-27 #3): the FreshService-style
 * "whose ball is it" state, exported as `state` on list rows + detail and as
 * the "State" CSV column. Same vocabulary and inputs as `deriveStateChip`
 * (zero extra queries — `awaitingReply` comes from _lastPublicEntryIncoming),
 * DIFFERENT precedence, deliberately:
 *
 *   stateChip ("SLA State"): overdue > response_due > requester_responded > new
 *                            — "is the clock bleeding?"
 *   state     ("State"):     requester_responded > reopened > response_due > new
 *                            — "who acts next?" (FS's State column)
 *
 * Rules:
 *  - terminal / Deleted / Spam → null (nobody's ball).
 *  - requester_responded wins whenever the last public message is inbound —
 *    including on Pending-base (paused) rows, where a requester reply is the
 *    exact signal the agent is waiting for.
 *  - response_due = a first-response target exists and no public agent reply
 *    is known yet (late or not — lateness is the SLA State's job); paused rows
 *    never claim it.
 *  - new = unassigned and no known first reply.
 *  - Sparse-data guard: `firstPublicAgentReplyAt` comes from the FS activities
 *    feed, which is missing for older FS-born rows whose activity fetch never
 *    ran or failed (AGENTS.md "sparse field" caveat). For an FS-born row with
 *    no known reply and (activitiesSyncError set OR activitiesSyncedAt null)
 *    the reply history is unknowable → null ("—"), never a confident
 *    "New"/"Response due". TP-born rows have no activities feed and are
 *    exempt (their firstPublicAgentReplyAt is stamped by our own reply path).
 *
 * No server-side sort for this column: it is derived per page, not stored.
 * If a sort is demanded, follow the `_statusRankedPage` bucket pattern.
 */
export function deriveQueueState(ticket, awaitingReply = false, statusSets = null, { lastAgentReplyAt = null } = {}) {
  const isTerminal = statusSets
    ? statusSets.terminal.has(ticket.status)
    : ['Resolved', 'Closed'].includes(ticket.status);
  if (isTerminal || ['Deleted', 'Spam'].includes(ticket.status)) return null;
  if (awaitingReply) return 'requester_responded';
  // Re-opened (QA 09-25 #1): came back from Resolved/Closed and stuck there
  // (ticketReopenService — 10-min automation flips never stamp), and no
  // public agent reply since. `lastAgentReplyAt` = the latest public entry's
  // time when that entry is outgoing (same one lookup as awaitingReply).
  // Priority: requester_responded > reopened > response_due > new.
  if (ticket.reopenedAt) {
    const reopenedMs = new Date(ticket.reopenedAt).getTime();
    const repliedMs = Math.max(
      lastAgentReplyAt ? new Date(lastAgentReplyAt).getTime() || 0 : 0,
      ticket.firstPublicAgentReplyAt ? new Date(ticket.firstPublicAgentReplyAt).getTime() || 0 : 0,
    );
    if (Number.isFinite(reopenedMs) && repliedMs <= reopenedMs) return 'reopened';
  }
  const noFirstReply = !ticket.firstPublicAgentReplyAt;
  if (!noFirstReply) return null;
  const fsBorn = ticket.origin !== 'ticketpulse';
  const historyUnknowable = fsBorn && (Boolean(ticket.activitiesSyncError) || !ticket.activitiesSyncedAt);
  if (historyUnknowable) return null;
  const slaPaused = statusSets ? statusSets.pending.has(ticket.status) : ticket.status === 'Pending';
  if (slaPaused) return null;
  if (ticket.frDueBy) return 'response_due';
  if (!ticket.assignedTechId) return 'new';
  return null;
}

function zodMessage(error) {
  return error.issues?.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')
    || 'Invalid input';
}

/** Ranked candidate list from a pipeline run's recommendation JSON (shape varies by prompt era). */
function recommendationList(recommendation) {
  return Array.isArray(recommendation?.recommendations)
    ? recommendation.recommendations
    : Array.isArray(recommendation) ? recommendation : [];
}

/**
 * Plain text → the paragraph HTML the e-mail and the FreshService copy carry.
 * Three or more newlines collapse to one blank line (QA 09-22 #1): the
 * composer's innerText counted a paragraph boundary as two breaks, so ONE
 * empty line between paragraphs arrived as five <br/>s in the requester's mail.
 * The text is escaped (& < > " ') once (review of #813, Dec 2026): it arrives
 * decoded (composerText / stripHtml), so an encoded "&lt;img onerror…&gt;" in a
 * text-only body must stay inert text, never become live markup.
 */
export function textToReplyHtml(text) {
  const clean = escapeHtmlText(String(text || '')).replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n');
  return `<p>${clean.replace(/\n/g, '<br/>')}</p>`;
}

function escapeHtmlText(value) {
  return value.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
}

const TICKET_INCLUDE = {
  assignedTech: { select: { id: true, name: true, email: true, photoUrl: true, isActive: true, origin: true } },
  requester: {
    select: {
      id: true, name: true, email: true, phone: true, mobile: true,
      department: true, jobTitle: true, entraJobTitle: true, entraDepartment: true,
      entraCity: true, entraOfficeLocation: true, entraState: true,
      // Simorgh A4: an automation's mailbox never receives requester mail.
      unattended: true,
    },
  },
  internalCategory: { select: { id: true, name: true } },
  internalSubcategory: { select: { id: true, name: true } },
  internalGroup: { select: { id: true, name: true, origin: true } },
  tagLinks: { select: { tag: { select: { id: true, name: true, color: true } } } },
};

// Perf Phase 1: list rows carry no assignee photo (a base64 data URL, up to
// ~11 KB, repeated on every row). The web app merges photos from the cached
// GET /tickets/meta/photos map; ticket detail keeps TICKET_INCLUDE.
const LIST_INCLUDE = {
  ...TICKET_INCLUDE,
  assignedTech: { select: { id: true, name: true, email: true, isActive: true, origin: true } },
};

/** Flatten the tagLinks relation into a plain tags array for API payloads. */
function ticketTags(t) {
  return (t?.tagLinks || []).map((l) => l.tag).filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Native ticketing engine — tickets born inside Ticket Pulse.
 *
 * Ownership rule: everything here operates on origin='ticketpulse' tickets
 * (Ticket Pulse is their source of truth; the Phase 3 mirror pushes copies to
 * FreshService). FS-born tickets stay read-only through this service until the
 * mirror phase adds deliberate write-back for them.
 */
// An integration sandbox (Assetron ws6, Simorgh ws7) is deliberately INACTIVE
// so no scheduler, FreshService sync or workspace picker ever sees it — yet a
// credential bound to it must still be able to write tickets there. A native
// workspace with no FreshService binding is such a sandbox; a decommissioned
// FreshService workspace (which still carries its FS id) stays closed.
export function isNativeSandbox(workspace) {
  if (!workspace || workspace.isActive) return false;
  const fsId = workspace.freshserviceWorkspaceId;
  const bound = fsId !== null && fsId !== undefined && String(fsId) !== '0' && String(fsId) !== '';
  return workspace.nativeTicketingEnabled === true && !bound;
}

// Queue-stats cache (see getQueueStats). Per workspace: { value, version, at }.
const queueStatsCache = new Map();
const queueStatsInflight = new Map();
function queueStatsDefaultTtl() {
  const raw = process.env.QUEUE_STATS_CACHE_MS;
  if (raw !== undefined && raw !== '') return Math.max(0, Number(raw) || 0);
  return process.env.NODE_ENV === 'test' ? 0 : 15_000;
}
// Perf Phase 1 (6 Dec 2026): the history counts (all / resolved / closed /
// deleted / noise / created this week·month·year) need a scan of the whole
// workspace (98k IT tickets) and every ticket change used to force one. They
// now recompute at most once per floor; inside it a change refreshes only the
// open-work counts (an indexed open/parked read) and keeps the history numbers.
// Perf Phase 2D: the floor is 3 minutes (product decision: history cards may
// lag background sync by 2–3 minutes). A write in Ticket Pulse that moves them
// still skips it (markQueueStatsDirty history:true), and the open-work cards
// refresh on every ticket change and every sync that touched tickets.
function queueStatsHistoryFloor() {
  const raw = process.env.QUEUE_STATS_HISTORY_TTL_MS ?? process.env.QUEUE_STATS_HISTORY_FLOOR_MS;
  if (raw !== undefined && raw !== '') return Math.max(0, Number(raw) || 0);
  return 180_000;
}
const QUEUE_HISTORY_FIELDS = ['all', 'resolved', 'closed', 'deleted', 'noise', 'createdThisWeek', 'createdThisMonth', 'createdThisYear'];

/**
 * A ticket in this workspace changed — the next stats ask recomputes the
 * open-work counts. The cached entry stays (its version no longer matches) so
 * its history counts can be reused inside the floor. `history: true` (a write
 * in Ticket Pulse that moves all / resolved / closed / noise / deleted /
 * created counts) skips the floor. Lives in queueStatsVersion.js.
 */
export { markQueueStatsDirty };

// Related tickets per (workspace, ticket) live in relatedTicketsCache.js — see
// relatedTickets. Off under tests unless a test sets ticketService.relatedCacheTtlMs.
export { invalidateRelatedTicketsCache };
// _broadcast actions that can change all / resolved / closed / deleted / noise / created-this-* counts.
const HISTORY_ACTIONS = new Set(['created', 'deleted', 'status', 'noise', 'updated', 'fs_update']);

// List facets (QA 09-18 #2) per (workspace, query), 15 s: a rail re-render or
// a quick back-and-forth between views reads the same counts again.
const LIST_FACETS_TTL_MS = 15_000;
const LIST_FACETS_MAX_ENTRIES = 500;
const listFacetsCache = new Map(); // key -> { value, at }
// Paging and sorting never change a facet count.
const FACET_IRRELEVANT_KEYS = new Set(['page', 'pageSize', 'sort', 'dir', 'cursor', 'useCursor', 'fresh']);
function listFacetsKey(workspaceId, query) {
  const entries = Object.keys(query || {})
    .filter((k) => !FACET_IRRELEVANT_KEYS.has(k) && query[k] !== undefined && query[k] !== null && query[k] !== '')
    .sort()
    .map((k) => [k, query[k]]);
  return `${Number(workspaceId)}|${JSON.stringify(entries, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}`;
}
/** Test hook. */
export function _resetListFacetsCache() {
  listFacetsCache.clear();
}

// /tickets/meta per workspace, 60 s (see getMeta). A generation counter makes
// an invalidation during a build drop that build's result.
const TICKET_META_TTL_MS = 60_000;
const ticketMetaCache = new Map(); // workspaceId -> { value, at, generation } | { pending, generation }
let ticketMetaGeneration = 0;
/** Forget cached /tickets/meta (every workspace — writes are rare, rebuilding is cheap). */
export function invalidateTicketMetaCache() {
  ticketMetaGeneration += 1;
  ticketMetaCache.clear();
}

/** A requester with this many tickets in 30 days is a sender (a team mailbox, an alert), not one person's history. */
export const BULK_REQUESTER_30D = 20;
/** Below this, "similar by content" is shared vocabulary, not the same problem (the link picker's bar too). */
export const SIMILAR_MIN_SCORE = 0.7;

/** "Mentions me" period (MEGA 11-14 Part H): 30 days unless 90 or "any" (no limit) is asked for. */
export const MENTION_PERIOD_DAYS = Object.freeze({ 30: 30, 90: 90 });
export function mentionSinceDate(value, now = new Date()) {
  const key = String(value ?? '').trim().toLowerCase();
  if (key === 'any' || key === 'all') return null;
  const days = MENTION_PERIOD_DAYS[key] || 30;
  return new Date(now.getTime() - days * 24 * 3600 * 1000);
}
function isTruthyFlag(value) {
  return value === true || value === 1 || ['1', 'true', 'yes'].includes(String(value ?? '').toLowerCase());
}

class TicketService {
  // ---------------------------------------------------------------- helpers

  async _getWorkspace(workspaceId) {
    const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId } });
    if (!workspace || !(workspace.isActive || isNativeSandbox(workspace))) {
      throw new NotFoundError(`Workspace ${workspaceId} not found`);
    }
    return workspace;
  }

  async _requireNativeTicket(ticketId, workspaceId) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      include: TICKET_INCLUDE,
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    if (ticket.origin !== TICKET_ORIGIN.TICKETPULSE) {
      throw new ValidationError(
        'This ticket is owned by FreshService. Editing FreshService tickets from Ticket Pulse arrives with the mirror phase — for now, open it in FreshService.',
      );
    }
    return ticket;
  }

  /**
   * Create-path status gate (Phase 8a): any ACTIVE workspace status whose
   * BASE is Open or Pending. Returns the canonical-cased name.
   */
  async _assertCreatableStatus(workspaceId, status) {
    const normalized = await statusService.assertValidStatus(workspaceId, status);
    const base = await statusService.baseStatusOf(workspaceId, normalized);
    if (base !== 'Open' && base !== 'Pending') {
      throw new ValidationError('New tickets must start in an Open- or Pending-based status');
    }
    return normalized;
  }

  async _nextNativeNumber() {
    const rows = await prisma.$queryRaw`SELECT nextval('ticket_native_number_seq')::int AS "nextval"`;
    return rows[0].nextval;
  }

  /**
   * FreshService switch: may this FS-born ticket be written THROUGH
   * FreshService? Connected → yes; Shadow → yes, and the call is counted by
   * purpose; Off (or never connected) → no. TP-born tickets → always false
   * (they are never written through FreshService here).
   */
  async _fsBornWritable(ticket, workspaceId, purpose = 'writeback') {
    if (!ticket || ticket.origin === TICKET_ORIGIN.TICKETPULSE) return false;
    return fsGate(workspaceId ?? ticket.workspaceId, purpose);
  }

  /**
   * A write reached imported history (an FS-born ticket in an Off workspace):
   * adopt it first, then the caller performs the write on the now-native
   * ticket through the normal Ticket Pulse path — never a refusal, never a
   * FreshService call (QA 25 Nov: an integration's routine notes on old
   * FS-born tickets). Adoption alone does not reopen anything. Returns the
   * re-read ticket (TICKET_INCLUDE), or null for a background writer.
   */
  async _adoptForWrite(ticket, workspaceId, actor) {
    const { default: fsAdoptionService } = await import('./fsAdoptionService.js');
    const adopted = await fsAdoptionService.adoptForWrite(ticket.id, workspaceId, actor);
    // A background writer (workflow, automation, Ticket Pulse itself) never
    // adopts imported history: null → the caller leaves the ticket as it is.
    if (!adopted) return null;
    return prisma.ticket.findFirst({ where: { id: ticket.id, workspaceId }, include: TICKET_INCLUDE });
  }

  /**
   * The updateFsTicket input applied to a just-adopted ticket through the
   * Ticket Pulse paths: fields (updateTicketFields), then the assignee
   * (assignTicket), then the status (changeStatus) — so a resolve lands after
   * the fields it may depend on. Nothing here calls FreshService.
   */
  /** A background write that reached imported history: the ticket, unchanged. */
  _importedLeftAsIs(ticket) {
    logger.debug?.(`Imported ticket ${ticket.id} left as it is (FreshService off; background write)`);
    return {
      ...ticket, displayRef: ticketDisplayRef(ticket), synced: [], noChanges: true, skipped: 'freshservice_off_imported',
    };
  }

  async _applyFsEditNatively(ticket, workspaceId, input = {}, actor, { allowAssignableOnly = false, assignableOnlyFact = false, notifyLifecycle = true, suppressRequesterMail = false, handBackAlertTo = null, onlyIfUnassigned = false, familyParentOverride = null } = {}) {
    const numOrNull = (v) => (v === null || v === '' ? null : Number(v));
    const fields = {};
    if (input.priority !== undefined) fields.priority = Number(input.priority);
    if (input.dueBy !== undefined) {
      if (input.dueBy === null || input.dueBy === '') {
        fields.dueBy = null;
      } else {
        const due = new Date(input.dueBy);
        if (Number.isNaN(due.getTime())) throw new ValidationError('Resolution due must be a valid date and time');
        fields.dueBy = due.toISOString();
      }
    }
    if (input.internalCategoryId !== undefined) fields.internalCategoryId = numOrNull(input.internalCategoryId);
    if (input.internalSubcategoryId !== undefined) fields.internalSubcategoryId = numOrNull(input.internalSubcategoryId);
    for (const key of ['ccEmails', 'subject', 'description', 'requesterEmail', 'requesterName']) {
      if (input[key] !== undefined) fields[key] = input[key];
    }
    if (input.requesterId !== undefined) fields.requesterId = Number(input.requesterId);

    const applied = [];
    let changed = false;
    // No transaction: each step is its own Ticket Pulse write. A later step
    // that fails says what the earlier ones already applied (and the ticket
    // stays adopted).
    const step = async (keys, fn) => {
      try {
        const r = await fn();
        if (r?.changed !== false) { changed = true; applied.push(...keys); }
      } catch (err) {
        if (applied.length) {
          err.message = `${err.message} (already applied in Ticket Pulse: ${applied.join(', ')})`;
          err.applied = [...applied];
          err.partial = true;
          if (err instanceof ValidationError) err.details = { ...(err.details || {}), applied: [...applied] };
        }
        throw err;
      }
    };
    if (Object.keys(fields).length) {
      await step(Object.keys(fields), () => this.updateTicketFields(ticket.id, workspaceId, fields, actor));
    }
    if (input.assignedTechId !== undefined) {
      const techId = input.assignedTechId === null || input.assignedTechId === '' ? null : Number(input.assignedTechId);
      await step(['assignedTechId'], () => this.assignTicket(ticket.id, workspaceId, techId, actor, {
        handBack: input.handBack ?? null, allowAssignableOnly, ...(assignableOnlyFact ? { assignableOnlyFact: true } : {}), notifyLifecycle,
        ...(suppressRequesterMail ? { suppressRequesterMail: true } : {}),
        ...(handBackAlertTo ? { handBackAlertTo } : {}),
        ...(onlyIfUnassigned ? { onlyIfUnassigned: true } : {}),
        ...(familyParentOverride ? { familyParentOverride } : {}),
        // The check already ran in updateFsTicket; the native write does not ask again.
        familyOwnerBypass: true,
      }));
    }
    if (input.status !== undefined) {
      await step(['status'], () => this.changeStatus(ticket.id, workspaceId, input.status, actor, { notifyLifecycle }));
    }
    const fresh = await prisma.ticket.findFirst({ where: { id: ticket.id, workspaceId }, include: TICKET_INCLUDE });
    return {
      ...fresh,
      displayRef: ticketDisplayRef(fresh),
      synced: [],
      applied,
      adopted: true,
      skipped: 'freshservice_off',
      ...(changed ? {} : { noChanges: true }),
    };
  }

  /**
   * The ticket mirrorState a write should set. An adopted ticket keeps
   * 'adopted', an unlinked one keeps 'none', and in an Off workspace a ticket
   * never flips to 'pending' (no FreshService copy will be written: no red chips).
   * Returns a patch fragment ({} = leave it as it is).
   */
  /**
   * mirrorState for a new thread entry on a Ticket Pulse ticket. Adopted
   * tickets and Off workspaces have no FreshService copy (the mirror never
   * takes their jobs), so the entry is 'none', never a stuck "waiting to
   * copy" 'pending'. Connected / Shadow: 'pending', as before.
   */
  async _entryMirrorState(ticket, workspaceId) {
    if (isAdopted(ticket)) return 'none';
    if (await isFreshServiceOff(workspaceId ?? ticket?.workspaceId)) return 'none';
    return 'pending';
  }

  async _mirrorStatePatch(ticket, workspaceId, desired) {
    if (isAdopted(ticket) || ticket?.mirrorState === 'none') return {};
    if (desired === 'pending' && await isFreshServiceOff(workspaceId ?? ticket?.workspaceId)) return {};
    return { mirrorState: desired };
  }

  /**
   * MEGA 11-14 Part B: settle the ticket's open AI review suggestions when it
   * no longer needs one (owner, closed, removed, noise). Paths that report
   * through _notifyLifecycle are settled there; this covers the ones that do
   * not (delete, mark as noise). Never throws.
   */
  async _settleReviews(ticket, actor, { source = 'ticketpulse_native', noise = false } = {}) {
    try {
      const { default: settle } = await import('./reviewQueueSettleService.js');
      await settle.settleForTicket(ticket, { actor, source, noise });
    } catch (err) {
      logger.warn(`Review settle skipped for ticket ${ticket?.id} (non-fatal): ${err.message}`);
    }
  }

  _broadcast(workspaceId, action, ticket, extra = {}) {
    markQueueStatsDirty(workspaceId, { history: HISTORY_ACTIONS.has(action) });
    try {
      sseManager.broadcast('ticket-change', {
        action,
        workspaceId,
        ticketId: ticket.id,
        origin: ticket.origin,
        displayRef: ticketDisplayRef(ticket),
        status: ticket.status,
        assignedTechId: ticket.assignedTechId ?? null,
        ...extra,
      }, workspaceId);
    } catch (err) {
      logger.warn(`SSE broadcast failed for ticket ${ticket.id} (non-fatal): ${err.message}`);
    }
  }

  async _audit(ticketId, activityType, actor, details = {}) {
    try {
      const now = new Date();
      const row = await ticketActivityRepository.create({
        ticketId,
        activityType,
        performedBy: actor?.name || actor?.email || 'Ticket Pulse',
        performedAt: now,
        // actorKind (TU-1): human | api | system | workflow — an explicit
        // details.actorKind from the caller wins over the actor heuristic.
        // Personal API keys (4.4.05): the person acted, through their key —
        // actorKind 'personal_key' + `via` so History can say how it arrived.
        details: {
          source: 'ticketpulse_native',
          actorEmail: actor?.email || null,
          actorKind: actor?.via?.kind === 'personal_key' ? 'personal_key' : actorKindOf(actor),
          ...(actor?.via?.kind === 'personal_key' ? { via: { kind: 'personal_key', keyId: actor.via.keyId ?? null, keyName: actor.via.keyName ?? null } } : {}),
          ...details,
        },
      });
      // Every audited action is real activity — keep the honest timestamp fresh.
      await prisma.ticket.update({
        where: { id: ticketId },
        data: { lastRealActivityAt: now },
      }).catch(() => {});
      // The row id anchors the fields_updated dedupe stamp (TU-5).
      return row || null;
    } catch (err) {
      logger.warn(`Ticket audit write failed for ticket ${ticketId} (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * ONE choke point for the `ticket.fields_updated` workflow event (MEGA 09-01
   * Phase TU, TU-5). Every "real update" — a human in TP, the public API
   * (incl. Power Apps), an API resubmission, the workflow update_ticket node,
   * a standalone custom-field edit — funnels here; sync, reconcile, mirror,
   * pipeline/AI, noise re-eval and scripts NEVER call it (their writes are
   * echoes, not updates). Status/assignment/notes have their own triggers.
   *
   * Payload (event.extra): actorKind, actorName, actorEmail, source, changedFields,
   * changedCount, reopened, changes{field:{from,to,label,fromLabel,toLabel}},
   * changesList, changesTableHtml, changesText, auditRowId, workflowId?
   * Dedupe stamp `fields:<ticketId>:<auditRowId>` keeps retries idempotent.
   */
  /**
   * Auto-help integration W1: `ticket.intake_settled` with source 'manual'
   * when the category was set by a person / the API / a workflow and no
   * pipeline run is open for the ticket (an open run settles it itself).
   */
  async _emitManualIntakeSettled(ticketId, stamp, actorKind = 'human') {
    const { default: assignmentRepository } = await import('./assignmentRepository.js');
    const open = await assignmentRepository.getOpenPipelineRun(ticketId);
    if (open) return { skipped: 'pipeline_run_open', runId: open.id };
    const row = await prisma.ticket.findUnique({
      where: { id: ticketId },
      select: {
        workspaceId: true,
        internalCategoryId: true,
        internalSubcategoryId: true,
        internalCategory: { select: { name: true } },
        internalSubcategory: { select: { name: true } },
      },
    });
    if (!row?.internalCategoryId) return { skipped: 'no_category' };
    const settleStamp = `manual:${stamp}`;
    const extra = {
      category: row.internalCategory?.name || null,
      subcategory: row.internalSubcategory?.name || null,
      categoryId: row.internalCategoryId,
      subcategoryId: row.internalSubcategoryId ?? null,
      decision: null,
      nonActionable: false,
      noiseVeto: false,
      afterHours: false,
      provisional: false,
      fullRunPending: false,
      source: 'manual',
      by: actorKind,
      stamp: settleStamp,
    };
    // Durable first, in this code path: a marker row + the Auto-help job
    // (retried); the catch-up sweep re-queues from the marker if the job
    // never landed. Then the workflow event (enqueued: the listener skips it).
    let enqueued = false;
    try {
      const { default: autoHelpIntakeService } = await import('./autoHelpIntakeService.js');
      const job = await autoHelpIntakeService.onManualSettle(ticketId, row.workspaceId, extra);
      enqueued = Boolean(job?.id || job?.duplicate || job?.skipped);
    } catch (err) {
      logger.warn(`Auto-help manual settle not queued for ticket ${ticketId} (the catch-up sweep retries): ${err.message}`);
    }
    await ticketLifecycleNotificationService.emitTicketEvent?.('ticket.intake_settled', ticketId, {
      source: 'ticketpulse_native',
      dedupeStamp: `intake_settled:${ticketId}:${settleStamp}`,
      extra: { ...extra, enqueued },
    });
    return { emitted: true, enqueued };
  }

  async _emitFieldsUpdated({
    ticket, changes, actor = null, source = null, auditRowId = null, reopened = false,
    workflowId = null, actorKind = null, actorName = null,
  } = {}) {
    try {
      if (!ticket?.id) return null;
      const changedKeys = Object.keys(changes || {});
      if (changedKeys.length === 0) return null;
      const extra = await buildFieldsUpdatedExtra({
        ticket, changes, actor, actorKind, actorName, source, auditRowId, reopened, workflowId,
      });
      if (!extra.changedCount) return null;
      const stamp = `fields:${ticket.id}:${auditRowId || `${Date.now()}:${extra.changedFields.join(',')}`}`;
      // Fire-and-forget like the note/reply events: the engine may run whole
      // workflows (LLM steps, FS write-backs) — a PATCH must not wait on that.
      const dispatch = ticketLifecycleNotificationService.emitTicketEvent?.('ticket.fields_updated', ticket.id, {
        source: 'ticketpulse_native',
        dedupeStamp: stamp,
        extra,
      });
      Promise.resolve(dispatch).catch((err) => {
        logger.warn(`ticket.fields_updated workflow dispatch failed for ticket ${ticket.id} (non-fatal): ${err.message}`);
      });
      // QA 09-23 #1: a person (or the API / a workflow) set the category —
      // the same ticket.categorized the AI pipeline fires.
      const categoryKey = changedKeys.find((k) => k === 'internalCategoryId' || k === 'category' || k === 'internalCategory');
      if (categoryKey) {
        Promise.resolve(ticketLifecycleNotificationService.emitTicketEvent?.('ticket.categorized', ticket.id, {
          source: 'ticketpulse_native',
          dedupeStamp: `categorized:${ticket.id}:${stamp}`,
          extra: { first: !changes[categoryKey]?.from, by: extra.actorKind || 'human', changes: changes[categoryKey] },
        })).catch(() => {});
        // Auto-help integration W1: with no pipeline run open, a person / the
        // API / a workflow setting the category settles the intake (source
        // 'manual'). With a run open, that run settles it when it finishes.
        this._emitManualIntakeSettled(ticket.id, stamp, extra.actorKind || 'human').catch((err) => {
          logger.warn(`ticket.intake_settled (manual) not emitted for ticket ${ticket.id}: ${err.message}`);
        });
      }
      return { dispatched: true, dedupeStamp: stamp, changedFields: extra.changedFields };
    } catch (err) {
      logger.warn(`ticket.fields_updated dispatch failed for ticket ${ticket?.id} (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * Soft-delete a TP-born ticket (status → 'Deleted'). TP-owned only — FS-born
   * tickets are managed in FreshService. Keeps the row (audit/analytics/history)
   * but drops it from active views. Cancels any queued AI runs.
   */
  async deleteTicket(ticketId, workspaceId, actor, { fromFreshService = false } = {}) {
    const ticket = await this._requireNativeTicket(ticketId, workspaceId);
    if (String(ticket.status) === 'Deleted') {
      return { ...ticket, displayRef: ticketDisplayRef(ticket), deleted: true, alreadyDeleted: true };
    }

    const updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: { status: 'Deleted', updatedAt: new Date() },
      include: TICKET_INCLUDE,
    });

    // Cancel queued assignment work — a deleted ticket must not still get picked up.
    await prisma.assignmentPipelineRun.updateMany({
      where: { ticketId: ticket.id, status: 'queued' },
      data: { status: 'skipped_stale' },
    }).catch(() => {});

    await this._audit(ticket.id, 'status_changed', actor, {
      oldStatus: ticket.status,
      newStatus: 'Deleted',
      note: fromFreshService
        ? `Deleted in FreshService by ${String(actor?.name || '').replace(/ \(in FreshService\)$/, '')}`
        : `Ticket deleted by ${actor?.name || actor?.email || 'a user'}`,
      ...(fromFreshService ? { via: 'freshservice' } : {}),
    });
    // Clean up the FreshService fallback mirror copy (best-effort, async) so a
    // ticket deleted in Ticket Pulse doesn't linger open in FreshService.
    // Deleted IN FreshService (latest change wins): the copy is already gone.
    // Adopted from FreshService: the FS id is a tombstone of the OLD FS
    // ticket, never a copy of this one — it is never trashed from here.
    if (ticket.freshserviceTicketId && !fromFreshService && !isAdopted(ticket)) {
      mirrorService.enqueueDelete(workspaceId, ticket.id).catch((err) => {
        logger.warn(`Failed to enqueue FS mirror delete for ticket ${ticket.id}: ${err.message}`);
      });
    }
    await this._settleReviews(updated, actor, { source: fromFreshService ? 'freshservice' : 'ticketpulse_native' });
    this._broadcast(workspaceId, 'deleted', updated);
    logger.info(`TP ticket ${ticketDisplayRef(updated)} (id ${ticket.id}) deleted by ${actor?.email || 'unknown'}`);
    return { ...updated, displayRef: ticketDisplayRef(updated), deleted: true };
  }

  /**
   * Delete an FS-born ticket IN FreshService (2 Oct 2026). FreshService owns
   * the ticket, so the DELETE goes to FreshService first (it lands in FS's
   * trash, restorable there); only once FS confirms (or answers 404 — already
   * gone) is the TP row marked the way sync marks an FS-side deletion:
   * status 'Deleted', queued AI work skipped, pending reviews superseded.
   * An FS failure changes nothing here.
   */
  async deleteFsTicketInFreshService(ticketId, workspaceId, actor) {
    const ticket = await prisma.ticket.findFirst({ where: { id: ticketId, workspaceId }, include: TICKET_INCLUDE });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    if (ticket.origin === TICKET_ORIGIN.TICKETPULSE || !ticket.freshserviceTicketId) {
      throw new ValidationError('This is a Ticket Pulse ticket — use "Delete ticket" instead; it removes the FreshService copy too.');
    }
    if (String(ticket.status) === 'Deleted') {
      return { ...ticket, displayRef: ticketDisplayRef(ticket), deleted: true, alreadyDeleted: true };
    }
    const fsId = Number(ticket.freshserviceTicketId);
    // FreshService switch: Off (imported history) → a local-only delete; the
    // FreshService ticket is never touched (and its id is kept).
    const fsOn = await this._fsBornWritable(ticket, workspaceId, 'writeback');
    if (!fsOn) {
      // A background job never deletes imported history (people and API keys do).
      const { isBackgroundWriter } = await import('./fsAdoptionService.js');
      if (isBackgroundWriter(actor)) return this._importedLeftAsIs(ticket);
    }
    let fsResult = null;
    if (fsOn) {
      const client = await mirrorService.getInteractiveClient(workspaceId);
      if (!client) throw new ValidationError('FreshService is not configured for this workspace');
      try {
        fsResult = await client.deleteTicket(fsId); // 404/405 → { alreadyGone: true }
      } catch (err) {
        if (isFsQueueTimeout(err)) throw new ServiceBusyError(FS_BUSY_MESSAGE);
        const status = getFreshServiceStatus(err);
        const detail = getFreshServiceDetail(err);
        const reason = detail?.description || detail?.message || err?.message || 'no reason given';
        const message = `FreshService refused the delete — ${reason}. Nothing was changed in Ticket Pulse.`;
        if (status && status >= 400 && status < 500) throw new ValidationError(message);
        throw new AppError(message, 502);
      }
    }

    const who = actor?.name || actor?.email || 'a user';
    const note = !fsOn
      ? `Deleted in Ticket Pulse by ${who} (FreshService is off for this workspace; the FreshService ticket was not touched)`
      : fsResult?.alreadyGone
        ? `Deleted from Ticket Pulse by ${who} — it was already gone in FreshService`
        : `Deleted in FreshService from Ticket Pulse by ${who} (moved to FreshService's trash)`;
    const updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: { status: 'Deleted', updatedAt: new Date() },
      include: TICKET_INCLUDE,
    });
    await prisma.assignmentPipelineRun.updateMany({
      where: { ticketId: ticket.id, status: 'queued' },
      data: { status: 'skipped_stale', errorMessage: note },
    }).catch(() => {});
    await prisma.assignmentPipelineRun.updateMany({
      where: { ticketId: ticket.id, status: 'completed', decision: 'pending_review' },
      data: { status: 'superseded', errorMessage: note },
    }).catch(() => {});
    await this._audit(ticket.id, 'status_changed', actor, {
      oldStatus: ticket.status,
      newStatus: 'Deleted',
      note,
      ...(fsOn ? { deletedInFreshService: true } : { deletedLocallyOnly: true, skipped: 'freshservice_off' }),
      freshserviceTicketId: fsId,
    });
    this._broadcast(workspaceId, 'deleted', updated);
    logger.info(fsOn
      ? `FS #${fsId} (ticket ${ticket.id}) deleted in FreshService from Ticket Pulse by ${actor?.email || 'unknown'}${fsResult?.alreadyGone ? ' (already gone in FS)' : ''}`
      : `Imported FS #${fsId} (ticket ${ticket.id}) deleted in Ticket Pulse only (FreshService off) by ${actor?.email || 'unknown'}`);
    return {
      ...updated, displayRef: ticketDisplayRef(updated), deleted: true, alreadyGone: Boolean(fsResult?.alreadyGone),
      ...(fsOn ? {} : { skipped: 'freshservice_off' }),
    };
  }

  /**
   * 2 Oct 2026: an FS-born ticket that FreshService already reports as
   * deleted (or spam) — seen when someone opened it in Ticket Pulse — is
   * marked here straight away instead of waiting for the hourly
   * reconciliation (which only rechecks each open ticket once an hour).
   * Same marking as a sync-observed FS deletion. Never throws.
   */
  async markGoneInFreshService(ticketId, workspaceId, { spam = false, via = 'ticket_open' } = {}) {
    try {
      const ticket = await prisma.ticket.findFirst({ where: { id: ticketId, workspaceId }, include: TICKET_INCLUDE });
      if (!ticket || ticket.origin === 'ticketpulse') return null;
      const newStatus = spam ? 'Spam' : 'Deleted';
      if (['Deleted', 'Spam'].includes(String(ticket.status))) return null;
      const note = spam
        ? 'Marked as spam in FreshService (seen when the ticket was opened in Ticket Pulse)'
        : 'Deleted in FreshService (seen when the ticket was opened in Ticket Pulse)';
      const updated = await prisma.ticket.update({
        where: { id: ticket.id },
        data: { status: newStatus, lastReconciledAt: new Date() },
        include: TICKET_INCLUDE,
      });
      await prisma.assignmentPipelineRun.updateMany({
        where: { ticketId: ticket.id, status: 'queued' },
        data: { status: 'skipped_stale', errorMessage: note },
      }).catch(() => {});
      await prisma.assignmentPipelineRun.updateMany({
        where: { ticketId: ticket.id, status: 'completed', decision: 'pending_review' },
        data: { status: 'superseded', errorMessage: note },
      }).catch(() => {});
      await this._audit(ticket.id, 'status_changed', { name: 'FreshService' }, {
        oldStatus: ticket.status, newStatus, note, seenVia: via,
      });
      this._broadcast(workspaceId, 'deleted', updated);
      logger.info(`FS #${ticket.freshserviceTicketId} (ticket ${ticket.id}) is ${newStatus.toLowerCase()} in FreshService — marked on open`);
      return updated;
    } catch (err) {
      logger.warn(`Marking ticket ${ticketId} gone in FreshService failed (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * Bulk delete for a mixed selection (2 Oct 2026). TP-born → deleteTicket
   * (needs native ticketing, like the single route); FS-born →
   * deleteFsTicketInFreshService. Strictly one at a time — FreshService's API
   * budget is account-wide — and a failure is recorded, never fatal: the rest
   * still run. Returns [{ id, ref, origin, ok, error? }] in the order given.
   */
  async bulkDeleteTickets(ids, workspaceId, actor) {
    const rows = await prisma.ticket.findMany({
      where: { id: { in: ids }, workspaceId },
      select: { id: true, origin: true, nativeNumber: true, freshserviceTicketId: true },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    let nativeOn = null;
    const results = [];
    for (const id of ids) {
      const row = byId.get(id);
      if (!row) {
        results.push({ id, ref: `#${id}`, origin: null, ok: false, error: 'Ticket not found in this workspace' });
        continue;
      }
      const ref = ticketDisplayRef(row);
      const origin = row.origin;
      try {
        let r;
        if (origin === TICKET_ORIGIN.TICKETPULSE) {
          if (nativeOn === null) {
            const ws = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { nativeTicketingEnabled: true } });
            nativeOn = Boolean(ws?.nativeTicketingEnabled);
          }
          if (!nativeOn) throw new ValidationError('Native ticketing is not enabled for this workspace');
          r = await this.deleteTicket(id, workspaceId, actor);
        } else {
          r = await this.deleteFsTicketInFreshService(id, workspaceId, actor);
        }
        results.push({ id, ref, origin, ok: true, ...(r?.alreadyDeleted ? { alreadyDeleted: true } : {}), ...(r?.alreadyGone ? { alreadyGone: true } : {}) });
      } catch (err) {
        results.push({ id, ref, origin, ok: false, error: err?.message || 'Delete failed' });
      }
    }
    return results;
  }

  async _notifyLifecycle(existingTicket, upsertedTicket, { allow = true, suppressRequesterAck = false, suppressRequesterMail = false, handBackAlertTo = null, actorKind = null, actor = null } = {}) {
    await ticketLifecycleNotificationService.emitTicketLifecycleNotifications({
      existingTicket,
      upsertedTicket,
      source: 'ticketpulse_native',
      allowNotificationWorkflows: allow,
      // suppressRequesterAck (mail-in agent-Cc intake): ticket.created still
      // fires for the team, but the engine drops the requester recipient.
      ...(suppressRequesterAck ? { suppressRequesterAck: true } : {}),
      // suppressRequesterMail (hand-back give-back, 8 Dec 2026): every event of
      // this write still fires (webhooks, Teams, SSE, history, workflows), but
      // the workflows send nothing to the requester side.
      ...(suppressRequesterMail ? { suppressRequesterMail: true } : {}),
      // The agent a hand-back went back to gets the hand-back alert, not a second generic Teams card.
      ...(handBackAlertTo ? { handBackAlertTo } : {}),
      ...(actorKind ? { actorKind } : {}),
      ...(actor ? { actor: { name: actor.name || null, email: actor.email || null, technicianId: actor.technicianId ?? null } } : {}),
      // Personal API keys (4.4.05): the status webhook says the person resolved through their key.
      ...(actor?.via?.kind === 'personal_key' ? { resolvedVia: 'personal_key' } : {}),
    }).catch((err) => {
      logger.warn('Native ticket lifecycle notification dispatch failed (non-fatal)', {
        ticketId: upsertedTicket.id,
        error: err.message,
      });
    });
  }

  async _validateTaxonomy(workspaceId, internalCategoryId, internalSubcategoryId) {
    if (!internalCategoryId && internalSubcategoryId) {
      throw new ValidationError('A subcategory requires its parent category');
    }
    if (!internalCategoryId) return;
    const category = await prisma.competencyCategory.findFirst({
      where: { id: internalCategoryId, workspaceId, parentId: null, isActive: true },
    });
    if (!category) throw new ValidationError('Unknown category for this workspace');
    if (internalSubcategoryId) {
      const sub = await prisma.competencyCategory.findFirst({
        where: { id: internalSubcategoryId, workspaceId, parentId: internalCategoryId, isActive: true },
      });
      if (!sub) throw new ValidationError('Subcategory does not belong to the selected category');
    }
  }

  async _validateGroup(workspaceId, groupId) {
    if (groupId === null || groupId === undefined) return null;
    const fsGroupId = BigInt(groupId);
    const group = await prisma.group.findFirst({
      where: { workspaceId, freshserviceId: fsGroupId },
      select: { id: true, name: true, isActive: true },
    });
    if (!group) throw new ValidationError('Unknown group for this workspace');
    return fsGroupId;
  }

  /**
   * Validate an internal (TP-native) group reference. Returns the group's Int id
   * (or null). Internal groups are TP-owned and never mirrored to FreshService.
   */
  async _validateInternalGroup(workspaceId, internalGroupId) {
    if (internalGroupId === null || internalGroupId === undefined) return null;
    const group = await prisma.group.findFirst({
      where: { id: internalGroupId, workspaceId, origin: 'local' },
      select: { id: true, isActive: true },
    });
    if (!group) throw new ValidationError('Unknown internal group for this workspace');
    return group.id;
  }

  /**
   * The person a ticket may be assigned to, or a ValidationError.
   *   allowAssignableOnly — a person picking in the app may choose an
   *     assignable-only person (see below).
   *   assignableOnlyFact — the assignment already happened elsewhere (the
   *     FreshService mirror echo) or restores/copies an existing owner: it is
   *     a fact, never a fresh pick, so it is never refused by the hand-over
   *     gate. Implies allowAssignableOnly.
   *   currentAssigneeId — the ticket's assignee now: re-saving the same
   *     person is not a fresh pick either.
   */
  async _validateTechnician(workspaceId, technicianId, { allowAssignableOnly = false, assignableOnlyFact = false, currentAssigneeId = null } = {}) {
    const tech = await prisma.technician.findFirst({
      where: { id: technicianId, workspaceId, isActive: true },
      select: { id: true, name: true, freshserviceId: true, origin: true },
    });
    if (tech) return tech;
    // Assignable-only people (QA 09-25 item 6): another team's members who may
    // own tickets here but stay out of the dashboard, analytics and AI lists.
    // Only a person picking in the app may choose them (review N1): workflow
    // nodes, macros, API v1 and the pipeline stay on the active team.
    if (!allowAssignableOnly && !assignableOnlyFact) throw new ValidationError('Technician not found in this workspace');
    const assignableOnly = await Promise.resolve()
      .then(() => prisma.technician.findFirst({
        where: { id: technicianId, workspaceId, assignableOnly: true },
        select: { id: true, name: true, freshserviceId: true, origin: true },
      }))
      .catch(() => null);
    if (!assignableOnly) throw new ValidationError('Technician not found in this workspace');
    // QA 11-30 #5a: once the workspace offers "Hand over to <team>" in the
    // assignee pickers, that team's work goes through the hand-over, not a
    // fresh pick of one of its people. Facts (FreshService echo, restores) and
    // the person already on the ticket are never refused.
    const alreadyAssignee = currentAssigneeId !== null && currentAssigneeId !== undefined
      && Number(currentAssigneeId) === Number(technicianId);
    if (!assignableOnlyFact && !alreadyAssignee) {
      const team = await this._handoverPickerTeam(workspaceId);
      if (team) {
        throw new ValidationError(`${assignableOnly.name || 'This person'}'s team now takes work through “Hand over to ${team.label}”.`);
      }
    }
    return { ...assignableOnly, assignableOnly: true };
  }

  /**
   * The team shown as "Hand over to <team>" in the assignee pickers, under
   * exactly the conditions the pickers use (frontend utils/handOver.js
   * handOverHidesOtherTeams): an enabled team-forward row with an address,
   * hand-over and "show in assignee list" on, AND native ticketing on for the
   * workspace, AND a forward lane (getMeta's forwardAvailable). The first by
   * name when there are several; null when no such row shows (or unreadable),
   * so a pick is never refused while the pickers still list the people.
   */
  async _handoverPickerTeam(workspaceId) {
    try {
      const { default: teamForwardService } = await import('./teamForwardService.js');
      const rows = await teamForwardService.list(workspaceId);
      const team = (rows || []).find((r) => r.enabled !== false && r.email && r.handoverEnabled === true && r.showInAssignee === true) || null;
      if (!team) return null;
      const workspace = await Promise.resolve()
        .then(() => prisma.workspace.findUnique({ where: { id: Number(workspaceId) }, select: { nativeTicketingEnabled: true } }))
        .catch(() => null);
      if (workspace?.nativeTicketingEnabled !== true) return null;
      if (!(await this._forwardAvailable(workspaceId))) return null;
      return team;
    } catch (err) {
      logger.warn(`Hand-over picker check skipped for workspace ${workspaceId} (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * Can a forward (and so a hand-over) leave this workspace? A send-capable
   * Graph mailbox, else SendGrid from the workspace's ingest address. Only
   * when NEITHER exists does the composer warn up front (16 Sep 2026,
   * Project Accounting). A failed check says yes, as getMeta always has.
   */
  async _forwardAvailable(workspaceId) {
    try {
      const [outbound, { default: graphMailClient }, { default: settingsRepository }] = await Promise.all([
        pickOutboundMailbox(workspaceId),
        import('../integrations/graphMailClient.js'),
        import('./settingsRepository.js'),
      ]);
      const graphOk = Boolean(outbound) && typeof graphMailClient?.isConfigured === 'function' && graphMailClient.isConfigured();
      let sendgridOk = false;
      try {
        const cfg = await settingsRepository.getSendGridConfig();
        sendgridOk = Boolean(cfg?.apiKey || cfg?.sendgridApiKey || cfg?.key || cfg?.smtpHost);
      } catch { sendgridOk = false; }
      return graphOk || sendgridOk;
    } catch (err) {
      logger.debug?.(`forwardAvailable check skipped: ${err.message}`);
      return true;
    }
  }

  /**
   * Resolve (or create) the requester for a native ticket. TP-native requesters
   * have freshserviceId = null; the mirror backfills it once FS knows them.
   * Entra enrichment is best-effort and never blocks creation.
   */
  async resolveRequester(workspaceId, { requesterId, requesterEmail, requesterName }) {
    if (requesterId) {
      const existing = await prisma.requester.findUnique({ where: { id: requesterId } });
      if (!existing) throw new ValidationError('Unknown requester');
      return existing;
    }

    const email = requesterEmail.trim().toLowerCase();
    const byEmail = await requesterRepository.findByEmail(email);
    if (byEmail) return byEmail;

    // ContinuIT office requesters (8 Oct 2026): a plus-address whose BASE is an
    // unattended integration requester (continuit+bri@ → continuit@) is that
    // integration's sub-identity, e.g. "Brisbane Office". It is not a mailbox,
    // so the Entra check below would refuse it — create it unattended instead,
    // named from requesterName, its office taken from the name.
    const plus = email.match(/^([^@+]+)[+]([^@]{1,40})@(.+)$/);
    if (plus) {
      const base = await requesterRepository.findByEmail(`${plus[1]}@${plus[3]}`);
      if (base?.unattended === true) {
        const name = requesterName?.trim() || `${base.name} ${plus[2].toUpperCase()}`;
        const office = name.replace(/[ ]+Office$/i, '').trim() || null;
        logger.info(`Requester ${email}: created unattended as a sub-identity of ${base.email} ("${name}")`);
        return prisma.requester.create({
          data: { email, name, isActive: true, unattended: true, entraOfficeLocation: office, entraCity: office },
        });
      }
    }

    // QA 09-09: creating a requester for an INTERNAL address nobody owns is
    // how a typo becomes permanent. A QA run of the Power Apps integration
    // posted susan.xu@bgcengineering.ca (a guess; her login is sxu@) through
    // POST /api/v1/tickets — Graph 404'd, the 404 was swallowed, the row was
    // created anyway, and from then on it shadowed the real Susan Xu in every
    // requester picker.
    //
    // So: on a domain this workspace calls internal, the address has to
    // actually exist before we mint a person for it. External addresses are
    // untouched — an unknown external requester is normal and expected.
    const domain = email.split('@')[1] || '';
    const internalDomains = await this._internalDomains(workspaceId);
    const isInternal = internalDomains.includes(domain);

    let entra = null;
    let entraMissing = false;
    if (isInternal) {
      const { default: azureAdService } = await import('./azureAdService.js');
      const resolved = await azureAdService.resolveAddress(email);

      if (resolved.status === 'absent') {
        // Try to name the person they probably meant, so the error is
        // actionable rather than just a refusal.
        let hint = '';
        try {
          const local = email.split('@')[0].replace(/[._-]+/g, ' ').trim();
          const candidates = await azureAdService.searchUsers(local, 3);
          const suggestion = (candidates || []).find((c) => c.mail);
          if (suggestion) hint = ` Did you mean ${suggestion.mail} (${suggestion.displayName})?`;
        } catch { /* a hint is a nicety; never let it change the outcome */ }
        throw new ValidationError(
          `${email} is not a mailbox in this organisation, so no requester was created.${hint}`
          + ' Use their real address, or pick them from the requester list.',
        );
      }

      // 'unavailable' must NOT be treated as absent: a Graph outage would
      // otherwise stop every integration from filing tickets.
      if (resolved.status === 'unavailable') {
        logger.warn(`Entra unreachable while resolving ${email}; creating the requester unverified`);
      } else {
        entra = {
          displayName: resolved.displayName,
          jobTitle: resolved.jobTitle,
          department: resolved.department,
        };
      }
    } else {
      try {
        const { default: azureAdService } = await import('./azureAdService.js');
        entra = await azureAdService.getUserProfile(email);
        if (!entra) entraMissing = true;
      } catch (err) {
        logger.debug(`Entra enrichment unavailable for ${email}: ${err.message}`);
      }
    }

    return requesterRepository.createNative({
      email,
      name: requesterName?.trim() || entra?.displayName || email.split('@')[0],
      department: entra?.department || null,
      jobTitle: entra?.jobTitle || null,
      entraProfile: entra,
      entraMissing,
    });
  }

  /** Domains this workspace treats as its own. Empty list = no internal check. */
  async _internalDomains(workspaceId) {
    try {
      const ws = await prisma.workspace.findUnique({
        where: { id: workspaceId },
        select: { internalDomains: true },
      });
      return (ws?.internalDomains || []).map((d) => String(d).trim().toLowerCase()).filter(Boolean);
    } catch (err) {
      logger.warn(`Could not read internal domains for ws ${workspaceId}: ${err.message}`);
      return [];
    }
  }

  // ------------------------------------------------------------------ reads

  /**
   * Build the prisma `where` for a queue query. Shared by listTickets, the CSV
   * export, and bulk-by-query so "everything matching this filter" always
   * resolves to exactly what the list shows.
   */
  /**
   * Facet counts for the rail, scoped to the list's own filters (QA 09-18 #2).
   * Only `source` for now; each facet drops its own dimension from the WHERE
   * so an already-ticked value still shows its siblings' counts. Best effort:
   * a failure yields null and the rail falls back to the workspace-wide meta.
   */
  async _listFacets(workspaceId, query = {}) {
    const wanted = String(query.facets || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (!['source', 'parked', 'status', 'priority'].some((k) => wanted.includes(k))) return null;
    // Perf Phase 1: 15 s per (workspace, query) — paging/sorting excluded from the key.
    // Off under tests unless a test sets listFacetsTtlMs (same posture as queue stats).
    const ttl = this.listFacetsTtlMs ?? (process.env.NODE_ENV === 'test' ? 0 : LIST_FACETS_TTL_MS);
    const cacheKey = listFacetsKey(workspaceId, query);
    // ?fresh=1 (review fix): the page just changed a ticket — skip the cached
    // counts for this read (the fresh result replaces them). Facets only.
    const fresh = String(query.fresh || '') === '1';
    const cached = ttl && !fresh ? listFacetsCache.get(cacheKey) : null;
    if (cached && Date.now() - cached.at < ttl) return cached.value;
    // Perf Phase 1: the four facet groups used to run one after another (up
    // to four round trips after the list); they are independent, so they run
    // together now.
    const groups = [];
    if (wanted.includes('source')) {
      groups.push((async () => {
        const rest = { ...query };
        delete rest.source;
        delete rest.facets;
        const where = await this.buildListWhere(workspaceId, rest);
        const rows = await prisma.ticket.groupBy({
          by: ['source'],
          where: { ...where, source: { not: null } },
          _count: { _all: true },
        });
        return { sources: rows.map((r) => ({ value: r.source, count: r._count._all })) };
      })());
    }
    // Parked facet: counts per park kind + not parked, the view's other
    // filters applied (its own dimension dropped, like Source).
    if (wanted.includes('parked')) {
      groups.push((async () => {
        const rest = { ...query };
        delete rest.parked;
        delete rest.facets;
        const where = await this.buildListWhere(workspaceId, rest);
        if (where.parkedUntil === null) delete where.parkedUntil;
        const [kinds, none, waking7] = await Promise.all([
          prisma.ticket.groupBy({ by: ['parkKind'], where: { ...where, parkedUntil: { not: null } }, _count: { _all: true } }),
          prisma.ticket.count({ where: { ...where, parkedUntil: null } }),
          prisma.ticket.count({ where: { ...where, parkedUntil: { not: null, lte: new Date(Date.now() + 7 * 86400e3) } } }),
        ]);
        const byKind = Object.fromEntries(kinds.map((r) => [r.parkKind, r._count._all]));
        return {
          parked: {
            any: kinds.reduce((n, r) => n + r._count._all, 0),
            none,
            until_date: byKind.until_date || 0,
            waiting_on: byKind.waiting_on || 0,
            eta: byKind.eta || 0,
            auto_help: byKind.auto_help || 0,
            waking7,
          },
        };
      })());
    }
    // Status facet (1 Oct 2026, QA: "how many I have open, pending…"):
    // per-status counts of NOT-parked tickets + the parked count, the
    // view's other filters applied and its own status pick dropped.
    if (wanted.includes('status')) {
      groups.push((async () => {
        const rest = { ...query };
        delete rest.status;
        delete rest.facets;
        if (rest.segment) delete rest.segment; // the rail's checkboxes replace a segment
        const where = await this.buildListWhere(workspaceId, rest);
        const parkedScope = where.parkedUntil;
        delete where.parkedUntil;
        const [rows, parked] = await Promise.all([
          parkedScope && parkedScope.not === null
            ? Promise.resolve([])
            : prisma.ticket.groupBy({ by: ['status'], where: { ...where, parkedUntil: null }, _count: { _all: true } }),
          parkedScope === null
            ? Promise.resolve(0)
            : prisma.ticket.count({ where: { ...where, parkedUntil: { not: null } } }),
        ]);
        return { statuses: rows.map((r) => ({ value: r.status, count: r._count._all })), statusParked: parked };
      })());
    }
    if (wanted.includes('priority')) {
      groups.push((async () => {
        const rest = { ...query };
        delete rest.priority;
        delete rest.facets;
        const where = await this.buildListWhere(workspaceId, rest);
        const rows = await prisma.ticket.groupBy({ by: ['priority'], where, _count: { _all: true } });
        return { priorities: rows.map((r) => ({ value: r.priority, count: r._count._all })) };
      })());
    }
    try {
      const out = Object.assign({}, ...(await Promise.all(groups)));
      if (ttl) {
        listFacetsCache.delete(cacheKey); // re-insert so the oldest-first eviction stays true
        if (listFacetsCache.size >= LIST_FACETS_MAX_ENTRIES) {
          // Oldest first (Map keeps insertion order).
          listFacetsCache.delete(listFacetsCache.keys().next().value);
        }
        listFacetsCache.set(cacheKey, { value: out, at: Date.now() });
      }
      return out;
    } catch (err) {
      logger.warn(`list facets failed (non-fatal): ${err.message}`);
      return null;
    }
  }

  async buildListWhere(workspaceId, query = {}, internal = {}) {
    const where = { workspaceId };
    // QA 11-09 #5: a bare ticket number typed into the in-app search finds that
    // ticket whatever the list hides by default: noise, a grouped copy closed
    // into another ticket (is_noise), Deleted/Spam, or the date window. Filters
    // the person picked (status, assignee, a segment…) still apply. Only the
    // web list and header search opt in (`exactRefAnyState: true`, a boolean
    // a query string can never carry); the public API keeps its meaning.
    const refClauses = query.exactRefAnyState === true ? ticketRefClauses(query.q) : [];
    const refOr = refClauses.length ? { OR: refClauses } : null;

    const asList = (v) => (Array.isArray(v) ? v : String(v ?? '').split(',')).map((s) => String(s).trim()).filter(Boolean);
    // Status filter (1 Oct 2026): "parked" is its own option. A parked ticket
    // keeps its Pending status (FreshService sees Pending), so picking real
    // statuses means "those statuses, not parked"; "parked" adds parked
    // tickets whatever their status. Only the Tickets page opts in
    // (parkedSplit=1 or the token); the public API / exports keep the old
    // meaning, where Pending includes parked tickets.
    if (query.status) {
      const list = asList(query.status);
      const wantsParked = list.some((s) => s.toLowerCase() === 'parked');
      const real = list.filter((s) => s.toLowerCase() !== 'parked');
      const split = wantsParked || String(query.parkedSplit || '') === '1';
      if (!split) {
        where.status = { in: real };
      } else if (!wantsParked) {
        where.status = { in: real };
        where.parkedUntil = null;
      } else if (real.length) {
        where.AND = [...(where.AND || []), { OR: [{ status: { in: real }, parkedUntil: null }, { parkedUntil: { not: null } }] }];
      } else {
        where.parkedUntil = { not: null };
      }
    }
    // The explicit status pick, kept so a segment below narrows to it instead
    // of replacing it (QA 10-27 #4: a board column asks for its own statuses
    // inside the "Unassigned" / "Open" / … segment).
    const statusPick = query.status && Array.isArray(where.status?.in) ? where.status.in : null;
    // Parked filter (plans/PARKED_BUILD_PLAN.md): ?parked=any|none|until_date|waiting_on|eta|waking7
    if (query.parked) {
      const p = String(query.parked);
      if (p === 'any') where.parkedUntil = { not: null };
      else if (p === 'none') where.parkedUntil = null;
      else if (p === 'waking7') where.parkedUntil = { not: null, lte: new Date(Date.now() + 7 * 86400e3) };
      else if (['until_date', 'waiting_on', 'eta', 'auto_help'].includes(p)) where.parkKind = p;
    }
    // "Auto-help waiting" view (plans/AUTO_HELP_PLAN.md): ?parkKind=auto_help —
    // tickets with an ACTIVE park of that kind (system kinds included).
    if (query.parkKind && ['until_date', 'waiting_on', 'eta', 'auto_help'].includes(String(query.parkKind))) {
      where.parkKind = String(query.parkKind);
      where.parkedUntil = { not: null };
    }
    if (query.priority) where.priority = { in: asList(query.priority).map(Number).filter(Number.isFinite) };
    if (query.origin) where.origin = String(query.origin);
    // Re-opened (QA 09-25 #1): ?reopened=1 — tickets that came back from
    // Resolved/Closed and stuck (ticketReopenService). Scoped to Open/Pending
    // bases unless the caller picked statuses itself.
    // QA 09-28 #3: only tickets STILL waiting after the reopen — no public
    // agent reply since reopenedAt — so the view agrees with the "Re-opened"
    // State chip (deriveQueueState). The list total / count pill ride on this
    // same where, so they agree too.
    if (['1', 'true', 'yes'].includes(String(query.reopened ?? '').toLowerCase())) {
      where.reopenedAt = { not: null };
      if (!query.status || !where.status?.in) where.status = { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) };
      const waitingIds = await this._reopenedWaitingTicketIds(workspaceId, where.status.in);
      if (waitingIds) where.AND = [...(where.AND || []), { id: { in: waitingIds.length ? waitingIds : [-1] } }];
    }
    // Verified solutions (QA 09-22 #6): the "Verified solutions" view.
    if (String(query.solution || '') === 'verified') where.solutionVerifiedAt = { not: null };
    // Requester filter: one id or several (QA 10-27 #5, the rail's Requester
    // section sends a comma list).
    if (query.requesterId) {
      const ids = [...new Set(asList(query.requesterId).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
      if (ids.length === 1) where.requesterId = ids[0];
      else if (ids.length > 1) where.requesterId = { in: ids };
    }
    if (query.type) {
      // Multi-select over the workspace's type names, plus the literal 'none'
      // for type-less tickets (FS leaves type optional).
      const values = asList(query.type);
      const names = values.filter((v) => v.toLowerCase() !== 'none');
      const wantsNone = values.some((v) => v.toLowerCase() === 'none');
      if (wantsNone && names.length) {
        where.AND = [...(where.AND || []), { OR: [{ ticketType: null }, { ticketType: { in: names } }] }];
      } else if (wantsNone) {
        where.ticketType = null;
      } else {
        where.ticketType = { in: names };
      }
    }
    if (query.internalCategoryId) {
      const ids = asList(query.internalCategoryId).map(Number).filter(Number.isFinite);
      if (ids.length) where.internalCategoryId = { in: ids };
    }
    if (query.internalSubcategoryId) {
      const ids = asList(query.internalSubcategoryId).map(Number).filter(Number.isFinite);
      if (ids.length) where.internalSubcategoryId = { in: ids };
    }
    // An API client's read limit (Simorgh IT read-search): never from the
    // query string, only set by apiV1 from the credential. Spelled with
    // explicit nulls, because NOT IN drops uncategorised tickets in SQL.
    if (Array.isArray(query.excludeCategoryIds) && query.excludeCategoryIds.length) {
      const ids = query.excludeCategoryIds.map(Number).filter(Number.isInteger);
      where.AND = [...(where.AND || []),
        { OR: [{ internalCategoryId: null }, { internalCategoryId: { notIn: ids } }] },
        { OR: [{ internalSubcategoryId: null }, { internalSubcategoryId: { notIn: ids } }] }];
    }
    if (query.groupId) {
      const ids = asList(query.groupId).filter((s) => /^\d+$/.test(s)).map(BigInt);
      if (ids.length) where.groupId = { in: ids };
    }
    if (query.source) {
      const codes = asList(query.source).map(Number).filter(Number.isFinite);
      if (codes.length) where.source = { in: codes };
    }
    // Batch read by id (ContinuIT C2): `ids` = array of ticket ids, ≤ 200.
    if (Array.isArray(query.ids)) {
      const ids = query.ids.map(Number).filter(Number.isInteger).slice(0, 200);
      where.id = { in: ids.length ? ids : [-1] };
    }
    // Reconciliation filters (Simorgh E2): find by the caller's own key, by a
    // key prefix ("everything of mine"), by last change, and by tag name.
    // Tickets linked to one record in another system (Sentinel integration):
    // ?reference=sentinel:<incidentId>.
    if (query.reference) {
      const raw = String(query.reference).trim();
      const cut = raw.indexOf(':');
      if (cut > 0) where.externalRefs = { some: { system: raw.slice(0, cut).toLowerCase(), externalId: raw.slice(cut + 1) } };
    }
    if (query.externalRef) {
      where.externalRef = String(query.externalRef).trim();
    } else if (query.externalRefPrefix) {
      where.externalRef = { startsWith: String(query.externalRefPrefix).trim() };
    }
    if (query.updatedFrom || query.updatedTo) {
      const from = query.updatedFrom ? new Date(query.updatedFrom) : null;
      const to = query.updatedTo ? new Date(query.updatedTo) : null;
      where.updatedAt = {
        ...(from && !Number.isNaN(from.getTime()) ? { gte: from } : {}),
        ...(to && !Number.isNaN(to.getTime()) ? { lte: to } : {}),
      };
      if (Object.keys(where.updatedAt).length === 0) delete where.updatedAt;
    }
    if (query.tag) {
      const names = asList(query.tag).map((s) => String(s).trim()).filter(Boolean);
      if (names.length) where.tagLinks = { some: { tag: { name: { in: names } } } };
    }
    if (query.assignedTechId) {
      // Multi-select: technician ids and/or the literal 'unassigned'.
      const values = asList(query.assignedTechId);
      const ids = values.filter((v) => /^\d+$/.test(v)).map(Number);
      const wantsUnassigned = values.includes('unassigned');
      if (wantsUnassigned && ids.length) {
        where.AND = [...(where.AND || []), { OR: [{ assignedTechId: null }, { assignedTechId: { in: ids } }] }];
      } else if (wantsUnassigned) {
        where.assignedTechId = null;
      } else if (ids.length) {
        where.assignedTechId = ids.length === 1 ? ids[0] : { in: ids };
      }
    }
    // QA 11-30 #3: date-only bounds are whole days on the workspace clock
    // (Pacific by default), DST-safe; full date-times are used as given.
    const dateOnlyBounds = [query.createdFrom, query.createdTo, query.resolvedFrom, query.resolvedTo].some((v) => v && isDateOnly(v));
    const boundsTimezone = dateOnlyBounds ? await workspaceTimezone(workspaceId) : 'America/Vancouver';
    if (query.createdFrom || query.createdTo) {
      const range = parseDateRange(query.createdFrom, query.createdTo, boundsTimezone);
      if (range) where.createdAt = range;
    }
    // Resolved date (5 Nov 2026, daily brief links): ?resolvedFrom / ?resolvedTo
    // — "resolved in the last 7 days". Same parsing as the created range.
    const resolvedRange = parseDateRange(query.resolvedFrom, query.resolvedTo, boundsTimezone);
    if (resolvedRange) where.resolvedAt = resolvedRange;
    // Date window (QA 10-16 #7): ?createdWithin=7d|30d|90d hides FINISHED
    // tickets created before the window; work still in progress always shows.
    // Explicit Created or Resolved dates and the created_* cards carry their own dates.
    const windowStart = createdWindowStart(query.createdWithin);
    if (windowStart && !query.createdFrom && !query.createdTo && !resolvedRange && !String(query.segment || '').startsWith('created_')) {
      where.AND = [...(where.AND || []), {
        OR: [
          { createdAt: { gte: windowStart } },
          { status: { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) } },
          ...(refOr ? [refOr] : []),
        ],
      }];
    }
    if (query.due) {
      const dueNow = new Date();
      const dueEndOfDay = new Date(dueNow); dueEndOfDay.setHours(23, 59, 59, 999);
      const dueWeekOut = new Date(dueNow.getTime() + 7 * 24 * 3600 * 1000);
      const buckets = asList(query.due);
      const or = [];
      // Due buckets only apply to Open-BASE tickets — Pending-base statuses
      // pause the SLA clock (and terminal ones obviously don't nag). Custom
      // Open-base statuses (Phase 8b) stay in the due/overdue buckets.
      const dueOpen = { in: await statusService.statusNamesForBase(workspaceId, 'Open') };
      if (buckets.includes('overdue')) or.push({ dueBy: { lt: dueNow }, status: dueOpen });
      if (buckets.includes('today')) or.push({ dueBy: { gte: dueNow, lte: dueEndOfDay }, status: dueOpen });
      if (buckets.includes('week')) or.push({ dueBy: { gte: dueNow, lte: dueWeekOut }, status: dueOpen });
      if (buckets.includes('none')) or.push({ dueBy: null });
      if (or.length) where.AND = [...(where.AND || []), { OR: or }];
    }
    if (query.impact) {
      const vals = asList(query.impact).map(Number).filter((n) => n >= 1 && n <= 3);
      if (vals.length) where.impact = { in: vals };
    }
    if (query.urgency) {
      const vals = asList(query.urgency).map(Number).filter((n) => n >= 1 && n <= 3);
      if (vals.length) where.urgency = { in: vals };
    }
    if (query.tagId) {
      // Multi-select tag facet: ids and/or the literal 'none' (untagged).
      // tagMode 'all' requires every selected tag; default 'any'.
      const values = asList(query.tagId);
      const ids = values.filter((v) => /^\d+$/.test(v)).map(Number);
      const wantsUntagged = values.includes('none');
      if (query.tagMode === 'all' && ids.length) {
        where.AND = [...(where.AND || []), ...ids.map((id) => ({ tagLinks: { some: { tagId: id } } }))];
      } else if (ids.length && wantsUntagged) {
        where.AND = [...(where.AND || []), { OR: [{ tagLinks: { some: { tagId: { in: ids } } } }, { tagLinks: { none: {} } }] }];
      } else if (ids.length) {
        where.tagLinks = { some: { tagId: { in: ids } } };
      } else if (wantsUntagged) {
        where.tagLinks = { none: {} };
      }
    }
    if (query.noise === 'only') {
      where.isNoise = true;
      // QA 10-28 #4: a grouped copy is kept out of totals with is_noise, but it
      // is not noise. The Noise & spam view leaves it to Tickets -> Grouped.
      where.AND = [...(where.AND || []), NOT_GROUPED_COPY];
    } else if (query.excludeNoise !== 'false') {
      if (refOr) where.AND = [...(where.AND || []), { OR: [{ isNoise: false }, refOr] }];
      else where.isNoise = false;
    }

    // Approval filter (16 Sep 2026): `approval` = any | pending | approved |
    // rejected | none, optionally narrowed to `approvalCategory` ids. "pending"
    // includes info_requested (still waiting on someone); cancelled rows never
    // count as "any" — they were withdrawn or superseded by a sibling verdict.
    {
      const mode = String(query.approval || '').toLowerCase();
      const catIds = asList(query.approvalCategory).map(Number).filter((n) => Number.isFinite(n) && n > 0);
      const statusFor = { any: { notIn: ['cancelled'] }, pending: { in: ['pending', 'info_requested'] }, approved: 'approved', rejected: 'rejected', closed: 'closed' }[mode] || null;
      if (mode === 'none') {
        where.approvals = catIds.length ? { none: { approvalCategoryId: { in: catIds }, status: { notIn: ['cancelled'] } } } : { none: { status: { notIn: ['cancelled'] } } };
      } else if (statusFor || catIds.length) {
        where.approvals = { some: { status: statusFor || { notIn: ['cancelled'] }, ...(catIds.length ? { approvalCategoryId: { in: catIds } } : {}) } };
      }
    }

    // "Awaiting AI approval" worklist: unassigned tickets whose pipeline produced
    // a recommendation no human has decided yet (decision=pending_review). Same
    // signal that renders the dashed "proposed" assignee slot in the queue, so
    // the filter and the slot always agree.
    // QA 10-16 #6: only tickets still being worked can be awaiting approval —
    // 45 closed IT tickets kept an undecided suggestion forever and the list
    // showed 47 under a "2 awaiting" chip. Open/Pending bases, not parked:
    // exactly the stats `awaitingApproval` count.
    if (query.aiState === 'suggested') {
      where.AND = [
        ...(where.AND || []),
        { assignedTechId: null },
        { status: { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) } },
        { parkedUntil: null },
        { pipelineRuns: { some: { status: 'completed', decision: 'pending_review' } } },
      ];
    }

    // Stat-card segments (single-select quick filters layered on top).
    // Status scopes resolve through the per-workspace registry (Phase 8b):
    // "open" = every Open/Pending-BASE name (custom statuses included),
    // "resolved" = every Resolved/Closed-base name. With only the canonical 4
    // configured these resolve to exactly the old hardcoded lists.
    const now = new Date();
    // Parked tickets wait on purpose: they are neither open work nor late, so
    // every open-work segment leaves them out; the "parked" segment is theirs.
    const OPEN_WORK_SEGMENTS = ['open', 'unassigned', 'due_today', 'overdue', 'awaiting'];
    if (OPEN_WORK_SEGMENTS.includes(query.segment) && where.parkedUntil === undefined) where.parkedUntil = null;
    if (query.segment === 'parked') {
      where.parkedUntil = { not: null };
    } else if (query.segment === 'open') {
      where.status = { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) };
    } else if (query.segment === 'unassigned') {
      where.status = { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) };
      where.assignedTechId = null;
    } else if (query.segment === 'due_today') {
      // SLA segments are Open-base only: Pending pauses the clock (no nags).
      where.status = { in: await statusService.statusNamesForBase(workspaceId, 'Open') };
      const endOfDay = new Date(now); endOfDay.setHours(23, 59, 59, 999);
      where.AND = [...(where.AND || []), {
        OR: [
          { dueBy: { gte: now, lte: endOfDay } },
          { ...FIRST_RESPONSE_TRACKED, frDueBy: { gte: now, lte: endOfDay }, firstPublicAgentReplyAt: null },
        ],
      }];
    } else if (query.segment === 'overdue') {
      where.status = { in: await statusService.statusNamesForBase(workspaceId, 'Open') };
      where.AND = [...(where.AND || []), {
        OR: [
          { dueBy: { lt: now } },
          { ...FIRST_RESPONSE_TRACKED, frDueBy: { lt: now }, firstPublicAgentReplyAt: null },
        ],
      }];
    } else if (query.segment === 'unresolved') {
      // QA 11-09 #7 "All unresolved": everything still being worked by anyone,
      // assigned or not — every Open/Pending-base status, parked included
      // (waiting on purpose is still unresolved). Same count as stats.unresolved.
      where.status = { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) };
    } else if (query.segment === 'resolved') {
      // The "Recently closed" view (QA 11-09 #4; was "Recently resolved"): every
      // Resolved- AND Closed-base status, so workspaces that retired Resolved
      // see their closed tickets. The segment key stays 'resolved' for old links.
      where.status = { in: await statusService.statusNamesForBase(workspaceId, ['Resolved', 'Closed']) };
    } else if (query.segment === 'closed') {
      // QA 11-02 #1: Closed alone (IT and Project Accounting retired Resolved).
      where.status = { in: await statusService.statusNamesForBase(workspaceId, 'Closed') };
    } else if (query.segment === 'awaiting') {
      where.status = { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) };
      const awaitingIds = await this._awaitingReplyTicketIds(workspaceId);
      where.id = { in: awaitingIds.length ? awaitingIds : [-1] };
    } else if (query.segment === 'deleted') {
      where.status = { in: ['Deleted', 'Spam'] };
    }
    // "Mentions me" (29 Oct 2026 view; MEGA 11-14 Part H filter): tickets where
    // the signed-in agent was @mentioned. The route sets the id from the
    // session. Period: 30 days (default), 90 days or any time; "not opened
    // yet" keeps only mentions they have not seen. Combines with everything.
    if (query.mentionedTechnicianId !== undefined && query.mentionedTechnicianId !== null) {
      const techId = Number(query.mentionedTechnicianId);
      const some = { technicianId: Number.isInteger(techId) && techId > 0 ? techId : -1 };
      const since = mentionSinceDate(query.mentionedSince, now);
      if (since) some.createdAt = { gte: since };
      if (isTruthyFlag(query.mentionedUnseen)) some.seenAt = null;
      where.mentions = { some };
    }
    if (query.segment === 'noise') {
      // Opt-in "Noise" card (Phase FC): everything the noise rules flagged,
      // any status — matching the stats `noise` count exactly. Overrides the
      // default isNoise:false exclusion set above. Grouped copies are not
      // noise (QA 10-28 #4) and stay out, as in the stats count.
      where.isNoise = true;
      where.AND = [...(where.AND || []), NOT_GROUPED_COPY];
    } else if (query.segment === 'created_week' || query.segment === 'created_month' || query.segment === 'created_year') {
      // "Tickets this week/month/year" (Phase FC): createdAt >= the calendar
      // boundary on the WORKSPACE's wall clock (see utils/zonedBoundaries.js
      // for the deliberate divergence from due_today's server-local endOfDay).
      // AND-composed so an explicit createdFrom/createdTo facet still applies;
      // status keeps the default any-non-Deleted/Spam scope so the card counts
      // creations, not open work.
      const timezone = await workspaceTimezone(workspaceId);
      const start = query.segment === 'created_week' ? zonedStartOfWeek(now, timezone)
        : query.segment === 'created_month' ? zonedStartOfMonth(now, timezone)
          : zonedStartOfYear(now, timezone);
      where.AND = [...(where.AND || []), { createdAt: { gte: start } }];
    }
    // A segment that set its own status scope keeps only the picked names.
    if (statusPick && Array.isArray(where.status?.in) && where.status.in !== statusPick) {
      where.status = { in: where.status.in.filter((name) => statusPick.includes(name)) };
    }

    // Deleted/Spam tickets are hidden everywhere except the explicit 'deleted'
    // view — they must not pad the main list or its counts. The 'noise' card
    // keeps its any-status scope (its count includes noise in any status).
    if (query.segment !== 'deleted' && query.segment !== 'noise' && where.status === undefined) {
      if (refOr) where.AND = [...(where.AND || []), { OR: [{ status: { notIn: ['Deleted', 'Spam'] } }, refOr] }];
      else where.status = { notIn: ['Deleted', 'Spam'] };
    }

    // Custom-field filters (Custom Fields Activation Phase 2): cf_<key>=<value>
    // (equals for select/boolean/number, case-insensitive contains for text)
    // plus cf_<key>_gte / cf_<key>_lte ranges for number/date. Keys validate
    // against the workspace's definitions; unknown keys are ignored silently —
    // same posture as every other unrecognized query param.
    await this._applyCustomFieldFilters(workspaceId, query, where);

    const q = String(query.q || '').trim();
    if (q) {
      // Perf Phase 1: the header search resolves the matching requester ids
      // first (capped) and passes them in `internal.qRequesterIds` — never
      // from the query string. `requester_id IN (…)` is an index probe the
      // planner can OR with the subject trigram index; the relation subquery
      // below is evaluated per row.
      const preIds = Array.isArray(internal.qRequesterIds)
        ? internal.qRequesterIds.map(Number).filter((n) => Number.isInteger(n) && n > 0)
        : null;
      // In-app search (`qWords: true`, a real boolean a query string cannot
      // carry; the public API never sets it): every typed word must appear in
      // the subject, in any order. One word (or none left) = today's clause.
      const words = query.qWords === true ? searchWords(q) : [];
      const subjectClause = words.length > 1
        ? { AND: words.map((w) => ({ subject: { contains: w, mode: 'insensitive' } })) }
        : { subject: { contains: q, mode: 'insensitive' } };
      const or = [
        subjectClause,
        ...(preIds
          ? (preIds.length ? [{ requesterId: { in: preIds } }] : [])
          : [
            { requester: { is: { name: { contains: q, mode: 'insensitive' } } } },
            // Requester EMAIL too (QA 08-04 #2 audit): people paste an address as
            // often as a name; assignment-audit search already matched on it.
            { requester: { is: { email: { contains: q, mode: 'insensitive' } } } },
          ]),
      ];
      // Ticket refs: "TP-1042", "1042", "#232558", "232558" (ticketRefClauses).
      or.push(...ticketRefClauses(q));
      // AND-composed so it can't collide with segment OR clauses
      where.AND = [...(where.AND || []), { OR: or }];
    }

    return where;
  }

  /**
   * @param {object} [opts]
   * @param {number[]} [opts.qRequesterIds] server-side only: requester ids
   *   pre-resolved for `q` (header search), replacing the per-row requester
   *   name/email subquery.
   * @param {number} [opts.countCap] server-side only: count at most this many
   *   matches; `total` stops there and `totalCapped: true` says so ("200+").
   */
  async listTickets(workspaceId, rawQuery = {}, { maxPageSize = 100, actor = null, qRequesterIds = null, countCap = null } = {}) {
    // QA 09-15 #1: a workspace may keep AI assignment suggestions to reviewers
    // and admins. Enforced here — the `ai` block never leaves the server for a
    // Standard, read-only or basic-access (technician-only) actor when the
    // switch is off (QA 12-03 #1 added Standard), on both paging paths. The
    // "awaiting AI approval" filter is dropped too (it would list exactly the
    // tickets with a suggestion), so ?aiState=suggested reads as the plain list.
    const hideAi = await this._hideAiSuggestionsFor(workspaceId, actor);
    // QA 12-08 #5 (team-safe): below reviewer the row keeps the suggested
    // names in rank order but never a match score.
    const aiRow = !hideAi && actor && !actorAlwaysSeesAiSuggestions(actor)
      ? (block) => withoutAiScores(block)
      : (block) => block;
    let query = rawQuery || {};
    if (hideAi && query.aiState !== undefined) {
      query = { ...query };
      delete query.aiState;
    }
    const page = Math.max(1, Number(query.page) || 1);
    const pageSize = Math.min(maxPageSize, Math.max(1, Number(query.pageSize) || 25));
    const where = await this.buildListWhere(workspaceId, query, { qRequesterIds });
    const internalDomains = await workspaceInternalDomains(workspaceId);
    const cap = Number.isInteger(countCap) && countCap > 0 ? countCap : null;
    let totalCapped = false;
    // A capped count reads at most cap + 1 ids instead of counting every match.
    const countMatches = async () => {
      if (!cap) return prisma.ticket.count({ where });
      const ids = await prisma.ticket.findMany({ where, select: { id: true }, take: cap + 1 });
      if (ids.length > cap) { totalCapped = true; return cap; }
      return ids.length;
    };
    // Resolved once per page for the per-row stateChip derivation (Phase 8b).
    const statusSets = await statusService.baseStatusSets(workspaceId);

    // Public-API cursor (keyset) pagination: opt-in via ?cursor=, keyed on id
    // descending. Efficient for large/growing tables and stable under inserts;
    // leaves the offset path (used by the web queue) untouched.
    const hasCursor = query.cursor !== undefined && query.cursor !== null && query.cursor !== '';
    if (hasCursor || query.useCursor) {
      let cursorId = null;
      if (hasCursor) {
        const decoded = Number(Buffer.from(String(query.cursor), 'base64url').toString('utf8'));
        cursorId = Number.isInteger(decoded) ? decoded : null;
      }
      const keysetWhere = cursorId ? { AND: [where, { id: { lt: cursorId } }] } : where;
      const [rows, total] = await Promise.all([
        prisma.ticket.findMany({
          where: keysetWhere, include: LIST_INCLUDE, orderBy: [{ id: 'desc' }], take: pageSize + 1,
        }),
        prisma.ticket.count({ where }),
      ]);
      const hasMore = rows.length > pageSize;
      const items = hasMore ? rows.slice(0, pageSize) : rows;
      const [incoming, ai, bypass, proposed, approvals] = await Promise.all([
        this._lastPublicEntryIncoming(items.map((t) => t.id)),
        hideAi ? new Map() : this._aiRunStateByTicket(items.map((t) => t.id)),
        hideAi ? new Map() : this._aiBypassByTicket(items),
        this._openProposalTicketIds(items.map((t) => t.id)),
        this._approvalStateByTicket(items.map((t) => t.id)),
      ]);
      const nextCursor = hasMore
        ? Buffer.from(String(items[items.length - 1].id), 'utf8').toString('base64url')
        : null;
      return {
        items: items.map((t) => ({
          ...t, tagLinks: undefined, tags: ticketTags(t), displayRef: ticketDisplayRef(t),
          lastActivityAt: t.lastRealActivityAt || t.freshserviceUpdatedAt || t.updatedAt,
          isExternal: isExternalRequester(t.requester?.email, internalDomains),
          stateChip: deriveStateChip(t, incoming.get(t.id) === true, statusSets),
          state: deriveQueueState(t, incoming.get(t.id) === true, statusSets, { lastAgentReplyAt: incoming.lastAgentReplyAt?.get(t.id) }),
          ai: hideAi ? null : aiRow(ai.get(t.id) || null), aiBypass: hideAi ? null : (bypass.get(t.id) || null),
          hasProposedReply: proposed.has(t.id),
          approvalState: approvals.get(t.id) || null,
        })),
        nextCursor, pageSize, total,
      };
    }

    const sortField = ['createdAt', 'updatedAt', 'priority', 'status', 'subject', 'requester', 'dueBy', 'source', 'department', 'parkedUntil', 'reopenedAt', 'occurrences'].includes(query.sort) ? query.sort : 'createdAt';
    const sortDir = query.dir === 'asc' ? 'asc' : 'desc';

    let total;
    let items;
    if (sortField === 'status') {
      // Lifecycle rank, not alphabetical — Prisma can't ORDER BY CASE, so the
      // page is assembled bucket-by-bucket (see _statusRankedPage).
      ({ total, items } = await this._statusRankedPage(workspaceId, where, { page, pageSize, sortDir }));
    } else {
      // "updatedAt" means LAST REAL ACTIVITY: last_real_activity_at is derived
      // only from messages/assignments/status changes (backfilled + maintained
      // on write paths). Neither our @updatedAt (sync bookkeeping) nor FS's
      // updated_at (FS-side automations touch idle tickets) can be trusted.
      let orderBy;
      if (sortField === 'updatedAt') {
        orderBy = [{ lastRealActivityAt: { sort: sortDir, nulls: 'last' } }, { id: 'desc' }];
      } else if (sortField === 'dueBy') {
        // Undated tickets always trail — for both directions — so the sort
        // reads as "soonest/latest due first", never a wall of blanks.
        orderBy = [{ dueBy: { sort: sortDir, nulls: 'last' } }, { id: 'desc' }];
      } else if (sortField === 'requester') {
        orderBy = [{ requester: { name: sortDir } }, { id: 'desc' }];
      } else if (sortField === 'reopenedAt') {
        // Reopened column (QA 09-25 #1): latest stuck reopen; never-reopened rows trail.
        orderBy = [{ reopenedAt: { sort: sortDir, nulls: 'last' } }, { id: 'desc' }];
      } else if (sortField === 'occurrences') {
        // Noisiest first (Simorgh Phase C); ties by the latest occurrence.
        orderBy = [{ occurrenceCount: sortDir }, { lastOccurrenceAt: { sort: sortDir, nulls: 'last' } }, { id: 'desc' }];
      } else if (sortField === 'parkedUntil') {
        // Parked view: soonest wake first; unparked rows trail.
        orderBy = [{ parkedUntil: { sort: sortDir, nulls: 'last' } }, { id: 'desc' }];
      } else if (sortField === 'source' || sortField === 'department') {
        // Optional-column sorts (Phase QC): both are nullable, so blanks trail
        // in either direction like dueBy. Note: department sorts on the
        // TICKET's department column only — rows whose queue cell shows the
        // requester-profile fallback (entraDepartment/department) still sort
        // under nulls, deliberately: mixing the two sources would make the
        // order disagree with itself as Entra data drifts.
        orderBy = [{ [sortField]: { sort: sortDir, nulls: 'last' } }, { id: 'desc' }];
      } else {
        orderBy = [{ [sortField]: sortDir }, { id: 'desc' }];
      }

      [total, items] = await Promise.all([
        countMatches(),
        prisma.ticket.findMany({
          where,
          include: LIST_INCLUDE,
          orderBy,
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
      ]);
    }

    // QA 09-18 #2: facet counts that follow the view. `/tickets/meta` counts
    // every ticket in the workspace (all statuses, all time), while the list
    // defaults to Open + Pending — "Email 341" beside a six-row list. With
    // `facets=source` the rail gets the source split of the CURRENT query
    // (everything applied except the source filter itself), so a count is
    // always what clicking it shows.
    // Perf Phase 1: facets run alongside the per-row lookups, not after them.
    const facetsPromise = this._listFacets(workspaceId, query);

    const [incomingByTicket, aiByTicket, bypassByTicket, proposedTicketIds, approvalByTicket, combinedByTicket, mentionsByTicket, facets, familyParents] = await Promise.all([
      this._lastPublicEntryIncoming(items.map((t) => t.id)),
      // Nothing to look up for a viewer who never gets the `ai` block.
      hideAi ? new Map() : this._aiRunStateByTicket(items.map((t) => t.id)),
      hideAi ? new Map() : this._aiBypassByTicket(items),
      this._openProposalTicketIds(items.map((t) => t.id)),
      this._approvalStateByTicket(items.map((t) => t.id)),
      this._combinedIntoByTicket(items.map((t) => t.id), workspaceId),
      // MEGA 11-14 Part H: who mentioned me on each row, and when (the row's @ mark).
      this._mentionsOfMeByTicket(items.map((t) => t.id), workspaceId, actor?.technicianId,
        query.mentioned === 'me' ? mentionSinceDate(query.mentionedSince) : mentionSinceDate(null)),
      facetsPromise,
      // QA 12-18 #4: rows that are a family parent (the picker confirms a move away from the owner).
      import('./familyParentGuard.js').then(({ familyParentsByTicket }) => familyParentsByTicket(items.map((t) => t.id), workspaceId)).catch(() => new Map()),
    ]);

    return {
      items: items.map((t) => ({
        ...t,
        tagLinks: undefined,
        tags: ticketTags(t),
        displayRef: ticketDisplayRef(t),
        // truthful "last activity" for display: FS's timestamp for FS-born rows
        lastActivityAt: t.lastRealActivityAt || t.freshserviceUpdatedAt || t.updatedAt,
        isExternal: isExternalRequester(t.requester?.email, internalDomains),
        stateChip: deriveStateChip(t, incomingByTicket.get(t.id) === true, statusSets),
        // Queue "State" (Phase QX): FS-style "who acts next" — see deriveQueueState.
        state: deriveQueueState(t, incomingByTicket.get(t.id) === true, statusSets, { lastAgentReplyAt: incomingByTicket.lastAgentReplyAt?.get(t.id) }),
        ai: hideAi ? null : aiRow(aiByTicket.get(t.id) || null),
        aiBypass: hideAi ? null : (bypassByTicket.get(t.id) || null),
        // A workflow-drafted reply is waiting for a human (QA 07-07 #4:
        // drafts sat unseen unless someone opened the ticket).
        hasProposedReply: proposedTicketIds.has(t.id),
        // QA 10-28 #2: the row's approval mark (waiting / on hold / approved / not approved / closed).
        approvalState: approvalByTicket.get(t.id) || null,
        // QA 11-09 #5: a ticket closed into another reads "Combined into TP-…".
        combinedInto: combinedByTicket.get(t.id) || null,
        // MEGA 11-14 Part H: { unseen, latest: [{ by, at, seen }] } or null.
        mentionsOfMe: mentionsByTicket.get(t.id) || null,
        // QA 12-18 #4: { kind, personName, ownerTechId, ownerName } for a family parent, else null.
        familyParent: familyParents?.get?.(t.id) || null,
      })),
      total,
      ...(totalCapped ? { totalCapped: true } : {}),
      page,
      pageSize,
      ...(facets ? { facets } : {}),
    };
  }

  /**
   * sort=status page: lifecycle rank (STATUS_SORT_ORDER), not alphabetical.
   * Prisma has no ORDER BY CASE, and the list query is a plain findMany —
   * rather than dropping to raw SQL (and re-implementing the whole filter
   * `where` by hand), the page is assembled bucket-by-bucket: one cheap
   * groupBy gives per-status counts, then only the status buckets that
   * intersect the requested page window are fetched (id desc within each
   * bucket, matching every other sort's tiebreaker). Honest across pages —
   * page 2 continues exactly where page 1 left off.
   */
  async _statusRankedPage(workspaceId, where, { page, pageSize, sortDir }) {
    const grouped = await prisma.ticket.groupBy({ by: ['status'], where, _count: { _all: true } });
    // QA 09-24 #1: parked tickets (a marker on a Pending ticket) read "Parked"
    // and sort as their own bucket right after the Pending statuses, not mixed
    // in among them. One extra groupBy over the parked subset.
    const parkedGrouped = await Promise.resolve()
      .then(() => prisma.ticket.groupBy({ by: ['status'], where: { AND: [where, { parkedUntil: { not: null } }] }, _count: { _all: true } }))
      .catch(() => []);
    const parkedByStatus = new Map((parkedGrouped || []).map((g) => [g.status, g._count._all]));
    // Registry-aware rank (Phase 8c): base rank, then the workspace's own
    // sortOrder within the base, then name. Labels the registry doesn't know
    // (legacy FS 'Waiting on Customer' rows) rank by heuristic base after the
    // registry rows of that base; fully unknown labels ('Deleted') sort last.
    const defs = await statusService.listStatuses(workspaceId, { includeInactive: true });
    const defByName = new Map(defs.map((d) => [d.name.toLowerCase(), d]));
    const rankOf = (status) => {
      const def = defByName.get(String(status || '').toLowerCase());
      const base = def?.baseStatus ?? heuristicBaseStatus(status);
      const baseRank = BASE_STATUS_RANK[base] ?? Object.keys(BASE_STATUS_RANK).length;
      // Registry rows order by their configured sortOrder; unknown labels
      // trail every registry row of the same base.
      return baseRank * 1000 + (def ? Math.min(Number(def.sortOrder) || 0, 998) : 999);
    };
    const PARKED_RANK = (BASE_STATUS_RANK.Pending ?? 1) * 1000 + 999.5;
    const buckets = [];
    for (const g of grouped) {
      const parked = Math.min(parkedByStatus.get(g.status) || 0, g._count._all);
      const rest = g._count._all - parked;
      if (rest > 0) buckets.push({ status: g.status, parked: parked > 0 ? false : undefined, count: rest, rank: rankOf(g.status) });
      if (parked > 0) buckets.push({ status: g.status, parked: true, count: parked, rank: PARKED_RANK });
    }
    buckets.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : a.status.localeCompare(b.status)));
    if (sortDir === 'desc') buckets.reverse();

    const total = buckets.reduce((sum, b) => sum + b.count, 0);
    // Walk the ranked buckets to find which slices cover [skip, skip+take).
    const slices = [];
    let skip = (page - 1) * pageSize;
    let take = pageSize;
    for (const bucket of buckets) {
      if (take <= 0) break;
      if (skip >= bucket.count) { skip -= bucket.count; continue; }
      const sliceTake = Math.min(take, bucket.count - skip);
      slices.push({ status: bucket.status, parked: bucket.parked, skip, take: sliceTake });
      take -= sliceTake;
      skip = 0;
    }
    const rows = await Promise.all(slices.map((s) => prisma.ticket.findMany({
      where: { AND: [where, { status: s.status }, ...(s.parked === true ? [{ parkedUntil: { not: null } }] : s.parked === false ? [{ parkedUntil: null }] : [])] },
      include: LIST_INCLUDE,
      orderBy: [{ id: 'desc' }],
      skip: s.skip,
      take: s.take,
    })));
    return { total, items: rows.flat() };
  }

  /**
   * QA 11-09 #5: per list row, the ticket it was closed into — a grouping
   * `duplicate_of` link or a manual `merged_into` — as { id, displayRef, kind }
   * with kind 'combined' | 'merged'. One indexed read per page. Never throws.
   */
  /**
   * MEGA 11-14 Part H: the signed-in agent's own mentions on a page of rows,
   * in ONE query (never per row). Map ticketId → { unseen, latest } where
   * latest is the three newest: [{ by, at, seen }]. Empty when the actor has
   * no agent row in this workspace (they cannot be mentioned here). Never throws.
   */
  async _mentionsOfMeByTicket(ticketIds, workspaceId, technicianId, since = null) {
    const out = new Map();
    const techId = Number(technicianId);
    if (!ticketIds?.length || !Number.isInteger(techId) || techId <= 0) return out;
    const rows = await Promise.resolve()
      .then(() => prisma.ticketMention.findMany({
        where: {
          workspaceId,
          technicianId: techId,
          ticketId: { in: ticketIds },
          ...(since ? { createdAt: { gte: since } } : {}),
        },
        orderBy: { createdAt: 'desc' },
        select: { ticketId: true, mentionedByName: true, createdAt: true, seenAt: true },
        take: Math.min(1000, ticketIds.length * 10),
      }))
      .catch(() => []);
    for (const r of rows || []) {
      const entry = out.get(r.ticketId) || { unseen: 0, latest: [] };
      if (!r.seenAt) entry.unseen += 1;
      if (entry.latest.length < 3) entry.latest.push({ by: r.mentionedByName || null, at: r.createdAt, seen: Boolean(r.seenAt) });
      out.set(r.ticketId, entry);
    }
    return out;
  }

  async _combinedIntoByTicket(ticketIds, workspaceId) {
    const out = new Map();
    if (!ticketIds?.length) return out;
    const links = await Promise.resolve()
      .then(() => prisma.ticketLink.findMany({
        where: { ticketId: { in: ticketIds }, kind: { in: ['duplicate_of', 'merged_into'] } },
        select: {
          id: true, ticketId: true, kind: true,
          relatedTicket: { select: { id: true, workspaceId: true, origin: true, nativeNumber: true, freshserviceTicketId: true } },
        },
        orderBy: { id: 'desc' },
      }))
      .catch(() => []);
    for (const l of links || []) {
      const to = l?.relatedTicket;
      if (!to || out.has(l.ticketId) || to.id === l.ticketId) continue;
      if (workspaceId !== null && workspaceId !== undefined && to.workspaceId !== null && to.workspaceId !== undefined
        && Number(to.workspaceId) !== Number(workspaceId)) continue;
      out.set(l.ticketId, { id: to.id, displayRef: ticketDisplayRef(to), kind: l.kind === 'merged_into' ? 'merged' : 'combined' });
    }
    return out;
  }

  /** The ticket a grouped copy was closed into: { id, displayRef, kind } or null. Never throws. */
  async _groupedInto(ticketId, workspaceId) {
    try {
      const ev = await prisma.ticketGroupingEvent.findFirst({
        where: { workspaceId, ticketId, state: 'applied', targetTicketId: { not: null } },
        orderBy: { id: 'desc' },
        select: { targetTicketId: true, kind: true },
      });
      if (!ev) return null;
      const target = await prisma.ticket.findFirst({
        where: { id: ev.targetTicketId, workspaceId },
        select: { id: true, origin: true, nativeNumber: true, freshserviceTicketId: true },
      });
      return target ? { id: target.id, displayRef: ticketDisplayRef(target), kind: ev.kind } : null;
    } catch (err) {
      logger.warn(`grouped-into lookup failed (non-fatal): ${err.message}`);
      return null;
    }
  }

  /**
   * Approval state per ticket for the queue's approval mark (QA 10-28 #2).
   * One row per ticket: `pending` (someone still has to decide), `info_requested`
   * (on hold for an answer), else the latest decision (approved / rejected /
   * closed). Cancelled rows and superseded hand-off rows (escalated / forwarded)
   * never count. Never throws.
   */
  async _approvalStateByTicket(ticketIds) {
    const out = new Map();
    if (!ticketIds.length) return out;
    try {
      const rows = await prisma.ticketApproval.findMany({
        where: { ticketId: { in: ticketIds }, status: { in: ['pending', 'info_requested', 'approved', 'rejected', 'closed'] } },
        select: { ticketId: true, status: true, approverName: true, approverEmail: true, decidedAt: true, createdAt: true },
        orderBy: { id: 'asc' },
      });
      const byTicket = new Map();
      for (const r of rows) {
        if (!byTicket.has(r.ticketId)) byTicket.set(r.ticketId, []);
        byTicket.get(r.ticketId).push(r);
      }
      for (const [ticketId, list] of byTicket) {
        const waiting = list.filter((r) => r.status === 'pending' || r.status === 'info_requested');
        if (waiting.length) {
          const onHold = waiting.every((r) => r.status === 'info_requested');
          out.set(ticketId, {
            state: onHold ? 'info_requested' : 'pending',
            approvers: [...new Set(waiting.map((r) => r.approverName || r.approverEmail))].slice(0, 3),
            count: list.length,
          });
          continue;
        }
        const last = list.reduce((a, b) => ((b.decidedAt || b.createdAt) >= (a.decidedAt || a.createdAt) ? b : a));
        out.set(ticketId, { state: last.status, approvers: [last.approverName || last.approverEmail], at: last.decidedAt || null, count: list.length });
      }
    } catch (err) {
      logger.warn(`approval-state lookup failed (non-fatal): ${err.message}`);
    }
    return out;
  }

  async _openProposalTicketIds(ticketIds) {
    if (!ticketIds.length) return new Set();
    try {
      const rows = await prisma.ticketProposedReply.findMany({
        where: { ticketId: { in: ticketIds }, status: 'proposed' },
        select: { ticketId: true },
      });
      return new Set(rows.map((r) => r.ticketId));
    } catch (err) {
      logger.warn(`proposed-reply lookup failed (non-fatal): ${err.message}`);
      return new Set();
    }
  }

  /**
   * Per-ticket AI pipeline state for queue rows. Actionable suggestions
   * (completed + pending_review) win over in-flight runs; the recommendation
   * is slimmed to the top candidate so list payloads stay light.
   */
  async _aiRunStateByTicket(ticketIds) {
    const map = new Map();
    if (!ticketIds.length) return map;
    try {
      const runs = await prisma.assignmentPipelineRun.findMany({
        where: {
          ticketId: { in: ticketIds },
          OR: [
            { status: { in: ['queued', 'running'] } },
            { status: 'completed', decision: 'pending_review' },
          ],
        },
        orderBy: { createdAt: 'desc' },
        select: { id: true, ticketId: true, status: true, decision: true, recommendation: true, createdAt: true },
      });
      for (const r of runs) {
        const actionable = r.status === 'completed' && r.decision === 'pending_review';
        const existing = map.get(r.ticketId);
        // Newest-first scan: keep the first actionable run per ticket, letting
        // it displace an in-flight placeholder (the queued-shell-after-decided
        // case), but never the other way around.
        if (existing && (existing.state === 'suggested' || !actionable)) continue;
        const list = recommendationList(r.recommendation);
        const top = list[0] || null;
        if (actionable && !top) continue; // pending review but nothing to suggest (noise-ish)
        map.set(r.ticketId, actionable
          ? {
            runId: r.id,
            state: 'suggested',
            techId: top.techId ?? null,
            techName: top.techName || null,
            score: typeof top.score === 'number' ? top.score : null,
            count: list.length,
            // Top few ranked candidates so the queue's quick-assign can offer the
            // runners-up (2nd/3rd), matching the Assignment Review card.
            candidates: list.slice(0, 3).map((c) => ({
              techId: c.techId ?? null,
              techName: c.techName || null,
              score: typeof c.score === 'number' ? c.score : null,
            })),
            createdAt: r.createdAt,
          }
          : { runId: r.id, state: r.status === 'running' ? 'analyzing' : 'queued', createdAt: r.createdAt });
      }
    } catch (err) {
      logger.warn(`ai-run lookup failed (non-fatal): ${err.message}`);
    }
    return map;
  }

  /**
   * "AI bypassed" per ticket: the assignment was made in FreshService, not by
   * our AI, so the queue can flag it. Two shapes:
   *   - reassigned:   our AI auto-assigned a tech (and synced it), then a human
   *                   reassigned the ticket in FS to someone else.
   *   - handled_in_fs: the ticket was already assigned in FS (self-picked or by
   *                   a coordinator) before our AI run could act — the pipeline
   *                   aborts with preflightAbort.code === 'superseded_assignee'.
   * The current assignee is whoever picked it up (often an agent deactivated in
   * Ticket Pulse — an external group we triage for). Display-only — no pipeline
   * state is changed.
   */
  async _aiBypassByTicket(items) {
    const map = new Map();
    const assigned = items.filter((t) => t.assignedTechId !== null && t.assignedTechId !== undefined);
    if (!assigned.length) return map;
    try {
      const runs = await prisma.assignmentPipelineRun.findMany({
        where: { ticketId: { in: assigned.map((t) => t.id) }, status: 'completed' },
        orderBy: { createdAt: 'desc' },
        select: { id: true, ticketId: true, decision: true, assignedTechId: true, syncPayload: true, recommendation: true },
      });
      // Newest completed run per ticket — its outcome is what's relevant.
      const latestRun = new Map();
      for (const r of runs) if (!latestRun.has(r.ticketId)) latestRun.set(r.ticketId, r);

      const byId = new Map(assigned.map((t) => [t.id, t]));
      const flagged = [];
      for (const [ticketId, r] of latestRun) {
        const t = byId.get(ticketId);
        const supersededInFs = r.syncPayload?.preflightAbort?.code === 'superseded_assignee';
        const reassigned = r.decision === 'auto_assigned' && r.assignedTechId !== null && r.assignedTechId !== t.assignedTechId;
        if (!supersededInFs && !reassigned) continue;
        const top = recommendationList(r.recommendation)[0] || null;
        flagged.push({ t, runId: r.id, aiTechName: top?.techName || null, kind: reassigned ? 'reassigned' : 'handled_in_fs' });
      }
      if (!flagged.length) return map;

      // Who assigned it in FS: the current (still-active) episode. self_picked
      // means the assignee grabbed it themselves.
      const episodes = await prisma.ticketAssignmentEpisode.findMany({
        where: { ticketId: { in: flagged.map((f) => f.t.id) }, endMethod: 'still_active' },
        select: { ticketId: true, startMethod: true, startAssignedByName: true },
      });
      const epByTicket = new Map(episodes.map((e) => [e.ticketId, e]));

      for (const f of flagged) {
        const ep = epByTicket.get(f.t.id);
        const selfPicked = ep?.startMethod === 'self_picked';
        const byActorName = selfPicked ? (f.t.assignedTech?.name || null) : (ep?.startAssignedByName || null);
        map.set(f.t.id, { runId: f.runId, kind: f.kind, aiTechName: f.aiTechName, byActorName, selfPicked });
      }
    } catch (err) {
      logger.warn(`ai-bypass lookup failed (non-fatal): ${err.message}`);
    }
    return map;
  }

  /** Last public conversation entry per ticket → was it inbound (requester)? */
  // QA 09-15 #6: the ticket's OPENING message (event_type original_email —
  // an inbound e-mail, or an agent's forward of one) is stored incoming:true,
  // and both queries below used to read "latest public entry is incoming" as
  // "the requester replied". A brand-new forwarded ticket therefore wore
  // "Requester replied" before anyone had touched it. The opening message is
  // excluded here and in _awaitingReplyTicketIds; a genuine later reply from
  // the requester still counts.
  /**
   * True when this actor must not see AI suggestions in this workspace (QA 09-15 #1).
   * QA 12-03 #1: Standard members are covered too — only reviewers and admins
   * always see them (see aiSuggestionVisibility.js).
   */
  async _hideAiSuggestionsFor(workspaceId, actor) {
    return hideAiSuggestionsFor(workspaceId, actor);
  }

  /**
   * Map<ticketId, boolean> (last public entry inbound). The same one query
   * also records, on `map.lastAgentReplyAt` (Map<ticketId, Date>), the time
   * of the last public entry when it was OUTGOING — deriveQueueState's
   * "agent replied since the reopen" test, with zero extra round trips.
   */
  async _lastPublicEntryIncoming(ticketIds) {
    const map = new Map();
    const lastAgentReplyAt = new Map();
    Object.defineProperty(map, 'lastAgentReplyAt', { value: lastAgentReplyAt, enumerable: false });
    if (!ticketIds.length) return map;
    try {
      const rows = await prisma.$queryRaw`
        SELECT DISTINCT ON (ticket_id) ticket_id, incoming, author_type, occurred_at
        FROM ticket_thread_entries
        WHERE ticket_id = ANY(${ticketIds})
          AND (is_private = false OR is_private IS NULL)
          AND (body_text IS NOT NULL OR content IS NOT NULL)
          AND (event_type IS NULL OR event_type <> 'original_email')
        ORDER BY ticket_id, occurred_at DESC, id DESC`;
      for (const r of rows) {
        const inbound = r.incoming === true || r.author_type === 'requester';
        map.set(Number(r.ticket_id), inbound);
        if (!inbound && r.occurred_at) lastAgentReplyAt.set(Number(r.ticket_id), r.occurred_at);
      }
    } catch (err) {
      logger.warn(`last-entry lookup failed (non-fatal): ${err.message}`);
    }
    return map;
  }

  /**
   * Re-opened view (QA 09-28 #3): ids of reopened tickets (status in
   * `statusNames`) with NO public agent reply after reopened_at. "Agent reply"
   * is the same entry shape _lastPublicEntryIncoming / deriveQueueState use —
   * public, has a body, not the original e-mail, not inbound — and a
   * first_public_agent_reply_at later than the reopen counts as a reply too.
   * Returns null when the lookup fails, so the caller keeps the plain
   * reopenedAt filter rather than showing an empty view.
   */
  async _reopenedWaitingTicketIds(workspaceId, statusNames = []) {
    if (!statusNames.length) return [];
    try {
      const rows = await prisma.$queryRaw`
        SELECT t.id FROM tickets t
        WHERE t.workspace_id = ${workspaceId}
          AND t.reopened_at IS NOT NULL
          AND t.status IN (${Prisma.join(statusNames)})
          AND (t.first_public_agent_reply_at IS NULL OR t.first_public_agent_reply_at <= t.reopened_at)
          AND NOT EXISTS (
            SELECT 1 FROM ticket_thread_entries te
            WHERE te.ticket_id = t.id
              AND te.occurred_at > t.reopened_at
              AND (te.is_private = false OR te.is_private IS NULL)
              AND (te.body_text IS NOT NULL OR te.content IS NOT NULL)
              AND (te.event_type IS NULL OR te.event_type <> 'original_email')
              AND te.incoming IS DISTINCT FROM true
              AND te.author_type IS DISTINCT FROM 'requester'
          )
        LIMIT 5000`;
      return rows.map((r) => Number(r.id));
    } catch (err) {
      logger.warn(`reopened-waiting lookup failed (non-fatal): ${err.message}`);
      return null;
    }
  }

  /** Open tickets whose latest public conversation entry came from the requester. */
  async _awaitingReplyTicketIds(workspaceId) {
    try {
      // Registry-resolved open scope (Phase 8b): the name list is interpolated
      // via Prisma.join so custom names stay parameterized, never string-built.
      const openNames = await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']);
      const rows = await prisma.$queryRaw`
        SELECT ticket_id FROM (
          SELECT DISTINCT ON (te.ticket_id) te.ticket_id, te.incoming, te.author_type
          FROM ticket_thread_entries te
          JOIN tickets t ON t.id = te.ticket_id
          WHERE t.workspace_id = ${workspaceId}
            AND t.status IN (${Prisma.join(openNames)})
            AND t.is_noise = false
            AND (te.is_private = false OR te.is_private IS NULL)
            AND (te.body_text IS NOT NULL OR te.content IS NOT NULL)
            AND (te.event_type IS NULL OR te.event_type <> 'original_email')
          ORDER BY te.ticket_id, te.occurred_at DESC, te.id DESC
        ) latest
        WHERE latest.incoming = true OR latest.author_type = 'requester'
        LIMIT 5000`;
      return rows.map((r) => Number(r.ticket_id));
    } catch (err) {
      logger.warn(`awaiting-reply lookup failed (non-fatal): ${err.message}`);
      return [];
    }
  }

  /**
   * Custom-field list filters (Custom Fields Activation Phase 2).
   *
   * Grammar (query params): `cf_<key>=<value>` — equals for select/boolean/
   * number, case-insensitive CONTAINS for text, whole-day match for date-only
   * values on date fields — plus `cf_<key>_gte` / `cf_<key>_lte` ranges for
   * number and date fields. Anything else (ranges on text/select/boolean,
   * non-numeric values on number fields, unknown keys) is ignored silently,
   * matching how the rest of buildListWhere treats unrecognized params.
   *
   * Keys validate against the workspace's definitions — inactive included,
   * because a retired definition still owns its key and its stored ticket
   * values remain filterable (Settings "retire" keeps values). The defs are
   * fetched ONCE per request and only when a cf_ param is actually present.
   *
   * JSONB approach (Prisma 5.22): native Json `path` filters cover equals
   * (select/boolean) and numeric equals/ranges — `{ customFields: { path:
   * [key], equals|gte|lte } }`. Prisma's Json filters do NOT support
   * `mode: 'insensitive'` (String-only), so case-insensitive text contains —
   * and date-string range comparison — run through ONE parameterized
   * `$queryRaw` that resolves matching ticket ids (`custom_fields->>key ILIKE
   * / >= / <=`), AND-composed into the where as `id IN (...)`. Raw SQL can't
   * be spliced into a Prisma `where` object directly; this id-prefilter is
   * the same pattern the 'awaiting' segment uses (_awaitingReplyTicketIds).
   * Date compares are lexicographic on the stored `toISOString()` values,
   * which is chronologically correct for the fixed-width UTC format.
   */
  async _applyCustomFieldFilters(workspaceId, query, where) {
    const cfParams = Object.keys(query || {})
      .filter((k) => k.startsWith('cf_') && query[k] !== undefined && query[k] !== null && String(query[k]).trim() !== '');
    if (!cfParams.length) return;

    const { default: customFieldService } = await import('./customFieldService.js');
    const definitions = await customFieldService.listDefinitions(workspaceId, { includeInactive: true });
    const byKey = new Map(definitions.map((d) => [d.key, d]));

    const and = [];
    const rawConds = []; // Prisma.sql fragments for the ILIKE / date-range lane
    // ILIKE wildcards in user input must match literally (ESCAPE '\' default).
    const likeEscape = (s) => s.replace(/[\\%_]/g, '\\$&');

    for (const param of cfParams) {
      const rest = param.slice(3);
      let key = rest;
      let op = 'eq';
      if (!byKey.has(key)) {
        // A def key may itself end in _gte/_lte, so exact match wins above.
        const m = rest.match(/^(.+)_(gte|lte)$/);
        if (m && byKey.has(m[1])) { key = m[1]; op = m[2]; } else continue; // unknown key → ignored
      }
      const def = byKey.get(key);
      const value = String(query[param]).trim();

      if (def.type === 'number') {
        const n = Number(value);
        if (!Number.isFinite(n)) continue;
        and.push({ customFields: { path: [key], [op === 'eq' ? 'equals' : op]: n } });
      } else if (op !== 'eq') {
        if (def.type !== 'date') continue; // ranges only exist for number/date
        // Date-only lower bounds compare fine lexicographically ('T…' > '');
        // date-only UPPER bounds must stretch to the end of that day.
        const bound = op === 'lte' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T23:59:59.999Z` : value;
        rawConds.push(op === 'gte'
          ? Prisma.sql`(t.custom_fields->>${key}) >= ${bound}`
          : Prisma.sql`(t.custom_fields->>${key}) <= ${bound}`);
      } else if (def.type === 'boolean') {
        and.push({ customFields: { path: [key], equals: value.toLowerCase() === 'true' } });
      } else if (def.type === 'select') {
        and.push({ customFields: { path: [key], equals: value } });
      } else if (def.type === 'date') {
        if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
          // Whole-day match for a date-only equals.
          rawConds.push(Prisma.sql`(t.custom_fields->>${key}) >= ${value}`);
          rawConds.push(Prisma.sql`(t.custom_fields->>${key}) <= ${`${value}T23:59:59.999Z`}`);
        } else {
          and.push({ customFields: { path: [key], equals: value } });
        }
      } else {
        // text → case-insensitive contains
        rawConds.push(Prisma.sql`(t.custom_fields->>${key}) ILIKE ${`%${likeEscape(value)}%`}`);
      }
    }

    if (rawConds.length) {
      const rows = await prisma.$queryRaw`
        SELECT t.id FROM tickets t
        WHERE t.workspace_id = ${workspaceId}
          AND t.custom_fields IS NOT NULL
          AND ${Prisma.join(rawConds, ' AND ')}
        LIMIT 10000`;
      const ids = rows.map((r) => Number(r.id));
      and.push({ id: { in: ids.length ? ids : [-1] } });
    }

    if (and.length) where.AND = [...(where.AND || []), ...and];
  }

  /** Segment counts for the stat-card row. */
  /**
   * Perf (2 Oct 2026): the Tickets page counts are one ~2–3 s scan at the
   * morning peak and every agent's page asks for them on each ticket event.
   * They are kept per workspace for a short while (QUEUE_STATS_CACHE_MS,
   * default 15 s; off under tests) and one recompute is shared by everyone
   * who asks meanwhile. Any ticket change Ticket Pulse broadcasts bumps the
   * workspace's version, so the next ask recomputes — the cards never stay
   * wrong after somebody acts. FreshService-side changes show within the TTL.
   */
  async getQueueStats(workspaceId, { createdWithin = null } = {}) {
    // Date window (QA 10-16 #7): '7d' | '30d' | '90d' trims finished history
    // from the all / resolved / deleted / noise counts exactly as the list does.
    const windowDays = createdWindowDays(createdWithin);
    const ttl = this.queueStatsTtlMs ?? queueStatsDefaultTtl();
    if (!ttl) return this._computeQueueStats(workspaceId, { windowDays });
    const versionKey = Number(workspaceId);
    const key = windowDays ? `${versionKey}:${windowDays}` : versionKey;
    const version = queueStatsVersion.get(versionKey) || 0;
    const hit = queueStatsCache.get(key);
    if (hit && hit.version === version && Date.now() - hit.at < ttl) return hit.value;
    const inflight = queueStatsInflight.get(key);
    if (inflight && inflight.version === version) return inflight.promise;
    // Perf Phase 1: inside the history floor, refresh only the open-work
    // counts and keep the previous history counts (see queueStatsHistoryFloor).
    const floor = this.queueStatsHistoryFloorMs ?? queueStatsHistoryFloor();
    const historyVersion = queueStatsHistoryVersion.get(versionKey) || 0;
    const reuse = floor && hit?.historyAt && hit.historyVersion === historyVersion && Date.now() - hit.historyAt < floor ? hit : null;
    const startedAt = Date.now();
    const promise = this._computeQueueStats(workspaceId, { windowDays, reuseHistory: reuse ? reuse.value : null })
      .then((value) => {
        // Only keep it if nothing changed while it was computing.
        if ((queueStatsVersion.get(versionKey) || 0) === version) {
          queueStatsCache.set(key, { value, version, at: Date.now(), historyAt: reuse ? reuse.historyAt : startedAt, historyVersion });
        }
        return value;
      })
      .finally(() => {
        if (queueStatsInflight.get(key)?.promise === promise) queueStatsInflight.delete(key);
      });
    queueStatsInflight.set(key, { promise, version });
    return promise;
  }

  async _computeQueueStats(workspaceId, { windowDays = null, reuseHistory = null } = {}) {
    const now = new Date();
    const endOfDay = new Date(now); endOfDay.setHours(23, 59, 59, 999);
    // Registry-resolved scopes (Phase 8b) so custom statuses count where their
    // base counts — one lookup for the whole stat batch, not one per count.
    const [openNames, openBaseNames, resolvedNames, closedNames, timezone] = await Promise.all([
      statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']),
      statusService.statusNamesForBase(workspaceId, 'Open'),
      statusService.statusNamesForBase(workspaceId, ['Resolved', 'Closed']),
      statusService.statusNamesForBase(workspaceId, 'Closed'),
      workspaceTimezone(workspaceId),
    ]);
    // Parked tickets are not open work (plans/PARKED_BUILD_PLAN.md) — every
    // count built on `open` leaves them out; they get their own card.
    const open = { workspaceId, isNoise: false, status: { in: openNames }, parkedUntil: null };
    // "Tickets this week/month/year" (Phase FC): same visible-queue base as
    // `all` plus a zoned createdAt floor — mirrors the created_* segment
    // where-clauses exactly so a card's count always equals its click.
    const visible = { workspaceId, isNoise: false, status: { notIn: ['Deleted', 'Spam'] } };

    const weekStart = zonedStartOfWeek(now, timezone);
    const monthStart = zonedStartOfMonth(now, timezone);
    const yearStart = zonedStartOfYear(now, timezone);
    const weekAhead = new Date(now.getTime() + 7 * 86400e3);
    const windowStart = windowDays ? createdWindowStart(`${windowDays}d`, now) : null;
    // Perf (1 Oct 2026): the twelve plain counts used to be twelve queries run
    // at once — one stats load held most of the 9-connection pool and the
    // Tickets page cards took 2.5–7 s at the morning peak. They are one
    // FILTERed scan now; on any error the per-count queries below still run.
    const scanArgs = { openNames, openBaseNames, resolvedNames, closedNames, now, endOfDay, weekStart, monthStart, yearStart, weekAhead, windowStart };
    const freshCounts = reuseHistory
      // Inside the history floor: open-work counts only, history from the last full scan.
      ? this._queueOpenWorkCounts(workspaceId, scanArgs)
        .then((openWork) => ({ ...Object.fromEntries(QUEUE_HISTORY_FIELDS.map((f) => [f, Number(reuseHistory[f]) || 0])), ...openWork }))
      : this._queueCountsOneScan(workspaceId, scanArgs);
    const [counts, awaitingIds, awaitingApproval, technicianOpen] = await Promise.all([
      freshCounts
        .catch((err) => {
          logger.warn(`Queue stats single scan failed (ws ${workspaceId}), using per-count queries: ${err.message}`);
          return this._queueCountsSeparate(workspaceId, { open, visible, openNames, openBaseNames, resolvedNames, closedNames, now, endOfDay, weekStart, monthStart, yearStart, weekAhead, windowStart });
        }),
      this._awaitingReplyTicketIds(workspaceId),
      // "Awaiting AI approval": unassigned Open/Pending tickets with a pending
      // human decision on their AI recommendation (drives the rail view count).
      prisma.ticket.count({
        where: { ...open, assignedTechId: null, pipelineRuns: { some: { status: 'completed', decision: 'pending_review' } } },
      }),
      // Per-technician OPEN workload (Open/Pending, non-noise). Returned as a
      // {techId: count} map — NOT sorted/ranked; the UI keeps its own order so
      // this reads as a workload signal, not a leaderboard (team-safe rule).
      prisma.ticket.groupBy({
        by: ['assignedTechId'],
        where: { ...open, assignedTechId: { not: null } },
        _count: { _all: true },
      }),
    ]);
    const {
      all, openCount, unassigned, dueToday, overdue, resolved, closed = 0, deleted, noise,
      createdThisWeek, createdThisMonth, createdThisYear, parked, parkedWakingWeek, unresolved = 0,
    } = counts;

    const byTechnician = {};
    for (const row of technicianOpen) {
      if (row.assignedTechId !== null) byTechnician[row.assignedTechId] = row._count._all;
    }
    // QA 10-16 #5: the "My open" (Open-base only) and "My tickets" (everything
    // still being worked: Open/Pending bases plus parked) view counts. Same
    // {techId: count} shape, same no-ranking rule; each mirrors its view's
    // list filter exactly (status=<names> with parkedSplit, + 'parked').
    const [techOpenOnly, techActive] = await Promise.all([
      Promise.resolve().then(() => prisma.ticket.groupBy({
        by: ['assignedTechId'],
        where: { ...open, status: { in: openBaseNames }, assignedTechId: { not: null } },
        _count: { _all: true },
      })).catch(() => null),
      Promise.resolve().then(() => prisma.ticket.groupBy({
        by: ['assignedTechId'],
        where: {
          workspaceId,
          isNoise: false,
          assignedTechId: { not: null },
          status: { notIn: ['Deleted', 'Spam'] },
          OR: [{ status: { in: openNames }, parkedUntil: null }, { parkedUntil: { not: null } }],
        },
        _count: { _all: true },
      })).catch(() => null),
    ]);
    const techMap = (rows) => {
      if (!Array.isArray(rows)) return undefined;
      const out = {};
      for (const row of rows) if (row?.assignedTechId !== null && row?.assignedTechId !== undefined) out[row.assignedTechId] = row._count?._all || 0;
      return out;
    };
    const byTechnicianOpenOnly = techMap(techOpenOnly);
    const byTechnicianActive = techMap(techActive);

    return {
      all,
      open: openCount,
      // "All unresolved" view (QA 11-09 #7): open work of everyone, parked included.
      unresolved,
      unassigned,
      awaiting: awaitingIds.length,
      awaitingApproval,
      dueToday,
      overdue,
      resolved,
      closed,
      deleted,
      noise,
      createdThisWeek,
      createdThisMonth,
      createdThisYear,
      byTechnician,
      // Which date window all / resolved / deleted / noise were counted in (null = all time).
      createdWithin: windowDays ? `${windowDays}d` : null,
      ...(byTechnicianOpenOnly ? { byTechnicianOpenOnly } : {}),
      ...(byTechnicianActive ? { byTechnicianActive } : {}),
      parked,
      parkedWakingWeek,
    };
  }

  /** The plain queue counts in ONE scan of the workspace's tickets (FILTER per count). */
  async _queueCountsOneScan(workspaceId, { openNames, openBaseNames, resolvedNames, closedNames = [], now, endOfDay, weekStart, monthStart, yearStart, weekAhead, windowStart = null }) {
    const ws = Number(workspaceId);
    // Date window (QA 10-16 #7): finished tickets created before it are left
    // out; tickets still being worked always count (same rule as the list).
    const win = windowStart ? Prisma.sql`(created_at >= ${windowStart} OR status = ANY(${openNames}))` : Prisma.sql`TRUE`;
    const rows = await prisma.$queryRaw`
      SELECT
        count(*) FILTER (WHERE NOT is_noise AND status NOT IN ('Deleted', 'Spam') AND ${win})::int AS "all",
        count(*) FILTER (WHERE NOT is_noise AND status = ANY(${openNames}) AND parked_until IS NULL)::int AS "openCount",
        count(*) FILTER (WHERE NOT is_noise AND status = ANY(${openNames}))::int AS "unresolved",
        count(*) FILTER (WHERE NOT is_noise AND status = ANY(${openNames}) AND parked_until IS NULL AND assigned_tech_id IS NULL)::int AS "unassigned",
        count(*) FILTER (WHERE NOT is_noise AND status = ANY(${openNames}) AND parked_until IS NULL AND status = ANY(${openBaseNames})
          AND ((due_by >= ${now} AND due_by <= ${endOfDay})
            OR (fr_due_by >= ${now} AND fr_due_by <= ${endOfDay} AND first_public_agent_reply_at IS NULL)))::int AS "dueToday",
        count(*) FILTER (WHERE NOT is_noise AND status = ANY(${openNames}) AND parked_until IS NULL AND status = ANY(${openBaseNames})
          AND (due_by < ${now} OR (fr_due_by < ${now} AND first_public_agent_reply_at IS NULL)))::int AS "overdue",
        count(*) FILTER (WHERE NOT is_noise AND status = ANY(${resolvedNames}) AND ${win})::int AS "resolved",
        count(*) FILTER (WHERE NOT is_noise AND status = ANY(${closedNames}) AND ${win})::int AS "closed",
        count(*) FILTER (WHERE status IN ('Deleted', 'Spam') AND ${win})::int AS "deleted",
        count(*) FILTER (WHERE is_noise AND ${win})::int AS "noise",
        count(*) FILTER (WHERE NOT is_noise AND status NOT IN ('Deleted', 'Spam') AND created_at >= ${weekStart})::int AS "createdThisWeek",
        count(*) FILTER (WHERE NOT is_noise AND status NOT IN ('Deleted', 'Spam') AND created_at >= ${monthStart})::int AS "createdThisMonth",
        count(*) FILTER (WHERE NOT is_noise AND status NOT IN ('Deleted', 'Spam') AND created_at >= ${yearStart})::int AS "createdThisYear",
        count(*) FILTER (WHERE NOT is_noise AND parked_until IS NOT NULL)::int AS "parked",
        count(*) FILTER (WHERE NOT is_noise AND parked_until IS NOT NULL AND parked_until <= ${weekAhead})::int AS "parkedWakingWeek"
      FROM tickets
      WHERE workspace_id = ${ws}`;
    const row = rows?.[0];
    if (!row) throw new Error('no row');
    return Object.fromEntries(Object.entries(row).map(([k, v]) => [k, Number(v) || 0]));
  }

  /**
   * Perf Phase 1: only the open-work counts of _queueCountsOneScan, read from
   * open/parked tickets alone (served by the (workspace_id, status) and parked
   * indexes) instead of the whole workspace. Same FILTER expressions, so the
   * numbers equal the full scan's.
   */
  async _queueOpenWorkCounts(workspaceId, { openNames, openBaseNames, now, endOfDay, weekAhead }) {
    const ws = Number(workspaceId);
    // Perf Phase 2D: two reads, each one index-shaped, instead of one OR that
    // only stays indexed while the planner can BitmapOr both arms:
    //  1. open work: `workspace_id = $ws AND status = ANY($open)` is exactly the
    //     (workspace_id, status) btree's prefix — an index/bitmap scan of the
    //     ~1.2k open IT rows, never the 98k-row workspace.
    //  2. parked: `workspace_id = $ws AND parked_until IS NOT NULL` matches the
    //     partial index on (workspace_id, parked_until) WHERE parked_until IS
    //     NOT NULL (20260924010000_ticket_parks, built out of band) — a handful
    //     of rows. Parked tickets stay Pending, so (2) is tiny either way.
    const [openRows, parkedRows] = await Promise.all([
      prisma.$queryRaw`
        SELECT
          count(*) FILTER (WHERE NOT is_noise AND parked_until IS NULL)::int AS "openCount",
          count(*) FILTER (WHERE NOT is_noise)::int AS "unresolved",
          count(*) FILTER (WHERE NOT is_noise AND parked_until IS NULL AND assigned_tech_id IS NULL)::int AS "unassigned",
          count(*) FILTER (WHERE NOT is_noise AND parked_until IS NULL AND status = ANY(${openBaseNames})
            AND ((due_by >= ${now} AND due_by <= ${endOfDay})
              OR (fr_due_by >= ${now} AND fr_due_by <= ${endOfDay} AND first_public_agent_reply_at IS NULL)))::int AS "dueToday",
          count(*) FILTER (WHERE NOT is_noise AND parked_until IS NULL AND status = ANY(${openBaseNames})
            AND (due_by < ${now} OR (fr_due_by < ${now} AND first_public_agent_reply_at IS NULL)))::int AS "overdue"
        FROM tickets
        WHERE workspace_id = ${ws} AND status = ANY(${openNames})`,
      prisma.$queryRaw`
        SELECT
          count(*) FILTER (WHERE NOT is_noise)::int AS "parked",
          count(*) FILTER (WHERE NOT is_noise AND parked_until <= ${weekAhead})::int AS "parkedWakingWeek"
        FROM tickets
        WHERE workspace_id = ${ws} AND parked_until IS NOT NULL`,
    ]);
    const row = openRows?.[0];
    if (!row) throw new Error('no row');
    return Object.fromEntries(Object.entries({ ...row, ...(parkedRows?.[0] || {}) }).map(([k, v]) => [k, Number(v) || 0]));
  }

  /** The same counts as separate queries — the fallback (and the reference the scan is checked against). */
  async _queueCountsSeparate(workspaceId, { open, visible, openNames = [], openBaseNames, resolvedNames, closedNames = [], now, endOfDay, weekStart, monthStart, yearStart, weekAhead, windowStart = null }) {
    const win = windowStart ? { OR: [{ createdAt: { gte: windowStart } }, { status: { in: openNames } }] } : {};
    const [all, openCount, unassigned, dueToday, overdue, resolved, closed, deleted, noise,
      createdThisWeek, createdThisMonth, createdThisYear, parked, parkedWakingWeek, unresolved] = await Promise.all([
      prisma.ticket.count({ where: { workspaceId, isNoise: false, status: { notIn: ['Deleted', 'Spam'] }, ...(windowStart ? { AND: [win] } : {}) } }),
      prisma.ticket.count({ where: open }),
      prisma.ticket.count({ where: { ...open, assignedTechId: null } }),
      // dueToday/overdue count Open-BASE tickets only: Pending-base statuses
      // pause the SLA clock, so a pending ticket is never "due" or "overdue".
      prisma.ticket.count({
        where: {
          ...open,
          status: { in: openBaseNames },
          OR: [
            { dueBy: { gte: now, lte: endOfDay } },
            { ...FIRST_RESPONSE_TRACKED, frDueBy: { gte: now, lte: endOfDay }, firstPublicAgentReplyAt: null },
          ],
        },
      }),
      prisma.ticket.count({
        where: {
          ...open,
          status: { in: openBaseNames },
          OR: [
            { dueBy: { lt: now } },
            { ...FIRST_RESPONSE_TRACKED, frDueBy: { lt: now }, firstPublicAgentReplyAt: null },
          ],
        },
      }),
      prisma.ticket.count({ where: { workspaceId, isNoise: false, status: { in: resolvedNames }, ...(windowStart ? { AND: [win] } : {}) } }),
      prisma.ticket.count({ where: { workspaceId, isNoise: false, status: { in: closedNames }, ...(windowStart ? { AND: [win] } : {}) } }),
      prisma.ticket.count({ where: { workspaceId, status: { in: ['Deleted', 'Spam'] }, ...(windowStart ? { AND: [win] } : {}) } }),
      prisma.ticket.count({ where: { workspaceId, isNoise: true, ...NOT_GROUPED_COPY, ...(windowStart ? { AND: [win] } : {}) } }),
      prisma.ticket.count({ where: { ...visible, createdAt: { gte: weekStart } } }),
      prisma.ticket.count({ where: { ...visible, createdAt: { gte: monthStart } } }),
      prisma.ticket.count({ where: { ...visible, createdAt: { gte: yearStart } } }),
      prisma.ticket.count({ where: { workspaceId, isNoise: false, parkedUntil: { not: null } } }).catch(() => 0),
      prisma.ticket.count({ where: { workspaceId, isNoise: false, parkedUntil: { not: null, lte: weekAhead } } }).catch(() => 0),
      // "All unresolved" (QA 11-09 #7): Open/Pending bases, parked included.
      prisma.ticket.count({ where: { workspaceId, isNoise: false, status: { in: openNames } } }).catch(() => 0),
    ]);
    return {
      all, openCount, unassigned, dueToday, overdue, resolved, closed, deleted, noise,
      createdThisWeek, createdThisMonth, createdThisYear, parked, parkedWakingWeek, unresolved,
    };
  }

  /** Clone a ticket into a new TP-born ticket (fields, not conversation). */
  async cloneTicket(ticketId, workspaceId, actor) {
    const source = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      include: { requester: { select: { id: true, email: true, name: true } } },
    });
    if (!source) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    if (!source.requester?.email && !source.requesterId) {
      throw new ValidationError('The source ticket has no requester to clone with');
    }
    const clone = await this.createTicket(workspaceId, {
      subject: `Copy of: ${source.subject || '(no subject)'}`.slice(0, 500),
      description: source.description || source.descriptionText || null,
      priority: source.priority || 2,
      requesterId: source.requesterId || undefined,
      requesterEmail: source.requester?.email || undefined,
      requesterName: source.requester?.name || undefined,
      internalCategoryId: source.internalCategoryId || null,
      internalSubcategoryId: source.internalSubcategoryId || null,
      groupId: source.groupId ? Number(source.groupId) : null,
      runAiTriage: false,
    }, actor);

    // Link the copy back to its source (QA 09-08). Clone used to create an
    // orphan — all three clones in production were linked to nothing, so the
    // relationship existed only in whoever-remembered's head. Best-effort:
    // a failed link must never cost the caller the ticket they just made.
    try {
      await prisma.ticketLink.upsert({
        where: { ticketId_relatedTicketId_kind: { ticketId: ticketId, relatedTicketId: clone.id, kind: 'related_to' } },
        update: {},
        create: {
          workspaceId, ticketId, relatedTicketId: clone.id, kind: 'related_to',
          createdBy: actor?.email || null,
        },
      });
      const cloneRef = clone.displayRef || `TP-${clone.nativeNumber || clone.id}`;
      await ticketActivityRepository.create({
        ticketId,
        activityType: 'cloned_into',
        performedBy: actor?.email || actor?.name || 'system',
        performedAt: new Date(),
        details: { cloneId: clone.id, cloneRef },
      }).catch(() => {});
    } catch (err) {
      logger.warn(`Clone link failed (non-fatal), ${ticketId} -> ${clone.id}: ${err.message}`);
    }

    return clone;
  }

  /**
   * `threadView: 'page'` (the ticket page's own route, perf Phase 2D): the
   * thread is the newest THREAD_PAGE_SIZE messages + the opening message + the
   * newest activity-feed rows, with explicit columns and `meta` (whitelisted
   * raw_payload keys) instead of raw_payload; `threadPage` says whether older
   * messages remain (GET /tickets/:id/thread?before= loads them). Without it
   * (API v1, resubmission) the thread is the legacy oldest-300 full rows.
   */
  async getTicket(ticketId, workspaceId, { reconcile: withReconcile = true, threadView = null } = {}) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      include: {
        ...TICKET_INCLUDE,
        assignmentEpisodes: {
          orderBy: { startedAt: 'asc' },
          include: { technician: { select: { id: true, name: true, photoUrl: true } } },
        },
        pipelineRuns: {
          orderBy: { createdAt: 'desc' },
          take: 10,
          select: {
            id: true, status: true, decision: true, triggerSource: true,
            assignedTechId: true, createdAt: true, decidedAt: true, syncStatus: true,
            recommendation: true, errorMessage: true, queuedReason: true, decidedByEmail: true,
          },
        },
      },
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);

    // Deleted/spam FreshService tickets vanish from the list API, so a ticket
    // trashed in FS after sync lingers as "Open" here. When a user opens an
    // FS-born, non-terminal ticket, verify it against FS in parallel and flip it
    // to Deleted/Spam immediately (best-effort — never blocks or fails the load).
    // Covers FS-born tickets (deleted/spam detection) AND TP-born mirrored
    // tickets (pull a FreshService-side closure back) — reconcileSingleTicket
    // branches by origin.
    const NON_TERMINAL = !['Closed', 'Resolved', 'closed', 'resolved', 'Deleted', 'Spam', '4', '5'].includes(String(ticket.status));
    // FreshService switch: an adopted ticket's FS id is a tombstone (never
    // reconciled or read), and an Off workspace calls FreshService for nothing.
    const fsCandidate = withReconcile && Boolean(ticket.freshserviceTicketId) && !isAdopted(ticket);
    const wantsClosedRefresh = fsCandidate && !NON_TERMINAL && closedFsRefreshWanted(ticket, withReconcile) && closedFsRefreshDue(ticket.id);
    const fsReadable = (fsCandidate && NON_TERMINAL) || wantsClosedRefresh
      ? await fsGate(workspaceId, 'reconcile')
      : false;
    const shouldReconcile = fsReadable && NON_TERMINAL;

    // The FreshService reconcile runs in the BACKGROUND (not awaited) so the page
    // never waits on a FS round-trip. If it flips the status (deleted/closed in
    // FS), reconcileSingleTicket broadcasts a ticket-change and the open page
    // picks it up via its (debounced) SSE refetch. This keeps the load fast.
    if (shouldReconcile) {
      import('./syncService.js')
        .then(({ default: syncService }) => syncService.reconcileSingleTicket(ticket.id, workspaceId))
        .catch(() => null);
      // Fresh FS-side conversation entries (requester replied in FreshService
      // — QA 07-06 #4). Background, like the status reconcile; new entries
      // broadcast a ticket-change so the open page refetches.
      if (ticket.origin === TICKET_ORIGIN.TICKETPULSE) {
        mirrorService.reconcileTicket(ticket.id, workspaceId).catch(() => null);
      } else {
        this._refreshFsBornThread(ticket).catch(() => null);
      }
    } else if (fsReadable && wantsClosedRefresh) {
      // QA 11-06 #2: a closed FS-born ticket was never refreshed on open, so the
      // files on its original e-mail (ticket-level attachments, only in the FS
      // ticket detail) never reached Ticket Pulse: TP 18853 showed no invoice PDF.
      // Once per ticket every few hours; background, like the open refresh.
      this._refreshFsBornThread(ticket).catch(() => null);
    }
    const paged = threadView === 'page';
    const [threadRows, activities, approvals, attachments, pinnedCards] = await Promise.all([
      paged
        ? ticketThreadRepository.listThreadView(ticket.id)
        : ticketThreadRepository.listForTicket(ticket.id, { limit: 300 }),
      // 200 (was 50, TU-2): machine rows (sync echo, reconcile flaps) used to
      // evict the human ones from the History tab; the UI now hides machine
      // kinds by default, so it needs the deeper window.
      prisma.ticketActivity.findMany({
        where: { ticketId: ticket.id },
        orderBy: { performedAt: 'desc' },
        take: 200,
      }),
      prisma.ticketApproval.findMany({
        where: { ticketId: ticket.id },
        orderBy: { id: 'desc' },
        select: {
          id: true, status: true, approverEmail: true, approverName: true,
          requestedBy: true, requestNote: true, requestNoteHtml: true, decisionNote: true, decisionNoteHtml: true,
          clarificationLog: true,
          decidedAt: true, decidedVia: true, createdAt: true,
          requestGroupId: true,
          tier: true, amount: true, amountCurrency: true, isFinal: true, escalationLog: true,
          conditionNote: true, conditionNoteHtml: true, conditions: true, closeReason: true,
          approvalCategory: { select: { id: true, name: true, tiers: true, hasAmount: true, amountCurrency: true, managerEmails: true } },
        },
      }),
      prisma.ticketAttachment.findMany({
        where: { ticketId: ticket.id },
        orderBy: { id: 'asc' },
        select: {
          id: true, fileName: true, contentType: true, sizeBytes: true,
          threadEntryId: true, source: true, uploadedBy: true, createdAt: true,
          ...ATTACHMENT_NAME_SELECT,
        },
      }).then((rows) => markRecurring(ticket.workspaceId, rows))
        // 4.4.08: displayName / originalName / nameSource / nameDetails.
        .then((rows) => (Array.isArray(rows) ? rows.map(withAttachmentNameFields) : rows)),
      // Active pinned workflow cards (field cards) — dismissed ones stay in the
      // table for re-run bookkeeping but never ship to the client. Pinned
      // internal notes (kind 'note', QA 12-07 #1) never ride here: this shape
      // also feeds API v1. The internal ticket route (page and agent-only peek)
      // adds them as `pinnedNotes` (ticketPinnedNoteService.listForTicket).
      prisma.ticketPinnedCard.findMany({
        where: { ticketId: ticket.id, dismissedAt: null, kind: { not: 'note' } },
        orderBy: { id: 'asc' },
        select: { id: true, kind: true, payload: true, createdAt: true },
      }),
    ]);
    const thread = paged ? [...(threadRows?.entries || []), ...(threadRows?.activity || [])] : threadRows;
    // The paged thread does not hold every message, so the page can no longer
    // tell an internal note's file from a public message's by looking the
    // entry up. Each file says it itself (perf Phase 2D review).
    const shownAttachments = paged ? await this._withAttachmentPrivacy(ticket.id, workspaceId, attachments) : attachments;

    const incomingByTicket = await this._lastPublicEntryIncoming([ticket.id]);
    // The FreshService copy of a Ticket Pulse-born ticket only echoes what was said here.
    const shownThread = ticket.origin === TICKET_ORIGIN.TICKETPULSE ? (thread || []).filter((e) => !isMirrorEcho(e)) : thread;
    const resolvedThread = await this._resolveThreadActors(shownThread, workspaceId, ticket.requester);
    // Merged-away tickets carry a pointer to their target for the banner.
    const mergedInto = await import('./ticketMergeService.js')
      .then(({ default: svc }) => svc.mergedInto(ticket.id, workspaceId))
      .catch(() => null);
    // QA 10-28 #4: a grouped copy says where it went instead of "Flagged as noise".
    const groupedInto = String(ticket.noiseRuleMatched || '').startsWith('Grouped:')
      ? await this._groupedInto(ticket.id, workspaceId)
      : null;
    const detailStatusSets = await statusService.baseStatusSets(workspaceId);
    // QA 12-18 #4: a family parent says so (the assignee picker confirms a move away from the owner).
    const familyParent = await import('./familyParentGuard.js')
      .then(({ familyParentInfo }) => familyParentInfo(ticket.id, workspaceId))
      .catch(() => null);

    return {
      ...ticket,
      mergedInto,
      groupedInto,
      familyParent: familyParent
        ? { kind: familyParent.kind, personName: familyParent.personName, ownerTechId: familyParent.ownerTechId, ownerName: familyParent.ownerName }
        : null,
      tagLinks: undefined,
      tags: ticketTags(ticket),
      displayRef: ticketDisplayRef(ticket),
      isExternal: isExternalRequester(ticket.requester?.email, await workspaceInternalDomains(workspaceId)),
      // Default outbound reply subject (Phase SN4) — null for FS-born
      // tickets, where FreshService composes it.
      replySubjectDefault: replySubjectDefault(ticket, await refPositionFor(workspaceId)),
      // Which system mails requester replies on this ticket (17 Sep 2026): the
      // composer says so instead of guessing from the origin.
      replyLane: ticket.origin === TICKET_ORIGIN.TICKETPULSE || (await isFsBornRepliesViaTicketPulseEnabled(workspaceId)) ? 'ticketpulse' : 'freshservice',
      // The original e-mail kept beside a reply (inline answers, 20 Nov 2026) is
      // fetched on demand (GET /tickets/:id/entries/:entryId/original), not shipped here.
      thread: Array.isArray(resolvedThread) ? resolvedThread.map(withoutOriginalBody) : resolvedThread,
      ...(paged ? { threadPage: threadRows?.page || null } : {}),
      // Every row carries actorKind (explicit details.actorKind or the
      // read-time heuristic for legacy rows) so the History tab can chip +
      // filter without re-deriving.
      activities: (activities || []).map((a) => ({ ...a, actorKind: deriveActorKind(a) })),
      // QA 11-23 item 2: "Why this priority" — the latest priority_changed row
      // that still describes the current priority, else the assessment rationale.
      priorityReason: priorityReasonFrom(ticket, activities || []),
      // 8 Dec 2026: "Back from <team> · <writer> wrote to IT on <date>" while
      // the ticket is open after a hand-back (handBackService).
      handBack: handBackFromActivities(activities || [], ticket, {
        closed: detailStatusSets?.terminal?.has(ticket.status) === true || ['Resolved', 'Closed', 'Deleted', 'Spam'].includes(String(ticket.status)),
      }),
      approvals: (approvals || []).map((a) => { const e = earlierConditionsFor(a, approvals); return e ? { ...a, earlierConditions: e } : a; }),
      attachments: shownAttachments,
      pinnedCards,
      latestPipelineRun: ticket.pipelineRuns?.[0] || null,
      stateChip: deriveStateChip(ticket, incomingByTicket.get(ticket.id) === true, detailStatusSets),
      // Queue "State" (Phase QX): FS-style "who acts next" — see deriveQueueState.
      state: deriveQueueState(ticket, incomingByTicket.get(ticket.id) === true, detailStatusSets, { lastAgentReplyAt: incomingByTicket.lastAgentReplyAt?.get(ticket.id) }),
      lastActivityAt: ticket.lastRealActivityAt || ticket.freshserviceUpdatedAt || ticket.updatedAt,
    };
  }

  /**
   * Each ticket file with `isPrivate`: true when it came on an entry only the
   * team saw (internal note, forward, "Reply to <name>", anything private —
   * _privateEntryIds, the rule the forward route enforces), false for the
   * description's files and public messages'. An entry that no longer exists,
   * or a failed lookup, reads as private (fail safe). One indexed read of the
   * entries that carry files.
   */
  async _withAttachmentPrivacy(ticketId, workspaceId, attachments) {
    if (!Array.isArray(attachments) || !attachments.length) return attachments;
    // The forward route's own rule (a failed lookup counts every entry private).
    const privateIds = await this._privateEntryIds(ticketId, workspaceId, attachments.map((a) => a?.threadEntryId));
    return attachments.map((a) => (a?.threadEntryId === null || a?.threadEntryId === undefined
      ? { ...a, isPrivate: false }
      : { ...a, isPrivate: privateIds.has(Number(a.threadEntryId)) }));
  }

  /**
   * "Load earlier messages" on the ticket page (perf Phase 2D): the page of
   * messages just older than `before`, in the same shape as getTicket's paged
   * thread (actors resolved, mirror echoes left out). `before` is required.
   */
  async getThreadPage(ticketId, workspaceId, { before, limit } = {}) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      select: { id: true, origin: true, requester: { select: { name: true, email: true } } },
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    if (!decodeThreadCursor(before)) throw new ValidationError('before must be the cursor the ticket page was given');
    const { entries, activity = [], page } = await ticketThreadRepository.listThreadView(ticket.id, { before, limit, withActivity: false });
    // The page's range also brings the History-only rows (system lines) along.
    const rows = [...entries, ...activity];
    const shown = ticket.origin === TICKET_ORIGIN.TICKETPULSE ? rows.filter((e) => !isMirrorEcho(e)) : rows;
    const resolved = await this._resolveThreadActors(shown, workspaceId, ticket.requester);
    return { entries: resolved, page };
  }

  /**
   * The whole e-mail behind a requester reply whose quoted history was trimmed
   * at sync (FreshService body kept in raw_payload.body). The page used to get
   * it inside every thread row; it now asks on "Show the full e-mail".
   */
  async getQuotedOriginal(ticketId, workspaceId, entryId) {
    const id = Number(entryId);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError('Invalid entry id');
    const rows = await prisma.$queryRaw`
      SELECT e.id, e.raw_payload->>'body' AS html
      FROM ticket_thread_entries e
      WHERE e.id = ${id} AND e.ticket_id = ${Number(ticketId)} AND e.workspace_id = ${Number(workspaceId)}
        AND (e.raw_payload->>'tpQuotedHistoryTrimmed') = 'true'`;
    const row = rows?.[0];
    if (!row?.html) throw new NotFoundError('No full e-mail is stored for this message');
    return { entryId: Number(row.id), html: row.html };
  }

  /**
   * Counts the ticket page shows on closed tabs and in the header, so the tab
   * data itself loads only when its tab opens (perf Phase 2D): related tickets
   * (distinct tickets over every link, parent/child included — what the
   * Related tab lists), open tasks, and the requester's other tickets (the
   * list's base scope, as relatedTickets counts them). Never throws.
   */
  async detailSideCounts(ticket, workspaceId) {
    const ticketId = Number(ticket?.id);
    if (!ticketId) return null;
    const soft = (fn, fallback) => Promise.resolve().then(fn).catch(() => fallback);
    const [links, openTasks, sameRequesterCount] = await Promise.all([
      soft(() => prisma.ticketLink.findMany({
        where: { workspaceId, OR: [{ ticketId }, { relatedTicketId: ticketId }] },
        select: { ticketId: true, relatedTicketId: true },
      }), null),
      soft(() => prisma.ticketTask.count({ where: { ticketId, workspaceId, status: { not: 'done' } } }), null),
      ticket.requesterId
        ? soft(() => prisma.ticket.count({
          where: { workspaceId, requesterId: ticket.requesterId, id: { not: ticketId }, isNoise: false, status: { notIn: ['Deleted', 'Spam'] } },
        }), null)
        : 0,
    ]);
    const others = Array.isArray(links)
      ? new Set(links.map((l) => (l.ticketId === ticketId ? l.relatedTicketId : l.ticketId)).filter((id) => id && id !== ticketId))
      : null;
    return {
      relationCounts: {
        links: others ? others.size : null,
        openTasks: Number.isFinite(openTasks) ? openTasks : null,
      },
      sameRequesterCount: Number.isFinite(sameRequesterCount) ? sameRequesterCount : null,
    };
  }

  /**
   * Dismiss a pinned workflow card (any agent, ticket-level). Idempotent — a
   * second dismiss is a no-op success. The row is KEPT (dismissed_at stamped)
   * so the workflow's next re-run can revive it via its upsert; the dismissal
   * is audited on the ticket activity trail.
   */
  async dismissPinnedCard(ticketId, workspaceId, cardId, actor = null) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      select: { id: true, workspaceId: true, origin: true, status: true, assignedTechId: true, nativeNumber: true, freshserviceTicketId: true },
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);

    const id = Number(cardId);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError('Invalid pinned card id');
    const card = await prisma.ticketPinnedCard.findFirst({ where: { id, ticketId: ticket.id } });
    // A pinned internal note (QA 12-07 #1) is unpinned through its own route,
    // never dismissed here.
    if (!card || card.kind === 'note') throw new NotFoundError('Pinned card not found on this ticket');
    if (card.dismissedAt) {
      return { dismissed: true, alreadyDismissed: true, cardId: card.id };
    }

    await prisma.ticketPinnedCard.update({
      where: { id: card.id },
      data: { dismissedAt: new Date(), dismissedBy: actor?.email || null },
    });
    await ticketActivityRepository.create({
      ticketId: ticket.id,
      activityType: 'pinned_card_dismissed',
      performedBy: actor?.name || actor?.email || 'Ticket Pulse',
      performedAt: new Date(),
      details: { cardId: card.id, kind: card.kind, workflowId: card.workflowId || null },
    }).catch(() => null);

    this._broadcast(workspaceId, 'pinned-card', ticket, { cardId: card.id });
    return { dismissed: true, cardId: card.id };
  }

  /**
   * Replace a ticket's tag set (gap plan Phase 1). Tags are a TP-side layer:
   * valid for BOTH origins and never written back to FreshService. Only active
   * workspace tags may be linked; the diff is audited.
   */
  async setTags(ticketId, workspaceId, tagIds, actor = null) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      select: { id: true, tagLinks: { select: { tagId: true } } },
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);

    const wanted = [...new Set((Array.isArray(tagIds) ? tagIds : []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
    const valid = wanted.length
      ? await prisma.ticketTag.findMany({ where: { id: { in: wanted }, workspaceId, isActive: true }, select: { id: true, name: true } })
      : [];
    if (valid.length !== wanted.length) throw new ValidationError('One or more tags do not exist in this workspace');

    const current = new Set(ticket.tagLinks.map((l) => l.tagId));
    const toAdd = valid.filter((t) => !current.has(t.id));
    const toRemove = [...current].filter((id) => !wanted.includes(id));
    if (!toAdd.length && !toRemove.length) return { changed: false, tags: await this._ticketTagList(ticketId) };

    await prisma.$transaction([
      ...(toRemove.length ? [prisma.ticketTagLink.deleteMany({ where: { ticketId, tagId: { in: toRemove } } })] : []),
      ...(toAdd.length ? [prisma.ticketTagLink.createMany({
        data: toAdd.map((t) => ({ ticketId, tagId: t.id, createdBy: actor?.email || null })),
        skipDuplicates: true,
      })] : []),
    ]);

    const removedNames = toRemove.length
      ? (await prisma.ticketTag.findMany({ where: { id: { in: toRemove } }, select: { name: true } })).map((t) => t.name)
      : [];
    await ticketActivityRepository.create({
      ticketId,
      activityType: 'tags_changed',
      performedBy: actor?.email || 'system',
      details: { added: toAdd.map((t) => t.name), removed: removedNames },
    }).catch(() => null);

    const fresh = await prisma.ticket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        origin: true,
        status: true,
        assignedTechId: true,
        nativeNumber: true,
        freshserviceTicketId: true,
        subject: true,
        priority: true,
        customFields: true,
        internalCategory: { select: { name: true } },
        internalSubcategory: { select: { name: true } },
      },
    });
    if (fresh) this._broadcast(workspaceId, 'tags', fresh);
    const finalTags = await this._ticketTagList(ticketId);
    // Outbound webhooks (gap plan 2 P3): tags_changed doesn't ride the
    // lifecycle pipeline, so dispatch directly. Payload mirrors
    // webhookPayloadFromContext: category/subcategory NAMES + customFields
    // (FR 08-05 Phase 1b).
    if (fresh) {
      import('./webhookDispatchService.js').then(({ dispatchWebhookEvent }) => {
        dispatchWebhookEvent(workspaceId, 'ticket.tags_changed', {
          ticket: {
            id: fresh.id,
            ref: ticketDisplayRef(fresh),
            subject: fresh.subject,
            status: fresh.status,
            priority: fresh.priority,
            origin: fresh.origin,
            tags: finalTags.map((t) => t.name),
            category: fresh.internalCategory?.name || null,
            subcategory: fresh.internalSubcategory?.name || null,
            customFields: fresh.customFields || {},
          },
          extra: { added: toAdd.map((t) => t.name), removed: removedNames },
        });
      }).catch(() => {});
    }
    return { changed: true, tags: finalTags };
  }

  async _ticketTagList(ticketId) {
    const links = await prisma.ticketTagLink.findMany({
      where: { ticketId },
      select: { tag: { select: { id: true, name: true, color: true } } },
    });
    return links.map((l) => l.tag).sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * FreshService conversation entries often carry only the author's FS user id
   * (no name/email), so agent notes synced from FS render as "Unknown". Resolve
   * those against our synced technicians (by FS id, then email) so the author
   * matches one-to-one; incoming/requester entries fall back to the requester's
   * name. Read-time enrichment — fixes historical rows without a re-sync.
   */
  async _resolveThreadActors(thread, workspaceId, requester) {
    if (!Array.isArray(thread) || thread.length === 0) return thread;
    // Raw RFC-822 headers ('"Name" <addr>') stored as actor names by older
    // syncs count as unresolved too — they render as quoted junk with a
    // wrong avatar (QA 07-08).
    const isRawHeader = (v) => /<[^<>]*@[^<>]*>/.test(String(v || ''));
    // A bare email as the display name is just as unresolved as a raw header —
    // FS often reports third-party repliers (cc'd colleagues on a shared-mailbox
    // ticket) by address only, even when we know the person (QA 07-10, #34136).
    const isBareEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v || '').trim());
    const needsName = (e) => {
      const n = String(e.actorName || '').trim();
      return !n || n.toLowerCase() === 'unknown' || isRawHeader(n) || isBareEmail(n);
    };
    // Entries carrying an FS user id get resolved against our technicians even
    // when a name is present — the id is authoritative, and matching it also
    // repairs actorEmail (shared-mailbox sends) so the avatar photo works.
    const toResolve = thread.filter((e) => needsName(e) || e.actorFreshserviceId !== null);
    if (toResolve.length === 0) return thread;

    const fsIds = [...new Set(toResolve.map((e) => e.actorFreshserviceId).filter((v) => v !== null).map((v) => BigInt(v)))];
    const emails = [...new Set(toResolve.filter(needsName).map((e) => String(e.actorEmail || '').toLowerCase()).filter(Boolean))];
    if (fsIds.length === 0 && emails.length === 0) {
      // Nothing to match on except requester fallback for incoming entries.
      const reqNameOnly = requester?.name || null;
      if (!reqNameOnly) return thread;
      return thread.map((e) => (needsName(e) && (e.incoming === true || e.authorType === 'requester')
        ? { ...e, actorName: reqNameOnly } : e));
    }

    const orClauses = [];
    if (fsIds.length) orClauses.push({ freshserviceId: { in: fsIds } });
    if (emails.length) orClauses.push({ email: { in: emails } });
    const techs = await prisma.technician.findMany({
      where: { workspaceId, OR: orClauses },
      select: { freshserviceId: true, email: true, name: true },
    });
    const byFsId = new Map();
    const byEmail = new Map();
    for (const t of techs) {
      if (t.freshserviceId !== null) byFsId.set(String(t.freshserviceId), t);
      if (t.email) byEmail.set(t.email.toLowerCase(), t);
    }
    // Non-technician participants (cc'd colleagues, third-party repliers) live
    // in the requesters table — resolve them there so a known person never
    // renders as a bare email address.
    const reqByFsId = new Map();
    const reqByEmail = new Map();
    if (fsIds.length || emails.length) {
      const people = await prisma.requester.findMany({
        where: { OR: orClauses },
        select: { freshserviceId: true, email: true, name: true },
      });
      for (const r of people) {
        if (!r.name || isBareEmail(r.name)) continue; // a stored email-as-name helps nobody
        if (r.freshserviceId !== null) reqByFsId.set(String(r.freshserviceId), r);
        if (r.email) reqByEmail.set(r.email.toLowerCase(), r);
      }
    }
    const reqName = requester?.name || null;

    return thread.map((e) => {
      let match = null;
      if (e.actorFreshserviceId !== null) match = byFsId.get(String(e.actorFreshserviceId));
      if (!match && needsName(e) && e.actorEmail && !isRawHeader(e.actorEmail)) {
        match = byEmail.get(String(e.actorEmail).toLowerCase());
      }
      if (match) {
        // Channel ≠ identity: an agent who replies by EMAIL arrives as an
        // FS "incoming" conversation and used to render as the requester
        // (QA 07-08, #232092/Mehdi). The roster match is authoritative —
        // stamp authorType 'agent' so the UI sides the message correctly.
        // Exception: when the matched technician IS the ticket's requester
        // (agents file tickets too), their messages stay requester-side.
        const isTicketRequester = requester?.email && match.email
          && String(match.email).toLowerCase() === String(requester.email).toLowerCase();
        return {
          ...e,
          actorName: match.name,
          actorEmail: match.email || e.actorEmail || null,
          authorType: isTicketRequester ? (e.authorType || 'requester') : 'agent',
        };
      }
      if (!needsName(e)) return e;
      // No technician match, but a raw header still holds a usable display
      // name/address — show that instead of the quoted junk.
      if (isRawHeader(e.actorName)) {
        const raw = String(e.actorName);
        const headerMatch = raw.match(/^"?([^"<]*)"?\s*<([^>]+)>$/);
        if (headerMatch) {
          const cleanName = headerMatch[1].trim().replace(/^['"]+|['"]+$/g, '');
          const cleanEmail = headerMatch[2].trim().toLowerCase();
          return {
            ...e,
            actorName: cleanName || cleanEmail,
            actorEmail: (e.actorEmail && !isRawHeader(e.actorEmail)) ? e.actorEmail : cleanEmail,
          };
        }
      }
      // Known non-technician person (requesters table) — by FS contact id,
      // then email. Covers third-party repliers on someone else's ticket.
      let person = null;
      if (e.actorFreshserviceId !== null) person = reqByFsId.get(String(e.actorFreshserviceId));
      if (!person && e.actorEmail && !isRawHeader(e.actorEmail)) {
        person = reqByEmail.get(String(e.actorEmail).toLowerCase());
      }
      if (person) return { ...e, actorName: person.name, actorEmail: e.actorEmail || person.email || null };
      // Ticket-requester fallback — ONLY when the entry isn't attributable to
      // someone else (no email, or the requester's own email). Previously this
      // could stamp the requester's name onto a third party's reply.
      if ((e.incoming === true || e.authorType === 'requester') && reqName
        && (!e.actorEmail || String(e.actorEmail).toLowerCase() === String(requester?.email || '').toLowerCase())) {
        return { ...e, actorName: reqName };
      }
      // TP-authored notes mirrored into FS carry the "[Ticket Pulse]" marker but
      // sync back under the FS service account (not a technician) — label them.
      if (/^\s*\[ticket pulse\]/i.test(String(e.bodyText || e.content || ''))) {
        return { ...e, actorName: 'Ticket Pulse' };
      }
      // System-authored private notes with no actor identity at all — FS
      // workflow automations, the legacy Ticket Analyzer, our own pipeline
      // notes — used to render as "Unknown" (QA 07-13 #3, e.g. #179369).
      // They're the product speaking; label them so.
      if (e.isPrivate === true && !e.actorEmail && e.actorFreshserviceId === null) {
        return { ...e, actorName: 'Ticket Pulse', authorType: e.authorType || 'system' };
      }
      return e;
    });
  }

  /**
   * Bulk edit by QUERY (gap plan P2.2): apply one action to every ticket
   * matching the current filter — not just the visible page. Two-step:
   * `preview: true` returns the counts for the confirm dialog; the apply call
   * passes `expectedTotal` back so a changed queue can't be edited blind.
   * Capped hard; each ticket goes through the normal audited write paths.
   */
  async bulkByQuery(workspaceId, { query = {}, action, preview = false, expectedTotal = null }, actor) {
    const BULK_CAP = 500;
    const where = await this.buildListWhere(workspaceId, query);

    const matching = await prisma.ticket.findMany({
      where,
      select: { id: true, origin: true, status: true, nativeNumber: true, freshserviceTicketId: true },
      orderBy: { id: 'asc' },
      take: BULK_CAP + 1,
    });
    if (matching.length > BULK_CAP) {
      throw new ValidationError(`This filter matches more than ${BULK_CAP} tickets — narrow it down before bulk-editing`);
    }

    const type = action?.type;
    if (!['assign', 'status', 'add_tags', 'remove_tags', 'set_category'].includes(type)) {
      throw new ValidationError('Bulk action must be assign, status, add_tags, remove_tags, or set_category');
    }
    // One hand-back reason for a bulk release — reject a bad one up front, not per ticket.
    // QA 10-16 item 1: a bulk move to a person may carry one reason too (it
    // applies to the tickets that had someone else on them).
    if (type === 'assign' && action.handBack) {
      normalizeHandBack(action.handBack, { kind: action.value ? HAND_BACK_KINDS.REASSIGN : HAND_BACK_KINDS.UNASSIGN });
    }
    // Tags are TP-side (both origins); field mutations are TP-born only.
    const TAG_ACTIONS = new Set(['add_tags', 'remove_tags']);
    const editable = TAG_ACTIONS.has(type) ? matching : matching.filter((t) => t.origin === TICKET_ORIGIN.TICKETPULSE);
    const skippedFsBorn = matching.length - editable.length;

    if (preview) {
      return { preview: true, total: matching.length, editable: editable.length, skippedFsBorn };
    }
    if (expectedTotal !== null && Number(expectedTotal) !== matching.length) {
      throw new ValidationError(`The queue changed since you confirmed (${matching.length} now match, you confirmed ${expectedTotal}) — re-run the bulk edit`);
    }

    const failed = [];
    let applied = 0;
    // QA 12-18 #4 (review round 1): a bulk assign leaves family parents with
    // the Comings & Goings owner and says how many (no per-ticket confirm here).
    let familyKept = 0;
    const familyParents = type === 'assign'
      ? await import('./familyParentGuard.js').then(({ familyParentsByTicket }) => familyParentsByTicket(editable.map((t) => t.id), workspaceId)).catch(() => new Map())
      : new Map();
    const target = type === 'assign' && action.value ? Number(action.value) : null;
    for (const t of editable) {
      const fam = familyParents.get(t.id);
      if (fam && target !== fam.ownerTechId) { familyKept += 1; continue; }
      try {
        if (type === 'assign') {
          await this.assignTicket(t.id, workspaceId, action.value ? Number(action.value) : null, actor, {
            // assignTicket keeps it only where the assignee really changes
            // from one person to another (or is cleared).
            handBack: action.handBack || null,
            allowAssignableOnly: true,
          });
        } else if (type === 'status') {
          await this.changeStatus(t.id, workspaceId, String(action.value), actor);
        } else if (type === 'add_tags' || type === 'remove_tags') {
          const current = await prisma.ticketTagLink.findMany({ where: { ticketId: t.id }, select: { tagId: true } });
          const delta = new Set((action.value || []).map(Number));
          const wanted = type === 'add_tags'
            ? [...new Set([...current.map((l) => l.tagId), ...delta])]
            : current.map((l) => l.tagId).filter((id) => !delta.has(id));
          await this.setTags(t.id, workspaceId, wanted, actor);
        } else if (type === 'set_category') {
          await this.updateTicketFields(t.id, workspaceId, {
            internalCategoryId: action.value ? Number(action.value) : null,
          }, actor);
        }
        applied += 1;
      } catch (err) {
        failed.push({ ref: ticketDisplayRef(t), message: err.message });
      }
    }

    await ticketActivityRepository.create({
      ticketId: editable[0]?.id || matching[0]?.id || 0,
      activityType: 'bulk_edit',
      performedBy: actor?.email || 'system',
      details: { type, value: action.value ?? null, total: matching.length, applied, skippedFsBorn, failedCount: failed.length, ...(familyKept ? { familyKept } : {}) },
    }).catch(() => null);

    return {
      total: matching.length, applied, skippedFsBorn, failed,
      familyKept,
      ...(familyKept ? { familyKeptMessage: `${familyKept} family ticket${familyKept === 1 ? '' : 's'} left with ${familyKept === 1 ? 'its' : 'their'} owner` } : {}),
    };
  }

  /**
   * Reference data for the ticket composer / filters.
   *
   * Perf Phase 1 (6 Dec 2026): every ticket page and detail asks for this, and
   * it read ~16 tables plus a source groupBy over the whole workspace. It is
   * kept per workspace for 60 s (one build shared by concurrent asks); any
   * successful settings-type write clears it (httpPerf.invalidateOnWrites).
   * Technician photos are no longer in it — see getTechnicianPhotos.
   */
  async getMeta(workspaceId) {
    const ttl = this.metaCacheTtlMs ?? (process.env.NODE_ENV === 'test' ? 0 : TICKET_META_TTL_MS);
    if (!ttl) return this._buildMeta(workspaceId);
    const key = Number(workspaceId);
    const generation = ticketMetaGeneration;
    const hit = ticketMetaCache.get(key);
    if (hit?.value && hit.generation === generation && Date.now() - hit.at < ttl) return hit.value;
    if (hit?.pending && hit.generation === generation) return hit.pending;
    const pending = this._buildMeta(workspaceId);
    ticketMetaCache.set(key, { pending, generation });
    try {
      const value = await pending;
      // Only keep it if nothing was invalidated while it was building.
      if (ticketMetaGeneration === generation) ticketMetaCache.set(key, { value, generation, at: Date.now() });
      else if (ticketMetaCache.get(key)?.pending === pending) ticketMetaCache.delete(key);
      return value;
    } catch (err) {
      if (ticketMetaCache.get(key)?.pending === pending) ticketMetaCache.delete(key);
      throw err;
    }
  }

  /**
   * Perf Phase 1: technician photos for the web app's avatars, as
   * [{ id, photoUrl }] (every technician of the workspace that has one). The
   * route serves it with a private 10-minute cache + ETag, so the base64 data
   * crosses the wire once instead of inside every meta and list response.
   */
  async getTechnicianPhotos(workspaceId) {
    const rows = await prisma.technician.findMany({
      where: { workspaceId, photoUrl: { not: null } },
      select: { id: true, name: true, photoUrl: true },
      orderBy: { id: 'asc' },
    });
    // `name` comes first so demo mode keys each fake face on the person's
    // name, exactly as it does on the other pages' rows.
    return rows.filter((r) => r.photoUrl).map((r) => ({ id: r.id, name: r.name || null, photoUrl: r.photoUrl }));
  }

  async _buildMeta(workspaceId) {
    const [workspace, groups, technicians, categories, sourceRows, approvalCategories, tags, categoryGroupLinks, impactUsage, statusDefs, queueCards, ticketFormConfig, accessRows, aiCfg] = await Promise.all([
      this._getWorkspace(workspaceId),
      prisma.group.findMany({
        where: { workspaceId, isActive: true },
        select: { id: true, freshserviceId: true, name: true, origin: true },
        orderBy: { name: 'asc' },
      }),
      // No photoUrl (perf Phase 1): avatars come from getTechnicianPhotos.
      prisma.technician.findMany({
        where: { workspaceId, isActive: true },
        select: { id: true, name: true, email: true, origin: true },
        orderBy: { name: 'asc' },
      }),
      prisma.competencyCategory.findMany({
        where: { workspaceId, isActive: true },
        select: { id: true, name: true, parentId: true, sortOrder: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      prisma.ticket.groupBy({
        by: ['source'],
        where: { workspaceId, source: { not: null } },
        _count: { _all: true },
      }),
      prisma.approvalCategory.findMany({
        where: { workspaceId, isActive: true },
        // Approvals v2/v3: the tier chain and the amount flag drive the request
        // modal — without `tiers` here every category looked single-tier and a
        // tier-1 approver was told they were "the only approver on every tier".
        select: { id: true, name: true, description: true, managerEmails: true, tiers: true, hasAmount: true, amountCurrency: true, gatesHardware: true },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      }),
      prisma.ticketTag.findMany({
        where: { workspaceId, isActive: true },
        select: { id: true, name: true, color: true },
        orderBy: { name: 'asc' },
      }),
      prisma.categoryGroupLink.findMany({
        where: { workspaceId },
        select: { categoryId: true, groupId: true },
      }),
      // Existence check, not a count (perf Phase 1): stops at the first hit.
      prisma.ticket.findFirst({ where: { workspaceId, OR: [{ impact: { not: null } }, { urgency: { not: null } }] }, select: { id: true } }),
      statusService.listStatuses(workspaceId),
      // Quick filter cards (Phase FC) — resolved server-side (absent row =
      // today's default 6) so the queue renders the right cards on first
      // paint with no extra request and no flicker.
      queueCardConfigService.getCards(workspaceId),
      // New-ticket form config (Phase TF) — raw row; resolved below with the
      // already-fetched workspace (surfaces defaultInternalGroupId).
      ticketFormConfigService.getConfig(workspaceId),
      // QA 09-15 #8: every workspace grant (read-only, reviewer, admin), so the
      // approval-manager picker can offer people who are not technicians.
      Promise.resolve().then(() => prisma.workspaceAccess.findMany({ where: { workspaceId }, select: { email: true, role: true } })).catch(() => []),
      // QA 09-15 #1: the per-workspace "show AI suggestions to basic/read-only" switch.
      Promise.resolve().then(() => prisma.assignmentConfig.findUnique({ where: { workspaceId }, select: { aiSuggestionsForBasic: true, aiVisibilityLevel: true } })).catch(() => null),
    ]);

    // QA 09-25 item 6: assignable-only people (another team — e.g. Digital
    // Solutions in IT) join the pickers after the team, flagged so the UI can
    // group them. Dashboard/analytics/AI lists never read this.
    const [assignableOnlyTechs, teamForwards] = await Promise.all([
      Promise.resolve()
        .then(() => prisma.technician.findMany({
          where: { workspaceId, isActive: false, assignableOnly: true },
          select: { id: true, name: true, email: true, origin: true, freshserviceId: true },
          orderBy: { name: 'asc' },
        }))
        .then((rows) => (Array.isArray(rows) ? rows : []))
        .catch(() => []),
      import('./teamForwardService.js')
        .then(({ default: teamForwardService }) => teamForwardService.listForMeta(workspaceId))
        .catch(() => []),
    ]);
    // Their own FreshService group, so the confirm can show the group move.
    // Never waits on FreshService: a cold cache warms in the background.
    // FreshService switch: Off → no FreshService groups (and the ticket pages
    // drop their FreshService affordances: `freshserviceEnabled` below).
    const freshserviceEnabled = !(await isFreshServiceOff(workspace?.id ? workspace : workspaceId));
    let homeGroups = {};
    if (assignableOnlyTechs.length && freshserviceEnabled) {
      homeGroups = await import('./fsHomeGroupService.js')
        .then(async ({ getFsGroups, homeGroupsByTech }) => {
          const client = await mirrorService.getInteractiveClient(workspaceId).catch(() => null);
          const groups = await getFsGroups(workspaceId, client, { wait: false });
          return homeGroupsByTech(groups, assignableOnlyTechs);
        })
        .catch(() => ({}));
    }
    const pickerTechnicians = assignableOnlyTechs.length
      ? [...technicians, ...assignableOnlyTechs.map(({ freshserviceId: _fsId, ...t }) => ({
        ...t,
        assignableOnly: true,
        ...(homeGroups[t.id] ? { homeGroup: homeGroups[t.id] } : {}),
      }))]
      : technicians;

    const tops = categories.filter((c) => c.parentId === null);
    const categoryTree = tops.map((top) => ({
      id: top.id,
      name: top.name,
      subcategories: categories.filter((c) => c.parentId === top.id).map((s) => ({ id: s.id, name: s.name })),
    }));

    // Only the source channels that actually occur in this workspace.
    const sources = sourceRows
      .map((row) => ({
        value: row.source,
        label: TICKET_SOURCE_LABELS[row.source] || `Source ${row.source}`,
        count: row._count._all,
      }))
      .sort((a, b) => b.count - a.count);

    const techByEmail = new Map(technicians.map((t) => [String(t.email || '').toLowerCase(), t]));
    const members = (accessRows || []).map((a) => {
      const email = String(a.email || '').toLowerCase();
      const tech = techByEmail.get(email);
      // No photoUrl (perf Phase 1): the web app fills it from the photo map by technicianId.
      return { email, role: a.role || 'viewer', name: tech?.name || null, technicianId: tech?.id || null };
    });
    // v3.8.93: resolve names for app-only members (read-only observers) so the
    // approval pickers match on the person's name, not only the address.
    try {
      const { fillPersonNames } = await import('./personDirectoryService.js');
      await fillPersonNames(members);
    } catch (err) {
      logger.debug?.(`Meta member name fill skipped: ${err.message}`);
    }
    members.sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email));
    const forwardAvailable = await this._forwardAvailable(workspaceId);
    return {
      nativeTicketingEnabled: workspace.nativeTicketingEnabled === true,
      // FreshService switch (FS exit A1): false when the workspace's FreshService
      // is Off or was never connected.
      freshserviceEnabled,
      forwardAvailable,
      // QA 09-15 #8 / #1
      members,
      // QA 12-08 #5: derived from the visibility level (which itself falls back
      // to the stored switch), so the two can never disagree here. A failed
      // read keeps today's behaviour (shown); the server gates the data anyway.
      aiSuggestionsForBasic: aiCfg ? levelFromConfig(aiCfg) > 0 : true,
      // Calendar-aware SLAs (Phase SLA): lets SlaChip/SlaTargetChip explain
      // that live countdowns run on the business-hours clock.
      slaCalendarAware: workspace.slaCalendarAware === true,
      // Phase 8a: per-workspace status registry (active only). Shape changed
      // from string[] to rich objects — audited 2026-08-05: NOTHING consumed
      // meta.statuses (frontend constant sets are still hardcoded until 8b),
      // so the richer shape ships without a compat alias.
      statuses: statusDefs.map((s) => ({
        name: s.name,
        baseStatus: s.baseStatus,
        color: s.color || null,
        sortOrder: s.sortOrder,
        isSystem: s.isSystem === true,
        // Linked FreshService status (3.9.72, e.g. IT's Pending Response = 6):
        // FS-born tickets may pick it, because FreshService knows it too.
        freshserviceStatusId: s.freshserviceStatusId ?? null,
      })),
      priorities: [
        { value: 1, label: 'Low' },
        { value: 2, label: 'Medium' },
        { value: 3, label: 'High' },
        { value: 4, label: 'Urgent' },
      ],
      groups,
      technicians: pickerTechnicians,
      // "Forward to <team>" destinations with an address (QA 09-25 item 6).
      teamForwards,
      categoryTree,
      sources,
      // Active approval categories for the ticket Approvals tab request picker.
      // managerEmails lets the request modal preview who will be notified
      // (resolved to member avatars/names client-side via `technicians`).
      approvalCategories: approvalCategories.map((c) => {
        const tiers = categoryTiers(c);
        return {
          id: c.id,
          name: c.name,
          description: c.description || null,
          managerEmails: tiers[0].managerEmails,
          managerCount: tiers[0].managerEmails.length,
          // Approvals v2: the tier chain (names + approvers + limits) and the
          // monetary flag drive the request modal (amount field, "who finalises").
          tiers,
          tierCount: tiers.length,
          hasAmount: c.hasAmount === true,
          amountCurrency: c.amountCurrency || 'CAD',
          // Assetron: a hardware category offers the laptop picker.
          gatesHardware: c.gatesHardware === true,
        };
      }),
      tags,
      // Category↔group affinity (gap plan P2.3): pickers scope the category
      // tree by the ticket's group. Unmapped categories are visible to all.
      categoryGroupLinks: categoryGroupLinks.map((l) => ({ categoryId: l.categoryId, groupId: String(l.groupId) })),
      // Impact/urgency facet only shows once anyone uses the fields (P1.5).
      hasImpactUrgency: Boolean(impactUsage),
      // Admin-chosen quick filter cards (Phase FC): ordered array of exactly
      // 6 registry keys. The frontend registry owns labels/icons.
      queueCards,
      // QA 09-23 #4: the workspace's default status filter for the list ([] = every status).
      defaultStatuses: await import('./ticketDefaultStatusService.js').then(({ default: svc }) => svc.get(workspaceId)).catch(() => []),
      // QA 10-14 #1: canned views an admin hid in this workspace ([] = all show).
      hiddenViews: await import('./ticketHiddenViewsService.js').then(({ default: svc }) => svc.get(workspaceId)).catch(() => []),
      // Resolved new-ticket form (Phase TF): built-in field visibility/
      // required/defaults + workspace default source/group for the composer.
      // TP composer only — FreshService-owned forms are untouched.
      form: ticketFormConfigService.resolve(ticketFormConfig, workspace),
    };
  }

  /**
   * Compact requester history for the peek/detail requester cards: how much
   * they use the helpdesk and how it usually ends. Cheap indexed counts only.
   */
  async requesterStats(requesterId, workspaceId) {
    const id = Number(requesterId);
    if (!Number.isInteger(id) || id <= 0) throw new ValidationError('Invalid requester id');
    const base = { workspaceId, requesterId: id, isNoise: false };
    const [total, open, resolved, last] = await Promise.all([
      prisma.ticket.count({ where: base }),
      prisma.ticket.count({ where: { ...base, status: { in: await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']) } } }),
      prisma.ticket.count({ where: { ...base, status: { in: await statusService.statusNamesForBase(workspaceId, ['Resolved', 'Closed']) } } }),
      prisma.ticket.findFirst({ where: base, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    ]);
    return { total, open, resolved, lastTicketAt: last?.createdAt || null };
  }

  /**
   * Manual AI-triage request from the ticket surfaces (any origin — the
   * pipeline is the same one FS tickets run through). Fire-and-forget.
   */
  async requestTriage(ticketId, workspaceId, actor) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      select: { id: true, origin: true, status: true, assignedTechId: true, nativeNumber: true, freshserviceTicketId: true },
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    await this._audit(ticket.id, 'ai_triage', actor, { manual: true });
    const result = await this._startAiTriage(ticket.id, workspaceId);
    this._broadcast(workspaceId, 'triage', ticket, { queued: result.queued });
    return result;
  }

  /**
   * Related tickets, accuracy-first (T3.5): only provably-true relations are
   * asserted ("other tickets from this requester"); same-normalized-subject
   * matches within ±7 days come back separately as clearly-labeled suggestions.
   *
   * 14 Oct 2026 (Vahid: a departure notice for one person listed another
   * person's departure children): the ticket's own parent and children are
   * shown in the family card, so they are left out here; another ticket's
   * child is never offered (it belongs to that request, and the generated
   * children of a template all look alike); and a high-volume sender such as
   * the HR mailbox (BULK_REQUESTER_30D tickets in 30 days) is not listed
   * ticket by ticket, nor matched "by content" against its own other mail.
   */
  async relatedTickets(ticketId, workspaceId, { fresh = false } = {}) {
    // Perf Phase 2D: kept per ticket for RELATED_CACHE_TTL_MS (bounded LRU) —
    // the content-similarity part reads the workspace's 800 newest embeddings
    // into Node. `fresh` (right after a merge or link change on the page)
    // recomputes. An answer given while the ticket's embedding was still
    // queued is kept only briefly, so similarity shows up soon after.
    const ttl = this.relatedCacheTtlMs ?? relatedCacheDefaultTtl();
    const key = `${Number(workspaceId)}:${Number(ticketId)}`;
    if (ttl && !fresh) {
      const hit = readRelated(key);
      if (hit) return hit.value;
    }
    const { value, similarityPending } = await this._computeRelatedTickets(ticketId, workspaceId);
    if (ttl) writeRelated(key, value, similarityPending ? Math.min(ttl, RELATED_PENDING_TTL_MS) : ttl);
    return value;
  }

  async _computeRelatedTickets(ticketId, workspaceId) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      select: { id: true, requesterId: true, subject: true, createdAt: true },
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);

    const select = {
      id: true, nativeNumber: true, freshserviceTicketId: true, origin: true,
      subject: true, status: true, createdAt: true, requesterId: true,
      assignedTech: { select: { id: true, name: true } },
    };
    const toItem = ({ requesterId: _requesterId, ...t }) => ({ ...t, displayRef: ticketDisplayRef(t) });

    // This ticket's own family (shown in the family card) and its parent.
    const familyLinks = await Promise.resolve()
      .then(() => prisma.ticketLink.findMany({
        where: { workspaceId, kind: 'parent_of', OR: [{ ticketId: ticket.id }, { relatedTicketId: ticket.id }] },
        select: { ticketId: true, relatedTicketId: true },
      }))
      .catch(() => []);
    const links = Array.isArray(familyLinks) ? familyLinks : [];
    const ownParentId = links.find((l) => l.relatedTicketId === ticket.id)?.ticketId ?? null;
    const familyIds = new Set(links.flatMap((l) => [l.ticketId, l.relatedTicketId]));
    familyIds.delete(ticket.id);
    // Ids among candidates that are a child of some OTHER ticket (not this one,
    // not this ticket's parent: a sibling stays a fair suggestion).
    const childrenOfOthers = async (ids) => {
      const want = [...new Set(ids)].filter((id) => !familyIds.has(id));
      if (!want.length) return new Set();
      const rows = await Promise.resolve()
        .then(() => prisma.ticketLink.findMany({
          where: { workspaceId, kind: 'parent_of', relatedTicketId: { in: want } },
          select: { ticketId: true, relatedTicketId: true },
        }))
        .catch(() => []);
      return new Set((Array.isArray(rows) ? rows : [])
        .filter((r) => r.ticketId !== ticket.id && r.ticketId !== ownParentId)
        .map((r) => r.relatedTicketId));
    };
    const keep = (rows, others) => rows.filter((r) => !familyIds.has(r.id) && !others.has(r.id));

    // Match the tickets list's base scope (no Deleted/Spam, no noise) so the
    // header "N other tickets" count lines up with what the filtered list shows.
    const sameRequesterWhere = {
      workspaceId, requesterId: ticket.requesterId, id: { not: ticket.id },
      isNoise: false, status: { notIn: ['Deleted', 'Spam'] },
    };
    // Accurate total (the list below is capped at 5 for display).
    const sameRequesterCount = ticket.requesterId
      ? await prisma.ticket.count({ where: sameRequesterWhere })
      : 0;
    let requesterVolume = null;
    if (ticket.requesterId && sameRequesterCount >= BULK_REQUESTER_30D) {
      const last30Days = await Promise.resolve()
        .then(() => prisma.ticket.count({ where: { ...sameRequesterWhere, createdAt: { gte: new Date(Date.now() - 30 * 864e5) } } }))
        .catch(() => 0);
      if (last30Days >= BULK_REQUESTER_30D) requesterVolume = { last30Days };
    }
    let sameRequester = [];
    if (ticket.requesterId && !requesterVolume) {
      const rows = await prisma.ticket.findMany({
        where: sameRequesterWhere,
        orderBy: { createdAt: 'desc' },
        take: 12,
        select,
      });
      const others = await childrenOfOthers(rows.map((r) => r.id));
      sameRequester = keep(rows, others).slice(0, 5).map(toItem);
    }

    // Suggestion tier: identical normalized subject in a ±7 day window.
    const normalize = (s) => String(s || '')
      .toLowerCase()
      .replace(/^(\s*(re|fw|fwd)\s*[:\]]\s*)+/i, '')
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim();
    const core = normalize(ticket.subject);
    let nearDuplicates = [];
    if (core.length >= 8) {
      const windowStart = new Date(new Date(ticket.createdAt).getTime() - 7 * 864e5);
      const windowEnd = new Date(new Date(ticket.createdAt).getTime() + 7 * 864e5);
      const candidates = await prisma.ticket.findMany({
        where: {
          workspaceId,
          id: { not: ticket.id },
          isNoise: false,
          createdAt: { gte: windowStart, lte: windowEnd },
          // Cheap SQL prefilter; the exact normalized comparison happens below.
          subject: { contains: core.split(' ').slice(0, 3).join(' '), mode: 'insensitive' },
        },
        orderBy: { createdAt: 'desc' },
        take: 25,
        select,
      });
      const same = candidates.filter((c) => normalize(c.subject) === core);
      const others = await childrenOfOthers(same.map((c) => c.id));
      nearDuplicates = keep(same, others)
        .filter((c) => !sameRequester.some((s) => s.id === c.id))
        .slice(0, 3)
        .map(toItem);
    }

    // AI suggestion tier (gap plan 2 P5.2): similar by CONTENT via embeddings.
    // Clearly a suggestion (scored), quietly empty when embeddings are off.
    let similarByContent = [];
    let similarityPending = false;
    try {
      const { default: ticketEmbeddingService } = await import('./ticketEmbeddingService.js');
      // Never waits on the embedding API: a ticket with no embedding yet is
      // queued and this answer goes out without the similarity part.
      const scored = await ticketEmbeddingService.similarByContent(ticketId, workspaceId, { limit: 12, embedMissing: 'later' });
      similarityPending = scored?.pending === true;
      if (scored.length) {
        const rows = await prisma.ticket.findMany({
          where: {
            id: { in: scored.map((s) => s.ticketId) },
            isNoise: false,
            status: { notIn: ['Deleted', 'Spam'] },
          },
          select,
        });
        const others = await childrenOfOthers(rows.map((r) => r.id));
        // A high-volume sender's mail is one template: its other tickets always
        // read alike, so wording says nothing about them.
        const byId = new Map(keep(rows, others)
          .filter((r) => !(requesterVolume && r.requesterId === ticket.requesterId))
          .map((r) => [r.id, r]));
        similarByContent = scored
          .filter((s) => byId.has(s.ticketId) && s.score >= SIMILAR_MIN_SCORE)
          .slice(0, 4)
          .map((s) => ({ ...toItem(byId.get(s.ticketId)), similarity: Math.round(s.score * 100) / 100 }));
      }
    } catch { /* embeddings unavailable — related tickets still work */ }

    return { value: { sameRequester, sameRequesterCount, requesterVolume, nearDuplicates, similarByContent }, similarityPending };
  }

  /**
   * Requester typeahead for the create flow: known requesters first, then
   * Entra directory people not yet in the requester table. Entra being
   * unconfigured/unreachable degrades to requester-only results.
   */
  async searchRequesters(q, { workspaceId = null } = {}) {
    const query = String(q || '').trim();
    if (query.length < 2) return { requesters: [], directory: [] };

    const matches = [
      { name: { contains: query, mode: 'insensitive' } },
      { email: { contains: query, mode: 'insensitive' } },
    ];
    const select = {
      id: true, name: true, email: true, department: true, entraDepartment: true,
      entraOfficeLocation: true, entraCity: true, jobTitle: true, entraJobTitle: true,
    };
    let requesters = await prisma.requester.findMany({
      where: {
        isActive: true,
        // QA 09-09: phantom/QA-artifact rows are hidden here rather than via
        // isActive, which the FreshService sync overwrites every cycle.
        suppressedAt: null,
        OR: matches,
      },
      select,
      orderBy: { name: 'asc' },
      take: 8,
    });

    // Contacts (QA 11-26 item 2): the current workspace's Settings → Contacts
    // people are always findable here and marked isContact. The list above is
    // left exactly as it was; a matching contact it missed (crowded out of the
    // first 8, or isActive=false from the FreshService sync) takes the place of
    // the last non-contact rows, so the Cc picker's 8-row cut keeps it too.
    // A failed read never fails the search.
    const ws = Number(workspaceId);
    if (Number.isInteger(ws) && ws > 0) {
      const contactRows = await Promise.resolve()
        .then(() => prisma.workspaceContact.findMany({
          where: { workspaceId: ws, requester: { suppressedAt: null, OR: matches } },
          select: { requester: { select } },
          orderBy: { requester: { name: 'asc' } },
          take: 8,
        }))
        .catch((err) => { logger.warn(`Contacts lookup for requester search failed (results unchanged): ${err.message}`); return []; });
      const contacts = (contactRows || []).map((row) => row.requester).filter(Boolean);
      if (contacts.length) {
        const contactIds = new Set(contacts.map((c) => c.id));
        const shown = new Set(requesters.map((r) => r.id));
        const missing = contacts.filter((c) => !shown.has(c.id));
        const list = requesters.map((r) => (contactIds.has(r.id) ? { ...r, isContact: true } : r));
        let overflow = Math.max(0, list.length + missing.length - 8);
        for (let i = list.length - 1; i >= 0 && overflow > 0; i -= 1) {
          if (!list[i].isContact) { list.splice(i, 1); overflow -= 1; }
        }
        requesters = [...list, ...missing.map((c) => ({ ...c, isContact: true }))].slice(0, 8);
      }
    }
    // Entra's title wins over the hand-typed FreshService one (requesterTitle).
    for (const r of requesters) { r.jobTitle = requesterTitle(r); delete r.entraJobTitle; }

    const knownEmails = new Set(requesters.map((r) => (r.email || '').toLowerCase()).filter(Boolean));
    let directory = [];
    try {
      const { default: azureAdService } = await import('./azureAdService.js');
      const users = await azureAdService.searchUsers(query, 8);
      directory = (users || [])
        .filter((u) => u.mail && !knownEmails.has(u.mail))
        .map((u) => ({
          name: u.displayName,
          email: u.mail,
          jobTitle: u.jobTitle || null,
          department: u.department || null,
        }));
    } catch (err) {
      logger.warn(`Entra requester search unavailable (requesters still returned): ${err.message}`);
    }

    return { requesters, directory };
  }

  /**
   * Validates a createTicket input without creating anything — used by
   * scheduled tickets so activation can't fail on input that was bad all along.
   */
  async validateCreateInput(workspaceId, input) {
    const parsed = createTicketSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError(zodMessage(parsed.error));
    const data = parsed.data;
    data.status = await this._assertCreatableStatus(workspaceId, data.status);
    this._resolveCategoryNamesInto(data, await this._maybeResolveCategoryNames(workspaceId, data));
    await this._validateTaxonomy(workspaceId, data.internalCategoryId, data.internalSubcategoryId);
    await this._validateGroup(workspaceId, data.groupId ?? null);
    if (data.assignedTechId) await this._validateTechnician(workspaceId, data.assignedTechId);
    return data;
  }

  /**
   * Category/subcategory NAMES → internal IDs (FR 08-05 #1). Only consulted
   * when no explicit internalCategoryId was sent — an explicit ID wins over
   * names. Returns null when there's nothing to resolve.
   */
  async _maybeResolveCategoryNames(workspaceId, data) {
    if (data.internalCategoryId || (!data.category && !data.subcategory)) return null;
    return resolveCategoryNames(workspaceId, data.category, data.subcategory);
  }

  _resolveCategoryNamesInto(data, resolved) {
    if (!resolved) return;
    data.internalCategoryId = resolved.categoryId;
    data.internalSubcategoryId = resolved.subcategoryId;
  }

  // ------------------------------------------------------------------ create

  // `createdVia` (Mega 09-01 RL-3/RL-6): intake lane label — 'app' | 'email'
  // | 'api' | 'freshservice_sync' | 'held_reply' | 'agent_cc' | 'forward'.
  // Not a column: it rides the created audit row (details.createdVia), the
  // returned ticket and the lifecycle payload so the workflow context can
  // expose ticket.createdVia (engine side = RL-6).
  // `suppressRequesterAck` (mail-in agent-Cc intake): the requester already
  // got the agent's reply, so the "we received your request" ack must NOT go
  // out — but the team's "Ticket arrived" workflow still fires. Narrower than
  // `notifyRequester:false` (which suppresses EVERY ticket.created workflow).
  async createTicket(workspaceId, input, actor, {
    sourceChannel = TICKET_SOURCE.AGENT, enforceRequired = false, createdVia = null, suppressRequesterAck = false,
    // Review N1: the interactive composer's assignee picker only.
    allowAssignableOnly = false,
    // AF2: a validated TicketIntakeRun id (the route checks it belongs to the
    // workspace) — stamped on the created audit and linked after the insert.
    intakeRunId = null,
    // The interactive New Ticket composer only: pictures pasted into the
    // description become attachments. Mail, API, Teams and automation intakes
    // keep their description exactly as before.
    liftPastedImages = false,
    // Mail intake only (24 Nov 2026): the arriving e-mail's To/Cc (cleaned by
    // the ingest) and whether it came straight to the mailbox. NOT written to
    // the row (the ingest stores them after, as before); handed to the
    // ticket.created workflows in memory, like createdVia, so "Everyone on the
    // original e-mail" can reach them. Internal: never read from the request body.
    mailRecipients = null,
    // Mail intake only (QA 11-24 item 11): the connected mailbox the e-mail came
    // in through, { connectionId, address }. Kept on the `created` audit row and
    // handed to the ticket.created workflows ("Intake mailbox" condition).
    // Internal: never read from the request body.
    intakeMailbox = null,
    // Public API only (22 Dec 2026): the caller named the category, so the AI
    // run that picks an owner leaves it (utils/ticketCategoryFit.js).
    categoryFromCaller = false,
  } = {}) {
    const intakeMailboxAddress = String(intakeMailbox?.address || '').trim().toLowerCase() || null;
    const intakeMailboxId = Number.isInteger(Number(intakeMailbox?.connectionId)) && Number(intakeMailbox?.connectionId) > 0
      ? Number(intakeMailbox.connectionId) : null;
    const workspace = await this._getWorkspace(workspaceId);
    if (!workspace.nativeTicketingEnabled) {
      throw new ValidationError('Native ticketing is not enabled for this workspace');
    }

    // Pictures pasted into a new ticket's description become attachments before
    // the size check, as replies and notes do (19 Oct 2026: three creates in a
    // row were refused at the 100 000-character limit). Only when storage is
    // configured, so a picture is never dropped without somewhere to keep it.
    const inlineDescription = liftPastedImages && attachmentService.isConfigured()
      ? extractInlineImages(input?.description)
      : { html: input?.description, files: [] };
    if (inlineDescription.files.length) input = { ...input, description: inlineDescription.html };

    const parsed = createTicketSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError(zodMessage(parsed.error));
    const data = parsed.data;

    // Admin-editable form config (Mega 08-23 Phase TF). Two consumers:
    //  • defaultSource fills in when the caller omits source — but ONLY for
    //    the Agent channel (staff-logged tickets): email/API/webhook intakes
    //    keep their true arrival channel, and the resolver's own fallback is
    //    Agent(103), today's exact behavior when no config row exists.
    //  • required built-ins/custom fields bind only callers that pass
    //    enforceRequired (interactive composer + public API create) —
    //    automated intakes can't answer a validation error (contract
    //    documented in ticketFormConfigService).
    const wantsFormConfig = enforceRequired
      || (sourceChannel === TICKET_SOURCE.AGENT && (data.source === null || data.source === undefined));
    let resolvedForm = null;
    if (wantsFormConfig) {
      try {
        resolvedForm = ticketFormConfigService.resolve(await ticketFormConfigService.getConfig(workspaceId), workspace);
      } catch { /* config unavailable — behave as unconfigured */ }
    }
    if (resolvedForm && sourceChannel === TICKET_SOURCE.AGENT
      && (data.source === null || data.source === undefined)) {
      data.source = resolvedForm.defaultSource;
    }

    // Status against the workspace registry (Phase 8a): active, Open/Pending
    // base only — a ticket can't be born Resolved (same rule as the old enum).
    data.status = await this._assertCreatableStatus(workspaceId, data.status);

    // Resolve type against the workspace's registry: explicit value must be
    // a known (or aliased) type; omitted falls back to the workspace default.
    if (data.ticketType) {
      data.ticketType = await ticketTypeService.normalizeTypeName(workspaceId, data.ticketType);
    } else {
      data.ticketType = (await ticketTypeService.getDefaultType(workspaceId))?.name ?? null;
    }

    // Names → IDs first (FR 08-05 #1); _validateTaxonomy then validates the
    // resolved IDs exactly as it always did for explicit ones.
    this._resolveCategoryNamesInto(data, await this._maybeResolveCategoryNames(workspaceId, data));
    await this._validateTaxonomy(workspaceId, data.internalCategoryId, data.internalSubcategoryId);
    const groupId = await this._validateGroup(workspaceId, data.groupId ?? null);
    let internalGroupId = await this._validateInternalGroup(workspaceId, data.internalGroupId ?? null);
    // Workspace default group (QA 08-06 #1): when the caller sends NEITHER a
    // FreshService group NOR an internal group, land the ticket in the
    // workspace's default internal group. An invalid default (deleted group,
    // wrong workspace) is ignored with a log — creation must never fail on it.
    if (groupId === null && internalGroupId === null
      && workspace.defaultInternalGroupId !== null && workspace.defaultInternalGroupId !== undefined) {
      try {
        internalGroupId = await this._validateInternalGroup(workspaceId, workspace.defaultInternalGroupId);
      } catch (err) {
        logger.warn(`Workspace ${workspaceId} default internal group ${workspace.defaultInternalGroupId} is invalid — ignored: ${err.message}`);
      }
    }
    const assignee = data.assignedTechId
      ? await this._validateTechnician(workspaceId, data.assignedTechId, { allowAssignableOnly })
      : null;

    // Custom-field intake (FR 08-05 #1): known keys validate/coerce against
    // the definitions; unknown keys auto-provision (source:'api'). Never
    // throws — unusable entries come back in `rejected` and are surfaced via
    // the created audit + the public API's response meta.
    let customFieldIntake = { values: {}, provisioned: [], rejected: [] };
    if (data.customFields && Object.keys(data.customFields).length) {
      customFieldIntake = await customFieldService.setValuesAtCreate(
        workspaceId, data.customFields, { autoProvision: true, actor },
      );
    }

    // Required-field enforcement (Phase TF, interactive composer + public API
    // only). Built-ins check the RESOLVED group (a required Group satisfied by
    // the workspace default internal group passes — it is visibly preselected
    // in the composer); custom fields check the cleaned intake values, so a
    // rejected/absent value on a required field blocks the create.
    if (enforceRequired && resolvedForm) {
      ticketFormConfigService.assertRequiredBuiltIns(resolvedForm, { ...data, groupId, internalGroupId });
      const requiredDefs = (await customFieldService.listDefinitions(workspaceId))
        .filter((d) => d.isRequiredOnCreate === true);
      const missingCustom = requiredDefs.filter((d) => {
        const v = customFieldIntake.values[d.key];
        return v === null || v === undefined || v === '';
      });
      if (missingCustom.length) {
        throw new ValidationError(`Required custom field${missingCustom.length === 1 ? '' : 's'} missing: ${missingCustom.map((d) => d.label).join(', ')}`);
      }
    }

    const requester = await this.resolveRequester(workspaceId, data);

    const { isNoise, ruleId, suppressedRule = null, suppressReason = null } = await noiseRuleService.evaluate(
      data.subject, new Date(), workspaceId,
      // The resolved requester is the authority here — `data` may only carry a name.
      {
        requesterEmail: requester?.email || data.requesterEmail || null,
        requesterId: requester?.id || null,
        // Simorgh C2: a trusted credential's tickets are never noise.
        trustedIntake: actor?.trustedIntake === true,
      },
    );
    const nativeNumber = await this._nextNativeNumber();
    const now = new Date();
    const isSelfPicked = Boolean(assignee && actor?.technicianId && actor.technicianId === assignee.id);

    // TP-born tickets get Ticket Pulse's own SLA clocks (per-priority policy,
    // if the workspace configured one). FS-born tickets keep FS's SLA fields.
    let slaDueDates = { frDueBy: null, dueBy: null };
    try {
      const { default: slaPolicyService } = await import('./slaPolicyService.js');
      slaDueDates = await slaPolicyService.dueDatesFor(workspaceId, data.priority, now, { typeName: data.ticketType });
    } catch { /* no policy — no clocks */ }

    // Dedupe once so the ticket row AND the created audit agree (the schema
    // already lowercased/trimmed each address).
    data.ccEmails = [...new Set(data.ccEmails)];

    const ticket = await prisma.ticket.create({
      data: {
        origin: TICKET_ORIGIN.TICKETPULSE,
        nativeNumber,
        freshserviceTicketId: null,
        // QA 11-24 #4: a workspace with no FreshService link never gets a
        // fallback copy ('none' — the ticket shows no mirror chip). FreshService
        // switch: nor does one whose FreshService is Off (no copy is ever written).
        mirrorState: isFreshServiceUnlinked(workspace) || await isFreshServiceOff(workspace) ? 'none' : 'pending',
        subject: data.subject,
        ...normalizeDescriptionInput(data.description),
        // Resubmission key (Phase PA) — partial unique (workspace_id, external_ref).
        ...(data.externalRef ? { externalRef: data.externalRef } : {}),
        status: data.status,
        priority: data.priority,
        ticketType: data.ticketType,
        workspaceId,
        workspaceName: workspace.name,
        requesterId: requester.id,
        requesterFreshserviceId: requester.freshserviceId ?? null,
        department: requester.department || null,
        internalCategoryId: data.internalCategoryId ?? null,
        internalSubcategoryId: data.internalSubcategoryId ?? null,
        ...(categoryFromCaller && data.internalCategoryId ? { internalCategoryFit: CALLER_CATEGORY_FIT } : {}),
        impact: data.impact ?? null,
        urgency: data.urgency ?? null,
        groupId,
        internalGroupId,
        createdAt: now,
        lastRealActivityAt: now,
        isNoise,
        noiseRuleMatched: ruleId,
        noiseRuleSuppressed: suppressedRule,
        noiseSuppressReason: suppressReason,
        // Arrival channel (QA 07-07 #1): Agent for the app UI; email ingest
        // and the public API pass their own channel. The create form can
        // override it (QA 07-10 #7: phone / walk-up / Teams requests logged
        // by staff should record how they actually arrived).
        source: data.source ?? actor?.defaultSource ?? sourceChannel,
        // Simorgh C1: stamped once; every pipeline trigger honours it.
        ...(actor?.trustedIntake === true ? { triageMode: 'trusted' } : {}),
        lastIngestSource: 'ticketpulse_native',
        lastIngestedAt: now,
        // Who wrote it (utils/assignerKind.js: a technician's own ticket
        // assigned to themselves counts as Logged, not Self).
        ...(actor?.technicianId ? { createdByTechId: actor.technicianId } : {}),
        // Cc visibility (QA 08-05 #3): carbon-copy addresses live on the
        // Ticket row itself — the same ccEmails column FS sync fills for
        // FS-born tickets — so the UI renders To/Cc for both origins from one
        // place.
        ...(data.ccEmails.length ? { ccEmails: data.ccEmails } : {}),
        // Cleaned custom-field values land on the row at creation (FR 08-05
        // #1) — same Json column setValues merges into later.
        ...(Object.keys(customFieldIntake.values).length ? { customFields: customFieldIntake.values } : {}),
        // dueBySetBy marker contract (QA 08-04 #13): 'sla' = the policy clock
        // stamped dueBy here at creation; 'manual' = an agent edited it via
        // updateTicketFields. dueDatesFor is only ever applied HERE — if an
        // SLA recompute path for existing tickets is added later (e.g. on
        // priority/type change, flagged in plans/TICKET_TYPES_PLAN.md), it
        // MUST skip tickets where dueBySetBy === 'manual'.
        ...(slaDueDates.frDueBy ? { frDueBy: slaDueDates.frDueBy } : {}),
        // A date the caller agreed with the requester beats the policy clock
        // (ContinuIT B1): 'manual' from the first write, so no SLA recompute
        // may touch it. Otherwise the SLA clock, as before.
        ...(data.dueBy
          ? { dueBy: new Date(data.dueBy), dueBySetBy: 'manual' }
          : (slaDueDates.dueBy ? { dueBy: slaDueDates.dueBy, dueBySetBy: 'sla' } : {})),
        ...(assignee ? {
          assignedTechId: assignee.id,
          assignedAt: now,
          firstAssignedAt: now,
          isSelfPicked,
          assignedBy: actor?.name || actor?.email || 'Ticket Pulse',
        } : {}),
      },
      include: TICKET_INCLUDE,
    }).catch((err) => {
      // Concurrent create race on the externalRef unique index (Phase PA):
      // two POSTs with the same ref arrived together — the loser surfaces a
      // typed 409 the API route turns into the resubmission path.
      if (data.externalRef && err?.code === 'P2002') {
        const conflict = new ConflictError(`A ticket with externalRef "${data.externalRef}" already exists in this workspace`);
        conflict.code = 'external_ref_exists';
        conflict.externalRef = data.externalRef;
        throw conflict;
      }
      throw err;
    });

    // Pasted pictures lifted from the description (above) are stored on the new
    // ticket. Non-fatal: the ticket exists either way and the text says where
    // each picture went.
    for (const file of inlineDescription.files) {
      await attachmentService.upload({
        workspaceId, ticketId: ticket.id, fileName: file.originalname, contentType: file.mimetype,
        buffer: file.buffer, uploadedBy: actor?.email || null,
      }).catch((err) => logger.warn(`Ticket ${ticket.id}: pasted picture ${file.originalname} not stored: ${err.message}`));
    }
    if (inlineDescription.files.length) {
      logger.info(`Ticket ${ticket.id}: ${inlineDescription.files.length} pasted picture(s) moved from the description to attachments`);
    }

    // Tags at creation (gap plan 2 P1.3) — validated + audited by setTags.
    if (Array.isArray(data.tagIds) && data.tagIds.length) {
      await this.setTags(ticket.id, workspaceId, data.tagIds, actor).catch((err) => {
        logger.warn(`Create-time tags failed (non-fatal): ${err.message}`);
      });
    }

    await this._audit(ticket.id, 'created', actor, {
      nativeNumber,
      requesterId: requester.id,
      via: 'ticketpulse_app',
      ...(createdVia ? { createdVia } : {}),
      ...(data.ccEmails.length ? { ccEmails: data.ccEmails } : {}),
      ...(data.notifyRequester === false ? { requesterEmailSuppressed: true } : {}),
      ...(suppressRequesterAck ? { requesterAckSuppressed: true } : {}),
      ...(intakeRunId ? { intakeRunId } : {}),
      ...(intakeMailboxAddress ? { intakeMailbox: { connectionId: intakeMailboxId, address: intakeMailboxAddress } } : {}),
      // Intake bookkeeping (FR 08-05 #1): which keys were auto-provisioned
      // and which were rejected (with reasons) — the audit trail an admin
      // reads when a sender asks "where did my field go?".
      ...(customFieldIntake.provisioned.length ? { provisionedCustomFields: customFieldIntake.provisioned } : {}),
      ...(customFieldIntake.rejected.length ? { rejectedCustomFields: customFieldIntake.rejected } : {}),
    });

    if (assignee) {
      await prisma.ticketAssignmentEpisode.create({
        data: {
          ticketId: ticket.id,
          technicianId: assignee.id,
          workspaceId,
          startedAt: now,
          startMethod: isSelfPicked ? 'self_picked' : 'coordinator_assigned',
          startAssignedByName: actor?.name || actor?.email || null,
        },
      });
      await this._audit(ticket.id, 'assigned', actor, { toTechId: assignee.id, note: 'Assigned at creation' });
    }

    // AF2: link the Autofill run to the ticket it produced and record which
    // proposals the ticket kept (non-fatal bookkeeping; lazy import so the
    // create path's module graph is unchanged when no run is involved).
    if (intakeRunId) {
      await import('./ticketIntakeRunService.js')
        .then(({ default: s }) => s.linkToTicket(intakeRunId, workspaceId, ticket))
        .catch((err) => logger.warn(`Intake run ${intakeRunId} link failed (non-fatal): ${err.message}`));
    }

    if (createdVia) ticket.createdVia = createdVia;
    if (suppressRequesterAck) ticket.suppressRequesterAck = true;
    const originalEmailRecipients = cleanMailRecipients(mailRecipients);
    if (originalEmailRecipients) ticket.originalEmailRecipients = originalEmailRecipients;
    // QA 11-24 item 11: null for anything that did not come by e-mail, so the
    // "Intake mailbox" condition needs no lookup on "Ticket arrived".
    ticket.intakeMailbox = intakeMailboxAddress;
    await this._notifyLifecycle(null, ticket, {
      allow: data.notifyRequester,
      suppressRequesterAck: suppressRequesterAck === true,
      actorKind: actorKindOf(actor),
    });
    // In memory for the ticket.created workflows only: never broadcast or returned.
    delete ticket.originalEmailRecipients;
    delete ticket.intakeMailbox;
    // Category/group watchers + custom agent alerts (both fire-and-forget;
    // creation never blocks on them).
    watcherNotificationService.notify('created', ticket.id).catch(() => {});
    import('./agentAlertService.js').then(({ default: s }) => s.evaluate('created', ticket.id)).catch(() => {});
    this._broadcast(workspaceId, 'created', ticket);
    await mirrorService.enqueueTicketCreate(ticket);

    // AI on create, decoupled from assignment:
    //  • unassigned + runAiTriage  → FULL pipeline (classify + priority + type + recommend)
    //  • aiClassifyOnly (assigned OR unassigned) → assessment-only run (no assignee change)
    // Noise never triages.
    let triage = { queued: false };
    if (actor?.trustedIntake === true) {
      // Simorgh C1/C3: the caller's classification is final, so the only thing
      // the pipeline may do is pick an assignee (the persist steps refuse to
      // write category/priority/type for a trusted ticket, and noise is
      // vetoed). A low-confidence ticket — the caller flagged it for human
      // review — is left unassigned on purpose: that IS the review queue.
      if (!assignee && !trustedReviewNeeded(data.customFields)) {
        triage = await this._startAiTriage(ticket.id, workspaceId, APP_NATIVE_TRIGGER_SOURCE);
      }
    } else if (!isNoise) {
      if (!assignee && data.runAiTriage) {
        triage = await this._startAiTriage(ticket.id, workspaceId, APP_NATIVE_TRIGGER_SOURCE);
      } else if (data.aiClassifyOnly) {
        triage = await this._startAiTriage(ticket.id, workspaceId, 'classification_only');
      }
    }

    // Content embedding for similar-ticket suggestions (P5.2, fire-and-forget).
    this._refreshEmbedding(ticket.id, workspaceId);

    logger.info(`Native ticket created: ${ticketDisplayRef(ticket)} (id ${ticket.id}, ws ${workspaceId}) by ${actor?.email || 'unknown'}`);
    // customFieldIntake rides the return (not the row) so the public API can
    // report provisioned/rejected keys in its response meta.
    return { ...ticket, displayRef: ticketDisplayRef(ticket), triage, customFieldIntake };
  }

  _refreshEmbedding(ticketId, workspaceId) {
    import('./ticketEmbeddingService.js')
      .then(({ default: svc }) => svc.upsertForTicket(ticketId, workspaceId))
      .catch(() => {});
  }

  async _startAiTriage(ticketId, workspaceId, triggerSource = APP_NATIVE_TRIGGER_SOURCE) {
    try {
      const { default: assignmentPipelineService } = await import('./assignmentPipelineService.js');
      // Fire-and-forget: the pipeline handles business-hours queueing itself.
      const runPromise = assignmentPipelineService
        .runPipeline(ticketId, workspaceId, triggerSource)
        .catch((err) => {
          logger.warn(`AI triage failed for native ticket ${ticketId} (non-fatal): ${err.message}`);
        });
      // Detach without awaiting completion — creation must not block on the LLM.
      runPromise.then(() => {});
      const mode = triggerSource === 'classification_only' ? 'classify' : 'triage';
      return { queued: true, mode };
    } catch (err) {
      logger.warn(`AI triage could not start for native ticket ${ticketId}: ${err.message}`);
      return { queued: false, error: err.message };
    }
  }

  // ---------------------------------------------------------------- updates

  // `emitEvent:false` (TU-5): an aggregating caller (API resubmission) fires
  // ONE ticket.fields_updated for the whole change set itself.
  // prioritySource / priorityNote (QA 11-23): a caller that changes priority for
  // a reason of its own (e.g. 'repeat_report') names it for the history row.
  async updateTicketFields(ticketId, workspaceId, input, actor, { emitEvent = true, eventSource = null, prioritySource = null, priorityNote = null } = {}) {
    const ticket = await this._requireNativeTicket(ticketId, workspaceId);
    const parsed = updateTicketSchema.safeParse(input);
    if (!parsed.success) throw new ValidationError(zodMessage(parsed.error));
    const data = parsed.data;
    if (Object.keys(data).length === 0) throw new ValidationError('Nothing to update');

    // Custom-field values are applied through setValues (its own merge +
    // audit; NO auto-provisioning on update — creation is the intake path, so
    // an unknown key here is a hard ValidationError). Runs before the field
    // patch: the prisma update below re-reads the row, so its return already
    // carries the merged customFields. emitEvent:false — this PATCH fires ONE
    // fields_updated event below, with the custom-field diff merged in.
    let customFieldsResult = null;
    if (data.customFields !== undefined) {
      customFieldsResult = await customFieldService.setValues(ticketId, workspaceId, data.customFields, actor, { emitEvent: false });
      delete data.customFields;
    }
    const customFieldChanges = {};
    for (const [key, change] of Object.entries(customFieldsResult?.changes || {})) {
      if (JSON.stringify(change?.from ?? null) !== JSON.stringify(change?.to ?? null)) {
        customFieldChanges[`customFields.${key}`] = { from: change.from ?? null, to: change.to ?? null };
      }
    }

    // Per-workspace type vocabulary (registry): normalize aliases/case; null
    // clears the type (FS allows type-less tickets).
    if (data.ticketType) {
      data.ticketType = await ticketTypeService.normalizeTypeName(workspaceId, data.ticketType);
    }

    if (data.internalCategoryId !== undefined || data.internalSubcategoryId !== undefined) {
      const catId = data.internalCategoryId !== undefined ? data.internalCategoryId : ticket.internalCategoryId;
      const subId = data.internalSubcategoryId !== undefined ? data.internalSubcategoryId : ticket.internalSubcategoryId;
      await this._validateTaxonomy(workspaceId, catId, subId);
    }

    const patch = {};
    const changes = {};
    // Requester change (Phase ET1): resolve first (unknown id / bad email is
    // a ValidationError before anything else is touched), repoint only when
    // it actually differs, audit from→to with names so the timeline reads.
    if (data.requesterId !== undefined || data.requesterEmail !== undefined) {
      const nextRequester = await this.resolveRequester(workspaceId, {
        requesterId: data.requesterId,
        requesterEmail: data.requesterEmail,
        requesterName: data.requesterName,
      });
      if (nextRequester.id !== ticket.requesterId) {
        patch.requesterId = nextRequester.id;
        changes.requester = {
          from: ticket.requester ? { id: ticket.requester.id, name: ticket.requester.name, email: ticket.requester.email } : null,
          to: { id: nextRequester.id, name: nextRequester.name, email: nextRequester.email },
        };
      }
    }
    if (data.subject !== undefined && data.subject !== ticket.subject) {
      patch.subject = data.subject;
      changes.subject = { from: ticket.subject, to: data.subject };
    }
    if (data.description !== undefined) {
      const normalized = normalizeDescriptionInput(data.description);
      patch.description = normalized.description;
      patch.descriptionText = normalized.descriptionText;
      changes.description = { changed: true };
    }
    if (data.priority !== undefined && data.priority !== ticket.priority) {
      patch.priority = data.priority;
      changes.priority = { from: ticket.priority, to: data.priority };
    }
    if (data.ticketType !== undefined && data.ticketType !== ticket.ticketType) {
      patch.ticketType = data.ticketType;
      changes.ticketType = { from: ticket.ticketType, to: data.ticketType };
    }
    if (data.impact !== undefined && data.impact !== ticket.impact) {
      patch.impact = data.impact;
      changes.impact = { from: ticket.impact, to: data.impact };
    }
    if (data.urgency !== undefined && data.urgency !== ticket.urgency) {
      patch.urgency = data.urgency;
      changes.urgency = { from: ticket.urgency, to: data.urgency };
    }
    if (data.source !== undefined && data.source !== ticket.source) {
      patch.source = data.source;
      changes.source = { from: ticket.source, to: data.source };
    }
    if (data.internalCategoryId !== undefined && data.internalCategoryId !== ticket.internalCategoryId) {
      patch.internalCategoryId = data.internalCategoryId;
      changes.internalCategoryId = { from: ticket.internalCategoryId, to: data.internalCategoryId };
      if (data.internalSubcategoryId === undefined) {
        patch.internalSubcategoryId = null;
      }
      // Keep the legacy AI-assessment name fields in lockstep — otherwise a
      // cleared category "reappears" in the UI via the tpSkill fallback
      // (QA 07-06 #5: choosing Uncategorized after assessment did nothing).
      if (data.internalCategoryId === null) {
        patch.tpSkill = null;
        patch.tpSubskill = null;
      } else {
        const cat = await prisma.competencyCategory.findUnique({
          where: { id: data.internalCategoryId }, select: { name: true },
        });
        if (cat) patch.tpSkill = cat.name;
      }
    }
    if (data.internalSubcategoryId !== undefined && data.internalSubcategoryId !== ticket.internalSubcategoryId) {
      patch.internalSubcategoryId = data.internalSubcategoryId;
      changes.internalSubcategoryId = { from: ticket.internalSubcategoryId, to: data.internalSubcategoryId };
      if (data.internalSubcategoryId === null) {
        patch.tpSubskill = null;
      } else {
        const sub = await prisma.competencyCategory.findUnique({
          where: { id: data.internalSubcategoryId }, select: { name: true },
        });
        if (sub) patch.tpSubskill = sub.name;
      }
    }
    if (data.groupId !== undefined) {
      const fsGroupId = await this._validateGroup(workspaceId, data.groupId);
      if (fsGroupId !== ticket.groupId) {
        patch.groupId = fsGroupId;
        changes.groupId = { from: ticket.groupId?.toString() || null, to: fsGroupId?.toString() || null };
      }
    }
    if (data.internalGroupId !== undefined) {
      const internalGroupId = await this._validateInternalGroup(workspaceId, data.internalGroupId);
      if (internalGroupId !== ticket.internalGroupId) {
        patch.internalGroupId = internalGroupId;
        changes.internalGroupId = { from: ticket.internalGroupId ?? null, to: internalGroupId ?? null };
      }
    }
    // Due-date edits (QA 08-04 #13). dueBy carries the ownership marker:
    // 'manual' pins the clock against any future SLA recompute; clearing the
    // date clears the marker too (back to "SLA may own this"). frDueBy edits
    // don't touch the marker — it describes the RESOLUTION clock only.
    if (data.dueBy !== undefined) {
      const next = data.dueBy ? new Date(data.dueBy) : null;
      const prevMs = ticket.dueBy ? new Date(ticket.dueBy).getTime() : null;
      if ((next ? next.getTime() : null) !== prevMs) {
        patch.dueBy = next;
        patch.dueBySetBy = next ? 'manual' : null;
        changes.dueBy = {
          from: ticket.dueBy ? new Date(ticket.dueBy).toISOString() : null,
          to: next ? next.toISOString() : null,
        };
      }
    }
    if (data.frDueBy !== undefined) {
      const next = data.frDueBy ? new Date(data.frDueBy) : null;
      const prevMs = ticket.frDueBy ? new Date(ticket.frDueBy).getTime() : null;
      if ((next ? next.getTime() : null) !== prevMs) {
        patch.frDueBy = next;
        changes.frDueBy = {
          from: ticket.frDueBy ? new Date(ticket.frDueBy).toISOString() : null,
          to: next ? next.toISOString() : null,
        };
      }
    }
    // "Also for" additional requesters (Phase MR1): order-insensitive
    // comparison so a re-sent identical list is a no-op (no audit, no mirror
    // churn). Audited as its own cc_changed entry with the full old/new lists.
    if (data.ccEmails !== undefined) {
      const prev = (Array.isArray(ticket.ccEmails) ? ticket.ccEmails : []).map((e) => String(e).toLowerCase());
      const same = prev.length === data.ccEmails.length && prev.every((e) => data.ccEmails.includes(e));
      if (!same) {
        patch.ccEmails = data.ccEmails;
        changes.ccEmails = { from: prev, to: data.ccEmails };
      }
    }

    if (Object.keys(patch).length === 0) {
      // A customFields-only PATCH is still a change — setValues already
      // persisted + audited it; reflect the merged values in the return.
      if (customFieldsResult) {
        if (emitEvent && Object.keys(customFieldChanges).length) {
          await this._emitFieldsUpdated({
            ticket, changes: customFieldChanges, actor, source: eventSource, auditRowId: customFieldsResult.auditRowId ?? null,
          });
        }
        return { ...ticket, customFields: customFieldsResult.customFields, displayRef: ticketDisplayRef(ticket), changed: true };
      }
      return { ...ticket, displayRef: ticketDisplayRef(ticket), changed: false };
    }
    // The FS fallback mirror doesn't carry due dates (FS SLA policies own
    // due_by there) — a due-only edit needs no mirror churn.
    const dueChanges = {};
    if (changes.dueBy) dueChanges.dueBy = changes.dueBy;
    if (changes.frDueBy) dueChanges.frDueBy = changes.frDueBy;
    const ccChanged = Boolean(changes.ccEmails);
    const otherChanges = Object.fromEntries(Object.entries(changes).filter(([k]) => !(k in dueChanges) && k !== 'ccEmails'));
    const dueOnly = Object.keys(otherChanges).length === 0 && !ccChanged && Object.keys(dueChanges).length > 0;
    if (!dueOnly) Object.assign(patch, await this._mirrorStatePatch(ticket, workspaceId, 'pending'));
    // QA 11-23 item 2: a priority edit is its own priority_changed row (below),
    // not part of the fields_updated row — one line in the history, not two.
    // _audit would have stamped the activity time; a priority-only edit does it here.
    if (changes.priority) patch.lastRealActivityAt = new Date();
    const auditedFieldChanges = Object.fromEntries(Object.entries(otherChanges).filter(([k]) => k !== 'priority'));

    const updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: patch,
      include: TICKET_INCLUDE,
    });

    // Due edits get their own audit type (due_changed) so SLA-clock history
    // reads distinctly in the activity timeline; other field edits keep the
    // generic fields_updated entry.
    let auditRow = null; // first audit row of this write anchors the event stamp
    if (changes.priority) {
      const row = await recordPriorityChange({
        ticketId: ticket.id,
        from: changes.priority.from,
        to: changes.priority.to,
        source: prioritySource || prioritySourceForActor(actor),
        actor,
        note: priorityNote,
      });
      auditRow = auditRow || row;
    }
    if (Object.keys(auditedFieldChanges).length) {
      const row = await this._audit(ticket.id, 'fields_updated', actor, { changes: auditedFieldChanges });
      auditRow = auditRow || row;
    }
    if (Object.keys(dueChanges).length) {
      const row = await this._audit(ticket.id, 'due_changed', actor, { changes: dueChanges });
      auditRow = auditRow || row;
    }
    // "Also for" edits get their own cc_changed entry (old/new lists) so the
    // activity timeline reads "additional requesters changed", not "fields".
    if (ccChanged) {
      const row = await this._audit(ticket.id, 'cc_changed', actor, { from: changes.ccEmails.from, to: changes.ccEmails.to });
      auditRow = auditRow || row;
    }
    // ONE ticket.fields_updated per PATCH (TU-5): union of field + due + cc +
    // custom-field changes, stamped with the first audit row of this write.
    if (emitEvent) {
      await this._emitFieldsUpdated({
        ticket, changes: { ...changes, ...customFieldChanges }, actor, source: eventSource, auditRowId: auditRow?.id ?? null,
      });
    }
    // A new requester changes "other tickets from this requester" on this
    // ticket and on both requesters' other tickets: drop every cached answer.
    if (changes.requester) invalidateRelatedTicketsCache(null);
    this._broadcast(workspaceId, 'updated', updated, { changes: Object.keys(changes) });
    // QA 11-24 item 10: a source change is sent to the FreshService copy too.
    if (!dueOnly) {
      if (changes.source) await mirrorService.enqueueFieldSync(workspaceId, ticket.id, { syncSource: true });
      else await mirrorService.enqueueFieldSync(workspaceId, ticket.id);
    }
    // Subject/description changed → the content embedding is stale (P5.2).
    if (changes.subject || changes.description) this._refreshEmbedding(ticket.id, workspaceId);
    // A manual (non-AI) category change should fire the same agent-alert trigger
    // the AI pipeline does — otherwise "re-categorized" alerts miss coordinator edits.
    if (changes.internalCategoryId || changes.internalSubcategoryId) {
      import('./agentAlertService.js').then(({ default: s }) => s.evaluate('recategorized', ticket.id)).catch(() => {});
    }
    // A priority change made here in-app must record a priority event too, so
    // escalation notifications + per-agent "My alerts" fire (QA 07-20 #7) — the
    // FS-sync path only catches changes made in FreshService.
    if (changes.priority) {
      import('./ticketPriorityEventService.js').then(({ default: s }) => s.recordNativePriorityChange({
        ticketId: ticket.id,
        workspaceId,
        fromPriorityId: changes.priority.from,
        toPriorityId: changes.priority.to,
      })).catch(() => {});
    }
    return { ...updated, displayRef: ticketDisplayRef(updated), changed: true };
  }

  /**
   * FS-born field write-back (assignee / status / priority / TP categories).
   * FreshService stays the source of truth: we PUT to FS FIRST, verify its
   * echoed ticket actually carries the requested values, and only then update
   * our row — an FS failure (or silent non-acceptance) changes NOTHING
   * locally, so the two systems can never diverge through this path.
   */
  async updateFsTicket(ticketId, workspaceId, input, actor, { allowAssignableOnly = false, assignableOnlyFact = false, notifyLifecycle = true, auditDetails: auditDetailsIn = null, handOver = false, suppressRequesterMail = false, handBackAlertTo = null, onlyIfUnassigned = false, familyParentOverride = null, familyOwnerBypass = false } = {}) {
    // QA 12-18 #4: a confirmed move of a family parent away from its owner rides the audit row.
    const auditDetails = familyParentOverride
      ? { ...(auditDetailsIn && typeof auditDetailsIn === 'object' && !Array.isArray(auditDetailsIn) ? auditDetailsIn : {}), familyParentOverride }
      : auditDetailsIn;
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      include: TICKET_INCLUDE,
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    if (ticket.origin === TICKET_ORIGIN.TICKETPULSE || !ticket.freshserviceTicketId) {
      throw new ValidationError('This ticket is Ticket Pulse-owned — edit it directly, no FreshService sync needed');
    }
    // onlyIfUnassigned (back-from-team give-back, 8 Dec 2026): someone has it
    // already → nothing is written here or in FreshService.
    if (onlyIfUnassigned && input?.assignedTechId && ticket.assignedTechId) {
      return {
        ...ticket, displayRef: ticketDisplayRef(ticket), synced: [], noChanges: true, raced: true, skipped: 'already_assigned',
      };
    }
    // QA 12-18 #4 (review round 1): the family-parent check, as in assignTicket.
    // Ticket Pulse's own writers lose only the assignee change (the rest of the
    // edit still applies); anyone else gets the plain 409.
    if (input?.assignedTechId !== undefined && !familyOwnerBypass && !familyParentOverride) {
      const { familyMoveVerdict } = await import('./familyParentGuard.js');
      const verdict = await familyMoveVerdict({
        ticketId: ticket.id, workspaceId, toTechId: input.assignedTechId, actor, currentAssigneeId: ticket.assignedTechId ?? null,
      });
      if (verdict?.skip) {
        const rest = { ...input };
        delete rest.assignedTechId;
        delete rest.handBack;
        if (!Object.keys(rest).length) {
          return { ...ticket, displayRef: ticketDisplayRef(ticket), synced: [], noChanges: true, skipped: 'family_parent', familyParent: verdict.info };
        }
        input = rest; // eslint-disable-line no-param-reassign
      }
    }
    // FreshService switch: Off → imported history. Adopt it, then apply the
    // same edit through the Ticket Pulse path (no FreshService call).
    if (!(await this._fsBornWritable(ticket, workspaceId, 'writeback'))) {
      const adopted = await this._adoptForWrite(ticket, workspaceId, actor);
      if (!adopted) return this._importedLeftAsIs(ticket);
      return this._applyFsEditNatively(adopted, workspaceId, input, actor, { allowAssignableOnly, assignableOnlyFact, notifyLifecycle, auditDetails, suppressRequesterMail, handBackAlertTo, onlyIfUnassigned, familyParentOverride });
    }

    const workspace = await this._getWorkspace(workspaceId);
    // Interactive client: high limiter priority + bounded queue wait. The
    // mirror's 'low'-priority client put user write-backs behind entire sync
    // sweeps — the multi-minute hangs QA saw as "network error" after 4 min.
    const client = await mirrorService.getInteractiveClient(workspaceId);
    if (!client) throw new ValidationError('FreshService is not configured for this workspace');

    const { getStatusId, getStatusString } = await import('../integrations/freshserviceTransformer.js');

    const fsPayload = {};
    const localPatch = {};
    const changes = {};

    if (input.status !== undefined) {
      // Workspace registry validation (Phase 8c — was the canonical-4
      // allowlist). Custom labels map to FS through their BASE status; a
      // label whose base can't resolve is rejected rather than shipped to FS
      // as the old silent Open(2) fallback.
      const valid = await statusService.assertValidStatus(workspaceId, input.status);
      // QA 10-30 #2: where Resolved is retired, FreshService gets Closed.
      const normalized = await import('./autoCloseResolvedService.js')
        .then(({ default: svc }) => svc.closedInsteadOfResolved(workspaceId, valid))
        .catch(() => valid);
      // Idempotency: re-applying the current status is a no-op, not another FS
      // write. (QA 231648: a timed-out-then-retried resolve wrote to FS twice,
      // and each FS transition emailed the requester.)
      if (normalized !== ticket.status) {
        const baseStatus = await statusService.baseStatusOf(workspaceId, normalized);
        const fsStatusId = getStatusId(normalized, { baseStatus, workspaceId });
        if (fsStatusId === null) {
          throw new ValidationError(`Status "${normalized}" has no FreshService equivalent — give it a base status in Settings → Ticket Ops → Ticket statuses`);
        }
        fsPayload.status = fsStatusId;
        localPatch.status = normalized;
        changes.status = { from: ticket.status, to: normalized };
      }
    }

    if (input.priority !== undefined) {
      const p = Number(input.priority);
      if (![1, 2, 3, 4].includes(p)) throw new ValidationError('Priority must be 1–4');
      fsPayload.priority = p;
      localPatch.priority = p;
      changes.priority = { from: ticket.priority, to: p };
    }

    // Resolution due (29 Sep 2026): FreshService's due_by is writable on the
    // same PUT. It cannot be removed there (every FS ticket carries one), so
    // clearing is refused; FreshService itself checks the date against the
    // first-response due and says so when it refuses.
    if (input.dueBy !== undefined) {
      if (input.dueBy === null || input.dueBy === '') {
        throw new ValidationError('FreshService tickets always have a resolution due date — pick a new date instead of removing it');
      }
      const due = new Date(input.dueBy);
      if (Number.isNaN(due.getTime())) throw new ValidationError('Resolution due must be a valid date and time');
      if (ticket.createdAt && due.getTime() <= new Date(ticket.createdAt).getTime()) {
        throw new ValidationError('The resolution due date must be after the ticket was created');
      }
      const currentMs = ticket.dueBy ? new Date(ticket.dueBy).getTime() : null;
      if (currentMs === null || Math.abs(currentMs - due.getTime()) >= 60 * 1000) {
        fsPayload.due_by = due.toISOString();
        localPatch.dueBy = due;
        localPatch.dueBySetBy = 'manual';
        changes.dueBy = { from: ticket.dueBy ? new Date(ticket.dueBy).toISOString() : null, to: due.toISOString() };
      }
    }

    let assignee = null;
    // Hand-back reason (QA 09-25 item 3): validated before FreshService is
    // touched; recorded once the write-back succeeds. Sync later ties it to
    // the rejected episode + rebound run it sees in FS activity.
    let fsHandBack = null;
    let fsHandBackKind = HAND_BACK_KINDS.UNASSIGN;
    if (input.assignedTechId !== undefined) {
      if (input.assignedTechId === null) {
        fsPayload.responder_id = null;
        localPatch.assignedTechId = null;
        // QA 10-07 #2: every unassign leaves a row, reason or not - the
        // hand-back sweep routes from it when the sync never reports it.
        // A hand-over is not a hand-back: the ticket closes, nobody routes it.
        if (ticket.assignedTechId && !handOver) fsHandBack = normalizeHandBack(input.handBack) || { code: 'skipped', note: null };
      } else {
        assignee = await this._validateTechnician(workspaceId, Number(input.assignedTechId), {
          allowAssignableOnly, assignableOnlyFact, currentAssigneeId: ticket.assignedTechId ?? null,
        });
        if (!assignee.freshserviceId || assignee.origin === 'local') {
          throw new ValidationError(`${assignee.name} is a local member (no FreshService license) and can only be assigned Ticket Pulse tickets, not FreshService tickets.`);
        }
        fsPayload.responder_id = Number(assignee.freshserviceId);
        localPatch.assignedTechId = assignee.id;
        // "Other teams" people are not in IT's groups; FreshService refuses
        // them on an "Everyone IT" ticket. Move it to their own group (e.g.
        // Coreshack) in the same write-back (2 Oct 2026).
        if (assignee.assignableOnly && ticket.groupId) {
          const { getFsGroups, pickHomeGroup } = await import('./fsHomeGroupService.js');
          const groups = await getFsGroups(workspaceId, client).catch(() => null);
          const home = pickHomeGroup(groups, assignee.freshserviceId, ticket.groupId);
          if (home) {
            const fromName = groups.find((g) => g.fsId === String(ticket.groupId))?.name || null;
            fsPayload.group_id = Number(home.fsId);
            localPatch.groupId = BigInt(home.fsId);
            changes.group = { from: fromName, to: home.name };
          }
        }
      }
      changes.assignee = { from: ticket.assignedTech?.name || null, to: assignee?.name || null };
      // QA 10-16 item 1: a reason for a change to another person, kept like a
      // hand-back (validated before FreshService is touched).
      if (assignee && ticket.assignedTechId && Number(ticket.assignedTechId) !== Number(assignee.id) && input.handBack) {
        fsHandBack = normalizeHandBack(input.handBack, { kind: HAND_BACK_KINDS.REASSIGN });
        fsHandBackKind = HAND_BACK_KINDS.REASSIGN;
      }
    }
    // QA 12-18 #5 (review round 1): checked against the workspace's setting, as in assignTicket.
    if (fsHandBack && ['not_asked', 'escalate'].includes(fsHandBack.code)) {
      const { default: handBackSettings } = await import('./handBackReasonSettingsService.js');
      fsHandBack = await handBackSettings.enforce(workspaceId, fsHandBack);
    }

    if (input.internalCategoryId !== undefined || input.internalSubcategoryId !== undefined) {
      const catId = input.internalCategoryId !== undefined ? input.internalCategoryId : ticket.internalCategoryId;
      const subId = input.internalSubcategoryId !== undefined ? input.internalSubcategoryId : null;
      await this._validateTaxonomy(workspaceId, catId, subId);
      const cat = catId ? await prisma.competencyCategory.findUnique({ where: { id: catId }, select: { name: true } }) : null;
      const sub = subId ? await prisma.competencyCategory.findUnique({ where: { id: subId }, select: { name: true } }) : null;
      // The TP taxonomy lives in FS as custom_lookup fields backed by custom
      // objects — FS silently drops plain strings, so resolve names to the
      // lookup records' display ids (same machinery the AI pipeline uses).
      const { default: settingsRepository } = await import('./settingsRepository.js');
      const { default: freshServiceActionService } = await import('./freshServiceActionService.js');
      const fsConfig = await settingsRepository.getFreshServiceConfigForWorkspace(workspaceId);
      try {
        fsPayload.custom_fields = await freshServiceActionService._resolveTicketPulseLookupFields(client, {
          localFields: { tpSkill: cat?.name || null, tpSubskill: sub?.name || null },
          customFields: {
            [fsConfig.tpSkillCustomField]: cat?.name || null,
            [fsConfig.tpSubskillCustomField]: sub?.name || null,
          },
        }, fsConfig);
      } catch (err) {
        if (isFsQueueTimeout(err)) throw new ServiceBusyError(FS_BUSY_MESSAGE);
        throw err;
      }
      Object.assign(localPatch, {
        internalCategoryId: catId ?? null,
        internalSubcategoryId: subId ?? null,
        tpSkill: cat?.name || null,
        tpSubskill: sub?.name || null,
      });
      changes.category = {
        from: [ticket.internalCategory?.name || ticket.tpSkill, ticket.internalSubcategory?.name || ticket.tpSubskill].filter(Boolean).join(' / ') || null,
        to: [cat?.name, sub?.name].filter(Boolean).join(' / ') || null,
      };
    }

    // "Also for" additional requesters on an FS-born ticket (Phase MR1): FS
    // owns the ticket, so the list rides the same PUT-first/verify seam as
    // the other fields (cc_emails is a documented ticket attribute). A silent
    // drop by FS is caught by the echo check below — nothing changes locally.
    if (input.ccEmails !== undefined) {
      const parsedCc = emailListSchema.safeParse(input.ccEmails);
      if (!parsedCc.success) throw new ValidationError(zodMessage(parsedCc.error));
      const prev = (Array.isArray(ticket.ccEmails) ? ticket.ccEmails : []).map((e) => String(e).toLowerCase());
      const same = prev.length === parsedCc.data.length && prev.every((e) => parsedCc.data.includes(e));
      if (!same) {
        fsPayload.cc_emails = parsedCc.data;
        localPatch.ccEmails = parsedCc.data;
        changes.ccEmails = { from: prev, to: parsedCc.data };
      }
    }

    // Subject / description / requester on an FS-born ticket (Phase ET2, QA
    // 08-27 #1): FS's PUT /tickets accepts all three; each rides the same
    // write-first/verify seam. Description goes up as HTML (FS stores HTML +
    // derives description_text); requester maps TP requester → FS requester
    // id and refuses clearly when the person has no FreshService record.
    if (input.subject !== undefined) {
      const parsedSubject = fsSubjectSchema.safeParse(input.subject);
      if (!parsedSubject.success) throw new ValidationError(zodMessage(parsedSubject.error));
      if (parsedSubject.data !== ticket.subject) {
        fsPayload.subject = parsedSubject.data;
        localPatch.subject = parsedSubject.data;
        changes.subject = { from: ticket.subject, to: parsedSubject.data };
      }
    }
    let descriptionNormalized = null;
    if (input.description !== undefined) {
      const parsedDescription = fsDescriptionSchema.safeParse(input.description);
      if (!parsedDescription.success) throw new ValidationError(zodMessage(parsedDescription.error));
      descriptionNormalized = normalizeDescriptionInput(parsedDescription.data);
      if (!descriptionNormalized.description) throw new ValidationError('Description cannot be emptied on a FreshService ticket');
      if (descriptionNormalized.description !== ticket.description) {
        fsPayload.description = descriptionNormalized.description;
        localPatch.description = descriptionNormalized.description;
        localPatch.descriptionText = descriptionNormalized.descriptionText;
        changes.description = { changed: true };
      }
    }
    if (input.requesterId !== undefined || input.requesterEmail !== undefined) {
      if (input.requesterId !== undefined && !(Number.isInteger(Number(input.requesterId)) && Number(input.requesterId) > 0)) {
        throw new ValidationError('requesterId must be a positive integer');
      }
      const nextRequester = await this.resolveRequester(workspaceId, {
        requesterId: input.requesterId !== undefined ? Number(input.requesterId) : undefined,
        requesterEmail: input.requesterEmail,
        requesterName: input.requesterName,
      });
      if (nextRequester.id !== ticket.requesterId) {
        if (!nextRequester.freshserviceId) {
          throw new ValidationError(`${nextRequester.name || nextRequester.email} has no FreshService requester record, so FreshService cannot own this change — pick a requester who exists in FreshService, or change the requester in FreshService.`);
        }
        fsPayload.requester_id = Number(nextRequester.freshserviceId);
        localPatch.requesterId = nextRequester.id;
        changes.requester = {
          from: ticket.requester ? { id: ticket.requester.id, name: ticket.requester.name, email: ticket.requester.email } : null,
          to: { id: nextRequester.id, name: nextRequester.name, email: nextRequester.email },
        };
      }
    }

    if (Object.keys(fsPayload).length === 0) {
      // Everything requested already matches (e.g. a retried status change) —
      // succeed as a no-op instead of erroring or re-writing FS.
      return { ...ticket, displayRef: ticketDisplayRef(ticket), synced: [], noChanges: true };
    }

    // FreshService will not resolve or close a parent while its child tickets
    // are open (29 Sep 2026). Ask it first, so the agent sees which children
    // are in the way instead of an opaque refusal.
    if (localPatch.status) {
      const nextBase = await statusService.baseStatusOf(workspaceId, localPatch.status);
      const currentBase = await statusService.baseStatusOf(workspaceId, ticket.status);
      if (TERMINAL_STATUSES.includes(nextBase) && !TERMINAL_STATUSES.includes(currentBase)) {
        const { assertNoOpenFsChildren } = await import('./fsTicketRelationService.js');
        await assertNoOpenFsChildren(ticket, workspaceId, client);
      }
    }

    // 1) Write to FreshService — any failure aborts before local changes.
    //    Slow write-backs are logged: the custom-field lookup resolution can
    //    take multiple FS calls on the rate-limited client (QA 231648).
    const fsWriteStartedAt = Date.now();
    let fsTicket;
    try {
      fsTicket = await client.updateTicketFields(Number(ticket.freshserviceTicketId), fsPayload);
    } catch (err) {
      // Queue-wait timeout = the PUT never launched; nothing changed anywhere.
      if (isFsQueueTimeout(err)) throw new ServiceBusyError(FS_BUSY_MESSAGE);
      const fsDetail = getFreshServiceDetail(err);
      const fieldErrors = Array.isArray(fsDetail?.errors) ? fsDetail.errors : [];
      // FreshService closure rules can demand a department the ticket never
      // got (QA 07-10, #231072: closing failed with an opaque "Validation
      // failed"). Auto-fill it from the ticket/requester — what the FS UI
      // would default to — and retry once.
      if (fieldErrors.some((fe) => fe.field === 'department_id')) {
        let departmentId = null;
        try {
          const fsCurrent = await client.getTicket(Number(ticket.freshserviceTicketId));
          departmentId = fsCurrent?.department_id || null;
          if (!departmentId && fsCurrent?.requester_id) {
            const fsRequester = await client.fetchRequester(fsCurrent.requester_id);
            departmentId = fsRequester?.department_ids?.[0] || null;
          }
        } catch { /* fall through to the resolver / descriptive error below */ }
        // Step 3 (QA 08-05 #6, Cambio #236253): neither the FS ticket nor its
        // FS requester has a department — reuse the mirror-create resolver
        // (TP department → requester's Entra office location / department →
        // workspace fallback). Retry-on-failure ONLY: we never proactively
        // send department_id, which could overwrite a correct FS value.
        if (!departmentId) {
          departmentId = (await mirrorService.resolveDepartmentId(client, ticket)) || null;
        }
        if (departmentId) {
          try {
            fsTicket = await client.updateTicketFields(
              Number(ticket.freshserviceTicketId),
              { ...fsPayload, department_id: Number(departmentId) },
            );
            logger.info(`FS write-back: auto-filled required department ${departmentId} for #${ticket.freshserviceTicketId} (ticket → FS requester → Entra ladder)`);
          } catch (retryErr) {
            throw fsValidationError(retryErr);
          }
        } else {
          throw new ValidationError('FreshService requires a Department before this change, and none could be resolved — no department on the FS ticket, its requester, or an Entra office-location match for the requester. Set the Department in FreshService, then try again.');
        }
      } else {
        // QA 09-21 #1: a 405 means FreshService has the ticket as spam or
        // deleted (it refuses PUT on those). Reconcile the row now, so the
        // person sees it leave the queue instead of 40 s later on re-open.
        if (getFreshServiceStatus(err) === 405) {
          import('./syncService.js')
            .then(({ default: syncService }) => syncService.reconcileSingleTicket(ticket.id, workspaceId))
            .catch((e) => logger.debug(`Post-405 reconcile skipped (non-fatal): ${e.message}`));
        }
        // QA 09-25 item 6: "Assigned agent isn't a member of the group" —
        // name the person and the group instead of a generic rejection. We
        // never change the group for them.
        if (assignee && isFsGroupMembershipError(err)) {
          const groupName = await this._fsGroupName(workspaceId, ticket.groupId).catch(() => null);
          throw new ValidationError(`${assignee.name} isn't in FreshService group ${groupName ? `"${groupName}"` : 'on this ticket'}; add them to that group in FreshService or change the ticket's group. Nothing was changed in Ticket Pulse.`);
        }
        throw fsValidationError(err);
      }
    }
    const fsWriteMs = Date.now() - fsWriteStartedAt;
    if (fsWriteMs > 10000) {
      logger.warn(`Slow FS write-back for #${ticket.freshserviceTicketId}: ${Math.round(fsWriteMs / 1000)}s (${Object.keys(fsPayload).join(', ')})`, client.limiter?.getStats?.());
    }

    // 2) Verify FS actually accepted each value (a 200 with silently-dropped
    //    fields must NOT desync us).
    const rejected = [];
    if (fsPayload.status !== undefined && fsTicket.status !== fsPayload.status) {
      rejected.push(`status (FS kept ${getStatusString(fsTicket.status, { workspaceId })})`);
    }
    if (fsPayload.priority !== undefined && fsTicket.priority !== fsPayload.priority) rejected.push('priority');
    if (fsPayload.responder_id !== undefined && String(fsTicket.responder_id ?? '') !== String(fsPayload.responder_id ?? '')) rejected.push('assignee');
    if (fsPayload.group_id !== undefined && fsTicket.group_id !== undefined && String(fsTicket.group_id ?? '') !== String(fsPayload.group_id)) rejected.push('group');
    if (fsPayload.cc_emails !== undefined) {
      const echoed = (Array.isArray(fsTicket.cc_emails) ? fsTicket.cc_emails : []).map((e) => String(e).trim().toLowerCase());
      const wanted = fsPayload.cc_emails;
      const accepted = echoed.length === wanted.length && wanted.every((e) => echoed.includes(e));
      if (!accepted) rejected.push('additional requesters (cc_emails)');
    }
    if (fsPayload.custom_fields) {
      const cf = fsTicket.custom_fields || {};
      if (String(cf[workspace.tpSkillCustomField] ?? '') !== String(fsPayload.custom_fields[workspace.tpSkillCustomField] ?? '')) rejected.push('category');
      if (String(cf[workspace.tpSubskillCustomField] ?? '') !== String(fsPayload.custom_fields[workspace.tpSubskillCustomField] ?? '')) rejected.push('subcategory');
    }
    // Phase ET2 echo checks: subject exact; requester_id exact; description
    // as whitespace-collapsed TEXT (FS re-serializes the HTML it stores, so a
    // byte comparison would reject every accepted write) — when the echo
    // carries neither description nor description_text the field is
    // unverifiable and the write is trusted (logged), never rejected blindly.
    if (fsPayload.subject !== undefined && String(fsTicket.subject ?? '') !== fsPayload.subject) rejected.push('subject');
    if (fsPayload.requester_id !== undefined && String(fsTicket.requester_id ?? '') !== String(fsPayload.requester_id)) rejected.push('requester');
    if (fsPayload.due_by !== undefined && fsTicket.due_by) {
      if (Math.abs(new Date(fsTicket.due_by).getTime() - new Date(fsPayload.due_by).getTime()) >= 60 * 1000) rejected.push('resolution due');
      else localPatch.dueBy = new Date(fsTicket.due_by);
    }
    if (fsPayload.description !== undefined) {
      const collapse = (s) => String(s || '').replace(/\s+/g, ' ').trim();
      if (fsTicket.description === undefined && fsTicket.description_text === undefined) {
        logger.warn(`FS write-back: #${ticket.freshserviceTicketId} echo carries no description — accepted unverified`);
      } else {
        // FreshService's description_text keeps codes like &quot;; ours is decoded (Dec 2026).
        const echoedText = collapse(decodeEntities(fsTicket.description_text) ?? stripHtml(fsTicket.description));
        const sentText = collapse(descriptionNormalized?.descriptionText);
        if (echoedText !== sentText) {
          rejected.push('description');
          // 29 Sep 2026 (#244504): a description edit was refused on the echo
          // with no record of what differed. Log where the texts part ways.
          let at = 0;
          while (at < sentText.length && sentText[at] === echoedText[at]) at += 1;
          logger.warn(`FS write-back: #${ticket.freshserviceTicketId} description echo differs`, {
            sentLength: sentText.length,
            echoedLength: echoedText.length,
            at,
            sent: sentText.slice(Math.max(0, at - 30), at + 50),
            echoed: echoedText.slice(Math.max(0, at - 30), at + 50),
          });
        }
      }
    }
    if (rejected.length > 0) {
      throw new ValidationError(`FreshService did not accept: ${rejected.join(', ')} — nothing was changed in Ticket Pulse`);
    }

    // 3) FS confirmed — now mirror the same values locally. Resolution stamps
    //    key on the BASE status (Phase 8c) so custom terminal labels stamp too.
    //    Leaving a terminal status (Phase MB5 — board reopen of an FS-born
    //    ticket) clears the stamps and reopens the assignment episode exactly
    //    like changeStatus does for TP-born tickets.
    const now = new Date();
    let reopened = false;
    if (localPatch.status) {
      const newBase = await statusService.resolveBaseStatus(workspaceId, localPatch.status);
      const oldBase = await statusService.resolveBaseStatus(workspaceId, ticket.status);
      if (TERMINAL_STATUSES.includes(newBase) && !TERMINAL_STATUSES.includes(oldBase)) {
        localPatch.resolvedAt = ticket.resolvedAt || now;
        if (newBase === 'Closed') localPatch.closedAt = ticket.closedAt || now;
        // Closed by a hand-over: never an IT resolution (DS hand-over, Nov 2026).
        if (handOver) localPatch.resolvedByKind = 'handover';
      } else if (!TERMINAL_STATUSES.includes(newBase) && TERMINAL_STATUSES.includes(oldBase)) {
        localPatch.resolvedAt = null;
        localPatch.closedAt = null;
        localPatch.resolutionTimeSeconds = null;
        // Not resolved any more — by anyone (an Auto-help close included).
        localPatch.resolvedByKind = null;
        // A reopened hand-over is the team's ticket again (DS hand-over, Nov 2026).
        Object.assign(localPatch, handOverClearedOnReopen(ticket, { fromBase: oldBase, toBase: newBase, toStatus: localPatch.status }));
        reopened = true;
      }
    }
    if (localPatch.assignedTechId) {
      localPatch.assignedAt = now;
      if (!ticket.firstAssignedAt) localPatch.firstAssignedAt = now;
      localPatch.assignedBy = actor?.name || actor?.email || 'Ticket Pulse';
    }
    localPatch.lastRealActivityAt = now;
    if (fsTicket.updated_at) localPatch.freshserviceUpdatedAt = new Date(fsTicket.updated_at);

    const updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: localPatch,
      include: TICKET_INCLUDE,
    });
    if (reopened && updated.assignedTechId) {
      await prisma.ticketAssignmentEpisode.create({
        data: {
          ticketId: ticket.id,
          technicianId: updated.assignedTechId,
          workspaceId,
          startedAt: now,
          startMethod: 'unknown',
          startAssignedByName: actor?.name || null,
        },
      }).catch(() => { /* duplicate startedAt guard — harmless */ });
    }

    // QA 10-16 item 1: the reason's details ride the write-back's audit row
    // (kind, the new person, the escalation snapshot) - the hand-back row has
    // no column for them.
    const fsHandBackEvent = fsHandBack
      ? await this._handBackEvent({
        ticket, workspaceId, handBack: fsHandBack, kind: fsHandBackKind,
        toTechId: fsHandBackKind === HAND_BACK_KINDS.REASSIGN ? updated.assignedTechId : null,
        toTechName: fsHandBackKind === HAND_BACK_KINDS.REASSIGN ? (updated.assignedTech?.name || null) : null,
      })
      : null;
    const priorityMoved = Boolean(changes.priority) && Number(changes.priority.from) !== Number(changes.priority.to);
    const writeBackAudit = await this._audit(ticket.id, 'fs_write_back', actor, {
      changes,
      fsTicketId: Number(ticket.freshserviceTicketId),
      // Echoed FS updated_at — the sync guard (RO-5) treats any snapshot
      // whose FS updated_at is OLDER than this as stale and keeps the local
      // status until FreshService catches up.
      fsUpdatedAt: fsTicket.updated_at || null,
      ...(fsHandBackEvent ? { handBack: fsHandBackEvent } : {}),
      // QA 10-20 #2: a system close says why (grouping: "Combined into TP-10294").
      ...(auditDetails && typeof auditDetails === 'object' && !Array.isArray(auditDetails) ? auditDetails : {}),
      // QA 11-23 item 2: the priority part has its own priority_changed row;
      // History shows that one (this row keeps changes.priority for the echo guard).
      ...(priorityMoved ? { priorityLogged: true } : {}),
    });
    if (priorityMoved) {
      await recordPriorityChange({
        ticketId: ticket.id,
        from: changes.priority.from,
        to: changes.priority.to,
        source: prioritySourceForActor(actor),
        actor,
      });
    }
    // ticket.fields_updated (TU-5) for the FIELD part of a write-back —
    // status and assignee have their own triggers (status_changed /
    // assigned / reassigned fire from _notifyLifecycle below).
    {
      const fieldChanges = Object.fromEntries(Object.entries(changes)
        .filter(([key]) => key !== 'status' && key !== 'assignee' && key !== 'assignedTechId'));
      if (Object.keys(fieldChanges).length) {
        await this._emitFieldsUpdated({ ticket, changes: fieldChanges, actor, auditRowId: writeBackAudit?.id ?? null });
      }
    }
    if (changes.status && (updated.parkedUntil || ticket.parkedUntil)) {
      await import('./ticketParkService.js')
        .then(({ default: ticketParkService }) => ticketParkService.afterStatusChange(ticket.id, workspaceId, { newStatus: localPatch.status, actor }))
        .catch((err) => logger.warn(`Park end after status change skipped for ticket ${ticket.id}: ${err.message}`));
    }
    if (changes.status) {
      // In-process marker (RO-5): snapshot / fast refresh / on-open reconcile
      // consult it before overwriting the status we just wrote. The audit row
      // above is the durable fallback after a restart.
      import('./syncService.js')
        .then(({ default: syncService }) => syncService.notePendingStatusWriteback?.(ticket.id, {
          status: localPatch.status,
          fsUpdatedAt: fsTicket.updated_at || null,
        }))
        .catch(() => {});
    }
    // QA 10-15 #12: a status or owner changed here never told the workflows. The row is written above, so
    // when the 5-minute sync reads the FreshService copy it finds nothing new: no ticket.resolved_closed
    // (the closed e-mail), no status_changed, no assigned. Agents closing FreshService tickets in Ticket
    // Pulse missed 84 closed-e-mail runs in IT in one week. The event goes out here, once, like changeStatus.
    // The workflow engine's writes pass notifyLifecycle:false — its standing rule that
    // workflow status writes never fire status_changed, so workflows cannot set each other off.
    // Back-from-team give-back (8 Dec 2026): still every event; the requester side kept out of its mail.
    const giveBack = { ...(suppressRequesterMail ? { suppressRequesterMail: true } : {}), ...(handBackAlertTo ? { handBackAlertTo } : {}) };
    if (notifyLifecycle && (changes.status || 'assignee' in changes || 'assignedTechId' in changes)) {
      await this._notifyLifecycle(ticket, updated, { actorKind: resolvedByKindFromActor(actor), actor, ...giveBack });
    } else if (changes.status) {
      // A workflow's write-back tells no lifecycle listener (notifyLifecycle
      // false), so a close it makes ends the ticket's open approvals here
      // (20 Nov 2026). With notifyLifecycle on, the lifecycle service does it.
      await import('./approvalTicketCloseService.js')
        .then(({ closeApprovalsAfterStatusChange }) => closeApprovalsAfterStatusChange(ticket, updated, { source: 'freshservice_writeback' }))
        .catch((err) => logger.warn(`Approval close after write-back skipped for ticket ${ticket.id}: ${err.message}`));
    }
    if (changes.requester) invalidateRelatedTicketsCache(null);
    this._broadcast(workspaceId, 'fs_update', updated, { changes: Object.keys(changes) });
    // Subject/description changed → the content embedding is stale (P5.2).
    if (changes.subject || changes.description) this._refreshEmbedding(ticket.id, workspaceId);
    logger.info(`FS write-back OK for #${ticket.freshserviceTicketId} (ticket ${ticket.id}): ${Object.keys(changes).join(', ')} by ${actor?.email || 'unknown'}`);
    // Parity with assignTicket: a manual reassignment that overrode a completed
    // AI decision is flagged so the UI can ask for a one-click reason (the
    // correction feedback loop). Unassignments never prompt.
    const aiOverride = typeof localPatch.assignedTechId === 'number'
      ? await this._isAiOverride(ticket.id, workspaceId, localPatch.assignedTechId)
      : false;
    if (fsHandBack) {
      await ticketHandBackService.record({
        workspaceId,
        ticketId: ticket.id,
        technicianId: ticket.assignedTechId,
        actor,
        handBack: fsHandBack,
        selfHandBack: Boolean(actor?.technicianId) && Number(actor.technicianId) === Number(ticket.assignedTechId),
        origin: TICKET_ORIGIN.FRESHSERVICE,
      });
    }
    const reasonRecorded = fsHandBackKind === HAND_BACK_KINDS.REASSIGN && aiOverride
      ? await this._recordOverrideFromHandBack(ticket.id, workspaceId, localPatch.assignedTechId, fsHandBack, actor)
      : false;
    return { ...updated, displayRef: ticketDisplayRef(updated), synced: Object.keys(changes), aiOverride, reasonRecorded };
  }

  /**
   * QA 10-16 item 1: the `details.handBack` block of the audit row written
   * with a hand-back or a reassignment reason. Escalate also snapshots the
   * person's level in the ticket's category / subcategory. Never throws.
   */
  async _handBackEvent({ ticket, workspaceId, handBack, kind, toTechId = null, toTechName = null }) {
    let escalation = null;
    if (handBack?.code === 'escalate' && ticket.assignedTechId) {
      escalation = await import('./escalation/escalationService.js')
        .then(({ default: escalationService }) => escalationService.contextFor({
          workspaceId,
          ticketId: ticket.id,
          technicianId: ticket.assignedTechId,
          technicianName: ticket.assignedTech?.name || null,
          ticket,
        }))
        .catch((err) => {
          logger.warn(`Escalation snapshot skipped for ticket ${ticket.id}: ${err.message}`);
          return null;
        });
    }
    return {
      code: handBack.code,
      label: handBackLabel(handBack.code),
      note: handBack.note || null,
      kind,
      fromTechId: ticket.assignedTechId || null,
      fromTechName: ticket.assignedTech?.name || null,
      ...(kind === HAND_BACK_KINDS.REASSIGN ? { toTechId: toTechId || null, toTechName: toTechName || null } : {}),
      ...(escalation ? { escalation } : {}),
    };
  }

  /**
   * A reassignment over a completed AI pick: the reason from the one dialog
   * also feeds the AI correction loop, so nobody is asked twice. Never throws.
   */
  async _recordOverrideFromHandBack(ticketId, workspaceId, toTechId, handBack, actor) {
    const code = overrideCodeFor(handBack?.code);
    if (!code || !toTechId) return false;
    try {
      const { default: assignmentCorrectionService } = await import('./assignmentCorrectionService.js');
      const label = handBackLabel(handBack.code);
      const correction = await assignmentCorrectionService.recordManualReassignReason(ticketId, workspaceId, {
        toTechnicianId: toTechId,
        reasonCode: code,
        reason: `${label}${handBack.note ? ` - ${handBack.note}` : ''}`,
        actorEmail: actor?.email || null,
      });
      return Boolean(correction);
    } catch (err) {
      logger.warn(`Override reason from the reassign dialog skipped for ticket ${ticketId}: ${err.message}`);
      return false;
    }
  }

  /** FS group display name for the membership error (best-effort). */
  async _fsGroupName(workspaceId, fsGroupId) {
    if (!fsGroupId) return null;
    const group = await prisma.group.findFirst({
      where: { workspaceId, freshserviceId: BigInt(fsGroupId) },
      select: { name: true },
    });
    return group?.name || null;
  }

  /**
   * Manual noise/spam flag. The flag is Ticket Pulse's own classification, so
   * it works for any origin; the optional auto-resolve is TP-born only
   * (FS-born status belongs to FreshService).
   */
  /**
   * On-open thread refresh for FS-born tickets: the preheat only covers
   * today's cohort, so requester replies on older FS tickets never reached
   * the cached thread (QA 07-06 #4). Reuses the preheat's idempotent
   * transform + bulkUpsert; broadcasts when anything new arrives.
   */
  /**
   * Hydrate a resolved FS-born ticket's conversation thread on the LOW lane.
   * The on-open hydration only fires when somebody views the ticket in Ticket
   * Pulse — fast FS-side closers never trigger it, so their notes were
   * invisible to the mirror and every thread-based measurement (the
   * resolution-notes review, Sep 2026). Resolution is the natural moment the
   * record should become analysis-grade.
   */
  async hydrateThreadOnResolution(ticketId) {
    const ticket = await prisma.ticket.findUnique({
      where: { id: ticketId },
      select: { id: true, workspaceId: true, freshserviceTicketId: true, origin: true, status: true, displayRef: true },
    });
    if (!ticket?.freshserviceTicketId) return;
    const client = await mirrorService.getClient(ticket.workspaceId).catch(() => null);
    if (!client) return;
    await this._refreshFsBornThread(ticket, { client, broadcast: false });
  }

  async _refreshFsBornThread(ticket, { client: injectedClient = null, broadcast = true } = {}) {
    if (!ticket.freshserviceTicketId) return;
    // FreshService switch: an adopted ticket's FS id is a tombstone; Off reads nothing.
    if (isAdopted(ticket)) return;
    if (!(await fsGate(ticket.workspaceId, 'thread_pull'))) return;
    // Interactive client: the reader is on the page waiting for the thread.
    // If the queue is congested the 15s budget makes this refresh a silent
    // skip (caller swallows the rejection) rather than minutes-late data.
    // (Background callers inject the low-priority mirror client instead.)
    const client = injectedClient || await mirrorService.getInteractiveClient(ticket.workspaceId);
    if (!client) return;
    const fsTicketId = Number(ticket.freshserviceTicketId);
    // Ticket detail carries the ticket-level attachments (email files land on
    // the ticket, not a conversation) — the list sync never sees them (QA
    // 07-08: FS #232127 had a PDF while TP showed "Attachments (0)").
    const [conversations, detail] = await Promise.all([
      client.fetchTicketConversations(fsTicketId, { maxEntries: 60 }),
      client.getTicket(fsTicketId).catch(() => null),
    ]);
    let upserted = 0;
    if (conversations?.length) {
      const { transformTicketConversationEntries } = await import('../integrations/freshserviceTransformer.js');
      const entries = transformTicketConversationEntries(conversations, {
        ticketId: ticket.id,
        workspaceId: ticket.workspaceId,
      });
      if (entries.length) ({ upserted } = await ticketThreadRepository.bulkUpsert(entries));
    }
    let ingested = 0;
    try {
      const fsTicket = detail?.ticket || detail;
      ingested = await attachmentService.ingestForFsTicket(ticket, { fsTicket, conversations });
    } catch (err) {
      logger.warn(`FS attachment ingest on open failed for ticket ${ticket.id} (non-fatal): ${err.message}`);
    }
    if (broadcast && (upserted > 0 || ingested > 0)) {
      this._broadcast(ticket.workspaceId, 'reply', ticket, { refreshedFromFs: upserted, attachmentsIngested: ingested });
    }
  }

  // Time tracking was retired on request (QA 07-07 #7). The nullable
  // time_spent/billable columns stay in the schema — dropping them is a
  // destructive migration with no user-visible upside; old entries remain
  // readable in the audit trail.

  /**
   * Verified solutions (QA 09-22 #6). Any origin, any status — a closed
   * FS-born ticket is exactly the kind of thing worth marking in hindsight.
   * Ticket Pulse-only: nothing is written to FreshService. The note defaults
   * to the resolution note so "what fixed it" is there without retyping.
   */
  async setSolution(ticketId, workspaceId, { verified = true, note = null } = {}, actor) {
    const ticket = await prisma.ticket.findFirst({ where: { id: ticketId, workspaceId } });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    const flag = verified !== false && verified !== 'false';
    const typed = String(note ?? '').trim();
    const cleanNote = flag ? (typed || ticket.solutionNote || ticket.resolutionNote || '').trim().slice(0, 4000) || null : null;
    const who = actor?.name || actor?.email || null;
    const updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: flag
        ? { solutionVerifiedAt: ticket.solutionVerifiedAt || new Date(), solutionVerifiedBy: ticket.solutionVerifiedBy || who, solutionNote: cleanNote }
        : { solutionVerifiedAt: null, solutionVerifiedBy: null, solutionNote: null },
      include: TICKET_INCLUDE,
    });
    await this._audit(ticket.id, flag ? 'solution_verified' : 'solution_cleared', actor, { note: cleanNote });
    this._broadcast(workspaceId, 'solution', updated, { solutionVerified: flag });
    return { ...updated, displayRef: ticketDisplayRef(updated) };
  }

  /**
   * "Verified solutions in this category": the most specific match first
   * (same subcategory), then the category, then the FreshService category
   * string for tickets the taxonomy has not placed. Never the ticket itself.
   */
  async solutionSuggestions(ticketId, workspaceId, { limit = 5 } = {}) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      select: { id: true, internalCategoryId: true, internalSubcategoryId: true, category: true },
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    const select = {
      id: true, nativeNumber: true, origin: true, freshserviceTicketId: true, subject: true, status: true,
      solutionNote: true, resolutionNote: true, solutionVerifiedAt: true, solutionVerifiedBy: true, resolvedAt: true,
      internalCategory: { select: { id: true, name: true } },
      internalSubcategory: { select: { id: true, name: true } },
      assignedTech: { select: { id: true, name: true } },
    };
    const tiers = [];
    if (ticket.internalSubcategoryId) tiers.push({ scope: 'subcategory', where: { internalSubcategoryId: ticket.internalSubcategoryId } });
    if (ticket.internalCategoryId) tiers.push({ scope: 'category', where: { internalCategoryId: ticket.internalCategoryId } });
    if (ticket.category) tiers.push({ scope: 'category', where: { category: ticket.category } });
    const seen = new Set([ticket.id]);
    const items = [];
    let scope = null;
    for (const tier of tiers) {
      if (items.length >= limit) break;
      const rows = await prisma.ticket.findMany({
        where: { workspaceId, solutionVerifiedAt: { not: null }, id: { notIn: [...seen] }, ...tier.where },
        orderBy: { solutionVerifiedAt: 'desc' },
        take: limit - items.length,
        select,
      });
      for (const r of rows) {
        seen.add(r.id);
        items.push({ ...r, displayRef: ticketDisplayRef(r), matchedOn: tier.scope });
      }
      if (rows.length && !scope) scope = tier.scope;
    }
    return { items, scope, hasCategory: tiers.length > 0 };
  }

  async setNoise(ticketId, workspaceId, { noise = true, resolve = false } = {}, actor) {
    const ticket = await prisma.ticket.findFirst({ where: { id: ticketId, workspaceId } });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    const flag = noise !== false && noise !== 'false';

    let updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: { isNoise: flag, ...(flag ? {} : { noiseRuleMatched: null }) },
      include: TICKET_INCLUDE,
    });
    await this._audit(ticket.id, flag ? 'noise_flagged' : 'noise_cleared', actor, { manual: true });

    let resolved = false;
    if (flag && resolve && ticket.origin === TICKET_ORIGIN.TICKETPULSE && !TERMINAL_STATUSES.includes(ticket.status)) {
      updated = await this.changeStatus(ticket.id, workspaceId, 'Resolved', actor);
      resolved = true;
    } else {
      // Marked as noise by hand: an AI suggestion still waiting has nothing left to decide.
      if (flag) await this._settleReviews(updated, actor, { noise: true });
      this._broadcast(workspaceId, 'noise', updated, { isNoise: flag });
    }
    return { ...updated, displayRef: ticketDisplayRef(updated), isNoise: flag, resolved };
  }

  /**
   * @param {object} [options]
   * @param {boolean} [options.fromFreshService] the change was made on the
   *   ticket's FreshService copy and is being adopted here (latest change
   *   wins, 23 Sep 2026): not written back, and no resolution reason demanded
   *   (the person closed it in FreshService, where there is no such field).
   */
  async changeStatus(ticketId, workspaceId, status, actor, { resolutionReason = null, resolutionNote = null, fromFreshService = false, notifyLifecycle = true, handedOver = false } = {}) {
    // Per-workspace registry validation (Phase 8a) — replaces the hardcoded
    // NATIVE_TICKET_STATUSES allowlist. Returns the canonical-cased label.
    status = await statusService.assertValidStatus(workspaceId, status);
    // QA 10-30 #2: where Resolved is retired, Resolved becomes Closed — and a
    // Resolved that came from the FreshService copy is written back as Closed.
    const asked = status;
    status = await import('./autoCloseResolvedService.js')
      .then(({ default: svc }) => svc.closedInsteadOfResolved(workspaceId, status))
      .catch(() => asked);
    const retiredSwap = status !== asked;
    const ticket = await this._requireNativeTicket(ticketId, workspaceId);
    if (ticket.status === status) {
      return { ...ticket, displayRef: ticketDisplayRef(ticket), changed: false };
    }

    // Lifecycle logic keys on the BASE status, never the label, so custom
    // statuses behave like the base they map to (a Pending-base "Waiting on
    // vendor" pauses nothing terminal; a Resolved-base "Fixed" stamps
    // resolvedAt). Unknown legacy labels ('Deleted', pre-registry strings)
    // resolve to null base = non-terminal, matching the old literal checks.
    const oldBase = await statusService.baseStatusOf(workspaceId, ticket.status);
    const newBase = await statusService.baseStatusOf(workspaceId, status);

    const now = new Date();
    const patch = { status, ...(await this._mirrorStatePatch(ticket, workspaceId, fromFreshService && !retiredSwap ? 'mirrored' : 'pending')) };
    const wasTerminal = TERMINAL_STATUSES.includes(oldBase);
    const isTerminal = TERMINAL_STATUSES.includes(newBase);

    // Roll-up (Simorgh B8 — Vahid, 19 Sep 2026): a parent cannot close while a
    // child ticket is still open. 409 open_children, for people and the API.
    if (isTerminal && !wasTerminal) await ticketRollUpService.assertNoOpenChildren(ticket.id, workspaceId);
    // A laptop return ticket says what happened to each laptop first (409 laptop_return_open).
    if (isTerminal && !wasTerminal) await (await import('./assetronReturnService.js')).default.assertReturnDone(ticket.id);
    // A closing parent is no longer "ready to close" — it is closed.
    if (isTerminal) patch.readyToCloseAt = null;

    // Resolution reason (Simorgh C4): demanded on Security-category tickets,
    // accepted on any. Validated BEFORE anything is written so a missing
    // reason is a clean 400, not a half-applied status change.
    if (isTerminal) {
      // A hand-over (handOverTicket) closes a ticket another team now owns:
      // no resolution reason is asked for (IT did not resolve it), and the
      // kind says so, so it never counts as an IT resolution.
      const resolution = validateResolution(
        { resolutionReason, resolutionNote },
        { required: !fromFreshService && requiresResolutionReason(ticket) && !ticket.resolutionReason && !handedOver },
      );
      // Closed on the FreshService copy: same kind the on-open mirror-back
      // records (syncService.reconcileSingleTicket).
      const kind = fromFreshService ? 'freshservice' : resolvedByKindFromActor(actor);
      const closeKind = handedOver ? 'handover' : kind;
      if (resolution.resolutionReason) {
        patch.resolutionReason = resolution.resolutionReason;
        patch.resolutionNote = resolution.resolutionNote;
        patch.resolvedByKind = closeKind;
      } else if (!ticket.resolvedByKind || handedOver) {
        patch.resolvedByKind = closeKind;
      }
    }

    if (newBase === 'Resolved') {
      patch.resolvedAt = now;
      patch.resolutionTimeSeconds = ticket.resolutionTimeSeconds
        ?? Math.max(0, Math.round((now.getTime() - new Date(ticket.createdAt).getTime()) / 1000));
    } else if (newBase === 'Closed') {
      patch.closedAt = now;
      if (!ticket.resolvedAt) {
        patch.resolvedAt = now;
        patch.resolutionTimeSeconds = ticket.resolutionTimeSeconds
          ?? Math.max(0, Math.round((now.getTime() - new Date(ticket.createdAt).getTime()) / 1000));
      }
    } else if (wasTerminal && !isTerminal) {
      // Reopening: the ticket is no longer resolved — and its reason is stale.
      patch.resolvedAt = null;
      patch.closedAt = null;
      patch.resolutionTimeSeconds = null;
      patch.resolutionReason = null;
      patch.resolutionNote = null;
      patch.resolvedByKind = null;
      // A reopened hand-over is the team's ticket again (DS hand-over, Nov 2026).
      Object.assign(patch, handOverClearedOnReopen(ticket, { fromBase: oldBase, toBase: newBase, toStatus: status }));
    }

    const updated = await prisma.ticket.update({
      where: { id: ticket.id },
      data: patch,
      include: TICKET_INCLUDE,
    });

    if (isTerminal && ticket.assignedTechId) {
      await prisma.ticketAssignmentEpisode.updateMany({
        where: { ticketId: ticket.id, technicianId: ticket.assignedTechId, endedAt: null },
        data: { endedAt: now, endMethod: 'closed', endActorName: actor?.name || null },
      });
    } else if (wasTerminal && !isTerminal && updated.assignedTechId) {
      await prisma.ticketAssignmentEpisode.create({
        data: {
          ticketId: ticket.id,
          technicianId: updated.assignedTechId,
          workspaceId,
          startedAt: now,
          startMethod: 'unknown',
          startAssignedByName: actor?.name || null,
        },
      }).catch(() => { /* duplicate startedAt guard — harmless */ });
    }

    await this._audit(ticket.id, 'status_changed', actor, {
      oldStatus: ticket.status, newStatus: status,
      ...(patch.resolutionReason ? { resolutionReason: patch.resolutionReason, resolutionNote: patch.resolutionNote } : {}),
      ...(fromFreshService ? { via: 'freshservice', note: `Changed in FreshService by ${String(actor?.name || '').replace(/ \(in FreshService\)$/, '')}` } : {}),
    });
    // ticket.status_changed (with from/to extra) is derived inside
    // _notifyLifecycle now — single emit path shared with the FS sync, with a
    // stable dedupe stamp instead of the old Date.now() one. The actor rides
    // along so the status-changed webhook can say WHO (Simorgh D3).
    // Not awaited (19 Oct 2026): the "resolved or closed" workflows draft their
    // e-mail with the AI, which held the person's click for ~5 s. The status is
    // saved and the FreshService copy is queued before this; the workflows run
    // on in the background and log their own failures (_notifyLifecycle never throws).
    // notifyLifecycle:false — a workflow's write (carried from updateFsTicket on
    // a just-adopted ticket): no status_changed, exactly as on the FS path; a
    // close still ends the ticket's open approvals.
    if (notifyLifecycle) {
      this._notifyLifecycle(ticket, updated, { actorKind: resolvedByKindFromActor(actor), actor });
    } else if (isTerminal && !wasTerminal) {
      await import('./approvalTicketCloseService.js')
        .then(({ closeApprovalsAfterStatusChange }) => closeApprovalsAfterStatusChange(ticket, updated, { source: 'workflow' }))
        .catch((err) => logger.warn(`Approval close after status change skipped for ticket ${ticket.id}: ${err.message}`));
    }
    this._broadcast(workspaceId, 'status', updated, { oldStatus: ticket.status });
    // Parked (plans/PARKED_BUILD_PLAN.md): a status change that is not the
    // park's own ends the park — a person, the API, bulk, or a change adopted
    // from FreshService moved the ticket on.
    if (updated.parkedUntil || ticket.parkedUntil) {
      await import('./ticketParkService.js')
        .then(({ default: ticketParkService }) => ticketParkService.afterStatusChange(ticket.id, workspaceId, { newStatus: status, actor }))
        .catch((err) => logger.warn(`Park end after status change skipped for ticket ${ticket.id}: ${err.message}`));
    }
    // Adopted from FreshService: the copy already has it — no echo write.
    if (!fromFreshService) await mirrorService.enqueueFieldSync(workspaceId, ticket.id);
    // Roll-up: this ticket may be somebody's child (its parent may now be ready
    // to close, or no longer be), and may itself be a parent that just reopened.
    await ticketRollUpService.afterChildStatusChange(ticket.id, workspaceId, { actor });
    if (wasTerminal && !isTerminal) await ticketRollUpService.recomputeReadiness(ticket.id, workspaceId, { actor });
    return { ...updated, displayRef: ticketDisplayRef(updated), changed: true };
  }

  async assignTicket(ticketId, workspaceId, technicianId, actor, { fromFreshService = false, handBack: handBackInput = null, allowAssignableOnly = false, assignableOnlyFact = false, notifyLifecycle = true, handOver = null, refuseHandedOver = false, auditNote = null, suppressRequesterMail = false, handBackAlertTo = null, onlyIfUnassigned = false, familyParentOverride = null, familyOwnerBypass = false } = {}) {
    const ticket = await this._requireNativeTicket(ticketId, workspaceId);
    const targetId = technicianId === null || technicianId === undefined ? null : Number(technicianId);
    // QA 10-16 item 1: a change from one person to another may carry the same
    // reason as a hand-back. Optional - workflows, the AI and the API send none.
    const reassigning = targetId !== null && Boolean(ticket.assignedTechId)
      && Number(ticket.assignedTechId) !== targetId && !fromFreshService;
    // Hand-over (`handOver: { teamLabel }`, DS hand-over Nov 2026): a plain
    // unassign — no reason asked, no hand-back row, no rebound, no rejection.
    const handingOver = Boolean(handOver) && targetId === null;
    // Dec 2026 (TP-15577): a ticket handed over to another team is theirs. Nobody here
    // picks it up until it is reopened, which clears the hand-over (handOverMarker).
    // FreshService's own echo is a fact and still lands. Only a person's pick is refused
    // (`refuseHandedOver` from the assign route): workflows and the pipeline keep theirs.
    if (refuseHandedOver && targetId !== null && ticket.handedOverTo && !fromFreshService) {
      throw new ConflictError(`This ticket was handed over to ${ticket.handedOverTo}. Reopen it to take it back before assigning it.`);
    }
    // Hand-back reason (QA 09-25 item 3) — validated before anything changes.
    const handBackRaw = handingOver ? null : (targetId === null
      ? normalizeHandBack(handBackInput)
      : (reassigning ? normalizeHandBack(handBackInput, { kind: HAND_BACK_KINDS.REASSIGN }) : null));
    // QA 12-18 #5 (review round 1): the workspace's setting decides what the
    // client may send (not_asked only in "Don't ask"; Escalate only where offered).
    const handBack = handBackRaw && ['not_asked', 'escalate'].includes(handBackRaw.code)
      ? await import('./handBackReasonSettingsService.js').then(({ default: s }) => s.enforce(workspaceId, handBackRaw))
      : handBackRaw;
    // An assignment FreshService already made (mirror echo) is a fact, not a
    // pick — it may name an assignable-only person too, and the hand-over
    // picker gate (QA 11-30 #5a) never refuses it.
    if (targetId !== null) {
      await this._validateTechnician(workspaceId, targetId, {
        allowAssignableOnly,
        assignableOnlyFact: assignableOnlyFact || fromFreshService,
        currentAssigneeId: ticket.assignedTechId ?? null,
      });
    }
    if (ticket.assignedTechId === targetId) {
      return { ...ticket, displayRef: ticketDisplayRef(ticket), changed: false };
    }
    // QA 12-18 #4 (review round 1): a family parent stays with the Comings &
    // Goings owner, whoever writes. Ticket Pulse's own writers are skipped
    // (left as it is), anyone else is refused with a plain 409 — except
    // FreshService's echo (a fact), a confirmed override (the assign routes)
    // and an explicit bypass (the Comings & Goings engine, the urgent undo).
    if (!fromFreshService && !familyOwnerBypass && !familyParentOverride) {
      const { familyMoveVerdict } = await import('./familyParentGuard.js');
      const verdict = await familyMoveVerdict({ ticketId: ticket.id, workspaceId, toTechId: targetId, actor });
      if (verdict?.skip) {
        return { ...ticket, displayRef: ticketDisplayRef(ticket), changed: false, skipped: 'family_parent', familyParent: verdict.info };
      }
    }
    // onlyIfUnassigned (back-from-team give-back, 8 Dec 2026): an automatic
    // pick never takes a ticket from someone who got it meanwhile. The whole
    // assignment is ONE conditional write below (WHERE assigned_tech_id IS
    // NULL); a lost race changes nothing and says so.
    const conditional = onlyIfUnassigned && targetId !== null;
    if (conditional && ticket.assignedTechId) return { ...ticket, displayRef: ticketDisplayRef(ticket), changed: false, raced: true };

    const now = new Date();
    const isSelfPicked = Boolean(targetId && actor?.technicianId && actor.technicianId === targetId);
    // A hand-back = the assignee cleared in Ticket Pulse either by the assignee
    // themselves, or by someone who gave a real reason. A coordinator clearing
    // someone else with "Skip" stays a plain 'reassigned' release (no rebound,
    // no rejection count) but the skipped row is still kept for review.
    const clearing = targetId === null && Boolean(ticket.assignedTechId) && !fromFreshService;
    const selfHandBack = clearing && !handingOver && Boolean(actor?.technicianId) && Number(actor.technicianId) === Number(ticket.assignedTechId);
    const isHandBack = clearing && !handingOver && (selfHandBack || isRealHandBackReason(handBack?.code));

    if (ticket.assignedTechId) {
      await prisma.ticketAssignmentEpisode.updateMany({
        where: { ticketId: ticket.id, technicianId: ticket.assignedTechId, endedAt: null },
        data: { endedAt: now, endMethod: isHandBack ? 'rejected' : 'reassigned', endActorName: actor?.name || null },
      });
    }

    const mirrorPatch = await this._mirrorStatePatch(ticket, workspaceId, fromFreshService ? 'mirrored' : 'pending');
    const patch = targetId === null
      ? { assignedTechId: null, ...mirrorPatch, ...(isHandBack ? { rejectionCount: { increment: 1 } } : {}) }
      : {
        assignedTechId: targetId,
        assignedAt: now,
        firstAssignedAt: ticket.firstAssignedAt || now,
        isSelfPicked,
        assignedBy: actor?.name || actor?.email || 'Ticket Pulse',
        ...mirrorPatch,
      };

    let updated;
    if (conditional) {
      // The full patch in the conditional write: nothing can slip in between,
      // and a lost race leaves nothing half-written.
      const won = await prisma.ticket.updateMany({ where: { id: ticket.id, assignedTechId: null }, data: patch });
      if (!won?.count) return { ...ticket, displayRef: ticketDisplayRef(ticket), changed: false, raced: true };
      updated = await prisma.ticket.findFirst({ where: { id: ticket.id }, include: TICKET_INCLUDE });
    } else {
      updated = await prisma.ticket.update({
        where: { id: ticket.id },
        data: patch,
        include: TICKET_INCLUDE,
      });
    }

    if (targetId !== null) {
      await prisma.ticketAssignmentEpisode.create({
        data: {
          ticketId: ticket.id,
          technicianId: targetId,
          workspaceId,
          startedAt: now,
          startMethod: isSelfPicked ? 'self_picked' : 'coordinator_assigned',
          startAssignedByName: actor?.name || actor?.email || null,
        },
      }).catch(() => { /* duplicate startedAt guard — harmless */ });
    }

    const handBackEvent = (clearing || reassigning) && handBack
      ? await this._handBackEvent({
        ticket,
        workspaceId,
        handBack,
        kind: reassigning ? HAND_BACK_KINDS.REASSIGN : HAND_BACK_KINDS.UNASSIGN,
        toTechId: reassigning ? targetId : null,
        toTechName: reassigning ? (updated.assignedTech?.name || null) : null,
      })
      : null;
    await this._audit(ticket.id, 'assigned', actor, {
      fromTechId: ticket.assignedTechId,
      toTechId: targetId,
      // auditNote: an automatic assignment says why (the hand-back's "Back from <team>: …").
      note: auditNote ? String(auditNote) : fromFreshService
        ? `Reassigned in FreshService by ${String(actor?.name || '').replace(/ \(in FreshService\)$/, '')}`
        : (targetId === null
          ? (handingOver ? `Unassigned — handed over to ${handOver.teamLabel || 'another team'}`
            : isHandBack ? `Handed back${isRealHandBackReason(handBack?.code) ? ` — ${handBackLabel(handBack.code)}` : ''}` : 'Unassigned')
          : (reassigning && isRealHandBackReason(handBack?.code) ? `Ticket reassigned — ${handBackLabel(handBack.code)}` : 'Ticket reassigned'))
        // QA 12-18 #4: a person moved a family parent away from its owner, after confirming.
        + (familyParentOverride ? ` · family ticket moved away from ${familyParentOverride.ownerName || 'the Comings & Goings owner'} (confirmed)` : ''),
      ...(fromFreshService ? { via: 'freshservice' } : {}),
      ...(handBackEvent ? { handBack: handBackEvent } : {}),
      ...(familyParentOverride ? { familyParentOverride } : {}),
    });
    // The actor rides along so a review this settles names who assigned it (MEGA 11-14 Part B).
    // notifyLifecycle:false (a workflow's write, carried from updateFsTicket on
    // a just-adopted ticket) tells no lifecycle listener, as on the FS path.
    if (notifyLifecycle) {
      // suppressRequesterMail (hand-back give-back): the events still fire; the
      // workflows they start send nothing to the requester side.
      const quiet = { ...(suppressRequesterMail ? { suppressRequesterMail: true } : {}), ...(handBackAlertTo ? { handBackAlertTo } : {}) };
      if (actor) await this._notifyLifecycle(ticket, updated, { actor, ...quiet });
      else if (Object.keys(quiet).length) await this._notifyLifecycle(ticket, updated, quiet);
      else await this._notifyLifecycle(ticket, updated);
    }
    this._broadcast(workspaceId, 'assignment', updated, { fromTechId: ticket.assignedTechId });
    if (!fromFreshService) await mirrorService.enqueueFieldSync(workspaceId, ticket.id);
    // The new owner inherits the ticket's unassigned open tasks (Simorgh B7).
    if (targetId !== null && updated.assignedTech?.email) {
      import('./ticketTaskService.js')
        .then(({ default: ticketTaskService }) => ticketTaskService.notifyOwnerOfOpenTasks(ticket.id, workspaceId, updated.assignedTech))
        .catch((err) => logger.warn(`Open-task handover skipped for ticket ${ticket.id}: ${err.message}`));
    }
    if (clearing && (handBack || isHandBack)) {
      await this._afterTpHandBack({
        ticket, updated, workspaceId, actor, handBack, selfHandBack, isHandBack, now, escalation: handBackEvent?.escalation || null,
      }).catch((err) => logger.warn(`Hand-back follow-up failed for ticket ${ticket.id}: ${err.message}`));
    }
    // QA 10-16 item 1: the reason for a change to another person is kept with
    // the hand-backs (one list for the reports). No rebound: it went to a person.
    if (reassigning && handBack) {
      await ticketHandBackService.record({
        workspaceId,
        ticketId: ticket.id,
        technicianId: ticket.assignedTechId,
        actor,
        handBack,
        selfHandBack: Boolean(actor?.technicianId) && Number(actor.technicianId) === Number(ticket.assignedTechId),
        origin: TICKET_ORIGIN.TICKETPULSE,
      });
    }
    const aiOverride = targetId === null ? false : await this._isAiOverride(ticket.id, workspaceId, targetId);
    const reasonRecorded = reassigning && handBack && aiOverride
      ? await this._recordOverrideFromHandBack(ticket.id, workspaceId, targetId, handBack, actor)
      : false;
    return { ...updated, displayRef: ticketDisplayRef(updated), changed: true, aiOverride, reasonRecorded };
  }

  /**
   * TP-born hand-back follow-up (QA 09-25 item 3): keep the reason row, and —
   * for a real hand-back on a live ticket — queue the same rebound pipeline run
   * FS-born tickets get from sync, carrying the reason for the AI.
   */
  async _afterTpHandBack({ ticket, updated, workspaceId, actor, handBack, selfHandBack, isHandBack, now, escalation = null }) {
    const prevTechId = ticket.assignedTechId;
    const episode = isHandBack
      ? await Promise.resolve().then(() => prisma.ticketAssignmentEpisode.findFirst({
        where: { ticketId: ticket.id, technicianId: prevTechId, endMethod: 'rejected' },
        orderBy: { endedAt: 'desc' },
        select: { id: true, startMethod: true },
      })).catch(() => null)
      : null;
    const row = handBack
      ? await ticketHandBackService.record({
        workspaceId,
        ticketId: ticket.id,
        technicianId: prevTechId,
        actor,
        handBack,
        selfHandBack,
        origin: TICKET_ORIGIN.TICKETPULSE,
        episodeId: episode?.id || null,
      })
      : null;
    if (!isHandBack) return;

    let live = false;
    try {
      const liveNames = await statusService.statusNamesForBase(workspaceId, ['Open', 'Pending']);
      live = liveNames.includes(updated.status) && updated.isNoise !== true;
    } catch { live = false; }
    if (!live) return;

    const rejectionCount = Math.max(1, await Promise.resolve()
      .then(() => prisma.ticketAssignmentEpisode.count({ where: { ticketId: ticket.id, endMethod: 'rejected' } }))
      .catch(() => 1));
    const prevTechName = ticket.assignedTech?.name || 'The previous assignee';
    const reason = reasonForHandBackRebound(handBack, { escalation });
    const reboundFrom = {
      previousTechId: prevTechId,
      previousTechName: prevTechName,
      unassignedAt: now.toISOString(),
      unassignedByName: actor?.name || actor?.email || null,
      reboundCount: rejectionCount,
      source: 'ticketpulse',
      ...(reason ? { reason } : {}),
    };
    const selfPicked = episode?.startMethod === 'self_picked';
    const returnedPhrase = `${prevTechName} ${selfPicked
      ? 'picked this ticket up themselves and later handed it back'
      : 'was assigned this ticket and handed it back'} on ${reboundFrom.unassignedAt.slice(0, 10)}`;
    const { queueReboundRun } = await import('./reboundRunService.js');
    await queueReboundRun({
      ticketId: ticket.id,
      workspaceId,
      reboundFrom,
      returnedPhrase,
      onRun: row?.id ? (run) => ticketHandBackService.attach(row.id, { pipelineRunId: run.id }) : null,
    });
  }

  // Correction-loop eligibility: this manual pick overrode a completed AI
  // decision, so the UI may ask for a one-click reason. One cheap indexed
  // query; never fatal — a false negative only skips the prompt.
  async _isAiOverride(ticketId, workspaceId, newTechId) {
    try {
      const run = await prisma.assignmentPipelineRun.findFirst({
        where: { ticketId, workspaceId },
        orderBy: { id: 'desc' },
        select: { decision: true, status: true, assignedTechId: true },
      });
      return Boolean(
        run
        && ['approved', 'modified', 'auto_assigned'].includes(run.decision)
        && run.status === 'completed'
        && run.assignedTechId !== null
        && run.assignedTechId !== undefined
        && run.assignedTechId !== newTechId,
      );
    } catch {
      return false;
    }
  }

  // The acting agent's FreshService user id for FS-side attribution (Phase
  // DR4). Null unless the workspace flag is on AND the actor is a FreshService
  // agent: a technician row with an FS id, or — for app-only members who are
  // agents on the FS tenant but have no technician row here (Neville, 17 Sep
  // 2026: his reply left as "it@bgcengineering.ca" with no name) — an agent
  // found by e-mail, cached. Never throws — attribution is a nicety, the send
  // is the job.
  async _fsActorUserId(workspaceId, actor) {
    try {
      if (!(await isFsReplyAsAgentEnabled(workspaceId))) return null;
      if (actor?.technicianId) {
        const technician = await prisma.technician.findFirst({
          where: { id: actor.technicianId, workspaceId },
          select: { freshserviceId: true },
        });
        const fsId = technician?.freshserviceId;
        if (fsId !== null && fsId !== undefined) {
          const numeric = Number(fsId);
          return Number.isFinite(numeric) && numeric > 0 ? numeric : null;
        }
        // A technician row without an FS id is a local (non-FS) agent — FS cannot attribute to them.
        return null;
      }
      return await this._fsAgentIdByEmail(workspaceId, actor?.email);
    } catch (err) {
      logger.warn(`FS actor lookup failed for ${actor?.email || 'unknown'} (posting as API-key owner): ${err.message}`);
      return null;
    }
  }

  // FS agent id by e-mail, cached 12 h per workspace (misses 1 h) — one FS read
  // per new person, not one per reply.
  async _fsAgentIdByEmail(workspaceId, email) {
    const key = String(email || '').trim().toLowerCase();
    if (!key || !key.includes('@')) return null;
    const cacheKey = `${workspaceId}:${key}`;
    const hit = FS_AGENT_ID_CACHE.get(cacheKey);
    if (hit && Date.now() < hit.until) return hit.id;
    const client = await mirrorService.getInteractiveClient(workspaceId);
    const agent = typeof client?.fetchAgentByEmail === 'function' ? await client.fetchAgentByEmail(key) : null;
    const numeric = Number(agent?.id);
    const id = agent && agent.active !== false && Number.isFinite(numeric) && numeric > 0 ? numeric : null;
    FS_AGENT_ID_CACHE.set(cacheKey, { id, until: Date.now() + (id ? 12 * 60 * 60 * 1000 : 60 * 60 * 1000) });
    return id;
  }

  /**
   * FS-born reply that Ticket Pulse mailed itself (17 Sep 2026): record it on the
   * FreshService ticket as a PUBLIC note (portal-visible, no FreshService e-mail —
   * the requester already has ours), attributed to the agent when the workspace
   * attributes replies. The FS conversation sync then lands on this same row.
   * Never throws: the e-mail is the job; a failed record leaves the row `failed`.
   */
  async _recordReplyOnFreshService(ticket, entry, actor, { attachments = [] } = {}) {
    const esc = (v) => String(v ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    // FreshService switch: never for an adopted ticket (tombstone id) or an Off
    // workspace. The entry is left as it is (no 'failed' chip): nothing is owed.
    if (isAdopted(ticket) || ticket.origin === TICKET_ORIGIN.TICKETPULSE) return null;
    if (await isFreshServiceOff(ticket.workspaceId)) return null;
    try {
      const client = await mirrorService.getInteractiveClient(ticket.workspaceId);
      if (typeof client?.addNote !== 'function') throw new Error('FreshService is not configured for this workspace');
      const fsUserId = await this._fsActorUserId(ticket.workspaceId, actor);
      const who = actor?.name || actor?.email || 'Ticket Pulse';
      const marker = `<p style="margin:0 0 8px"><b>${esc(who)}</b> <span style="color:#475569">· ✉️ reply, already e-mailed to the requester by Ticket Pulse</span> <span style="font-size:11px;color:#94a3b8">${TP_NOTE_MARKER}</span></p>`;
      const html = entry.bodyHtml || textToReplyHtml(entry.bodyText);
      const result = await client.addNote(Number(ticket.freshserviceTicketId), `${marker}${html}`, {
        isPrivate: false,
        attachments,
        ...(fsUserId ? { userId: fsUserId } : {}),
      });
      const fsEntryId = result?.conversation?.id || result?.id || null;
      await prisma.ticketThreadEntry.update({
        where: { id: entry.id },
        data: { mirrorState: 'mirrored', mirroredAt: new Date(), ...(fsEntryId ? { externalEntryId: fsConversationEntryId(fsEntryId) } : {}) },
      });
      return fsEntryId;
    } catch (err) {
      logger.warn(`FreshService record of a Ticket Pulse reply failed for ${ticketDisplayRef(ticket)} (non-fatal): ${err.message}`);
      await Promise.resolve().then(() => prisma.ticketThreadEntry.update({ where: { id: entry.id }, data: { mirrorState: 'failed' } })).catch(() => {});
      return null;
    }
  }

  // ------------------------------------------------------------ conversation

  /**
   * `options` (Auto-help integration W2/W4, all optional):
   *   replyOwner      { kind, ref } — who owns this first reply when it is not
   *                   the acting agent's own words (an Auto-help answer an agent
   *                   sent with one click: kind 'auto_help'). Absent → a person's
   *                   public reply takes the first reply (agent) and sets aside
   *                   a staged Auto-help suggestion nobody sent.
   *   automatedReply  { kind: 'answer' | 'follow_up', countsAsFirstResponse }
   *                   — written by automation, not a person: never stamps
   *                   firstPublicAgentReplyAt unless countsAsFirstResponse; an
   *                   'answer' stamps firstAutomatedReplyAt (first one only).
   */
  async addReply(ticketId, workspaceId, input, actor, files = [], options = {}) {
    if (options?.replyToParticipant) {
      return this._replyToParticipant(ticketId, workspaceId, input, actor, files, options.replyToParticipant);
    }
    return this._addThreadEntry(ticketId, workspaceId, input, actor, { isPrivate: false, files, replyOptions: options || {} });
  }

  /**
   * "Reply to <name>" (QA 11-24 #7/#8): an answer to someone on the ticket who
   * is not the requester — typically the person a ticket was forwarded to.
   *
   * - The To is that message's sender, and only them. The requester is never
   *   swapped in (a requester's message is refused: Reply to requester is the
   *   path for that). The Cc is only what the agent typed; the ticket's "Also
   *   for" people are the requester's side and are not added.
   * - Subject "Re: FW: <subject> [TP-n]" when they were forwarded the ticket
   *   (what their reply came back as), else the ticket's reply subject; In-
   *   Reply-To is their message, so it threads under it in their mailbox.
   * - Stored PRIVATE, as a 'forward' entry (outbound mail to someone other than
   *   the requester, with `directReply`): never quoted to the requester, never
   *   on their status page, mirrored to FreshService as a private note.
   * - Not a requester reply: no ticket.public_reply_added (so no "agent
   *   replied to requester" workflows), no first-response stamp, no reply-
   *   ownership claim, no status change. A status change happens only when the
   *   agent picks one on the send button.
   */
  async _replyToParticipant(ticketId, workspaceId, input, actor, uploadedFiles = [], target = {}) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      include: TICKET_INCLUDE,
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    const isNative = ticket.origin === TICKET_ORIGIN.TICKETPULSE;
    const bare = (value) => {
      const match = String(value || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/);
      return match ? match[0].toLowerCase() : '';
    };

    const entryId = Number(target?.entryId);
    if (!Number.isInteger(entryId) || entryId <= 0) throw new ValidationError('Choose the message you are replying to');
    const source = await prisma.ticketThreadEntry.findFirst({
      where: { id: entryId, ticketId: ticket.id, workspaceId },
      select: {
        id: true, actorName: true, actorEmail: true, authorType: true, incoming: true, emailMessageId: true,
        bodyHtml: true, bodyText: true, content: true, occurredAt: true, rawPayload: true,
      },
    });
    if (!source) throw new NotFoundError('That message is not on this ticket');
    const address = bare(source.actorEmail);
    if (!address || source.authorType === 'agent' || source.incoming !== true) {
      throw new ValidationError('Only a message someone e-mailed to this ticket can be answered this way');
    }
    if (target?.email && bare(target.email) !== address) {
      throw new ValidationError(`That message came from ${address}, not ${String(target.email).trim()}`);
    }
    if (address === bare(ticket.requester?.email)) {
      throw new ValidationError('That message is from the requester. Use Reply to requester.');
    }
    // FreshService tickets: only where Ticket Pulse already sends their replies
    // (the composer hides the button otherwise). Like a forward, it is kept on
    // this ticket and not copied to FreshService.
    if (!isNative && !(await isFsBornRepliesViaTicketPulseEnabled(workspaceId))) {
      throw new ValidationError('Replies on this FreshService ticket are sent by FreshService, which can only write to the requester. Forward the ticket to this person instead.');
    }
    // Mail-loop guard (24 Nov 2026): never answer one of our own mailboxes (the
    // reply would come straight back in) or a machine sender (no-reply, a
    // daemon, the workspace's machine-sender list). Fail safe: when our mailbox
    // list cannot be read at all, nothing is sent.
    await assertParticipantIsAPerson(workspaceId, address);

    // The same markup in the text field as in bodyHtml (4.4.81): the text is derived.
    const safeBody = htmlSafeThreadInput(input);
    input = safeBody.input;
    // Pasted pictures become attachments, as on a reply (30 Sep 2026).
    const inline = extractInlineImages(input?.bodyHtml);
    const files = [...(Array.isArray(uploadedFiles) ? uploadedFiles : []), ...inline.files];
    if (inline.files.length) input = { ...input, bodyHtml: inline.html };
    logOversizeBody(input?.bodyHtml, { ticketId: ticket.id, kind: 'participant_reply' });
    const parsed = threadBodySchema.safeParse(input || {});
    if (!parsed.success) throw new ValidationError(zodMessage(parsed.error));
    const cc = (parsed.data.cc || []).filter((a) => bare(a) !== address);

    if (files.length > 0 && !attachmentService.isConfigured()) {
      throw new ValidationError('Attachment storage is not configured for this environment');
    }
    for (const file of files) {
      attachmentService.validateUpload({ fileName: file.originalname, sizeBytes: file.size ?? file.buffer?.length ?? 0 });
    }
    await this._assertTicketAttachmentRoom(ticket.id, files.length);

    const bodyHtml = sanitizeBodyHtml(parsed.data.bodyHtml);
    const bodyText = safeBody.htmlInText
      ? threadTextFromHtml(bodyHtml)
      : composerText(parsed.data.bodyText) || stripHtml(bodyHtml);
    if (!bodyHtml && !bodyText) throw new ValidationError('Reply body is required');
    const now = new Date();
    const actorEmail = actor?.email || null;
    const idempotencyKey = parsed.data.idempotencyKey || null;

    // Same replay guard as a reply (Phase DR3): a double-click sends once.
    const fingerprint = threadBodyFingerprint(bodyText);
    try {
      const recent = await prisma.ticketThreadEntry.findMany({
        where: {
          ticketId: ticket.id, workspaceId, source: 'ticketpulse_user', eventType: 'forward', actorEmail,
          occurredAt: { gte: new Date(now.getTime() - THREAD_DEDUPE_WINDOW_MS) },
        },
        orderBy: { id: 'desc' },
        take: 5,
      });
      const twin = (recent || []).find((row) => {
        const raw = row.rawPayload && typeof row.rawPayload === 'object' ? row.rawPayload : {};
        if (!raw.directReply) return false;
        if (idempotencyKey && raw.idempotencyKey && raw.idempotencyKey === idempotencyKey) return true;
        return threadBodyFingerprint(row.bodyText || row.content) === fingerprint;
      });
      if (twin) {
        logger.info(`Duplicate participant reply suppressed on ticket ${ticket.id} (entry ${twin.id})`);
        return { entry: twin, email: { sent: false, deduped: true }, attachments: [], deduped: true, to: address };
      }
    } catch (err) {
      logger.warn(`Participant reply dedupe lookup failed for ticket ${ticket.id} (proceeding): ${err.message}`);
    }

    // Were they forwarded this ticket? Their reply then came back as "RE: FW: …".
    let wasForwardedTo = false;
    try {
      const forwards = await prisma.ticketThreadEntry.findMany({
        where: { ticketId: ticket.id, workspaceId, eventType: 'forward' },
        select: { rawPayload: true },
      });
      wasForwardedTo = (forwards || []).some((f) => {
        const raw = f.rawPayload && typeof f.rawPayload === 'object' ? f.rawPayload : {};
        if (raw.directReply) return false;
        const sentTo = [...(Array.isArray(raw.forwardTo) ? raw.forwardTo : []), ...(Array.isArray(raw.to_emails) ? raw.to_emails : [])];
        return sentTo.some((a) => bare(a) === address);
      });
    } catch (err) {
      logger.warn(`Forward lookup failed for ticket ${ticket.id} (subject falls back): ${err.message}`);
    }
    const ref = ticketDisplayRef(ticket);
    const storedSubject = cleanReplySubject(source.rawPayload?.subject || '');
    // The forward's subject follows the workspace's number position, so its
    // "Re: FW:" does too (DS hand-over follow-ups, Nov 2026).
    const position = await refPositionFor(ticket.workspaceId);
    const subject = withTicketToken(storedSubject
      ? (/^re:/i.test(storedSubject) ? storedSubject : `Re: ${storedSubject}`)
      : wasForwardedTo
        ? `Re: ${forwardMailSubject(ticket.subject, ref, position)}`
        : effectiveReplySubject(ticket, null, position), ref);

    const signature = await getEnabledSignatureForSend(workspaceId, actorEmail);
    const sentSignature = signature ? signatureAsSent(signature) : null;
    const directReply = { entryId: source.id, email: address, name: source.actorName || null, wasForwardedTo };
    const entryMirrorState = isNative ? await this._entryMirrorState(ticket, workspaceId) : null;
    const entry = await prisma.ticketThreadEntry.create({
      data: {
        ticketId: ticket.id,
        workspaceId,
        source: 'ticketpulse_user',
        eventType: 'forward',
        actorName: actor?.name || actorEmail || 'Ticket Pulse',
        actorEmail,
        authorType: 'agent',
        incoming: false,
        isPrivate: true,
        visibility: 'private',
        content: bodyText,
        bodyHtml,
        bodyText,
        occurredAt: now,
        mirrorState: entryMirrorState,
        rawPayload: {
          to_emails: [address],
          ...(cc.length ? { cc_emails: cc } : {}),
          directReply,
          subject,
          ...(sentSignature ? { sentSignature } : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
      },
    });
    const { stored, failed } = await this._storeEntryFiles(ticket, entry, files, actor, 'Reply');
    await prisma.ticket.update({ where: { id: ticket.id }, data: { updatedAt: now, lastRealActivityAt: now } });

    const email = await this._emailRequesterReply(ticket, entry, {
      cc,
      attachments: stored,
      signature,
      direct: { to: address, subject, inReplyTo: source.emailMessageId || null, quoteOf: source },
    });
    if (entryMirrorState === 'pending') await mirrorService.enqueueThreadEntry(workspaceId, ticket.id, entry.id);
    await this._audit(ticket.id, 'replied_to_participant', actor, {
      to: address, ...(cc.length ? { cc } : {}), inReplyToEntryId: source.id, sent: email?.sent === true,
    });
    this._broadcast(workspaceId, 'forward', ticket, { entryId: entry.id });
    return {
      entry,
      email,
      to: address,
      attachments: stored.map((s) => s.attachment),
      ...(failed.length ? { attachmentsFailed: failed } : {}),
    };
  }

  /** W2: who owns the first reply after this public reply. Never throws to the caller (caught there). */
  async _recordReplyOwner(ticket, entry, actor, replyOptions = {}, automated = null) {
    const { claimReplyOwner, claimForAgentReply, REPLY_OWNERS } = await import('./autoHelpReplyOwner.js');
    const explicit = replyOptions?.replyOwner && typeof replyOptions.replyOwner === 'object' ? replyOptions.replyOwner : null;
    if (explicit?.kind) return claimReplyOwner(ticket.id, explicit.kind, explicit.ref || null);
    if (automated || actor?.role === 'automation') return null;
    if (ticket.replyOwner === REPLY_OWNERS.AGENT) return null;
    return claimForAgentReply(ticket.id, { entryId: entry?.id ?? null, actor });
  }

  /**
   * `options.systemNote` (TU-3g): the note was machine-written (API
   * resubmission diff, …) — stored with authorType 'system' and flagged on the
   * ticket.note_added event (`event.extra.systemNote`) so the seeded "Internal
   * note added" workflow can skip it visibly instead of mailing every diff.
   */
  async addPrivateNote(ticketId, workspaceId, input, actor, files = [], options = {}) {
    return this._addThreadEntry(ticketId, workspaceId, input, actor, {
      isPrivate: true,
      files,
      systemNote: options?.systemNote === true,
    });
  }

  async _addThreadEntry(ticketId, workspaceId, input, actor, { isPrivate, files: uploadedFiles = [], systemNote = false, replyOptions = {} }) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      include: TICKET_INCLUDE,
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    const isNative = ticket.origin === TICKET_ORIGIN.TICKETPULSE;
    if (!isNative && !ticket.freshserviceTicketId) {
      throw new ValidationError('This FreshService ticket has no FS id to reply through');
    }
    // FreshService switch: a note or reply on imported history (FS-born, Off)
    // adopts the ticket, then goes out as a Ticket Pulse note/reply.
    if (!isNative && !(await this._fsBornWritable(ticket, workspaceId, 'reply_or_note'))) {
      // A background writer (workflow, automation) leaves imported history as it is.
      if (!(await this._adoptForWrite(ticket, workspaceId, actor))) {
        return { entry: null, email: { sent: false }, attachments: [], skipped: 'freshservice_off_imported' };
      }
      return this._addThreadEntry(ticketId, workspaceId, input, actor, { isPrivate, files: uploadedFiles, systemNote, replyOptions });
    }

    // The same markup in the text field as in bodyHtml (4.4.81): the text is
    // derived from the HTML below. Text-only sends stay as typed.
    const safeBody = htmlSafeThreadInput(input);
    input = safeBody.input;
    // Pasted pictures become attachments before the size check (30 Sep 2026).
    const inline = extractInlineImages(input?.bodyHtml);
    const files = [...uploadedFiles, ...inline.files];
    if (inline.files.length) {
      logger.info(`Ticket ${ticket.id}: ${inline.files.length} pasted picture(s) moved from the ${isPrivate ? 'note' : 'reply'} text to attachments`);
      input = { ...input, bodyHtml: inline.html };
    }
    logOversizeBody(input?.bodyHtml, { ticketId: ticket.id, kind: isPrivate ? 'note' : 'reply' });
    const parsed = threadBodySchema.safeParse(input || {});
    if (!parsed.success) throw new ValidationError(zodMessage(parsed.error));
    // Public replies reach the ticket's "Also for" list ∪ the composer cc
    // (Phase MR4) — the requester is dropped here already (they are the To;
    // _emailRequesterReply dedupes again for the wire). Notes carry none.
    const cc = isPrivate ? [] : unionReplyCc(ticket, parsed.data.cc, parsed.data.ccRemoved);

    // Reply subject override (Phase SN4/SN5): TP-born public replies only.
    // FS-born → FreshService composes the subject (no API field) — reject
    // loudly rather than silently dropping what the agent typed; notes have
    // no subject at all.
    const subjectOverride = cleanReplySubject(parsed.data.subject) || null;
    if (subjectOverride && !isNative) {
      throw new ValidationError('FreshService composes the subject for replies on FreshService tickets — remove the subject override');
    }
    if (subjectOverride && isPrivate) {
      throw new ValidationError('A subject applies to requester replies only, not internal notes');
    }

    // Validate attachments up front so a bad file can't leave an orphan entry.
    if (files.length > 0 && !attachmentService.isConfigured()) {
      throw new ValidationError('Attachment storage is not configured for this environment');
    }
    for (const file of files) {
      attachmentService.validateUpload({ fileName: file.originalname, sizeBytes: file.size });
    }
    await this._assertTicketAttachmentRoom(ticket.id, files.length);

    const bodyHtml = sanitizeBodyHtml(parsed.data.bodyHtml);
    const bodyText = safeBody.htmlInText
      ? threadTextFromHtml(bodyHtml)
      : composerText(parsed.data.bodyText) || stripHtml(bodyHtml);
    // A body that was ALL disallowed markup (e.g. a lone <script>) sanitizes
    // to nothing — reject it like an empty submit instead of storing a blank.
    if (!bodyHtml && !bodyText) throw new ValidationError('Reply body is required');
    const now = new Date();

    // POST idempotency (Phase DR3, defence in depth for QA 08-28 #1): the
    // same actor posting the same body of the same kind on the same ticket
    // within 60s is a replay (double-click, client retry after a dropped
    // response, the composer re-sending with its session key) — hand back the
    // entry that already exists and send NOTHING. Fail-open: a lookup error
    // must never block a genuine send.
    const idempotencyKey = parsed.data.idempotencyKey || null;
    const fingerprint = threadBodyFingerprint(bodyText);
    const eventType = isPrivate ? 'note' : 'reply';
    const actorEmail = actor?.email || null;
    try {
      const recent = await prisma.ticketThreadEntry.findMany({
        where: {
          ticketId: ticket.id,
          workspaceId,
          source: 'ticketpulse_user',
          eventType,
          actorEmail,
          occurredAt: { gte: new Date(now.getTime() - THREAD_DEDUPE_WINDOW_MS) },
        },
        orderBy: { id: 'desc' },
        take: 5,
      });
      const twin = (recent || []).find((row) => {
        const rowKey = row.rawPayload && typeof row.rawPayload === 'object' ? row.rawPayload.idempotencyKey : null;
        if (idempotencyKey && rowKey && rowKey === idempotencyKey) return true;
        return threadBodyFingerprint(row.bodyText || row.content) === fingerprint;
      });
      if (twin) {
        logger.info(`Duplicate ${eventType} suppressed on ticket ${ticket.id} (entry ${twin.id}, actor ${actorEmail || 'n/a'}${idempotencyKey ? `, key ${idempotencyKey}` : ''})`);
        return {
          entry: twin,
          email: { sent: false, deduped: true },
          attachments: [],
          deduped: true,
        };
      }
    } catch (err) {
      logger.warn(`Thread dedupe lookup failed for ticket ${ticket.id} (proceeding): ${err.message}`);
    }

    // FS-born tickets: FS owns requester communication — send through the FS
    // API first (FS emails the requester itself), then cache the entry locally.
    // Files ride along to FreshService as real attachments (multipart) so the
    // FS ticket/thread shows them too — for FS-born (direct) and, later, TP-born
    // (via the mirror). multer memory buffers are already in hand here.
    const fsAttachments = files.map((f) => ({
      filename: f.originalname,
      buffer: f.buffer,
      contentType: f.mimetype,
    }));

    // Per-user email signature (Mega 08-15 Phase D): resolved ONCE at this
    // seam — the composed html feeds both the FS createReply branch and the
    // native requester email below. Appended to the OUTBOUND email only (the
    // stored thread entry stays clean); replies only, never notes/forwards.
    // replyOptions.signatureOverride === null: the body already carries its
    // signature (an Auto-help answer with its own, 30 Sep 2026) — no second one.
    const signature = isPrivate || replyOptions?.signatureOverride === null ? null : await getEnabledSignatureForSend(workspaceId, actor?.email);

    // FS-born replies leave from Ticket Pulse when the workspace says so (17 Sep
    // 2026): our mailbox, the agent's name, a reply key the ingest understands —
    // and the reply is recorded on the FreshService ticket afterwards. Notes
    // still post straight to FreshService.
    const viaTicketPulse = !isNative && !isPrivate && await isFsBornRepliesViaTicketPulseEnabled(workspaceId);
    // FreshService mails its own requester on createReply, so the unattended
    // guard in _emailRequesterReply never runs on this lane: refuse, as macros do.
    if (!isNative && !isPrivate && !viaTicketPulse && ticket.requester?.unattended === true) {
      throw new ValidationError('The requester is an unattended mailbox (an alert or integration sender), and FreshService would e-mail it. Add a private note instead');
    }
    let externalEntryId = null;
    if (!isNative && !viaTicketPulse) {
      const client = await mirrorService.getInteractiveClient(workspaceId);
      if (!client) throw new ValidationError('FreshService is not configured for this workspace');
      const fsId = Number(ticket.freshserviceTicketId);
      const html = bodyHtml || textToReplyHtml(bodyText);
      // FS-born replies: FS emails the requester with the body we send it, so
      // the signature rides the createReply payload (notes stay unsigned).
      // FreshService sends this one itself, so it skips our transports: the paragraph spacing
      // the new Outlook reading pane needs is added here (31 Oct 2026).
      const outboundHtml = paragraphSpacing(signature ? appendSignatureToEmail({ html }, signature).html : html);
      // Internal notes carry the TP marker so FS automation rules can exclude
      // them (FR 08-07 #9); requester-facing replies go unmarked.
      const fsNoteBody = `${tpNoteMarkerHtml(actor?.name || actor?.email)}${html}`;
      // Phase DR4 (per-workspace flag, default OFF): post as the acting
      // agent's FS user so FreshService attributes + addresses the reply as
      // them rather than the API-key owner. Only when the actor maps to a
      // technician with an FS id; never fatal.
      const fsUserId = await this._fsActorUserId(workspaceId, actor);
      const actorOpt = fsUserId ? { userId: fsUserId } : {};
      let result;
      try {
        result = isPrivate
          ? await client.addNote(fsId, fsNoteBody, { isPrivate: true, attachments: fsAttachments, ...actorOpt })
          : await client.createReply(fsId, outboundHtml, { ccEmails: cc, attachments: fsAttachments, ...actorOpt });
      } catch (err) {
        // Queue-wait timeout: the send never launched — safe to retry, and the
        // composer keeps the draft, so tell the user plainly.
        if (isFsQueueTimeout(err)) throw new ServiceBusyError(FS_BUSY_MESSAGE);
        throw err;
      }
      const fsEntryId = result?.conversation?.id || result?.id || null;
      // Canonical FS stamp (Phase DR1): the later FS conversation sync lands
      // on THIS row instead of minting a "Ticket Pulse" twin (QA 08-28 #1).
      externalEntryId = fsEntryId ? fsConversationEntryId(fsEntryId) : null;
    }

    // Per-message recipients (QA 08-05 #3), stored in the SAME rawPayload
    // shape FS conversations carry ({to_emails, cc_emails}) so one UI reads
    // both origins. Public replies only — notes have no recipients.
    const requesterEmail = String(ticket.requester?.email || '').trim().toLowerCase();
    // The effective outbound subject rides along when the agent overrode it
    // (SN4) and the composer's session key when one was sent (DR3) — both
    // merged into the same object, never replacing to/cc.
    const outboundSubject = !isPrivate && isNative && subjectOverride
      ? effectiveReplySubject(ticket, subjectOverride, await refPositionFor(ticket.workspaceId))
      : null;
    const recipientsBase = !isPrivate && (cc.length || requesterEmail)
      ? {
        ...(requesterEmail ? { to_emails: [requesterEmail] } : {}),
        ...(cc.length ? { cc_emails: cc } : {}),
      }
      : {};
    // 24 Nov 2026: the people the agent took off this reply's Cc are kept with
    // it (`cc_removed`), so a later workflow e-mail to "everyone on the original
    // e-mail" leaves them off too, until an agent adds them back.
    const ccRemovedKept = !isPrivate
      ? (parsed.data.ccRemoved || []).filter((address) => !cc.includes(address))
      : [];
    const recipientsMerged = {
      ...recipientsBase,
      ...(ccRemovedKept.length ? { cc_removed: ccRemovedKept } : {}),
      ...(outboundSubject ? { subject: outboundSubject } : {}),
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };
    const recipients = Object.keys(recipientsMerged).length ? recipientsMerged : null;

    // Stage as data (Simorgh A5, 09-14): one credential, two voices. A caller
    // may say which stage of itself is writing (`stage: tier2`, `agent:
    // Rostam`) and we render the author as "Simorgh · Tier 2 (Rostam)" —
    // attribution without a second licence or a second key.
    const stageMeta = noteStageMeta(input);
    const baseActorName = actor?.name || actor?.email || 'Ticket Pulse';
    // QA 10-13 #4: the signature is added to the mail at send time and the entry kept only the
    // agent's words, so the conversation looked as if the reply had gone out unsigned. The entry
    // now remembers the signature that was added; the body is unchanged (nothing is signed twice).
    const sentSignature = !isPrivate && signature ? signatureAsSent(signature) : null;
    // Personal API keys (4.4.05): "Sent with API key '<name>'" under the time.
    const sentWithApiKey = actor?.via?.kind === 'personal_key'
      ? { id: actor.via.keyId ?? null, name: actor.via.keyName ?? null }
      : null;
    // Native entries: 'pending' for the mirror, or 'none' when there is no
    // FreshService copy (adopted ticket, Off workspace).
    const nativeEntryMirrorState = isNative ? await this._entryMirrorState(ticket, workspaceId) : null;
    const entry = await prisma.ticketThreadEntry.create({
      data: {
        ticketId: ticket.id,
        workspaceId,
        externalEntryId,
        source: 'ticketpulse_user',
        eventType: isPrivate ? 'note' : 'reply',
        actorName: stageMeta ? stagedActorName(baseActorName, stageMeta) : baseActorName,
        actorEmail: actor?.email || null,
        authorType: systemNote && isPrivate ? 'system' : 'agent',
        incoming: false,
        isPrivate,
        visibility: isPrivate ? 'private' : 'public',
        content: bodyText,
        bodyHtml,
        bodyText,
        occurredAt: now,
        // Native entries queue for the mirror; FS-born entries are already there —
        // unless Ticket Pulse mailed the reply itself and records it on FS below.
        mirrorState: isNative ? nativeEntryMirrorState : (viaTicketPulse ? 'pending' : 'mirrored'),
        mirroredAt: isNative || viaTicketPulse ? null : now,
        ...((recipients || stageMeta || sentSignature || sentWithApiKey) ? { rawPayload: { ...(recipients || {}), ...(stageMeta || {}), ...(sentSignature ? { sentSignature } : {}), ...(sentWithApiKey ? { sentWithApiKey } : {}) } } : {}),
      },
    });

    // Store attachments before the outbound email so they can ride along. A
    // file that fails is named in the response (QA 11-16 #3), not only logged.
    const { stored: storedAttachments, failed: attachmentsFailed } = await this._storeEntryFiles(
      ticket, entry, files, actor, isPrivate ? 'Note' : 'Reply',
    );

    const ticketPatch = { updatedAt: now, lastRealActivityAt: now };
    // First response (Auto-help integration W4, Vahid 26 Sep 2026): it counts
    // only when a person sends it. An automated answer gets its own stamp and
    // stops the first-response clock only where the workspace opted in.
    const automated = !isPrivate && replyOptions?.automatedReply && typeof replyOptions.automatedReply === 'object'
      ? replyOptions.automatedReply : null;
    if (!isPrivate && !ticket.firstPublicAgentReplyAt && (!automated || automated.countsAsFirstResponse === true)) {
      ticketPatch.firstPublicAgentReplyAt = now;
    }
    if (automated && automated.kind === 'answer' && !ticket.firstAutomatedReplyAt) {
      ticketPatch.firstAutomatedReplyAt = now;
    }
    await prisma.ticket.update({ where: { id: ticket.id }, data: ticketPatch });

    // Reply ownership (W2): a person's own public reply takes the first reply
    // and sets aside a staged Auto-help suggestion nobody sent (its run records
    // 'superseded_by'). Automation and a one-click Auto-help send say who owns
    // it instead. Bookkeeping only — never fails the reply.
    if (!isPrivate) {
      await this._recordReplyOwner(ticket, entry, actor, replyOptions, automated).catch((err) => {
        logger.warn(`Reply owner not recorded for ticket ${ticket.id} (non-fatal): ${err.message}`);
      });
    }

    let email = { sent: false };
    if (isNative) {
      if (!isPrivate && ticket.requester?.email) {
        email = await this._emailRequesterReply(ticket, entry, { cc, attachments: storedAttachments, signature, subject: subjectOverride });
      }
      if (nativeEntryMirrorState === 'pending') await mirrorService.enqueueThreadEntry(workspaceId, ticket.id, entry.id);
    } else if (viaTicketPulse) {
      if (ticket.requester?.email) {
        email = await this._emailRequesterReply(ticket, entry, { cc, attachments: storedAttachments, signature, subject: null });
      }
      await this._recordReplyOnFreshService(ticket, entry, actor, { attachments: fsAttachments });
    } else if (!isPrivate) {
      email = { sent: true, via: 'freshservice' };
    }

    // @mentions (29 Oct 2026): a person's internal note may name colleagues,
    // who are told. Never on replies (the requester reads those) or system notes.
    let mentioned = [];
    if (isPrivate && !systemNote && input?.mentions !== undefined && input?.mentions !== null) {
      const { default: ticketMentionService } = await import('./ticketMentionService.js');
      mentioned = await ticketMentionService.recordForNote({
        ticket, entry, actor, ids: input.mentions, bodyText, bodyHtml,
      });
    }

    // Workflow events fire for BOTH origins — the entry exists locally either
    // way, and workflows keying on notes/replies must not care where the
    // ticket was born. Stable per-entry stamps keep retries idempotent.
    ticketLifecycleNotificationService.emitTicketEvent?.(
      isPrivate ? 'ticket.note_added' : 'ticket.public_reply_added',
      ticket.id,
      {
        dedupeStamp: `${isPrivate ? 'note' : 'reply'}:${entry.id}`,
        extra: {
          entryId: entry.id,
          byEmail: actor?.email || null,
          // Condition field `event.systemNote` (TU-3g): true only for
          // machine-written notes; human notes carry an explicit false.
          ...(isPrivate ? { systemNote: systemNote === true } : {}),
          // ticket.note_added webhook (Simorgh D2): the note itself, so a
          // consumer does not have to fetch the thread to read what was said.
          ref: ticketDisplayRef(ticket),
          author: entry.actorName,
          authorType: entry.authorType,
          isPrivate,
          stage: stageMeta?.stage || null,
          agent: stageMeta?.agent || null,
          bodyText: String(bodyText || '').slice(0, 20000),
          // 4.4.81: this text is already plain (derived from the HTML, or kept as
          // typed), so the webhook sends it as it is — a typed "<div>x</div>" stays.
          bodyTextIsPlain: true,
          occurredAt: now.toISOString(),
        },
      },
    ).catch?.(() => {});

    this._broadcast(workspaceId, isPrivate ? 'note' : 'reply', ticket, { entryId: entry.id });
    return {
      entry, email, attachments: storedAttachments.map((s) => s.attachment),
      ...(attachmentsFailed.length ? { attachmentsFailed } : {}),
      ...(mentioned.length ? { mentioned } : {}),
    };
  }

  /**
   * Deletion of an internal note: its author, or an admin (QA 10-09 item 6 —
   * it was admin-only, so an agent could not take back their own note).
   * Scoped tightly on purpose:
   *  - native (TP-owned) tickets only — FS-sourced notes would just re-sync;
   *  - `eventType === 'note'` — replies/forwards/requester messages are the
   *    real conversation and stay put;
   *  - non-system notes — approval/audit events are preserved.
   * "Own" is the entry's actor e-mail matching the signed-in person's. An
   * entry with no actor e-mail (synced from FreshService, written by a
   * workflow) is nobody's own: only an admin deletes it. The read-only role
   * never gets here — the write guard refuses its DELETE first — and is
   * refused again below in case this is called from elsewhere.
   * Removes the note's attachments (blobs + rows) then the entry itself; a
   * mirrored copy on the FreshService fallback ticket is deleted through the
   * mirror queue.
   */
  async deleteNote(ticketId, workspaceId, entryId, actor) {
    const isAdmin = actor?.role === 'admin' || actor?.workspaceRole === 'admin';
    if (!isAdmin && (actor?.role === 'readonly' || actor?.workspaceRole === 'readonly')) {
      throw new AuthorizationError('Read-only access cannot delete notes', 'read_only');
    }

    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      include: TICKET_INCLUDE,
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    if (ticket.origin !== TICKET_ORIGIN.TICKETPULSE) {
      throw new ValidationError('Notes can only be deleted on Ticket Pulse tickets');
    }

    const entry = await prisma.ticketThreadEntry.findFirst({
      where: { id: Number(entryId), ticketId, workspaceId },
    });
    if (!entry) throw new NotFoundError('Note not found on this ticket');
    if (entry.eventType !== 'note') {
      throw new ValidationError('Only internal notes can be deleted');
    }
    if (entry.authorType === 'system') {
      throw new ValidationError('System and approval notes cannot be deleted');
    }
    const isAuthor = Boolean(entry.actorEmail && actor?.email)
      && String(entry.actorEmail).trim().toLowerCase() === String(actor.email).trim().toLowerCase();
    if (!isAdmin && !isAuthor) {
      throw new AuthorizationError('You can delete only your own notes', 'not_note_author');
    }

    // If this note was mirrored to the FreshService fallback copy, capture its
    // FS conversation id BEFORE deleting the local row, then queue the FS-side
    // delete so the mirror stays in step (best-effort; FS gone = job no-ops).
    const fsConversationId = typeof entry.externalEntryId === 'string' && entry.externalEntryId.startsWith('mirror-')
      ? entry.externalEntryId.slice('mirror-'.length)
      : null;

    await attachmentService.removeForThreadEntry(entry.id, workspaceId);
    await prisma.ticketThreadEntry.delete({ where: { id: entry.id } });
    if (fsConversationId) {
      await mirrorService.enqueueThreadEntryDelete(workspaceId, ticket.id, fsConversationId);
    }
    await prisma.ticket.update({
      where: { id: ticket.id },
      data: { updatedAt: new Date() },
    });
    await this._audit(ticket.id, 'note.deleted', actor, {
      entryId: entry.id,
      preview: (entry.bodyText || entry.content || '').slice(0, 140),
      byAuthor: isAuthor,
    });

    logger.info(`Note ${entry.id} on ticket ${ticket.id} deleted by ${actor?.email || 'unknown'}`);
    this._broadcast(workspaceId, 'note', ticket, { entryId: entry.id, deleted: true });
    return { deleted: true, entryId: entry.id };
  }

  /**
   * Edit an internal note in place (FR 08-07 #8). Author-or-admin; `eventType
   * 'note'` and non-system only — replies/forwards are the requester-facing
   * record and stay immutable. Works for BOTH origins: TP-born notes re-mirror
   * via a `thread_entry_update` job; TP-authored notes on FS-born tickets
   * (`fs-conversation:<id>`, legacy `fs-conv-<id>`) update their FS conversation synchronously, exactly like
   * the create path; entries with no FS id edit locally only. The prior body
   * is appended into rawPayload.editHistory so nothing is ever lost. Does NOT
   * re-fire ticket.note_added — an edit is not a new note.
   */
  async updateNote(ticketId, workspaceId, entryId, input, actor) {
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      include: TICKET_INCLUDE,
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);

    const entry = await prisma.ticketThreadEntry.findFirst({
      where: { id: Number(entryId), ticketId, workspaceId },
    });
    if (!entry) throw new NotFoundError('Note not found on this ticket');
    // QA 09-23 #6: notes written in FreshService sync in as 'private_note'
    // (1,536 of them in IT in 30 days) and could not be edited by anyone —
    // not even their author (Gaby). Both kinds are internal notes.
    if (entry.eventType !== 'note' && entry.eventType !== 'private_note') {
      throw new ValidationError('Only internal notes can be edited');
    }
    if (entry.authorType === 'system') {
      throw new ValidationError('System and approval notes cannot be edited');
    }
    const isAdmin = actor?.role === 'admin' || actor?.workspaceRole === 'admin';
    let isAuthor = Boolean(entry.actorEmail && actor?.email)
      && String(entry.actorEmail).toLowerCase() === String(actor.email).toLowerCase();
    // Synced FreshService notes carry the author's FreshService id, not an
    // e-mail: match it against the acting technician's.
    if (!isAuthor && entry.actorFreshserviceId && actor?.technicianId) {
      const tech = await prisma.technician.findFirst({
        where: { id: Number(actor.technicianId) },
        select: { freshserviceId: true },
      }).catch(() => null);
      isAuthor = Boolean(tech?.freshserviceId) && String(tech.freshserviceId) === String(entry.actorFreshserviceId);
    }
    if (!isAuthor && !isAdmin) {
      throw new ValidationError('Only the note author or an admin can edit this note');
    }

    // Same validation/derivation as the create path: zod-checked body, trimmed
    // html, plain-text derived via stripHtml when the client sent none.
    // The same markup in the text field as in bodyHtml (4.4.81): the text is derived.
    const safeBody = htmlSafeThreadInput({ bodyHtml: input?.bodyHtml, bodyText: input?.bodyText });
    logOversizeBody(safeBody.input.bodyHtml, { kind: 'note_edit' });
    const parsed = threadBodySchema.safeParse(safeBody.input);
    if (!parsed.success) throw new ValidationError(zodMessage(parsed.error));
    const bodyHtml = sanitizeBodyHtml(parsed.data.bodyHtml);
    const bodyText = safeBody.htmlInText
      ? threadTextFromHtml(bodyHtml)
      : composerText(parsed.data.bodyText) || stripHtml(bodyHtml);
    if (!bodyHtml && !bodyText) throw new ValidationError('Note body is required');

    const now = new Date();
    const editorEmail = actor?.email || null;
    const ext = typeof entry.externalEntryId === 'string' ? entry.externalEntryId : '';
    const isMirrored = ext.startsWith('mirror-');
    // Canonical `fs-conversation:<id>` OR legacy `fs-conv-<id>` (Phase DR1).
    const fsConversationId = parseFsConversationId(ext);

    // FreshService switch: a note on an adopted ticket is edited here only (its
    // FS conversation belongs to the old FS ticket); on imported history in an
    // Off workspace the ticket is adopted first, then edited here only.
    let fsEditWanted = Boolean(fsConversationId) && !isAdopted(ticket);
    if (fsEditWanted && ticket.origin !== TICKET_ORIGIN.TICKETPULSE
      && !(await this._fsBornWritable(ticket, workspaceId, 'reply_or_note'))) {
      // A background writer leaves imported history as it is.
      if (!(await this._adoptForWrite(ticket, workspaceId, actor))) return { entry, skipped: 'freshservice_off_imported' };
      fsEditWanted = false;
    } else if (fsEditWanted && ticket.origin === TICKET_ORIGIN.TICKETPULSE && await isFreshServiceOff(workspaceId)) {
      fsEditWanted = false;
    }

    // FS-born (and reconcile-imported) conversations update synchronously
    // BEFORE the local write — a rejected FS write leaves the note untouched,
    // matching how the create path treats FS as the gatekeeper. 404/405 is
    // tolerated inside the client (entry gone/immutable → local edit stands).
    if (fsEditWanted) {
      const client = await mirrorService.getInteractiveClient(workspaceId);
      if (!client) throw new ValidationError('FreshService is not configured for this workspace');
      const html = bodyHtml || textToReplyHtml(bodyText);
      // Our own sends carried the TP note marker — re-prepend it so the FS
      // copy keeps matching the exclusion rule; imported FS-authored notes
      // (source ≠ ticketpulse_user) go back unmarked, as they arrived.
      const fsBody = entry.source === 'ticketpulse_user'
        ? `${tpNoteMarkerHtml(entry.actorName || entry.actorEmail)}${html}`
        : html;
      try {
        await client.updateConversation(Number(fsConversationId), { body: fsBody });
      } catch (err) {
        if (isFsQueueTimeout(err)) throw new ServiceBusyError(FS_BUSY_MESSAGE);
        // Ticket Pulse writes to FreshService as its integration agent;
        // FreshService may refuse edits to a note another agent wrote there.
        if (getFreshServiceStatus(err) === 403) {
          throw new ValidationError('FreshService does not let Ticket Pulse edit a note written there by someone else — edit it in FreshService.');
        }
        throw err;
      }
    }

    // Append the PRIOR body to the edit history riding rawPayload.
    const prevRaw = entry.rawPayload && typeof entry.rawPayload === 'object' && !Array.isArray(entry.rawPayload)
      ? entry.rawPayload
      : {};
    const editHistory = Array.isArray(prevRaw.editHistory) ? [...prevRaw.editHistory] : [];
    editHistory.push({
      bodyHtml: entry.bodyHtml || null,
      bodyText: entry.bodyText || entry.content || null,
      editedAt: now.toISOString(),
      editedBy: editorEmail,
    });

    const updated = await prisma.ticketThreadEntry.update({
      where: { id: entry.id },
      data: {
        bodyHtml,
        bodyText,
        content: bodyText,
        editedAt: now,
        editedBy: editorEmail,
        rawPayload: { ...prevRaw, editHistory },
      },
    });

    // TP-born entries that already mirrored re-push via the outbox (retries,
    // backoff, ordering). Still-pending entries need nothing — their create
    // job reads the row and will carry the edited body.
    if (isMirrored) {
      await mirrorService.enqueueThreadEntryUpdate(workspaceId, ticket.id, entry.id);
    }

    await prisma.ticket.update({ where: { id: ticket.id }, data: { updatedAt: now } });
    await this._audit(ticket.id, 'note.edited', actor, {
      entryId: entry.id,
      preview: (bodyText || '').slice(0, 140),
    });
    this._broadcast(workspaceId, 'note', ticket, { entryId: entry.id, edited: true });
    return { entry: updated };
  }

  /**
   * Forward the ticket's public thread to any email address (T3.8). Leaves on
   * the same two-lane path as a reply: the workspace's send-capable Graph
   * mailbox when there is one, else SendGrid FROM the workspace's ingest
   * address (patickets@ …) — 16 Sep 2026: Project Accounting's mailbox is
   * ingest-only, so the Graph-only gate refused every forward there while
   * replies from the same screen went out fine. Recorded as a PRIVATE thread
   * entry (the requester isn't part of a forward).
   *
   * QA 11-16: the note is the composer's HTML (`noteHtml`, sanitized here), so
   * links survive; the thread's own messages keep their HTML too. Files ride
   * the e-mail (≤3 MB each, like a reply) and are stored on the forward's
   * entry, which therefore mirrors them to FreshService as well.
   */
  async forwardTicket(ticketId, workspaceId, { to, note, noteHtml: rawNoteHtml, includeAttachmentIds = [], includePrivateAttachments = false }, actor, files = [], { handover = null } = {}) {
    // Same as a reply (QA 11-16 review): a picture pasted into the note as data: becomes an
    // attachment with an "[Pasted image attached: …]" line (Outlook's reading pane blocks
    // data: images), and the note is held to the reply text limit.
    const inline = extractInlineImages(rawNoteHtml);
    const noteHtml = inline.html;
    files = [...(Array.isArray(files) ? files : []), ...inline.files];
    if (typeof noteHtml === 'string' && noteHtml.length > MAX_BODY_CHARS) {
      logOversizeBody(noteHtml, { ticketId, kind: 'forward' });
      throw new ValidationError('This message is too long to send — shorten the text or attach it as a file.');
    }
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId },
      include: TICKET_INCLUDE,
    });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);

    const parsedTo = emailListSchema.safeParse(to);
    if (!parsedTo.success || parsedTo.data.length === 0) {
      throw new ValidationError('Forwarding needs at least one valid destination email');
    }
    const recipients = parsedTo.data;

    // Files are checked before anything is sent: a refused file must not leave
    // a forward out in the world that the ticket does not record.
    const uploads = Array.isArray(files) ? files : [];
    if (uploads.length > 0 && !attachmentService.isConfigured()) {
      throw new ValidationError('Attachment storage is not configured for this environment');
    }
    for (const file of uploads) {
      attachmentService.validateUpload({ fileName: file.originalname, sizeBytes: file.size ?? file.buffer?.length ?? 0 });
    }
    await this._assertTicketAttachmentRoom(ticket.id, uploads.length);

    // QA 11-24 #5: the ticket's own files the agent ticked ("Include the
    // original attachments"). Checked and read before anything is sent, so a
    // refusal never leaves a forward out in the world without its files.
    const originals = await this._forwardOriginals(ticket, workspaceId, includeAttachmentIds, uploads, {
      allowPrivate: includePrivateAttachments === true,
    });

    // A hand-over relays the WHOLE public conversation (DS hand-over relay, Dec
    // 2026); a plain forward keeps its last five public entries.
    // A hand-over reads public entries only, the newest 1,000 (a long thread keeps its latest messages).
    const entries = await ticketThreadRepository.listForTicket(ticket.id, handover ? { limit: 1000, publicOnly: true, newest: true } : { limit: 300 });
    const publicEntries = handover ? [] : entries
      .filter((e) => (e.bodyText || e.content || e.bodyHtml) && !e.isPrivate)
      .slice(-5);
    const ref = ticketDisplayRef(ticket);
    const esc = escapeForwardText;
    const noteBodyHtml = sanitizeBodyHtml(noteHtml);
    const noteText = composerText(typeof note === 'string' ? note : '') || stripHtml(noteBodyHtml) || '';
    const noteBlock = noteBodyHtml || (noteText ? `<p>${esc(noteText).replace(/\n/g, '<br/>')}</p>` : '');
    const description = ticket.description && looksLikeRealHtml(ticket.description)
      ? forwardBlockHtml(ticket.description, ticket.descriptionText)
      : forwardBlockHtml(null, ticket.descriptionText);
    // A hand-over (DS hand-over, Nov 2026) reads like Outlook's forward of the
    // whole conversation (relay, Dec 2026): the note, every public message
    // newest first under its own header block, the original request last. A
    // long conversation also rides as an .html file, in whatever room the
    // ticket's files leave in the message. A plain forward keeps its shape.
    let relay = null;
    if (handover) {
      const encodedBytes = (n) => Math.ceil((Number(n) || 0) / 3) * 4;
      const usedPayload = originals.reduce((sum, { buffer }) => sum + encodedBytes(buffer?.length), 0)
        + uploads.filter((f) => f.buffer && f.buffer.length <= MAIL_FILE_BYTES).reduce((sum, f) => sum + encodedBytes(f.buffer.length), 0);
      const fileRoom = Math.max(0, Math.min(MAIL_FILE_BYTES, Math.floor(((MAIL_TOTAL_ATTACHMENT_BYTES - usedPayload) * 3) / 4)));
      // The agreed opening for the team, then the agent's own note (if any).
      const opening = handOverOpeningHtml({
        teamLabel: handover.teamLabel,
        requesterName: ticket.requester?.name || '',
        requesterNotified: handover.requesterNotified === true,
        agentNoteHtml: noteBlock,
      });
      relay = await this._handOverForwardHtml(ticket, {
        noteBlock: opening, description, entries, maxFileBytes: fileRoom,
      });
      if (relay.attachment) {
        logger.info(`Hand-over of ticket ${ticket.id}: ${relay.messageCount} messages, ${relay.inlineCount} inline; the whole conversation is attached as ${relay.attachment.name}`);
      } else if (relay.inlineCount < relay.messageCount) {
        logger.warn(`Hand-over of ticket ${ticket.id}: ${relay.messageCount - relay.inlineCount} older messages left out (no room for the conversation file)`);
      }
    }
    const html = handover
      ? relay.html
      : [
        noteBlock ? `${noteBlock}<hr/>` : '',
        `<p><b>${esc(ticket.subject || '(no subject)')}</b> (${ref}) — forwarded from Ticket Pulse by ${esc(actor?.name || actor?.email || '')}</p>`,
        ticket.requester?.name ? `<p>Requester: ${esc(ticket.requester.name)}${ticket.requester.email ? ` &lt;${esc(ticket.requester.email)}&gt;` : ''}</p>` : '',
        description ? `<blockquote>${description}</blockquote>` : '',
        ...publicEntries.map((e) => `<hr/><p><b>${esc(e.actorName || 'Unknown')}</b> · ${new Date(e.occurredAt).toLocaleString()}</p>`
          + `<div>${forwardBlockHtml(e.bodyHtml, e.bodyText || e.content)}</div>`),
      ].join('');

    // Same per-file e-mail limit as a reply; bigger files stay on the ticket only.
    // The ticket's own files go first, under the name people see on the ticket.
    const mailable = [
      ...originals.map(({ row, buffer }) => ({
        name: attachmentShownName(row),
        contentType: row.contentType || 'application/octet-stream',
        contentBytes: buffer.toString('base64'),
      })),
      ...uploads
        .filter((f) => f.buffer && f.buffer.length <= MAIL_FILE_BYTES)
        .map((f) => ({
          name: f.originalname,
          contentType: f.mimetype || 'application/octet-stream',
          contentBytes: f.buffer.toString('base64'),
        })),
      // A long hand-over conversation, in full (sized to the room left above).
      ...(relay?.attachment ? [{
        name: relay.attachment.name,
        contentType: relay.attachment.contentType,
        contentBytes: Buffer.from(relay.attachment.content, 'utf8').toString('base64'),
      }] : []),
    ];

    // A hand-over (not a plain forward) Bccs the workspace's workflow mail
    // observers who watch every workflow (Dec 2026): never anyone on To, never
    // the partner team's own addresses. A failed read sends without the Bcc.
    let observerBcc = [];
    if (handover) {
      try {
        const { handoverObserverBcc } = await import('./workflowMailObserverService.js');
        observerBcc = await handoverObserverBcc({
          workspaceId, to: recipients, exclude: Array.isArray(handover.partnerAddresses) ? handover.partnerAddresses : [],
        });
      } catch (err) {
        logger.warn(`Hand-over of ticket ${ticket.id}: workflow mail observers not read (sent without Bcc): ${err.message}`);
        observerBcc = [];
      }
    }

    let sent;
    try {
      const { deliverTransactionalEmail } = await import('./transactionalEmailService.js');
      sent = await deliverTransactionalEmail({
        workspaceId,
        to: recipients,
        ...(observerBcc.length ? { bcc: observerBcc } : {}),
        // "FW: [TP-n] subject" or "FW: subject [TP-n]", as the workspace puts the number.
        subject: forwardMailSubject(ticket.subject, ref, await refPositionFor(workspaceId)),
        html,
        label: 'ticket forward',
        fromName: await resolveFromName(workspaceId),
        ...(mailable.length ? { attachments: mailable } : {}),
      });
    } catch (err) {
      logger.warn(`Forward of ticket ${ticket.id} could not be sent: ${err.message}`);
      throw new ValidationError('The forward could not be sent — no mailbox or e-mail service could deliver it. '
        + 'Check Settings → Ticket Mailboxes (a Send or Ingest + send mailbox) or the SendGrid sender.');
    }
    const via = sent?.from || sent?.via || 'ticket pulse';

    const now = new Date();
    // Which of the ticket's files went with it (QA 11-24 #5), by id and the name sent.
    const forwardedAttachments = originals.map(({ row, fromPrivateEntry }) => ({
      id: row.id, name: attachmentShownName(row), sizeBytes: Number(row.sizeBytes) || null,
      ...(fromPrivateEntry ? { fromInternalNote: true } : {}),
    }));
    const withFiles = forwardedAttachments.length
      ? ` (with ${forwardedAttachments.map((a) => a.name).join(', ')})`
      : '';
    const fileCount = forwardedAttachments.length;
    const summary = handover
      ? `Handed over to ${handover.teamLabel} by ${actor?.name || actor?.email || 'Ticket Pulse'}: forwarded to ${recipients.join(', ')}`
        + ` with ${fileCount === 0 ? 'no files' : `${fileCount} file${fileCount === 1 ? '' : 's'}`}`
        + `, ${HAND_OVER_NOTICE_WORDS[handover.requesterNotice] || HAND_OVER_NOTICE_WORDS.off_for_team}${noteText ? ` — ${noteText}` : ''}`
      : `Forwarded to ${recipients.join(', ')}${withFiles}${noteText ? ` — ${noteText}` : ''}`;
    // The stored entry keeps the note's HTML (its links) under the "Forwarded
    // to …" line; the plain summary stays the text twin (search, mirror fallback).
    const entryHtml = noteBodyHtml && !handover
      ? `<p>Forwarded to ${recipients.map((r) => esc(r)).join(', ')}</p>${noteBodyHtml}`
      : null;
    // TP-owned: 'pending' for the mirror, or 'none' with no FreshService copy (adopted / Off).
    const forwardMirrorState = ticket.origin === TICKET_ORIGIN.TICKETPULSE ? await this._entryMirrorState(ticket, workspaceId) : null;
    const entry = await prisma.ticketThreadEntry.create({
      data: {
        ticketId: ticket.id,
        workspaceId,
        source: 'ticketpulse_user',
        eventType: handover ? 'handover' : 'forward',
        actorName: actor?.name || actor?.email || 'Ticket Pulse',
        actorEmail: actor?.email || null,
        authorType: 'agent',
        incoming: false,
        isPrivate: true,
        visibility: 'private',
        content: summary,
        bodyText: summary,
        bodyHtml: entryHtml,
        emailMessageId: sent?.messageId || null,
        occurredAt: now,
        mirrorState: forwardMirrorState,
        rawPayload: {
          forwardTo: recipients,
          ...(forwardedAttachments.length ? { forwardedAttachments } : {}),
          // The hand-over card reads these (the outcome is added once the close ran).
          ...(handover ? {
            teamForwardId: handover.teamForwardId,
            teamLabel: handover.teamLabel,
            to: recipients,
            ...(observerBcc.length ? { bcc: observerBcc } : {}),
            files: fileCount,
            requesterNotified: handover.requesterNotified === true,
            requesterNotice: handover.requesterNotice || 'off_for_team',
            ...(noteText ? { note: noteText.slice(0, 2000) } : {}),
            ...(Array.isArray(handover.leftOut) && handover.leftOut.length ? { filesLeftOut: handover.leftOut } : {}),
            // How much of the conversation went (DS hand-over relay).
            ...(relay ? { messages: relay.messageCount, messagesInline: relay.inlineCount } : {}),
            ...(relay?.attachment ? { conversationFile: relay.attachment.name } : {}),
          } : {}),
        },
      },
    });
    // Files land on the forward's entry before the mirror job is queued, so the
    // FreshService copy carries them too. A storage failure never un-sends the
    // forward: it is reported back so the composer can say which file is missing.
    const { stored, failed } = await this._storeEntryFiles(ticket, entry, uploads, actor, 'Forward');
    if (forwardMirrorState === 'pending') {
      await mirrorService.enqueueThreadEntry(workspaceId, ticket.id, entry.id);
    }
    // A hand-over writes its own audit row and broadcast once the close ran.
    if (!handover) {
      await this._audit(ticket.id, 'forwarded', actor, {
        to: recipients, via, lane: sent?.via || null, ...(uploads.length ? { files: uploads.length } : {}),
        ...(forwardedAttachments.length ? { ticketFiles: forwardedAttachments.map((a) => a.id) } : {}),
      });
      this._broadcast(workspaceId, 'forward', ticket, { entryId: entry.id });
    }
    return {
      entry,
      to: recipients,
      from: via,
      via: sent?.via || null,
      attachments: stored.map((s) => s.attachment),
      ...(forwardedAttachments.length ? { included: forwardedAttachments } : {}),
      ...(failed.length ? { attachmentsFailed: failed } : {}),
    };
  }

  /**
   * Hand a ticket over to another team (DS hand-over, plans/DS_HANDOVER_PLAN.md).
   * One action: forward the request (from the workspace mailbox, with the
   * ticket's files and the original-message header) to the team row's address,
   * record it, clear the assignee, close the ticket here (both origins), and
   * fire `ticket.handed_over` so a workflow can tell the requester.
   *
   * If the forward cannot be sent, nothing else happens and the error is
   * thrown. After it is sent, a later step that fails is logged and reported:
   * the result says `partial: true` with the failed steps, and what succeeded
   * stays. A second call (double-click, another tab) while one runs, or on a
   * ticket already handed over, is a 409.
   */
  /**
   * QA 11-30 #2: cancel a handed-over ticket's parked workflow runs (status
   * 'waiting': delay nodes, retry waits, coalescing "Ticket updated" runs) for
   * every workflow except the hand-over's own (`ticket.handed_over`). Same
   * shape as the engine's resume-time stop: status 'skipped', resume fields
   * cleared, the reason in `error` (prefix 'handed_over'). One info line per
   * run. Never throws: a hand-over is never undone by this bookkeeping.
   */
  async _cancelWorkflowRunsForHandOver(ticketId, teamLabel) {
    const runs = await Promise.resolve()
      .then(() => prisma.notificationWorkflowRun.findMany({
        where: { ticketId: Number(ticketId), status: 'waiting', eventType: { not: 'ticket.handed_over' } },
        select: { id: true, workflowId: true, eventType: true },
      }))
      .catch((err) => { logger.warn(`Hand-over of ticket ${ticketId}: waiting workflow runs not read (non-fatal): ${err.message}`); return []; });
    let cancelled = 0;
    for (const run of runs || []) {
      const res = await Promise.resolve()
        .then(() => prisma.notificationWorkflowRun.updateMany({
          // status still 'waiting': a run the resume worker just picked up is left to its own check.
          where: { id: run.id, status: 'waiting' },
          data: {
            status: 'skipped',
            resumeAt: null,
            resumeNodeId: null,
            error: `handed_over: cancelled — the ticket was handed over to ${teamLabel || 'another team'}`,
            completedAt: new Date(),
          },
        }))
        .catch((err) => { logger.warn(`Hand-over of ticket ${ticketId}: run ${run.id} not cancelled (non-fatal): ${err.message}`); return null; });
      if (res?.count) {
        cancelled += 1;
        logger.info(`Hand-over of ticket ${ticketId}: cancelled waiting workflow run ${run.id} (workflow ${run.workflowId}, ${run.eventType}) — handed over to ${teamLabel || 'another team'}`);
      }
    }
    return cancelled;
  }

  async handOverTicket(ticketId, workspaceId, input = {}, actor) {
    const key = `${workspaceId}:${ticketId}`;
    if (handOverInFlight.has(key)) {
      throw new ConflictError('This ticket is being handed over right now. Wait a moment, then reload the ticket.');
    }
    handOverInFlight.add(key);
    try {
      return await this._handOverTicket(ticketId, workspaceId, input, actor);
    } finally {
      handOverInFlight.delete(key);
    }
  }

  async _handOverTicket(ticketId, workspaceId, { teamForwardId, note = '', includeAttachmentIds, includePrivateAttachments = false } = {}, actor) {
    if (actor?.role === 'readonly' || actor?.workspaceRole === 'readonly') {
      throw new AuthorizationError('Your access is read-only — handing a ticket over needs a Standard role or higher', 'read_only_role');
    }
    const noteText = typeof note === 'string' ? note.trim() : '';
    if (noteText.length > 4000) throw new ValidationError('The note to the team is too long (4,000 characters at most).');

    const { default: teamForwardService } = await import('./teamForwardService.js');
    const team = await teamForwardService.findHandoverTeam(workspaceId, teamForwardId);
    if (!team) throw new NotFoundError('That team is not set up in this workspace (Settings → Ticket Ops → Team forwards).');
    if (team.enabled === false) throw new ValidationError(`${team.label} is switched off in Team forwards.`);
    if (!team.email) throw new ValidationError(`${team.label} has no e-mail address in Team forwards.`);
    if (team.handoverEnabled !== true) throw new ValidationError(`Hand-over is not switched on for ${team.label} in Team forwards.`);
    // The event carries the row's switch (the seeded workflow's condition reads it);
    // the card and the result say whether the requester is really told: the row
    // says to AND a live "Handed over to another team" workflow exists.
    const notifyRequester = team.notifyRequester !== false;
    const requesterNotified = notifyRequester && await teamForwardService.handoverNoticeActive(workspaceId);
    const requesterNotice = requesterNotified ? 'sent' : (notifyRequester ? 'no_workflow' : 'off_for_team');

    let ticket = await prisma.ticket.findFirst({ where: { id: ticketId, workspaceId }, include: TICKET_INCLUDE });
    if (!ticket) throw new NotFoundError(`Ticket ${ticketId} not found in this workspace`);
    if (ticket.handedOverTo) {
      const when = ticket.handedOverAt ? ` on ${formatPacificLong(ticket.handedOverAt)}` : '';
      throw new ConflictError(`This ticket was already handed over to ${ticket.handedOverTo}${when}.`);
    }
    if (['Deleted', 'Spam'].includes(ticket.status)) throw new ValidationError('A deleted or spam ticket cannot be handed over.');
    const base = await statusService.baseStatusOf(workspaceId, ticket.status).catch(() => heuristicBaseStatus(ticket.status));
    if (base === 'Closed') throw new ValidationError('This ticket is closed. Reopen it first if it still needs to go to another team.');
    const closedStatus = await this._closedStatusName(workspaceId);
    // A retry after a partial hand-over (the marker did not save): the forward
    // already went to this team in the last 10 minutes — never send it twice.
    await this._assertNoRecentHandOver(ticket, workspaceId, team);

    // QA 12-18 #4 (review round 2): a family parent stays with the Comings &
    // Goings owner, so it is never handed over. Refused here, before anything
    // is adopted, sent, marked or closed (round 3: above the FreshService adoption too).
    {
      const { familyParentInfo, FAMILY_PARENT_LOCKED_CODE, FAMILY_HANDOVER_TEXT } = await import('./familyParentGuard.js');
      if (await familyParentInfo(ticket.id, workspaceId, { withName: false })) {
        const err = new ConflictError(FAMILY_HANDOVER_TEXT);
        err.code = FAMILY_PARENT_LOCKED_CODE;
        throw err;
      }
    }

    // FS-born: written through FreshService when the workspace is connected;
    // imported history (FreshService off) is adopted first, then handled like
    // a Ticket Pulse ticket. Adoption happens before the forward, so a refusal
    // never leaves a forward out in the world.
    let viaFreshService = false;
    if (ticket.origin !== TICKET_ORIGIN.TICKETPULSE) {
      if (!ticket.freshserviceTicketId) throw new ValidationError('This FreshService ticket has no FreshService number to close.');
      viaFreshService = await this._fsBornWritable(ticket, workspaceId, 'writeback');
      if (!viaFreshService) {
        const adopted = await this._adoptForWrite(ticket, workspaceId, actor);
        if (!adopted) throw new ValidationError('This imported ticket cannot be handed over from here.');
        ticket = adopted;
      }
    }
    // A parent with open children cannot close (roll-up): say so before the forward goes.
    if (ticket.origin === TICKET_ORIGIN.TICKETPULSE) {
      await ticketRollUpService.assertNoOpenChildren(ticket.id, workspaceId);
      await (await import('./assetronReturnService.js')).default.assertReturnDone(ticket.id);
    }

    // The ticket's own files by default: every file that is not from an internal
    // note and fits in an e-mail (the dialog sends the ids it ticked).
    let ids = includeAttachmentIds;
    let allowPrivate = includePrivateAttachments === true;
    let leftOut = [];
    if (ids === undefined || ids === null) {
      const picked = await this._handOverDefaultAttachments(ticket, workspaceId);
      ids = picked.ids;
      leftOut = picked.leftOut;
      allowPrivate = false;
    }

    // 1. The forward. A failure here stops everything (the caller sees why).
    const forward = await this.forwardTicket(ticket.id, workspaceId, {
      to: [team.email],
      note: noteText,
      includeAttachmentIds: ids,
      includePrivateAttachments: allowPrivate,
    }, actor, [], {
      handover: {
        teamForwardId: team.id, teamLabel: team.label, requesterNotified, requesterNotice, leftOut,
        // Never Bcc'd as an observer: the team's shared address and its members.
        partnerAddresses: [team.email, ...(Array.isArray(team.memberEmails) ? team.memberEmails : [])].filter(Boolean),
      },
    });
    const entry = forward.entry;
    const files = Array.isArray(forward.included) ? forward.included.length : 0;

    // 2. The rest. Each step is logged and reported; none undoes the forward.
    const failures = [];
    const fail = (step, err) => {
      const message = err?.message || String(err);
      logger.warn(`Hand-over of ticket ${ticket.id} to ${team.label}: ${step} failed after the forward was sent: ${message}`);
      failures.push({ step, message });
    };
    const now = new Date();
    let marked = false;
    try {
      await prisma.ticket.update({
        where: { id: ticket.id },
        data: { handedOverTo: team.label, handedOverAt: now, handedOverBy: actor?.email || null },
      });
      marked = true;
    } catch (err) { fail('mark', err); }

    // Without the marker the close would send the usual "resolved" mail, so it
    // stops here and says so.
    let unassigned = !ticket.assignedTechId;
    let closed = false;
    let fsNote = null;
    if (marked && viaFreshService) {
      fsNote = await this._postFsHandOverNote(ticket, workspaceId, actor, { team, files, requesterNotified, noteText, entry })
        .catch((err) => { fail('freshservice_note', err); return null; });
      try {
        const input = { status: closedStatus, ...(ticket.assignedTechId ? { assignedTechId: null } : {}) };
        const res = await this.updateFsTicket(ticket.id, workspaceId, input, actor, { handOver: true });
        closed = true;
        unassigned = true;
        if (res?.noChanges) logger.info(`Hand-over of ticket ${ticket.id}: FreshService already had it closed`);
      } catch (err) { fail('close', err); }
    } else if (marked) {
      if (ticket.assignedTechId) {
        try {
          await this.assignTicket(ticket.id, workspaceId, null, actor, { handOver: { teamLabel: team.label } });
          unassigned = true;
        } catch (err) { fail('unassign', err); }
      }
      try {
        await this.changeStatus(ticket.id, workspaceId, closedStatus, actor, { handedOver: true });
        closed = true;
      } catch (err) { fail('close', err); }
    }

    // QA 11-30 review: the close failed → the ticket is still open here and
    // still ours. Take the marker off again, so it is not held out of every
    // workflow and time trigger (the forward itself went; the card says so).
    let markerCleared = false;
    if (marked && !closed) {
      try {
        await prisma.ticket.update({ where: { id: ticket.id }, data: { ...HAND_OVER_CLEARED } });
        markerCleared = true;
        logger.warn(`Hand-over of ticket ${ticket.id} to ${team.label}: the close failed, so the hand-over marker was taken off again (the ticket stays open and keeps its workflows)`);
      } catch (err) { fail('unmark', err); }
    }
    // QA 11-30 #2: closed and handed over — the partner team's now. Parked
    // runs of the ticket's other workflows (a delay, a "remind in 3 days", a
    // coalescing "Ticket updated") must not wake up and mail anyone. The
    // marker on a closed ticket also stops new runs (handedOverHoldSkip).
    if (marked && closed) await this._cancelWorkflowRunsForHandOver(ticket.id, team.label);

    // 3. The outcome on the card, the audit row, the event and the broadcast.
    const outcome = {
      ...(entry?.rawPayload && typeof entry.rawPayload === 'object' ? entry.rawPayload : {}),
      closed,
      unassigned,
      ...(markerCleared ? { markerCleared: true } : {}),
      ...(fsNote ? { freshserviceNote: true } : {}),
      ...(failures.length ? { failedSteps: failures.map((f) => f.step) } : {}),
    };
    if (entry?.id) {
      await prisma.ticketThreadEntry.update({
        where: { id: entry.id },
        data: { rawPayload: outcome, ...(fsNote?.externalEntryId ? { externalEntryId: fsNote.externalEntryId } : {}) },
      }).catch((err) => fail('record', err));
    }
    await this._audit(ticket.id, 'handed_over', actor, {
      teamForwardId: team.id,
      teamLabel: team.label,
      to: forward.to,
      via: forward.from || null,
      lane: forward.via || null,
      files,
      ...(files ? { ticketFiles: forward.included.map((a) => a.id) } : {}),
      requesterNotified,
      requesterNotice,
      closed,
      unassigned,
      ...(markerCleared ? { markerCleared: true } : {}),
      ...(failures.length ? { failedSteps: failures.map((f) => f.step) } : {}),
    });
    if (marked) {
      // Not awaited: the requester notice is drafted by a workflow, like the
      // close's own lifecycle events. notifyRequester:false still fires it; the
      // seeded workflow's condition skips the mail.
      Promise.resolve()
        .then(() => ticketLifecycleNotificationService.emitTicketEvent('ticket.handed_over', ticket.id, {
          dedupeStamp: `handover:${entry?.id ?? now.getTime()}`,
          extra: {
            teamLabel: team.label,
            teamForwardId: team.id,
            notifyRequester,
            handedOverBy: actor?.email || null,
            handedOverByName: actor?.name || null,
            files,
            closed,
            ...(entry?.id ? { entryId: entry.id } : {}),
          },
        }))
        .catch((err) => logger.warn(`ticket.handed_over dispatch failed for ticket ${ticket.id} (non-fatal): ${err.message}`));
    }
    const fresh = await prisma.ticket.findFirst({ where: { id: ticket.id, workspaceId }, include: TICKET_INCLUDE }).catch(() => null) || ticket;
    this._broadcast(workspaceId, 'handover', fresh, { entryId: entry?.id ?? null, teamLabel: team.label });

    const partial = failures.length > 0;
    return {
      ticket: { ...fresh, displayRef: ticketDisplayRef(fresh) },
      entry: entry ? { ...entry, rawPayload: outcome } : null,
      team: { id: team.id, label: team.label, email: team.email },
      to: forward.to,
      from: forward.from || null,
      files,
      ...(forward.included ? { included: forward.included } : {}),
      ...(leftOut.length ? { filesLeftOut: leftOut } : {}),
      requesterNotified,
      requesterNotice,
      closed,
      unassigned,
      partial,
      ...(partial ? {
        failures,
        message: `Forwarded to ${team.label}, but ${failures.map((f) => HAND_OVER_STEP_WORDS[f.step] || f.step).join(' and ')} did not work. Check the ticket and finish it by hand.`,
      } : {}),
    };
  }

  /**
   * Idempotency for a retry (review, 28 Nov 2026): a 'handover' entry for the
   * same team in the last 10 minutes means the forward already went — the
   * earlier call failed after it (the marker did not save). 409, nothing sent.
   * A failed lookup lets the hand-over go on (the in-process lock still holds).
   */
  async _assertNoRecentHandOver(ticket, workspaceId, team) {
    let recent = [];
    try {
      recent = await prisma.ticketThreadEntry.findMany({
        where: {
          ticketId: ticket.id, workspaceId, eventType: 'handover', occurredAt: { gte: new Date(Date.now() - HAND_OVER_REPEAT_WINDOW_MS) },
        },
        orderBy: { id: 'desc' },
        take: 5,
        select: { id: true, occurredAt: true, rawPayload: true },
      });
    } catch (err) {
      logger.warn(`Hand-over repeat check skipped for ticket ${ticket.id}: ${err.message}`);
      return;
    }
    const same = (Array.isArray(recent) ? recent : []).find((e) => Number(e?.rawPayload?.teamForwardId) === Number(team.id));
    if (same) {
      throw new ConflictError(`This ticket was already handed over to ${team.label} ${same.occurredAt ? `at ${formatPacificLong(same.occurredAt)}` : 'a moment ago'}; the forward was not sent again. Check the ticket's status and assignee.`);
    }
  }

  /** The workspace's Closed status name (its registry's Closed-base label; 'Closed' by default). */
  async _closedStatusName(workspaceId) {
    try {
      const names = await statusService.statusNamesForBase(workspaceId, ['Closed']);
      if (Array.isArray(names) && names.length) {
        return names.find((n) => String(n).toLowerCase() === 'closed') || names[0];
      }
    } catch { /* the canonical name */ }
    return 'Closed';
  }

  /**
   * The files a hand-over takes when the caller names none: the ticket's own
   * files that are not from an internal note (or an earlier forward) and fit
   * in an e-mail (3 MB each, and the message cap together, biggest left out
   * first). Signature logos and other recurring pictures stay behind.
   * Returns { ids, leftOut: [names] }. Never throws: a failed read sends none.
   */
  async _handOverDefaultAttachments(ticket, workspaceId) {
    try {
      if (!attachmentService.isConfigured()) return { ids: [], leftOut: [] };
      const rows = await prisma.ticketAttachment.findMany({
        where: { ticketId: ticket.id, workspaceId },
        select: {
          id: true, threadEntryId: true, fileName: true, contentType: true, sizeBytes: true, source: true, ...ATTACHMENT_NAME_SELECT,
        },
        orderBy: { id: 'asc' },
      });
      if (!Array.isArray(rows) || rows.length === 0) return { ids: [], leftOut: [] };
      const privateIds = await this._privateEntryIds(ticket.id, workspaceId, rows.map((r) => r.threadEntryId));
      const sharedRows = rows.filter((r) => r.threadEntryId === null || r.threadEntryId === undefined || !privateIds.has(r.threadEntryId));
      const shared = await Promise.resolve().then(() => markRecurring(workspaceId, sharedRows)).catch(() => sharedRows);
      const leftOut = [];
      const fits = [];
      for (const r of shared) {
        if (r.recurring === true) continue;
        if (Number(r.sizeBytes) > MAIL_FILE_BYTES) { leftOut.push(attachmentShownName(r)); continue; }
        fits.push(r);
      }
      const encoded = (bytes) => Math.ceil((Number(bytes) || 0) / 3) * 4;
      let total = fits.reduce((sum, r) => sum + encoded(r.sizeBytes), 0);
      const dropped = new Set();
      for (const r of [...fits].sort((a, b) => Number(b.sizeBytes) - Number(a.sizeBytes))) {
        if (total <= MAIL_TOTAL_ATTACHMENT_BYTES) break;
        dropped.add(r.id);
        leftOut.push(attachmentShownName(r));
        total -= encoded(r.sizeBytes);
      }
      return { ids: fits.filter((r) => !dropped.has(r.id)).map((r) => r.id), leftOut };
    } catch (err) {
      logger.warn(`Hand-over of ticket ${ticket.id}: the ticket's files could not be listed (sent without them): ${err.message}`);
      return { ids: [], leftOut: [] };
    }
  }

  /**
   * FS-born hand-over: one private note on the FreshService ticket — "Handed
   * over to <team>" — through the same client call FS-born internal notes use
   * (the TP marker leads it, so FreshService rules can skip it). Returns
   * { externalEntryId } so the later conversation sync lands on our hand-over
   * entry instead of adding a twin.
   */
  async _postFsHandOverNote(ticket, workspaceId, actor, { team, files, requesterNotified, noteText }) {
    const client = await mirrorService.getInteractiveClient(workspaceId);
    if (!client) throw new Error('FreshService is not configured for this workspace');
    const esc = escapeForwardText;
    const lines = [
      `<p>Handed over to ${esc(team.label)} (${esc(team.email)}) from Ticket Pulse by ${esc(actor?.name || actor?.email || 'Ticket Pulse')}.</p>`,
      `<p>Forwarded with ${files === 0 ? 'no files' : `${files} file${files === 1 ? '' : 's'}`}${requesterNotified ? '; the requester is told it is now with them' : ''}. Closed here.</p>`,
      noteText ? `<p>Note: ${esc(noteText).replace(/\n/g, '<br/>')}</p>` : '',
    ].join('');
    let result;
    try {
      result = await client.addNote(Number(ticket.freshserviceTicketId), `${tpNoteMarkerHtml(actor?.name || actor?.email)}${lines}`, { isPrivate: true });
    } catch (err) {
      if (isFsQueueTimeout(err)) throw new ServiceBusyError(FS_BUSY_MESSAGE);
      throw err;
    }
    const fsEntryId = result?.conversation?.id || result?.id || null;
    return { externalEntryId: fsEntryId ? fsConversationEntryId(fsEntryId) : null };
  }

  /**
   * The body of a hand-over forward (DS hand-over, Nov 2026; relay, Dec 2026):
   * the agent's note, every public message newest first under its own
   * Outlook-style header block, then the original request under its header —
   * From the requester, Sent when the ticket was created (Pacific), To the
   * mailbox it came in to, Cc the original Cc. Built by the pure
   * handOverForward.buildHandOverForwardHtml; this only finds the mailbox.
   * Returns { html, attachment, messageCount, inlineCount }.
   */
  async _handOverForwardHtml(ticket, {
    noteBlock, description, entries = [], maxFileBytes = MAIL_FILE_BYTES,
  }) {
    let toAddress = '';
    try {
      const { pickMailboxForTicket } = await import('./mailboxPicker.js');
      const box = await pickMailboxForTicket(ticket, { modes: ['ingest', 'both'] });
      toAddress = box?.address || '';
    } catch { /* the original To below, or no To line */ }
    if (!toAddress) toAddress = (Array.isArray(ticket.toEmails) && ticket.toEmails[0]) || '';
    return buildHandOverForwardHtml({
      ticket,
      entries,
      noteBlock,
      descriptionHtml: description || null,
      toAddress,
      formatDate: formatPacificLong,
      maxChars: Math.min(MAX_BODY_CHARS - 20000, HAND_OVER_INLINE_CAP),
      maxFileBytes,
    });
  }

  /**
   * The ticket's own files a forward carries (QA 11-24 #5): an invoice
   * forwarded for approval reached the engineer with no invoice. Each id must
   * be a file of THIS ticket in THIS workspace; each is read from storage
   * through attachmentService. The e-mail limits are the reply lane's: 3 MB a
   * file (Graph's simple attach) and the SendGrid payload cap for the whole
   * message. Over either, a 400 names the files to untick. Returns
   * [{ row, buffer }] in the order asked.
   */
  async _forwardOriginals(ticket, workspaceId, includeAttachmentIds, uploads = [], { allowPrivate = false } = {}) {
    const raw = Array.isArray(includeAttachmentIds) ? includeAttachmentIds : [];
    if (raw.length === 0) return [];
    const ids = [...new Set(raw.map((v) => Number(v)))];
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) {
      throw new ValidationError('includeAttachmentIds must be a list of attachment ids');
    }
    if (!attachmentService.isConfigured()) {
      throw new ValidationError('Attachment storage is not configured for this environment');
    }
    const rows = await prisma.ticketAttachment.findMany({
      where: { id: { in: ids }, ticketId: ticket.id, workspaceId },
      select: {
        id: true, ticketId: true, threadEntryId: true, fileName: true, contentType: true, sizeBytes: true,
        blobName: true, source: true, ...ATTACHMENT_NAME_SELECT,
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length) {
      throw new ValidationError(`${missing.length === 1 ? 'One of the files to include is' : `${missing.length} of the files to include are`} not on this ticket. Reload the ticket and choose again.`);
    }
    const ordered = ids.map((id) => byId.get(id));
    const nameList = (list) => {
      const names = list.map((r) => `"${attachmentShownName(r)}"`);
      return names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
    };
    // A file of a PRIVATE entry (an internal note, an earlier forward, a
    // "Reply to <name>") never goes to an outside address by default: the
    // forward's own body carries public messages only. It goes only when the
    // agent picked it under "From internal notes" (`allowPrivate`). An entry we
    // cannot read counts as private (fail safe).
    const privateIds = await this._privateEntryIds(ticket.id, workspaceId, ordered.map((r) => r.threadEntryId));
    const isPrivateFile = (r) => r.threadEntryId !== null && r.threadEntryId !== undefined && privateIds.has(r.threadEntryId);
    const privateFiles = ordered.filter(isPrivateFile);
    if (privateFiles.length && !allowPrivate) {
      throw new ValidationError(`${nameList(privateFiles)} ${privateFiles.length === 1 ? 'comes' : 'come'} from an internal note, which the forward does not share by default. Tick ${privateFiles.length === 1 ? 'it' : 'them'} under "From internal notes" to send ${privateFiles.length === 1 ? 'it' : 'them'} on purpose, or untick ${privateFiles.length === 1 ? 'it' : 'them'}.`);
    }
    const mb = (bytes) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    const tooBig = ordered.filter((r) => Number(r.sizeBytes) > MAIL_FILE_BYTES);
    if (tooBig.length) {
      throw new ValidationError(`${nameList(tooBig)} ${tooBig.length === 1 ? 'is' : 'are'} over 3 MB, too big to send by e-mail (${tooBig.map((r) => mb(Number(r.sizeBytes))).join(', ')}). Untick ${tooBig.length === 1 ? 'it' : 'them'} and forward again.`);
    }
    // The whole message, as base64 (the unit SendGrid's cap is in). New files
    // over 3 MB are not mailed, so they do not count.
    const encoded = (bytes) => Math.ceil((Number(bytes) || 0) / 3) * 4;
    const uploadsTotal = (uploads || [])
      .filter((f) => f.buffer && f.buffer.length <= MAIL_FILE_BYTES)
      .reduce((sum, f) => sum + encoded(f.buffer.length), 0);
    const originalsTotal = ordered.reduce((sum, r) => sum + encoded(r.sizeBytes), 0);
    if (uploadsTotal + originalsTotal > MAIL_TOTAL_ATTACHMENT_BYTES) {
      // The fewest files to untick: the biggest first, until the rest fit.
      const untick = [];
      let total = uploadsTotal + originalsTotal;
      for (const r of [...ordered].sort((a, b) => Number(b.sizeBytes) - Number(a.sizeBytes))) {
        if (total <= MAIL_TOTAL_ATTACHMENT_BYTES) break;
        untick.push(r);
        total -= encoded(r.sizeBytes);
      }
      const rest = total > MAIL_TOTAL_ATTACHMENT_BYTES ? ' and remove some of the files you attached' : '';
      throw new ValidationError(`These files are too big for one e-mail together (the limit is about ${Math.floor(MAIL_TOTAL_ATTACHMENT_BYTES * 0.75 / 1024 / 1024)} MB). Untick ${nameList(untick)}${rest}, then forward again.`);
    }
    const out = [];
    for (const row of ordered) {
      const buffer = await attachmentService.bufferFor(row);
      if (!buffer) {
        throw new ValidationError(`"${attachmentShownName(row)}" could not be read from storage. Untick it and forward again.`);
      }
      if (buffer.length > MAIL_FILE_BYTES) {
        throw new ValidationError(`"${attachmentShownName(row)}" is over 3 MB, too big to send by e-mail. Untick it and forward again.`);
      }
      out.push({ row, buffer, fromPrivateEntry: isPrivateFile(row) });
    }
    return out;
  }

  /**
   * Of these thread entry ids, the ones that are private: an internal note, a
   * forward or "Reply to <name>" (stored as a forward), or any entry marked
   * private. An id that is not found, or a failed lookup, counts as private.
   */
  async _privateEntryIds(ticketId, workspaceId, entryIds) {
    const ids = [...new Set((entryIds || []).filter((id) => id !== null && id !== undefined).map(Number))];
    if (ids.length === 0) return new Set();
    let rows;
    try {
      rows = await prisma.ticketThreadEntry.findMany({
        where: { id: { in: ids }, ticketId, workspaceId },
        select: { id: true, isPrivate: true, eventType: true, visibility: true },
      });
    } catch (err) {
      logger.warn(`Forward: entry privacy lookup failed for ticket ${ticketId}; their files count as private: ${err.message}`);
      return new Set(ids);
    }
    const PRIVATE_EVENT_TYPES = new Set(['note', 'private_note', 'forward']);
    const publicIds = new Set((rows || [])
      .filter((e) => e.isPrivate !== true && e.visibility !== 'private' && !PRIVATE_EVENT_TYPES.has(e.eventType))
      .map((e) => e.id));
    return new Set(ids.filter((id) => !publicIds.has(id)));
  }

  /**
   * Room check before a message stores files (QA 11-16 #3): a ticket holds at
   * most MAX_ATTACHMENTS_PER_TICKET, and every file past that used to fail one
   * by one AFTER the message was saved, silently. Refuse up front instead so
   * the composer keeps the draft. Fail-open on a lookup error.
   */
  async _assertTicketAttachmentRoom(ticketId, adding) {
    if (!adding) return;
    let count;
    try {
      count = await prisma.ticketAttachment.count({ where: { ticketId } });
    } catch (err) {
      logger.warn(`Attachment room check skipped for ticket ${ticketId}: ${err.message}`);
      return;
    }
    if (typeof count !== 'number') return;
    const cap = Number(attachmentService.maxAttachmentsPerTicket) || 20;
    if (count + adding > cap) {
      const room = Math.max(0, cap - count);
      throw new ValidationError(room === 0
        ? `This ticket already holds ${count} files, the most a ticket can keep (${cap}). Remove the files from this message, or delete files the ticket no longer needs.`
        : `This ticket holds ${count} files and can keep ${cap}, so this message can add ${room} more, not ${adding}.`);
    }
  }

  /**
   * Store a message's files on its thread entry, one at a time. Returns the
   * stored rows (with their buffers, for the e-mail) and the names that failed
   * with the reason, so the caller can tell the person instead of logging only.
   */
  async _storeEntryFiles(ticket, entry, files, actor, label = 'Reply') {
    const stored = [];
    const failed = [];
    for (const file of files || []) {
      try {
        const attachment = await attachmentService.upload({
          workspaceId: entry.workspaceId ?? ticket.workspaceId,
          ticketId: ticket.id,
          threadEntryId: entry.id,
          fileName: file.originalname,
          contentType: file.mimetype,
          buffer: file.buffer,
          uploadedBy: actor?.email || null,
          source: 'upload',
        });
        stored.push({ attachment, buffer: file.buffer });
      } catch (err) {
        logger.warn(`${label} attachment "${file.originalname}" failed to store (entry ${entry.id}): ${err.message}`);
        failed.push({ fileName: file.originalname, reason: err.message });
      }
    }
    return { stored, failed };
  }

  /**
   * Outbound reply email. Prefers a send-capable workspace mailbox via
   * Microsoft Graph (real mailbox, proper threading — the stored Message-ID
   * lets inbound replies match back to the ticket); falls back to the
   * SendGrid/SMTP path. The subject carries the TP-<n> reference as a second
   * threading signal. Non-fatal by design.
   */
  /**
   * "On <date>, <name> wrote:" block for the last inbound public entry on the
   * ticket (RL-8) — sanitized HTML capped at ~20 KB, plus a `> ` quoted text
   * twin. Null when the ticket has no inbound mail yet.
   *
   * TP-1285 (18 Sep 2026), two rules on top of "the conversation so far":
   *  - A quoted message that says the same thing as the reply being sent, or
   *    as a newer quoted message, is dropped. An agent who asks a question in
   *    FreshService and then again in Ticket Pulse must not mail the requester
   *    the same paragraph twice, one above the other.
   *  - The ticket's own description is ALWAYS the last block — it is what the
   *    whole thread is about — unless the thread already opens with it (a
   *    mail-born ticket's `original_email` entry IS the description). It used
   *    to appear only when the thread had no public message at all, so a
   *    single earlier reply was enough to lose it.
   * `reply` is the message being sent: { text, authorName, authorEmail }.
   */
  async _lastInboundQuote(ticketId, excludeEntryId = null, { reply = null, budget = null, extra = [] } = {}) {
    // The history reads like Outlook's own reply header (Vahid, 23 Oct 2026):
    // one "Earlier in this conversation" heading for the whole history, then
    // per message a photo and From / Sent / Cc lines. It was a blue label, a
    // name and a long date over every message. The PLAIN-TEXT twin keeps
    // "On <date>, <name> wrote:", which replyQuoteStripper keys on.
    // "Thu 22 Oct 2026, 4:33 PM", in the workspace's zone.
    const formatQuoteDateShort = (value, timeZone) => {
      const options = { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true };
      let parts;
      try {
        parts = new Intl.DateTimeFormat('en-US', timeZone ? { ...options, timeZone } : options).formatToParts(new Date(value));
      } catch {
        parts = new Intl.DateTimeFormat('en-US', options).formatToParts(new Date(value));
      }
      const p = Object.fromEntries(parts.map((part) => [part.type, part.value]));
      return `${p.weekday} ${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} ${String(p.dayPeriod || '').toUpperCase()}`.trim();
    };
    const initialsOf = (name) => {
      const parts = String(name || '').replace(/[^\p{L}\p{N}\s.'-]/gu, ' ').trim().split(/\s+/).filter(Boolean);
      if (parts.length === 0) return '';
      const first = parts[0][0] || '';
      const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
      return `${first}${last}`.toUpperCase();
    };
    const FONT = '\'Segoe UI\',Arial,sans-serif';
    const LABEL = 'font-weight:600;color:#0f172a;';
    // The person's Entra photo when the e-mail carries one (faceCid), else their initials.
    const messageHeaderHtml = ({ tag = null, name, email, when, cc = [], faceCid = null }) => {
      const initials = initialsOf(name || email);
      const who = name
        ? `<span style="${LABEL}">${escapeHtml(name)}</span>${email ? ` &lt;${escapeHtml(email)}&gt;` : ''}`
        : `<span style="${LABEL}">${escapeHtml(email || 'The requester')}</span>`;
      let avatar = '';
      if (faceCid) {
        avatar = '<td width="36" valign="top" style="padding:2px 12px 0 0;">'
          + `<img src="cid:${faceCid}" width="36" height="36" alt="" style="display:block;width:36px;height:36px;border:0;border-radius:18px;">`
          + '</td>';
      } else if (initials) {
        avatar = '<td width="36" valign="top" style="padding:2px 12px 0 0;"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>'
          + `<td width="36" height="36" align="center" valign="middle" bgcolor="#e0e7ff" style="background-color:#e0e7ff;border-radius:18px;font-family:${FONT};font-size:13px;font-weight:600;color:#3730a3;">${escapeHtml(initials)}</td>`
          + '</tr></table></td>';
      }
      const line = (label, value) => `<div style="margin:0;"><span style="${LABEL}">${label}</span> ${value}</div>`;
      return '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse;margin:0 0 10px;"><tr>'
        + avatar
        + `<td valign="top" style="font-family:${FONT};font-size:13px;line-height:1.5;color:#475569;">`
        + (tag ? `<div style="font-size:11px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:#64748b;margin:0 0 2px;">${escapeHtml(tag)}</div>` : '')
        + line('From:', who)
        + (when ? line('Sent:', escapeHtml(when)) : '')
        + (cc.length ? line('Cc:', `${cc.map((person) => (person.name
          ? `${escapeHtml(person.name)} &lt;${escapeHtml(person.email)}&gt;`
          : escapeHtml(person.email))).join('; ')}${cc.more ? ` and ${cc.more} more` : ''}`) : '')
        + '</td></tr></table>';
    };
    // An unknown zone name must cost the zone, never the e-mail.
    const formatQuoteDate = (value, timeZone) => {
      const options = { dateStyle: 'medium', timeStyle: 'short' };
      try {
        return new Date(value).toLocaleString('en-CA', timeZone ? { ...options, timeZone } : options);
      } catch {
        return new Date(value).toLocaleString('en-CA', options);
      }
    };
    const escapeHtml = (value) => String(value ?? '')
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

    // ── Which entries may be quoted to a requester ────────────────────────
    // isPrivate:false is the ONLY thing standing between an internal note and
    // the customer, so it is stated twice: once here as an explicit event-type
    // allowlist, and once as the isPrivate filter below. `note`,
    // `private_note` and `forward` are all private and must never appear.
    // Activity/status/assignment events carry no body and are not messages.
    const QUOTABLE_EVENT_TYPES = ['reply', 'public_reply', 'original_email'];
    const MAX_QUOTED_MESSAGES = 8;
    const TOTAL_CAP = 60 * 1024;
    const QUOTE_CAP = 20 * 1024;

    const rows = await prisma.ticketThreadEntry.findMany({
      where: {
        ticketId,
        isPrivate: false,
        ...(excludeEntryId ? { id: { not: excludeEntryId } } : {}),
        OR: [
          { eventType: { in: QUOTABLE_EVENT_TYPES } },
          { source: 'email_inbound' },
        ],
      },
      orderBy: [{ occurredAt: 'desc' }, { id: 'desc' }],
      take: MAX_QUOTED_MESSAGES + 1,
      select: {
        id: true, source: true, bodyHtml: true, bodyText: true, content: true, actorName: true,
        actorEmail: true, occurredAt: true, isPrivate: true, eventType: true, rawPayload: true,
      },
    });
    // `extra`: messages that live outside the thread but belong to the same
    // conversation, e.g. an approval question to the requester and its answer
    // (27 Oct 2026). Callers pass only requester-visible ones.
    const extraRows = (Array.isArray(extra) ? extra : [])
      .filter((r) => r && (r.bodyHtml || r.bodyText) && r.occurredAt)
      .map((r) => ({
        id: null, source: 'approval', content: null, eventType: 'approval_message',
        bodyHtml: r.bodyHtml || null, bodyText: r.bodyText || null, actorName: r.actorName || null,
        actorEmail: r.actorEmail || null, occurredAt: r.occurredAt, isPrivate: false,
        rawPayload: { cc_emails: Array.isArray(r.cc) ? r.cc : [] },
      }));
    // Belt and braces: never trust the query alone with this one.
    let quotable = [...rows, ...extraRows].filter((r) => r.isPrivate === false)
      .sort((a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime());

    // ── Same message twice (TP-1285) ─────────────────────────────────────
    const normText = (value) => String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
    const rowText = (row) => normText(row.bodyText || row.content || stripHtml(row.bodyHtml || ''));
    const authorKey = (name, email) => {
      const bare = String(email || '').match(/[^\s<>"]+@[^\s<>"]+/);
      return { name: normText(name), email: bare ? bare[0].toLowerCase() : '' };
    };
    const sameAuthor = (a, b) => Boolean((a.name && a.name === b.name) || (a.email && a.email === b.email));
    // Only a real paragraph can be a repeat: two separate "Thank you" lines are
    // two messages. Equal text is a repeat whoever sent it; one text CONTAINING
    // the other is a repeat only from the same author — a greeting line or a
    // signature wrapped round the same question.
    const REPEAT_MIN_CHARS = 40;
    const saysTheSame = (aText, aAuthor, bText, bAuthor) => {
      const [shorter, longer] = aText.length <= bText.length ? [aText, bText] : [bText, aText];
      if (shorter.length < REPEAT_MIN_CHARS) return false;
      if (shorter === longer) return true;
      return sameAuthor(aAuthor, bAuthor) && longer.includes(shorter);
    };
    const kept = [];
    const seen = reply?.text
      ? [{ text: normText(reply.text), author: authorKey(reply.authorName, reply.authorEmail) }]
      : [];
    for (const row of quotable) {
      const text = rowText(row);
      const author = authorKey(row.actorName, row.actorEmail);
      if (seen.some((prior) => saysTheSame(text, author, prior.text, prior.author))) continue;
      seen.push({ text, author });
      kept.push(row);
    }
    quotable = kept;

    // ── The original request ─────────────────────────────────────────────
    // Looked up for every reply now, not only when nothing else is quotable —
    // except on a mail-born ticket, whose first entry IS the description.
    let opensWithIt = quotable.some((r) => r.eventType === 'original_email');
    if (!opensWithIt && quotable.length > 0) {
      try {
        opensWithIt = (await prisma.ticketThreadEntry.count({
          where: { ticketId, isPrivate: false, eventType: 'original_email' },
        })) > 0;
      } catch (err) {
        logger.debug(`original_email check skipped for ticket ${ticketId}: ${err.message}`);
      }
    }
    let originalRequest = null;
    // Quoted dates are read by a person in the workspace's timezone. The server
    // runs in UTC, so TP-1285's "2:38 p.m." was really 7:38 a.m. in Vancouver.
    let quoteTimeZone = null;
    let ticketCc = [];
    let quoteWorkspaceId = null;
    try {
      const ticket = await prisma.ticket.findUnique({
        where: { id: ticketId },
        select: {
          description: true, descriptionText: true, createdAt: true, ccEmails: true, workspaceId: true,
          requester: { select: { name: true, email: true } },
          workspace: { select: { defaultTimezone: true } },
        },
      });
      quoteTimeZone = ticket?.workspace?.defaultTimezone || null;
      ticketCc = Array.isArray(ticket?.ccEmails) ? ticket.ccEmails : [];
      quoteWorkspaceId = ticket?.workspaceId || null;
      if (!opensWithIt && ticket && (ticket.description || ticket.descriptionText)) {
        originalRequest = {
          bodyHtml: ticket.description || null,
          bodyText: ticket.descriptionText || null,
          content: null,
          actorName: ticket.requester?.name || null,
          actorEmail: ticket.requester?.email || null,
          occurredAt: ticket.createdAt,
          isPrivate: false,
          eventType: 'original_request',
          rawPayload: { cc_emails: ticketCc },
        };
      }
    } catch (err) {
      logger.debug(`Description quote lookup skipped for ticket ${ticketId}: ${err.message}`);
    }

    // ── Who else was on it (Vahid, 18 Sep 2026) ──────────────────────────
    // A "Cc:" line under each quoted header, like a mail client's reply header.
    // People only: the sender, our own mailboxes (and their +tags) and the
    // FreshService relay address are plumbing, not recipients. Names come from
    // one lookup; every failure here costs the Cc line, never the quote.
    const bareAddress = (value) => {
      const m = String(value || '').match(/[^\s<>"',;]+@[^\s<>"',;]+/);
      return m ? m[0].toLowerCase() : '';
    };
    const MAX_CC_SHOWN = 8;
    let ownMailboxes = [];
    const ccNames = new Map();
    const ccOf = (row) => (Array.isArray(row?.rawPayload?.cc_emails) ? row.rawPayload.cc_emails : []);
    try {
      const wanted = new Set();
      for (const row of [...quotable, ...(originalRequest ? [originalRequest] : [])]) {
        for (const raw of ccOf(row)) { const a = bareAddress(raw); if (a) wanted.add(a); }
      }
      if (wanted.size > 0) {
        if (quoteWorkspaceId && prisma.mailboxConnection?.findMany) {
          const boxes = await prisma.mailboxConnection.findMany({ where: { workspaceId: quoteWorkspaceId }, select: { address: true } });
          ownMailboxes = boxes.map((b) => String(b.address || '').trim().toLowerCase()).filter(Boolean);
        }
        if (prisma.requester?.findMany) {
          const people = await prisma.requester.findMany({ where: { email: { in: [...wanted] } }, select: { name: true, email: true } });
          for (const person of people) {
            const key = String(person.email || '').toLowerCase();
            if (key && person.name && !ccNames.has(key)) ccNames.set(key, person.name);
          }
        }
      }
    } catch (err) {
      logger.debug(`Cc lookup skipped for ticket ${ticketId}: ${err.message}`);
    }
    const isPlumbing = (address) => {
      if (/@[^@]*\bfreshservice\.com$/i.test(address) || address.startsWith('ticketpulse@')) return true;
      return ownMailboxes.some((box) => {
        if (address === box) return true;
        const [local, domain] = box.split('@');
        return address.startsWith(`${local}+`) && address.endsWith(`@${domain}`);
      });
    };
    const ccPeople = (row) => {
      const sender = bareAddress(row.actorEmail);
      const seenCc = new Set();
      const people = [];
      for (const raw of ccOf(row)) {
        const address = bareAddress(raw);
        if (!address || address === sender || seenCc.has(address) || isPlumbing(address)) continue;
        seenCc.add(address);
        // "Name <addr>" in the stored value wins over the directory lookup.
        const inline = String(raw).match(/^\s*"?([^"<]+?)"?\s*<[^>]+>\s*$/);
        people.push({ name: (inline && inline[1].trim()) || ccNames.get(address) || null, email: address });
      }
      const shown = people.slice(0, MAX_CC_SHOWN);
      if (people.length > MAX_CC_SHOWN) shown.more = people.length - MAX_CC_SHOWN;
      return shown;
    };
    if (originalRequest) {
      // …and never when a quoted message (or the reply itself) already says it.
      const descText = rowText(originalRequest);
      const descAuthor = authorKey(originalRequest.actorName, originalRequest.actorEmail);
      if (seen.some((prior) => saysTheSame(descText, descAuthor, prior.text, prior.author))) originalRequest = null;
    }
    // QA 09-15 #7 (TP-1506): a ticket born from Power Apps / the API / the
    // create form has no inbound e-mail, so the requester got the agent's one
    // line with no context. Quote the ticket's own description as the original
    // request instead — same sanitiser, same caps, attributed to the requester.
    if (quotable.length === 0 && !originalRequest) return null;

    const truncated = quotable.length > MAX_QUOTED_MESSAGES;
    const messages = quotable.slice(0, MAX_QUOTED_MESSAGES);

    // ── Our own replies, signed as they were sent (Vahid, 23 Oct 2026) ───
    // The signature joins the outgoing mail only; the entry keeps the agent's
    // words and, since 4.2.70, the signature that was added (sentSignature).
    // Quoting the body alone made a signed reply look unsigned. Replies from
    // before 4.2.70 get the agent's signature as it is today. A later reply
    // without one was sent unsigned on purpose (an Auto-help answer carries its own).
    const SENT_SIGNATURE_SINCE = new Date('2026-10-14T02:00:00Z').getTime();
    const currentSignatures = new Map();
    const signatureFor = async (row) => {
      const stored = row?.rawPayload?.sentSignature;
      if (stored && (stored.html || stored.text)) return stored;
      if (row.source !== 'ticketpulse_user' || row.eventType !== 'reply' || !row.actorEmail || !quoteWorkspaceId) return null;
      if (!row.occurredAt || new Date(row.occurredAt).getTime() >= SENT_SIGNATURE_SINCE) return null;
      const key = String(row.actorEmail).toLowerCase();
      if (!currentSignatures.has(key)) {
        const now = await getEnabledSignatureForSend(quoteWorkspaceId, key).catch(() => null);
        currentSignatures.set(key, now ? signatureAsSent(now) : null);
      }
      return currentSignatures.get(key);
    };

    const blocks = [];
    const textBlocks = [];
    let used = 0;
    // `capped:false` is the original request: it sits below the omitted-messages
    // marker and is never itself crowded out by the total cap.
    const renderRow = async (row, { capped = true } = {}) => {
      // FR 09-11 #3 (review): the same double-spacing the conversation had.
      // Forwarded originals arrive text-only with a blank line after every
      // line; one <br/> per newline reproduced each blank line in the email
      // the requester receives. textToHtml treats a blank line as a paragraph
      // and a single newline as a line break — mail-client behaviour.
      // Answers the requester typed inline in our earlier mail (4.4.03) are kept
      // beside the entry, its body being only their top text. They belong to this
      // message, so they are quoted under it in the "Answered inline" form the
      // FreshService copy uses, escaped (22 Nov 2026). '' when there are none.
      const answersHtml = inlineAnswersHtml(row.rawPayload?.inlineAnswers);
      const answersText = answersHtml ? inlineAnswersText(row.rawPayload?.inlineAnswers) : '';
      // Ingest stores an HTML mail's body_text as "top text\n\nAnswered inline…": that
      // tail comes off before the pairs are added once, so they never show twice.
      const withoutAnswers = (value) => {
        const t = String(value || '').trim();
        return answersText && t.endsWith(answersText) ? t.slice(0, t.length - answersText.length).trim() : t;
      };
      const textBody = answersText ? (withoutAnswers(row.bodyText) || withoutAnswers(row.content)) : (row.bodyText || row.content);
      let rawHtml = row.bodyHtml
        || (textBody ? textToHtml(textBody) : '');
      if (!rawHtml.trim() && !answersHtml) return true;
      // Each message is quoted on its own, so the copy of the thread its mail client
      // added is cut here too: a reply stored before the stripper knew its client's
      // format would otherwise bring the earlier messages a second time.
      if (row.source === 'email_inbound' && row.bodyHtml) rawHtml = stripQuotedHtml(rawHtml);
      const bodyOnlyHtml = rawHtml;
      if (answersHtml) rawHtml = `${rawHtml}${answersHtml}`;
      const signature = await signatureFor(row);
      if (signature) {
        rawHtml = `${closeLastParagraphTight(trimTrailingBlankHtml(rawHtml.trim()))}<br>${signature.html || textToHtml(signature.text)}`;
      }
      // A picture written in as data (a signature logo, ~50 KB of text) is set aside
      // while the message is measured and cut: the 20 KB cut used to land inside it,
      // so the logo came out broken and the rest of the signature was lost
      // (Vahid, 31 Oct 2026). The transport sends it as a cid attachment. A cut never
      // ends inside a tag either.
      const dataPictures = [];
      let quotedHtml = sanitizeHtml(rawHtml, EMAIL_SANITIZE_OPTIONS).trim()
        .replace(/(["'])data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=\s]+\1/gi, (match) => {
          dataPictures.push(match);
          return `"tp-data-picture-${dataPictures.length - 1}"`;
        });
      if (quotedHtml.length > QUOTE_CAP) {
        let cut = quotedHtml.slice(0, QUOTE_CAP);
        if (cut.lastIndexOf('<') > cut.lastIndexOf('>')) cut = cut.slice(0, cut.lastIndexOf('<'));
        quotedHtml = `${cut}<p>[…]</p>`;
      }
      if (capped && used + quotedHtml.length > TOTAL_CAP) { blocks.push(OMITTED_MARKER_HTML); textBlocks.push(OMITTED_MARKER_TEXT); return false; }
      used += quotedHtml.length;
      if (dataPictures.length) quotedHtml = quotedHtml.replace(/"tp-data-picture-(\d+)"/g, (match, i) => dataPictures[Number(i)] ?? match);

      const who = escapeHtml(row.actorName || row.actorEmail || 'the requester');
      const when = row.occurredAt
        ? formatQuoteDate(row.occurredAt, quoteTimeZone)
        : '';
      const header = when ? `On ${when}, ${who} wrote:` : `${who} wrote:`;
      const bareEmail = String(row.actorEmail || '').match(/[^\s<>"]+@[^\s<>"]+/);
      const cc = ccPeople(row);
      // Pictures the message names ("[Image: …]") travel inside the e-mail.
      const isDescription = row.eventType === 'original_request';
      const plainSource = quotedHtml;
      quotedHtml = await inlinePictures(quotedHtml, {
        budget, ticketId, entryId: isDescription ? null : (row.id ?? null), at: row.occurredAt, maxWidth: 480,
        // The size each picture was drawn at in the mail (13 Dec 2026); none on older entries.
        sizes: row.rawPayload?.inlineSizes || null,
      });
      const headerHtml = messageHeaderHtml({
        tag: isDescription ? 'Original request' : null,
        name: row.actorName || null,
        email: bareEmail ? bareEmail[0] : null,
        when: row.occurredAt ? formatQuoteDateShort(row.occurredAt, quoteTimeZone) : '',
        cc,
        faceCid: bareEmail ? await faceFor(budget, bareEmail[0]) : null,
      });
      blocks.push(
        `<div class="tp-quoted" style="margin:0;">${headerHtml}`
        + `<blockquote style="margin:0;padding:2px 0 2px 16px;border-left:3px solid #c7d2fe;color:#374151;">${quotedHtml}</blockquote></div>`,
      );
      const plain = (answersText
        ? [String(textBody || stripHtml(bodyOnlyHtml) || '').trim(), answersText].filter(Boolean).join('\n\n')
        : (row.bodyText || row.content || stripHtml(plainSource) || '').trim()
      ).slice(0, QUOTE_CAP);
      const ccText = cc.length
        ? `> Cc: ${cc.map((person) => (person.name ? `${person.name} <${person.email}>` : person.email)).join('; ')}${cc.more ? ` and ${cc.more} more` : ''}\n>\n`
        : '';
      textBlocks.push(`${decodeEntities(header)}\n${ccText}`
        + plain.split(/\r?\n/).map((line) => `> ${line}`).join('\n'));
      return true;
    };
    for (const row of messages) {
      if (!(await renderRow(row))) break;
    }
    if (truncated && blocks.length > 0 && blocks[blocks.length - 1] !== OMITTED_MARKER_HTML) {
      blocks.push(OMITTED_MARKER_HTML);
      textBlocks.push(OMITTED_MARKER_TEXT);
    }
    if (originalRequest) await renderRow(originalRequest, { capped: false });
    if (blocks.length === 0) return null;

    // gmail_quote gives Gmail its best chance of collapsing the history behind
    // "…" (and replyQuoteStripper cuts a requester's reply there); Outlook
    // shows it inline, which is the expected email convention.
    const count = blocks.filter((b) => b !== OMITTED_MARKER_HTML).length;
    const heading = `<div style="font-family:${FONT};font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:#1d4ed8;margin:0 0 14px;">`
      + `Earlier in this conversation${count > 1 ? ` &middot; ${count} messages` : ''}</div>`;
    const between = '<hr style="border:none;border-top:1px dashed #d0d5dd;margin:20px 0;" />';
    const html = '<hr style="border:none;border-top:1px solid #d0d5dd;margin:28px 0 22px;" />'
      + `<div class="gmail_quote">${heading}${blocks.join(between)}</div>`;
    const text = plainTextPictures(`\n\n${textBlocks.join('\n\n')}`);
    return { html, text };
  }

  /**
   * `direct` (QA 11-24 #7/#8): a reply to someone who is not the requester —
   * { to, subject, inReplyTo, quoteOf }. The To is that person, the subject is
   * the caller's, In-Reply-To is their message and the quote is their message
   * alone; the requester's conversation is never quoted to them. Same lanes,
   * same files, same delivery record (notificationType
   * 'native_reply_to_participant').
   */
  async _emailRequesterReply(ticket, entry, { cc = [], attachments = [], signature = null, subject: subjectOverride = null, direct = null } = {}) {
    const ref = ticketDisplayRef(ticket);
    // Simorgh A4: the requester is an unattended automation mailbox — the
    // reply stays on the ticket (where the system reads it). ContinuIT office
    // requesters (8 Oct 2026): when the ticket has Cc'd people, they ARE the
    // audience — the first becomes the To, the rest stay on Cc. With no Cc,
    // nothing is sent (Simorgh, Sentinel). A direct reply is not to the
    // requester: its addressee stands in the requester's place for this mail
    // only (never unattended), so none of that applies.
    if (direct) ticket = { ...ticket, requester: { ...(ticket.requester || {}), email: String(direct.to || '').trim(), unattended: false } };
    const unattended = ticket.requester?.unattended === true;
    const ccPeople = (Array.isArray(cc) ? cc : []).map((a) => String(a || '').trim()).filter(Boolean);
    if (unattended && ccPeople.length === 0) {
      logger.info(`Reply to ${ref} not emailed: requester ${ticket.requester.email} is unattended and nobody is Cc'd`);
      return { sent: false, skipped: 'unattended_requester' };
    }
    const toAddress = unattended ? ccPeople[0] : String(ticket.requester.email || '').trim();
    if (unattended) logger.info(`Reply to ${ref}: requester ${ticket.requester.email} is unattended — sent to the Cc list (${ccPeople.length})`);
    const notificationType = direct ? 'native_reply_to_participant' : 'native_reply_to_requester';
    // Agent-edited subject (Phase SN4) or the default — either way the
    // `[TP-n]` token stays on: it is the inbound threading signal.
    const subject = direct?.subject || effectiveReplySubject(ticket, subjectOverride, await refPositionFor(ticket.workspaceId));
    // The acting agent's signature (Phase D) joins the OUTBOUND email only —
    // entry.bodyHtml (the stored thread entry) intentionally stays clean.
    let html = entry.bodyHtml || textToReplyHtml(entry.bodyText);
    let text = entry.bodyText || stripHtml(entry.bodyHtml) || '';
    // A picture pasted into the reply shows in place (23 Oct 2026), not as "[Image: …]"
    // with the file attached below. One budget covers it and the quoted history.
    // QA 12-14 review: outside mail never takes a picture from an internal note, and
    // the reply's own text uses only its own files (no same-name guess on the ticket).
    const budget = createInlineBudget({ publicOnly: true });
    try {
      html = await inlinePictures(html, { budget, ticketId: ticket.id, entryId: entry.id, at: entry.occurredAt, own: attachments, ownOnly: true, maxWidth: 600 });
    } catch (err) {
      logger.debug(`Reply pictures skipped for ticket ${ticket.id}: ${err.message}`);
    }
    if (signature) ({ html, text } = appendSignatureToEmail({ html, text }, signature));
    // Phase RL (RL-8): quote the last inbound message under the reply so the
    // requester sees what is being answered (Outlook shows a bare reply with
    // a rewritten `[TP-n]` subject as a new, unrelated conversation). Both
    // lanes — the Graph createReply draft's own quote is overwritten by our
    // PATCH, so this is the only quote either lane carries.
    try {
      let zone = ticket.workspace?.defaultTimezone || null;
      if (direct && !zone) {
        try {
          zone = (await prisma.workspace.findUnique({ where: { id: ticket.workspaceId }, select: { defaultTimezone: true } }))?.defaultTimezone || null;
        } catch { /* the quote's date falls back below */ }
      }
      const quote = direct
        ? participantQuote(direct.quoteOf, zone || 'America/Vancouver')
        : await this._lastInboundQuote(ticket.id, entry.id, {
          reply: { text: entry.bodyText || stripHtml(entry.bodyHtml || ''), authorName: entry.actorName, authorEmail: entry.actorEmail },
          budget,
        });
      if (quote) {
        html = `${html}${quote.html}`;
        text = `${text}${quote.text}`;
      }
    } catch (err) {
      logger.debug(`Reply quote skipped for ticket ${ticket.id}: ${err.message}`);
    }
    // The plain-text part never shows an internal picture file name (13 Dec 2026).
    text = plainTextPictures(text);
    const dedupeKey = `native-reply:${entry.id}`;
    // Sender display name (Phase SN1, QA 08-28 #2): the replying agent's own
    // name — "Susan Xu <ticketpulse@…>", matching FreshService — unless the
    // workspace toggle is off, then the workspace identity (Phase EB).
    // Guaranteed on the SendGrid/SMTP path, best-effort on Graph (Exchange
    // rewrites to the mailbox name). Reply-To stays unset on both paths.
    const fromName = await resolveReplyFromName(ticket.workspaceId, entry.actorName);
    // Cc for the wire (Phase CC, QA 08-26 #1): the requester is already the
    // To — SendGrid rejects an address that appears in both to and cc, and
    // Graph would deliver twice. Case-insensitive, order preserved.
    // 28 Nov 2026: never a copy to one of our own team mailboxes (an agent who
    // Cc's the mailbox): it would land in that mailbox From the mailbox, a
    // self-addressed copy intake would have to prove ours. Off the Cc only; the To
    // is the requester's and stays as it is.
    let ccForSend = ccPeople.filter((address) => address.toLowerCase() !== toAddress.toLowerCase());
    try {
      const { mailboxOwnSet, withoutAddresses } = await import('./transactionalEmailService.js');
      const ownBoxes = await mailboxOwnSet(null, null, { allConnected: true });
      const kept = withoutAddresses(ccForSend, ownBoxes);
      if (kept.length !== ccForSend.length) logger.info(`Reply on ticket ${ticket.id}: ${ccForSend.length - kept.length} team mailbox address(es) taken off the Cc`);
      ccForSend = kept;
    } catch (err) {
      logger.debug(`Own-mailbox Cc check skipped for ticket ${ticket.id}: ${err.message}`);
    }
    // Graph simple attach tops out at ~3 MB per file; bigger ones stay
    // download-only in Ticket Pulse (the thread still lists them). The same
    // per-file cap applies on the SendGrid/SMTP path (30 MB message total).
    // A file of this reply shown in the body goes once, inline (contentId); the
    // pictures and photos of the quoted history follow it. One shown as a smaller
    // copy is that copy only, never also attached below (QA 12-14 #1).
    const mailableAttachments = attachments
      .filter((a) => !ownFilePart(budget, a.attachment?.id).skip)
      .filter((a) => a.buffer && a.buffer.length <= 3 * 1024 * 1024)
      .map((a) => {
        const { contentId } = ownFilePart(budget, a.attachment?.id);
        return {
          name: a.attachment.fileName,
          contentType: a.attachment.contentType,
          contentBytes: a.buffer.toString('base64'),
          ...(contentId ? { contentId } : {}),
        };
      })
      .concat(inlineAttachments(budget));

    // Threading anchors (Mega 08-31 Phase MB-1b): In-Reply-To = the newest
    // stored Message-ID on this ticket (the requester's last inbound mail or
    // our last send), References = the last <=10 oldest->newest. Both lanes.
    // A direct reply answers one message: In-Reply-To is that message.
    const ticketThreading = await threadingHeadersForTicket(ticket.id);
    const threading = direct?.inReplyTo
      ? {
        inReplyTo: direct.inReplyTo,
        references: [...new Set([...(ticketThreading?.references || []).filter((id) => id !== direct.inReplyTo), direct.inReplyTo])].slice(-10),
      }
      : ticketThreading;

    // Graph path: send from the workspace's connected mailbox when available
    // (centralized picker, MB-1g: primary first, then oldest).
    let replyTo = null;
    try {
      // QA 11-16 #6: the mailbox of the ticket's team (an AR ticket answers from artickets@).
      const connection = await pickOutboundMailboxForTicket(ticket);
      if (connection) {
        const { default: graphMailClient } = await import('../integrations/graphMailClient.js');
        if (graphMailClient.isConfigured()) {
          // Plus-address reply token (MB-1c): `patickets+tp1234@...` — a reply
          // to this mail lands in the monitored mailbox with the ticket
          // number in the envelope (ingest rung 1.5). Graph lane only: the
          // SendGrid sender is not a mailbox we read.
          // A send-only mailbox is not read: the token rides the mailbox that reads replies, or none (22 Nov 2026).
          const readsReplies = connection.mode === 'send' ? await pickIngestMailboxForTicket(ticket).catch(() => null) : connection;
          replyTo = readsReplies?.address ? plusAddressReplyTo(readsReplies.address, ticket) : null;
          const sent = await graphMailClient.sendMailAsMailbox(connection.address, {
            to: [toAddress],
            cc: ccForSend,
            subject,
            html,
            attachments: mailableAttachments,
            fromName,
            replyTo,
            inReplyTo: threading.inReplyTo,
            references: threading.references,
          });
          if (sent?.internetMessageId) await storeEntryMessageId(entry.id, sent.internetMessageId);
          await prisma.notificationDelivery.create({
            data: {
              workspaceId: ticket.workspaceId,
              ticketId: ticket.id,
              channel: 'email',
              status: 'sent',
              eventType: 'ticket.reply_posted',
              notificationType,
              recipient: toAddress,
              toRecipients: [toAddress],
              ccRecipients: ccForSend,
              subject,
              htmlBody: html.slice(0, 20000),
              textBody: text.slice(0, 20000),
              fromAddress: connection.address,
              provider: 'msgraph',
              providerMessageId: sent?.internetMessageId || null,
              messageId: sent?.internetMessageId || null,
              dedupeKey,
              sentAt: new Date(),
            },
          }).catch((err) => logger.warn(`Reply delivery audit write failed (non-fatal): ${err.message}`));
          return { sent: true, to: toAddress, via: 'msgraph', from: connection.address };
        }
      }
    } catch (err) {
      logger.warn(`Graph reply send failed for ticket ${ticket.id}, falling back to SendGrid: ${err.message}`);
    }

    try {
      // SendGrid/SMTP fallback carries the SAME cc + attachments as Graph —
      // before Phase CC this branch dropped both while the thread entry
      // echoed "+1 Cc", so replies LOOKED sent to the cc'd colleague.
      // MB-1h: SendGrid mail carries OUR Message-ID (`<tp-<id>-...@<from
      // domain>>`), stored on the entry exactly like Graph's, so ingest
      // rung 1 matches replies to SendGrid-sent mail too. Reply-To points
      // at the workspace's INGEST mailbox (if one is connected) so the
      // reply loop survives a Graph outage; null when none / FS-born.
      const ingestMailbox = await pickIngestMailboxForTicket(ticket).catch(() => null);
      const sendgridReplyTo = ingestMailbox ? plusAddressReplyTo(ingestMailbox.address, ticket) : null;
      const result = await sendgridNotificationService.sendEmail({
        to: [toAddress],
        cc: ccForSend,
        // FR 09-11 #5: leave from the workspace's own mailbox address, not the
        // global sender — replies are read there, so the From should say so.
        from: ingestMailbox?.address || null,
        replyTo: sendgridReplyTo,
        subject,
        html,
        text: `${text}\n\n— ${entry.actorName || 'Ticket Pulse'} · ${ref}`,
        fromName,
        attachments: mailableAttachments,
        context: 'native_reply',
        workspaceId: ticket.workspaceId,
        ticketIdForMessageId: ticket.id,
        inReplyTo: threading.inReplyTo,
        references: threading.references,
      });
      if (result?.messageId) await storeEntryMessageId(entry.id, result.messageId);
      // The team's front-door mailbox keeps a record of what was sent in its name (12 Oct 2026):
      // SendGrid leaves nothing in Sent Items. Fire and forget; a failed copy never fails the reply.
      if (ingestMailbox?.intakeProfile === 'helpdesk') {
        import('../integrations/graphMailClient.js').then(({ default: graphMail }) => (graphMail.isConfigured()
          ? graphMail.saveSentCopy(ingestMailbox.address, {
            subject, html, to: [toAddress], cc: ccForSend, replyTo: sendgridReplyTo, internetMessageId: result?.messageId || null,
          })
          : null)).catch(() => {});
      }
      await prisma.notificationDelivery.create({
        data: {
          workspaceId: ticket.workspaceId,
          ticketId: ticket.id,
          channel: 'email',
          status: 'sent',
          eventType: 'ticket.reply_posted',
          notificationType,
          recipient: toAddress,
          toRecipients: [toAddress],
          ccRecipients: ccForSend,
          subject,
          htmlBody: html.slice(0, 20000),
          textBody: text.slice(0, 20000),
          provider: result?.provider || 'sendgrid',
          providerMessageId: result?.providerMessageId || null,
          messageId: result?.messageId || null,
          dedupeKey,
          sentAt: new Date(),
        },
      }).catch((err) => logger.warn(`Reply delivery audit write failed (non-fatal): ${err.message}`));
      return { sent: true, to: toAddress };
    } catch (err) {
      logger.warn(`Requester reply email failed for ticket ${ticket.id} (non-fatal): ${err.message}`);
      await prisma.notificationDelivery.create({
        data: {
          workspaceId: ticket.workspaceId,
          ticketId: ticket.id,
          channel: 'email',
          status: 'failed_permanent',
          eventType: 'ticket.reply_posted',
          notificationType,
          recipient: toAddress,
          toRecipients: [toAddress],
          ccRecipients: ccForSend,
          subject,
          error: String(err.message || err).slice(0, 2000),
          dedupeKey,
        },
      }).catch(() => {});
      return { sent: false, error: err.message };
    }
  }
}

const ticketService = new TicketService();

// Standalone custom-field edits (customFieldService.setValues without a
// surrounding PATCH) report through the same fields_updated choke point.
// Registered here — not imported there — so customFieldService stays free of
// the ticketService → lifecycle → engine import chain (and its unit tests
// stay light).
customFieldService.registerFieldsUpdatedEmitter?.((args) => ticketService._emitFieldsUpdated(args));

export default ticketService;
