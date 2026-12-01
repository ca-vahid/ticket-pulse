// Shared wording for the Dashboard's card badges (QA 11-30): the cards'
// hover text and the Key popover read from here, so the two never drift.

/** A card shows the purple SELF badge at this many queue pick-ups in the view. */
export const SELF_PICK_THRESHOLD = 3;

/**
 * Team-safe rule: the top-3 pick-up badge is for coordinators and managers.
 * Agent-role viewers never get it, and neither does anyone reading the
 * Dashboard through the view-only grant (`viewOnly`, whatever their role).
 */
export function canSeeRankBadges(user, { viewOnly = false } = {}) {
  return Boolean(user) && !viewOnly && user.role !== 'agent';
}

const ORDINAL = { 1: '1st', 2: '2nd', 3: '3rd' };

/** Hover text for the rank badge (1–3), or '' for anything else. */
export function rankBadgeTitle(rank) {
  if (!ORDINAL[rank]) return '';
  return rank === 1
    ? 'Picked up the most tickets from the queue (1st)'
    : `${ORDINAL[rank]} most tickets picked up from the queue`;
}

/** Hover text for the SELF badge. */
export function selfBadgeTitle(selfPicked) {
  const n = Number(selfPicked) || 0;
  return `Self-starter: picked up ${n} ticket${n === 1 ? '' : 's'} from the queue (${SELF_PICK_THRESHOLD} or more)`;
}
