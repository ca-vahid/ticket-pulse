import express from 'express';
import { asyncHandler } from '../middleware/errorHandler.js';
import { requireAdmin } from '../middleware/auth.js';
import notificationWorkflowRepository from '../services/notificationWorkflowRepository.js';
import notificationWorkflowEngine, {
  finalizeWorkflowSendEmail,
  sanitizeWorkflowAuditPayload,
} from '../services/notificationWorkflowEngine.js';
import { processDelivery } from '../services/notificationDeliveryService.js';
import settingsRepository from '../services/settingsRepository.js';
import prisma from '../services/prisma.js';
import logger from '../utils/logger.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import {
  notificationVariableCatalog,
} from '../services/notificationWorkflowDefinition.js';
import {
  createWorkspaceEmailBlock,
  deleteWorkspaceEmailBlock,
  getWorkspaceSignature,
  listWorkspaceEmailBlocks,
  setDefaultWorkspaceEmailBlock,
  updateWorkspaceEmailBlock,
  upsertWorkspaceSignature,
} from '../services/notificationWorkflowSignatureService.js';
import {
  enrichEventContextWithNotificationPolicy,
  getNotificationWorkflowSchedulePreview,
  getNotificationWorkflowPolicy,
  isOffHoursWorkflow,
  selectWorkflowsForNotificationTiming,
  updateNotificationWorkflowPolicy,
} from '../services/notificationWorkflowPolicyService.js';
import {
  selectWorkflowVariants,
  evaluateOwnRoutingRule,
} from '../services/notificationWorkflowRoutingService.js';
import {
  buildNotificationLlmContext,
  summarizeNotificationLlmContext,
} from '../services/notificationContextEnrichmentService.js';
import {
  getNotificationLlmToolPolicy,
  notificationLlmToolCatalog,
  normalizeNotificationLlmToolPolicy,
  updateNotificationLlmToolPolicy,
} from '../services/notificationLlmToolPolicyService.js';
import {
  REQUESTER_PROFILE_SELECT,
  enrichEventContextWithRequesterProfile,
  requesterContextFromSource,
} from '../services/requesterProfileService.js';
import {
  NO_RECIPIENT_MESSAGE,
  classifyNotificationWorkflowRun,
  isNoRecipientSkip,
} from '../services/notificationWorkflowRunHealth.js';
import { ticketDisplayRef } from '../utils/ticketOrigin.js';
import { normalizeSendLinkFlags } from '../services/workflowLinkFlags.js';

const router = express.Router();

// QA 12-17 Q-A: Test / Preview of an unsaved draft runs the definition a save
// would store (the link-switch normalisation never changes the mail).
const linkNormalized = (definition) => normalizeSendLinkFlags(definition).definition;

router.use(requireAdmin);

function requestActor(req) {
  return req.session?.user || req.user || null;
}

function requestActorEmail(req) {
  const email = requestActor(req)?.email;
  return typeof email === 'string' && email.includes('@') ? email.trim().toLowerCase() : null;
}

function parseId(value, label = 'id') {
  const id = Number.parseInt(value, 10);
  if (!Number.isFinite(id) || id <= 0) throw new ValidationError(`Invalid ${label}`);
  return id;
}

function parseOptionalId(value, label = 'id') {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  return parseId(value, label);
}

function parseFreshserviceTicketId(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const text = String(value).trim();
  if (!/^\d+$/.test(text)) throw new ValidationError('Invalid FreshService ticket number');
  try {
    const id = BigInt(text);
    if (id <= 0n) throw new ValidationError('Invalid FreshService ticket number');
    return id;
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    throw new ValidationError('Invalid FreshService ticket number');
  }
}

function previewContextTicketWhere(workspaceId, body = {}) {
  const ticketId = parseOptionalId(body.ticketId, 'ticket id');
  const freshserviceTicketId = parseFreshserviceTicketId(body.freshserviceTicketId);

  if (!ticketId && !freshserviceTicketId) {
    throw new ValidationError('Select a ticket by Ticket Pulse ID or FreshService ticket number');
  }

  return {
    workspaceId,
    ...(ticketId ? { id: ticketId } : {}),
    ...(freshserviceTicketId ? { freshserviceTicketId } : {}),
  };
}

function formatAuditId(runId) {
  return `TP-NWF-${runId}`;
}

function parseAuditRunId(value) {
  const text = String(value || '').trim();
  const match = text.match(/^(?:TP-)?NWF-(\d+)$/i) || text.match(/^(\d+)$/);
  if (!match) throw new ValidationError('Invalid workflow audit id');
  return parseId(match[1], 'workflow audit id');
}

function parsePage(value, fallback = 1) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parsePageSize(value, fallback = 10, max = 25) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

