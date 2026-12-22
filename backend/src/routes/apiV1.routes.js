import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import prisma from '../services/prisma.js';
import ticketService from '../services/ticketService.js';
import technicianRepository from '../services/technicianRepository.js';
import groupRepository from '../services/groupRepository.js';
import { TICKET_SOURCE, TICKET_SOURCE_LABELS, AGENT_SELECTABLE_SOURCES, ticketDisplayRef } from '../utils/ticketOrigin.js';
import { RESOLUTION_REASONS } from '../services/resolutionReasonService.js';
import logger from '../utils/logger.js';
import { publicActivityDetails } from '../services/approvalActivityLog.js';
import {
  API_KEY_SCOPES, generateApiKey, hashApiKey, scopeSatisfies,
} from '../services/apiKeyService.js';
import { requireApiKey, apiRequestContext, clientIp } from '../middleware/apiKeyAuth.js';
import { verifyClientCredentials, issueAccessToken } from '../services/oauthClientService.js';
import rateLimiter from '../services/apiRateLimitService.js';
import { withIdempotency } from '../middleware/apiIdempotency.js';
import { apiProblemHandler, problems, ApiProblem } from '../utils/apiProblem.js';
import { looksLikeRealHtml } from '../utils/htmlContent.js';
import { htmlToText } from '../utils/descriptionRevisions.js';
import { plainTextOut } from '../utils/htmlText.js';
import { resolveCategoryNames } from '../services/categoryNameResolver.js';
import ticketResubmissionService, { normalizeExternalRef } from '../services/ticketResubmissionService.js';
import { buildOpenApiSpec, renderDocsPage } from './apiV1.openapi.js';
import { resolvePublicBaseUrl } from '../utils/publicBaseUrl.js';
import { resolveApiPublicBase } from '../utils/apiPublicBase.js';
import { requesterTitle } from '../utils/requesterTitle.js';
import { isPersonalKeyRequest, personalKeyActor, PERSONAL_KEY_REFUSAL } from '../utils/personalKeyRequest.js';

/**
 * Public integration API (/api/v1) — key-authenticated, workspace-scoped,
 * FreshService-replacement grade. Auth: `Authorization: Bearer tp_live_…`.
 * Errors are RFC 9457 problem+json; every response carries X-Request-Id and
 * X-RateLimit-* headers; writes accept an Idempotency-Key.
 *
 * Re-exports the key helpers so existing importers keep working; the canonical
 * home is services/apiKeyService.js.
 */
export { API_KEY_SCOPES, generateApiKey, hashApiKey };

const router = express.Router();
router.use(apiRequestContext);

const S = requireApiKey;
// A personal key (4.4.05) acts as its person: the same actor the app builds
// when they are signed in, plus `via` (how the action arrived). Integration
// keys and OAuth clients keep their `apikey:` actor, unchanged.
const apiActor = (req) => personalKeyActor(req) || ({
  email: `apikey:${req.apiKey.keyPrefix}`,
  name: req.apiKey.name,
  role: 'api',
  technicianId: null,
  // Simorgh C1: a trusted-intake credential's category/priority/type are final.
  trustedIntake: req.apiKey.trustedIntake === true,
  defaultSource: req.apiKey.defaultSource ?? null,
});

/** Routes a personal key never reaches (ticket creation, monitoring intake). */
function noPersonalKey(what) {
  return (req, _res, next) => {
    if (!isPersonalKeyRequest(req)) return next();
    return next(new ApiProblem({ ...PERSONAL_KEY_REFUSAL, detail: `A personal API key can't ${what}. Do it in the app, or ask the Ticket Pulse team for an integration key.` }));
  };
}

/**
 * Merge / re-parent / add a child: the app refuses these to agents (kind
 * 'agent', tickets.routes.js), so a personal key refuses them for an agent
 * too (403 coordinator_required). Members keep them, as in the app.
 */
function coordinatorOnlyForPersonalKey(what) {
  return (req, _res, next) => {
    if (!isPersonalKeyRequest(req) || personalKeyActor(req)?.kind !== 'agent') return next();
    return next(problems.forbidden(`${what} requires coordinator or admin access, as in the app.`, 'coordinator_required'));
  };
}

/** The person's actor for list reads (AI suggestions hidden as in the app); nothing for other credentials. */
const listOptions = (req) => (isPersonalKeyRequest(req) ? [{ actor: personalKeyActor(req) }] : []);

// Resolve a /tickets/:id path segment to an internal id. A plain positive
// integer is the internal id (unchanged); a visible ref (TP-1048, #233976)
// resolves via the ref resolver → a clean 404 instead of a 500 on a non-numeric
// param (QA 07-21 #7). Cached on the request so repeated reads are free.
async function tid(req) {
  if (req._resolvedTicketId !== undefined) return req._resolvedTicketId;
  const raw = String(req.params.id ?? '');
  let id;
  if (/^\d+$/.test(raw)) {
    id = Number(raw);
  } else {
    const { resolveTicketRefOrThrow } = await import('../services/ticketRefResolver.js');
    id = (await resolveTicketRefOrThrow(raw, req.workspaceId)).id;
  }
  // A ticket in a category this credential may not read answers exactly like
  // a missing one, on every per-ticket route (reads and writes).
  const { exclude } = readScope(req);
  if (exclude.length) {
    const row = await prisma.ticket.findFirst({ where: { id, workspaceId: req.workspaceId }, select: { internalCategoryId: true, internalSubcategoryId: true } });
    if (row && (exclude.includes(row.internalCategoryId) || exclude.includes(row.internalSubcategoryId))) {
      throw problems.notFound(`Ticket ${raw} not found in this workspace`);
    }
  }
  req._resolvedTicketId = id;
  return id;
}

// Read limits on the credential (Simorgh IT read-search, 6 Nov 2026): the
// categories whose tickets it never sees, and whether private notes are in.
// API keys carry neither, so they read as before.
function readScope(req) {
  const raw = Array.isArray(req.apiKey?.readExcludeCategoryIds) ? req.apiKey.readExcludeCategoryIds : [];
  return { exclude: raw.map(Number).filter((n) => Number.isInteger(n) && n > 0), privateNotes: req.apiKey?.readPrivateNotes !== false };
}

const emailList = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean).slice(0, 20);

// A list query with the credential's exclusion applied (whatever the caller
// sent) and requesterEmail / assigneeEmail turned into ids. `empty` = an
// e-mail filter matched nobody, so the answer is no tickets.
async function scopedListQuery(req, query) {
  const q = { ...query };
  delete q.excludeCategoryIds;
  const { exclude } = readScope(req);
  if (exclude.length) q.excludeCategoryIds = exclude;
  const requesterEmails = emailList(q.requesterEmail);
  delete q.requesterEmail;
  if (requesterEmails.length) {
    // Requesters are shared by every workspace (no workspace column).
    const rows = await prisma.requester.findMany({ where: { OR: requesterEmails.map((e) => ({ email: { equals: e, mode: 'insensitive' } })) }, select: { id: true } });
    if (!rows.length) return { q, empty: true };
    q.requesterId = rows.map((r) => r.id).join(',');
  }
  const agentEmails = emailList(q.assigneeEmail || q.assignedTechEmail);
  delete q.assigneeEmail;
  delete q.assignedTechEmail;
  if (agentEmails.length) {
    const rows = await prisma.technician.findMany({ where: { workspaceId: req.workspaceId, OR: agentEmails.map((e) => ({ email: { equals: e, mode: 'insensitive' } })) }, select: { id: true } });
    if (!rows.length) return { q, empty: true };
    q.assignedTechId = rows.map((r) => r.id).join(',');
  }
  return { q, empty: false };
}

// Similar-search hits in an excluded category are dropped after ranking.
async function dropExcludedHits(req, results) {
  const { exclude } = readScope(req);
  if (!exclude.length || !results || typeof results !== 'object') return results;
  const lists = Array.isArray(results) ? [results] : Object.values(results);
  const ids = [...new Set(lists.filter(Array.isArray).flat().map((h) => Number(h?.id)).filter(Number.isInteger))];
  if (!ids.length) return results;
  const hidden = new Set((await prisma.ticket.findMany({
    where: { workspaceId: req.workspaceId, id: { in: ids }, OR: [{ internalCategoryId: { in: exclude } }, { internalSubcategoryId: { in: exclude } }] },
    select: { id: true },
  })).map((r) => r.id));
  if (!hidden.size) return results;
  const keep = (list) => (Array.isArray(list) ? list.filter((h) => !hidden.has(Number(h?.id))) : list);
  if (Array.isArray(results)) return keep(results);
  return Object.fromEntries(Object.entries(results).map(([k, v]) => [k, keep(v)]));
}

function ticketUrl(id) {
  const base = resolvePublicBaseUrl();
  return base ? `${base}/tickets/${id}` : null;
}

/**
 * A ticket named in a request BODY: a numeric id, or any display reference the
 * URL already accepts ("TP-1504", "SR-242218", "#242218"). An integration holds
 * references, not our row ids (Simorgh ask 2).
 */
async function bodyTicketId(req, ...candidates) {
  const raw = candidates.find((value) => value !== undefined && value !== null && String(value).trim() !== '');
  if (raw === undefined) return NaN;
  if (typeof raw === 'number' || /^\d+$/.test(String(raw).trim())) return Number(raw);
  const { resolveTicketRefOrThrow } = await import('../services/ticketRefResolver.js');
  return (await resolveTicketRefOrThrow(String(raw), req.workspaceId)).id;
}

/** "Own tickets only" (Simorgh B6): every ticket the call would CHANGE. */
async function guardStructure(req, ticketIds, action) {
  const { assertClientMayStructure } = await import('../services/ticketStructureGuard.js');
  await assertClientMayStructure(req.apiKey, ticketIds, action);
}

// ---------------------------------------------------------------- shapers

/** "#<old FS number>" for a ticket adopted from FreshService; null otherwise. Exported for tests. */
export function formerRefOf(t) {
  return t?.mirrorState === 'adopted' && t.freshserviceTicketId ? `#${String(t.freshserviceTicketId)}` : null;
}

export function ticketShape(t) {
  return {
    id: t.id,
    ref: t.displayRef,
    // Link for people (Simorgh IT read-search); null when no public app URL is set.
    url: ticketUrl(t.id),
    // Caller's stable per-record key (Phase PA) — the resubmission upsert key.
    externalRef: t.externalRef || null,
    // The same request in other systems. TP-born tickets are mirrored into
    // FreshService, so most carry an entry here and either number resolves on
    // this API — an integrator holding one number can address both systems.
    externalReferences: t.freshserviceTicketId
      ? [{ system: 'FRESHSERVICE', id: String(t.freshserviceTicketId) }]
      : [],
    // FreshService exit (25 Nov 2026): a ticket adopted from FreshService keeps
    // its old number here ("#900001"); null on every other ticket.
    formerRef: formerRefOf(t),
    origin: t.origin,
    subject: t.subject,
    status: t.status,
    priority: t.priority,
    type: t.ticketType || null,
    requester: t.requester ? { id: t.requester.id, name: t.requester.name, email: t.requester.email } : null,
    assignee: t.assignedTech ? { id: t.assignedTech.id, name: t.assignedTech.name, email: t.assignedTech.email || null } : null,
    // Arrival channel code (GET /meta lists the labels) — 105 = Office Check-in.
    source: t.source ?? null,
    group: t.group ? { id: t.group.id, name: t.group.name } : null,
    // Internal (TP-native) group placement — distinct from `group` (the
    // FreshService group). id here matches GET /groups `id` for
    // origin:'local' rows and PATCH's `internalGroupId` (FR 08-07 #2/#4).
    internalGroup: t.internalGroup ? { id: t.internalGroup.id, name: t.internalGroup.name } : null,
    category: t.internalCategory?.name || null,
    subcategory: t.internalSubcategory?.name || null,
    tags: Array.isArray(t.tags) ? t.tags.map((tag) => (typeof tag === 'string' ? tag : tag.name)) : [],
    // Operational review signals (read-only): how many times the ticket
    // bounced back from an assignee, whether the AI flagged its category as a
    // weak fit, and whether it was classified as noise/spam. Surfaced for
    // reporting/audit consumers (e.g. the daily-brief routine).
    rejections: Number(t.rejectionCount) || 0,
    categoryReviewNeeded: t.taxonomyReviewNeeded === true,
    isNoise: t.isNoise === true,
    assignedBy: t.assignedBy || null,
    // Structured intake metadata (FR 08-05 #1) — the workspace's custom-field
    // values keyed by definition key. {} when none are set.
    customFields: t.customFields || {},
    // "Also for" additional requesters (Phase MR7): carbon copies stored on
    // the ticket — every reply to the requester reaches them; requester-facing
    // lifecycle mails do too when the workspace toggle is on.
    ccEmails: Array.isArray(t.ccEmails) ? t.ccEmails : [],
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    resolvedAt: t.resolvedAt || null,
    // Resolution details (Simorgh D3): the security agent reconciles the
    // analyst's reason against its own verdict.
    closedAt: t.closedAt || null,
    firstAssignedAt: t.firstAssignedAt || null,
    resolutionTimeSeconds: t.resolutionTimeSeconds ?? null,
    resolutionReason: t.resolutionReason || null,
    resolutionNote: t.resolutionNote || null,
    resolvedByKind: t.resolvedByKind || null,
    // Auto-help integration W4: the first answer sent by automation (an
    // auto-sent Auto-help answer). Kept apart from the first agent response,
    // which only a person's reply stops. null until then.
    firstAutomatedReplyAt: t.firstAutomatedReplyAt || null,
    // Roll-up (Simorgh B8): every child is done; a person closes the parent.
    readyToCloseAt: t.readyToCloseAt || null,
    // Alert occurrences (Sentinel integration): 0 = not an alert ticket.
    occurrenceCount: t.occurrenceCount ?? 0,
    lastOccurrenceAt: t.lastOccurrenceAt || null,
    lastOccurrenceSummary: t.lastOccurrenceSummary || null,
    // Due date + who set it (ContinuIT B1; their acceptance run 19 Sep found
    // the date was stored but never echoed). 'manual' = a person or a
    // trusted integration; 'sla' = the workspace SLA clock.
    dueBy: t.dueBy || null,
    dueBySetBy: t.dueBySetBy || null,
    // Parked (plans/PARKED_BUILD_PLAN.md): waiting on purpose until a date.
    // FreshService sees these tickets as plain Pending.
    parked: t.parkedUntil ? { kind: t.parkKind || null, until: t.parkedUntil } : null,
  };
}

