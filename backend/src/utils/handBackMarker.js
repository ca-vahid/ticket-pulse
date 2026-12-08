/**
 * The ticket page's hand-back line (8 Dec 2026): "Back from <team> · <writer>
 * wrote to IT on <date>", from the ticket's history rows. Pure, no imports:
 * safe in ticketService's detail read. The rows come from handBackService.
 */

export const HANDED_BACK_ACTIVITY = 'handed_back';

/**
 * The latest hand-back, while it is newer than the latest hand-over and the
 * ticket is open (not handed over again, not closed). `activities` are the
 * ticket's history rows in any order. Returns the line's facts or null.
 */
export function handBackFromActivities(activities = [], ticket = null, { closed = false } = {}) {
  if (!ticket || closed || String(ticket.handedOverTo || '').trim()) return null;
  const rows = Array.isArray(activities) ? activities : [];
  const time = (a) => new Date(a?.performedAt).getTime() || 0;
  const latest = (type) => rows.filter((a) => a?.activityType === type).sort((x, y) => time(y) - time(x))[0] || null;
  const back = latest(HANDED_BACK_ACTIVITY);
  if (!back) return null;
  const over = latest('handed_over');
  if (over && time(over) > time(back)) return null;
  const d = back.details && typeof back.details === 'object' ? back.details : {};
  return {
    at: back.performedAt,
    teamLabel: d.teamLabel || null,
    fromName: d.fromName || back.performedBy || null,
    fromEmail: d.fromEmail || null,
    workspaceName: d.workspaceName || null,
    handedOverBy: d.handedOverBy || null,
    handedOverAt: d.handedOverAt || null,
    outcome: d.outcome || null,
    assignedTechId: d.assignedTechId ?? null,
    assignedTechName: d.assignedTechName || null,
    entryId: d.entryId ?? null,
  };
}

export default { HANDED_BACK_ACTIVITY, handBackFromActivities };
