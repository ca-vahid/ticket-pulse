/**
 * "Assign to me" (Dec 2026 header rework; it replaced the header's "Pick up
 * this ticket" button). The ticket page's Assignee card and phone sheet offer
 * it for unassigned tickets only (mayAssignToMe). The queue preview, the phone
 * queue's "Mine" swipe (mayTakeTicket) and the command palette may still take
 * a ticket from someone else. Every surface shares the blocks (pickUpBlocked).
 */
import { baseStatusOf, isTerminalStatus } from '../components/tickets/statusDefs';

const REMOVED = new Set(['Deleted', 'Spam']);

/**
 * True when nobody should pick this ticket up, whoever asks: handed over to
 * another team, Deleted or Spam, or a Resolved / Closed status — by base
 * status, so a workspace's custom "Done" (base Closed) counts too. `statusDefs`
 * is the workspace registry (statusDefsFromMeta); without it the canonical
 * names still resolve.
 */
export function pickUpBlocked(ticket, statusDefs = null) {
  if (!ticket) return true;
  if (String(ticket.handedOverTo || '').trim()) return true;
  if (REMOVED.has(ticket.status)) return true;
  const base = baseStatusOf(statusDefs, ticket.status);
  if (base && REMOVED.has(base)) return true;
  return isTerminalStatus(statusDefs, ticket.status);
}

/**
 * May the signed-in person assign this ticket to themselves from a pick-up
 * control? They can write it (`canWrite`, the surface's own permission), they
 * are a technician (`technicianId`), nobody has it, and it is not blocked.
 */
export function mayAssignToMe({ ticket, canWrite, technicianId, statusDefs = null }) {
  if (!ticket || !canWrite || !technicianId) return false;
  if (ticket.assignedTechId != null) return false;
  return !pickUpBlocked(ticket, statusDefs);
}

/**
 * The queue's quick takes (the preview's "Assign to me", the phone "Mine"
 * swipe): like mayAssignToMe, but they may still take a ticket from someone
 * else, as they always could. Only never when it is already the person's own
 * or the ticket is blocked (closed, resolved, removed, handed over).
 */
export function mayTakeTicket({ ticket, canWrite, technicianId, statusDefs = null }) {
  if (!ticket || !canWrite || !technicianId) return false;
  if (ticket.assignedTechId != null && ticket.assignedTechId === technicianId) return false;
  return !pickUpBlocked(ticket, statusDefs);
}
