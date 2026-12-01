/**
 * Hand over to another team (DS hand-over, Nov 2026). Shared helpers for the
 * ticket page, the queue, the peek and the phone sheet.
 *
 * A team-forward row from `meta.teamForwards` reads
 *   { id, label, email, handover, showInAssignee, notifyRequester }.
 * `handover` rows replace "Forward to <team>" with "Hand over to <team>";
 * `handover && showInAssignee` rows also appear in the assignee pickers.
 */

const CLOSED_LIKE = new Set(['Closed', 'Deleted', 'Spam']);

/** Hand-over teams (enabled rows with an address and hand-over on). */
export function handOverTeamsFrom(meta) {
  const rows = Array.isArray(meta?.teamForwards) ? meta.teamForwards : [];
  return rows.filter((t) => t && t.email && t.handover === true);
}

/** The hand-over teams the assignee pickers offer. */
export function pickerHandOverTeamsFrom(meta) {
  return handOverTeamsFrom(meta).filter((t) => t.showInAssignee === true);
}

/**
 * QA 11-30: a workspace whose assignee list shows a "Hand over to <team>" row
 * hands work to that team, not to its people — so the assignable-only people
 * under "Other teams" leave the pickers (the server refuses a fresh pick of
 * them too). Needs native ticketing and a working forward lane, like the row.
 */
export function handOverHidesOtherTeams(meta) {
  if (!meta || meta.nativeTicketingEnabled === false || meta.forwardAvailable === false) return false;
  return pickerHandOverTeamsFrom(meta).length > 0;
}

/**
 * The "Other teams" people a picker lists. `hide` drops them all except the
 * ticket's current assignee (`currentId`): someone who already owns the
 * ticket keeps their row, a fresh pick is gone.
 */
export function visibleOtherTeams(others, { hide = false, currentId = null } = {}) {
  const list = Array.isArray(others) ? others : [];
  if (!hide) return list;
  return currentId == null ? [] : list.filter((t) => t.id === currentId);
}

/** True when a picker is handed at least one usable hand-over row. */
export function offersHandOver(handOverTeams, onHandOver) {
  return typeof onHandOver === 'function' && Array.isArray(handOverTeams)
    && handOverTeams.some((t) => t && t.id != null && t.label);
}

/** The actor may write (read-only members never hand over). */
export function actorMayHandOver(meta) {
  const actor = meta?.actor || null;
  return actor?.workspaceRole !== 'readonly' && actor?.role !== 'readonly';
}

/**
 * May this ticket be handed over now? Not deleted, spam or closed (by name or,
 * with `baseOf`, by base status), not handed over already, and the workspace
 * has native ticketing on. `baseOf(status)` maps a label to its base.
 */
export function ticketMayHandOver(ticket, meta, baseOf = null) {
  if (!ticket || meta?.nativeTicketingEnabled === false) return false;
  if (ticket.handedOverTo) return false;
  if (CLOSED_LIKE.has(ticket.status)) return false;
  if (typeof baseOf === 'function' && baseOf(ticket.status) === 'Closed') return false;
  return actorMayHandOver(meta);
}

/** "Handed over to Example Team" for the marker; '' when not handed over. */
export function handedOverLabel(ticket) {
  const team = String(ticket?.handedOverTo || '').trim();
  return team ? `Handed over to ${team}` : '';
}
