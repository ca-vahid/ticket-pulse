/**
 * Where a "full run" link goes (QA 12-08 #5): workspace admins keep
 * Assignment Review; everyone else who may open it (reviewers, and members at
 * level 3) gets the read-only run view on the ticket. null = no link at this
 * level (or no ticket to anchor the read-only view on).
 *
 * visibility = the server's { level 0–3, full } for this viewer.
 */
export function fullRunHref(run, { ticketId, isAdmin, visibility }) {
  if (!run?.id) return null;
  if (isAdmin) return `/assignments/history/${run.id}`;
  const level = visibility?.full ? 3 : Number(visibility?.level ?? 0);
  if (level < 3 || !ticketId) return null;
  return `/tickets/${ticketId}/ai-run/${run.id}`;
}

/** The link's words: Assignment Review for admins, plainly "Full run" for the read-only view. */
export function fullRunLabel(href) {
  return href && href.startsWith('/assignments/') ? 'Full run in Assignment Review' : 'Full run';
}
