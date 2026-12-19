import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { ConflictError } from '../utils/errors.js';
import { actorKindOf } from '../utils/actorKind.js';

/**
 * Family parent tickets stay with the Comings & Goings owner (QA 12-18 #4).
 *
 * An onboarding / offboarding family's parent ticket belongs to the person set
 * in Settings → Comings & Goings ("Parent tickets go to",
 * hr_lifecycle_settings.parent_assignee_tech_id). Older families adopted from
 * FreshService kept their FreshService owner; organise / adopt now moves the
 * parent to the owner (hrLifecycleService._createFamily), automatic paths never
 * move it away (the assignment pipeline, the urgent rule), and a person moving
 * it to someone else confirms first (the assign routes refuse without
 * `confirmFamilyParent`, and the activity records the override).
 *
 * One indexed read per ticket (hr_lifecycle_families by parent_ticket_id), plus
 * the settings row only when the ticket really is a family parent. Every read
 * is soft: a failed read means "not a family parent" (nothing is blocked).
 */

export const FAMILY_PARENT_KINDS = Object.freeze(['onboarding', 'offboarding']);
export const FAMILY_PARENT_CONFIRM_CODE = 'family_parent_owner';
export const FAMILY_NOTE = 'Family tickets stay with the Comings & Goings owner.';
const KIND_WORD = { onboarding: 'Onboarding', offboarding: 'Offboarding' };

const soft = (fn, fallback = null) => Promise.resolve().then(fn).catch((err) => {
  logger.debug?.(`Family parent read skipped: ${err.message}`);
  return fallback;
});

/** "This is the Onboarding family ticket for Alex Doe. Family tickets stay with Rowan Tate. Assign anyway?" Pure. */
export function familyConfirmText({ kind, personName, ownerName } = {}) {
  const word = KIND_WORD[kind] || 'family';
  return `This is the ${word} family ticket for ${personName || 'this person'}. Family tickets stay with ${ownerName || 'the Comings & Goings owner'}. Assign anyway?`;
}

/**
 * A tiny memo of the family row (review round 1): one request asks twice (the
 * assign route, then assignTicket), so the same answer is kept for a moment.
 * Short enough that a family just organised is seen on the next request.
 */
const MEMO_MS = 1500;
const memo = new Map(); // `${ticketId}|${workspaceId}` -> { at, value }
export function _resetFamilyMemo() { memo.clear(); }

async function familyRow(id, workspaceId) {
  const key = `${id}|${workspaceId ? Number(workspaceId) : ''}`;
  const hit = memo.get(key);
  if (hit && Date.now() - hit.at < MEMO_MS) return hit.value;
  const value = await soft(() => prisma.hrLifecycleFamily.findFirst({
    where: {
      parentTicketId: id, status: 'open', kind: { in: [...FAMILY_PARENT_KINDS] },
      ...(workspaceId ? { workspaceId: Number(workspaceId) } : {}),
    },
    orderBy: { id: 'desc' },
    select: { id: true, kind: true, personName: true, workspaceId: true },
  }));
  if (memo.size > 500) memo.clear();
  memo.set(key, { at: Date.now(), value });
  return value;
}

async function ownerFor(workspaceId) {
  const row = await soft(() => prisma.hrLifecycleSettings.findUnique({
    where: { workspaceId: Number(workspaceId) }, select: { parentAssigneeTechId: true },
  }));
  return Number(row?.parentAssigneeTechId) || null;
}

async function techName(id) {
  if (!id) return null;
  const t = await soft(() => prisma.technician.findUnique({ where: { id: Number(id) }, select: { name: true } }));
  return t?.name || null;
}

/**
 * The open onboarding / offboarding family this ticket is the parent of, with
 * the configured owner: { familyId, kind, personName, workspaceId, ownerTechId,
 * ownerName } — or null (not a parent, family closed, no owner set).
 */
export async function familyParentInfo(ticketId, workspaceId = null, { withName = true } = {}) {
  const id = Number(ticketId);
  if (!Number.isInteger(id) || id <= 0) return null;
  const family = await familyRow(id, workspaceId);
  if (!family) return null;
  const ownerTechId = await ownerFor(family.workspaceId);
  if (!ownerTechId) return null;
  return {
    familyId: family.id,
    kind: family.kind,
    personName: family.personName || null,
    workspaceId: family.workspaceId,
    ownerTechId,
    ownerName: withName ? await techName(ownerTechId) : null,
  };
}

