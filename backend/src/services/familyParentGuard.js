import prisma from './prisma.js';
import logger from '../utils/logger.js';
import { ConflictError } from '../utils/errors.js';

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
  const family = await soft(() => prisma.hrLifecycleFamily.findFirst({
    where: {
      parentTicketId: id, status: 'open', kind: { in: [...FAMILY_PARENT_KINDS] },
      ...(workspaceId ? { workspaceId: Number(workspaceId) } : {}),
    },
    orderBy: { id: 'desc' },
    select: { id: true, kind: true, personName: true, workspaceId: true },
  }));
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