function dateIso(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function priorityLabel(ticket) {
  if (ticket?.assessedPriority) return ticket.assessedPriority;
  return {
    1: 'Low',
    2: 'Medium',
    3: 'High',
    4: 'Urgent',
  }[Number(ticket?.priority)] || String(ticket?.priority || '');
}

function emailList(value) {
  return Array.isArray(value) ? value.filter(Boolean) : [];
}

const ROUTING_FIELD_METADATA = Object.freeze([
  {
    value: 'requester.regionKey',
    label: 'Requester region',
    group: 'Requester routing',
    example: 'AU-BRISBANE',
    description: 'Normalized route key used for regional workflow variants.',
    normalization: 'Built from Entra office/city/state/country first, then FreshService department/location when Entra has no usable location. Brisbane normalizes to AU-BRISBANE.',
  },
  {
    value: 'requester.locationKey',
    label: 'Requester location',
    group: 'Requester routing',
    example: 'AU-BRISBANE',
    description: 'Normalized route key used for site-specific workflow variants.',
    normalization: 'Uses city first, then office location, then FreshService department/location. Country codes are prefixed when available. Brisbane normalizes to AU-BRISBANE.',
  },
  {
    value: 'requester.department',
    label: 'FreshService department/location',
    group: 'Requester profile',
    example: 'Brisbane',
    description: 'Requester department/location as stored in FreshService.',
    normalization: 'This is the raw FreshService department/location value; routing keys may derive a city from the first department token.',
  },
  {
    value: 'requester.officeLocation',
    label: 'Requester office location',
    group: 'Requester profile',
    example: 'Brisbane',
    description: 'Requester office location from Entra when available, otherwise derived from FreshService department/location.',
    normalization: 'Entra is preferred. FreshService department/location is used only as a fallback.',
  },
  {
    value: 'requester.city',
    label: 'Requester city',
    group: 'Requester profile',
    example: 'Brisbane',
    description: 'Requester city from Entra when available, otherwise derived from FreshService department/location.',
    normalization: 'Entra is preferred. FreshService department/location is used only as a fallback.',
  },
  {
    value: 'requester.country',
    label: 'Requester country',
    group: 'Requester profile',
    example: 'Australia',
    description: 'Requester country from Entra.',
    normalization: 'Country names are converted to country codes when creating normalized route keys.',
  },
  {
    value: 'requester.timeZoneIana',
    label: 'Requester timezone',
    group: 'Requester profile',
    example: 'Australia/Brisbane',
    description: 'IANA timezone derived from requester region, city, country, or FreshService timezone.',
    normalization: 'Known regions and cities are mapped to IANA timezones; FreshService timezone is used as fallback.',
  },
  {
    value: 'ticket.status',
    label: 'Ticket status',
    group: 'Ticket',
    example: 'Open',
    description: 'FreshService ticket status.',
    normalization: 'Compared as the stored ticket status text.',
  },
  {
    value: 'ticket.priorityLabel',
    label: 'Ticket priority',
    group: 'Ticket',
    example: 'High',
    description: 'FreshService priority label.',
    normalization: 'FreshService priority number is shown as Low, Medium, High, or Urgent.',
  },
  {
    value: 'ticket.assessedPriority',
    label: 'Assessed priority',
    group: 'Ticket',
    example: 'Urgent',
    description: 'Ticket Pulse assessed priority when available.',
    normalization: 'Compared as the saved assessed priority text.',
  },
  {
    value: 'ticket.ticketCategory',
    label: 'Ticket category',
    group: 'Ticket',
    example: 'IT',
    description: 'Ticket Pulse/FreshService ticket category.',
    normalization: 'Compared as the stored category text.',
  },
]);

const ROUTING_FIELD_LOOKUP = new Map(ROUTING_FIELD_METADATA.map((field) => [field.value, field]));

function getPathValue(source, path) {
  return String(path || '').split('.').reduce((value, key) => (
    value && Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined
  ), source);
}

function routingSourceLabel(field, requester = {}) {
  if (!String(field || '').startsWith('requester.')) return 'Ticket data';
  if (field === 'requester.department') return 'FreshService';
  if (requester.locationSource === 'entra') return 'Entra';
  if (requester.locationSource === 'freshservice_department') return 'FreshService fallback';
  return 'Requester profile';
}

function routingValueLabel(field, value, context = {}) {
  if (field === 'requester.regionKey' || field === 'requester.locationKey') {
    return context.requester?.locationSummary || context.requester?.city || context.requester?.officeLocation || value;
  }
  return value;
}

function routingLookupContextFromTicket(ticket) {
  const requester = ticket.requester ? requesterContextFromSource(ticket.requester, ticket) : null;
  return {
    ticket: {
      id: ticket.id,
      freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || String(ticket.freshserviceTicketId || ''),
      subject: ticket.subject || '',
      status: ticket.status,
      priorityLabel: priorityLabel(ticket),
      assessedPriority: ticket.assessedPriority || null,
      category: ticket.category,
      subCategory: ticket.subCategory,
      ticketCategory: ticket.ticketCategory,
      isNoise: ticket.isNoise === true,
    },
    requester,
    assignedAgent: ticket.assignedTech ? {
      name: ticket.assignedTech.name,
      email: ticket.assignedTech.email,
    } : null,
  };
}

function normalizedLookupValue(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text || null;
}

function summarizeRoutingFieldValues(tickets = [], field, search = '') {
  const metadata = ROUTING_FIELD_LOOKUP.get(field);
  if (!metadata) throw new ValidationError('Unsupported routing lookup field');
  const query = String(search || '').trim().toLowerCase();
  const byValue = new Map();

  for (const ticket of tickets || []) {
    const context = routingLookupContextFromTicket(ticket);
    const value = normalizedLookupValue(getPathValue(context, field));
    if (!value) continue;
    const label = routingValueLabel(field, value, context);
    const source = routingSourceLabel(field, context.requester || {});
    if (query && !`${value} ${label} ${source}`.toLowerCase().includes(query)) continue;

    const current = byValue.get(value) || {
      value,
      label,
      count: 0,
      sources: new Set(),
      examples: [],
    };
    current.count += 1;
    current.sources.add(source);
    if (current.examples.length < 3) {
      current.examples.push({
        ticketId: ticket.id,
        freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || String(ticket.freshserviceTicketId || ''),
        requesterName: context.requester?.name || null,
        requesterEmail: context.requester?.email || null,
        locationSummary: context.requester?.locationSummary || null,
      });
    }
    byValue.set(value, current);
  }

  return [...byValue.values()]
    .map((entry) => ({
      ...entry,
      sources: [...entry.sources],
    }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
    .slice(0, 50);
}

async function routingLookupTickets(workspaceId) {
  return prisma.ticket.findMany({
    where: { workspaceId },
    orderBy: [
      { createdAt: 'desc' },
      { freshserviceTicketId: 'desc' },
      { id: 'desc' },
    ],
    take: 500,
    include: {
      requester: { select: REQUESTER_PROFILE_SELECT },
      assignedTech: { select: { name: true, email: true } },
    },
  });
}

function parsePriorityFilter(value) {
  const raw = String(value || '').trim().toLowerCase();
  if (!raw || raw === 'all') return null;
  const map = {
    1: { id: 1, label: 'Low' },
    low: { id: 1, label: 'Low' },
    2: { id: 2, label: 'Medium' },
    medium: { id: 2, label: 'Medium' },
    3: { id: 3, label: 'High' },
    high: { id: 3, label: 'High' },
    4: { id: 4, label: 'Urgent' },
    urgent: { id: 4, label: 'Urgent' },
  };
  return map[raw] || null;
}

function parseStatusFilter(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.toLowerCase() === 'all') return null;
  return raw;
}

// Preview page filters (18 Oct 2026): origin, owner, age and noise, each a
// one-word value so the picker's icon selects can send them as they are.
const PREVIEW_CREATED_WINDOWS = { '24h': 1, '7d': 7, '30d': 30, '90d': 90 };

function parsePreviewTicketFilters(query = {}) {
  const pick = (value, allowed) => {
    const raw = String(value || '').trim().toLowerCase();
    return allowed.includes(raw) ? raw : null;
  };
  return {
    status: parseStatusFilter(query.status),
    priority: parsePriorityFilter(query.priority),
    origin: pick(query.origin, ['ticketpulse', 'freshservice']),
    assigned: pick(query.assigned, ['assigned', 'unassigned']),
    created: pick(query.created, Object.keys(PREVIEW_CREATED_WINDOWS)),
    noise: pick(query.noise, ['hide', 'only']),
  };
}

function ticketEventTimestamp(ticket, triggerType) {
  if (triggerType === 'ticket.created') return dateIso(ticket.createdAt) || dateIso(ticket.freshserviceUpdatedAt);
  if (triggerType === 'ticket.assigned' || triggerType === 'ticket.reassigned') {
    return dateIso(ticket.assignedAt) || dateIso(ticket.firstAssignedAt) || dateIso(ticket.freshserviceUpdatedAt);
  }
  if (triggerType === 'ticket.resolved_closed') {
    return dateIso(ticket.resolvedAt) || dateIso(ticket.closedAt) || dateIso(ticket.freshserviceUpdatedAt);
  }
  return dateIso(ticket.freshserviceUpdatedAt);
}

function serializePreviewTicket(ticket) {
  return {
    id: ticket.id,
    displayRef: ticketDisplayRef(ticket),
    origin: ticket.origin || 'freshservice',
    nativeNumber: ticket.nativeNumber ?? null,
    department: ticket.department || null,
    freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || String(ticket.freshserviceTicketId || ''),
    subject: ticket.subject || '',
    status: ticket.status,
    priority: ticket.priority,
    priorityLabel: priorityLabel(ticket),
    isNoise: ticket.isNoise === true,
    toEmails: emailList(ticket.toEmails),
    ccEmails: emailList(ticket.ccEmails),
    replyCcEmails: emailList(ticket.replyCcEmails),
    fwdEmails: emailList(ticket.fwdEmails),
    category: ticket.ticketCategory || ticket.category || null,
    subCategory: ticket.subCategory || null,
    tpSkill: ticket.tpSkill || null,
    tpSubskill: ticket.tpSubskill || null,
    internalCategory: ticket.internalCategory ? { name: ticket.internalCategory.name } : null,
    internalSubcategory: ticket.internalSubcategory ? { name: ticket.internalSubcategory.name } : null,
    createdAt: dateIso(ticket.createdAt),
    updatedAt: dateIso(ticket.freshserviceUpdatedAt || ticket.updatedAt),
    requester: ticket.requester ? {
      ...requesterContextFromSource(ticket.requester, ticket),
    } : null,
    assignedAgent: ticket.assignedTech ? {
      name: ticket.assignedTech.name,
      email: ticket.assignedTech.email,
    } : null,
  };
}

function previewTicketSearchWhere(workspaceId, search, filters = {}, now = new Date()) {
  const trimmed = String(search || '').trim();
  const where = { workspaceId };
  const and = [];

  if (filters.status) {
    and.push({ status: { equals: filters.status, mode: 'insensitive' } });
  }

  if (filters.origin === 'ticketpulse') and.push({ origin: 'ticketpulse' });
  if (filters.origin === 'freshservice') and.push({ NOT: { origin: 'ticketpulse' } });
  if (filters.assigned === 'assigned') and.push({ NOT: { assignedTechId: null } });
  if (filters.assigned === 'unassigned') and.push({ assignedTechId: null });
  if (filters.noise === 'hide') and.push({ isNoise: false });
  if (filters.noise === 'only') and.push({ isNoise: true });
  if (filters.created && PREVIEW_CREATED_WINDOWS[filters.created]) {
    const days = PREVIEW_CREATED_WINDOWS[filters.created];
    and.push({ createdAt: { gte: new Date(now.getTime() - days * 24 * 60 * 60 * 1000) } });
  }

  if (filters.priority) {
    // QA 10-15 #1: filter on the priority the card shows (priorityLabel):
    // the assessed priority when there is one, else the FreshService number.
    // The old "assessed OR number" let Urgent (4) match an assessed-Medium
    // ticket whose raw priority was 4, and vice versa.
    and.push({
      OR: [
        { assessedPriority: { equals: filters.priority.label, mode: 'insensitive' } },
        {
          AND: [
            { OR: [{ assessedPriority: null }, { assessedPriority: '' }] },
            { priority: filters.priority.id },
          ],
        },
      ],
    });
  }

  if (trimmed) {
    const or = [
      { subject: { contains: trimmed, mode: 'insensitive' } },
      { status: { contains: trimmed, mode: 'insensitive' } },
      { category: { contains: trimmed, mode: 'insensitive' } },
      { subCategory: { contains: trimmed, mode: 'insensitive' } },
      { ticketCategory: { contains: trimmed, mode: 'insensitive' } },
      { requester: { is: { name: { contains: trimmed, mode: 'insensitive' } } } },
      { requester: { is: { email: { contains: trimmed, mode: 'insensitive' } } } },
      { assignedTech: { is: { name: { contains: trimmed, mode: 'insensitive' } } } },
      { assignedTech: { is: { email: { contains: trimmed, mode: 'insensitive' } } } },
      // 18 Oct 2026: find what the header search finds — department, the
      // internal category tree and skills, not only the FS fields.
      { department: { contains: trimmed, mode: 'insensitive' } },
      { tpSkill: { contains: trimmed, mode: 'insensitive' } },
      { tpSubskill: { contains: trimmed, mode: 'insensitive' } },
      { internalCategory: { is: { name: { contains: trimmed, mode: 'insensitive' } } } },
      { internalSubcategory: { is: { name: { contains: trimmed, mode: 'insensitive' } } } },
    ];

    // A ticket number the way people type it: TP-10194, #247711, 247711.
    const ref = trimmed.match(/^(tp-?|#)?\s*(\d{1,12})$/i);
    if (ref) {
      const digits = ref[2];
      const prefix = (ref[1] || '').toLowerCase();
      const asInt = Number.parseInt(digits, 10);
      if (prefix !== '#' && Number.isSafeInteger(asInt) && asInt <= 2147483647) {
        or.push({ AND: [{ origin: 'ticketpulse' }, { nativeNumber: asInt }] });
      }
      if (!prefix.startsWith('tp')) {
        try {
          or.push({ freshserviceTicketId: BigInt(digits) });
        } catch { /* ignore invalid bigint search */ }
      }
    }

    and.push({ OR: or });
  }

  return and.length > 0 ? { ...where, AND: and } : where;
}

/**
 * The ticket as a LIVE run sees it, for Preview (QA 10-05 #5).
 *
 * Preview kept its own hand-written copy of the ticket fields, and it fell
 * behind the live event context: no source / sourceLabel, status base, impact,
 * urgency, ticket type, custom fields, tags, group, parked state or due dates.
 * A condition on any of those (IT's "Ticket source is Email") was false in
 * every preview while the same workflow passed on real tickets, so previews
 * stopped at the first condition. The ticket block now comes from the live
 * builder (buildEventContext); Preview only adds what it always added on top.
 * Never throws: a failure falls back to the fields Preview had before.
 */
async function liveTicketFieldsForPreview(ticket, { triggerType, occurredAt }) {
  try {
    const { buildEventContext } = await import('../services/ticketLifecycleNotificationService.js');
    let tagLinks = ticket.tagLinks;
    if (!Array.isArray(tagLinks)) {
      tagLinks = await Promise.resolve()
        .then(() => prisma.ticket.findUnique({ where: { id: ticket.id }, select: { tagLinks: { select: { tag: { select: { name: true } } } } } }))
        .then((row) => row?.tagLinks || [])
        .catch(() => []);
    }
    let statusBase = null;
    try {
      const { default: statusService } = await import('../services/statusService.js');
      statusBase = await statusService.resolveBaseStatus(Number(ticket.workspaceId) || 0, ticket.status);
    } catch { statusBase = null; }
    const live = buildEventContext({
      event: { type: triggerType, occurredAt, dedupeStamp: `preview:${ticket.id}:${triggerType}:${occurredAt}` },
      ticket: { ...ticket, tagLinks },
      previousAgent: null,
      source: 'preview',
      statusBase,
    });
    return live?.ticket && typeof live.ticket === 'object' ? live.ticket : {};
  } catch (error) {
    logger.warn(`Workflow preview: live ticket fields unavailable for ticket ${ticket?.id} (preview keeps its basic fields): ${error.message}`);
    return {};
  }
}

// Exported for scripts/replay-workflow-generation.mjs (model comparison replays).
export async function buildPreviewEventContext({ ticket, triggerType }) {
  const occurredAt = ticketEventTimestamp(ticket, triggerType) || new Date().toISOString();
  const liveTicket = await liveTicketFieldsForPreview(ticket, { triggerType, occurredAt });
  const policyContext = await enrichEventContextWithNotificationPolicy({
    event: {
      type: triggerType,
      source: 'preview',
      occurredAt,
      dedupeStamp: `preview:${ticket.id}:${triggerType}:${occurredAt}`,
    },
    workspace: {
      id: ticket.workspaceId,
      name: ticket.workspace?.name || ticket.workspaceName || null,
      timezone: ticket.workspace?.defaultTimezone || 'America/Vancouver',
    },
    ticket: {
      // Everything a live run has (QA 10-05 #5); the fields below stay as they were.
      ...liveTicket,
      id: ticket.id,
      freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || ticket.freshserviceTicketId,
      // Mirror the live event context (QA 08-06 #4) so previews render the
      // origin-safe ticket number variables exactly like a real send.
      displayRef: ticketDisplayRef(ticket),
      nativeNumber: ticket.nativeNumber ?? null,
      origin: ticket.origin || 'freshservice',
      subject: ticket.subject,
      descriptionText: ticket.descriptionText,
      status: ticket.status,
      priority: ticket.priority,
      priorityLabel: priorityLabel(ticket),
      assessedPriority: ticket.assessedPriority || null,
      toEmails: emailList(ticket.toEmails),
      ccEmails: emailList(ticket.ccEmails),
      replyCcEmails: emailList(ticket.replyCcEmails),
      fwdEmails: emailList(ticket.fwdEmails),
      category: ticket.category,
      subCategory: ticket.subCategory,
      ticketCategory: ticket.ticketCategory,
      tpSkill: ticket.tpSkill,
      tpSubskill: ticket.tpSubskill,
      internalCategory: ticket.internalCategory ? {
        id: ticket.internalCategory.id,
        name: ticket.internalCategory.name,
      } : null,
      internalSubcategory: ticket.internalSubcategory ? {
        id: ticket.internalSubcategory.id,
        name: ticket.internalSubcategory.name,
      } : null,
      isNoise: ticket.isNoise === true,
      createdAt: dateIso(ticket.createdAt),
      assignedAt: dateIso(ticket.assignedAt),
      resolvedAt: dateIso(ticket.resolvedAt),
      closedAt: dateIso(ticket.closedAt),
      freshserviceUpdatedAt: dateIso(ticket.freshserviceUpdatedAt),
    },
    requester: ticket.requester ? requesterContextFromSource(ticket.requester, ticket) : null,
    assignedAgent: ticket.assignedTech ? {
      id: ticket.assignedTech.id,
      name: ticket.assignedTech.name,
      email: ticket.assignedTech.email,
    } : null,
    previousAgent: null,
  });
  return enrichEventContextWithRequesterProfile(policyContext);
}

async function buildWorkflowRoutingPreview({ workspaceId, workflow, eventContext }) {
  if (!workflow?.triggerType || !eventContext) return null;
  const workflows = await notificationWorkflowRepository.listWorkflows(workspaceId);
  const selectedId = workflow.id;
  const candidates = workflows
    .filter((candidate) => candidate.triggerType === workflow.triggerType && !candidate.archivedAt)
    .map((candidate) => (
      candidate.id === selectedId
        ? {
          ...candidate,
          ...workflow,
          draftDefinition: workflow.draftDefinition || candidate.draftDefinition,
          publishedDefinition: workflow.publishedDefinition || workflow.draftDefinition || candidate.publishedDefinition || candidate.draftDefinition,
        }
        : {
          ...candidate,
          publishedDefinition: candidate.publishedDefinition || candidate.draftDefinition,
        }
    ));
  if (!candidates.some((candidate) => candidate.id === selectedId)) {
    candidates.push({
      ...workflow,
      publishedDefinition: workflow.publishedDefinition || workflow.draftDefinition,
    });
  }
  const timing = selectWorkflowsForNotificationTiming(candidates, eventContext);
  const variants = selectWorkflowVariants(timing.selected || [], eventContext, {
    baseSuppressed: timing.suppressed || [],
  });
  const candidateById = new Map(candidates.map((candidate) => [candidate.id, candidate]));
  const workflowSummary = (id) => {
    const candidate = candidateById.get(id);
    return candidate ? {
      id: candidate.id,
      name: candidate.name,
      key: candidate.key,
      triggerType: candidate.triggerType,
      routingMode: candidate.routingMode,
      routingPriority: candidate.routingPriority,
      isDefaultVariant: candidate.isDefaultVariant === true,
    } : { id };
  };
  const ownRule = evaluateOwnRoutingRule(candidateById.get(selectedId) || workflow, eventContext);
  return {
    selectedWorkflowId: selectedId,
    wouldRunSelectedWorkflow: (variants.selectedWorkflowIds || []).includes(selectedId),
    // QA 10-20 #8: this workflow's own rule against this ticket, with the values it read.
    ownRule: {
      ...ownRule,
      fields: ownRule.fields.map((f) => ({ ...f, label: ROUTING_FIELD_LOOKUP.get(f.field)?.label || f.field })),
    },
    timingMode: timing.mode || null,
    timingReason: timing.reason || null,
    selectedWorkflowIds: variants.selectedWorkflowIds || [],
    selectedWorkflows: (variants.selectedWorkflowIds || []).map(workflowSummary),
    considered: variants.considered || [],
    matched: variants.matched || [],
    suppressed: variants.suppressed || [],
    fallbackWorkflowId: variants.fallbackWorkflowId || null,
    fallbackWorkflow: variants.fallbackWorkflowId ? workflowSummary(variants.fallbackWorkflowId) : null,
    reason: variants.reason || null,
  };
}

function truncateString(value, max = 2000) {
  if (typeof value !== 'string') return value;
  return value.length > max ? `${value.slice(0, max)}... [truncated]` : value;
}

// Rendered email bodies carry the appended action-link blocks at the END, so an 800-char
// cap silently drops them from the audit preview. Give email bodies a budget that fits a
// full rendered email (body + branding + action links); ticket descriptions stay small.
const AUDIT_EMAIL_MAX_CHARS = 20000;

function redactPayload(value) {
  if (typeof value === 'bigint') return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(redactPayload);
  if (!value || typeof value !== 'object') return truncateString(value);
  const result = {};
  for (const [key, entry] of Object.entries(value)) {
    if (['htmlBody', 'textBody'].includes(key)) {
      result[key] = sanitizeWorkflowAuditPayload(truncateString(entry, AUDIT_EMAIL_MAX_CHARS));
    } else if (['description', 'descriptionText', 'body'].includes(key)) {
      result[key] = sanitizeWorkflowAuditPayload(truncateString(entry, 800));
    } else {
      result[key] = redactPayload(entry);
    }
  }
  return sanitizeWorkflowAuditPayload(result);
}

function workflowRunWarnings(run = {}) {
  const warnings = [];
  for (const step of run.steps || []) {
    const output = step.output || {};
    if (output.duplicateDelivery === true) {
      warnings.push({
        type: 'duplicate_delivery',
        nodeId: step.nodeId || null,
        message: output.reason || 'A duplicate workflow delivery was suppressed.',
      });
    }
    if (isNoRecipientSkip(step)) {
      warnings.push({
        type: 'no_recipient',
        nodeId: step.nodeId || null,
        message: NO_RECIPIENT_MESSAGE,
      });
    }
    const llm = output.llm || (step.nodeType === 'llm_generate' ? output : null);
    if (!llm || (!llm.failed && !llm.warning && llm.guardRejected !== true)) continue;
    warnings.push({
      type: llm.guardRejected ? 'guard_rejected' : (llm.failed ? 'llm_failed' : 'llm_warning'),
      nodeId: step.nodeId || null,
      outputKey: output.outputKey || llm.outputKey || null,
      provider: llm.provider || null,
      model: llm.model || null,
      templateFallbackUsed: llm.templateFallbackUsed === true,
      message: llm.warning || llm.error || 'LLM generation did not produce a usable requester-facing email.',
    });
  }
  const duplicateDeliveries = (run.deliveries || []).filter((delivery) => (
    delivery?.payload?.duplicateDelivery === true
  ));
  for (const delivery of duplicateDeliveries) {
    warnings.push({
      type: 'duplicate_delivery',
      deliveryId: delivery.id,
      message: 'A duplicate workflow delivery was suppressed.',
    });
  }
  return warnings;
}

const WORKFLOW_HEALTH_THRESHOLDS = Object.freeze({
  duplicateSuppressionSpike7d: 10,
  providerSchemaFailures7d: 0,
  templateFallbacks7d: 0,
  guardHardBlocks7d: 0,
  payloadMinimizationFailures7d: 0,
  possibleBroaderIssueRatePct: 25,
});

function jsonText(value) {
  try {
    return JSON.stringify(value || {});
  } catch (_error) {
    return '';
  }
}

function hasTemplateFallback(output = {}) {
  return Boolean(
    output?.templateFallbackUsed
      || output?.fallbackUsed
      || output?.llm?.templateFallbackUsed
      || output?.llm?.fallbackUsed
      || output?.llm?.fallback?.used,
  );
}

function hasGuardHardBlock(output = {}) {
  const text = jsonText(output);
  return /"policyTier"\s*:\s*"hard_block"/i.test(text)
    || /"severity"\s*:\s*"hard_block"/i.test(text)
    || /"action"\s*:\s*"hard_block"/i.test(text)
    || output?.guardRejected === true
    || output?.llm?.guardRejected === true;
}

function collectSignalLevels(value, levels = []) {
  if (!value || typeof value !== 'object') return levels;
  if (Array.isArray(value)) {
    for (const item of value) collectSignalLevels(item, levels);
    return levels;
  }
  for (const [key, entry] of Object.entries(value)) {
    if (['signalLevel', 'signal_level', 'broaderIssueSignal', 'level'].includes(key) && typeof entry === 'string') {
      levels.push(entry);
      continue;
    }
    collectSignalLevels(entry, levels);
  }
  return levels;
}

function payloadMinimizationFailures(payload = {}) {
  const text = jsonText(payload);
  return [
    /"activeContact"\s*:/i.test(text),
    /"(requester|assignedAgent|previousAgent|contact)"\s*:/i.test(text),
    /data:image\/[a-z0-9.+-]+;base64,/i.test(text),
    /"[^"]*(avatar|photo)(url|image|link)?[^"]*"\s*:/i.test(text),
    /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text),
  ].filter(Boolean).length;
}

function redactRun(run) {
  const health = classifyNotificationWorkflowRun(run);
  return {
    ...run,
    auditId: formatAuditId(run.id),
    health,
    fallbackSummary: health.fallbackSummary,
    warnings: workflowRunWarnings(run),
    ticket: run.ticket ? { ...redactPayload(run.ticket), displayRef: ticketDisplayRef(run.ticket) } : run.ticket,
    eventContext: redactPayload(run.eventContext),
    steps: (run.steps || []).map((step) => ({
      ...step,
      input: redactPayload(step.input),
      output: redactPayload(step.output),
    })),
    deliveries: (run.deliveries || []).map((delivery) => ({
      ...delivery,
      // The workspace mailbox the e-mail really left from, when it differs from the
      // pinned fromAddress (22 Nov 2026). Our own address, like fromAddress, so it is
      // shown as is; the rest of the payload stays redacted.
      sentFrom: typeof delivery.payload?.sentFrom === 'string' ? delivery.payload.sentFrom : null,
      payload: redactPayload(delivery.payload),
      htmlBody: truncateString(delivery.htmlBody, AUDIT_EMAIL_MAX_CHARS),
      textBody: truncateString(delivery.textBody, AUDIT_EMAIL_MAX_CHARS),
    })),
  };
}

function auditTicketSummary(ticket) {
  if (!ticket) return null;
  return {
    id: ticket.id,
    freshserviceTicketId: ticket.freshserviceTicketId === null || ticket.freshserviceTicketId === undefined
      ? null
      : String(ticket.freshserviceTicketId),
    nativeNumber: ticket.nativeNumber ?? null,
    origin: ticket.origin || null,
    displayRef: ticketDisplayRef(ticket),
    subject: ticket.subject || null,
    status: ticket.status || null,
    priority: ticket.priority ?? null,
    assessedPriority: ticket.assessedPriority || null,
    department: ticket.requester?.department || null,
  };
}

/**
 * One row of the audit list (QA 10-15). Health, warnings and the filter facets
 * are worked out here from the step outputs; the browser gets only what the
 * run card shows. `summary: true` tells the page to load /audits/:id for the
 * detail pane (steps, rendered e-mail, LLM evidence).
 */
function auditRunListItem(run) {
  const health = run.health || classifyNotificationWorkflowRun(run);
  return {
    summary: true,
    id: run.id,
    auditId: formatAuditId(run.id),
    workspaceId: run.workspaceId,
    workflowId: run.workflowId,
    workflowVersionId: run.workflowVersionId ?? null,
    ticketId: run.ticketId ?? null,
    eventType: run.eventType,
    status: run.status,
    triggerSource: run.triggerSource || null,
    executionMode: run.executionMode,
    dryRun: run.dryRun === true,
    startedAt: run.startedAt,
    completedAt: run.completedAt || null,
    durationMs: run.durationMs ?? null,
    error: truncateString(run.error || null, 500),
    workflow: run.workflow ? {
      id: run.workflow.id,
      name: run.workflow.name,
      key: run.workflow.key,
      triggerType: run.workflow.triggerType,
      isEnabled: run.workflow.isEnabled,
      mockModeEnabled: run.workflow.mockModeEnabled,
      publishedVersion: run.workflow.publishedVersion,
      scheduleMode: run.workflow.scheduleMode ?? null,
    } : null,
    ticket: auditTicketSummary(run.ticket),
    health,
    fallbackSummary: health.fallbackSummary,
    warnings: run.warnings || workflowRunWarnings(run),
    signalLevel: signalLevelForAuditRun(run),
    provider: providerForAuditRun(run),
    // Statuses only: enough for the active-run poll and the card's step count.
    steps: (run.steps || []).map((step) => ({
      id: step.id,
      nodeId: step.nodeId,
      nodeType: step.nodeType,
      status: step.status,
    })),
    deliveries: (run.deliveries || []).map((delivery) => ({
      id: delivery.id,
      status: delivery.status,
      notificationType: delivery.notificationType || null,
      toRecipients: delivery.toRecipients || [],
      ccRecipients: delivery.ccRecipients || [],
      bccRecipients: delivery.bccRecipients || [],
      queuedAt: delivery.queuedAt || null,
      sentAt: delivery.sentAt || null,
    })),
  };
}

function firstLlmForAuditRun(run = {}) {
  const step = (run.steps || []).find((candidate) => candidate.nodeType === 'llm_generate');
  return step?.output?.llm || step?.output || null;
}

function signalLevelForAuditRun(run = {}) {
  const llm = firstLlmForAuditRun(run);
  return llm?.context?.signalLevel || llm?.context?.broaderIssueSignal || 'none';
}

function providerForAuditRun(run = {}) {
  return firstLlmForAuditRun(run)?.provider || 'none';
}

function fallbackSourceForAuditRun(run = {}) {
  const source = run.health?.fallbackSummary?.source
    || run.fallbackSummary?.source
    || firstLlmForAuditRun(run)?.templateFallbackSource
    || null;
  if (!source) return 'none';
  if (source === 'provider_timeout') return 'provider_timeout';
  if (source === 'schema_validation') return 'schema_validation';
  if (source === 'provider_or_schema') return 'provider_or_schema';
  if (source === 'provider' || source === 'workflow') return 'provider';
  return source;
}

function auditRunMatchesValue(actual, expected) {
  const normalized = String(expected || '').trim();
  if (!normalized || normalized === 'all') return true;
  return String(actual || '').trim() === normalized;
}

function auditRunMatchesFilters(run = {}, query = {}) {
  return auditRunMatchesValue(run.health?.state, query.health)
    && auditRunMatchesValue(signalLevelForAuditRun(run), query.signalLevel)
    && auditRunMatchesValue(run.eventType || run.workflow?.triggerType, query.eventType)
    && auditRunMatchesValue(run.triggerSource, query.triggerSource)
    && auditRunMatchesValue(providerForAuditRun(run), query.provider)
    && auditRunMatchesValue(fallbackSourceForAuditRun(run), query.fallbackSource);
}

function hasAuditRunPostFilters(query = {}) {
  // eventType and triggerSource are columns, so listAuditRuns filters them in SQL.
  return ['health', 'signalLevel', 'provider', 'fallbackSource']
    .some((key) => {
      const value = String(query[key] || '').trim();
      return value && value !== 'all';
    });
}

function parseAuditRunLimit(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 50;
  return Math.min(parsed, 500);
}

function parseAuditRunOffset(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function testEmailBanner(auditId) {
  const auditText = auditId ? ` Audit ID: ${auditId}.` : '';
  return `<div style="border:1px solid #bfdbfe;background:#eff6ff;color:#1e3a8a;padding:12px;margin-bottom:16px;font-family:Arial,sans-serif;font-size:13px;">Ticket Pulse workflow preview. This test email was sent only to you.${auditText}</div>`;
}

function testEmailTextPrefix(auditId) {
  return `Ticket Pulse workflow preview. This test email was sent only to you.${auditId ? ` Audit ID: ${auditId}.` : ''}`;
}

function normalizeEmailPayload(value = {}) {
  const subject = String(value.subject || '').trim();
  const html = typeof value.html === 'string' ? value.html : (typeof value.htmlBody === 'string' ? value.htmlBody : null);
  const text = typeof value.text === 'string' ? value.text : (typeof value.textBody === 'string' ? value.textBody : null);
  if (!subject && !html && !text) return null;
  return {
    subject: subject || 'Ticket Pulse notification preview',
    html: html || null,
    text: text || null,
  };
}

function emailFromWorkflowStep(step) {
  const output = step?.output || {};
  return normalizeEmailPayload(output.email)
    || normalizeEmailPayload(output.llm?.email)
    || normalizeEmailPayload(output);
}

// QA 10-15 #12: the audit re-render used the workflow's CURRENT definition,
// so a run was shown with branding, links and schedule mode it never had once
// the workflow was edited. A run pins the version that ran
// (workflowVersionId); use that definition and fall back to the current one
// only for runs without a pinned version (drafts, previews, old rows).
function definitionForAuditRun(run) {
  const pinned = run?.workflowVersion?.definition;
  if (pinned && typeof pinned === 'object') return pinned;
  return run?.workflow?.publishedDefinition || run?.workflow?.draftDefinition || {};
}

function workflowScheduleMode(workflow = {}) {
  return workflow?.publishedDefinition?.metadata?.scheduleMode
    || workflow?.draftDefinition?.metadata?.scheduleMode
    || null;
}

function scheduleModeForAuditRun(run) {
  return definitionForAuditRun(run)?.metadata?.scheduleMode
    || workflowScheduleMode(run?.workflow)
    || null;
}

function sendNodeDataForStep(run, step) {
  const definition = definitionForAuditRun(run);
  const node = (definition.nodes || []).find((candidate) => candidate.id === step?.nodeId)
    || (definition.nodes || []).find((candidate) => candidate.type === 'send_email')
    || null;
  return node?.data || {};
}

function emailBeforeStep(run, step) {
  const steps = run?.steps || [];
  const stepIndex = steps.findIndex((candidate) => candidate.id === step?.id);
  const priorSteps = stepIndex >= 0 ? steps.slice(0, stepIndex) : steps;
  return [...priorSteps].reverse()
    .map(emailFromWorkflowStep)
    .find(Boolean)
    || null;
}

// The stored audit eventContext has the after-hours on-call number redacted by
// sanitizeWorkflowAuditPayload (the activeContact object is summarized away to keep
// the historical record free of direct contact details). When we re-render for a
// test/preview email we re-resolve the live on-call contact so the emergency card
// shows the real number — exactly as an actual send would — while keeping the run's
// original availability so a holiday/after-hours run still uses the emergency layout
// even when it's re-tested during business hours.
async function restoreAfterHoursContactForReRender(eventContext) {
  const support = eventContext?.afterHoursSupport;
  if (!support || typeof support !== 'object') return eventContext;
  if (support.activeContact?.phone) return eventContext;
  try {
    const enriched = await enrichEventContextWithNotificationPolicy(eventContext);
    if (!enriched?.afterHoursSupport?.activeContact?.phone) return eventContext;
    return {
      ...enriched,
      availability: eventContext.availability || enriched.availability,
    };
  } catch {
    return eventContext;
  }
}

async function finalEmailFromSendStep(run, step) {
  // Re-render the email body (captured before the send step) through the current engine so
  // the appended action-link blocks use the CURRENT template, matching the Preview function.
  // Fall back to the stored send-step email when a re-render isn't possible.
  const baseEmail = emailBeforeStep(run, step);
  if (baseEmail && run?.workflow && run?.eventContext) {
    const rerendered = normalizeEmailPayload(await finalizeWorkflowSendEmail({
      workflow: run.workflow,
      eventContext: await restoreAfterHoursContactForReRender(run.eventContext),
      email: baseEmail,
      nodeData: sendNodeDataForStep(run, step),
      actionLinkRenderMode: 'live',
      workflowScheduleMode: scheduleModeForAuditRun(run),
      allowSignatureFailure: true,
    }));
    if (rerendered) return rerendered;
  }
  return emailFromWorkflowStep(step);
}

async function emailFromAuditRun(run) {
  // Prefer re-rendering with the current engine so the audit "send test" / preview reflects
  // the current action-link template (consistent with the Preview function). The stored
  // delivery is the historical record and is used only as a fallback.
  const sendSteps = (run?.steps || []).filter((step) => step.nodeType === 'send_email').reverse();
  for (const step of sendSteps) {
    const email = await finalEmailFromSendStep(run, step);
    if (email) return email;
  }

  const delivery = (run?.deliveries || [])
    .find((item) => item.notificationType !== 'notification_workflow_test_email')
    || null;
  const deliveryEmail = normalizeEmailPayload({
    subject: delivery?.subject,
    htmlBody: delivery?.htmlBody,
    textBody: delivery?.textBody,
  });
  if (deliveryEmail) return deliveryEmail;

  const stepPriority = ['template_render', 'llm_generate'];
  for (const nodeType of stepPriority) {
    const steps = (run?.steps || []).filter((step) => step.nodeType === nodeType).reverse();
    for (const step of steps) {
      const email = emailFromWorkflowStep(step);
      if (email) return email;
    }
  }
  return null;
}

function recipientsFromAuditRun(run) {
  const delivery = (run?.deliveries || []).find((item) => item.notificationType !== 'notification_workflow_test_email')
    || run?.deliveries?.[0]
    || null;
  if (delivery) {
    return {
      to: delivery.toRecipients || [],
      cc: delivery.ccRecipients || [],
      bcc: delivery.bccRecipients || [],
    };
  }
  const recipientStep = (run?.steps || []).find((step) => step.nodeType === 'recipient_resolver');
  return recipientStep?.output?.recipients || { to: [], cc: [], bcc: [] };
}

async function createTestEmailDelivery({
  req,
  ticket,
  run = null,
  workflow = null,
  email,
  payload = {},
}) {
  const actorEmail = requestActorEmail(req);
  if (!actorEmail) {
    throw new ValidationError('Your session does not include an email address for test delivery');
  }
  if (!email?.html && !email?.text) {
    throw new ValidationError('Preview email body is required');
  }
  const auditId = run ? formatAuditId(run.id) : null;
  const sendStep = (run?.steps || []).find((step) => step.nodeType === 'send_email');
  const sourceStep = sendStep
    || [...(run?.steps || [])].reverse().find((step) => ['template_render', 'llm_generate'].includes(step.nodeType))
    || null;

  const delivery = await prisma.notificationDelivery.create({
    data: {
      workspaceId: req.workspaceId,
      ticketId: ticket.id,
      workflowRunId: run?.id || null,
      workflowStepRunId: sourceStep?.id || null,
      channel: 'email',
      status: 'queued',
      provider: 'sendgrid',
      eventType: run?.eventType || workflow?.triggerType || null,
      notificationType: 'notification_workflow_test_email',
      assessedPriority: ticket.assessedPriority || priorityLabel(ticket) || null,
      recipient: actorEmail,
      toRecipients: [actorEmail],
      subject: `[TEST] ${email.subject || 'Ticket Pulse notification preview'}`,
      htmlBody: email.html ? `${testEmailBanner(auditId)}${email.html}` : null,
      textBody: `${testEmailTextPrefix(auditId)}\n\n${email.text || ''}`.trim(),
      dedupeKey: [
        'notification-workflow-test',
        run?.id || workflow?.id || 'workflow',
        ticket.id,
        Date.now(),
        Math.random().toString(36).slice(2),
      ].join(':').slice(0, 255),
      payload: sanitizeWorkflowAuditPayload({
        preview: true,
        actorEmail,
        workflowId: workflow?.id || run?.workflowId || null,
        auditId,
        ...payload,
      }),
    },
  });
  const result = await processDelivery(delivery);
  return { delivery, result, actorEmail, auditId };
}

/**
 * QA 11-05b #1: `hasUnpublishedChanges` (+ draftState, draftSavedAt,
 * draftSavedBy, draftSavedByName) on each workflow. Computed from what the
 * row already carries; a failure leaves the rows as they were.
 */
async function withDraftState(workflows) {
  if (typeof notificationWorkflowRepository.withDraftState !== 'function') return workflows;
  return Promise.resolve()
    .then(() => notificationWorkflowRepository.withDraftState(workflows))
    .catch(() => workflows);
}

router.get(
  '/',
  asyncHandler(async (req, res) => {
    const workflows = await withDraftState(await notificationWorkflowRepository.listWorkflows(req.workspaceId));
    // QA 10-05 #5: watch signals (noise check replaced, went quiet …) ride on
    // each row; a failure here never breaks the list.
    const signals = await import('../services/notificationWorkflowWatchService.js')
      .then(({ default: watch }) => watch.signalsForWorkspace(req.workspaceId))
      .catch(() => ({}));
    res.json({ success: true, data: workflows.map((w) => ({ ...w, watchSignals: signals?.[w.id] || [] })) });
  }),
);

router.get(
  '/health',
  asyncHandler(async (req, res) => {
    const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
    const [sendgridConfig, workflows, recentFailures, mockEnabledWorkflows, workflowAuditRuns7d, mockRuns7d, mockedDeliveries7d, mockDeliveryGroups7d, workflowStepRows7d, workflowDeliveryPayloads7d, providerFailures7d] = await Promise.all([
      settingsRepository.getSendGridConfig(),
      prisma.notificationWorkflow.groupBy({
        by: ['isEnabled'],
        where: { workspaceId: req.workspaceId },
        _count: { _all: true },
      }),
      prisma.notificationDelivery.count({
        where: {
          workspaceId: req.workspaceId,
          channel: 'email',
          status: { in: ['failed', 'failed_permanent'] },
          queuedAt: { gte: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        },
      }),
      prisma.notificationWorkflow.count({
        where: {
          workspaceId: req.workspaceId,
          mockModeEnabled: true,
        },
      }),
      prisma.notificationWorkflowRun.count({
        where: {
          workspaceId: req.workspaceId,
          executionMode: { in: ['live', 'mock'] },
          startedAt: { gte: sevenDaysAgo },
        },
      }),
      prisma.notificationWorkflowRun.count({
        where: {
          workspaceId: req.workspaceId,
          executionMode: 'mock',
          startedAt: { gte: sevenDaysAgo },
        },
      }),
      prisma.notificationDelivery.count({
        where: {
          workspaceId: req.workspaceId,
          channel: 'email',
          status: 'mocked',
          queuedAt: { gte: sevenDaysAgo },
        },
      }),
      prisma.notificationDelivery.groupBy({
        by: ['ticketId', 'eventType', 'notificationType'],
        where: {
          workspaceId: req.workspaceId,
          channel: 'email',
          status: 'mocked',
          notificationType: { not: 'notification_workflow_test_email' },
          queuedAt: { gte: sevenDaysAgo },
        },
        _count: { _all: true },
      }),
      prisma.notificationWorkflowStepRun.findMany({
        where: {
          workspaceId: req.workspaceId,
          nodeType: { in: ['send_email', 'llm_generate'] },
          startedAt: { gte: sevenDaysAgo },
        },
        select: {
          nodeType: true,
          output: true,
          run: {
            select: {
              eventType: true,
              triggerSource: true,
            },
          },
        },
      }),
      prisma.notificationDelivery.findMany({
        where: {
          workspaceId: req.workspaceId,
          workflowRunId: { not: null },
          notificationType: { not: 'notification_workflow_test_email' },
          queuedAt: { gte: sevenDaysAgo },
        },
        select: {
          id: true,
          payload: true,
        },
      }),
      prisma.aiProviderAttempt.groupBy({
        by: ['provider', 'model', 'errorClass'],
        where: {
          workspaceId: req.workspaceId,
          operation: 'notification_workflow_generation',
          status: 'failed',
          startedAt: { gte: sevenDaysAgo },
        },
        _count: { _all: true },
      }),
    ]);
    const suppressedDuplicateMap = new Map();
    for (const row of workflowStepRows7d || []) {
      if (row.nodeType !== 'send_email') continue;
      if (row.output?.duplicateDelivery !== true) continue;
      const triggerSource = row.run?.triggerSource || 'unknown';
      const eventType = row.run?.eventType || 'unknown';
      const key = `${triggerSource}:${eventType}`;
      suppressedDuplicateMap.set(key, {
        triggerSource,
        eventType,
        count: (suppressedDuplicateMap.get(key)?.count || 0) + 1,
      });
    }
    const suppressedDuplicateDeliveriesBySource7d = Array.from(suppressedDuplicateMap.values())
      .sort((a, b) => b.count - a.count || a.triggerSource.localeCompare(b.triggerSource) || a.eventType.localeCompare(b.eventType));
    const duplicateSuppressions7d = suppressedDuplicateDeliveriesBySource7d
      .reduce((sum, row) => sum + row.count, 0);
    const duplicateMockDeliveryGroups7d = (mockDeliveryGroups7d || [])
      .filter((row) => (row._count?._all || 0) > 1)
      .map((row) => ({
        ticketId: row.ticketId,
        eventType: row.eventType,
        notificationType: row.notificationType,
        count: row._count?._all || 0,
      }));
    const warnings = [];
    if (duplicateSuppressions7d >= WORKFLOW_HEALTH_THRESHOLDS.duplicateSuppressionSpike7d) {
      warnings.push({
        type: 'duplicate_suppression_spike',
        message: 'Notification workflow duplicate suppression count is above the operational threshold.',
        count: duplicateSuppressions7d,
        threshold: WORKFLOW_HEALTH_THRESHOLDS.duplicateSuppressionSpike7d,
      });
    }
    if (duplicateMockDeliveryGroups7d.length > 0) {
      warnings.push({
        type: 'duplicate_mock_delivery_groups',
        message: 'Shadow audit found duplicate ticket/event delivery groups.',
        count: duplicateMockDeliveryGroups7d.length,
      });
    }
    const llmStepRows7d = (workflowStepRows7d || []).filter((row) => row.nodeType === 'llm_generate');
    const templateFallbacks7d = llmStepRows7d.filter((row) => hasTemplateFallback(row.output)).length;
    const guardHardBlocks7d = llmStepRows7d.filter((row) => hasGuardHardBlock(row.output)).length;
    const possibleBroaderIssueCount7d = llmStepRows7d.filter((row) => (
      collectSignalLevels(row.output).includes('possible_broader_issue')
    )).length;
    const possibleBroaderIssueRate7d = llmStepRows7d.length
      ? Math.round((possibleBroaderIssueCount7d / llmStepRows7d.length) * 1000) / 10
      : 0;
    const payloadMinimizationFailureRows7d = (workflowDeliveryPayloads7d || [])
      .filter((row) => payloadMinimizationFailures(row.payload) > 0);
    if (templateFallbacks7d > WORKFLOW_HEALTH_THRESHOLDS.templateFallbacks7d) {
      warnings.push({
        type: 'template_fallback_rate',
        message: 'Notification workflow LLM generation used template fallback in the last 7 days.',
        count: templateFallbacks7d,
        threshold: WORKFLOW_HEALTH_THRESHOLDS.templateFallbacks7d,
      });
    }
    if (guardHardBlocks7d > WORKFLOW_HEALTH_THRESHOLDS.guardHardBlocks7d) {
      warnings.push({
        type: 'guard_hard_block_count',
        message: 'Requester-facing guard hard-blocks were recorded in the last 7 days.',
        count: guardHardBlocks7d,
        threshold: WORKFLOW_HEALTH_THRESHOLDS.guardHardBlocks7d,
      });
    }
    if (payloadMinimizationFailureRows7d.length > WORKFLOW_HEALTH_THRESHOLDS.payloadMinimizationFailures7d) {
      warnings.push({
        type: 'payload_minimization_failure',
        message: 'Notification workflow delivery payloads contain data that should be sanitized.',
        count: payloadMinimizationFailureRows7d.length,
        threshold: WORKFLOW_HEALTH_THRESHOLDS.payloadMinimizationFailures7d,
      });
    }
    if (possibleBroaderIssueRate7d > WORKFLOW_HEALTH_THRESHOLDS.possibleBroaderIssueRatePct) {
      warnings.push({
        type: 'possible_broader_issue_rate',
        message: 'Strict incident signals are above the operational review threshold.',
        count: possibleBroaderIssueCount7d,
        ratePct: possibleBroaderIssueRate7d,
        thresholdPct: WORKFLOW_HEALTH_THRESHOLDS.possibleBroaderIssueRatePct,
      });
    }
    const providerSchemaFailures7d = (providerFailures7d || [])
      .filter((row) => ['schema_validation', 'bad_request', 'invalid_request'].includes(row.errorClass))
      .reduce((sum, row) => sum + (row._count?._all || 0), 0);
    const providerTimeoutFailures7d = (providerFailures7d || [])
      .filter((row) => ['api_timeout', 'stream_stall'].includes(row.errorClass))
      .reduce((sum, row) => sum + (row._count?._all || 0), 0);
    const providerFailuresSummary7d = (providerFailures7d || []).map((row) => ({
      provider: row.provider || null,
      model: row.model || null,
      errorClass: row.errorClass || 'unknown',
      count: row._count?._all || 0,
    })).sort((a, b) => b.count - a.count || String(a.provider).localeCompare(String(b.provider)));
    if (providerSchemaFailures7d > 0) {
      warnings.push({
        type: 'provider_schema_failures',
        message: 'Notification workflow generation has provider/schema failures in the last 7 days.',
        count: providerSchemaFailures7d,
      });
    }
    if (providerTimeoutFailures7d > 0) {
      warnings.push({
        type: 'provider_timeout_failures',
        message: 'Notification workflow generation has provider timeout or stream-stall failures in the last 7 days.',
        count: providerTimeoutFailures7d,
      });
    }

    res.json({
      success: true,
      data: {
        provider: 'sendgrid',
        sendgridConfigured: Boolean(sendgridConfig.configured),
        sendgridMode: sendgridConfig.mode || 'missing',
        enabledWorkflows: workflows.find((row) => row.isEnabled)?._count?._all || 0,
        disabledWorkflows: workflows.find((row) => !row.isEnabled)?._count?._all || 0,
        mockEnabledWorkflows,
        workflowAuditRuns7d,
        mockRuns7d,
        mockedDeliveries7d,
        duplicateMockDeliveryGroups7d,
        suppressedDuplicateDeliveriesBySource7d,
        duplicateSuppressions7d,
        providerFailuresSummary7d,
        providerSchemaFailures7d,
        providerTimeoutFailures7d,
        notificationWorkflowHealthThresholds: WORKFLOW_HEALTH_THRESHOLDS,
        workflowQuality7d: {
          llmGenerateSteps: llmStepRows7d.length,
          templateFallbacks: templateFallbacks7d,
          guardHardBlocks: guardHardBlocks7d,
          possibleBroaderIssueCount: possibleBroaderIssueCount7d,
          possibleBroaderIssueRatePct: possibleBroaderIssueRate7d,
          payloadMinimizationFailures: payloadMinimizationFailureRows7d.length,
          payloadMinimizationFailureSampleIds: payloadMinimizationFailureRows7d.slice(0, 10).map((row) => row.id),
        },
        warnings,
        failedEmailDeliveries24h: recentFailures,
      },
    });
  }),
);

// Workspace-aware (QA 08-06 #4): the workspace's custom-field definitions are
// appended as `ticket.customFields.<key>` rows so the picker offers them.
router.get(
  '/variables',
  asyncHandler(async (req, res) => {
    let customFieldDefinitions = [];
    try {
      const { default: customFieldService } = await import('../services/customFieldService.js');
      customFieldDefinitions = await customFieldService.listDefinitions(req.workspaceId);
    } catch { /* custom fields are additive — the static catalog stands alone */ }
    res.json({ success: true, data: notificationVariableCatalog([], { customFieldDefinitions }) });
  }),
);

// Real values for free-text condition fields (14 Oct 2026). Each is one small
// indexed read over this workspace's active rows; a failure (or a partial
// test mock) leaves the field as plain free text.
const CONDITION_VALUE_LIMIT = 300;
const uniqueNames = (rows, key) => [...new Set((rows || []).map((r) => String(r?.[key] || '').trim()).filter(Boolean))].slice(0, CONDITION_VALUE_LIMIT);
const DYNAMIC_VALUE_LOOKUPS = {
  categories: (workspaceId) => prisma.competencyCategory.findMany({
    where: { workspaceId, isActive: true, parentId: null }, select: { name: true }, orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }], take: CONDITION_VALUE_LIMIT,
  }).then((rows) => uniqueNames(rows, 'name')),
  subcategories: (workspaceId) => prisma.competencyCategory.findMany({
    where: { workspaceId, isActive: true, parentId: { not: null } }, select: { name: true }, orderBy: { name: 'asc' }, take: CONDITION_VALUE_LIMIT,
  }).then((rows) => uniqueNames(rows, 'name').sort((a, b) => a.localeCompare(b))),
  tags: (workspaceId) => prisma.ticketTag.findMany({
    where: { workspaceId, isActive: true }, select: { name: true }, orderBy: { name: 'asc' }, take: CONDITION_VALUE_LIMIT,
  }).then((rows) => uniqueNames(rows, 'name')),
  'agent-names': (workspaceId) => prisma.technician.findMany({
    where: { workspaceId, isActive: true }, select: { name: true }, orderBy: { name: 'asc' }, take: CONDITION_VALUE_LIMIT,
  }).then((rows) => uniqueNames(rows, 'name')),
  'agent-emails': (workspaceId) => prisma.technician.findMany({
    where: { workspaceId, isActive: true }, select: { email: true }, orderBy: { email: 'asc' }, take: CONDITION_VALUE_LIMIT,
  }).then((rows) => uniqueNames(rows, 'email')),
  // QA 11-24 item 11: "Intake mailbox" picks one of this workspace's mailbox
  // connections (disabled ones too: older tickets came in through them). The
  // value is the address; the label adds the display name.
  mailboxes: (workspaceId) => prisma.mailboxConnection.findMany({
    where: { workspaceId }, select: { address: true, displayName: true, isEnabled: true }, orderBy: [{ isPrimary: 'desc' }, { address: 'asc' }], take: CONDITION_VALUE_LIMIT,
  }).then(async (rows) => (await import('../services/intakeMailboxService.js')).mailboxConditionOptions(rows)),
};

function conditionValueLookup(kind, workspaceId, cache) {
  if (!cache.has(kind)) {
    cache.set(kind, Promise.resolve()
      .then(() => DYNAMIC_VALUE_LOOKUPS[kind](workspaceId))
      .then((values) => (Array.isArray(values) ? values : []))
      .catch(() => []));
  }
  return cache.get(kind);
}

// Condition-field catalog for the AND/OR builder, with `dynamicOptions`
// resolved per workspace (Phase 8c): `ticket.status` serves the workspace's
// status registry instead of the canonical 4, so custom statuses are pickable.
// The frontend renders whatever this serves (static CG_FIELDS is its offline
// fallback only).
router.get(
  '/condition-fields',
  asyncHandler(async (req, res) => {
    const { CONDITION_FIELDS, CUSTOM_FIELD_CONDITION_TYPES } = await import('../services/notificationConditionModel.js');
    const { default: statusService } = await import('../services/statusService.js');
    const fields = [];
    const lookupCache = new Map();
    for (const [value, spec] of Object.entries(CONDITION_FIELDS)) {
      const field = { value, label: spec.label, type: spec.type };
      if (spec.options) field.options = spec.options;
      if (spec.dynamicOptions === 'ticket-statuses') {
        const statuses = await statusService.listStatuses(req.workspaceId);
        if (statuses.length > 0) field.options = statuses.map((s) => s.name);
      }
      // event.changedFields (TU-7): built-ins + this workspace's custom-field keys.
      if (spec.dynamicOptions === 'changed-fields') {
        try {
          const { default: customFieldService } = await import('../services/customFieldService.js');
          const definitions = await customFieldService.listDefinitions(req.workspaceId);
          field.options = [...(spec.options || []), ...definitions.map((d) => `customFields.${d.key}`)];
        } catch { /* static built-ins stand alone */ }
      }
      // 14 Oct 2026: real values for free-text fields, so "is any of" is a
      // tick list. Suggestions only — the field stays free text.
      if (DYNAMIC_VALUE_LOOKUPS[spec.dynamicOptions]) {
        const values = await conditionValueLookup(spec.dynamicOptions, req.workspaceId, lookupCache);
        if (values.length > 0) field.options = values;
      }
      fields.push(field);
    }
    // Custom fields, TYPED from their definitions (FR 08-05 Phase 1b): the
    // builder renders number/date/boolean operators + inputs from `type`, and
    // select definitions surface their options as an enum. Failure to load
    // defs never breaks the static catalog.
    try {
      const { default: customFieldService } = await import('../services/customFieldService.js');
      const definitions = await customFieldService.listDefinitions(req.workspaceId);
      for (const definition of definitions) {
        const field = {
          value: `custom:${definition.key}`,
          label: `Custom: ${definition.label}`,
          type: CUSTOM_FIELD_CONDITION_TYPES[definition.type] || 'string',
        };
        if (definition.type === 'select' && Array.isArray(definition.options) && definition.options.length > 0) {
          field.options = definition.options;
        }
        fields.push(field);
      }
    } catch { /* custom fields are additive — the static catalog stands alone */ }
    res.json({ success: true, data: fields });
  }),
);

router.get(
  '/routing/metadata',
  asyncHandler(async (req, res) => {
    const field = String(req.query.field || 'requester.regionKey').trim();
    const search = String(req.query.search || '').trim();
    const activeField = ROUTING_FIELD_LOOKUP.has(field) ? field : 'requester.regionKey';
    const tickets = await routingLookupTickets(req.workspaceId);
    const values = summarizeRoutingFieldValues(tickets, activeField, search);

    res.json({
      success: true,
      data: {
        fields: ROUTING_FIELD_METADATA,
        field: activeField,
        values,
        normalizationRules: [
          'Requester route keys prefer Entra office/city/state/country data.',
          'FreshService department/location is used when Entra does not provide a usable location.',
          'Known city and country values are converted to stable route keys such as AU-BRISBANE.',
          'Brisbane normalizes to AU-BRISBANE for both requester region and requester location.',
        ],
        sampleSize: tickets.length,
      },
    });
  }),
);

router.post(
  '/routing/preview',
  asyncHandler(async (req, res) => {
    const workflowId = parseId(req.body?.workflowId, 'workflow id');
    const workflow = await notificationWorkflowRepository.getWorkflow(req.workspaceId, workflowId);
    const ticket = await prisma.ticket.findFirst({
      where: previewContextTicketWhere(req.workspaceId, req.body || {}),
      include: {
        requester: { select: REQUESTER_PROFILE_SELECT },
        assignedTech: { select: { id: true, name: true, email: true } },
        workspace: { select: { id: true, name: true, defaultTimezone: true } },
        internalCategory: { select: { id: true, name: true } },
        internalSubcategory: { select: { id: true, name: true } },
      },
    });
    if (!ticket) throw new NotFoundError('Preview ticket not found in this workspace');

    const eventContext = await buildPreviewEventContext({
      ticket,
      triggerType: req.body?.triggerType || workflow.triggerType,
    });
    const routingWorkflow = {
      ...workflow,
      routingMode: req.body?.routingMode ?? workflow.routingMode,
      routingPriority: req.body?.routingPriority ?? workflow.routingPriority,
      routingRule: Object.prototype.hasOwnProperty.call(req.body || {}, 'routingRule')
        ? req.body.routingRule
        : workflow.routingRule,
      triggerType: req.body?.triggerType || workflow.triggerType,
    };
    const routingPreview = await buildWorkflowRoutingPreview({
      workspaceId: req.workspaceId,
      workflow: routingWorkflow,
      eventContext,
    });

    res.json({
      success: true,
      data: {
        ticket: serializePreviewTicket(ticket),
        requester: eventContext.requester || null,
        routingPreview,
      },
    });
  }),
);

router.get(
  '/signature',
  asyncHandler(async (req, res) => {
    const signature = await getWorkspaceSignature(req.workspaceId);
    res.json({ success: true, data: signature });
  }),
);

router.put(
  '/signature',
  asyncHandler(async (req, res) => {
    const signature = await upsertWorkspaceSignature(req.workspaceId, req.body || {}, requestActor(req));
    res.json({
      success: true,
      data: await getWorkspaceSignature(signature.workspaceId),
    });
  }),
);

router.get(
  '/email-blocks',
  asyncHandler(async (req, res) => {
    const blocks = await listWorkspaceEmailBlocks(req.workspaceId);
    res.json({ success: true, data: blocks });
  }),
);

router.post(
  '/email-blocks',
  asyncHandler(async (req, res) => {
    const block = await createWorkspaceEmailBlock(req.workspaceId, req.body || {}, requestActor(req));
    const blocks = await listWorkspaceEmailBlocks(req.workspaceId);
    res.status(201).json({ success: true, data: { ...blocks, selectedId: block.id } });
  }),
);

router.put(
  '/email-blocks/:blockId',
  asyncHandler(async (req, res) => {
    const block = await updateWorkspaceEmailBlock(req.workspaceId, parseId(req.params.blockId, 'email block id'), req.body || {}, requestActor(req));
    const blocks = await listWorkspaceEmailBlocks(req.workspaceId);
    res.json({ success: true, data: { ...blocks, selectedId: block.id } });
  }),
);

router.delete(
  '/email-blocks/:blockId',
  asyncHandler(async (req, res) => {
    await deleteWorkspaceEmailBlock(req.workspaceId, parseId(req.params.blockId, 'email block id'));
    const blocks = await listWorkspaceEmailBlocks(req.workspaceId);
    res.json({ success: true, data: { ...blocks, selectedId: null } });
  }),
);

router.post(
  '/email-blocks/:blockId/default',
  asyncHandler(async (req, res) => {
    const block = await setDefaultWorkspaceEmailBlock(req.workspaceId, parseId(req.params.blockId, 'email block id'), requestActor(req));
    const blocks = await listWorkspaceEmailBlocks(req.workspaceId);
    res.json({ success: true, data: { ...blocks, selectedId: block.id } });
  }),
);

router.get(
  '/after-hours-policy',
  asyncHandler(async (req, res) => {
    const policy = await getNotificationWorkflowPolicy(req.workspaceId);
    res.json({ success: true, data: policy });
  }),
);

router.put(
  '/after-hours-policy',
  asyncHandler(async (req, res) => {
    await notificationWorkflowRepository.ensureDefaultWorkflows(req.workspaceId, requestActor(req));
    const policy = await updateNotificationWorkflowPolicy(req.workspaceId, req.body || {}, requestActor(req));
    res.json({ success: true, data: policy });
  }),
);

router.post(
  '/after-hours-policy/preview',
  asyncHandler(async (req, res) => {
    const preview = await getNotificationWorkflowSchedulePreview(req.workspaceId, req.body || {});
    res.json({ success: true, data: preview });
  }),
);

router.get(
  '/llm-tools/catalog',
  asyncHandler(async (_req, res) => {
    res.json({ success: true, data: notificationLlmToolCatalog() });
  }),
);

router.get(
  '/llm-tools/policy',
  asyncHandler(async (req, res) => {
    const policy = await getNotificationLlmToolPolicy(req.workspaceId);
    res.json({ success: true, data: policy });
  }),
);

// Per-tool last-used / last-error / call count (gap plan P5 rollout tooling).
router.get(
  '/llm-tools/usage',
  asyncHandler(async (req, res) => {
    const { getNotificationToolUsage } = await import('../services/notificationWorkflowTools.js');
    res.json({ success: true, data: await getNotificationToolUsage(req.workspaceId) });
  }),
);

router.put(
  '/llm-tools/policy',
  asyncHandler(async (req, res) => {
    const policy = await updateNotificationLlmToolPolicy(req.workspaceId, req.body || {}, requestActor(req));
    res.json({ success: true, data: policy });
  }),
);

router.post(
  '/llm-tools/context-preview',
  asyncHandler(async (req, res) => {
    const ticketWhere = previewContextTicketWhere(req.workspaceId, req.body || {});
    const workflowId = req.body?.workflowId ? parseId(req.body.workflowId, 'workflow id') : null;
    const workflow = workflowId
      ? await notificationWorkflowRepository.getWorkflow(req.workspaceId, workflowId)
      : {
        id: null,
        workspaceId: req.workspaceId,
        key: 'context_preview',
        name: 'Context preview',
        triggerType: 'ticket.created',
        publishedVersion: 0,
      };
    const ticket = await prisma.ticket.findFirst({
      where: ticketWhere,
      include: {
        workspace: true,
        requester: { select: REQUESTER_PROFILE_SELECT },
        assignedTech: { select: { id: true, name: true, email: true, location: true, timezone: true } },
        internalCategory: { select: { id: true, name: true } },
        internalSubcategory: { select: { id: true, name: true } },
      },
    });
    if (!ticket) throw new NotFoundError('Context preview ticket not found in this workspace');

    const eventContext = await buildPreviewEventContext({ ticket, triggerType: workflow.triggerType || 'ticket.created' });
    const currentPolicy = await getNotificationLlmToolPolicy(req.workspaceId);
    const policyOverride = req.body?.policy
      ? normalizeNotificationLlmToolPolicy({
        ...currentPolicy,
        ...req.body.policy,
        workspaceId: req.workspaceId,
        toolSettings: {
          ...(currentPolicy.toolSettings || {}),
          ...(req.body.policy.toolSettings || {}),
          context: {
            ...(currentPolicy.toolSettings?.context || {}),
            ...(req.body.policy.toolSettings?.context || {}),
          },
          outageSignals: {
            ...(currentPolicy.toolSettings?.outageSignals || {}),
            ...(req.body.policy.toolSettings?.outageSignals || {}),
          },
          safety: {
            ...(currentPolicy.toolSettings?.safety || {}),
            ...(req.body.policy.toolSettings?.safety || {}),
          },
        },
      })
      : currentPolicy;
    const bundle = await buildNotificationLlmContext({
      workspaceId: req.workspaceId,
      workflow,
      eventContext,
      state: eventContext.state || {},
      policyOverride,
    });
    res.json({
      success: true,
      data: {
        summary: summarizeNotificationLlmContext(bundle),
        bundle,
        policy: policyOverride,
      },
    });
  }),
);

router.post(
  '/llm-tools/test-run',
  asyncHandler(async (req, res) => {
    const workflowId = parseId(req.body.workflowId, 'workflow id');
    const workflow = await notificationWorkflowRepository.getWorkflow(req.workspaceId, workflowId);
    const ticketId = parseId(req.body.ticketId, 'ticket id');
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId: req.workspaceId },
      include: {
        workspace: true,
        requester: true,
        assignedTech: true,
        internalCategory: true,
        internalSubcategory: true,
      },
    });
    if (!ticket) throw new NotFoundError('Preview ticket not found in this workspace');
    const eventContext = await buildPreviewEventContext({ ticket, triggerType: workflow.triggerType });
    const result = await notificationWorkflowEngine.executePreview({
      workflow,
      definition: linkNormalized(req.body.definition || workflow.draftDefinition),
      eventContext,
      executeLlm: true,
      forceActionLinks: req.body.forceActionLinks !== false,
    });
    const toolSteps = (result.steps || []).filter((step) => step.nodeType === 'llm_tool');
    const inlineToolEvents = Array.isArray(result.state?.llm?.toolEvents)
      ? result.state.llm.toolEvents.map((event) => ({
        nodeId: `${event.name || 'tool'}:${event.toolUseId || event.turn || ''}`,
        nodeType: 'llm_tool',
        status: event.status,
        input: event.input,
        output: event.output,
        durationMs: event.durationMs,
        error: event.error || null,
      }))
      : [];
    res.json({
      success: true,
      data: {
        ...result,
        toolSteps: toolSteps.length > 0 ? toolSteps : inlineToolEvents,
      },
    });
  }),
);

