/**
 * The hand-over marker on a ticket (DS hand-over, Nov 2026): handedOverTo /
 * handedOverAt / handedOverBy, set by ticketService.handOverTicket together
 * with the close. A ticket that reopens is the team's ticket again — whatever
 * reopened it (a person, a workflow's update step, the FreshService copy, the
 * sync) — so every terminal → open move clears the marker through this one
 * helper. Pure, no imports: safe in the repository and the sync.
 */

export const HAND_OVER_CLEARED = Object.freeze({ handedOverTo: null, handedOverAt: null, handedOverBy: null });

const TERMINAL_BASES = new Set(['Resolved', 'Closed']);
// Statuses that are neither terminal nor open: moving there is not a reopen.
const REMOVED_STATUSES = new Set(['Deleted', 'Spam']);

/**
 * A base status from a status name when the caller has no registry at hand
 * (FreshService upsert): "Resolved"/"Closed" or anything naming them, else
 * 'Open' (the marker only cares whether the move leaves a terminal status).
 */
export function terminalBaseByName(status) {
  const text = String(status ?? '').trim().toLowerCase();
  if (!text) return null;
  // FreshService's own codes, where a payload still carries them.
  if (text === '4') return 'Resolved';
  if (text === '5') return 'Closed';
  if (text.includes('resolved')) return 'Resolved';
  if (text.includes('closed')) return 'Closed';
  return 'Open';
}

/**
 * The patch fragment that clears the marker when `ticket` (its CURRENT row)
 * is handed over and this move reopens it — from a terminal base to a
 * non-terminal one that is not Deleted/Spam. `{}` otherwise.
 *   fromBase / toBase: base statuses (Open | Pending | Resolved | Closed | null)
 *   toStatus: the new status label (only to spot Deleted / Spam)
 */
export function handOverClearedOnReopen(ticket, { fromBase, toBase, toStatus = null } = {}) {
  if (!ticket?.handedOverTo) return {};
  if (!TERMINAL_BASES.has(fromBase)) return {};
  if (TERMINAL_BASES.has(toBase)) return {};
  if (toStatus && REMOVED_STATUSES.has(String(toStatus))) return {};
  return { ...HAND_OVER_CLEARED };
}

export default { HAND_OVER_CLEARED, handOverClearedOnReopen, terminalBaseByName };