/** The same for a page of tickets (the queue rows): Map ticketId → info. Two reads at most. */
export async function familyParentsByTicket(ticketIds, workspaceId) {
  const ids = [...new Set((ticketIds || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const out = new Map();
  if (!ids.length) return out;
  const families = await soft(() => prisma.hrLifecycleFamily.findMany({
    where: { workspaceId: Number(workspaceId), parentTicketId: { in: ids }, status: 'open', kind: { in: [...FAMILY_PARENT_KINDS] } },
    select: { id: true, kind: true, personName: true, parentTicketId: true },
    take: 500,
  }), []);
  if (!families?.length) return out;
  const ownerTechId = await ownerFor(workspaceId);
  if (!ownerTechId) return out;
  const ownerName = await techName(ownerTechId);
  for (const f of families) {
    if (!out.has(f.parentTicketId)) {
      out.set(f.parentTicketId, { familyId: f.id, kind: f.kind, personName: f.personName || null, ownerTechId, ownerName });
    }
  }
  return out;
}

/**
 * A person's move (the assign routes). Moving a family parent to anyone but
 * the owner, or clearing it, needs `confirm`; without it a 409 with code
 * `family_parent_owner` and the question. Confirmed → the override for the
 * activity row; no family parent, the owner, or no change → null.
 */
export async function checkManualMove({ ticketId, workspaceId, toTechId, confirm = false, actorEmail = null }) {
  const info = await familyParentInfo(ticketId, workspaceId);
  if (!info) return null;
  const to = toTechId === null || toTechId === undefined || toTechId === '' ? null : Number(toTechId);
  if (to !== null && to === info.ownerTechId) return null;
  const current = await soft(() => prisma.ticket.findFirst({ where: { id: Number(ticketId), workspaceId: Number(workspaceId) }, select: { assignedTechId: true } }));
  if (current && (current.assignedTechId ?? null) === to) return null; // no change
  if (confirm === true) {
    return {
      familyId: info.familyId, kind: info.kind, personName: info.personName,
      ownerTechId: info.ownerTechId, ownerName: info.ownerName, confirmedBy: actorEmail || null,
    };
  }
  const err = new ConflictError(familyConfirmText(info));
  err.code = FAMILY_PARENT_CONFIRM_CODE;
  throw err;
}

/**
 * Would this automatic change move a family parent away from its owner?
 * Returns the family info when it would (the caller then leaves it), else null.
 * Clearing the owner, or giving the ticket to anyone else, counts; giving it
 * to the owner never does.
 */
export async function blocksAutomaticMove(ticketId, workspaceId, toTechId) {
  const info = await familyParentInfo(ticketId, workspaceId, { withName: false });
  if (!info) return null;
  if (toTechId !== null && toTechId !== undefined && Number(toTechId) === info.ownerTechId) return null;
  return info;
}

// ---- the central check in assignTicket / updateFsTicket (review round 1) ----

export const FAMILY_PARENT_LOCKED_CODE = 'family_parent_locked';
/** A family parent is never handed over to another team (review round 2). */
export const FAMILY_HANDOVER_TEXT = 'This is a family ticket: hand over its child tickets instead, or reassign it in Comings & Goings.';
const AUTOMATION_ROLES = new Set(['automation', 'system', 'workflow', 'ai']);
const AUTOMATION_KINDS = new Set(['system', 'workflow', 'ai', 'auto_help', 'reconcile', 'mirror', 'freshservice_sync']);

/**
 * Ticket Pulse itself (a workflow, the AI, a rule, a sweep, a macro a workflow
 * runs) — not a person and not an API client. Pure.
 */
export function isAutomationActor(actor) {
  if (!actor || typeof actor !== 'object') return true;
  const role = String(actor.role || '').trim().toLowerCase();
  if (AUTOMATION_ROLES.has(role)) return true;
  if (actor.actorKind && AUTOMATION_KINDS.has(actor.actorKind)) return true;
  // Writers named for the product with no address ("Notification workflow",
  // "Ticket Pulse (…)", "Workflow: …") are Ticket Pulse itself.
  const name = String(actor.name || '').trim().toLowerCase();
  if (!actor.email && !actor.technicianId && (name.startsWith('ticket pulse') || name.startsWith('workflow') || name.includes('workflow'))) return true;
  return AUTOMATION_KINDS.has(actorKindOf(actor));
}

/** For a person who cannot confirm where they are (macros, hand-over, Teams, review, the API). Pure. */
export function familyLockedText({ kind, personName, ownerName } = {}) {
  const word = KIND_WORD[kind] || 'family';
  return `This is a family ticket: open it to reassign. The ${word} family ticket for ${personName || 'this person'} stays with ${ownerName || 'the Comings & Goings owner'}.`;
}

/**
 * The central check, for every writer that is not FreshService's own echo and
 * has no explicit bypass (the Comings & Goings engine, the urgent rule's undo)
 * or confirmed override. A move away from the owner:
 *  - by Ticket Pulse itself (workflow, AI, rule, automation macro) → { skip }:
 *    the caller leaves the ticket as it is and says so;
 *  - by anyone else (a person, an API key, Teams) → a 409 with code
 *    `family_parent_locked` and a plain sentence.
 * Not a family parent, the owner, or no change → null.
 */
export async function familyMoveVerdict({ ticketId, workspaceId, toTechId, actor, currentAssigneeId }) {
  const to = toTechId === null || toTechId === undefined || toTechId === '' ? null : Number(toTechId);
  if (currentAssigneeId !== undefined && (currentAssigneeId ?? null) === to) return null;
  const info = await familyParentInfo(ticketId, workspaceId);
  if (!info) return null;
  if (to !== null && to === info.ownerTechId) return null;
  if (isAutomationActor(actor)) {
    logger.info(`Ticket ${ticketId}: family parent left with the Comings & Goings owner (${actor?.name || 'automation'} wanted ${to ?? 'nobody'})`);
    return { skip: true, info };
  }
  const err = new ConflictError(familyLockedText(info));
  err.code = FAMILY_PARENT_LOCKED_CODE;
  throw err;
}