router.get(
  '/preview-tickets',
  asyncHandler(async (req, res) => {
    const page = parsePage(req.query.page);
    const pageSize = parsePageSize(req.query.pageSize, 10, 50);
    const search = String(req.query.search || '').trim();
    const filters = parsePreviewTicketFilters(req.query);
    const { status, priority } = filters;
    const where = previewTicketSearchWhere(req.workspaceId, search, filters);
    const [total, tickets] = await Promise.all([
      prisma.ticket.count({ where }),
      prisma.ticket.findMany({
        where,
        orderBy: [
          { createdAt: 'desc' },
          { freshserviceTicketId: 'desc' },
          { id: 'desc' },
        ],
        skip: (page - 1) * pageSize,
        take: pageSize,
        include: {
          requester: { select: REQUESTER_PROFILE_SELECT },
          assignedTech: { select: { name: true, email: true } },
          internalCategory: { select: { id: true, name: true } },
          internalSubcategory: { select: { id: true, name: true } },
        },
      }),
    ]);

    res.json({
      success: true,
      data: {
        items: tickets.map(serializePreviewTicket),
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
        search,
        filters: {
          status,
          priority: priority?.label || null,
          origin: filters.origin,
          assigned: filters.assigned,
          created: filters.created,
          noise: filters.noise,
        },
      },
    });
  }),
);