/**
 * Plain text that says where a picture copied from FreshService was (API Dev, 2 Dec 2026).
 * The stored HTML keeps <img data-tp-picture="<attachment id>"> with no address; text has no
 * picture at all, so readers (people's AI assistants, Simorgh) would never learn a screenshot
 * was there. When the HTML holds such a picture, the text is derived from the HTML with
 * "[Image: <name>]" at each one; otherwise the stored text is returned, as plain text
 * (4.4.81: a stored value that really is markup — checked against `html`, its
 * companion — goes out converted, see plainTextOut).
 */
export function textWithPictures(html, stored) {
  const storedText = plainTextOut(stored, html);
  const source = String(html || '');
  if (!/\sdata-tp-picture\s*=/.test(source)) return storedText;
  const marked = source.replace(/<img\b[^>]*\sdata-tp-picture\s*=\s*["']?(\d+)[^>]*>/gi, (tag, id) => {
    const alt = (tag.match(/\salt\s*=\s*"([^"]*)"/i) || tag.match(/\salt\s*=\s*'([^']*)'/i) || [])[1];
    return `\n[Image: ${String(alt || '').trim() || `picture-${id}.png`}]\n`;
  });
  return htmlToText(marked).replace(/[ \t]*\n[ \t]*/g, '\n').replace(/\n{3,}/g, '\n\n').trim() || storedText;
}

function threadEntryShape(e) {
  return {
    id: e.id,
    type: e.eventType,
    author: e.actorName,
    authorType: e.authorType || null,
    // Stage-as-data (Simorgh A5): which stage of an integration wrote it.
    stage: e.rawPayload?.stage || null,
    agent: e.rawPayload?.agent || null,
    isPrivate: e.isPrivate === true,
    body: textWithPictures(e.bodyHtml, e.bodyText || e.content),
    at: e.occurredAt,
  };
}

function contactShape(r) {
  return {
    id: r.id, name: r.name, email: r.email || null, phone: r.phone || null,
    department: r.department || r.entraDepartment || null, location: r.entraOfficeLocation || null,
    // ContinuIT C3: the title, from FreshService or Entra — whichever is filled.
    jobTitle: requesterTitle(r),
    // Simorgh A4: an unattended mailbox never receives requester-facing mail.
    unattended: r.unattended === true,
  };
}

// ---------------------------------------------- OAuth2 token (client_credentials)
// RFC 6749 shapes (error/error_description). Accepts client_id/secret in the
// form body or via HTTP Basic. Rate-limited per IP to blunt secret guessing.

router.post('/oauth/token', express.urlencoded({ extended: false }), asyncHandler(async (req, res) => {
  const ip = clientIp(req);
  if (ip) {
    const r = await rateLimiter.hit(`oauthtoken:${ip}`, 30);
    if (!r.allowed) {
      return res.status(429).set('Retry-After', String(Math.max(1, r.reset - Math.floor(Date.now() / 1000))))
        .json({ error: 'temporarily_unavailable', error_description: 'Too many token requests' });
    }
  }
  if (req.body?.grant_type !== 'client_credentials') {
    return res.status(400).json({ error: 'unsupported_grant_type', error_description: 'Only client_credentials is supported' });
  }
  let clientId = req.body?.client_id;
  let clientSecret = req.body?.client_secret;
  const authz = req.headers.authorization || '';
  if (authz.startsWith('Basic ')) {
    const [u, p] = Buffer.from(authz.slice(6), 'base64').toString('utf8').split(':');
    clientId = clientId || u; clientSecret = clientSecret || p;
  }
  const client = await verifyClientCredentials(clientId, clientSecret);
  if (!client) return res.status(401).json({ error: 'invalid_client', error_description: 'Invalid client credentials' });
  return res.json(issueAccessToken(client));
}));

// ------------------------------------------------------- discovery: me/meta

router.get('/me', S(), asyncHandler(async (req, res) => {
  const ws = await prisma.workspace.findUnique({ where: { id: req.workspaceId }, select: { id: true, name: true, slug: true } });
  if (isPersonalKeyRequest(req)) {
    // Personal keys (4.4.05): who the key acts as and what it can do right now.
    const p = req.apiKey.personal;
    const { PERSONAL_KEY_RATE_LIMIT } = await import('../services/personalApiKeyService.js');
    res.json({
      success: true,
      data: {
        authType: 'personal_key',
        key: { name: req.apiKey.name, prefix: req.apiKey.keyPrefix, scopes: req.apiKey.scopes, abilities: p.abilities, expiresAt: p.expiresAt },
        actsAs: { name: p.actor.name, email: p.actor.email, technicianId: p.actor.technicianId, role: p.readOnly ? 'readonly' : (p.actor.workspaceRole || 'agent') },
        workspace: ws,
        rateLimit: { perMinute: PERSONAL_KEY_RATE_LIMIT },
      },
    });
    return;
  }
  res.json({
    success: true,
    data: {
      authType: req.apiKey.oauthClientId ? 'oauth' : 'api_key',
      key: { name: req.apiKey.name, prefix: req.apiKey.keyPrefix, mode: req.apiKey.mode, scopes: req.apiKey.scopes },
      workspace: ws,
      rateLimit: { perMinute: Number(process.env.API_V1_RATE_LIMIT_PER_MINUTE || 120) },
    },
  });
}));

// The person's AI assistant loads its own instructions (4.4.05): the same
// Markdown guide the profile page offers, for the key that calls. Read-only.
router.get('/me/guide', S(), asyncHandler(async (req, res) => {
  if (!isPersonalKeyRequest(req)) {
    throw problems.forbidden('The guide is for personal API keys (tpu_…). Integration keys read /api/v1/docs.', 'personal_key_required');
  }
  const p = req.apiKey.personal;
  const { default: personalApiKeyService } = await import('../services/personalApiKeyService.js');
  const data = await personalApiKeyService.buildGuide({
    workspaceId: req.workspaceId,
    access: { email: p.actor.email, technician: { name: p.actor.name }, readOnly: p.readOnly === true },
    key: { name: req.apiKey.name, keyPrefix: req.apiKey.keyPrefix, scopes: p.keyScopes, expiresAt: p.expiresAt },
    // The API host, never PUBLIC_APP_URL: the web host answers /api/v1 with an HTML 404 (4.4.24).
    baseUrl: resolveApiPublicBase(req),
  });
  res.json({ success: true, data });
}));

router.get('/meta', S(), asyncHandler(async (req, res) => {
  const types = await prisma.ticketTypeDefinition.findMany({
    where: { workspaceId: req.workspaceId, isActive: true },
    select: { name: true, description: true, isDefault: true }, orderBy: { name: 'asc' },
  }).catch(() => []);
  // Per-workspace status registry (Phase 8c). `statuses` keeps its original
  // string[] shape (names, display order) for existing consumers;
  // `statusDetails` adds each label's canonical base for automation that
  // needs lifecycle semantics ("is this open-like?").
  const { default: statusService } = await import('../services/statusService.js');
  const statusDefs = await statusService.listStatuses(req.workspaceId);
  res.json({
    success: true,
    data: {
      priorities: [
        { value: 1, label: 'Low' }, { value: 2, label: 'Medium' },
        { value: 3, label: 'High' }, { value: 4, label: 'Urgent' },
      ],
      statuses: statusDefs.map((s) => s.name),
      statusDetails: statusDefs.map((s) => ({ name: s.name, baseStatus: s.baseStatus })),
      ticketTypes: types,
      // Simorgh C4 / B8: the resolution vocabulary and the arrival channels a
      // caller may set, so an integrator reads them instead of hard-coding.
      resolutionReasons: RESOLUTION_REASONS.map((r) => ({ value: r.value, label: r.label })),
      sources: AGENT_SELECTABLE_SOURCES.map((code) => ({ value: code, label: TICKET_SOURCE_LABELS[code] || String(code) })),
    },
  });
}));

// ------------------------------------------------------------------ tickets

router.get('/tickets', S('tickets:read'), asyncHandler(async (req, res) => {
  // Default the public API to cursor (keyset) pagination so `next_cursor` is
  // always present for forward paging; honour an explicit ?page= for offset
  // paging (QA 07-21 #8 — the default response had no cursor to follow).
  const q = { ...req.query };
  // A sort (Simorgh Phase C: sort=occurrences) pages by offset — the cursor
  // walks id order only.
  if (q.page === undefined && q.cursor === undefined && !q.sort) q.useCursor = true;
  if (q.sort && q.cursor === undefined && q.page === undefined) q.page = 1;
  // The reply's pagination block says `limit`; accept it on the request too
  // (Simorgh reconciled at 25/page because only pageSize was honoured).
  if (q.pageSize === undefined && q.limit !== undefined) q.pageSize = q.limit;
  // ContinuIT C2: `ids=1,2,3` (ticket ids or TP-refs, ≤ 200) for a batch
  // read; the service turns it into an id filter.
  if (q.ids !== undefined) q.ids = String(Array.isArray(q.ids) ? q.ids.join(',') : q.ids).split(',').map((s) => s.trim().replace(/^TP-/i, '')).filter((s) => /^\d+$/.test(s)).slice(0, 200).map(Number);
  const scoped = await scopedListQuery(req, q);
  if (scoped.empty) {
    res.json({ success: true, data: { items: [], pagination: q.useCursor ? { next_cursor: null, limit: Number(q.pageSize) || 25, total: 0 } : { page: Number(q.page) || 1, page_size: Number(q.pageSize) || 25, total: 0 } } });
    return;
  }
  const result = await ticketService.listTickets(req.workspaceId, scoped.q, ...listOptions(req));
  const pagination = result.nextCursor !== undefined
    ? { next_cursor: result.nextCursor, limit: result.pageSize, total: result.total }
    : { page: result.page, page_size: result.pageSize, total: result.total };
  if (pagination.next_cursor) {
    // Preserve the active filters on the next-page link — otherwise a client
    // following it gets page 2 of the *unfiltered* list.
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(req.query || {})) {
      if (k !== 'cursor' && k !== 'page' && v !== undefined && v !== null) qs.set(k, String(v));
    }
    qs.set('cursor', pagination.next_cursor);
    res.set('Link', `<${req.baseUrl}/tickets?${qs.toString()}>; rel="next"`);
  }
  res.json({ success: true, data: { items: result.items.map(ticketShape), pagination } });
}));

