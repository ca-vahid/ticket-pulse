/**
 * What happens after a requester reply, once the workflows (the reopen one in
 * particular) have had their turn (13 Oct 2026). Called from
 * emitTicketEvent('ticket.reply_received'), which every reply path goes
 * through exactly once per reply (mailbox ingest, FreshService conversation
 * sync, mirror pull-back), each with a stable per-reply stamp — and, since
 * 8 Dec 2026, from the workflow engine when a reopen workflow reopens the
 * ticket after a Wait step (the first pass left it closed).
 *
 *  1. Owner away      → clear the owner, send the ticket back for assignment.
 *  2. New request?    → suggest splitting the reply into its own ticket.
 *  3. Back from the other team / nobody has it (8 Dec 2026, handBackService) → a ticket
 *     handed over to another team goes back to the agent who handed it over
 *     (or to the assignment run), and they are alerted; any other reopen that
 *     leaves the ticket unassigned goes to the assignment run.
 *
 * 1 and 2 are per-workspace switches (requesterReplyRulesService); 3 follows
 * the workspace's assignment pipeline settings. All are no-ops for a
 * FreshService system line (survey response) or an agent's own reply. Since
 * MEGA 11-14 (G7) the caller starts them only when the ticket is open after
 * the workflows: a reply the workflows left closed, for whatever reason,
 * reroutes nothing and suggests nothing. Never throws: a reply is always
 * recorded whatever happens here.
 */
import logger from '../utils/logger.js';

/**
 * @param {object} p
 * @param {object} p.before      the ticket as hydrated BEFORE the workflows ran
 * @param {string|null} p.statusBaseBefore  its base status then (Open / Pending / Resolved / Closed)
 * @param {string|null} p.stamp  the reply's dedupe stamp
 * @param {object|null} p.extra  the event's extra
 * @param {string|null} p.staysClosed  a reason the reply left the ticket closed (callers since
 *                                     MEGA 11-14 do not call at all then; kept for safety)
 */
export async function afterRequesterReplyEvent({ before, statusBaseBefore = null, stamp = null, extra = null, staysClosed = null } = {}) {
  const out = { ownerAway: null, newRequest: null, reopen: null };
  if (!before?.id || !before?.workspaceId) return out;
  if (extra?.isSurveyResponse === true || extra?.senderIsAgent === true) return out;
  // Nothing to route or split: the requester only said thanks (or is away).
  if (staysClosed) return { ...out, skipped: `stays_closed_${staysClosed}` };

  // A return from the other team is read and CLAIMED first — one per
  // hand-over, across instances, before the new-request model call — so a
  // second reply adds nothing. The new-request check then reads a reply on a
  // just-returned ticket even within a day of the hand-over.
  let handBack = null;
  let handBackService = null;
  try {
    ({ default: handBackService } = await import('./handBackService.js'));
    handBack = await handBackService.detect({ before, statusBaseBefore, extra: extra || {} });
    if (handBack) handBack = { ...handBack, claimed: await handBackService.claim({ before, statusBaseBefore, handBack }) };
  } catch (err) {
    logger.warn(`Back-from-team check skipped for ticket ${before.id}: ${err.message}`);
  }
  const returned = handBack?.claimed === true;

  try {
    const { default: ownerAwayRerouteService } = await import('./ownerAwayRerouteService.js');
    out.ownerAway = await ownerAwayRerouteService.afterRequesterReply(before.id, before.workspaceId, { replyStamp: stamp });
  } catch (err) {
    logger.warn(`Owner-away follow-up skipped for ticket ${before.id}: ${err.message}`);
  }

  try {
    const { default: newRequestSuggestionService } = await import('./newRequestSuggestionService.js');
    out.newRequest = await newRequestSuggestionService.afterRequesterReply({
      before: {
        id: before.id,
        workspaceId: before.workspaceId,
        status: before.status,
        statusBase: statusBaseBefore,
        resolvedAt: before.resolvedAt || null,
        closedAt: before.closedAt || null,
      },
      replyStamp: stamp,
      extra: extra || {},
      ...(returned ? { handBack: { teamLabel: handBack.teamLabel, handedOverAt: handBack.handedOverAt } } : {}),
    });
  } catch (err) {
    logger.warn(`New-request follow-up skipped for ticket ${before.id}: ${err.message}`);
  }

  // After the suggestion: the hand-back alert carries its reason.
  try {
    if (handBackService) {
      out.reopen = await handBackService.afterReplyReopen({
        before, statusBaseBefore, stamp, extra: extra || {}, handBack, newRequest: out.newRequest, ownerAway: out.ownerAway,
      });
    }
  } catch (err) {
    logger.warn(`Reopen follow-up skipped for ticket ${before.id}: ${err.message}`);
  }
  return out;
}

export default { afterRequesterReplyEvent };
