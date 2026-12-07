/**
 * Versions behind the Tickets page stat-card cache (ticketService.getQueueStats).
 * Its own small module (perf Phase 2D) so the sync can signal "tickets changed"
 * without loading ticketService.
 *
 * queueStatsVersion: bumped on every ticket change — the next stats ask
 * recomputes the open-work counts (an indexed read of open/parked rows).
 * queueStatsHistoryVersion: bumped only by a write in Ticket Pulse that moves
 * the history counts (create, status, noise, delete…) — the person who acted
 * sees their change at once instead of waiting out the history window.
 */
export const queueStatsVersion = new Map();
export const queueStatsHistoryVersion = new Map();

export function markQueueStatsDirty(workspaceId, { history = false } = {}) {
  const key = Number(workspaceId);
  if (!Number.isFinite(key)) return;
  queueStatsVersion.set(key, (queueStatsVersion.get(key) || 0) + 1);
  // Per workspace, so every date-window entry (`ws`, `ws:days`) sees it.
  if (history) queueStatsHistoryVersion.set(key, (queueStatsHistoryVersion.get(key) || 0) + 1);
}

export default { markQueueStatsDirty, queueStatsVersion, queueStatsHistoryVersion };