// Body keys the create endpoint consumes (FR 08-05 #1). Anything else stays
// tolerated-but-dropped — and is now REPORTED back via meta.ignoredFields so
// senders can see what didn't land (extra intake data belongs inside
// `customFields`, where it is stored and auto-provisioned).
const CREATE_BODY_KEYS = new Set([
  'subject', 'description', 'priority', 'requesterEmail', 'requesterName',
  'runAiTriage', 'category', 'subcategory', 'customFields', 'ccEmails',
  'source', 'ticketType', 'type', 'groupId', 'internalGroupId',
  // Resubmission upsert (Mega 08-31 Phase PA): externalRef = the caller's
  // per-RECORD key; reopenOnResubmit/resubmitStrategy tune what happens when
  // it matches an existing ticket.
  'externalRef', 'reopenOnResubmit', 'resubmitStrategy',
  // QA 09-16 #2: a private note riding the same call (resubmission or PATCH).
  'addNote', 'note',
  // ContinuIT B1 (19 Sep 2026): a due date agreed with the requester, and the
  // person the caller already picked. Both trusted-intake only for dueBy.
  'dueBy', 'assignedTechId',
  // ContinuIT B4: the owner by e-mail (their join key) — resolved to
  // assignedTechId by resolveAssigneeEmail before anything else runs.
  'assignedTechEmail',
]);

// `assignedTechEmail` → `assignedTechId` (ContinuIT B4, 19 Sep 2026). E-mail
// is the key a people sync holds; an unknown or inactive address is a 400
// `unknown_agent_email` before any write. An explicit assignedTechId wins.
async function resolveAssigneeEmail(req, body) {
  if (body.assignedTechEmail === undefined) return;
  if (body.assignedTechId !== undefined) { delete body.assignedTechEmail; return; }
  const email = String(body.assignedTechEmail || '').trim().toLowerCase();
  delete body.assignedTechEmail;
  if (!email) { body.assignedTechId = null; return; }
  const tech = await prisma.technician.findFirst({
    where: { workspaceId: req.workspaceId, isActive: true, email: { equals: email, mode: 'insensitive' } },
    select: { id: true },
  });
  if (!tech) throw new ApiProblem({ status: 400, code: 'unknown_agent_email', title: 'Invalid request', detail: `No active agent with e-mail ${email} in this workspace (GET /agents lists them)` });
  body.assignedTechId = tech.id;
}

// Body keys PATCH /tickets/:id consumes (QA 10-06 #5/#6) — anything else is
// reported back in meta.ignoredFields instead of vanishing.
const PATCH_BODY_KEYS = new Set([
  'status', 'resolutionReason', 'resolutionNote', 'assignedTechId', 'assignedTechEmail',
  'subject', 'priority', 'internalCategoryId', 'internalSubcategoryId', 'groupId', 'internalGroupId',
  'ccEmails', 'dueBy', 'category', 'subcategory', 'externalRef', 'customFields', 'addNote', 'note',
  // ContinuIT (8 Oct 2026): re-point a ticket at another requester.
  'requesterEmail', 'requesterId', 'requesterName',
]);

/**
 * QA 10-06 #5/#6: Power Automate sent `bst_number`, `cc_recipients` … as
 * top-level keys next to `status`, and every one of them was dropped without a
 * word. A top-level key that is one of this workspace's custom-field keys is
 * now stored as that custom field (an explicit `customFields` value wins), and
 * `assigneeEmail` is read as `assignedTechEmail`. Returns the keys still not
 * understood, for meta.ignoredFields.
 */
async function liftTopLevelCustomFields(req, body, consumedKeys) {
  // The alias is a convenience, so it never fails the call: an address that
  // is not an active agent here is reported back instead of a 400.
  const aliasIgnored = [];
  if (body.assigneeEmail !== undefined && body.assignedTechEmail === undefined) {
    const email = String(body.assigneeEmail || '').trim();
    const tech = email
      ? await Promise.resolve()
        .then(() => prisma.technician.findFirst({ where: { workspaceId: req.workspaceId, isActive: true, email: { equals: email, mode: 'insensitive' } }, select: { id: true } }))
        .catch(() => null)
      : null;
    if (tech) body.assignedTechEmail = email; else aliasIgnored.push('assigneeEmail');
  }
  delete body.assigneeEmail;
  const extra = Object.keys(body).filter((k) => !consumedKeys.has(k));
  if (extra.length === 0) return aliasIgnored;
  const { default: customFieldService, normalizeFieldKey } = await import('../services/customFieldService.js');
  const defs = await Promise.resolve()
    .then(() => customFieldService.listDefinitions(req.workspaceId))
    .catch(() => []);
  const known = new Set((defs || []).map((d) => d.key));
  const ignored = [...aliasIgnored];
  for (const key of extra) {
    const fieldKey = normalizeFieldKey(key);
    if (!known.has(fieldKey)) { ignored.push(key); continue; }
    if (body.customFields === undefined || body.customFields === null || typeof body.customFields !== 'object') body.customFields = {};
    const explicit = Object.keys(body.customFields).some((k) => normalizeFieldKey(k) === fieldKey);
    if (!explicit) body.customFields[fieldKey] = body[key];
    delete body[key];
  }
  return ignored;
}

/**
 * A due date from the outside is an SLA override, so it is reserved for
 * trusted-intake credentials — the systems that already agreed the date with
 * the requester (ContinuIT: every task carries the date from the meeting).
 * 403 `due_by_requires_trusted_intake` otherwise.
 */
function assertDueByAllowed(req, body) {
  if (body?.dueBy === undefined) return;
  if (req.apiKey?.trustedIntake === true) return;
  throw problems.forbidden('dueBy is accepted from trusted-intake credentials only — ask the Ticket Pulse team to mark this client as trusted intake', 'due_by_requires_trusted_intake');
}

/**
 * A note or reply whose plain-text `body` is really HTML (the Sentinel
 * runbook sent "<p><b>Resolved automatically.</b> …</p>" as `body`, 17 Oct
 * 2026, and TP-10194 showed the tags) is taken as `bodyHtml` — sanitized and
 * stripped to text downstream like any other HTML body. Plain text that only
 * mentions a "<" is left alone: it needs a real formatting tag to switch.
 * 4.4.81: the same when `bodyHtml` is sent too (an assistant sent the same HTML
 * in both fields and the note's stored text kept the tags): the HTML field wins
 * and the text is derived from it downstream.
 */
export function threadBodyFromApi(text, html) {
  if (typeof text === 'string' && looksLikeRealHtml(text)) return { bodyText: null, bodyHtml: html || text };
  return { bodyText: text, bodyHtml: html || null };
}

/**
 * `addNote` (QA 09-16 #2): a private note that rides a ticket write so "the
 * record was resubmitted" is ONE call — reopen + fields + note — instead of
 * PATCH followed by POST /notes. Accepts a plain string or
 * { body, bodyHtml?, stage?, agent? } (the /notes shape). Returns null when
 * nothing was sent; 400 on garbage.
 */
export function normalizeAddNote(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === 'string') {
    const text = raw.trim();
    return text ? { ...threadBodyFromApi(text, null), stage: null, agent: null } : null;
  }
  if (typeof raw !== 'object' || Array.isArray(raw)) throw problems.badRequest('addNote must be a string or an object with a body');
  const text = String(raw.body ?? raw.bodyText ?? '').trim();
  const html = raw.bodyHtml ? String(raw.bodyHtml) : null;
  if (!text && !html) throw problems.badRequest('addNote.body is required');
  return { ...threadBodyFromApi(text || null, html), stage: raw.stage ?? null, agent: raw.agent ?? null };
}

// Resubmission response (Phase PA): 200 + top-level resubmitted:true so Power
// Automate flows can branch on it without digging into meta.
function respondResubmitted(res, result, match, extra) {
  const shaped = ticketShape(result.ticket);
  res.status(200).json({
    success: true,
    resubmitted: true,
    data: shaped,
    meta: {
      resubmitted: true,
      ticketRef: shaped.ref,
      changedFields: result.changedFields,
      reopened: result.reopened === true,
      aiRetriage: result.aiRetriage || { queued: false },
      matchedBy: match.matchedBy,
      ignoredFields: extra.ignoredFields,
      rejectedCustomFields: result.rejectedCustomFields || [],
      provisionedCustomFields: result.provisionedCustomFields || [],
      // QA 09-16 #2: the one note this resubmission wrote (diff table + the
      // caller's addNote text), so the flow can link to it.
      noteId: result.noteId ?? null,
    },
  });
}

// customfields:write is demanded ONLY when the payload actually carries
// custom fields — plain ticket writes keep working with tickets:write alone.
function assertCustomFieldsWriteScope(req) {
  if (!scopeSatisfies(req.apiKey.scopes, 'customfields:write')) {
    throw problems.forbidden(
      "This credential is missing the 'customfields:write' scope (required because the payload contains customFields)",
      'insufficient_scope',
    );
  }
}