// Live progress for the Preview page (18 Oct 2026). A preview persists its
// run and a step row per node as it goes, so while POST /test is still
// running the page polls this for the newest preview run of the workflow
// (started at or after `since`) and paints the pipeline step by step.
// Light rows only: no input/output payloads, which arrive with /test.
router.get(
  '/preview-live',
  asyncHandler(async (req, res) => {
    const workflowId = parseId(req.query.workflowId, 'workflow id');
    const sinceRaw = req.query.since ? new Date(String(req.query.since)) : null;
    const since = sinceRaw && !Number.isNaN(sinceRaw.getTime())
      ? sinceRaw
      : new Date(Date.now() - 2 * 60 * 1000);
    const ticketId = req.query.ticketId ? Number.parseInt(req.query.ticketId, 10) : null;
    const run = await prisma.notificationWorkflowRun.findFirst({
      where: {
        workspaceId: req.workspaceId,
        workflowId,
        executionMode: 'preview',
        triggerSource: 'preview',
        startedAt: { gte: since },
        ...(Number.isFinite(ticketId) && ticketId > 0 ? { ticketId } : {}),
      },
      orderBy: { startedAt: 'desc' },
      select: {
        id: true,
        status: true,
        startedAt: true,
        completedAt: true,
        durationMs: true,
        error: true,
        steps: {
          orderBy: { id: 'asc' },
          select: {
            id: true,
            nodeId: true,
            nodeType: true,
            status: true,
            startedAt: true,
            completedAt: true,
            durationMs: true,
            error: true,
          },
        },
      },
    });
    res.json({
      success: true,
      data: run ? {
        runId: run.id,
        auditId: `TP-NWF-${run.id}`,
        status: run.status,
        startedAt: dateIso(run.startedAt),
        completedAt: dateIso(run.completedAt),
        durationMs: run.durationMs,
        error: run.error || null,
        steps: run.steps.map((step) => ({
          id: step.id,
          nodeId: step.nodeId,
          nodeType: step.nodeType,
          status: step.status,
          startedAt: dateIso(step.startedAt),
          completedAt: dateIso(step.completedAt),
          durationMs: step.durationMs,
          error: step.error || null,
        })),
        serverTime: new Date().toISOString(),
      } : { runId: null, steps: [], serverTime: new Date().toISOString() },
    });
  }),
);

