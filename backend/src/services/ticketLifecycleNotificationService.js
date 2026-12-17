import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { ticketDisplayRef, ticketSourceLabel } from '../utils/ticketOrigin.js';
import notificationWorkflowEngine from './notificationWorkflowEngine.js';
import statusService, { TERMINAL_BASE_STATUSES } from './statusService.js';
import { buildFieldsUpdatedExtra } from './ticketChangeRenderer.js';
import { resolvePublicBaseUrl, PRODUCTION_PUBLIC_URL } from '../utils/publicBaseUrl.js';
import hrLifecycleService from './hrLifecycleService.js';
import { ticketLinkUrl } from '../utils/ticketLink.js';
import { plainTextOut } from '../utils/htmlText.js';

const TERMINAL_STATUS_VALUES = new Set(['resolved', 'closed', '4', '5']);

function asNumber(value) {
  if (value === null || value === undefined) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function dateIso(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function stableTicketId(ticket) {
  return asNumber(ticket?.id)
    || ticket?.freshserviceTicketId?.toString?.()
    || ticket?.freshserviceTicketId
    || 'ticket';
}

function stableAssignmentEvidence(upsertedTicket = {}, existingTicket = null) {
  return dateIso(upsertedTicket.firstAssignedAt)
    || dateIso(upsertedTicket.assignedAt)
    || upsertedTicket.assignmentEpisodeId
    || upsertedTicket.assignmentActivityId
    || upsertedTicket.freshserviceAssignmentActivityId
    || `${asNumber(existingTicket?.assignedTechId) || 'none'}-${asNumber(upsertedTicket.assignedTechId) || 'none'}`;
}

/**
 * Workspace-less terminal heuristic (FS ints + substrings) — the pre-8c
 * behavior, kept as the fallback for raw FS payload labels and for callers
 * without a workspace resolver (deriveTicketLifecycleEvents default).
 * A custom label like "Needs Rework" is invisible to this heuristic; the
 * registry-aware resolver below handles it.
 */
function isTerminalStatus(status) {
  const value = String(status || '').trim().toLowerCase();
  if (!value) return false;
  return TERMINAL_STATUS_VALUES.has(value) || value.includes('resolved') || value.includes('closed');
}

/**
 * Registry-aware terminal check for a workspace (Phase 8c): a status is
 * terminal when its BASE is Resolved/Closed per the workspace's status
 * definitions; unknown labels keep the FS-int/substring heuristic so raw
 * FreshService payload values ('4', 'Closed') still resolve. Returns a SYNC
 * predicate so deriveTicketLifecycleEvents stays synchronous.
 */
async function workspaceTerminalResolver(workspaceId) {
  const wsId = Number(workspaceId);
  if (!Number.isFinite(wsId) || wsId <= 0) return isTerminalStatus;
  let knownTerminal = null;
  try {
    // includeInactive: retired custom statuses linger on historical rows and
    // must still resolve their base.
    const rows = await statusService.listStatuses(wsId, { includeInactive: true });
    knownTerminal = new Map(rows.map((r) => [
      r.name.toLowerCase(),
      TERMINAL_BASE_STATUSES.includes(r.baseStatus),
    ]));
  } catch {
    return isTerminalStatus; // registry unreadable → pre-8c behavior
  }
  return (status) => {
    const value = String(status || '').trim().toLowerCase();
    if (!value) return false;
    // Registry rows are AUTHORITATIVE for both directions — a non-terminal
    // custom label must not fall through to a substring match. Heuristics
    // only cover labels the registry has never seen (raw FS values).
    if (knownTerminal.has(value)) return knownTerminal.get(value);
    return isTerminalStatus(value);
  };
}

const PRIORITY_WORDS = { 1: 'Low', 2: 'Medium', 3: 'High', 4: 'Urgent' };

/**
 * Agent-facing ticket page in Ticket Pulse (QA 10-01 #10: `{{ ticket.url }}`). Given the
 * ticket itself, the short form (/it/TP-10000, 14 Oct 2026); given only an id, /tickets/<id>.
 */
export function ticketAppUrl(ticketOrId) {
  const ticket = ticketOrId && typeof ticketOrId === 'object' ? ticketOrId : { id: ticketOrId };
  if (!ticket.id) return null;
  const base = resolvePublicBaseUrl({ fallback: PRODUCTION_PUBLIC_URL }) || PRODUCTION_PUBLIC_URL;
  return ticketLinkUrl(base, ticket);
}

/**
 * QA 10-01 #9: "Priority changed" rides on the field-change event — the one
 * place that already knows a real update from Ticket Pulse's own write-back
 * echo (TP-native edits, the API and FreshService-side edits all reach it;
 * sync/mirror/AI writes are echoes and never do). Returns the event.extra for
 * ticket.priority_changed, or null when priority did not move.
 */
export function priorityChangedExtra(fieldsExtra) {
  const change = fieldsExtra?.changes?.priority;
  if (!change) return null;
  const from = Number(change.from);
  const to = Number(change.to);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from <= 0 || to <= 0 || from === to) return null;
  return {
    from,
    to,
    fromLabel: PRIORITY_WORDS[from] || String(from),
    toLabel: PRIORITY_WORDS[to] || String(to),
    raised: to > from,
    direction: to > from ? 'raised' : 'lowered',
    actorKind: fieldsExtra.actorKind || null,
    actorName: fieldsExtra.actorName || null,
    source: fieldsExtra.source || null,
    ...(fieldsExtra.workflowId ? { workflowId: fieldsExtra.workflowId } : {}),
  };
}

function emitPriorityChangedFrom(ticketId, fieldsExtra, stamp, source) {
  const extra = priorityChangedExtra(fieldsExtra);
  if (!extra) return;
  // A workflow's own priority write does not fire it (workflows must not
  // cascade into each other — the same standing rule as status_changed).
  if (extra.workflowId) return;
  Promise.resolve()
    .then(() => emitTicketEvent('ticket.priority_changed', ticketId, { source, dedupeStamp: `priority:${stamp}`, extra }))
    .catch((err) => logger.warn(`ticket.priority_changed dispatch failed for ticket ${ticketId} (non-fatal): ${err.message}`));
}

/**
 * The "Priority" condition field (ticket.priorityLabel). A FreshService ticket
 * keeps the AI's assessed level first, as before. A Ticket Pulse ticket uses
 * its own priority (QA 11-24 item 9): Ticket Pulse owns it, and an agent's
 * Low → Urgent left the field at the AI's old "Low", so a "Priority is Urgent"
 * workflow stopped at its first condition (a skipped run, hidden as machine
 * activity on the ticket).
 */
export function priorityLabel(ticket) {
  const own = PRIORITY_WORDS[Number(ticket?.priority)] || null;
  if (ticket?.origin === 'ticketpulse' && own) return own;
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

function hasPriorAssignmentEvidence(ticket) {
  if (!ticket) return false;
  return Boolean(
    asNumber(ticket.assignedTechId)
    || ticket.firstAssignedAt
    || ticket.assignedAt,
  );
}

function eventStamp(eventType, upsertedTicket, existingTicket = null) {
  if (eventType === 'ticket.created') return dateIso(upsertedTicket.createdAt) || dateIso(upsertedTicket.freshserviceUpdatedAt);
  if (eventType === 'ticket.assigned') {
    return dateIso(upsertedTicket.firstAssignedAt)
      || dateIso(upsertedTicket.assignedAt)
      || `${asNumber(existingTicket?.assignedTechId) || 'none'}-${asNumber(upsertedTicket.assignedTechId) || 'none'}`;
  }
  if (eventType === 'ticket.reassigned') {
    return dateIso(upsertedTicket.assignedAt)
      || dateIso(upsertedTicket.firstAssignedAt)
      || `${asNumber(existingTicket?.assignedTechId) || 'none'}-${asNumber(upsertedTicket.assignedTechId) || 'none'}`;
  }
  if (eventType === 'ticket.resolved_closed') {
    return dateIso(upsertedTicket.resolvedAt)
      || dateIso(upsertedTicket.closedAt)
      || dateIso(upsertedTicket.freshserviceUpdatedAt)
      || String(upsertedTicket.status || 'terminal');
  }
  if (eventType === 'ticket.status_changed') {
    // Composite of the transition + the source's own change timestamp: stable
    // across sync retries (FS re-delivers the same freshserviceUpdatedAt), and
    // unique per live TP change (updatedAt bumps on every write).
    return `${String(existingTicket?.status || '').trim()}->${String(upsertedTicket.status || '').trim()}:${
      dateIso(upsertedTicket.freshserviceUpdatedAt) || dateIso(upsertedTicket.updatedAt) || 'live'}`;
  }
  return dateIso(upsertedTicket.freshserviceUpdatedAt) || new Date().toISOString();
}

export function lifecycleNotificationFingerprint(eventType, upsertedTicket, existingTicket = null) {
  const workspaceId = asNumber(upsertedTicket?.workspaceId)
    || asNumber(existingTicket?.workspaceId)
    || 'workspace';
  const ticketId = stableTicketId(upsertedTicket) || stableTicketId(existingTicket);
  if (eventType === 'ticket.assigned') {
    return [
      workspaceId,
      eventType,
      ticketId,
      asNumber(upsertedTicket?.assignedTechId) || 'none',
      stableAssignmentEvidence(upsertedTicket, existingTicket),
    ].join(':');
  }
  if (eventType === 'ticket.reassigned') {
    return [
      workspaceId,
      eventType,
      ticketId,
      asNumber(existingTicket?.assignedTechId) || 'none',
      asNumber(upsertedTicket?.assignedTechId) || 'none',
      stableAssignmentEvidence(upsertedTicket, existingTicket),
    ].join(':');
  }
  if (eventType === 'ticket.created') {
    return [
      workspaceId,
      eventType,
      ticketId,
      dateIso(upsertedTicket?.createdAt) || eventStamp(eventType, upsertedTicket, existingTicket),
    ].join(':');
  }
  if (eventType === 'ticket.resolved_closed') {
    return [
      workspaceId,
      eventType,
      ticketId,
      dateIso(upsertedTicket?.resolvedAt)
        || dateIso(upsertedTicket?.closedAt)
        || String(upsertedTicket?.status || 'terminal'),
    ].join(':');
  }
  return [
    workspaceId,
    eventType,
    ticketId,
    eventStamp(eventType, upsertedTicket, existingTicket),
  ].join(':');
}

/**
 * FS-side field diff (TU-10). Tracked fields only — status/assignment have
 * their own events, everything else FreshService can change that a workflow
 * might care about. `undefined` on the upserted side means "not in this
 * payload" (partial list upserts) and never counts as a change.
 */
export const FS_DIFF_FIELDS = Object.freeze([
  'subject', 'priority', 'category', 'subCategory', 'ticketCategory', 'ticketType',
  'dueBy', 'frDueBy', 'groupId', 'ccEmails',
]);

function normalizeDiffValue(field, value) {
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (field === 'dueBy' || field === 'frDueBy') return dateIso(value);
  if (field === 'groupId') return String(value);
  if (field === 'ccEmails') {
    return (Array.isArray(value) ? value : []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean).sort();
  }
  if (field === 'priority') return asNumber(value);
  return String(value).trim();
}

export function diffTrackedFields(existingTicket, upsertedTicket) {
  const changes = {};
  if (!existingTicket || !upsertedTicket) return changes;
  for (const field of FS_DIFF_FIELDS) {
    const next = normalizeDiffValue(field, upsertedTicket[field]);
    if (next === undefined) continue;
    const prev = normalizeDiffValue(field, existingTicket[field]);
    if (prev === undefined) continue;
    if (JSON.stringify(prev ?? null) === JSON.stringify(next ?? null)) continue;
    changes[field] = { from: prev, to: next };
  }
  return changes;
}

export function deriveTicketLifecycleEvents(existingTicket, upsertedTicket, { isTerminal = isTerminalStatus, includeFieldDiff = false } = {}) {
  const events = [];
  if (!upsertedTicket) return events;

  if (!existingTicket) {
    events.push({
      type: 'ticket.created',
      occurredAt: dateIso(upsertedTicket.createdAt) || dateIso(upsertedTicket.freshserviceUpdatedAt) || new Date().toISOString(),
      dedupeStamp: eventStamp('ticket.created', upsertedTicket, existingTicket),
      notificationFingerprint: lifecycleNotificationFingerprint('ticket.created', upsertedTicket, existingTicket),
    });
    if (upsertedTicket.assignedTechId) {
      events.push({
        type: 'ticket.assigned',
        occurredAt: dateIso(upsertedTicket.assignedAt)
          || dateIso(upsertedTicket.firstAssignedAt)
          || dateIso(upsertedTicket.freshserviceUpdatedAt)
          || new Date().toISOString(),
        dedupeStamp: eventStamp('ticket.assigned', upsertedTicket, existingTicket),
        notificationFingerprint: lifecycleNotificationFingerprint('ticket.assigned', upsertedTicket, existingTicket),
      });
    }
    if (isTerminal(upsertedTicket.status)) {
      events.push({
        type: 'ticket.resolved_closed',
        occurredAt: dateIso(upsertedTicket.resolvedAt)
          || dateIso(upsertedTicket.closedAt)
          || dateIso(upsertedTicket.freshserviceUpdatedAt)
          || new Date().toISOString(),
        dedupeStamp: eventStamp('ticket.resolved_closed', upsertedTicket, existingTicket),
        notificationFingerprint: lifecycleNotificationFingerprint('ticket.resolved_closed', upsertedTicket, existingTicket),
      });
    }
    return events;
  }

  const oldTechId = asNumber(existingTicket.assignedTechId);
  const newTechId = asNumber(upsertedTicket.assignedTechId);
  if (newTechId && oldTechId !== newTechId) {
    const type = hasPriorAssignmentEvidence(existingTicket) ? 'ticket.reassigned' : 'ticket.assigned';
    events.push({
      type,
      occurredAt: dateIso(upsertedTicket.assignedAt)
        || dateIso(upsertedTicket.firstAssignedAt)
        || dateIso(upsertedTicket.freshserviceUpdatedAt)
        || new Date().toISOString(),
      dedupeStamp: eventStamp(type, upsertedTicket, existingTicket),
      notificationFingerprint: lifecycleNotificationFingerprint(type, upsertedTicket, existingTicket),
    });
  }

  if (!isTerminal(existingTicket.status) && isTerminal(upsertedTicket.status)) {
    events.push({
      type: 'ticket.resolved_closed',
      occurredAt: dateIso(upsertedTicket.resolvedAt)
        || dateIso(upsertedTicket.closedAt)
        || dateIso(upsertedTicket.freshserviceUpdatedAt)
        || new Date().toISOString(),
      dedupeStamp: eventStamp('ticket.resolved_closed', upsertedTicket, existingTicket),
      notificationFingerprint: lifecycleNotificationFingerprint('ticket.resolved_closed', upsertedTicket, existingTicket),
    });
  }

  // Any status transition fires ticket.status_changed — for BOTH origins.
  // (Previously only TP-native in-app changes emitted this, so FS-synced
  // transitions like Open→Pending never triggered workflows.) The from/to pair
  // rides on event.extra for conditions. resolved_closed above still fires for
  // terminal transitions; they are distinct trigger types.
  const oldStatus = String(existingTicket.status || '').trim();
  const newStatus = String(upsertedTicket.status || '').trim();
  if (oldStatus && newStatus && oldStatus !== newStatus) {
    events.push({
      type: 'ticket.status_changed',
      occurredAt: dateIso(upsertedTicket.resolvedAt)
        || dateIso(upsertedTicket.closedAt)
        || dateIso(upsertedTicket.freshserviceUpdatedAt)
        || new Date().toISOString(),
      dedupeStamp: eventStamp('ticket.status_changed', upsertedTicket, existingTicket),
      notificationFingerprint: lifecycleNotificationFingerprint('ticket.status_changed', upsertedTicket, existingTicket),
      extra: { from: oldStatus, to: newStatus },
    });

    // FR 09-11 #4: a first-class "ticket reopened" trigger. This was already
    // expressible as status_changed + the `event.reopened` condition, but no
    // admin ever found it — QA asked for the trigger by name. Fires on any
    // terminal -> non-terminal transition, whatever caused it (a requester
    // reply through the seeded reopen workflow, an agent, the API, FS sync);
    // `extra.from`/`extra.to` say which statuses, so "only from Closed" stays
    // expressible. Deliberately NOT fired for Open -> Pending or on create.
    if (isTerminal(oldStatus) && !isTerminal(newStatus)) {
      events.push({
        type: 'ticket.reopened',
        occurredAt: dateIso(upsertedTicket.freshserviceUpdatedAt)
          || dateIso(upsertedTicket.updatedAt)
          || new Date().toISOString(),
        dedupeStamp: eventStamp('ticket.reopened', upsertedTicket, existingTicket),
        notificationFingerprint: lifecycleNotificationFingerprint('ticket.reopened', upsertedTicket, existingTicket),
        extra: { from: oldStatus, to: newStatus, reopened: true },
      });
    }
  }

  // FS-side field changes (TU-10, opt-in per trigger node via
  // includeFreshserviceChanges): raw diff here; emitTicketLifecycleNotifications
  // applies the echo guards + actor lookup and renders the payload.
  if (includeFieldDiff) {
    const changes = diffTrackedFields(existingTicket, upsertedTicket);
    const changedFields = Object.keys(changes);
    if (changedFields.length) {
      const stampAt = dateIso(upsertedTicket.freshserviceUpdatedAt) || dateIso(upsertedTicket.updatedAt) || 'live';
      const stamp = `fields:${stableTicketId(upsertedTicket)}:fs:${stampAt}:${changedFields.join(',')}`;
      events.push({
        type: 'ticket.fields_updated',
        occurredAt: dateIso(upsertedTicket.freshserviceUpdatedAt) || new Date().toISOString(),
        dedupeStamp: stamp,
        notificationFingerprint: `${asNumber(upsertedTicket.workspaceId) || asNumber(existingTicket?.workspaceId) || 'workspace'}:ticket.fields_updated:${stamp}`,
        extra: { changes, changedFields, actorKind: 'freshservice', source: 'freshservice_sync' },
      });
    }
  }

  return events;
}

const FS_ECHO_WINDOW_MS = 10 * 60 * 1000;
const TP_OWNED_FS_FIELDS = new Set(['category', 'subCategory', 'ticketCategory', 'tpSkill', 'tpSubskill']);
// A write-back that touched any of these covers the FS category family.
const WRITE_BACK_CATEGORY_KEYS = new Set(['category', 'subCategory', 'ticketCategory', 'internalCategoryId', 'internalSubcategoryId', 'tpSkill', 'tpSubskill']);

/**
 * Echo guard 1 (TU-10): a field set Ticket Pulse itself just wrote to
 * FreshService (fs_write_back audit row ≤10 min) comes back through the sync
 * as an FS-side "change" — it is our own echo, not an update.
 */
async function isFsWriteBackEcho(ticketId, changedFields) {
  try {
    const row = await prisma.ticketActivity.findFirst({
      where: { ticketId, activityType: 'fs_write_back', performedAt: { gte: new Date(Date.now() - FS_ECHO_WINDOW_MS) } },
      orderBy: { performedAt: 'desc' },
      select: { details: true },
    });
    const written = row?.details?.changes && typeof row.details.changes === 'object' ? Object.keys(row.details.changes) : null;
    if (!written || !written.length) return false;
    const writtenSet = new Set(written);
    const categoryWritten = written.some((k) => WRITE_BACK_CATEGORY_KEYS.has(k));
    return changedFields.every((f) => writtenSet.has(f) || (categoryWritten && WRITE_BACK_CATEGORY_KEYS.has(f)));
  } catch {
    return false; // attribution is best-effort — never suppress on a lookup error
  }
}

/**
 * Who changed it in FreshService? Latest cached FS activity line around the
 * FS updated_at (±10 min). Mirrors syncService._resolveFsActor's fallback
 * lane without importing the sync (this module must stay sync-free).
 */
async function resolveFsFieldActor(ticketId, upsertedTicket) {
  try {
    const at = upsertedTicket?.freshserviceUpdatedAt ? new Date(upsertedTicket.freshserviceUpdatedAt).getTime() : Date.now();
    const rows = await prisma.ticketThreadEntry.findMany({
      where: {
        ticketId,
        source: 'freshservice_activity',
        occurredAt: { gte: new Date(at - FS_ECHO_WINDOW_MS), lte: new Date(at + FS_ECHO_WINDOW_MS) },
      },
      orderBy: { occurredAt: 'desc' },
      take: 5,
      select: { actorName: true, content: true },
    });
    const hit = rows.find((r) => r.actorName);
    return hit?.actorName || null;
  } catch {
    return null;
  }
}

/**
 * Turn the raw FS diff event into the full fields_updated payload, or null
 * when the echo guards say it was Ticket Pulse's own write coming back.
 */
async function finalizeFsFieldsUpdatedEvent(event, ticket, upsertedTicket) {
  const raw = event.extra?.changes || {};
  const changedFields = Object.keys(raw);
  if (!changedFields.length) return null;
  if (await isFsWriteBackEcho(ticket.id, changedFields)) return null;
  const actorName = await resolveFsFieldActor(ticket.id, upsertedTicket);
  let changes = raw;
  // Echo guard 2: "Ticket Pulse" acting in FreshService is our AI write-back
  // of the TP category fields — drop those and keep only genuine FS edits.
  if (String(actorName || '').trim().toLowerCase() === 'ticket pulse') {
    changes = Object.fromEntries(Object.entries(raw).filter(([field]) => !TP_OWNED_FS_FIELDS.has(field)));
    if (!Object.keys(changes).length) return null;
  }
  return buildFieldsUpdatedExtra({
    ticket,
    changes,
    actorKind: 'freshservice',
    actorName: actorName || 'FreshService',
    actorEmail: null,
    source: 'freshservice_sync',
    reopened: false,
  });
}

async function hydrateTicket(ticketId) {
  return prisma.ticket.findUnique({
    where: { id: ticketId },
    include: {
      workspace: true,
      requester: true,
      assignedTech: true,
      internalCategory: true,
      internalSubcategory: true,
      tagLinks: { select: { tag: { select: { name: true } } } },
    },
  });
}

async function hydratePreviousAgent(existingTicket) {
  if (!existingTicket?.assignedTechId) return null;
  return prisma.technician.findUnique({
    where: { id: existingTicket.assignedTechId },
    select: {
      id: true,
      name: true,
      email: true,
    },
  });
}


// Compact webhook payload from an event context (gap plan 2 P3) — enough for
// integrations to react without a follow-up read; full detail via /api/v1.
// Carries the internal taxonomy NAMES + customFields (FR 08-05 Phase 1b) so
// API senders can see their intake enrichment round-trip.
export function webhookPayloadFromContext(eventContext) {
  const t = eventContext.ticket || {};
  return {
    ticket: {
      id: t.id,
      // The ref people and integrators see: TP-<native number> for a TP-born
      // ticket, #<FS number> for an FS-born one. (Sandbox acceptance 14 Sep:
      // deliveries said "TP-44533" for the ticket every read called TP-1298.)
      ref: t.displayRef
        || (t.nativeNumber !== null && t.nativeNumber !== undefined ? `TP-${t.nativeNumber}`
          : t.freshserviceTicketId ? `#${t.freshserviceTicketId}` : `TP-${t.id}`),
      subject: t.subject,
      status: t.status,
      statusBase: t.statusBase ?? null,
      priority: t.priority,
      origin: t.origin,
      tags: t.tags || [],
      category: t.internalCategory?.name || null,
      subcategory: t.internalSubcategory?.name || null,
      customFields: t.customFields || {},
      // Simorgh D3/E2: correlation keys and resolution details on every event.
      externalRef: t.externalRef || null,
      externalReferences: Array.isArray(t.externalReferences) ? t.externalReferences : [],
      // FreshService exit (25 Nov 2026): the old "#<FS number>" of a ticket
      // adopted from FreshService; null on every other ticket.
      formerRef: t.formerRef || null,
      // ContinuIT B1: the agreed due date rides every lifecycle event.
      dueBy: t.dueBy ? new Date(t.dueBy).toISOString() : null,
      resolvedAt: t.resolvedAt ? new Date(t.resolvedAt).toISOString() : null,
      closedAt: t.closedAt ? new Date(t.closedAt).toISOString() : null,
      firstAssignedAt: t.firstAssignedAt ? new Date(t.firstAssignedAt).toISOString() : null,
      resolutionTimeSeconds: t.resolutionTimeSeconds ?? null,
      resolutionReason: t.resolutionReason || null,
      resolutionNote: t.resolutionNote || null,
      resolvedByKind: t.resolvedByKind || null,
    },
    requester: eventContext.requester ? { name: eventContext.requester.name, email: eventContext.requester.email } : null,
    // Simorgh D4: a name alone cannot be resolved to a person; carry the id
    // and email so the consumer can match `GET /agents`.
    assignedAgent: eventContext.assignedAgent ? {
      name: eventContext.assignedAgent.name,
      email: eventContext.assignedAgent.email || null,
      technicianId: eventContext.assignedAgent.id ?? null,
    } : null,
    // Who performed the event (Simorgh D3) — present on the status family.
    actor: eventContext.event?.extra?.actor || null,
    extra: plainTextExtra(eventContext.event?.extra),
  };
}

// event.extra fields that are documented as plain text (4.4.81), each with the
// extra field holding its HTML companion when an event carries one. A stored
// value that really is markup goes out as plain text (plainTextOut: checked
// against the companion, else the strict trigger); the event the workflows and
// Teams read is not changed — this is a copy for the webhook.
const PLAIN_TEXT_EXTRA_KEYS = Object.freeze({
  bodyText: 'bodyHtml', content: 'bodyHtml', descriptionText: 'description',
  text: null, snippet: null, preview: null, excerpt: null, noteText: null, replyText: null,
});
export function plainTextExtra(extra) {
  if (!extra || typeof extra !== 'object') return extra || null;
  // A freshly written note / reply (ticketService) marks its text as already
  // plain: derived from the HTML, or kept as typed. Passed through untouched.
  if (extra.bodyTextIsPlain === true) return extra;
  let out = extra;
  for (const [key, companionKey] of Object.entries(PLAIN_TEXT_EXTRA_KEYS)) {
    const value = extra[key];
    if (typeof value !== 'string') continue;
    const companion = companionKey && typeof extra[companionKey] === 'string' ? extra[companionKey] : null;
    const next = plainTextOut(value, companion);
    if (next === value) continue;
    if (out === extra) out = { ...extra };
    out[key] = next;
  }
  return out;
}

// Teams notifications (plans/TEAMS_NOTIFICATIONS_PLAN.md) — fire-and-forget.
async function dispatchTeamsNotifications(eventContext) {
  try {
    const { default: teamsNotificationService } = await import('./teamsNotificationService.js');
    teamsNotificationService.onTicketEvent(eventContext);
  } catch { /* notifications never break the pipeline */ }
  // The same events to the person's own phone or browser (12 Oct 2026).
  try {
    const { default: webPushService } = await import('./webPushService.js');
    webPushService.onTicketEvent(eventContext);
  } catch { /* notifications never break the pipeline */ }
}

/**
 * Personal API keys (4.4.05): a status-family event that resolves or closes
 * the ticket gets `extra.resolvedVia` (e.g. 'personal_key'). Additive; never on
 * other events or on a move to an open status. Exported for tests.
 */
export function stampResolvedVia(event, resolvedVia) {
  if (!resolvedVia || !event?.extra) return event;
  const resolving = event.type === 'ticket.resolved_closed'
    || (event.type === 'ticket.status_changed' && ['Resolved', 'Closed'].includes(event.extra.toBase));
  if (resolving) event.extra.resolvedVia = resolvedVia;
  return event;
}

async function dispatchLifecycleWebhook(eventContext) {
  try {
    const { dispatchWebhookEvent } = await import('./webhookDispatchService.js');
    dispatchWebhookEvent(eventContext.workspace?.id, eventContext.event?.type, webhookPayloadFromContext(eventContext));
  } catch { /* integrations never break the pipeline */ }
}

// A new requester reply may shift their tone — re-classify sentiment
// (debounced; gap plan 2 P5.1). A new ticket is classified too (QA 09-25 #5)
// on a short delay: a workflow that needs the value (AI e-mail, sentiment
// condition) awaits a fresh classification itself and cancels this timer.
// Fire-and-forget like the webhook dispatch.
const NEW_TICKET_SENTIMENT_DELAY_MS = 5_000;
export async function maybeRefreshSentiment(eventContext) {
  const type = eventContext.event?.type;
  if (type !== 'ticket.reply_received' && type !== 'ticket.created') return;
  if (type === 'ticket.created' && eventContext.ticket?.isNoise === true) return;
  try {
    // Review N2: classify a NEW ticket only when an enabled ticket.created
    // workflow reads sentiment or writes with AI (cached; error = no).
    if (type === 'ticket.created') {
      const wsId = eventContext.workspace?.id;
      // Arrival mail moved to "Ticket ready" (30 Sep 2026) still wants the
      // new ticket's sentiment classified early.
      const readers = await Promise.all(['ticket.created', 'ticket.ready'].map((t) => Promise
        .resolve(notificationWorkflowEngine.workspaceHasSentimentReader?.(wsId, t))
        .catch(() => false)));
      if (!readers.includes(true)) return;
    }
    const { default: ticketSentimentService } = await import('./ticketSentimentService.js');
    if (type === 'ticket.created') {
      ticketSentimentService.scheduleRefresh(eventContext.ticket?.id, eventContext.workspace?.id, NEW_TICKET_SENTIMENT_DELAY_MS);
    } else {
      ticketSentimentService.scheduleRefresh(eventContext.ticket?.id, eventContext.workspace?.id);
    }
  } catch { /* sentiment is an annotation, never a pipeline step */ }
}

/**
 * How a ticket came to exist (Phase RL, RL-6) — a workflow condition field
 * (`ticket.createdVia`) so "Ticket arrived" acks can tell an app-created
 * ticket from an email one, a hold-queue resolution (`held_reply`), an
 * agent's Cc intake (`agent_cc`), a forwarded mail (`forward`) or an FS
 * sync-in. Explicit value from the create path wins; otherwise derived from
 * the dispatch source + arrival channel.
 *   app | email | api | freshservice_sync | held_reply | agent_cc | forward
 */
export const TICKET_CREATED_VIA = Object.freeze(['app', 'email', 'api', 'freshservice_sync', 'held_reply', 'agent_cc', 'forward']);

export function deriveCreatedVia(ticket, { source = null, createdVia = null } = {}) {
  const explicit = String(createdVia || ticket?.createdVia || '').trim();
  if (TICKET_CREATED_VIA.includes(explicit)) return explicit;
  if (String(source || '') === 'freshservice_sync' || (ticket?.origin && ticket.origin !== 'ticketpulse')) return 'freshservice_sync';
  const channel = Number(ticket?.source);
  if (channel === 1) return 'email';
  if (channel === 100 || channel === 101) return 'api';
  return 'app';
}

export function buildEventContext({ event, ticket, previousAgent, source, statusBase = null, createdVia = null }) {
  return {
    event: {
      type: event.type,
      source,
      occurredAt: event.occurredAt,
      dedupeStamp: event.dedupeStamp,
      notificationFingerprint: event.notificationFingerprint,
      ...(event.extra ? { extra: event.extra } : {}),
    },
    workspace: {
      id: ticket.workspaceId,
      name: ticket.workspace?.name || ticket.workspaceName || null,
      timezone: ticket.workspace?.defaultTimezone || 'America/Vancouver',
    },
    ticket: {
      id: ticket.id,
      freshserviceTicketId: ticket.freshserviceTicketId?.toString?.() || ticket.freshserviceTicketId,
      // Human-facing reference (QA 08-06 #4): "TP-1070" for TP-born tickets,
      // "#225001" for FS-born — the number templates should print.
      displayRef: ticketDisplayRef(ticket),
      // QA 10-01 #10: the agent-facing link to the ticket in Ticket Pulse
      // (webhooks, Teams posts, agent mail). Requesters get publicStatusUrl.
      url: ticketAppUrl(ticket),
      nativeNumber: ticket.nativeNumber ?? null,
      subject: ticket.subject,
      descriptionText: ticket.descriptionText,
      status: ticket.status,
      // Base status (Phase 8c): the label's canonical base per the workspace
      // registry, so conditions can match "any Pending-base status" without
      // enumerating custom labels.
      statusBase,
      priority: ticket.priority,
      priorityLabel: priorityLabel(ticket),
      impact: ticket.impact ?? null,
      urgency: ticket.urgency ?? null,
      // Requester sentiment (P5.1) — requester state only, team-safe.
      sentiment: ticket.sentiment || null,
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
      // Integration keys (Simorgh D3/E2): the caller's own reference and the
      // FreshService mirror id, so a consumer can correlate without a lookup.
      externalRef: ticket.externalRef || null,
      externalReferences: ticket.freshserviceTicketId
        ? [{ system: 'FRESHSERVICE', id: String(ticket.freshserviceTicketId) }]
        : [],
      // FreshService exit (25 Nov 2026): set only on a ticket adopted from FreshService.
      formerRef: ticket.mirrorState === 'adopted' && ticket.freshserviceTicketId ? `#${String(ticket.freshserviceTicketId)}` : null,
      firstAssignedAt: ticket.firstAssignedAt || null,
      resolutionTimeSeconds: ticket.resolutionTimeSeconds ?? null,
      resolutionReason: ticket.resolutionReason || null,
      resolutionNote: ticket.resolutionNote || null,
      resolvedByKind: ticket.resolvedByKind || null,
      // DS hand-over (Nov 2026): the team it was handed over to; '' when it was not.
      handedOverTo: ticket.handedOverTo || '',
      internalSubcategory: ticket.internalSubcategory ? {
        id: ticket.internalSubcategory.id,
        name: ticket.internalSubcategory.name,
      } : null,
      // FS group id (string — BigInt) so `watchers` recipients can resolve
      // group-scoped watch subscriptions (TU-8).
      groupId: ticket.groupId === null || ticket.groupId === undefined ? null : String(ticket.groupId),
      isNoise: ticket.isNoise === true,
      // Parked (plans/PARKED_BUILD_PLAN.md)
      isParked: Boolean(ticket.parkedUntil),
      parkKind: ticket.parkKind || null,
      parkedUntil: ticket.parkedUntil ? new Date(ticket.parkedUntil).toISOString() : null,
      origin: ticket.origin || 'freshservice',
      // Phase RL (RL-6): app | email | api | freshservice_sync | held_reply | agent_cc | forward
      createdVia: deriveCreatedVia(ticket, { source, createdVia }),
      // Arrival channel (QA 07-07 #1): numeric code + friendly label
      // ("Email", "Portal", "Phone", "API", "Agent"…) for conditions.
      source: ticket.source ?? null,
      sourceLabel: ticketSourceLabel(ticket.source),
      // Per-workspace ticket type ("Incident", "Case", …) for conditions.
      ticketType: ticket.ticketType || null,
      customFields: ticket.customFields || {},
      // Tag NAMES (lowercased for case-insensitive condition matching); also
      // exposed to templates as {{ ticket.tags }}.
      tags: (ticket.tagLinks || []).map((l) => l.tag?.name).filter(Boolean).map((n) => n.toLowerCase()),
      createdAt: dateIso(ticket.createdAt),
      assignedAt: dateIso(ticket.assignedAt),
      resolvedAt: dateIso(ticket.resolvedAt),
      closedAt: dateIso(ticket.closedAt),
      dueBy: dateIso(ticket.dueBy),
      frDueBy: dateIso(ticket.frDueBy),
      freshserviceUpdatedAt: dateIso(ticket.freshserviceUpdatedAt),
    },
    requester: ticket.requester ? {
      id: ticket.requester.id,
      name: ticket.requester.name,
      email: ticket.requester.email,
      // Simorgh A4: the recipient resolver drops an unattended requester.
      unattended: ticket.requester.unattended === true,
    } : null,
    assignedAgent: ticket.assignedTech ? {
      id: ticket.assignedTech.id,
      name: ticket.assignedTech.name,
      email: ticket.assignedTech.email,
    } : null,
    previousAgent: previousAgent ? {
      id: previousAgent.id,
      name: previousAgent.name,
      email: previousAgent.email,
    } : null,
  };
}

/**
 * Rehydrate a REDACTED event context so a parked run can resume with real
 * addresses (QA 09-03, TP-1221).
 *
 * Run records store the context through `sanitizeWorkflowAuditPayload`, which
 * replaces `requester` / `assignedAgent` / `previousAgent` and every address
 * list with `has…` booleans. A coalesced "Ticket updated" run parks for a few
 * minutes and then resumes from that stripped copy, so `assigned_agent`
 * resolved to nothing and the mail was skipped with "No recipient email
 * address resolved" — and, for the same reason, the editing agent was no
 * longer excluded from their own change mail.
 *
 * The identities are read back from the database instead of being stored a
 * second time in the run row: the ticket carries the requester, the assignee
 * and the address lists; `event.extra.auditRowId` carries the editor; the
 * previous agent (assignment events behind a delay node) rides `hints` as a
 * plain id. Everything else in the stored context — action URLs, availability,
 * routing, policy — is preserved as-is.
 *
 * Never throws: an unresolvable ticket returns the stored context unchanged,
 * which is exactly today's behaviour.
 */
export async function restoreRedactedEventContext(storedContext, hints = {}) {
  if (!storedContext || typeof storedContext !== 'object') return storedContext;
  const ticketId = Number(hints?.ticketId ?? storedContext.ticket?.id) || null;
  if (!ticketId) return storedContext;
  let ticket = null;
  try {
    ticket = await hydrateTicket(ticketId);
  } catch (err) {
    logger.warn(`Resume context rehydrate failed for ticket ${ticketId} (using stored copy): ${err.message}`);
    return storedContext;
  }
  if (!ticket) return storedContext;

  let previousAgent = null;
  const previousAgentId = Number(hints?.previousAgentId) || null;
  if (previousAgentId) {
    previousAgent = await prisma.technician.findUnique({
      where: { id: previousAgentId },
      select: { id: true, name: true, email: true },
    }).catch(() => null);
  }

  const fresh = buildEventContext({
    event: storedContext.event || {},
    ticket,
    previousAgent,
    source: storedContext.event?.source || null,
  });

  // The editing agent, for the "don't mail me about my own edit" exclusion.
  let actorEmail = null;
  const auditRowId = Number(hints?.auditRowId ?? storedContext.event?.extra?.auditRowId) || null;
  if (auditRowId) {
    const row = await prisma.ticketActivity.findUnique({
      where: { id: auditRowId },
      select: { details: true },
    }).catch(() => null);
    const candidate = row?.details?.actorEmail;
    if (typeof candidate === 'string' && candidate.includes('@')) actorEmail = candidate;
  }

  const event = storedContext.event ? { ...storedContext.event } : null;
  if (event && event.extra && typeof event.extra === 'object' && actorEmail && !event.extra.actorEmail) {
    event.extra = { ...event.extra, actorEmail };
  }

  return {
    ...storedContext,
    ...(event ? { event } : {}),
    requester: fresh.requester,
    assignedAgent: fresh.assignedAgent,
    previousAgent: fresh.previousAgent,
    ticket: {
      ...(storedContext.ticket || {}),
      toEmails: fresh.ticket.toEmails,
      ccEmails: fresh.ticket.ccEmails,
      replyCcEmails: fresh.ticket.replyCcEmails,
      fwdEmails: fresh.ticket.fwdEmails,
    },
  };
}

/**
 * Every status writer that reports here (native edits, FS sync, mirror-back,
 * pipeline close/assign) feeds the reopen counter. ticketReopenService applies
 * the 10-minute flip rule; this never throws and never blocks the caller on a
 * bookkeeping failure.
 */
async function trackReopenState(existingTicket, upsertedTicket) {
  try {
    const from = String(existingTicket?.status || '').trim();
    const to = String(upsertedTicket?.status || '').trim();
    const ticketId = asNumber(upsertedTicket?.id) || asNumber(existingTicket?.id);
    if (!existingTicket || !from || !to || from === to || !ticketId) return;
    const { default: ticketReopenService } = await import('./ticketReopenService.js');
    await ticketReopenService.observeStatusTransition({
      ticketId,
      workspaceId: asNumber(upsertedTicket?.workspaceId) || asNumber(existingTicket?.workspaceId),
      from,
      to,
      at: new Date(),
    });
  } catch (err) {
    logger.warn(`Reopen tracking skipped (non-fatal): ${err.message}`);
  }
}

/**
 * Skills learner (QA 10-09 item 12): a skill is learned when a ticket is
 * CLOSED, for the person holding it — never at assignment. Every status writer
 * reports here (native edits, FS sync, mirror-back), so this is the one place
 * a close is seen for both origins. Only an observed move from a non-terminal
 * to a terminal status counts: a ticket first seen already closed (history
 * backfill) teaches nothing by itself. Fire-and-forget; the learner reads the
 * ticket again, decides, and never throws.
 */
let learnerChain = Promise.resolve();
async function creditCloseToSkills(existingTicket, upsertedTicket) {
  try {
    const from = String(existingTicket?.status || '').trim();
    const to = String(upsertedTicket?.status || '').trim();
    const ticketId = asNumber(upsertedTicket?.id) || asNumber(existingTicket?.id);
    if (!existingTicket || !from || !to || from === to || !ticketId) return;
    const workspaceId = asNumber(upsertedTicket?.workspaceId) || asNumber(existingTicket?.workspaceId);
    const isTerminal = await workspaceTerminalResolver(workspaceId);
    if (isTerminal(from) || !isTerminal(to)) return;
    // The import is awaited (cheap, cached); the learner itself is not.
    const { default: learner } = await import('./competencyFeedbackService.js');
    // One at a time: a sync that closes fifty tickets must not open fifty
    // learner reads at once on a nine-connection pool.
    learnerChain = learnerChain
      .then(() => learner.processTicketClosed(ticketId, workspaceId))
      .catch((err) => logger.warn(`Skills learner skipped (non-fatal): ${err.message}`));
  } catch (err) {
    logger.warn(`Skills learner skipped (non-fatal): ${err.message}`);
  }
}

/**
 * MEGA 11-14 Part B: open AI review suggestions on a ticket that just got an
 * owner, closed, or was removed are settled ('settled_elsewhere'). Only when
 * the owner or the status actually moved; never throws.
 */
async function settleReviewQueue(existingTicket, upsertedTicket, { source = null, actor = null } = {}) {
  try {
    if (!existingTicket || !upsertedTicket?.id) return;
    const gotOwner = asNumber(upsertedTicket.assignedTechId)
      && asNumber(upsertedTicket.assignedTechId) !== asNumber(existingTicket.assignedTechId);
    const statusMoved = String(upsertedTicket.status || '') !== String(existingTicket.status || '');
    if (!gotOwner && !statusMoved) return;
    const { default: settle } = await import('./reviewQueueSettleService.js');
    await settle.settleOnChange(existingTicket, upsertedTicket, { actor, source: source || 'ticket-pulse' });
  } catch (err) {
    logger.warn(`Review queue settle skipped (non-fatal): ${err.message}`);
  }
}

/**
 * A ticket whose status base became Closed: its open approvals end as "not
 * needed any more" (approvalTicketCloseService). No read at all unless the
 * status moved. Never throws.
 */
async function closeApprovalsOnClose(existingTicket, upsertedTicket, { source = null } = {}) {
  try {
    if (!existingTicket || !upsertedTicket?.id) return;
    if (String(upsertedTicket.status || '') === String(existingTicket.status || '')) return;
    const { closeApprovalsAfterStatusChange } = await import('./approvalTicketCloseService.js');
    await closeApprovalsAfterStatusChange(existingTicket, upsertedTicket, { source });
  } catch (err) {
    logger.warn(`Approval close on ticket close skipped (non-fatal): ${err.message}`);
  }
}

export async function emitTicketLifecycleNotifications({
  existingTicket,
  upsertedTicket,
  source = 'freshservice_sync',
  allowNotificationWorkflows = false,
  createdVia = null, // Phase RL (RL-6): in-memory pass-through from createTicket
  // Mail-in agent-Cc intake: ticket.created still fires, but the engine drops
  // the requester recipient (the agent already replied to them).
  suppressRequesterAck = false,
  // Hand-back give-back (8 Dec 2026): EVERY event of this write still fires —
  // webhooks, Teams cards, SSE, history, workflows — but each carries
  // event.extra.suppressRequesterMail, so the workflows it starts send nothing
  // to the requester side (notificationWorkflowEngine.recipientExclusions,
  // propose_reply).
  suppressRequesterMail = false,
  // The technician a hand-back give-back went to: they get the hand-back
  // alert, so the Teams "assigned" card for them is skipped (no duplicate).
  handBackAlertTo = null,
  // Event-level actor kind for the status/assignment events (TU-10): native
  // callers pass the writer's kind; sync sources are 'freshservice'.
  actorKind = null,
  // Who did it (Simorgh D3): {name,email,technicianId} from the native
  // caller; null on sync paths. Rides on event.extra.actor for the
  // status-family events and on the webhook payload.
  actor = null,
  // Personal API keys (4.4.05): 'personal_key' when a person resolved or
  // closed the ticket through their own key. Additive marker on the
  // status-family events' extra (and so on the webhook payload's `extra`).
  resolvedVia = null,
} = {}) {
  // Re-opened bookkeeping (QA 09-25 #1) runs for EVERY observed status move —
  // before the workflow gate, so syncs that don't run workflows still count.
  await trackReopenState(existingTicket, upsertedTicket);
  // Learn-on-close — before the workflow gate, like the reopen counter, so
  // syncs that run no workflows still teach the matrix.
  await creditCloseToSkills(existingTicket, upsertedTicket);
  // The review queue settles itself (MEGA 11-14 Part B): an owner, a close or
  // a removal ends any AI suggestion still waiting for review on this ticket —
  // before the workflow gate, so every path that reports a change counts.
  // Never throws; no read at all unless the owner or the status moved.
  await settleReviewQueue(existingTicket, upsertedTicket, { source, actor });
  // A closed ticket ends its approvals (20 Nov 2026): open ones become
  // "not needed any more", quietly. Before the workflow gate, like the settle,
  // so every road that reports a close counts. Never throws.
  await closeApprovalsOnClose(existingTicket, upsertedTicket, { source });
  // Auto-help (P1 audit): a reassignment to someone else while Auto-help
  // waits on the requester means that person owns it now — the loop ends.
  const ahNewTech = asNumber(upsertedTicket?.assignedTechId);
  if (ahNewTech && existingTicket && ahNewTech !== asNumber(existingTicket.assignedTechId)
    && (upsertedTicket?.parkKind === 'auto_help' || existingTicket?.parkKind === 'auto_help')) {
    import('./autoHelpFollowUpService.js')
      .then(({ default: followUp }) => followUp.onReassigned(asNumber(upsertedTicket.id) || asNumber(existingTicket.id), asNumber(upsertedTicket.workspaceId) || asNumber(existingTicket.workspaceId), ahNewTech))
      .catch((err) => logger.warn(`Auto-help reassignment check skipped: ${err.message}`));
  }
  // HR lifecycle (Onboarding / Offboarding, plans/HR_LIFECYCLE_PLAN.md): a NEW
  // ticket may start or change a family — before the workflow gate, because
  // FreshService sync ingests HR notices with workflows off. Fire-and-forget:
  // the service never throws and returns at once where the mode is off.
  if (!existingTicket && asNumber(upsertedTicket?.id) && asNumber(upsertedTicket?.workspaceId)) {
    try {
      Promise.resolve(hrLifecycleService.onTicketCreated(asNumber(upsertedTicket.id), asNumber(upsertedTicket.workspaceId)))
        .catch((err) => logger.warn(`HR lifecycle hook skipped: ${err.message}`));
    } catch (err) {
      logger.warn(`HR lifecycle hook skipped: ${err.message}`);
    }
  }
  if (!allowNotificationWorkflows) {
    return { status: 'skipped', reason: 'Notification workflows disabled for this ingest path' };
  }

  // Terminal detection is per-workspace since 8c: a custom "Done" (Resolved
  // base) fires resolved_closed; a custom "Needs Rework" (Pending base) never
  // does. Unknown labels keep the FS-int/substring heuristics.
  const workspaceId = asNumber(upsertedTicket?.workspaceId) || asNumber(existingTicket?.workspaceId);
  const isTerminal = await workspaceTerminalResolver(workspaceId);
  // FS-side field diff only for sync-observed writes (TU-10); TP-native
  // paths emit ticket.fields_updated themselves through ticketService.
  const fromFreshservice = source !== 'ticketpulse_native' && source !== 'preview';
  // A Ticket Pulse ticket's field changes are emitted where they are made
  // (ticketService); a FreshService-side diff of its copy is the mirror's echo
  // and must not fire "Ticket updated" / "Priority changed" a second time.
  const tpBorn = upsertedTicket?.origin === 'ticketpulse' || existingTicket?.origin === 'ticketpulse';
  const events = deriveTicketLifecycleEvents(existingTicket, upsertedTicket, { isTerminal, includeFieldDiff: fromFreshservice && !tpBorn });
  if (events.length === 0) return { status: 'skipped', reason: 'No lifecycle notification events' };
  const eventActorKind = actorKind || (fromFreshservice ? 'freshservice' : 'human');
  suppressRequesterAck = suppressRequesterAck === true || upsertedTicket?.suppressRequesterAck === true;

  const ticket = await hydrateTicket(upsertedTicket.id);
  if (!ticket) return { status: 'skipped', reason: 'Ticket not found after upsert' };
  // createdVia is not a column: createTicket stamps it on the in-memory row
  // it hands us (and on the created audit row); re-hydration drops it, so
  // carry it over here before the context is built.
  createdVia = createdVia || upsertedTicket?.createdVia || null;
  const previousAgent = await hydratePreviousAgent(existingTicket);
  const statusBase = await statusService.resolveBaseStatus(ticket.workspaceId, ticket.status).catch(() => null);

  const results = [];
  const emitted = [];
  for (const event of events) {
    // status_changed conditions get the transition's BASES alongside the
    // names ("left an Open-base status", "entered any Pending-base status").
    if ((event.type === 'ticket.status_changed' || event.type === 'ticket.reopened') && event.extra) {
      event.extra = {
        ...event.extra,
        fromBase: await statusService.resolveBaseStatus(ticket.workspaceId, event.extra.from).catch(() => null),
        toBase: await statusService.resolveBaseStatus(ticket.workspaceId, event.extra.to).catch(() => null),
      };
    }
    if (event.type === 'ticket.fields_updated') {
      const extra = await finalizeFsFieldsUpdatedEvent(event, ticket, upsertedTicket);
      if (!extra) continue; // our own write-back echo — not an update
      event.extra = extra;
      emitPriorityChangedFrom(ticket.id, extra, event.dedupeStamp, source);
    } else {
      // Provenance on every lifecycle event (TU-10): lets admins filter the
      // Closed→Open→Closed sync echoes from human/API changes.
      event.extra = { ...(event.extra || {}), actorKind: eventActorKind, source };
      // Resolution details (Simorgh D3) on the status-family events: who,
      // when, and why — the reason is the field the security agent reconciles.
      if (['ticket.status_changed', 'ticket.resolved_closed', 'ticket.reopened'].includes(event.type)) {
        event.extra = {
          ...event.extra,
          actor: actor ? { kind: eventActorKind, ...actor } : { kind: eventActorKind, name: null, email: null, technicianId: null },
          resolvedAt: ticket.resolvedAt ? new Date(ticket.resolvedAt).toISOString() : null,
          closedAt: ticket.closedAt ? new Date(ticket.closedAt).toISOString() : null,
          resolutionReason: ticket.resolutionReason || null,
          resolutionNote: ticket.resolutionNote || null,
          resolvedByKind: ticket.resolvedByKind || null,
        };
        stampResolvedVia(event, resolvedVia);
      }
      if (event.type === 'ticket.created' && suppressRequesterAck) event.extra.suppressRequesterAck = true;
      if (actor && (event.type === 'ticket.assigned' || event.type === 'ticket.reassigned')) {
        event.extra.actorEmail = actor.email || null;
        event.extra.actorTechnicianId = actor.technicianId || null;
      }
    }
    if (suppressRequesterMail === true) event.extra = { ...(event.extra || {}), suppressRequesterMail: true };
    if (handBackAlertTo && (event.type === 'ticket.assigned' || event.type === 'ticket.reassigned')) {
      event.extra = { ...(event.extra || {}), handBackAlertTo: Number(handBackAlertTo) };
    }
    emitted.push(event.type);
    // "Ticket ready" follows "Ticket arrived" (30 Sep 2026): only a ticket
    // whose arrival reached the workflows can become ready, with the same
    // ack suppression and createdVia. Fire-and-forget, never blocks.
    if (event.type === 'ticket.created') {
      import('./ticketReadyService.js')
        .then(({ default: ticketReady }) => ticketReady.noteArrival(ticket.id, {
          workspaceId: ticket.workspaceId, createdAt: ticket.createdAt, suppressRequesterAck, createdVia,
        }))
        .catch((err) => logger.warn(`Ticket ready: arrival note failed for ticket ${ticket.id}: ${err.message}`));
    }
    const eventContext = buildEventContext({ event, ticket, previousAgent, source, statusBase, createdVia });
    dispatchLifecycleWebhook(eventContext);
    dispatchTeamsNotifications(eventContext);
    maybeRefreshSentiment(eventContext);
    // A mail-in ticket's To/Cc (24 Nov 2026), in memory like createdVia: the
    // ticket row gets them only after this event, and only the workflows'
    // "Everyone on the original e-mail" reads them. Webhooks and Teams never see it.
    let workflowContext = event.type === 'ticket.created' && upsertedTicket?.originalEmailRecipients
      ? { ...eventContext, originalEmailRecipients: upsertedTicket.originalEmailRecipients }
      : eventContext;
    // QA 11-24 item 11: the mailbox a new ticket came in through (null when it
    // did not come by e-mail), in memory like the recipients above.
    if (event.type === 'ticket.created' && upsertedTicket?.intakeMailbox !== undefined) {
      workflowContext = { ...workflowContext, ticket: { ...workflowContext.ticket, intakeMailbox: upsertedTicket.intakeMailbox } };
    }
    try {
      results.push(await notificationWorkflowEngine.executeForEvent(workflowContext, {
        triggerSource: source,
      }));
    } catch (error) {
      logger.warn('Ticket lifecycle notification event failed', {
        workspaceId: ticket.workspaceId,
        ticketId: ticket.id,
        eventType: event.type,
        source,
        error: error.message,
      });
      results.push({ status: 'failed', eventType: event.type, error: error.message });
    }
  }

  if (emitted.length === 0) return { status: 'skipped', reason: 'FreshService write-back echo' };
  return {
    status: 'completed',
    events: emitted,
    results,
  };
}

/**
 * The requester answered the "How did we do?" survey (QA 10-21 #2): tell the
 * ticket's agent in Teams (and on their phone) under "The requester rates my
 * ticket in the survey". Only the personal notices: no workflow trigger and no
 * webhook. Never throws.
 */
export async function notifyTicketFeedback(ticketId, { score, label = null, comment = null, updated = false, requesterEmail = null } = {}) {
  try {
    const ticket = await hydrateTicket(ticketId);
    if (!ticket) return { status: 'skipped', reason: 'Ticket not found' };
    const stamp = `feedback:${ticket.id}:${Date.now()}`;
    const eventContext = buildEventContext({
      event: { type: 'ticket.feedback_received', occurredAt: new Date().toISOString(), dedupeStamp: stamp },
      ticket,
      previousAgent: null,
      source: 'public_feedback',
    });
    // byEmail is the requester: "never about your own action" keeps an agent
    // who answers their own survey from being told about it.
    eventContext.event.extra = { score, label, comment, updated, byEmail: requesterEmail || ticket.requester?.email || null };
    await dispatchTeamsNotifications(eventContext);
    // QA 11-17 #4: "A survey result comes in" (the handler, and admins who chose everyone's).
    import('./teamsExtraNotices.js')
      .then(({ default: extras }) => extras.notifySurveyResult({
        ticketId: ticket.id, source: 'ticketpulse', score, outOf: 5, ratingLabel: label, comment, updated, resultKey: `${score}:${stamp.split(':').pop()}`,
      }))
      .catch((err) => logger.warn(`Survey result notice skipped for ticket ${ticketId}: ${err.message}`));
    return { status: 'dispatched' };
  } catch (err) {
    logger.warn(`Survey response notice skipped for ticket ${ticketId}: ${err.message}`);
    return { status: 'skipped', reason: err.message };
  }
}

/**
 * Fire a single registered workflow event for a ticket (Phase 5 events like
 * ticket.reply_received / ticket.note_added / ticket.status_changed).
 * Pass a stable dedupeStamp (e.g. "reply:<entryId>") so retries don't
 * double-send through the engine's delivery dedupe.
 */
export async function emitTicketEvent(eventType, ticketId, {
  source = 'ticketpulse_native',
  dedupeStamp = null,
  extra = null,
  onlyWorkflowId = null, // time-trigger/manual dispatch targets one workflow
  createdVia = null, // "Ticket ready" carries what the arrival workflows saw
} = {}) {
  const ticket = await hydrateTicket(ticketId);
  if (!ticket) return { status: 'skipped', reason: 'Ticket not found' };

  const stamp = dedupeStamp || `${eventType}:${ticket.id}:${new Date().toISOString()}`;
  if (eventType === 'ticket.fields_updated' && extra) emitPriorityChangedFrom(ticket.id, extra, stamp, source);
  const event = {
    type: eventType,
    occurredAt: new Date().toISOString(),
    dedupeStamp: stamp,
    notificationFingerprint: `wf:${ticket.workspaceId}:${eventType}:${stamp}`,
  };
  const statusBase = await statusService.resolveBaseStatus(ticket.workspaceId, ticket.status).catch(() => null);
  // DS hand-over (Nov 2026): a partner team's reply on a handed-over ticket
  // never counts as "Requester replied" — whichever road brought it (the mail
  // intake files it as a note before this; the FreshService sync comes here).
  // No reopen, no acknowledgement. A ticket never handed over is not touched.
  // DS hand-over relay (Dec 2026): a member of the team the ticket was handed
  // over to, writing from their own address, counts as the team too — unless
  // they are this ticket's requester (their own request stays theirs).
  if (eventType === 'ticket.reply_received' && !onlyWorkflowId && ticket.handedOverTo) {
    const sender = extra?.fromEmail || extra?.from || null;
    if (sender) {
      const found = await import('./teamForwardService.js')
        .then(({ default: teamForwardService }) => teamForwardService.partnerForTicketAddress(ticket.workspaceId, ticket, sender))
        .catch(() => null);
      const requesterEmail = String(ticket.requester?.email || '').trim().toLowerCase();
      const senderBare = String(sender).match(/[^\s<>"',;]+@[^\s<>"',;]+/)?.[0]?.toLowerCase() || '';
      const partner = found?.matchedBy === 'member' && requesterEmail && senderBare === requesterEmail ? null : found;
      if (partner) {
        logger.info(`Ticket ${ticket.id}: reply from ${sender} (${partner.label}) is a partner team's mail — "Requester replied" not fired`);
        return { status: 'skipped', reason: `Reply from ${partner.label} (a partner team) on a ticket handed over to it`, skippedReason: 'partner_team' };
      }
    }
  }
  // A reply on a ticket closed as a duplicate (or merged) goes to the ticket
  // that survived, instead of reopening the duplicate (19 Oct 2026).
  if (eventType === 'ticket.reply_received' && !onlyWorkflowId && (statusBase === 'Resolved' || statusBase === 'Closed')) {
    const { redirectReplyOnClosedDuplicate } = await import('./duplicateReplyRedirect.js');
    const moved = await redirectReplyOnClosedDuplicate(ticket, { statusBase, extra, dedupeStamp: stamp }).catch(() => null);
    if (moved) {
      if (moved.duplicateEvent) return { status: 'skipped', reason: 'Reply already forwarded', targetTicketId: moved.targetId };
      const result = await emitTicketEvent('ticket.reply_received', moved.targetId, { source, dedupeStamp: moved.dedupeStamp, extra: moved.extra });
      return { status: 'redirected', targetTicketId: moved.targetId, result };
    }
  }
  const eventContext = buildEventContext({ event, ticket, previousAgent: null, source, statusBase, ...(createdVia ? { createdVia } : {}) });
  if (extra) eventContext.event.extra = extra;
  // "Handed over to another team": templates write {{ event.teamLabel }}.
  if (eventType === 'ticket.handed_over' && extra?.teamLabel) eventContext.event.teamLabel = extra.teamLabel;
  // QA 11-24 item 9: on "Priority changed" the Priority field is the level it
  // changed to, whatever an older AI assessment said.
  if (eventType === 'ticket.priority_changed' && extra?.toLabel && eventContext.ticket) {
    eventContext.ticket.priorityLabel = extra.toLabel;
  }
  // One reopen path (MEGA 11-14, Part A). Before anything hears about the
  // reply: Auto-help's own reading (W3 — a reply to a ticket Auto-help closed
  // in the last 7 days; "thanks, that worked" rides as
  // autoHelpReplyVerdict='confirmed'), then the reply facts, worked out once
  // for every road (mail intake, FreshService sync, copy sync): who sent it,
  // time since the ticket closed, reopens by replies today and — only when an
  // enabled reply workflow asks — how it reads. The webhook and the Teams card
  // carry them. A manual one-workflow replay gets the cheap facts only.
  let replyFacts = null;
  if (eventType === 'ticket.reply_received') {
    if (ticket.resolvedByKind === 'auto_help') {
      try {
        const { default: followUp } = await import('./autoHelpFollowUpService.js');
        const read = await followUp.classifyPostCloseReply(ticket, extra || {});
        if (read?.verdict) {
          eventContext.event.extra = { ...(eventContext.event.extra || {}), autoHelpReplyVerdict: read.verdict };
        }
      } catch (err) {
        logger.warn(`Auto-help post-close reply check skipped for ticket ${ticket.id}: ${err.message}`);
      }
    }
    try {
      const { computeReplyFacts } = await import('./replyFacts.js');
      replyFacts = await computeReplyFacts({
        ticket, statusBase, extra: extra || {}, cheapOnly: Boolean(onlyWorkflowId),
        autoHelpVerdict: eventContext.event.extra?.autoHelpReplyVerdict || null,
      });
      eventContext.event.extra = { ...(eventContext.event.extra || {}), ...replyFacts.extra };
      eventContext.ticket.closedMinutes = replyFacts.closedMinutes;
    } catch (err) {
      logger.warn(`Reply facts skipped for ticket ${ticket.id}: ${err.message}`);
    }
  }
  dispatchLifecycleWebhook(eventContext);
  dispatchTeamsNotifications(eventContext);
  maybeRefreshSentiment(eventContext);
  // Parked: a requester reply wakes the ticket early (mailbox ingest, mirror
  // pull-back and FreshService sync all arrive here).
  if (eventType === 'ticket.reply_received' && ticket.parkedUntil) {
    import('./ticketParkService.js')
      .then(({ default: ticketParkService }) => ticketParkService.afterRequesterReply(ticket.id, ticket.workspaceId))
      .catch((err) => logger.warn(`Park wake on requester reply skipped for ticket ${ticket.id}: ${err.message}`));
  }
  // Auto-help follow-up (P1): a person replying while Auto-help waits on the
  // requester takes the ticket over (the park ends, outcome agent_took_over).
  if (eventType === 'ticket.public_reply_added' && ticket.parkedUntil && extra?.entryId) {
    import('./autoHelpFollowUpService.js')
      .then(({ default: followUp }) => followUp.onAgentReply(ticket.id, ticket.workspaceId, extra.entryId))
      .catch((err) => logger.warn(`Auto-help took-over check skipped for ticket ${ticket.id}: ${err.message}`));
  }
  // Follow-up nudge (10 Dec 2026, review M7): an agent's own reply to the
  // requester retires a staged "the work is done" draft (sending that draft
  // marks it sent itself).
  if (eventType === 'ticket.public_reply_added') {
    import('./followUpNudgeService.js')
      .then(({ default: followUpNudge }) => followUpNudge.onAgentReply(ticket.id, ticket.workspaceId))
      .catch((err) => logger.warn(`Follow-up draft retire skipped for ticket ${ticket.id}: ${err.message}`));
  }
  // Auto-help (integration W1/W5, plans/AUTO_HELP_INTEGRATION_PLAN.md): the
  // intake settled — the pipeline saved category, priority, noise and its
  // decision (it queued the job itself: `enqueued`), or a person / the API /
  // a workflow set the category with no pipeline run open. The job queue is
  // durable; the intake service checks the workspace switch first.
  // ticket.categorized no longer starts Auto-help (it stays a workflow trigger).
  if (eventType === 'ticket.intake_settled' && extra && extra.enqueued !== true && extra.autoHelpOff !== true) {
    import('./autoHelpIntakeService.js')
      .then(({ default: intake }) => intake.onIntakeSettled(ticket.id, ticket.workspaceId, { ...extra, stamp: extra.stamp || stamp }))
      .catch((err) => logger.warn(`Auto-help intake settle not queued for ticket ${ticket.id}: ${err.message}`));
  }
  let result;
  try {
    result = await notificationWorkflowEngine.executeForEvent(eventContext, {
      triggerSource: source,
      ...(onlyWorkflowId ? { onlyWorkflowId } : {}),
    });
  } catch (error) {
    logger.warn('Ticket event workflow dispatch failed', {
      workspaceId: ticket.workspaceId, ticketId: ticket.id, eventType, error: error.message,
    });
    result = { status: 'failed', eventType, error: error.message };
  }
  if (eventType === 'ticket.reply_received' && !onlyWorkflowId) {
    // A reply on a ticket that was closed and still is: one private line that
    // says why (A6). `replyOutcome.openNow` tells the mail intake how to write
    // the FreshService copy (G2).
    let outcome = null;
    try {
      const { default: replyReopen } = await import('./requesterReplyReopenService.js');
      outcome = await replyReopen.afterWorkflows({ ticket, statusBase, facts: replyFacts || {}, result, extra: extra || {}, stamp });
    } catch (err) {
      logger.warn(`Requester-reply outcome skipped for ticket ${ticket.id}: ${err.message}`);
    }
    // After the workflows (the reopen one first of all): is the owner away, and
    // is this reply to a long-resolved ticket really a new request (13 Oct
    // 2026)? Only when the ticket is open after the workflows (G7): a reply the
    // workflows left closed, for any reason, starts neither. `ticket` is the
    // row as it was BEFORE they ran. Not awaited: one of the two makes a model
    // call, and the reply is already recorded. A status that could not be read
    // (openNow null) runs them as before; only a known-closed ticket skips them.
    if (outcome?.openNow !== false) {
      import('./requesterReplyFollowUp.js')
        .then(({ afterRequesterReplyEvent }) => afterRequesterReplyEvent({ before: ticket, statusBaseBefore: statusBase, stamp, extra }))
        .catch((err) => logger.warn(`Requester-reply follow-up skipped for ticket ${ticket.id}: ${err.message}`));
    }
    if (result && typeof result === 'object') {
      result.replyOutcome = outcome
        ? {
          openNow: outcome.openNow, wasClosed: outcome.wasClosed, stillClosed: outcome.stillClosed, line: outcome.line?.text || null,
          ...(outcome.confirmedDone ? { confirmedDone: outcome.confirmedDone } : {}),
        }
        : null;
    }
  }
  return result;
}

export default {
  deriveTicketLifecycleEvents,
  diffTrackedFields,
  deriveCreatedVia,
  emitTicketLifecycleNotifications,
  emitTicketEvent,
  lifecycleNotificationFingerprint,
  restoreRedactedEventContext,
};