router.post('/tickets', S('tickets:write'), noPersonalKey('create tickets'), withIdempotency, asyncHandler(async (req, res) => {
  const body = req.body || {};
  const ignoredFields = await liftTopLevelCustomFields(req, body, CREATE_BODY_KEYS);
  if (body.customFields !== undefined) assertCustomFieldsWriteScope(req);
  await resolveAssigneeEmail(req, body);
  // A RESUBMISSION never touches status, assignee or due date (those belong to
  // the people working the ticket), so on that path they are reported as
  // ignored even though a fresh create accepts them.
  const RESUBMIT_UNTOUCHED = ['assignedTechId', 'dueBy'];
  const resubmitIgnored = [...new Set([...ignoredFields, ...RESUBMIT_UNTOUCHED.filter((k) => body[k] !== undefined)])];
  const ticketType = body.ticketType ?? body.type;
  const actor = apiActor(req);
  assertDueByAllowed(req, body);

  // Resubmission upsert (Mega 08-31 Phase PA, QA #4): a re-POST for a record
  // we already have UPDATES that ticket (200 + resubmitted:true) instead of
  // creating a duplicate. The key is body.externalRef; without one, the
  // workspace's custom-field bridge key (ws5: power_app_record_id) derives
  // it; the deprecated requester+subject heuristic only runs when the
  // workspace flag is on and never on ambiguity.
  const workspaceSettings = await prisma.workspace.findUnique({
    where: { id: req.workspaceId },
    select: { externalRefCustomFieldKey: true, apiResubmissionMatchEnabled: true, apiResubmissionMatchWindowDays: true },
  });
  const match = await ticketResubmissionService.deriveExternalRef(req.workspaceId, body, workspaceSettings || {}, { actor });
  const resubmitCtx = { workspaceId: req.workspaceId, actor, apiKeyName: req.apiKey.name, externalRef: match.ref };
  let priorTicket = null;
  let priorReason = null;
  if (match.ticket) {
    const result = await ticketResubmissionService.applyResubmission(match.ticket, body, { ...resubmitCtx, matchedBy: match.matchedBy });
    if (!result.createNew) {
      logger.info(`API v1: ticket ${result.ticket.displayRef} resubmitted via key "${req.apiKey.name}" (matchedBy=${match.matchedBy}, changed=${result.changedFields.join(',') || 'none'})`);
      return respondResubmitted(res, result, match, { ignoredFields: resubmitIgnored });
    }
    // Closed (or reopenOnResubmit:false): never silently reopen — a NEW
    // ticket is created below and linked related_to the prior one; the
    // externalRef moves to the new ticket so the NEXT resubmission lands there.
    priorTicket = result.priorTicket;
    priorReason = result.reason;
  }

  const createInput = {
    subject: body.subject,
    description: body.description || null,
    priority: body.priority || 2,
    requesterEmail: body.requesterEmail,
    requesterName: body.requesterName || null,
    runAiTriage: body.runAiTriage !== false,
    // Category/subcategory BY NAME (resolved against the workspace taxonomy;
    // unknown names 400 with the allowed values listed).
    ...(body.category !== undefined ? { category: body.category } : {}),
    ...(body.subcategory !== undefined ? { subcategory: body.subcategory } : {}),
    // Arbitrary structured metadata — stored on the ticket; unknown keys
    // auto-provision a definition (source:'api').
    ...(body.customFields !== undefined ? { customFields: body.customFields } : {}),
    ...(body.ccEmails !== undefined ? { ccEmails: body.ccEmails } : {}),
    // Arrival-channel override, validated against the agent-selectable list
    // by the schema. 100 (API) is this route's default — omit it so the
    // default applies rather than tripping the schema's allowlist.
    ...(body.source !== undefined && Number(body.source) !== TICKET_SOURCE.API ? { source: body.source } : {}),
    // `ticketType` (or its read-shape alias `type`) — validated against the
    // workspace type registry; omitted → workspace default.
    ...(ticketType !== undefined && ticketType !== null ? { ticketType } : {}),
    // Group placement (QA 08-06 #1): senders can pin a FreshService group or
    // an internal (TP-native) group; when BOTH are omitted the workspace's
    // default internal group applies automatically.
    ...(body.groupId !== undefined ? { groupId: body.groupId } : {}),
    ...(body.internalGroupId !== undefined ? { internalGroupId: body.internalGroupId } : {}),
    // ContinuIT B1: the agreed due date (trusted intake only, checked above)
    // and, when the caller already knows who owns it, the assignee. An
    // assignee here means "do not run the assignment pipeline".
    ...(body.dueBy !== undefined ? { dueBy: body.dueBy } : {}),
    ...(body.assignedTechId !== undefined && body.assignedTechId !== null ? { assignedTechId: Number(body.assignedTechId) } : {}),
    // externalRef persists on a fresh create (explicit or bridge-derived).
    // When a prior ticket owns it (Closed successor case) it is moved below.
    ...(match.ref && !priorTicket ? { externalRef: match.ref } : {}),
  };
  // enforceRequired (Mega 08-23 Phase TF): the workspace's required-on-create
  // custom fields and required built-ins bind the public API too — a create
  // that omits them 400s with the missing labels listed.
  let ticket;
  try {
    ticket = await ticketService.createTicket(req.workspaceId, createInput, actor, { sourceChannel: TICKET_SOURCE.API, enforceRequired: true, categoryFromCaller: Boolean(body.category) });
  } catch (err) {
    // Concurrent double-POST with the same externalRef: the loser's create
    // hit the unique index (P2002 → external_ref_exists). Re-read the winner
    // and apply the body as a resubmission — one ticket, both callers happy.
    if (err?.code === 'external_ref_exists' && match.ref) {
      const winner = await ticketResubmissionService.findByExternalRef(req.workspaceId, match.ref);
      if (winner) {
        const result = await ticketResubmissionService.applyResubmission(winner, body, { ...resubmitCtx, matchedBy: 'external_ref' });
        if (!result.createNew) return respondResubmitted(res, result, { matchedBy: 'external_ref' }, { ignoredFields: resubmitIgnored });
      }
      throw problems.conflict(err.message);
    }
    throw err;
  }

  if (priorTicket) {
    await ticketResubmissionService.linkSuccessor(ticket.id, req.workspaceId, priorTicket.id, actor);
    if (match.ref) {
      // Move the ref: prior → null, new → ref (partial unique index allows one owner).
      try {
        await prisma.$transaction([
          prisma.ticket.update({ where: { id: priorTicket.id }, data: { externalRef: null } }),
          prisma.ticket.update({ where: { id: ticket.id }, data: { externalRef: match.ref } }),
        ]);
        ticket.externalRef = match.ref;
      } catch (err) {
        logger.warn(`API v1: could not move externalRef "${match.ref}" from ticket ${priorTicket.id} to ${ticket.id}: ${err.message}`);
      }
    }
  }
  logger.info(`API v1: ticket ${ticket.displayRef} created via key "${req.apiKey.name}"${priorTicket ? ` (successor of ticket ${priorTicket.id}: ${priorReason})` : ''}`);
  res.status(201).json({
    success: true,
    data: ticketShape(ticket),
    // Intake transparency (FR 08-05 #1): what didn't land and what got
    // auto-provisioned. rejected entries are {key, reason}.
    meta: {
      resubmitted: false,
      ignoredFields,
      rejectedCustomFields: ticket.customFieldIntake?.rejected || [],
      provisionedCustomFields: ticket.customFieldIntake?.provisioned || [],
      // Heuristic saw >1 plausible ticket → created normally, flagged here
      // (a silent wrong-ticket update is worse than a duplicate).
      ...(match.ambiguous ? { resubmissionAmbiguous: true, resubmissionCandidates: match.candidates } : {}),
      // Closed / reopen-declined prior ticket → this is its linked successor.
      ...(priorTicket ? {
        priorExternalRefTicket: { id: priorTicket.id, ref: ticketDisplayRef(priorTicket), status: priorTicket.status, reason: priorReason },
        linkedToTicket: priorTicket.id,
      } : {}),
    },
  });
}));

// API reads answer from Ticket Pulse's copy (22 Sep 2026). The UI's detail
// load reconciles the ticket with FreshService and refreshes an FS-born thread
// on the interactive lane because a reader is waiting on the page; an
// integration paging through tickets is not — ContinuIT read 234 details in
// 26 s and each one queued three FreshService calls, 300 deep on the shared
// limiter, and the people using the app got 15 s thread timeouts for it. The
// syncs keep this copy fresh; the API does not need to re-ask FreshService.
const API_READ = Object.freeze({ reconcile: false });

router.get('/tickets/:id', S('tickets:read'), asyncHandler(async (req, res) => {
  const ticket = await ticketService.getTicket((await tid(req)), req.workspaceId, API_READ);
  // Where it was merged, its parent, how many children. A merged ticket still
  // answers here — the reference stays resolvable and says where the work went.
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const relations = await Promise.resolve()
    .then(() => ticketLinkService.relationsSummary(ticket.id, req.workspaceId))
    .catch(() => ({ mergedInto: null, parent: null, childCount: 0 }));
  res.json({
    success: true,
    data: {
      ...ticketShape(ticket),
      relations,
      description: textWithPictures(ticket.description, ticket.descriptionText || null),
      conversations: (ticket.thread || []).filter((e) => (e.bodyText || e.content) && e.isPrivate !== true).map(threadEntryShape),
    },
  });
}));

router.patch('/tickets/:id', S('tickets:write'), withIdempotency, asyncHandler(async (req, res) => {
  const id = (await tid(req));
  const body = req.body || {};
  const actor = apiActor(req);
  // Integrations match resubmissions on externalRef, so a personal key can't
  // set it (same reason as POST /tickets/:id/references; second look). Checked
  // before anything is written.
  if (isPersonalKeyRequest(req) && body.externalRef !== undefined) {
    throw new ApiProblem({ ...PERSONAL_KEY_REFUSAL, detail: 'A personal API key can\'t set externalRef: integrations use it to match their tickets. Leave it out.' });
  }
  // A personal key never creates requesters (4.4.05): re-pointing by e-mail or
  // name may make one, so only an existing requesterId is accepted.
  if (isPersonalKeyRequest(req) && (body.requesterEmail !== undefined || body.requesterName !== undefined)) {
    throw new ApiProblem({ ...PERSONAL_KEY_REFUSAL, detail: 'A personal API key can change the requester by requesterId only (an existing person), never by e-mail or name.' });
  }
  const ignoredFields = await liftTopLevelCustomFields(req, body, PATCH_BODY_KEYS);
  if (body.customFields !== undefined) assertCustomFieldsWriteScope(req);
  await resolveAssigneeEmail(req, body);
  // QA 10-06 #6: custom fields, fields and the assignee are written BEFORE the
  // status. A close fires the "resolved or closed" workflows at once, and the
  // BST e-mail used to run before bst_number had landed in the same call.
  if (body.customFields !== undefined) {
    // NO auto-provisioning on PATCH — creation is the intake path that
    // provisions definitions. Unknown keys are a 422 naming every offender
    // (setValues alone would stop at the first one).
    const { default: customFieldService, normalizeFieldKey } = await import('../services/customFieldService.js');
    // Keys are normalised the way create normalises them (camelCase →
    // snake_case): the sandbox acceptance sent `simorghVerdict` on PATCH the
    // way it had on POST and every key came back "unknown".
    const values = Object.fromEntries(Object.entries(body.customFields || {}).map(([k, v]) => [normalizeFieldKey(k), v]));
    const known = new Set((await customFieldService.listDefinitions(req.workspaceId)).map((d) => d.key));
    let unknown = Object.keys(values).filter((k) => !known.has(k));
    if (unknown.length && req.apiKey.trustedIntake === true) {
      // A trusted-intake credential IS an intake path (Simorgh: the tier-2
      // fields exist only once the hunt report lands, minutes after create).
      // Provision the way create does; whatever create would reject stays a 422.
      const provisioned = await customFieldService.setValuesAtCreate(req.workspaceId, values, { autoProvision: true, actor });
      unknown = (provisioned.rejected || []).map((r) => r.key);
      if (!unknown.length) res.set('X-Provisioned-Custom-Fields', (provisioned.provisioned || []).join(','));
    }
    if (unknown.length) {
      throw new ApiProblem({
        status: 422,
        code: 'unknown_custom_fields',
        title: 'Unknown custom fields',
        detail: `Unknown custom field key(s): ${unknown.join(', ')}. Definitions are created in Settings or auto-provisioned at ticket creation — see GET /api/v1/custom-fields for this workspace's fields.`,
        errors: unknown.map((k) => ({ field: `customFields.${k}`, code: 'unknown_field' })),
      });
    }
    await customFieldService.setValues(id, req.workspaceId, values, actor);
  }
  if (body.assignedTechId !== undefined) {
    await ticketService.assignTicket(id, req.workspaceId, body.assignedTechId ? Number(body.assignedTechId) : null, actor);
  }
  // groupId = the freshserviceId of an origin:'freshservice' group;
  // internalGroupId = the id of an origin:'local' group (GET /groups carries
  // both identifiers). updateTicketFields clears whichever one is sent null.
  // ccEmails = the "Also for" additional-requester list (Phase MR7): replaces
  // the whole list (normalized, deduped, ≤10); [] clears it.
  assertDueByAllowed(req, body);
  // dueBy (ContinuIT B1): updateTicketFields stamps dueBySetBy='manual'.
  const fieldKeys = ['subject', 'priority', 'internalCategoryId', 'internalSubcategoryId', 'groupId', 'internalGroupId', 'ccEmails', 'dueBy', 'requesterEmail', 'requesterId', 'requesterName'];
  const fields = Object.fromEntries(fieldKeys.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));
  // Category/subcategory BY NAME (FR 08-05 #1) — explicit IDs win when both
  // spellings are sent; `category: null` clears the pair.
  if ((body.category !== undefined || body.subcategory !== undefined) && body.internalCategoryId === undefined) {
    const resolved = await resolveCategoryNames(req.workspaceId, body.category, body.subcategory);
    fields.internalCategoryId = resolved.categoryId;
    fields.internalSubcategoryId = resolved.subcategoryId;
  }
  if (Object.keys(fields).length) await ticketService.updateTicketFields(id, req.workspaceId, fields, actor);
  // externalRef is SET-ONCE (Phase PA): attach a per-record key to a ticket
  // that was created without one; a different existing ref is never
  // overwritten (409 external_ref_immutable) and a ref another ticket owns is
  // refused (409 external_ref_taken). Re-sending the same value is a no-op.
  if (body.externalRef !== undefined) {
    const next = normalizeExternalRef(body.externalRef);
    if (!next) throw problems.badRequest('externalRef must be a non-empty string of at most 200 characters');
    const current = await prisma.ticket.findFirst({ where: { id, workspaceId: req.workspaceId }, select: { id: true, externalRef: true } });
    if (!current) throw problems.notFound(`Ticket ${id} not found in this workspace`);
    if (current.externalRef && current.externalRef !== next) {
      throw new ApiProblem({
        status: 409, code: 'external_ref_immutable', title: 'externalRef already set',
        detail: `This ticket already carries externalRef "${current.externalRef}"; an externalRef is set once and never overwritten.`,
      });
    }
    if (!current.externalRef) {
      const taken = await prisma.ticket.findFirst({ where: { workspaceId: req.workspaceId, externalRef: next, NOT: { id } }, select: { id: true } });
      if (taken) {
        throw new ApiProblem({
          status: 409, code: 'external_ref_taken', title: 'externalRef in use',
          detail: `externalRef "${next}" already identifies ticket ${taken.id} in this workspace.`,
        });
      }
      await prisma.ticket.update({ where: { id }, data: { externalRef: next } });
      await ticketService._audit(id, 'fields_updated', actor, { changes: { externalRef: { from: null, to: next } } });
    }
  }
  if (body.status !== undefined) {
    // Simorgh C4/D3: a reason (+ note) may ride with a resolving status change.
    const resolution = { resolutionReason: body.resolutionReason ?? null, resolutionNote: body.resolutionNote ?? null };
    const { default: fsBornStatusService } = await import('../services/fsBornStatusService.js');
    if (await fsBornStatusService.isFreshServiceBorn(id, req.workspaceId)) {
      // FreshService-born (23 Sep 2026): written to FreshService first, per-client opt-in.
      if (req.apiKey.fsStatusWrite !== true && isPersonalKeyRequest(req)) {
        throw problems.forbidden('This ticket belongs to FreshService, so its status is changed in FreshService, not through your API key.', 'fs_status_write_not_enabled');
      }
      if (req.apiKey.fsStatusWrite !== true) {
        throw problems.forbidden('This ticket belongs to FreshService. Changing its status through the API needs the "may change status on FreshService tickets" permission on this client — ask the Ticket Pulse team.', 'fs_status_write_not_enabled');
      }
      await fsBornStatusService.changeFsBornStatus(id, req.workspaceId, body.status, actor, resolution);
    } else {
      await ticketService.changeStatus(id, req.workspaceId, body.status, actor, resolution);
    }
  }
  // addNote (QA 09-16 #2): written LAST so it describes the state the call
  // produced. Same request, same idempotency key — no second call to fail.
  let note = null;
  const noteInput = normalizeAddNote(body.addNote ?? body.note);
  if (noteInput) {
    const written = await ticketService.addPrivateNote(id, req.workspaceId, noteInput, actor);
    note = { entryId: written?.entry?.id ?? written?.id ?? null };
  }
  const ticket = await ticketService.getTicket(id, req.workspaceId, API_READ);
  res.json({
    success: true,
    data: ticketShape(ticket),
    ...(note ? { note } : {}),
    ...(ignoredFields.length ? { meta: { ignoredFields } } : {}),
  });
}));