router.get(
  '/runs',
  asyncHandler(async (req, res) => {
    const limit = parseAuditRunLimit(req.query.limit);
    const offset = parseAuditRunOffset(req.query.offset);
    const usesPostFilters = hasAuditRunPostFilters(req.query);
    const runs = await notificationWorkflowRepository.listAuditRuns(req.workspaceId, {
      executionMode: req.query.executionMode,
      workflowId: req.query.workflowId,
      from: req.query.from,
      to: req.query.to,
      status: req.query.status,
      department: req.query.department,
      eventType: req.query.eventType,
      triggerSource: req.query.triggerSource,
      search: req.query.search,
      limit: usesPostFilters ? 500 : limit,
      offset: usesPostFilters ? 0 : offset,
    });
    // Search runs in the database (runSearchFilter). Health, signal, provider
    // and fallback come from step outputs, so those still filter here.
    const filtered = runs
      .map((run) => {
        const health = classifyNotificationWorkflowRun(run);
        return { ...run, health, fallbackSummary: health.fallbackSummary };
      })
      .filter((run) => auditRunMatchesFilters(run, req.query));
    const page = usesPostFilters ? filtered.slice(offset, offset + limit) : filtered;
    res.json({ success: true, data: page.map(auditRunListItem) });
  }),
);

