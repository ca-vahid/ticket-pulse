/**
 * Local members (origin 'local') beside FreshService ones.
 *
 * FreshService refuses a person without its licence, so on a FreshService-born ticket
 * local members are left out of the picker, and tagged "Local" elsewhere. Once a
 * workspace has left FreshService everyone in it is local: there is nobody to tell
 * apart, and an edit adopts the old ticket first, so all of them can be picked.
 */
export function hasFreshServiceMembers(technicians) {
  return (technicians || []).some((t) => t.origin !== 'local');
}

/** The people who can be picked for a ticket of this origin. */
export function pickableFor(technicians, ticketOrigin) {
  if (ticketOrigin !== 'freshservice' || !hasFreshServiceMembers(technicians)) return technicians;
  return technicians.filter((t) => t.origin !== 'local');
}