// Parked (plans/PARKED_BUILD_PLAN.md): park = a marker, the ticket stays
// Pending and wakes on its date; DELETE ends it (the ticket reopens).
router.post('/tickets/:id/park', S('tickets:write'), withIdempotency, asyncHandler(async (req, res) => {
  const { default: ticketParkService } = await import('../services/ticketParkService.js');
  const result = await ticketParkService.park(await tid(req), req.workspaceId, {
    kind: req.body?.kind,
    until: req.body?.until,
    reason: req.body?.reason,
    waitingOn: req.body?.waitingOn,
  }, apiActor(req), { source: 'api' });
  res.status(201).json({ success: true, data: result });
}));

router.delete('/tickets/:id/park', S('tickets:write'), asyncHandler(async (req, res) => {
  const { default: ticketParkService } = await import('../services/ticketParkService.js');
  const result = await ticketParkService.unpark(await tid(req), req.workspaceId, { reason: 'unparked', reopen: true }, apiActor(req));
  res.json({ success: true, data: result });
}));

router.post('/tickets/:id/split', S('tickets:write'), noPersonalKey('split tickets (a split creates a new ticket)'), withIdempotency, asyncHandler(async (req, res) => {
  const { default: ticketSplitService } = await import('../services/ticketSplitService.js');
  await guardStructure(req, [await tid(req)], 'split');
  const result = await ticketSplitService.split((await tid(req)), req.workspaceId, {
    entryIds: req.body?.entryIds,
    subject: req.body?.subject,
    description: req.body?.description,
    requesterId: req.body?.requesterId,
    priority: req.body?.priority,
    internalCategoryId: req.body?.internalCategoryId,
    internalSubcategoryId: req.body?.internalSubcategoryId,
    assignedTechId: req.body?.assignedTechId,
    moveAttachments: req.body?.moveAttachments,
    notifyRequester: req.body?.notifyRequester === true,
  }, apiActor(req));
  res.status(201).json({ success: true, data: result });
}));

router.post('/tickets/:id/merge', S('tickets:write'), coordinatorOnlyForPersonalKey('Merging tickets'), withIdempotency, asyncHandler(async (req, res) => {
  const { default: ticketMergeService } = await import('../services/ticketMergeService.js');
  const targetTicketId = await bodyTicketId(req, req.body?.target, req.body?.targetTicketId);
  // Both sides change: the source is closed, the survivor gains the thread.
  await guardStructure(req, [await tid(req), targetTicketId], 'merge');
  const result = await ticketMergeService.merge((await tid(req)), req.workspaceId, {
    targetTicketId,
    notifyRequester: req.body?.notifyRequester === true,
    resolutionReason: req.body?.resolutionReason || null,
    resolutionNote: req.body?.resolutionNote || null,
  }, apiActor(req));
  res.json({ success: true, data: result });
}));

// Many sources into this ticket (Simorgh ask 2 — storm clean-up). Sequential,
// one result per source; a failure on one source does not stop the rest.
router.post('/tickets/:id/merge-many', S('tickets:write'), coordinatorOnlyForPersonalKey('Merging tickets'), withIdempotency, asyncHandler(async (req, res) => {
  const { default: ticketMergeService } = await import('../services/ticketMergeService.js');
  const primaryId = await tid(req);
  const raw = Array.isArray(req.body?.sources) ? req.body.sources : Array.isArray(req.body?.ticketIds) ? req.body.ticketIds : [];
  if (!raw.length) throw problems.badRequest('Name the tickets to merge in `sources` (ids or references)');
  if (raw.length > 20) throw problems.badRequest('Merge at most 20 tickets at once');
  const ticketIds = [];
  for (const value of raw) ticketIds.push(await bodyTicketId(req, value));
  await guardStructure(req, [primaryId, ...ticketIds], 'merge');
  const result = await ticketMergeService.mergeMany(primaryId, req.workspaceId, {
    ticketIds,
    notifyRequester: req.body?.notifyRequester === true,
    resolutionReason: req.body?.resolutionReason || null,
    resolutionNote: req.body?.resolutionNote || null,
  }, apiActor(req));
  res.json({ success: true, data: result });
}));

router.get('/tickets/:id/family', S('tickets:read'), asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  res.json({ success: true, data: await ticketLinkService.family((await tid(req)), req.workspaceId) });
}));

router.put('/tickets/:id/parent', S('tickets:write'), coordinatorOnlyForPersonalKey('Linking tickets'), asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const parentTicketId = await bodyTicketId(req, req.body?.parent, req.body?.parentTicketId);
  await guardStructure(req, [await tid(req), parentTicketId], 're-parent');
  const result = await ticketLinkService.setParent((await tid(req)), req.workspaceId, { parentTicketId }, apiActor(req));
  res.json({ success: true, data: result });
}));

router.delete('/tickets/:id/parent', S('tickets:write'), coordinatorOnlyForPersonalKey('Linking tickets'), asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  await guardStructure(req, [await tid(req)], 're-parent');
  res.json({ success: true, data: await ticketLinkService.removeParent((await tid(req)), req.workspaceId, apiActor(req)) });
}));

// The parent's side of the same relation (Simorgh ask 2): add a child.
router.post('/tickets/:id/children', S('tickets:write'), coordinatorOnlyForPersonalKey('Linking tickets'), asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const parentId = await tid(req);
  const childTicketId = await bodyTicketId(req, req.body?.child, req.body?.childTicketId);
  if (!Number.isFinite(childTicketId)) throw problems.badRequest('Name the child ticket in `child` (id or reference)');
  await guardStructure(req, [parentId, childTicketId], 're-parent');
  res.status(201).json({ success: true, data: await ticketLinkService.addChild(parentId, req.workspaceId, { childTicketId }, apiActor(req)) });
}));

// ------------------------------------------------------------------- links
// related_to / duplicate_of (Simorgh ask 2). The ticket in the URL changes; the
// ticket at the far end is only pointed at, so the guard checks the URL side.

const linkShape = (l) => ({
  id: l.id, kind: l.kind, direction: l.direction, label: l.label || null,
  other: l.other ? { id: l.other.id, ref: l.other.displayRef, subject: l.other.subject, status: l.other.status } : null,
});

router.get('/tickets/:id/links', S('tickets:read'), asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const rows = await ticketLinkService.listForTicket((await tid(req)), req.workspaceId);
  res.json({ success: true, data: rows.map(linkShape) });
}));

router.post('/tickets/:id/links', S('tickets:write'), withIdempotency, asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const ticketId = await tid(req);
  const relatedTicketId = await bodyTicketId(req, req.body?.related, req.body?.relatedTicketId);
  if (!Number.isFinite(relatedTicketId)) throw problems.badRequest('Name the other ticket in `related` (id or reference)');
  await guardStructure(req, [ticketId], 'link');
  const link = await ticketLinkService.link(ticketId, req.workspaceId, { relatedTicketId, kind: req.body?.kind }, apiActor(req));
  res.status(201).json({ success: true, data: { id: link.id, kind: link.kind, ticketId: link.ticketId, relatedTicketId: link.relatedTicketId } });
}));

router.delete('/tickets/:id/links/:linkId', S('tickets:write'), asyncHandler(async (req, res) => {
  const { default: ticketLinkService } = await import('../services/ticketLinkService.js');
  const ticketId = await tid(req);
  await guardStructure(req, [ticketId], 'unlink');
  res.json({ success: true, data: await ticketLinkService.unlink(ticketId, req.workspaceId, req.params.linkId, apiActor(req)) });
}));

// -------------------------------------------------------- conversations

router.get('/tickets/:id/conversations', S('conversations:read'), asyncHandler(async (req, res) => {
  const ticket = await ticketService.getTicket((await tid(req)), req.workspaceId, API_READ);
  // A credential with private notes switched off gets the public thread only.
  const { privateNotes } = readScope(req);
  res.json({ success: true, data: (ticket.thread || []).filter((e) => (e.bodyText || e.content) && (privateNotes || e.isPrivate !== true)).map(threadEntryShape) });
}));

/**
 * Personal-key replies (4.4.05): before the send, drop a trailing copy of the
 * person's own signature (the app adds it once) and note whether the
 * requester reads replies (the composer's 4.4.04 warning). Warnings never
 * block, matching the reply box. Returns { input, warnings }.
 */
async function preparePersonalReply(req, ticketId, input) {
  const warnings = [];
  const actor = personalKeyActor(req);
  const { getEnabledSignatureForSend } = await import('../services/userSignatureService.js');
  const signature = await getEnabledSignatureForSend(req.workspaceId, actor.email);
  let body = input;
  if (signature) {
    const { stripTrailingSignature } = await import('../utils/personalKeySignature.js');
    const stripped = stripTrailingSignature(input, signature);
    if (stripped.removed) {
      body = { ...input, bodyText: stripped.bodyText, bodyHtml: stripped.bodyHtml };
      warnings.push('signature_removed');
    }
  }
  const ticket = await Promise.resolve()
    .then(() => prisma.ticket.findFirst({ where: { id: ticketId, workspaceId: req.workspaceId }, select: { requester: { select: { email: true, unattended: true } } } }))
    .catch(() => null);
  const email = String(ticket?.requester?.email || '').trim();
  if (ticket?.requester?.unattended === true) {
    warnings.push('requester_unattended');
  } else if (email.includes('@')) {
    const { machineSenderMatch } = await import('../services/machineSenderService.js');
    if (await Promise.resolve().then(() => machineSenderMatch(req.workspaceId, email)).catch(() => null)) warnings.push('requester_automated');
  }
  return { input: body, warnings };
}

router.post('/tickets/:id/replies', S(['tickets:write', 'conversations:write']), withIdempotency, asyncHandler(async (req, res) => {
  const ticketId = await tid(req);
  const input = threadBodyFromApi(req.body?.body || req.body?.bodyText, req.body?.bodyHtml);
  if (isPersonalKeyRequest(req)) {
    const prepared = await preparePersonalReply(req, ticketId, input);
    const result = await ticketService.addReply(ticketId, req.workspaceId, prepared.input, apiActor(req));
    res.status(201).json({ success: true, data: { entryId: result.entry.id, emailed: result.email?.sent === true }, warnings: prepared.warnings });
    return;
  }
  const result = await ticketService.addReply(ticketId, req.workspaceId, input, apiActor(req));
  res.status(201).json({ success: true, data: { entryId: result.entry.id, emailed: result.email?.sent === true } });
}));