router.get(
  '/runs/departments',
  asyncHandler(async (req, res) => {
    const rows = await prisma.requester.findMany({
      where: {
        department: { not: null },
        tickets: { some: { workspaceId: req.workspaceId } },
      },
      select: { department: true },
      distinct: ['department'],
      orderBy: { department: 'asc' },
    });
    const departments = [...new Set(rows.map((row) => String(row.department || '').trim()).filter(Boolean))];
    res.json({ success: true, data: departments });
  }),
);

router.get(
  '/audits/:auditId',
  asyncHandler(async (req, res) => {
    const runId = parseAuditRunId(req.params.auditId);
    const run = await prisma.notificationWorkflowRun.findFirst({
      where: { id: runId, workspaceId: req.workspaceId },
      include: {
        workflow: {
          select: {
            id: true,
            name: true,
            key: true,
            triggerType: true,
            isEnabled: true,
            mockModeEnabled: true,
            publishedVersion: true,
          },
        },
        workflowVersion: { select: { version: true } },
        ticket: {
          select: {
            id: true,
            freshserviceTicketId: true,
            nativeNumber: true,
            origin: true,
            subject: true,
            status: true,
            priority: true,
            assessedPriority: true,
          },
        },
        steps: {
          orderBy: { startedAt: 'asc' },
        },
        deliveries: {
          orderBy: { queuedAt: 'asc' },
        },
        aiProviderAttempts: {
          // ai_provider_attempts has no created_at; ordering by it made Prisma
          // reject this query. The list never called it until QA 10-15.
          orderBy: { startedAt: 'asc' },
        },
      },
    });
    if (!run) throw new NotFoundError('Workflow audit run not found in this workspace');
    const [withMode] = await notificationWorkflowRepository.attachWorkflowScheduleModes([run]);
    res.json({ success: true, data: redactRun(withMode || run) });
  }),
);