router.post('/tickets/:id/notes', S('conversations:write'), withIdempotency, asyncHandler(async (req, res) => {
  const result = await ticketService.addPrivateNote((await tid(req)), req.workspaceId, {
    ...threadBodyFromApi(req.body?.body || req.body?.bodyText, req.body?.bodyHtml),
    // Simorgh A5: which stage of the caller wrote this ("tier2", "Rostam").
    stage: req.body?.stage ?? null,
    agent: req.body?.agent ?? null,
  }, apiActor(req));
  res.status(201).json({ success: true, data: { entryId: result.entry.id, author: result.entry.actorName }, ...(isPersonalKeyRequest(req) ? { warnings: [] } : {}) });
}));

// Audit read (Simorgh E3): who changed what and when — the same rows the
// in-app History tab shows. Read-only; never the thread.
router.get('/tickets/:id/activities', S('tickets:read'), asyncHandler(async (req, res) => {
  const { default: ticketActivityRepository } = await import('../services/ticketActivityRepository.js');
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 100, 500));
  const rows = await ticketActivityRepository.getByTicketId((await tid(req)), limit);
  res.json({
    success: true,
    data: rows.map((a) => ({
      id: a.id,
      type: a.activityType,
      performedBy: a.performedBy || null,
      actorKind: a.details?.actorKind || null,
      at: a.performedAt,
      // QA 12-01 review: approval rows never carry message text out (defensive).
      details: publicActivityDetails(a, { privateNotes: readScope(req).privateNotes }),
    })),
  });
}));

// ------------------------------------------------------------------ tasks

router.get('/tickets/:id/tasks', S('tasks:read'), asyncHandler(async (req, res) => {
  const { default: ticketTaskService } = await import('../services/ticketTaskService.js');
  res.json({ success: true, data: await ticketTaskService.listForTicket((await tid(req)), req.workspaceId) });
}));

router.post('/tickets/:id/tasks', S('tasks:write'), withIdempotency, asyncHandler(async (req, res) => {
  const { default: ticketTaskService } = await import('../services/ticketTaskService.js');
  const task = await ticketTaskService.create((await tid(req)), req.workspaceId, req.body || {}, apiActor(req));
  // Create-or-return (Simorgh B4): an existing task by externalRef is 200, not 201.
  res.status(task?.existing ? 200 : 201).json({ success: true, data: task });
}));

router.patch('/tickets/:id/tasks/:taskId', S('tasks:write'), asyncHandler(async (req, res) => {
  const { default: ticketTaskService } = await import('../services/ticketTaskService.js');
  const task = await ticketTaskService.update(Number(req.params.taskId), req.workspaceId, req.body || {}, apiActor(req), (await tid(req)));
  res.json({ success: true, data: task });
}));

router.delete('/tickets/:id/tasks/:taskId', S('tasks:write'), asyncHandler(async (req, res) => {
  const { default: ticketTaskService } = await import('../services/ticketTaskService.js');
  res.json({ success: true, data: await ticketTaskService.remove(Number(req.params.taskId), req.workspaceId, apiActor(req), (await tid(req))) });
}));

// ------------------------------------------------------------ attachments

// Files of private notes stay with private notes (API Dev, 2 Dec 2026): a credential that
// may not read private notes (readPrivateNotes=false) neither lists nor downloads files
// whose thread entry is private. Ticket-level files and files of public entries stay.
async function privateEntryIds(ticketId) {
  const rows = await prisma.ticketThreadEntry.findMany({ where: { ticketId, isPrivate: true }, select: { id: true } });
  return rows.map((r) => r.id);
}

router.get('/tickets/:id/attachments', S('attachments:read'), asyncHandler(async (req, res) => {
  const ticketId = await tid(req);
  const hidden = readScope(req).privateNotes ? [] : await privateEntryIds(ticketId);
  const rows = await prisma.ticketAttachment.findMany({
    where: {
      ticketId, workspaceId: req.workspaceId,
      // NOT IN drops NULLs in SQL, so ticket-level files (no entry) are named explicitly.
      ...(hidden.length ? { OR: [{ threadEntryId: null }, { threadEntryId: { notIn: hidden } }] } : {}),
    },
    orderBy: { id: 'asc' },
    select: { id: true, fileName: true, contentType: true, sizeBytes: true, createdAt: true },
  });
  res.json({ success: true, data: rows });
}));

router.get('/tickets/:id/attachments/:attachmentId', S('attachments:read'), asyncHandler(async (req, res) => {
  const { default: attachmentService } = await import('../services/attachmentService.js');
  const ticketId = await tid(req);
  if (!readScope(req).privateNotes) {
    const row = await prisma.ticketAttachment.findFirst({ where: { id: Number(req.params.attachmentId), ticketId, workspaceId: req.workspaceId }, select: { threadEntryId: true } });
    // A private note's file answers like a missing one.
    if (row?.threadEntryId && (await privateEntryIds(ticketId)).includes(row.threadEntryId)) {
      throw problems.notFound('Attachment not found');
    }
  }
  const { attachment, stream } = await attachmentService.openDownload(
    Number(req.params.attachmentId), ticketId, req.workspaceId,
  );
  res.setHeader('Content-Type', attachment.contentType || 'application/octet-stream');
  res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(attachment.fileName)}"`);
  stream.pipe(res);
}));

// ------------------------------------------------- hardware handout gate

/**
 * "Can I hand this person a laptop?" — the whole Assetron integration in one
 * call, keyed by the person, because that is what an asset system holds at the
 * moment of assignment. No ticket reference to type, no category name to agree.
 *
 * `user` accepts an e-mail or a bare username: new hires have no requester row
 * (they have never mailed the helpdesk) and appear only as the username inside
 * the new-hire automation's subject line, so both forms have to resolve.
 */
router.get('/hardware/handout-check', S('approvals:read'), asyncHandler(async (req, res) => {
  const { default: hardwareHandoutService, DEFAULT_WINDOW_DAYS } = await import('../services/hardwareHandoutService.js');
  const user = typeof req.query.user === 'string' ? req.query.user.trim() : '';
  if (!user) {
    throw new ApiProblem({
      status: 400,
      code: 'user_required',
      title: 'A person is required',
      detail: 'Pass ?user=<email or username> — the person the asset is being assigned to. Both forms resolve: jsmith@bgcengineering.ca or jsmith.',
    });
  }
  if (user.length > 255 || /[\s<>]/.test(user)) {
    throw new ApiProblem({
      status: 400,
      code: 'invalid_user',
      title: 'Invalid person reference',
      detail: `"${user}" is not an e-mail address or a username.`,
    });
  }

  const windowDays = req.query.windowDays === undefined
    ? DEFAULT_WINDOW_DAYS
    : Number(req.query.windowDays);
  if (!Number.isFinite(windowDays) || windowDays < 1 || windowDays > 730) {
    throw new ApiProblem({
      status: 400,
      code: 'invalid_window',
      title: 'Invalid window',
      detail: 'windowDays must be a whole number of days between 1 and 730. It defaults to 180.',
    });
  }

  const result = await hardwareHandoutService.check(req.workspaceId, user, { windowDays });
  res.json({ success: true, data: result });
}));

// ------------------------------------------------------------- approvals

/**
 * The gate endpoint: one call, one definitive approval verdict (Assetron, Sep 2026).
 *
 * `category` is REQUIRED and deliberately has no default. A ticket can carry
 * approvals from several categories, so an implicit ticket-wide answer would
 * let an approved "AI Premium License Request" open a laptop-handout gate.
 * Pass `category=any` to opt into the ticket-wide verdict on purpose.
 */
router.get('/tickets/:id/approval', S('approvals:read'), asyncHandler(async (req, res) => {
  const { default: approvalVerdictService } = await import('../services/approvalVerdictService.js');
  // `category` used to be required, on the theory that an integrator should
  // name the category it gates on. In practice that made the caller responsible
  // for a string we own and can rename — so omitting it now means "whatever
  // Ticket Pulse currently treats as a hardware approval", which is the only
  // thing anyone ever asked for. An explicit name and `any` still work.
  const raw = typeof req.query.category === 'string' ? req.query.category.trim() : '';

  let category = null;
  if (raw && raw.toLowerCase() !== 'any') {
    category = await approvalVerdictService.findCategory(req.workspaceId, raw);
    if (!category) {
      const names = (await approvalVerdictService.listCategories(req.workspaceId)).map((c) => c.name);
      throw new ApiProblem({
        status: 404,
        code: 'approval_category_not_found',
        title: 'Unknown approval category',
        detail: `No approval category named "${raw}" in this workspace. Active categories: ${names.join(', ') || '(none configured)'}.`,
      });
    }
  }

  // R4: an unparseable reference is a 400, distinct from a well-formed
  // reference that matches nothing (404). Accepted forms: TP-1042, #231164, 1042.
  const ref = String(req.params.id ?? '').trim();
  if (!/^(?:#?\d+|tp-?\d+)$/i.test(ref)) {
    throw new ApiProblem({
      status: 400,
      code: 'invalid_ticket_reference',
      title: 'Invalid ticket reference',
      detail: `"${ref}" is not a ticket reference. Use TP-1042 (Ticket Pulse number), #231164 (FreshService number), or a bare number.`,
    });
  }

  // NOT tid(): that treats a bare number as the INTERNAL database id, which is
  // right for callers holding ids from a previous API response and wrong here.
  // This endpoint is explicitly addressed by "the reference an agent typed"
  // (their R2), and agents type ticket numbers — a FreshService number today.
  // So resolve every form the human way: FS number, then TP number, then id.
  const { resolveTicketRef } = await import('../services/ticketRefResolver.js');
  const resolved = await resolveTicketRef(ref, req.workspaceId);
  if (!resolved) throw problems.notFound(`No ticket matching "${ref}" in this workspace — try its TP-#### or #FS number`);

  const verdict = await approvalVerdictService.verdict(resolved.id, req.workspaceId, {
    category,
    // No category = the hardware verdict; `any` = every approval on the ticket.
    scope: raw.toLowerCase() === 'any' ? 'any' : null,
    echo: ref || null,
  });
  if (!verdict) throw problems.notFound(`No ticket matching "${req.params.id}" in this workspace`);
  res.json({ success: true, data: verdict });
}));

router.get('/tickets/:id/approvals', S('approvals:read'), asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const approvals = await ticketApprovalService.listForTicket((await tid(req)), req.workspaceId);
  res.json({
    success: true,
    data: approvals.map((a) => ({
      id: a.id, status: a.status, approverEmail: a.approverEmail, approverName: a.approverName || null,
      requestedBy: a.requestedBy, requestNote: a.requestNote,
      decisionNote: a.decisionNote, decidedAt: a.decidedAt, createdAt: a.createdAt,
      // Approvals v3: "approve with condition" — null when approved outright.
      condition: a.conditionNote || null,
      tier: a.tier || 1,
    })),
  });
}));

router.post('/tickets/:id/approvals', S('approvals:write'), withIdempotency, asyncHandler(async (req, res) => {
  const { default: ticketApprovalService } = await import('../services/ticketApprovalService.js');
  const result = await ticketApprovalService.request((await tid(req)), req.workspaceId, {
    approvalCategoryId: req.body?.approvalCategoryId,
    note: req.body?.note || null,
  }, apiActor(req));
  res.status(201).json({ success: true, data: result });
}));

// ------------------------------------------------------------------ tags

router.get('/tags', S('tags:read'), asyncHandler(async (req, res) => {
  const tags = await prisma.ticketTag.findMany({
    where: { workspaceId: req.workspaceId, isActive: true },
    select: { id: true, name: true, color: true }, orderBy: { name: 'asc' },
  });
  res.json({ success: true, data: tags });
}));