// Returns the run's email re-rendered through the current engine (current template),
// so the audit detail "Rendered Email" preview matches the live/preview/send-test output.
// The send node (branding blocks, action links) and schedule mode come from the
// workflow version that ran, not today's definition (QA 10-15 #12).
router.get(
  '/audits/:auditId/rendered-email',
  asyncHandler(async (req, res) => {
    const runId = parseAuditRunId(req.params.auditId);
    const run = await prisma.notificationWorkflowRun.findFirst({
      where: { id: runId, workspaceId: req.workspaceId },
      include: {
        workflow: {
          select: {
            id: true,
            workspaceId: true,
            name: true,
            key: true,
            triggerType: true,
            publishedVersion: true,
            publishedDefinition: true,
            draftDefinition: true,
          },
        },
        workflowVersion: { select: { id: true, version: true, definition: true } },
        ticket: { select: { id: true, assessedPriority: true, priority: true } },
        steps: { orderBy: { startedAt: 'asc' } },
        deliveries: { orderBy: { queuedAt: 'asc' } },
      },
    });
    if (!run) throw new NotFoundError('Workflow audit run not found in this workspace');
    const email = await emailFromAuditRun(run);
    res.json({ success: true, data: email || null });
  }),
);

router.post(
  '/audits/:auditId/send-test-email',
  asyncHandler(async (req, res) => {
    const actorEmail = requestActorEmail(req);
    if (!actorEmail) {
      throw new ValidationError('Your session does not include an email address for test delivery');
    }

    const runId = parseAuditRunId(req.params.auditId);
    const run = await prisma.notificationWorkflowRun.findFirst({
      where: { id: runId, workspaceId: req.workspaceId },
      include: {
        workflow: {
          select: {
            id: true,
            workspaceId: true,
            name: true,
            key: true,
            triggerType: true,
            publishedVersion: true,
            publishedDefinition: true,
            draftDefinition: true,
          },
        },
        // Replay the version that ran, same as the audit's rendered e-mail.
        workflowVersion: { select: { id: true, version: true, definition: true } },
        ticket: {
          select: {
            id: true,
            assessedPriority: true,
            priority: true,
          },
        },
        steps: {
          orderBy: { startedAt: 'asc' },
        },
        deliveries: {
          orderBy: { queuedAt: 'asc' },
        },
      },
    });
    if (!run) throw new NotFoundError('Workflow audit run not found in this workspace');
    if (!run.ticket) throw new ValidationError('Audit run is not linked to a ticket');

    const email = await emailFromAuditRun(run);
    if (!email?.html && !email?.text) {
      throw new ValidationError('No rendered email content was captured for this audit run');
    }

    const originalRecipients = recipientsFromAuditRun(run);
    const { delivery, result, auditId } = await createTestEmailDelivery({
      req,
      ticket: run.ticket,
      run,
      workflow: run.workflow,
      email,
      payload: {
        mockAuditReplay: true,
        originalRecipients,
      },
    });

    res.json({
      success: true,
      data: {
        sentTo: actorEmail,
        deliveryId: delivery.id,
        auditId,
        originalRecipients,
        result,
      },
    });
  }),
);

// ----------------------------- One reopen path (MEGA 11-14, Part A, contract §4)

// "Try it on a past reply": the ticket's last 10 incoming requester replies.
router.get(
  '/reply-candidates',
  asyncHandler(async (req, res) => {
    const ticketId = parseId(req.query.ticketId, 'ticket id');
    const { replyCandidates } = await import('../services/replyPreviewService.js');
    res.json({ success: true, data: await replyCandidates(req.workspaceId, ticketId) });
  }),
);

// The workspace's reopen workflows and the two warnings (two at once / none).
router.get(
  '/reopen-check',
  asyncHandler(async (req, res) => {
    const { default: replyReopen } = await import('../services/requesterReplyReopenService.js');
    res.json({ success: true, data: await replyReopen.reopenCheck(req.workspaceId) });
  }),
);

// "Copy me on workflow e-mails" (16 Nov 2026): who gets a Bcc of every e-mail
// this workspace's workflows send, until when, for which workflows.
router.get(
  '/observers',
  asyncHandler(async (req, res) => {
    const { getObservers, MAX_DAYS, MAX_OBSERVERS } = await import('../services/workflowMailObserverService.js');
    const { observers } = await getObservers(req.workspaceId);
    const now = Date.now();
    res.json({
      success: true,
      data: { observers: observers.map((o) => ({ ...o, active: new Date(o.until).getTime() > now })), maxDays: MAX_DAYS, maxObservers: MAX_OBSERVERS },
    });
  }),
);

router.put(
  '/observers',
  asyncHandler(async (req, res) => {
    if (!Array.isArray(req.body?.observers)) throw new ValidationError('observers must be a list');
    const { setObservers } = await import('../services/workflowMailObserverService.js');
    const { observers } = await setObservers(req.workspaceId, req.body.observers, { actorEmail: requestActorEmail(req) });
    res.json({ success: true, data: { observers: observers.map((o) => ({ ...o, active: true })) } });
  }),
);

// Machine senders (16 Nov 2026): addresses that never get a workflow e-mail
// (BambooHR notices, Darktrace alerts, no-reply senders).
router.get(
  '/machine-senders',
  asyncHandler(async (req, res) => {
    const { getMachineSenders, entryKind, DEFAULT_ENTRIES, MAX_ENTRIES } = await import('../services/machineSenderService.js');
    const list = await getMachineSenders(req.workspaceId);
    res.json({
      success: true,
      data: { entries: list.entries.map((e) => ({ ...e, kind: entryKind(e.value) })), saved: list.saved, defaults: DEFAULT_ENTRIES, maxEntries: MAX_ENTRIES },
    });
  }),
);

router.put(
  '/machine-senders',
  asyncHandler(async (req, res) => {
    if (!Array.isArray(req.body?.entries)) throw new ValidationError('entries must be a list');
    const { setMachineSenders, cleanEntryValue, entryKind, MAX_ENTRIES } = await import('../services/machineSenderService.js');
    const bad = req.body.entries.filter((e) => !cleanEntryValue(typeof e === 'string' ? e : e?.value));
    if (bad.length) throw new ValidationError(`Not an address, domain or word: ${bad.slice(0, 3).map((e) => String(typeof e === 'string' ? e : e?.value)).join(', ')}`);
    if (req.body.entries.length > MAX_ENTRIES) throw new ValidationError(`At most ${MAX_ENTRIES} entries`);
    const list = await setMachineSenders(req.workspaceId, req.body.entries, { actorEmail: requestActorEmail(req) });
    res.json({ success: true, data: { entries: list.entries.map((e) => ({ ...e, kind: entryKind(e.value) })), saved: true } });
  }),
);

// What happens to one address (the card's "test an address" box).
router.get(
  '/machine-senders/check',
  asyncHandler(async (req, res) => {
    const address = String(req.query.address || '').trim();
    if (!address.includes('@')) throw new ValidationError('address must be an e-mail address');
    const { machineSenderMatch } = await import('../services/machineSenderService.js');
    res.json({ success: true, data: { address, matchedBy: await machineSenderMatch(req.workspaceId, address) } });
  }),
);

// "This workflow can be updated": what the upgrade would change.
router.get(
  '/:id/reopen-upgrade',
  asyncHandler(async (req, res) => {
    const workflow = await notificationWorkflowRepository.getWorkflow(req.workspaceId, parseId(req.params.id, 'workflow id'));
    const { planReopenUpgrade } = await import('../services/replyWorkflowUpgrade.js');
    const plan = planReopenUpgrade(workflow);
    res.json({ success: true, data: { available: plan.available, changes: plan.changes } });
  }),
);

// Accept it: the upgraded definition becomes the DRAFT (never published here).
router.post(
  '/:id/reopen-upgrade',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'workflow id');
    const workflow = await notificationWorkflowRepository.getWorkflow(req.workspaceId, id);
    const { planReopenUpgrade } = await import('../services/replyWorkflowUpgrade.js');
    const plan = planReopenUpgrade(workflow);
    if (!plan.available) throw new ValidationError('This workflow is already up to date');
    const saved = await notificationWorkflowRepository.saveDraft(req.workspaceId, id, { definition: plan.definition }, requestActor(req));
    logger.info(`Reopen workflow #${id} upgraded to a draft in workspace ${req.workspaceId} by ${requestActorEmail(req) || 'unknown'}: ${plan.changes.join(' ')}`);
    res.json({ success: true, data: { draftDefinition: saved.draftDefinition, changes: plan.changes } });
  }),
);

router.post(
  '/test',
  asyncHandler(async (req, res) => {
    const workflowId = parseId(req.body.workflowId, 'workflow id');
    const workflow = await notificationWorkflowRepository.getWorkflow(req.workspaceId, workflowId);
    let eventContext = req.body.eventContext || null;
    let replyPreview = null;
    if (req.body.ticketId) {
      const ticketId = parseId(req.body.ticketId, 'ticket id');
      const ticket = await prisma.ticket.findFirst({
        where: { id: ticketId, workspaceId: req.workspaceId },
        include: {
          workspace: true,
          requester: true,
          assignedTech: true,
          internalCategory: true,
          internalSubcategory: true,
        },
      });
      if (!ticket) throw new NotFoundError('Preview ticket not found in this workspace');
      eventContext = await buildPreviewEventContext({ ticket, triggerType: workflow.triggerType });
      // "Try it on a past reply" (contract §4): one real reply, as if the
      // ticket were `asStatus` (Closed by default). Preview only.
      if (workflow.triggerType === 'ticket.reply_received' && req.body.replyEntryId !== undefined && req.body.replyEntryId !== null) {
        const { prepareReplyPreview } = await import('../services/replyPreviewService.js');
        replyPreview = await prepareReplyPreview({
          workspaceId: req.workspaceId,
          ticket,
          eventContext,
          replyEntryId: req.body.replyEntryId,
          asStatus: typeof req.body.asStatus === 'string' && req.body.asStatus.trim() ? req.body.asStatus : 'Closed',
          executeLlm: req.body.executeLlm === true,
          definition: linkNormalized(req.body.definition || workflow.draftDefinition || workflow.publishedDefinition),
        });
        eventContext = replyPreview.eventContext;
      }
    }
    const routingPreview = await buildWorkflowRoutingPreview({
      workspaceId: req.workspaceId,
      workflow,
      eventContext,
    });
    // QA 10-20 #8: a preview on a real ticket honours the workflow's routing
    // rule. When the ticket does not match, nothing runs (no LLM call, no
    // audit row) and the page says why; `ignoreRouting` previews it anyway.
    if (req.body.ticketId && routingPreview?.ownRule?.present && routingPreview.ownRule.matched === false && req.body.ignoreRouting !== true) {
      res.json({
        success: true,
        data: {
          status: 'skipped',
          skipped: { reason: 'routing_rule_not_matched' },
          steps: [],
          state: {},
          warnings: [],
          routingPreview,
        },
      });
      return;
    }
    const previewDefinition = linkNormalized(req.body.definition || workflow.draftDefinition);
    const result = await notificationWorkflowEngine.executePreview({
      workflow,
      definition: previewDefinition,
      eventContext,
      executeLlm: req.body.executeLlm === true,
      forceActionLinks: req.body.forceActionLinks === true,
    });
    // QA 10-21 #10: a name that is not a variable prints nothing; say so on the run.
    const variableWarnings = await import('../services/notificationWorkflowWatchService.js')
      .then(({ lintWorkflowDefinition }) => lintWorkflowDefinition(previewDefinition)
        .filter((finding) => finding.code === 'unknown_variable')
        .map((finding) => ({ type: 'Unknown variable', message: finding.message, nodeId: finding.nodeId })))
      .catch(() => []);
    const warnings = [...(Array.isArray(result?.warnings) ? result.warnings : []), ...variableWarnings];
    let replyPreviewOut = null;
    if (replyPreview) {
      const { previewOutcome } = await import('../services/replyPreviewService.js');
      replyPreviewOut = {
        ...replyPreview.replyPreviewBase,
        ...previewOutcome({ steps: result?.steps, state: result?.state, asTerminal: replyPreview.asTerminal, replyVerdict: replyPreview.replyPreviewBase.replyVerdict }),
      };
    }
    res.json({
      success: true,
      data: {
        ...result, warnings, routingPreview: { ...routingPreview, ignoredRouting: req.body.ignoreRouting === true },
        ...(replyPreviewOut ? { replyPreview: replyPreviewOut } : {}),
      },
    });
  }),
);