// ---------------------------------------------- monitoring alerts (Sentinel)
// ONE call per alert (Sentinel integration, 24 Sep 2026): Ticket Pulse finds
// the ticket by fingerprint and creates, counts a repeat, reopens within the
// window, or starts a new linked ticket — see alertOccurrenceService.
router.post('/alert-occurrences', S('tickets:write'), noPersonalKey('record monitoring alerts'), withIdempotency, asyncHandler(async (req, res) => {
  const body = req.body || {};
  if (body.customFields !== undefined) assertCustomFieldsWriteScope(req);
  const { default: alertOccurrenceService } = await import('../services/alertOccurrenceService.js');
  let result;
  try {
    result = await alertOccurrenceService.record(req.workspaceId, body, apiActor(req));
  } catch (err) {
    if (err.validation) {
      throw new ApiProblem({
        status: err.code === 'informational_not_ticketed' ? 422 : 400,
        code: err.code || 'invalid_request', title: 'Invalid request', detail: err.message,
        errors: [{ field: err.field, code: 'invalid' }],
      });
    }
    throw err;
  }
  const ticket = await ticketService.getTicket(result.ticketId, req.workspaceId);
  const { resolvePublicBaseUrl } = await import('../utils/publicBaseUrl.js');
  const base = resolvePublicBaseUrl({ warn: (m) => logger.warn(m) });
  let previousTicket = null;
  if (result.previousTicketId) {
    const prev = await prisma.ticket.findUnique({ where: { id: result.previousTicketId }, select: { id: true, origin: true, nativeNumber: true, freshserviceTicketId: true } });
    if (prev) previousTicket = { id: prev.id, ref: ticketDisplayRef(prev), url: `${base}/tickets/${prev.id}` };
  }
  res.status(result.action === 'created' ? 201 : 200).json({
    success: true,
    action: result.action,
    data: { ...ticketShape(ticket), url: `${base}/tickets/${ticket.id}` },
    occurrence: { count: result.occurrenceCount, lastSeenAt: result.lastOccurrenceAt, summary: result.lastOccurrenceSummary ?? null },
    priorityRaised: result.priorityRaised,
    previousTicket,
  });
}));

// External references (R9): the records in other systems this ticket belongs to.
router.get('/tickets/:id/references', S('tickets:read'), asyncHandler(async (req, res) => {
  const { default: refs } = await import('../services/ticketExternalReferenceService.js');
  res.json({ success: true, data: await refs.listReferences(await tid(req), req.workspaceId) });
}));

router.post('/tickets/:id/references', S('tickets:write'), noPersonalKey('add external references (alert routing relies on them)'), asyncHandler(async (req, res) => {
  const { default: refs } = await import('../services/ticketExternalReferenceService.js');
  const id = await tid(req);
  const raw = Array.isArray(req.body?.references) ? req.body.references : (req.body?.reference ? [req.body.reference] : []);
  if (!raw.length) throw problems.badRequest('Send `references` (a list) or `reference`');
  if (raw.length > refs.MAX_REFERENCES_PER_CALL) throw problems.badRequest(`At most ${refs.MAX_REFERENCES_PER_CALL} references per call`);
  let normalized;
  try {
    normalized = raw.map((r) => refs.normalizeReference(r, { defaultSystem: req.body?.system || null }));
  } catch (err) {
    if (err.validation) throw problems.badRequest(err.message, [{ field: err.field, code: 'invalid' }]);
    throw err;
  }
  const exists = await prisma.ticket.findFirst({ where: { id, workspaceId: req.workspaceId }, select: { id: true } });
  if (!exists) throw problems.notFound('Ticket not found');
  const result = await refs.addReferences(id, req.workspaceId, normalized, apiActor(req).email);
  res.json({ success: true, data: await refs.listReferences(id, req.workspaceId), meta: result });
}));

router.put('/tickets/:id/tags', S('tags:write'), asyncHandler(async (req, res) => {
  const result = await ticketService.setTags((await tid(req)), req.workspaceId, req.body?.tagIds, apiActor(req));
  res.json({ success: true, data: result });
}));

// Add or remove ONE tag without replacing the set (ContinuIT linking,
// 23 Sep 2026): PUT replaces every tag, so a caller tagging someone else's
// ticket had to read-modify-write and could drop a tag an agent just added.
// The tag is named by id or by name.
async function resolveTagRef(req, ref) {
  const raw = String(ref ?? '').trim();
  if (!raw) throw problems.badRequest('Name the tag by `tagId` or `name`');
  const tag = await prisma.ticketTag.findFirst({
    where: { workspaceId: req.workspaceId, isActive: true, ...(/^\d+$/.test(raw) ? { id: Number(raw) } : { name: { equals: raw, mode: 'insensitive' } }) },
    select: { id: true, name: true },
  });
  if (!tag) throw problems.notFound(`Tag "${raw}" not found in this workspace (GET /tags lists them)`);
  return tag;
}

// Tag palette colours (same set as Settings → Tags).
const API_TAG_COLORS = new Set(['slate', 'red', 'orange', 'amber', 'emerald', 'sky', 'blue', 'violet', 'pink']);

// createIfMissing (ContinuIT meeting series, 8 Oct 2026): a name that is not
// in the palette yet is created — only for a client holding `tags:create`.
// Name = trimmed, inner whitespace collapsed, ≤ 60 characters. A concurrent
// create of the same name (unique per workspace) re-reads the winner. An
// admin-retired tag of that name is never revived by an integration.
async function createTagIfMissing(req, rawName, color) {
  if (!scopeSatisfies(req.apiKey?.scopes, 'tags:create')) {
    throw problems.forbidden('createIfMissing needs the tags:create scope on this client — ask the Ticket Pulse team.', 'insufficient_scope');
  }
  const name = String(rawName ?? '').trim().replace(/\s+/g, ' ');
  if (!name) throw problems.badRequest('Name the tag by `name` to create it');
  if (name.length > 60) throw problems.badRequest('Tag names are at most 60 characters', [{ field: 'name', code: 'too_long' }]);
  if (color !== undefined && !API_TAG_COLORS.has(color)) {
    throw problems.badRequest(`color must be one of ${[...API_TAG_COLORS].join(', ')}`, [{ field: 'color', code: 'invalid' }]);
  }
  const existing = await prisma.ticketTag.findFirst({
    where: { workspaceId: req.workspaceId, name: { equals: name, mode: 'insensitive' } },
    select: { id: true, name: true, color: true, isActive: true },
  });
  if (existing && !existing.isActive) {
    throw new ApiProblem({ status: 409, code: 'tag_retired', title: 'Tag retired', detail: `The tag "${existing.name}" was retired by an administrator and cannot be re-created through the API.` });
  }
  if (existing) return { tag: existing, created: false };
  try {
    const tag = await prisma.ticketTag.create({
      data: { workspaceId: req.workspaceId, name, color: color || 'slate', createdBy: apiActor(req)?.email || req.apiKey?.name || null },
      select: { id: true, name: true, color: true },
    });
    logger.info(`API tag created: "${tag.name}" (#${tag.id}) in workspace ${req.workspaceId} by ${req.apiKey?.name || 'api'}`);
    return { tag, created: true };
  } catch (err) {
    if (err?.code !== 'P2002') throw err;
    const winner = await prisma.ticketTag.findFirst({
      where: { workspaceId: req.workspaceId, name: { equals: name, mode: 'insensitive' }, isActive: true },
      select: { id: true, name: true, color: true },
    });
    if (!winner) throw err;
    return { tag: winner, created: false };
  }
}

router.post('/tickets/:id/tags', S('tags:write'), asyncHandler(async (req, res) => {
  const id = await tid(req);
  const body = req.body || {};
  let tag;
  let created = false;
  const byName = body.tagId === undefined && body.name !== undefined && !/^\d+$/.test(String(body.name).trim());
  if (body.createIfMissing === true && byName) {
    // Validate the ticket first so a bad id never leaves a stray palette tag.
    const exists = await prisma.ticket.findFirst({ where: { id, workspaceId: req.workspaceId }, select: { id: true } });
    if (!exists) throw problems.notFound('Ticket not found');
    ({ tag, created } = await createTagIfMissing(req, body.name, body.color));
  } else {
    tag = await resolveTagRef(req, body.tagId ?? body.name);
  }
  const current = await prisma.ticketTagLink.findMany({ where: { ticketId: id }, select: { tagId: true } });
  const ids = [...new Set([...current.map((l) => l.tagId), tag.id])];
  const result = await ticketService.setTags(id, req.workspaceId, ids, apiActor(req));
  res.json({ success: true, data: result, tag: { id: tag.id, name: tag.name, color: tag.color ?? null, created } });
}));

router.delete('/tickets/:id/tags/:tag', S('tags:write'), asyncHandler(async (req, res) => {
  const id = await tid(req);
  const tag = await resolveTagRef(req, req.params.tag);
  const current = await prisma.ticketTagLink.findMany({ where: { ticketId: id }, select: { tagId: true } });
  const result = await ticketService.setTags(id, req.workspaceId, current.map((l) => l.tagId).filter((t) => t !== tag.id), apiActor(req));
  res.json({ success: true, data: result });
}));

// ------------------------------------------------- directory (read-only)

router.get('/contacts', S('contacts:read'), asyncHandler(async (req, res) => {
  const q = String(req.query.q || '').trim();
  // ContinuIT C3/C4 (19 Sep 2026): people by office, and an exact e-mail
  // lookup — e-mail is their join key. `location` matches the Entra office
  // (contains, case-insensitive); `limit` up to 500 for a directory pull.
  const location = String(req.query.location || '').trim();
  const email = String(req.query.email || '').trim().toLowerCase();
  const limit = Math.max(1, Math.min(Number(req.query.limit) || 100, 500));
  // Requesters are shared by every workspace: the model has no workspace
  // column, and filtering on one made Prisma refuse the query (a 500).
  const where = {
    ...(q ? { OR: [{ name: { contains: q, mode: 'insensitive' } }, { email: { contains: q, mode: 'insensitive' } }] } : {}),
    ...(location ? { entraOfficeLocation: { contains: location, mode: 'insensitive' } } : {}),
    ...(email ? { email: { equals: email, mode: 'insensitive' } } : {}),
  };
  const rows = await prisma.requester.findMany({ where, orderBy: { name: 'asc' }, take: limit });
  res.json({ success: true, data: rows.map(contactShape) });
}));

router.get('/contacts/:id', S('contacts:read'), asyncHandler(async (req, res) => {
  const r = await prisma.requester.findFirst({ where: { id: Number(req.params.id) } });
  if (!r) throw problems.notFound('Contact not found');
  res.json({ success: true, data: contactShape(r) });
}));

router.get('/agents', S('agents:read'), asyncHandler(async (req, res) => {
  const techs = await technicianRepository.getAll(req.workspaceId, { lite: true });
  // ContinuIT C1 (19 Sep 2026): the FreshService id (string — it is a bigint)
  // and the office, so a people sync can join on e-mail and map back to
  // FreshService while both systems run. `?active=true` narrows to active.
  // `?includeInactive=false` is the ContinuIT C1 spelling of the same narrowing.
  const activeOnly = String(req.query.active || '').toLowerCase() === 'true'
    || String(req.query.includeInactive || '').toLowerCase() === 'false';
  // C1: group memberships (internal groups and FreshService groups alike)
  // and the origin, so a people sync can see teams. Degrades to [] when
  // the membership table is unavailable.
  const memberships = await Promise.resolve()
    .then(() => prisma.groupMember.findMany({
      where: { workspaceId: req.workspaceId },
      select: { technicianId: true, group: { select: { id: true, name: true, origin: true, freshserviceId: true } } },
    }))
    .catch(() => []);
  const groupsByTech = new Map();
  for (const m of memberships || []) {
    if (!m?.group) continue;
    const list = groupsByTech.get(m.technicianId) || [];
    list.push({ id: m.group.id, name: m.group.name, origin: m.group.origin, freshserviceId: m.group.freshserviceId ? String(m.group.freshserviceId) : null });
    groupsByTech.set(m.technicianId, list);
  }
  res.json({
    success: true,
    data: techs
      .filter((t) => !activeOnly || t.isActive !== false)
      .map((t) => ({
        id: t.id, name: t.name, email: t.email || null, isActive: t.isActive !== false,
        freshserviceId: t.freshserviceId !== null && t.freshserviceId !== undefined ? String(t.freshserviceId) : null,
        location: t.location || null,
        photoUrl: t.photoUrl || null,
        origin: t.origin || 'freshservice',
        groups: groupsByTech.get(t.id) || [],
      })),
  });
}));

router.get('/groups', S('groups:read'), asyncHandler(async (req, res) => {
  // Both identifier spaces are exposed (FR 08-07 #4): ticket writes take
  // `groupId` = `freshserviceId` of an origin:'freshservice' group, or
  // `internalGroupId` = `id` of an origin:'local' group.
  const groups = await groupRepository.listForWorkspace(req.workspaceId);
  res.json({
    success: true,
    data: groups.map((g) => ({
      id: g.id,
      name: g.name,
      description: g.description || null,
      origin: g.origin,
      freshserviceId: g.freshserviceId || null,
    })),
  });
}));

router.get('/categories', S('categories:read'), asyncHandler(async (req, res) => {
  // ContinuIT B6: description + isActive on every row; `?includeInactive=true`
  // adds retired categories so an old ticket's name can still be resolved.
  const includeInactive = String(req.query.includeInactive || '').toLowerCase() === 'true';
  const cats = await prisma.competencyCategory.findMany({
    where: { workspaceId: req.workspaceId, ...(includeInactive ? {} : { isActive: true }) },
    select: { id: true, name: true, parentId: true, description: true, isActive: true }, orderBy: { name: 'asc' },
  });
  res.json({ success: true, data: cats });
}));

router.get('/types', S('types:read'), asyncHandler(async (req, res) => {
  const types = await prisma.ticketTypeDefinition.findMany({
    where: { workspaceId: req.workspaceId, isActive: true },
    select: { id: true, name: true, description: true, isDefault: true }, orderBy: { name: 'asc' },
  });
  res.json({ success: true, data: types });
}));

// Active custom-field definitions (FR 08-05 #1) — what keys/types this
// workspace's tickets can carry, incl. which were auto-provisioned by intake
// (source:'api') vs created by an admin (source:'manual').
router.get('/custom-fields', S('customfields:read'), asyncHandler(async (req, res) => {
  const { default: customFieldService } = await import('../services/customFieldService.js');
  const definitions = await customFieldService.listDefinitions(req.workspaceId);
  res.json({
    success: true,
    data: definitions.map((d) => ({
      key: d.key, label: d.label, type: d.type, options: d.options || [], source: d.source || 'manual',
    })),
  });
}));

// ------------------------------------------------------------------ search

// ContinuIT search request (23 Sep 2026): "is there already a ticket for
// this?" — hybrid semantic + keyword + reference search for free text. The
// score is calibrated (ticketSimilaritySearchService SCORE_MODEL); meta
// carries the model version and the published thresholds.
async function runSimilar(req, items, options) {
  const { default: svc } = await import('../services/ticketSimilaritySearchService.js');
  try {
    return await svc.search(req.workspaceId, items, options);
  } catch (err) {
    if (err.validation) throw problems.badRequest(err.message, [{ field: err.field, code: 'invalid' }]);
    throw err;
  }
}

const SIMILAR_OPTION_KEYS = ['limit', 'minScore', 'status', 'updatedFrom', 'excludeExternalRefPrefix', 'requesterEmail', 'department'];
const pickSimilarOptions = (body) => Object.fromEntries(SIMILAR_OPTION_KEYS.filter((k) => body[k] !== undefined).map((k) => [k, body[k]]));

router.post('/search/similar', S('search:read'), asyncHandler(async (req, res) => {
  const body = req.body || {};
  const { results, meta } = await runSimilar(req, [{ key: 'text', text: body.text }], pickSimilarOptions(body));
  res.json({ success: true, data: (await dropExcludedHits(req, results)).text, meta });
}));

router.post('/search/similar/batch', S('search:read'), asyncHandler(async (req, res) => {
  const body = req.body || {};
  const { results, meta } = await runSimilar(req, body.items, pickSimilarOptions(body));
  res.json({ success: true, data: await dropExcludedHits(req, results), meta });
}));

// Keyword search over more than the subject (ContinuIT request 3):
// `in=subject,description,conversations`. Subject hits rank first, then
// description, then conversation text; full-text (English stemming) on the
// indexed expressions. Conversation text needs conversations:read.
const SEARCH_IN = ['subject', 'description', 'conversations'];

async function searchTicketsIn(req, q, fields, limit, { privateNotes = true } = {}) {
  const params = [req.workspaceId, q];
  const parts = [];
  if (fields.includes('subject')) {
    parts.push(`SELECT t.id, 3 AS bucket, ts_rank_cd(to_tsvector('english', coalesce(t.subject, '')), websearch_to_tsquery('english', $2), 32) AS r
      FROM tickets t WHERE t.workspace_id = $1 AND t.is_noise = false
        AND (t.subject ILIKE '%' || $2 || '%' OR to_tsvector('english', coalesce(t.subject, '')) @@ websearch_to_tsquery('english', $2))`);
  }
  if (fields.includes('description')) {
    parts.push(`SELECT t.id, 2 AS bucket, ts_rank_cd(to_tsvector('english', coalesce(t.subject, '') || ' ' || coalesce(t.description_text, '')), websearch_to_tsquery('english', $2), 32) AS r
      FROM tickets t WHERE t.workspace_id = $1 AND t.is_noise = false
        AND to_tsvector('english', coalesce(t.subject, '') || ' ' || coalesce(t.description_text, '')) @@ websearch_to_tsquery('english', $2)`);
  }
  if (fields.includes('conversations')) {
    parts.push(`SELECT e.ticket_id AS id, 1 AS bucket, max(ts_rank_cd(to_tsvector('english', coalesce(e.body_text, '')), websearch_to_tsquery('english', $2), 32)) AS r
      FROM ticket_thread_entries e WHERE e.workspace_id = $1${privateNotes ? '' : ' AND e.is_private IS NOT TRUE'}
        AND to_tsvector('english', coalesce(e.body_text, '')) @@ websearch_to_tsquery('english', $2)
      GROUP BY e.ticket_id`);
  }
  const rows = await prisma.$queryRawUnsafe(`
    SELECT h.id, max(h.bucket) AS bucket, max(h.r) AS r, t.updated_at
    FROM (${parts.join(' UNION ALL ')}) h JOIN tickets t ON t.id = h.id AND t.is_noise = false
    GROUP BY h.id, t.updated_at
    ORDER BY bucket DESC, r DESC, t.updated_at DESC
    LIMIT ${limit}`, ...params);
  return rows.map((r) => ({ id: Number(r.id), bucket: Number(r.bucket) }));
}

// Full-text hits are ranked once into a pool, then filtered and paged over it
// (Simorgh IT read-search). The cursor is an offset into that ranking.
const SEARCH_POOL = 500;
const SEARCH_MATCHED_IN = { 3: 'subject', 2: 'description', 1: 'conversations' };
const SEARCH_CONTROL_KEYS = ['in', 'q', 'query', 'limit', 'cursor', 'page', 'pageSize', 'useCursor', 'ids'];
const encodeSearchCursor = (offset) => Buffer.from(`o:${offset}`, 'utf8').toString('base64url');
function decodeSearchCursor(raw) {
  if (!raw) return 0;
  const m = /^o:(\d+)$/.exec(Buffer.from(String(raw), 'base64url').toString('utf8'));
  if (!m) throw problems.badRequest('cursor is not one this search returned');
  return Number(m[1]);
}

// About `size` characters of the description around the first query word.
// `companion`: the ticket's description HTML, so plainTextOut can tell stored
// markup from text that only mentions a tag (4.4.81).
export function searchSnippet(text, q, size = 300, companion = null) {
  const body = String(plainTextOut(text, companion) || '').replace(/\s+/g, ' ').trim();
  if (!body) return null;
  if (body.length <= size) return body;
  const lower = body.toLowerCase();
  let at = -1;
  for (const term of String(q || '').toLowerCase().split(/\s+/).map((t) => t.replace(/^[-"]+|"+$/g, '')).filter((t) => t.length >= 2)) {
    const i = lower.indexOf(term);
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  const start = at < 0 ? 0 : Math.max(0, Math.min(at - Math.floor(size / 3), body.length - size));
  return `${start > 0 ? '…' : ''}${body.slice(start, start + size).trim()}${start + size < body.length ? '…' : ''}`;
}

router.get('/search/tickets', S('search:read'), asyncHandler(async (req, res) => {
  const inRaw = String(req.query.in || '').trim();
  if (inRaw) {
    const fields = [...new Set(inRaw.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean))];
    const unknown = fields.filter((f) => !SEARCH_IN.includes(f));
    if (!fields.length || unknown.length) throw problems.badRequest(`in must list any of: ${SEARCH_IN.join(', ')}`);
    if (fields.includes('conversations') && !scopeSatisfies(req.apiKey.scopes, 'conversations:read')) {
      throw problems.forbidden("Searching conversations needs the 'conversations:read' scope", 'insufficient_scope');
    }
    const q = String(req.query.query || req.query.q || '').trim();
    if (q.length < 2) throw problems.badRequest('query must be at least 2 characters');
    const limit = Math.max(1, Math.min(Number(req.query.limit) || 25, 50));
    const offset = decodeSearchCursor(req.query.cursor);
    const filters = { ...req.query };
    for (const k of SEARCH_CONTROL_KEYS) delete filters[k];
    const scoped = await scopedListQuery(req, filters);
    const hits = scoped.empty ? [] : await searchTicketsIn(req, q.slice(0, 200), fields, SEARCH_POOL, readScope(req));
    // Every list filter (type, status, dates, requester, agent, …) and the
    // credential's category exclusion apply to the ranked pool.
    let ranked = hits;
    if (hits.length) {
      const where = await ticketService.buildListWhere(req.workspaceId, scoped.q);
      const allowed = new Set((await prisma.ticket.findMany({ where: { AND: [where, { id: { in: hits.map((h) => h.id) } }] }, select: { id: true } })).map((r) => r.id));
      ranked = hits.filter((h) => allowed.has(h.id));
    }
    const page = ranked.slice(offset, offset + limit);
    const ids = page.map((h) => h.id);
    const [result, descriptions] = ids.length
      ? await Promise.all([
        ticketService.listTickets(req.workspaceId, { ids, pageSize: limit }, ...listOptions(req)),
        prisma.ticket.findMany({ where: { id: { in: ids } }, select: { id: true, descriptionText: true, description: true } }),
      ])
      : [{ items: [] }, []];
    const order = new Map(ids.map((id, i) => [id, i]));
    const bucket = new Map(page.map((h) => [h.id, h.bucket]));
    const text = new Map(descriptions.map((d) => [d.id, d]));
    const items = [...(result.items || [])].sort((a, b) => order.get(a.id) - order.get(b.id));
    const nextOffset = offset + limit;
    res.json({
      success: true,
      data: {
        items: items.map((t) => ({ ...ticketShape(t), matchedIn: SEARCH_MATCHED_IN[bucket.get(t.id)] || null, snippet: searchSnippet(text.get(t.id)?.descriptionText, q, 300, text.get(t.id)?.description) })),
        pagination: {
          limit,
          count: items.length,
          next_cursor: nextOffset < ranked.length ? encodeSearchCursor(nextOffset) : null,
          // true = more than SEARCH_POOL tickets matched; narrow the query or the dates.
          truncated: hits.length >= SEARCH_POOL,
        },
      },
    });
    return;
  }
  const scoped = await scopedListQuery(req, { ...req.query, q: req.query.query || req.query.q });
  if (scoped.empty) {
    res.json({ success: true, data: { items: [], pagination: { page: 1, page_size: Number(req.query.pageSize) || 25, total: 0 } } });
    return;
  }
  const result = await ticketService.listTickets(req.workspaceId, scoped.q, ...listOptions(req));
  const pagination = result.nextCursor !== undefined
    ? { next_cursor: result.nextCursor, limit: result.pageSize }
    : { page: result.page, page_size: result.pageSize, total: result.total };
  res.json({ success: true, data: { items: result.items.map(ticketShape), pagination } });
}));

// ------------------------------------------------ OpenAPI spec + docs (public)

// The spec's `servers` and the docs' curl lines name an allowlisted API host
// (4.4.24): a forged Host header can't put a foreign address into either.
router.get('/openapi.json', (req, res) => {
  res.json(buildOpenApiSpec(resolveApiPublicBase(req)));
});

router.get('/docs', (req, res) => {
  res.type('html').send(renderDocsPage(resolveApiPublicBase(req)));
});

// Unknown route inside /api/v1 (21 Sep 2026): answer with a problem document.
// Before this, a DELETE /api/v1/tickets/:id (which does not exist) fell through
// to the app's session-auth routes and came back as a bare 401 "Authentication
// required" — ContinuIT read that as an auth failure rather than a missing route.
router.use((req, res, next) => {
  next(problems.notFound(`No ${req.method} ${req.originalUrl.split('?')[0]} in API v1 — see /api/v1/docs for the routes that exist`));
});

// problem+json for everything raised inside /api/v1
router.use(apiProblemHandler);

export default router;