router.post(
  '/test-email',
  asyncHandler(async (req, res) => {
    const actorEmail = requestActorEmail(req);
    if (!actorEmail) {
      throw new ValidationError('Your session does not include an email address for test delivery');
    }

    const subject = String(req.body?.subject || '').trim() || 'Ticket Pulse notification preview';
    const html = typeof req.body?.html === 'string' ? req.body.html : null;
    const text = typeof req.body?.text === 'string' ? req.body.text : null;
    if (!html && !text) {
      throw new ValidationError('Preview email body is required');
    }

    const workflowId = req.body?.workflowId ? parseId(req.body.workflowId, 'workflow id') : null;
    const workflow = workflowId
      ? await notificationWorkflowRepository.getWorkflow(req.workspaceId, workflowId)
      : null;
    const runId = req.body?.auditId || req.body?.previewRunId || req.body?.runId
      ? parseAuditRunId(req.body.auditId || req.body.previewRunId || req.body.runId)
      : null;
    const run = runId
      ? await prisma.notificationWorkflowRun.findFirst({
        where: { id: runId, workspaceId: req.workspaceId },
        include: {
          workflow: {
            select: {
              id: true,
              workspaceId: true,
              name: true,
              key: true,
              triggerType: true,
              publishedVersion: true,
              publishedDefinition: true,
              draftDefinition: true,
            },
          },
          steps: { orderBy: { startedAt: 'asc' } },
          deliveries: { orderBy: { queuedAt: 'asc' } },
        },
      })
      : null;
    if (runId && !run) throw new NotFoundError('Preview audit run not found in this workspace');

    const ticketId = req.body?.ticketId
      ? parseId(req.body.ticketId, 'ticket id')
      : run?.ticketId;
    if (!ticketId) {
      throw new ValidationError('Preview ticket id is required for audited test delivery');
    }
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId: req.workspaceId },
      select: { id: true, assessedPriority: true, priority: true },
    });
    if (!ticket) throw new NotFoundError('Preview ticket not found in this workspace');

    const { delivery, result, auditId } = await createTestEmailDelivery({
      req,
      ticket,
      run,
      workflow: run?.workflow || workflow,
      // The preview modal sends the exact body the admin is looking at. Preserve it
      // even when an audit id is present; audit replay has a separate endpoint.
      email: {
        subject,
        html,
        text,
      },
      payload: {
        previewRunTest: true,
      },
    });

    res.json({
      success: true,
      data: {
        sentTo: actorEmail,
        deliveryId: delivery.id,
        auditId,
        result,
      },
    });
  }),
);

router.post(
  '/deliveries/:id/retry',
  asyncHandler(async (req, res) => {
    const id = parseId(req.params.id, 'delivery id');
    const delivery = await prisma.notificationDelivery.findFirst({
      where: { id, workspaceId: req.workspaceId },
    });
    if (!delivery) throw new NotFoundError('Notification delivery not found');
    if (delivery.status === 'mocked') {
      throw new ValidationError('Shadow deliveries cannot be retried because no email was sent');
    }

    await prisma.notificationDelivery.update({
      where: { id },
      data: {
        status: 'queued',
        error: null,
      },
    });
    const updated = await prisma.notificationDelivery.findUnique({ where: { id } });
    const result = await processDelivery(updated);
    res.json({ success: true, data: result });
  }),
);

router.post(
  '/',
  asyncHandler(async (req, res) => {
    const workflow = await notificationWorkflowRepository.createWorkflowVariant(
      req.workspaceId,
      req.body || {},
      requestActor(req),
    );
    res.status(201).json({ success: true, data: workflow });
  }),
);

router.post(
  '/:id/duplicate',
  asyncHandler(async (req, res) => {
    const workflow = await notificationWorkflowRepository.duplicateWorkflowVariant(
      req.workspaceId,
      req.params.id,
      req.body || {},
      requestActor(req),
    );
    res.status(201).json({ success: true, data: workflow });
  }),
);

router.put(
  '/:id/routing',
  asyncHandler(async (req, res) => {
    const workflow = await notificationWorkflowRepository.updateWorkflowRouting(
      req.workspaceId,
      req.params.id,
      req.body || {},
      requestActor(req),
    );
    res.json({ success: true, data: workflow });
  }),
);

router.put(
  '/:id/trigger',
  asyncHandler(async (req, res) => {
    const workflow = await notificationWorkflowRepository.changeWorkflowTrigger(
      req.workspaceId,
      req.params.id,
      req.body?.triggerType,
      requestActor(req),
    );
    res.json({ success: true, data: workflow });
  }),
);

router.put(
  '/:id/archive',
  asyncHandler(async (req, res) => {
    const workflow = await notificationWorkflowRepository.setWorkflowArchived(
      req.workspaceId,
      req.params.id,
      req.body?.archived === true,
      requestActor(req),
    );
    res.json({ success: true, data: workflow });
  }),
);

router.delete(
  '/:id',
  asyncHandler(async (req, res) => {
    const result = await notificationWorkflowRepository.deleteArchivedWorkflowVariant(
      req.workspaceId,
      req.params.id,
    );
    res.json({ success: true, data: result });
  }),
);

// Installable LLM-email workflow templates. Installing creates a DISABLED
// draft variant to review + publish — templates never auto-run.
// MUST stay above the parameterized /:id routes or Express eats /templates.
router.get(
  '/templates',
  asyncHandler(async (_req, res) => {
    // Retired templates (e.g. the AI first-reply draft, replaced by Auto-help)
    // stay defined for copies already installed, but are no longer offered.
    const { installableWorkflowTemplates } = await import('../services/notificationWorkflowDefinition.js');
    res.json({
      success: true,
      data: installableWorkflowTemplates().map(({ key, name, description, triggerType }) => ({ key, name, description, triggerType })),
    });
  }),
);

router.post(
  '/templates/:key/install',
  asyncHandler(async (req, res) => {
    const { WORKFLOW_TEMPLATES, fittedTemplateDefinition } = await import('../services/notificationWorkflowDefinition.js');
    const template = WORKFLOW_TEMPLATES.find((t) => t.key === req.params.key);
    if (!template) throw new NotFoundError('Unknown workflow template');
    if (template.deprecated === true) throw new ValidationError(template.deprecatedNote || 'This template was retired');
    // QA 12-01 #2: a trigger status list ("Pending Response") the workspace
    // doesn't have is dropped, so the trigger falls back to its statusBase.
    const { default: statusService } = await import('../services/statusService.js');
    const definition = await fittedTemplateDefinition(template, async () => (await statusService.listStatuses(req.workspaceId)).map((s) => s.name));
    const workflow = await notificationWorkflowRepository.createWorkflowVariant(req.workspaceId, {
      triggerType: template.triggerType,
      name: template.name,
      description: template.description,
      definition,
      // Independent automation, not a competing email variant: additive +
      // rule-less = runs alongside the default workflow (QA 07-07 #4 — as an
      // exclusive rule-less variant it was silently suppressed forever).
      routingMode: 'additive',
    }, requestActor(req));
    res.status(201).json({ success: true, data: workflow });
  }),
);

router.get(
  '/:id',
  asyncHandler(async (req, res) => {
    const workflow = await withDraftState(await notificationWorkflowRepository.getWorkflow(req.workspaceId, req.params.id));
    res.json({ success: true, data: workflow });
  }),
);

router.get(
  '/:id/runs',
  asyncHandler(async (req, res) => {
    const runs = await notificationWorkflowRepository.listRuns(req.workspaceId, req.params.id, {
      limit: req.query.limit,
    });
    res.json({ success: true, data: runs.map(redactRun) });
  }),
);

router.put(
  '/:id/draft',
  asyncHandler(async (req, res) => {
    const workflow = await withDraftState(await notificationWorkflowRepository.saveDraft(
      req.workspaceId,
      req.params.id,
      req.body,
      requestActor(req),
    ));
    res.json({ success: true, data: workflow });
  }),
);

router.post(
  '/:id/publish',
  asyncHandler(async (req, res) => {
    const result = await notificationWorkflowRepository.publishWorkflow(
      req.workspaceId,
      req.params.id,
      req.body,
      requestActor(req),
    );
    const policy = await getNotificationWorkflowPolicy(req.workspaceId);
    if (isOffHoursWorkflow(result.workflow, policy)) {
      await updateNotificationWorkflowPolicy(req.workspaceId, {
        ...policy,
        afterHoursEnabled: result.workflow.isEnabled === true,
      }, requestActor(req));
    }
    if (result?.workflow) result.workflow = await withDraftState(result.workflow);
    res.json({ success: true, data: result });
  }),
);

/**
 * Duplicate-reminder guard (23 Sep 2026, plans/PENDING_RESPONSE_STATUS_SYNC.md):
 * while FreshService runs a workspace's pending-response process (a registry
 * status is bound to a FreshService status), a LIVE Ticket Pulse workflow on
 * requester silence would email the same requesters a second time. Warn, do
 * not block. Returns the warning text, or null.
 */
export async function duplicateReminderWarning(workspaceId, workflow) {
  if (!workflow || workflow.isEnabled !== true || workflow.mockModeEnabled === true) return null;
  if (workflow.triggerType !== 'ticket.requester_silent_for') return null;
  const { default: prisma } = await import('../services/prisma.js');
  const bound = await prisma.ticketStatusDefinition.findFirst({
    where: { workspaceId: Number(workspaceId), freshserviceStatusId: { not: null }, isActive: true },
    select: { name: true },
  }).catch(() => null);
  if (!bound) return null;
  return `FreshService already sends pending-response reminders for this workspace ("${bound.name}" is its FreshService status). With this workflow live, requesters of FreshService tickets would get both — limit it to Ticket Pulse tickets or leave it off until cut-over.`;
}

router.put(
  '/:id/mock-mode',
  asyncHandler(async (req, res) => {
    const workflow = await notificationWorkflowRepository.setWorkflowMockMode(
      req.workspaceId,
      req.params.id,
      req.body?.enabled === true,
      requestActor(req),
    );
    const warning = await duplicateReminderWarning(req.workspaceId, workflow);
    res.json({ success: true, data: workflow, ...(warning ? { warning } : {}) });
  }),
);

router.put(
  '/:id/enabled',
  asyncHandler(async (req, res) => {
    const nextEnabled = req.body?.enabled === true;
    const workflow = await notificationWorkflowRepository.setWorkflowEnabled(
      req.workspaceId,
      req.params.id,
      nextEnabled,
      requestActor(req),
    );
    const policy = await getNotificationWorkflowPolicy(req.workspaceId);
    if (isOffHoursWorkflow(workflow, policy)) {
      await updateNotificationWorkflowPolicy(req.workspaceId, {
        ...policy,
        afterHoursEnabled: workflow.isEnabled === true,
      }, requestActor(req));
    }
    const warning = await duplicateReminderWarning(req.workspaceId, workflow);
    res.json({ success: true, data: workflow, ...(warning ? { warning } : {}) });
  }),
);

// Manual ad-hoc dispatch: run THIS workflow against THIS ticket right now.
// A unique dedupe stamp means run dedupe never blocks a deliberate manual
// fire; onlyWorkflowId keeps sibling workflows on the same trigger type out.
router.post(
  '/:id/run-for-ticket/:ticketId',
  asyncHandler(async (req, res) => {
    const workflowId = parseId(req.params.id, 'workflow id');
    const ticketId = parseId(req.params.ticketId, 'ticket id');
    const workflow = await notificationWorkflowRepository.getWorkflow(req.workspaceId, workflowId);
    if (!workflow.isEnabled || !workflow.publishedVersion) {
      throw new ValidationError('Workflow must be published and enabled to run manually');
    }
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, workspaceId: req.workspaceId },
      select: { id: true },
    });
    if (!ticket) throw new NotFoundError('Ticket not found in this workspace');

    const { emitTicketEvent } = await import('../services/ticketLifecycleNotificationService.js');
    const result = await emitTicketEvent(workflow.triggerType, ticket.id, {
      source: 'manual',
      dedupeStamp: `manual:${Date.now()}:${requestActorEmail(req) || 'admin'}`,
      extra: { manual: true, byEmail: requestActorEmail(req) },
      onlyWorkflowId: workflow.id,
    });
    res.json({ success: true, data: result });
  }),
);

export default router;
